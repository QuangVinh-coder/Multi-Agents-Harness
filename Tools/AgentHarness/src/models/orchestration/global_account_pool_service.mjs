/**
 * Dịch vụ Global Account Pool, danh mục model, thu hồi tuân thủ và lịch đo quota.
 * Tách hoàn toàn danh mục tài khoản khỏi `projectId` (hoạt động cả ở Standby / 0 dự án mở — ACC-01..10),
 * đồng thời áp dụng đồng nhất Cổng Tuân thủ (POL-01..10) và Adaptive Watchdog (Q5).
 */
import { randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { withImmediateTransaction } from '../harness_database.mjs';
import { createFileSystemError, isSafeId, pathKey, readRegularFile,
  requirePhysicalDirectory, sha256, writeFileAtomicallyOnSameVolume } from '../../core/safe_file_system_operation.mjs';
import {
  COMPLIANCE_STATUS,
  evaluateComplianceOperation,
  isRunnableAccountComplianceStatus,
} from '../../core/provider_compliance_gate.mjs';
import {
  computeAntigravityIdentityRevision,
  resolveAccountProfileTransport,
} from '../../core/antigravity_windows_subsystem_transport.mjs';
import {
  buildCapabilitySnapshotV2,
  canHydrateAfterUsageRefreshFailure,
  hasValidAntigravityEntitlementFreshness,
  hydrateAntigravitySnapshotEntitlement,
  isAntigravityEntitlementExpired,
  probeAntigravityCapabilitiesLive,
  probeCodexCapabilitiesLive,
  projectProfileModelChoices,
  synthesizeGlobalPoolCapabilities,
} from '../../core/provider_capability_discovery.mjs';
import { discoverCodexWorkspacesSafe } from '../../core/codex_workspace_discovery.mjs';
import { createAdaptiveUsageWatchdog } from '../../core/adaptive_usage_watchdog.mjs';

export const GLOBAL_ACCOUNT_POOL_PROJECT_ID = 'global-account-pool';
export const DEFAULT_OWNER_ROTATION_POLICY = Object.freeze({
  schemaVersion: 1,
  sameProviderPaidAutoRotationEnabled: false,
  thresholdPercent: 10,
  jitterMinSeconds: 20,
  jitterMaxSeconds: 45,
  updatedAtUtc: null,
});
const sharedInFlightCapabilityRefreshes = new Map();
const sharedFallbackProbeQueues = new Map();
const databaseInstanceKeys = new WeakMap();
let nextDatabaseInstanceIdentifier = 1;

/** Tuần tự hóa một khóa trên hàng đợi cấp module, luôn nhả lượt và dọn Map khi hàng đợi trống. */
async function acquireModuleFallbackQueueSlot(queueKey) {
  const previousQueueTail = sharedFallbackProbeQueues.get(queueKey) ?? Promise.resolve();
  let releaseCurrentSlot = null;
  const currentSlotCompleted = new Promise((resolve) => {
    releaseCurrentSlot = resolve;
  });
  const nextQueueTail = previousQueueTail.then(() => currentSlotCompleted);
  sharedFallbackProbeQueues.set(queueKey, nextQueueTail);
  await previousQueueTail;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseCurrentSlot();
    if (sharedFallbackProbeQueues.get(queueKey) === nextQueueTail) {
      sharedFallbackProbeQueues.delete(queueKey);
    }
  };
}

/** Cấp lease tuần tự ở cấp module khi không có broker để bảo vệ phép đo đồng thời xuyên instance và rebind. */
async function withModuleFallbackProbeLease(profileRow, runProbe) {
  const queueKeys = [];
  if (typeof profileRow?.physical_dir_key === 'string' && profileRow.physical_dir_key.trim()) {
    queueKeys.push(`dir:${profileRow.physical_dir_key.trim()}`);
  }
  if (typeof profileRow?.profile_id === 'string' && profileRow.profile_id.trim()) {
    queueKeys.push(`profile:${profileRow.profile_id.trim()}`);
  }
  if (queueKeys.length === 0) {
    queueKeys.push('profile:unknown');
  }
  const releaseHandlers = [];
  try {
    for (const queueKey of queueKeys) {
      const releaseSlot = await acquireModuleFallbackQueueSlot(queueKey);
      releaseHandlers.push(releaseSlot);
    }
    const fallbackLeaseToken = {
      leaseType: 'MODULE_FALLBACK_PROBE_LEASE',
      profileId: profileRow.profile_id,
      claimId: randomUUID(),
    };
    return await runProbe(fallbackLeaseToken);
  } finally {
    for (let handlerIndex = releaseHandlers.length - 1; handlerIndex >= 0; handlerIndex -= 1) {
      releaseHandlers[handlerIndex]();
    }
  }
}

/** Xác định khóa ổn định cho kết nối SQLite để single-flight bảo vệ xuyên nhiều instance dịch vụ cùng CSDL. */
function resolveDatabaseKey(database) {
  try {
    if (typeof database?.prepare === 'function') {
      const attachedDatabases = database.prepare('PRAGMA database_list').all();
      const mainDatabase = Array.isArray(attachedDatabases)
        ? attachedDatabases.find((entry) => entry?.name === 'main')
        : null;
      if (typeof mainDatabase?.file === 'string' && mainDatabase.file.trim()) {
        return 'file:' + pathKey(filePath.resolve(mainDatabase.file.trim()));
      }
    }
  } catch {
    // Kết nối giả lập trong kiểm thử có thể không hỗ trợ PRAGMA database_list; chuyển sang định danh theo thuộc tính hoặc tham chiếu.
  }
  const explicitFilePath = typeof database?.filename === 'string' && database.filename.trim() && database.filename !== ':memory:'
    ? database.filename.trim()
    : (typeof database?.name === 'string' && database.name.trim() && database.name !== ':memory:'
      ? database.name.trim()
      : null);
  if (explicitFilePath) {
    return 'file:' + pathKey(filePath.resolve(explicitFilePath));
  }
  let instanceIdentifier = databaseInstanceKeys.get(database);
  if (!instanceIdentifier) {
    instanceIdentifier = `instance:${nextDatabaseInstanceIdentifier}`;
    nextDatabaseInstanceIdentifier += 1;
    databaseInstanceKeys.set(database, instanceIdentifier);
  }
  return instanceIdentifier;
}

/** Giải phóng lease đã mượn cho phép đo năng lực trong khối finally theo đúng giao diện broker hoặc callback trả về. */
async function releaseAcquiredProbeLease(acquiredLease, effectiveBroker) {
  if (!acquiredLease) return;
  if (typeof acquiredLease === 'function') {
    await acquiredLease();
    return;
  }
  if (typeof acquiredLease.release === 'function') {
    await acquiredLease.release({ cleanupVerified: true });
    return;
  }
  if (typeof effectiveBroker?.releaseProbeLease === 'function') {
    await effectiveBroker.releaseProbeLease(acquiredLease);
    return;
  }
  if (typeof effectiveBroker?.releaseLease === 'function') {
    await effectiveBroker.releaseLease({ ...acquiredLease, cleanupVerified: true });
  }
}

/** Giải mã JSON an toàn, trả giá trị mặc định nếu chuỗi rỗng hoặc hỏng. */
function parseJsonSafely(rawText, fallbackValue = null) {
  if (typeof rawText !== 'string' || !rawText.trim()) return fallbackValue;
  try {
    return JSON.parse(rawText);
  } catch {
    return fallbackValue;
  }
}

/** Đọc định danh hiển thị từ hồ sơ Codex cho phản hồi Owner. Tệp thiếu, chuyển hướng hoặc lỗi trả về hai giá trị null. */
export function readCodexProfileEmailFields(row) {
  let accountEmail = null;
  try {
    const directory = requirePhysicalDirectory(row.auth_dir);
    const credentialPath = filePath.join(directory, 'auth.json');
    const fileInformation = fileSystem.lstatSync(credentialPath, { bigint: true });
    if (!fileInformation.isFile() || fileInformation.size > 1_048_576n) {
      return { accountEmail: null, emailMasked: null };
    }
    /** Xác nhận thư mục vật lý và tệp cùng tên vẫn trực tiếp chứa hồ sơ khi đọc qua descriptor. */
    function verifyCredentialPath() {
      requirePhysicalDirectory(directory);
      if (fileSystem.lstatSync(credentialPath).isSymbolicLink() ||
        pathKey(fileSystem.realpathSync.native(credentialPath)) !== pathKey(credentialPath)) {
        throw createFileSystemError('ERR_FS_UNSAFE_PATH');
      }
    }
    const authentication = JSON.parse(readRegularFile(credentialPath, fileInformation, verifyCredentialPath).toString('utf8'));
    const identityToken = authentication?.tokens?.id_token ?? authentication?.id_token;
    const tokenParts = typeof identityToken === 'string' ? identityToken.split('.') : [];
    // Payload chỉ dùng để trình bày email, không tham gia xác thực hay cấp quyền.
    const claims = tokenParts.length === 3 && /^[A-Za-z0-9_-]+$/u.test(tokenParts[1])
      ? parseJsonSafely(Buffer.from(tokenParts[1], 'base64url').toString('utf8'))
      : null;
    accountEmail = [claims?.email, authentication?.email, authentication?.account?.email]
      .find((value) => typeof value === 'string' && value.length <= 254 &&
        /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/u.test(value)) ?? null;
  } catch {
    // Nội dung và lỗi đọc tệp xác thực chỉ tồn tại trong phạm vi hàm này.
  }
  return { accountEmail, emailMasked: accountEmail?.replace(/^(.).*@/u, '$1***@') ?? null };
}

/**
 * Khởi tạo dịch vụ Global Account Pool chạy trên SQLite và Adaptive Watchdog.
 */
export function createGlobalAccountPoolService({
  database,
  physicalDataDirectory,
  policy,
  now = Date.now,
  resolveToolExecutable,
  probeProfileUsage,
  antigravityWslProfiles = new Map(),
  selectAntigravityWslUsage = null,
  withVerifiedAntigravityCapabilityProbe = null,
  broker = null,
  acquireProbeLease = null,
  ownerIdentity = null,
  onUsageSnapshot = null,
  watchdogOptions = {},
  audit = () => {},
  publish = () => {},
} = {}) {
  if (!database) throw createFileSystemError('ERROR_GLOBAL_POOL_DATABASE_REQUIRED');

  const databaseKey = resolveDatabaseKey(database);
  const readProfileById = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?');
  const rotationPolicyPath = physicalDataDirectory === undefined ? null
    : filePath.join(requirePhysicalDirectory(physicalDataDirectory), 'owner-rotation-policy.json');
  let inMemoryRotationPolicy = DEFAULT_OWNER_ROTATION_POLICY;
  let closed = false;
  const readLatestUsageSnapshot = database.prepare(`
    SELECT payload_json FROM usage_probe_snapshots
    WHERE profile_id = ? ORDER BY snapshot_id DESC LIMIT 1
  `);
  const readVisibleProfileRank = database.prepare(`
    SELECT COUNT(*) + 1 AS rank FROM account_profiles
    WHERE provider = ? AND COALESCE(auth_state, 'AUTHENTICATED') <> 'UNBOUND'
      AND (priority > ? OR (priority = ? AND profile_id < ?))
  `);

  /** Đọc công tắc hiện hành. Tệp thiếu, lỗi hoặc sai schema đều trả về mặc định tắt. */
  function getRotationPolicy() {
    if (rotationPolicyPath === null) return { ...inMemoryRotationPolicy };
    try {
      const information = fileSystem.lstatSync(rotationPolicyPath, { bigint: true });
      if (!information.isFile() || information.size > 4096n) return { ...DEFAULT_OWNER_ROTATION_POLICY };
      /** Kiểm lại thư mục cha ở từng bước mở và đọc tệp policy. */
      const verifyDirectory = () => requirePhysicalDirectory(filePath.dirname(rotationPolicyPath));
      const stored = JSON.parse(readRegularFile(rotationPolicyPath, information, verifyDirectory).toString('utf8'));
      if (stored?.schemaVersion === DEFAULT_OWNER_ROTATION_POLICY.schemaVersion &&
        typeof stored.sameProviderPaidAutoRotationEnabled === 'boolean' &&
        stored.thresholdPercent === DEFAULT_OWNER_ROTATION_POLICY.thresholdPercent &&
        stored.jitterMinSeconds === DEFAULT_OWNER_ROTATION_POLICY.jitterMinSeconds &&
        stored.jitterMaxSeconds === DEFAULT_OWNER_ROTATION_POLICY.jitterMaxSeconds &&
        (stored.updatedAtUtc === null || typeof stored.updatedAtUtc === 'string' &&
          Number.isFinite(Date.parse(stored.updatedAtUtc)))) {
        return { ...DEFAULT_OWNER_ROTATION_POLICY,
          sameProviderPaidAutoRotationEnabled: stored.sameProviderPaidAutoRotationEnabled, updatedAtUtc: stored.updatedAtUtc };
      }
    } catch {
      // Một lần đọc lỗi luôn đóng quyền tự xoay. Lần gọi sau vẫn có thể đọc cấu hình đã sửa.
    }
    return { ...DEFAULT_OWNER_ROTATION_POLICY };
  }

  /** Ghi công tắc Owner trong một lần thay tệp; fixture không có thư mục dữ liệu giữ bản riêng trong RAM. */
  function updateRotationPolicy(patch, actor = 'owner') {
    if (typeof patch?.sameProviderPaidAutoRotationEnabled !== 'boolean') {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const nextPolicy = { ...DEFAULT_OWNER_ROTATION_POLICY,
      sameProviderPaidAutoRotationEnabled: patch.sameProviderPaidAutoRotationEnabled, updatedAtUtc: new Date(now()).toISOString() };
    if (rotationPolicyPath === null) {
      inMemoryRotationPolicy = nextPolicy;
    } else {
      /** Kiểm thư mục vật lý trước khi thay bản cấu hình qua tệp tạm. */
      const verifyDirectory = () => requirePhysicalDirectory(filePath.dirname(rotationPolicyPath));
      verifyDirectory();
      writeFileAtomicallyOnSameVolume(rotationPolicyPath, JSON.stringify(nextPolicy) + '\n', {
        mode: 0o600, beforeCommit: verifyDirectory,
      });
    }
    audit('OWNER_ROTATION_POLICY_UPDATED', actor, 'global-pool', nextPolicy);
    return { ...nextPolicy };
  }

  /** Bọc phép đo năng lực Codex và Native Antigravity qua lease của broker hoặc acquireProbeLease, luôn trả lease trong finally. */
  async function withProbeLease(profileRow, transportKind, overrideBroker, overrideAcquireProbeLease, runProbe) {
    const effectiveBroker = overrideBroker ?? broker ?? null;
    const effectiveAcquireLease = typeof overrideAcquireProbeLease === 'function'
      ? overrideAcquireProbeLease
      : (typeof acquireProbeLease === 'function' ? acquireProbeLease : null);
    const leaseRequest = {
      profileId: profileRow.profile_id,
      profile: profileRow,
      provider: profileRow.provider,
      transportKind,
      authDir: profileRow.auth_dir,
      projectId: profileRow.project_id,
      physicalDirKey: profileRow.physical_dir_key,
    };
    if (effectiveAcquireLease) {
      const acquiredLease = await effectiveAcquireLease(leaseRequest);
      try {
        return await runProbe(acquiredLease);
      } finally {
        await releaseAcquiredProbeLease(acquiredLease, effectiveBroker);
      }
    }
    if (typeof effectiveBroker?.acquireProbeLease === 'function') {
      const acquiredLease = await effectiveBroker.acquireProbeLease(leaseRequest);
      try {
        return await runProbe(acquiredLease);
      } finally {
        await releaseAcquiredProbeLease(acquiredLease, effectiveBroker);
      }
    }
    if (typeof effectiveBroker?.acquireLease === 'function') {
      const resolvedProcessIdentity = typeof ownerIdentity === 'function'
        ? ownerIdentity()
        : effectiveBroker.inspectProcess?.(process.pid);
      const leaseOwner = {
        projectId: profileRow.project_id,
        ownerPid: process.pid,
        ownerProcessStartMs: Number.isSafeInteger(resolvedProcessIdentity?.startTimeMs)
          ? resolvedProcessIdentity.startTimeMs
          : 0,
        claimId: randomUUID(),
      };
      const acquiredLease = await effectiveBroker.acquireLease({ ...leaseOwner, authDir: profileRow.auth_dir });
      const claim = {
        ...leaseOwner,
        physicalDirKey: acquiredLease?.physicalDirKey ?? profileRow.physical_dir_key,
        leaseVersion: acquiredLease?.leaseVersion,
      };
      try {
        if (acquiredLease?.physicalDirKey && profileRow.physical_dir_key &&
          acquiredLease.physicalDirKey !== profileRow.physical_dir_key) {
          throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
        }
        if (typeof effectiveBroker.renewLease === 'function') {
          effectiveBroker.renewLease({ ...claim, claim: { claimId: claim.claimId, phase: 'PROBING' } });
        }
        return await runProbe(acquiredLease);
      } finally {
        if (typeof acquiredLease?.release === 'function') {
          await acquiredLease.release({ cleanupVerified: true });
        } else if (typeof effectiveBroker.releaseLease === 'function') {
          await effectiveBroker.releaseLease({ ...claim, cleanupVerified: true });
        }
      }
    }
    return withModuleFallbackProbeLease(profileRow, runProbe);
  }

  /** Tính trạng thái tài nguyên quota riêng biệt khỏi ModelChoice.status theo Hợp đồng v1 Mục 1.5. */
  function computeProfileQuotaStatus(row, latestUsage, quotaState, nowMilliseconds) {
    const inCooldown = typeof row.cooldown_until_utc === 'string' &&
      Number.isFinite(Date.parse(row.cooldown_until_utc)) &&
      Date.parse(row.cooldown_until_utc) > nowMilliseconds;
    const remainingPercentages = Array.isArray(latestUsage?.buckets)
      ? latestUsage.buckets
        .map((bucketItem) => Number(bucketItem?.remainingPct))
        .filter((value) => Number.isFinite(value))
      : [];
    const minimumRemainingPercentage = remainingPercentages.length > 0
      ? Math.min(...remainingPercentages)
      : null;
    if (
      inCooldown ||
      latestUsage?.ordinaryUsageAllowed === false ||
      latestUsage?.spendControlReached === true ||
      quotaState === 'EXHAUSTED' ||
      quotaState === 'SPEND_CONTROL_REACHED' ||
      quotaState === 'CREDITS_EXHAUSTED' ||
      (minimumRemainingPercentage !== null && minimumRemainingPercentage <= 0)
    ) {
      return 'WAIT_RESOURCE';
    }
    const circuitBreakerThreshold = policy?.routingPolicy?.circuitBreakerThresholdPct;
    if (
      minimumRemainingPercentage !== null &&
      Number.isFinite(circuitBreakerThreshold) &&
      minimumRemainingPercentage < circuitBreakerThreshold
    ) {
      return 'QUOTA_THRESHOLD_BLOCKED';
    }
    return 'QUOTA_OK';
  }

  /** Xác định trạng thái xác minh CapabilitySnapshot của hồ sơ tài khoản mà không tự coi null là khả dụng. */
  function resolveCapabilityVerificationState(capabilities, nowMilliseconds, expectedProfileIdentifier = null) {
    if (!capabilities) {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: 'CAPABILITY_SNAPSHOT_MISSING',
      };
    }
    if (capabilities.schemaVersion !== 2) {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: 'CAPABILITY_SNAPSHOT_LEGACY',
      };
    }
    if (
      typeof capabilities.profileId === 'string' &&
      capabilities.profileId.trim() &&
      expectedProfileIdentifier &&
      capabilities.profileId.trim() !== expectedProfileIdentifier
    ) {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: 'SNAPSHOT_PROFILE_MISMATCH',
      };
    }
    if (!Number.isFinite(Date.parse(capabilities.validUntilUtc)) || nowMilliseconds >= Date.parse(capabilities.validUntilUtc)) {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: 'SNAPSHOT_STALE',
      };
    }
    if (capabilities.catalog?.completeness !== 'COMPLETE') {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: capabilities.entitlement?.reasonCode ?? 'PARTIAL_CATALOG',
      };
    }
    if (capabilities.entitlement?.status !== 'VERIFIED') {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: capabilities.entitlement?.reasonCode ?? 'ENTITLEMENT_SOURCE_UNVERIFIED',
      };
    }
    if (capabilities.provider === 'antigravity' && isAntigravityEntitlementExpired(capabilities.entitlement, nowMilliseconds)) {
      return {
        capabilityVerificationState: 'ENTITLEMENT_UNVERIFIED',
        capabilityReasonCode: 'ENTITLEMENT_SNAPSHOT_EXPIRED',
      };
    }
    return {
      capabilityVerificationState: 'VERIFIED',
      capabilityReasonCode: null,
    };
  }

  /** Tính khóa danh tính và khóa fencing hiện hành của hồ sơ để phát hiện rebind hoặc xóa trong lúc probe đang chạy. */
  function resolveProfileIdentityFencing(profileRow) {
    const transportKind = resolveAccountProfileTransport(antigravityWslProfiles, profileRow);
    const antigravityUsageTransport = profileRow.provider === 'antigravity' && selectAntigravityWslUsage
      ? selectAntigravityWslUsage(antigravityWslProfiles, profileRow.auth_dir, profileRow)
      : null;
    const identityRevision = profileRow.provider === 'antigravity' && transportKind === 'wsl_isolated'
      ? computeAntigravityIdentityRevision(antigravityUsageTransport?.registration ?? null)
      : sha256([
        profileRow.provider ?? '',
        transportKind,
        profileRow.physical_dir_key ?? '',
        profileRow.workspace_id ?? '',
        profileRow.canonical_user_id ?? '',
      ].join('\0'));
    const fencingKey = sha256([
      profileRow.provider ?? '',
      transportKind,
      profileRow.physical_dir_key ?? '',
      profileRow.auth_dir ?? '',
      profileRow.workspace_id ?? '',
      profileRow.canonical_user_id ?? '',
      identityRevision,
    ].join('\0'));
    return {
      transportKind,
      antigravityUsageTransport,
      identityRevision,
      fencingKey,
    };
  }

  /** Đọc toàn bộ lệnh thu hồi tuân thủ đang lưu trong SQLite (POL-08). */
  function listComplianceRevocations() {
    return database.prepare('SELECT * FROM compliance_policy_revocations ORDER BY revoked_at_utc DESC').all().map((row) => ({
      policyKey: row.policy_key,
      status: row.status,
      reason: row.reason,
      revokedAtUtc: row.revoked_at_utc,
      minHarnessVersion: row.min_harness_version,
    }));
  }

  /** Ghi nhận một lệnh thu hồi tuân thủ bền vững vào SQLite (POL-08). */
  function revokeCompliancePolicy({ policyKey, reason, minHarnessVersion = null, actor = 'owner' } = {}) {
    if (typeof policyKey !== 'string' || !policyKey.trim() || typeof reason !== 'string' || !reason.trim()) {
      throw createFileSystemError('ERROR_COMPLIANCE_REVOCATION_INVALID');
    }
    const revokedAtUtc = new Date(now()).toISOString();
    withImmediateTransaction(database, () => {
      database.prepare(`
        INSERT INTO compliance_policy_revocations (policy_key, status, reason, revoked_at_utc, min_harness_version)
        VALUES (?, 'PROHIBITED', ?, ?, ?)
        ON CONFLICT(policy_key) DO UPDATE SET
          status = 'PROHIBITED', reason = excluded.reason,
          revoked_at_utc = excluded.revoked_at_utc, min_harness_version = excluded.min_harness_version
      `).run(policyKey.trim(), reason.trim(), revokedAtUtc, minHarnessVersion);
    });
    audit('COMPLIANCE_POLICY_REVOKED', actor, policyKey.trim(), { reason: reason.trim(), minHarnessVersion });
    return { policyKey: policyKey.trim(), status: COMPLIANCE_STATUS.PROHIBITED, reason: reason.trim(), revokedAtUtc };
  }

  /** Tạo dữ liệu hồ sơ và quota. Chỉ caller đang trả phản hồi Owner được yêu cầu thêm email Codex. */
  function formatGlobalProfileView(
    row,
    { includeAccountEmail = false, projectSecurityClassification = 'STANDARD', role = null } = {},
  ) {
    if (!row) return null;
    const nowMilliseconds = now();
    const latestUsage = parseJsonSafely(readLatestUsageSnapshot.get(row.profile_id)?.payload_json, null);
    const capabilities = parseJsonSafely(row.capabilities_json, null);
    const revocations = listComplianceRevocations();
    const transportKind = resolveAccountProfileTransport(antigravityWslProfiles, row);
    const missingBinding = transportKind === 'wsl_isolated' &&
      !selectAntigravityWslUsage?.(antigravityWslProfiles, row.auth_dir, row)?.registration;
    const complianceDecision = evaluateComplianceOperation({
      provider: row.provider,
      transport: transportKind === 'windows_native' ? 'official_cli' : transportKind,
      planScope: row.workspace_type === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL',
      operation: 'interactive_chat',
      nowMilliseconds,
      revocations,
    });

    const storedComplianceStatus = row.compliance_status;
    const policyGateBlockedStatus = missingBinding ? 'POLICY_BLOCKED' : complianceDecision.allowed
      ? null
      : complianceDecision.status === COMPLIANCE_STATUS.EXPIRED
        ? 'EXPIRED'
        : complianceDecision.status === COMPLIANCE_STATUS.UNKNOWN
          ? 'UNKNOWN'
          : 'POLICY_BLOCKED';
    const effectiveComplianceStatus = (
      storedComplianceStatus === 'PROHIBITED' ||
      storedComplianceStatus === 'POLICY_BLOCKED' ||
      policyGateBlockedStatus === 'POLICY_BLOCKED'
    )
      ? 'POLICY_BLOCKED'
      : (storedComplianceStatus === 'EXPIRED' || policyGateBlockedStatus === 'EXPIRED')
        ? 'EXPIRED'
        : (
          storedComplianceStatus === 'UNKNOWN' ||
          !isRunnableAccountComplianceStatus(storedComplianceStatus) ||
          policyGateBlockedStatus === 'UNKNOWN'
        )
          ? 'UNKNOWN'
          : complianceDecision.status;
    const isComplianceBlocked = ['PROHIBITED', 'POLICY_BLOCKED', 'EXPIRED', 'UNKNOWN'].includes(effectiveComplianceStatus);
    const complianceReason = !isComplianceBlocked
      ? null
      : (!complianceDecision.allowed && complianceDecision.reason
        ? complianceDecision.reason
        : `Hồ sơ bị chặn theo trạng thái tuân thủ ${storedComplianceStatus || effectiveComplianceStatus} (fail-closed).`);

    const authenticationState = latestUsage?.errorCategory === 'AUTH_REQUIRED'
      ? 'AUTH_REQUIRED'
      : row.auth_state || 'AUTHENTICATED';
    const quotaState = latestUsage?.probeStatus === 'LIVE'
      ? (latestUsage.quotaState ?? 'OK')
      : latestUsage?.staleSnapshot?.probeStatus === 'LIVE'
        ? 'STALE'
        : 'UNKNOWN';
    const staleUsage = quotaState === 'STALE' ? latestUsage.staleSnapshot : null;
    const quotaStatus = computeProfileQuotaStatus(row, latestUsage, quotaState, nowMilliseconds);
    const isAntigravityRefreshFailed = capabilities?.entitlement?.reasonCode === 'USAGE_ENTITLEMENT_REFRESH_FAILED';
    const isAntigravityUsageHydrationAllowed = row.provider === 'antigravity' &&
      Boolean(latestUsage?.entitlementGroups) &&
      (
        !isAntigravityRefreshFailed ||
        canHydrateAfterUsageRefreshFailure(capabilities, latestUsage.entitlementGroups, latestUsage, nowMilliseconds)
      );
    const antigravityEntitlementGroupsForView = isAntigravityUsageHydrationAllowed
      ? latestUsage.entitlementGroups
      : null;
    const antigravityUsageSnapshotForView = isAntigravityUsageHydrationAllowed
      ? latestUsage
      : null;
    const effectiveCapabilities = capabilities?.schemaVersion === 2
      ? (hydrateAntigravitySnapshotEntitlement(
        capabilities,
        antigravityEntitlementGroupsForView,
        row.profile_id,
        {
          nowUtcMs: nowMilliseconds,
          usageSnapshot: antigravityUsageSnapshotForView,
        },
      ) ?? capabilities)
      : capabilities;
    const {
      capabilityVerificationState,
      capabilityReasonCode,
    } = resolveCapabilityVerificationState(effectiveCapabilities, nowMilliseconds, row.profile_id);
    const modelChoices = projectProfileModelChoices({
      profile: {
        profileId: row.profile_id,
        provider: row.provider,
        workspaceType: row.workspace_type,
        fastMode: row.fast_mode,
        status: row.status,
        authState: authenticationState,
        complianceStatus: effectiveComplianceStatus,
        complianceReason,
        capabilities: effectiveCapabilities,
        usageSnapshot: antigravityUsageSnapshotForView,
      },
      policy,
      projectSecurityClassification,
      role,
      nowUtcMs: nowMilliseconds,
      entitlementGroups: antigravityEntitlementGroupsForView,
    });
    const hasVerifiedAvailableModel = modelChoices.some((choice) => choice.status === 'AVAILABLE');
    const capable = row.status === 'ACTIVE' &&
      authenticationState === 'AUTHENTICATED' &&
      !isComplianceBlocked &&
      (capabilities?.schemaVersion === 2 || row.provider === 'antigravity'
        ? hasVerifiedAvailableModel
        : Boolean(capabilities && capabilities.capable));

    return {
      profileId: row.profile_id,
      projectId: row.project_id,
      isGlobal: row.project_id === GLOBAL_ACCOUNT_POOL_PROJECT_ID,
      provider: row.provider,
      transportMode: transportKind,
      workspaceType: row.workspace_type,
      workspaceName: row.workspace_name ?? null,
      ...(includeAccountEmail && row.provider === 'codex' ? readCodexProfileEmailFields(row) : {}),
      canonicalUserId: row.canonical_user_id ?? null,
      workspaceId: row.workspace_id ?? null,
      planType: row.plan_type ?? latestUsage?.planType ?? null,
      displayLabel: row.display_label ?? row.workspace_name ?? row.profile_id,
      fastMode: row.fast_mode,
      status: row.status,
      priority: row.priority,
      providerPriorityRank: readVisibleProfileRank.get(row.provider, row.priority, row.priority, row.profile_id).rank,
      cooldownUntilUtc: row.cooldown_until_utc,
      createdAtUtc: row.created_at_utc,
      updatedAtUtc: row.updated_at_utc ?? row.created_at_utc,
      lastErrorCode: row.last_error_code ?? latestUsage?.errorCategory ?? null,
      authenticated: authenticationState === 'AUTHENTICATED',
      authState: authenticationState,
      capable,
      capabilityVerificationState,
      capabilityReasonCode,
      quotaState,
      quotaStatus,
      policyStatus: effectiveComplianceStatus,
      complianceStatus: effectiveComplianceStatus,
      complianceReason,
      ordinaryUsageAllowed: latestUsage?.ordinaryUsageAllowed ?? null,
      buckets: Array.isArray(latestUsage?.buckets) ? latestUsage.buckets : [],
      windows: latestUsage?.windows ?? { '5h': null, '7d': null },
      staleWindows: staleUsage ? staleUsage.windows ?? { '5h': null, '7d': null } : null,
      staleObservedAtUtc: staleUsage?.observedAtUtc ?? null,
      quotaStale: staleUsage !== null,
      capabilities: effectiveCapabilities,
      modelChoices,
      usageSnapshot: latestUsage,
    };
  }

  /** Liệt kê hồ sơ dùng chung và tùy chọn thêm email khi đang trả danh sách cho Owner. */
  function listGlobalProfiles({
    includeAccountEmail = false,
    projectSecurityClassification = 'STANDARD',
    role = null,
  } = {}) {
    const rows = database.prepare(`
      SELECT * FROM account_profiles
      WHERE COALESCE(auth_state, 'AUTHENTICATED') <> 'UNBOUND'
      ORDER BY priority DESC, profile_id ASC
    `).all();
    return rows.map((row) => formatGlobalProfileView(row, {
      includeAccountEmail,
      projectSecurityClassification,
      role,
    }));
  }

  const adaptiveWatchdog = createAdaptiveUsageWatchdog({
    ...watchdogOptions,
    probeProfileSnapshot: async (profileId) => {
      const profileRow = readProfileById.get(profileId);
      if (!profileRow || profileRow.status !== 'ACTIVE') {
        return { probeStatus: 'UNKNOWN', quotaState: 'UNKNOWN', reason: 'PROFILE_INACTIVE',
          errorCategory: 'POLICY_SUSPENDED' };
      }
      const probeResult = await probeProfileUsage(profileRow, { forceRefresh: true });
      const usageSnapshot = probeResult?.usage ?? null;
      if (usageSnapshot && !closed) {
        const currentTimeMilliseconds = now();
        withImmediateTransaction(database, () => {
          const currentRow = readProfileById.get(profileId);
          let nextCapabilitiesJson = currentRow?.capabilities_json ?? null;
          if (
            currentRow?.status === 'ACTIVE' &&
            currentRow.provider === 'antigravity' &&
            usageSnapshot.probeStatus === 'LIVE' &&
            usageSnapshot.entitlementGroups?.status === 'VERIFIED'
          ) {
            const existingCapabilities = parseJsonSafely(currentRow.capabilities_json, null);
            const currentFencing = resolveProfileIdentityFencing(currentRow);
            const existingCatalogStillFresh = existingCapabilities?.schemaVersion === 2 &&
              existingCapabilities.catalog?.completeness === 'COMPLETE' &&
              existingCapabilities.identityRevision === currentFencing.identityRevision &&
              Number.isFinite(Date.parse(existingCapabilities.validUntilUtc)) &&
              Date.parse(existingCapabilities.validUntilUtc) > currentTimeMilliseconds;
            if (existingCatalogStillFresh) {
              const hydratedCapabilities = hydrateAntigravitySnapshotEntitlement(
                existingCapabilities,
                usageSnapshot.entitlementGroups,
                profileId,
                { nowUtcMs: currentTimeMilliseconds, usageSnapshot },
              );
              if (hydratedCapabilities?.entitlement?.status === 'VERIFIED') {
                nextCapabilitiesJson = JSON.stringify(hydratedCapabilities);
              }
            }
          }
          database.prepare(`
            UPDATE account_profiles
            SET plan_type = COALESCE(?, plan_type),
                workspace_name = COALESCE(?, workspace_name),
                email_hash = COALESCE(?, email_hash),
                auth_state = ?,
                last_error_code = ?,
                capabilities_json = COALESCE(?, capabilities_json),
                updated_at_utc = ?
            WHERE profile_id = ? AND status = 'ACTIVE'
          `).run(
            usageSnapshot.planType ?? null,
            usageSnapshot.workspaceName ?? null,
            usageSnapshot.emailHash ?? null,
            usageSnapshot.errorCategory === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'AUTHENTICATED',
            usageSnapshot.errorCategory ?? null,
            nextCapabilitiesJson,
            new Date(currentTimeMilliseconds).toISOString(),
            profileId,
          );
        });
      }
      return usageSnapshot;
    },
    clock: now,
    onSnapshotUpdated: ({ profileKey, snapshot, schedule }) => {
      publish({
        projectId: GLOBAL_ACCOUNT_POOL_PROJECT_ID,
        type: 'profile-usage',
        data: { profileId: profileKey, ...snapshot, watchdogSchedule: schedule },
      });
      onUsageSnapshot?.(profileKey, snapshot, schedule);
    },
  });

  /** Cập nhật thuộc tính hồ sơ (bật/tắt, fastMode, ưu tiên, tên hiển thị) mà không mất định danh (ACC-06). */
  function updateProfile(profileId, patch = {}, actor = 'owner', beforeCommit = null) {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const existing = readProfileById.get(profileId);
    if (!existing) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');

    const nextStatus = patch.status !== undefined ? String(patch.status).toUpperCase() : existing.status;
    if (!['ACTIVE', 'DISABLED'].includes(nextStatus)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    if (existing.auth_state === 'UNBOUND' && nextStatus === 'ACTIVE') {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
    }
    const nextFastMode = patch.fastMode !== undefined ? String(patch.fastMode) : existing.fast_mode;
    if (!policy.fastModePolicy.allowedProfileModes.includes(nextFastMode)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const nextPriority = patch.priority !== undefined ? Number(patch.priority) : existing.priority;
    if (!Number.isSafeInteger(nextPriority)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const nextDisplayLabel = patch.displayLabel !== undefined
      ? String(patch.displayLabel).trim().slice(0, 120) || existing.profile_id
      : existing.display_label;
    const existingComplianceStatus = existing.compliance_status;
    const nextComplianceStatus = patch.complianceStatus !== undefined
      ? patch.complianceStatus
      : existingComplianceStatus;
    if (!Object.values(COMPLIANCE_STATUS).includes(nextComplianceStatus)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    // Bất biến POL-05: khóa cứng hồ sơ PROHIBITED / POLICY_BLOCKED (không cho thoát sang trạng thái khác)
    // và chặn mọi đường nâng ngược từ trạng thái bị chặn (kể cả EXPIRED / UNKNOWN) lên ALLOWED / CONDITIONAL.
    const immutableBlockedStates = new Set(['PROHIBITED', 'POLICY_BLOCKED']);
    if (patch.complianceStatus !== undefined) {
      if (immutableBlockedStates.has(existingComplianceStatus) && nextComplianceStatus !== existingComplianceStatus) {
        throw createFileSystemError('ERROR_COMPLIANCE_PROHIBITED');
      }
      if (!isRunnableAccountComplianceStatus(existingComplianceStatus) && isRunnableAccountComplianceStatus(nextComplianceStatus)) {
        throw createFileSystemError('ERROR_COMPLIANCE_PROHIBITED');
      }
    }
    const updatedAtUtc = new Date(now()).toISOString();

    withImmediateTransaction(database, () => {
      database.prepare(`
        UPDATE account_profiles
        SET status = ?, fast_mode = ?, priority = ?, display_label = ?, compliance_status = ?, updated_at_utc = ?
        WHERE profile_id = ?
      `).run(nextStatus, nextFastMode, nextPriority, nextDisplayLabel, nextComplianceStatus, updatedAtUtc, profileId);
      beforeCommit?.();
    });
    if (nextStatus === 'DISABLED') {
      adaptiveWatchdog.untrackProfile(profileId);
    }
    audit('ACCOUNT_PROFILE_UPDATED', actor, profileId, {
      status: nextStatus, fastMode: nextFastMode, priority: nextPriority, complianceStatus: nextComplianceStatus,
    });
    return formatGlobalProfileView(readProfileById.get(profileId));
  }

  /** Xóa hồ sơ khỏi Global Account Pool nhưng chặn xóa nếu đang có worker hoặc lượt chat đang chạy (ACC-06). */
  function deleteProfile(profileId, actor = 'owner') {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const existing = readProfileById.get(profileId);
    if (!existing) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');

    const activeWorker = database.prepare(`
      SELECT run_id FROM worker_runs
      WHERE profile_id = ? AND state IN ('RESERVED', 'RUNNING', 'START_UNKNOWN', 'STOP_UNVERIFIED')
      LIMIT 1
    `).get(profileId);
    if (activeWorker) {
      throw createFileSystemError('ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK', { runId: activeWorker.run_id });
    }
    const activeChatRun = database.prepare(`
      SELECT run_id FROM chat_runs
      WHERE profile_reference = ? AND status IN ('PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING')
      LIMIT 1
    `).get(profileId);
    if (activeChatRun) {
      throw createFileSystemError('ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK', { runId: activeChatRun.run_id });
    }

    withImmediateTransaction(database, () => {
      database.prepare('DELETE FROM usage_probe_snapshots WHERE profile_id = ?').run(profileId);
      database.prepare('DELETE FROM account_profiles WHERE profile_id = ?').run(profileId);
    });
    adaptiveWatchdog.untrackProfile(profileId);
    audit('ACCOUNT_PROFILE_DELETED', actor, profileId, { provider: existing.provider });
    return { deleted: true, profileId };
  }

  /** Sắp xếp lại thứ tự ưu tiên tài khoản đúng theo lựa chọn của Owner (không ép trả phí trước Free — ACC-06). */
  function reorderProfiles(orderedProfileIds, actor = 'owner', { provider } = {}) {
    if (!Array.isArray(orderedProfileIds) || orderedProfileIds.length === 0 ||
      orderedProfileIds.some((identifier) => !isSafeId(identifier)) ||
      (provider !== undefined && !['codex', 'antigravity'].includes(provider))) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const uniqueIdentifiers = [...new Set(orderedProfileIds)];
    const updatedAtUtc = new Date(now()).toISOString();
    withImmediateTransaction(database, () => {
      const groupsByProvider = new Map();
      // Xác nhận toàn bộ mã trước khi ghi và giữ thứ tự tương đối của mỗi hãng trong yêu cầu cũ.
      for (const profileIdentifier of uniqueIdentifiers) {
        const row = readProfileById.get(profileIdentifier);
        if (!row || provider !== undefined && row.provider !== provider) {
          throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
        }
        if (!groupsByProvider.has(row.provider)) groupsByProvider.set(row.provider, []);
        groupsByProvider.get(row.provider).push(profileIdentifier);
      }
      const readProviderProfiles = database.prepare(`
        SELECT profile_id FROM account_profiles WHERE provider = ? ORDER BY priority DESC, profile_id ASC
      `);
      const updatePriority = database.prepare(`
        UPDATE account_profiles SET priority = ?, updated_at_utc = ? WHERE profile_id = ?
      `);
      // Các hồ sơ cùng hãng bị bỏ qua đứng sau các hồ sơ Owner đã xếp và giữ thứ tự cũ với nhau.
      for (const [groupProvider, identifiers] of groupsByProvider) {
        const requestedIdentifiers = new Set(identifiers);
        const remaining = readProviderProfiles.all(groupProvider)
          .map((row) => row.profile_id).filter((identifier) => !requestedIdentifiers.has(identifier));
        const orderedIdentifiers = [...identifiers, ...remaining];
        orderedIdentifiers.forEach((identifier, position) =>
          updatePriority.run((orderedIdentifiers.length - position) * 10, updatedAtUtc, identifier));
      }
    });
    audit('ACCOUNT_PROFILES_REORDERED', actor, 'global-pool', { orderedProfileIds: uniqueIdentifiers });
    return listGlobalProfiles();
  }

  /** Làm mới danh sách model, effort và quyền sử dụng thực tế của một hồ sơ với single-flight toàn CSDL và conditional write fencing. */
  async function refreshProfileCapabilities(
    profileId,
    {
      executableOverride = null,
      executableArgs = [],
      broker: overrideBroker = null,
      acquireProbeLease: overrideAcquireProbeLease = null,
      forceCatalogRescan = false,
    } = {},
  ) {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const profileRow = readProfileById.get(profileId);
    if (!profileRow) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');

    const startedFencing = resolveProfileIdentityFencing(profileRow);
    const refreshKey = `${databaseKey}\0${profileId}`;
    const existingInflight = sharedInFlightCapabilityRefreshes.get(refreshKey);
    if (existingInflight && existingInflight.fencingKey === startedFencing.fencingKey) {
      if (forceCatalogRescan === true && existingInflight.reusedCatalog) {
        await existingInflight.promise;
        return refreshProfileCapabilities(profileId, { executableOverride, executableArgs,
          broker: overrideBroker, acquireProbeLease: overrideAcquireProbeLease, forceCatalogRescan });
      }
      return existingInflight.promise;
    }

    const retainedCatalog = profileRow.provider === 'antigravity' && forceCatalogRescan !== true
      ? parseJsonSafely(profileRow.capabilities_json) : null;
    const retainedCatalogCheckTime = now();
    const catalogUsage = retainedCatalog?.schemaVersion === 2 && retainedCatalog.provider === 'antigravity' &&
      retainedCatalog.profileId === profileId && retainedCatalog.catalog?.completeness === 'COMPLETE' &&
      retainedCatalog.identityRevision === startedFencing.identityRevision &&
      Date.parse(retainedCatalog.validUntilUtc) > retainedCatalogCheckTime &&
      (startedFencing.transportKind !== 'wsl_isolated' || startedFencing.antigravityUsageTransport?.registration)
      ? parseJsonSafely(readLatestUsageSnapshot.get(profileId)?.payload_json) : null;
    const hydratedCatalog = catalogUsage?.probeStatus === 'LIVE' &&
      Date.parse(catalogUsage.validUntilUtc) > retainedCatalogCheckTime && catalogUsage.entitlementGroups?.status === 'VERIFIED'
      ? hydrateAntigravitySnapshotEntitlement(retainedCatalog, catalogUsage.entitlementGroups, profileId,
        { nowUtcMs: retainedCatalogCheckTime, usageSnapshot: catalogUsage }) : null;
    const reusableCatalog = hydratedCatalog?.entitlement?.status === 'VERIFIED' ? hydratedCatalog : null;

    /** Chạy phép đo theo đúng provider, đối chiếu lại danh tính trong giao dịch trước khi lưu snapshot mới. */
    const executeRefresh = async () => {
      let capabilitySnapshot;
      if (reusableCatalog) {
        capabilitySnapshot = reusableCatalog;
      } else if (profileRow.provider === 'codex') {
        capabilitySnapshot = await withProbeLease(
          profileRow,
          startedFencing.transportKind,
          overrideBroker,
          overrideAcquireProbeLease,
          () => probeCodexCapabilitiesLive({
            authDir: profileRow.auth_dir,
            executable: executableOverride ?? resolveToolExecutable?.('codex'),
            executableArgs,
            now,
            profileId,
            workspaceIdentifier: profileRow.workspace_id ?? null,
            expectedWorkspaceId: profileRow.workspace_id ?? null,
            identityRevision: startedFencing.identityRevision,
          }),
        );
      } else if (profileRow.provider === 'antigravity') {
        const antigravityUsageTransport = startedFencing.antigravityUsageTransport;
        if (startedFencing.transportKind === 'wsl_isolated' && !antigravityUsageTransport?.registration) {
          throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
        }
        const latestUsage = parseJsonSafely(readLatestUsageSnapshot.get(profileId)?.payload_json, null);
        const nowBeforeUsageCheck = now();
        const latestEntitlementExpiryUtc = latestUsage?.entitlementGroups?.validUntilUtc ?? latestUsage?.validUntilUtc;
        const hasFreshEntitlementGroups = latestUsage?.probeStatus === 'LIVE' &&
          latestUsage?.entitlementGroups?.status === 'VERIFIED' &&
          Number.isFinite(Date.parse(latestEntitlementExpiryUtc)) &&
          Date.parse(latestEntitlementExpiryUtc) > nowBeforeUsageCheck &&
          (latestUsage.entitlementGroups.validUntilUtc !== undefined ||
            !isAntigravityEntitlementExpired(latestUsage, nowBeforeUsageCheck)) &&
          !isAntigravityEntitlementExpired(latestUsage.entitlementGroups, nowBeforeUsageCheck);
        let entitlementGroups = hasFreshEntitlementGroups
          ? {
            ...latestUsage.entitlementGroups,
            validUntilUtc: latestEntitlementExpiryUtc,
            ...(latestUsage.entitlementGroups.entitlementObservedAtUtc ??
              latestUsage.entitlementGroups.observedAtUtc ??
              latestUsage.observedAtUtc
              ? {
                entitlementObservedAtUtc: latestUsage.entitlementGroups.entitlementObservedAtUtc ??
                  latestUsage.entitlementGroups.observedAtUtc ??
                  latestUsage.observedAtUtc,
              }
              : {}),
          }
          : null;
        let usageEntitlementRefreshFailed = false;
        if (!hasFreshEntitlementGroups && typeof probeProfileUsage === 'function') {
          try {
            const usageProbeResult = await probeProfileUsage(profileRow, { forceRefresh: false });
            const probedUsageSnapshot = usageProbeResult?.usage ?? usageProbeResult ?? null;
            const nowAfterUsageProbe = now();
            const usageRefreshSucceeded = probedUsageSnapshot?.probeStatus === 'LIVE' &&
              probedUsageSnapshot?.entitlementGroups?.status === 'VERIFIED' &&
              (
                hasValidAntigravityEntitlementFreshness(probedUsageSnapshot.entitlementGroups, nowAfterUsageProbe) ||
                (probedUsageSnapshot.entitlementGroups.validUntilUtc === undefined &&
                  hasValidAntigravityEntitlementFreshness(probedUsageSnapshot, nowAfterUsageProbe))
              ) &&
              (probedUsageSnapshot.entitlementGroups.validUntilUtc !== undefined ||
                !isAntigravityEntitlementExpired(probedUsageSnapshot, nowAfterUsageProbe)) &&
              !isAntigravityEntitlementExpired(probedUsageSnapshot.entitlementGroups, nowAfterUsageProbe);
            if (usageRefreshSucceeded) {
              entitlementGroups = {
                ...probedUsageSnapshot.entitlementGroups,
                ...(probedUsageSnapshot.entitlementGroups.validUntilUtc ?? probedUsageSnapshot.validUntilUtc
                  ? {
                    validUntilUtc: probedUsageSnapshot.entitlementGroups.validUntilUtc ??
                      probedUsageSnapshot.validUntilUtc,
                  }
                  : {}),
                ...(probedUsageSnapshot.entitlementGroups.entitlementObservedAtUtc ??
                  probedUsageSnapshot.entitlementGroups.observedAtUtc ??
                  probedUsageSnapshot.observedAtUtc
                  ? {
                    entitlementObservedAtUtc: probedUsageSnapshot.entitlementGroups.entitlementObservedAtUtc ??
                      probedUsageSnapshot.entitlementGroups.observedAtUtc ??
                      probedUsageSnapshot.observedAtUtc,
                  }
                  : {}),
              };
            } else {
              usageEntitlementRefreshFailed = true;
              entitlementGroups = {
                source: 'AGY_USAGE_GROUPS',
                status: 'UNVERIFIED',
                verifiedGroupDescriptions: [],
                normalizedModelLabels: [],
                reasonCode: 'USAGE_ENTITLEMENT_REFRESH_FAILED',
              };
            }
          } catch {
            // Lỗi đọc usage không được tái chế nhóm quyền cũ; đánh dấu UNVERIFIED fail-closed.
            usageEntitlementRefreshFailed = true;
            entitlementGroups = {
              source: 'AGY_USAGE_GROUPS',
              status: 'UNVERIFIED',
              verifiedGroupDescriptions: [],
              normalizedModelLabels: [],
              reasonCode: 'USAGE_ENTITLEMENT_REFRESH_FAILED',
            };
          }
        } else if (!hasFreshEntitlementGroups && latestUsage?.entitlementGroups) {
          entitlementGroups = {
            source: 'AGY_USAGE_GROUPS',
            status: 'UNVERIFIED',
            verifiedGroupDescriptions: [],
            normalizedModelLabels: [],
            reasonCode: 'ENTITLEMENT_SNAPSHOT_EXPIRED',
          };
        }
        /** Gọi probe danh mục model Antigravity trên đúng transport đã phân giải. */
        const collectCapabilities = (transport) => probeAntigravityCapabilitiesLive({
          authDir: profileRow.auth_dir,
          executable: executableOverride ?? resolveToolExecutable?.('agy') ?? resolveToolExecutable?.('antigravity'),
          executableArgs,
          now,
          antigravityUsageTransport: transport,
          profileId,
          identityRevision: startedFencing.identityRevision,
          entitlementGroups,
        });
        const usesVerifiedWslLeaseWrapper = Boolean(
          antigravityUsageTransport?.registration && typeof withVerifiedAntigravityCapabilityProbe === 'function',
        );
        const rawSnapshot = usesVerifiedWslLeaseWrapper
          ? await withVerifiedAntigravityCapabilityProbe(profileRow, antigravityUsageTransport, collectCapabilities)
          : await withProbeLease(
            profileRow,
            startedFencing.transportKind,
            overrideBroker,
            overrideAcquireProbeLease,
            () => (typeof withVerifiedAntigravityCapabilityProbe === 'function'
              ? withVerifiedAntigravityCapabilityProbe(profileRow, antigravityUsageTransport, collectCapabilities)
              : collectCapabilities(antigravityUsageTransport)),
          );
        if (rawSnapshot?.schemaVersion === 2) {
          const shouldRehydrateFromEntitlementGroups = rawSnapshot.catalog?.completeness === 'COMPLETE' && (
            (rawSnapshot.entitlement?.status !== 'VERIFIED' && entitlementGroups?.status === 'VERIFIED') ||
            (usageEntitlementRefreshFailed &&
              (rawSnapshot.entitlement?.status !== 'UNVERIFIED' ||
                rawSnapshot.entitlement?.reasonCode !== 'USAGE_ENTITLEMENT_REFRESH_FAILED'))
          );
          if (shouldRehydrateFromEntitlementGroups) {
            const observedMilliseconds = Date.parse(rawSnapshot.observedAtUtc);
            const validUntilMilliseconds = Date.parse(rawSnapshot.validUntilUtc);
            const hydratedSnapshot = buildCapabilitySnapshotV2({
              profileId: rawSnapshot.profileId ?? profileId,
              provider: 'antigravity',
              transportKind: rawSnapshot.transportKind,
              workspaceIdentifier: rawSnapshot.workspaceIdentifier ?? null,
              identityRevision: rawSnapshot.identityRevision ?? startedFencing.identityRevision,
              observedAtUtc: rawSnapshot.observedAtUtc,
              ttlMs: Number.isFinite(observedMilliseconds) && Number.isFinite(validUntilMilliseconds) && validUntilMilliseconds > observedMilliseconds
                ? validUntilMilliseconds - observedMilliseconds
                : undefined,
              catalogSource: rawSnapshot.catalog.source,
              catalogScope: rawSnapshot.catalog.scope,
              catalogCompleteness: rawSnapshot.catalog.completeness,
              catalogModels: rawSnapshot.catalog.models,
              entitlementGroups,
              explicitlyRejectedModels: rawSnapshot.entitlement?.explicitlyRejectedModels,
            });
            capabilitySnapshot = {
              ...rawSnapshot,
              ...hydratedSnapshot,
            };
          } else {
            capabilitySnapshot = rawSnapshot;
          }
        } else {
          const legacyModels = Array.isArray(rawSnapshot?.models) ? rawSnapshot.models : [];
          const upgradedSnapshot = buildCapabilitySnapshotV2({
            profileId,
            provider: 'antigravity',
            transportKind: startedFencing.transportKind === 'wsl_isolated' ? 'windows_subsystem_linux' : 'native',
            workspaceIdentifier: null,
            identityRevision: startedFencing.identityRevision,
            observedAtUtc: rawSnapshot?.discoveredAtUtc ?? new Date(now()).toISOString(),
            catalogSource: 'AGY_MODELS',
            catalogScope: 'PROFILE_TRANSPORT',
            catalogCompleteness: legacyModels.length > 0 ? 'COMPLETE' : 'FAILED',
            catalogModels: legacyModels,
            entitlementGroups,
            reasonCode: rawSnapshot?.reason ?? (legacyModels.length > 0 ? null : 'NO_MODELS_DISCOVERED'),
          });
          capabilitySnapshot = {
            ...(rawSnapshot ?? {}),
            ...upgradedSnapshot,
          };
        }
      } else {
        const snapshot = buildCapabilitySnapshotV2({
          profileId,
          provider: profileRow.provider,
          transportKind: 'native',
          workspaceIdentifier: profileRow.workspace_id ?? null,
          identityRevision: startedFencing.identityRevision,
          observedAtMilliseconds: now(),
          catalogSource: 'UNSUPPORTED_PROVIDER',
          catalogScope: 'PROFILE_ACCOUNT',
          catalogCompleteness: 'FAILED',
          catalogModels: [],
          reasonCode: 'PROVIDER_NOT_ACTIVE',
        });
        capabilitySnapshot = {
          ...snapshot,
          capable: false,
          discoveredAtUtc: snapshot.observedAtUtc,
          reason: 'PROVIDER_NOT_ACTIVE',
          fastSupported: false,
          models: [],
        };
      }

      if (closed) {
        return {
          discardedStaleProbe: true,
          status: 'STALE_PROBE_DISCARDED',
          profile: null,
          capabilities: capabilitySnapshot,
        };
      }

      let discardedStaleProbe = false;
      withImmediateTransaction(database, () => {
        const currentRow = readProfileById.get(profileId);
        if (!currentRow) {
          discardedStaleProbe = true;
          return;
        }
        const currentFencing = resolveProfileIdentityFencing(currentRow);
        if (currentFencing.fencingKey !== startedFencing.fencingKey ||
          currentFencing.identityRevision !== startedFencing.identityRevision) {
          discardedStaleProbe = true;
          return;
        }
        const existingCapabilities = parseJsonSafely(currentRow.capabilities_json, null);
        const existingObservedMilliseconds = Date.parse(
          existingCapabilities?.observedAtUtc ?? existingCapabilities?.discoveredAtUtc ?? '',
        );
        const nextObservedMilliseconds = Date.parse(
          capabilitySnapshot?.observedAtUtc ?? capabilitySnapshot?.discoveredAtUtc ?? '',
        );
        if (
          Number.isFinite(existingObservedMilliseconds) &&
          Number.isFinite(nextObservedMilliseconds) &&
          nextObservedMilliseconds < existingObservedMilliseconds
        ) {
          discardedStaleProbe = true;
          return;
        }
        database.prepare(`
          UPDATE account_profiles
          SET capabilities_json = ?, updated_at_utc = ?
          WHERE profile_id = ?
        `).run(JSON.stringify(capabilitySnapshot), new Date(now()).toISOString(), profileId);
      });

      if (discardedStaleProbe) {
        audit('CAPABILITY_PROBE_DISCARDED_STALE', 'system', profileId, {
          provider: profileRow.provider,
          startedIdentityRevision: startedFencing.identityRevision,
        });
        const latestRow = readProfileById.get(profileId);
        return {
          discardedStaleProbe: true,
          status: 'STALE_PROBE_DISCARDED',
          profile: latestRow ? formatGlobalProfileView(latestRow) : null,
          capabilities: capabilitySnapshot,
        };
      }

      const formattedProfile = formatGlobalProfileView(readProfileById.get(profileId));
      return {
        discardedStaleProbe: false,
        status: 'UPDATED',
        profile: formattedProfile,
        capabilities: formattedProfile?.capabilities ?? capabilitySnapshot,
      };
    };

    const refreshPromise = executeRefresh().finally(() => {
      if (sharedInFlightCapabilityRefreshes.get(refreshKey)?.promise === refreshPromise) {
        sharedInFlightCapabilityRefreshes.delete(refreshKey);
      }
    });
    sharedInFlightCapabilityRefreshes.set(refreshKey, {
      identityRevision: startedFencing.identityRevision,
      fencingKey: startedFencing.fencingKey,
      reusedCatalog: Boolean(reusableCatalog),
      promise: refreshPromise,
    });
    return refreshPromise;
  }

  /** Tổng hợp danh sách model/effort/Fast khả dụng trên toàn Global Account Pool theo ngữ cảnh dự án và vai trò. */
  function getPoolCapabilities(projectOrOptions = null) {
    let projectId = null;
    let projectSecurityClassification = 'STANDARD';
    let role = null;
    if (typeof projectOrOptions === 'string') {
      projectId = projectOrOptions;
    } else if (projectOrOptions && typeof projectOrOptions === 'object') {
      projectId = projectOrOptions.projectId ?? null;
      projectSecurityClassification = projectOrOptions.projectSecurityClassification ?? 'STANDARD';
      role = projectOrOptions.role ?? null;
    }
    const profiles = listGlobalProfiles({ projectSecurityClassification, role });
    return synthesizeGlobalPoolCapabilities(profiles, policy, {
      projectId,
      projectSecurityClassification,
      role,
      nowUtcMs: now(),
    });
  }

  /** Khám phá đa workspace cho một hồ sơ Codex theo Phương án A có fallback Phương án B minh bạch (ACC-02 / RSK-07). */
  async function discoverWorkspacesForProfile(profileId, { executableOverride = null, executableArgs = [] } = {}) {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const profileRow = readProfileById.get(profileId);
    if (!profileRow) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    if (profileRow.provider !== 'codex') {
      return {
        mode: 'NOT_APPLICABLE',
        methodSupported: false,
        workspaces: [],
        guidance: 'Khám phá đa workspace áp dụng cho tài khoản OpenAI Codex.',
      };
    }
    return discoverCodexWorkspacesSafe({
      authDir: profileRow.auth_dir,
      executable: executableOverride ?? resolveToolExecutable?.('codex'),
      executableArgs,
    });
  }

  return {
    watchdog: adaptiveWatchdog,
    listGlobalProfiles,
    formatGlobalProfileView,
    updateProfile,
    deleteProfile,
    reorderProfiles,
    getRotationPolicy,
    updateRotationPolicy,
    refreshProfileCapabilities,
    getPoolCapabilities,
    discoverWorkspacesForProfile,
    listComplianceRevocations,
    revokeCompliancePolicy,
    close() {
      closed = true;
      adaptiveWatchdog.close();
    },
  };
}
