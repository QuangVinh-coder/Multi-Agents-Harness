/**
 * Dịch vụ Global Account Pool, Capability Discovery, Cross-Provider Approval và Compliance Revocation (Phase 2).
 * Tách hoàn toàn danh mục tài khoản khỏi `projectId` (hoạt động cả ở Standby / 0 dự án mở — ACC-01..10),
 * đồng thời áp dụng đồng nhất Cổng Tuân thủ (POL-01..10) và Adaptive Watchdog (Q5).
 */
import { randomUUID } from 'node:crypto';
import { withImmediateTransaction } from '../harness_database.mjs';
import { createFileSystemError, isSafeId } from '../../core/safe_file_system_operation.mjs';
import {
  COMPLIANCE_STATUS,
  evaluateComplianceOperation,
  evaluateProfileTransitionPolicy,
} from '../../core/provider_compliance_gate.mjs';
import {
  probeAntigravityCapabilitiesLive,
  probeCodexCapabilitiesLive,
  synthesizeGlobalPoolCapabilities,
} from '../../core/provider_capability_discovery.mjs';
import { discoverCodexWorkspacesSafe } from '../../core/codex_workspace_discovery.mjs';
import { createAdaptiveUsageWatchdog } from '../../core/adaptive_usage_watchdog.mjs';

export const GLOBAL_ACCOUNT_POOL_PROJECT_ID = 'global-account-pool';
const DEFAULT_CROSS_PROVIDER_APPROVAL_TTL_MILLISECONDS = 15 * 60_000;

/** Giải mã JSON an toàn, trả giá trị mặc định nếu chuỗi rỗng hoặc hỏng. */
function parseJsonSafely(rawText, fallbackValue = null) {
  if (typeof rawText !== 'string' || !rawText.trim()) return fallbackValue;
  try {
    return JSON.parse(rawText);
  } catch {
    return fallbackValue;
  }
}

/**
 * Khởi tạo dịch vụ Global Account Pool chạy trên SQLite và Adaptive Watchdog.
 */
export function createGlobalAccountPoolService({
  database,
  policy,
  now = Date.now,
  resolveToolExecutable,
  probeProfileUsage,
  antigravityWslProfiles = new Map(),
  selectAntigravityWslUsage = null,
  audit = () => {},
  publish = () => {},
} = {}) {
  if (!database) throw createFileSystemError('ERROR_GLOBAL_POOL_DATABASE_REQUIRED');

  const readProfileById = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?');
  const readLatestUsageSnapshot = database.prepare(`
    SELECT payload_json FROM usage_probe_snapshots
    WHERE profile_id = ? ORDER BY snapshot_id DESC LIMIT 1
  `);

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

  /** Chuyển một hàng `account_profiles` kèm snapshot mới nhất và trạng thái tuân thủ (ACC-09) thành dữ liệu API không lộ `authDir`. */
  function formatGlobalProfileView(row) {
    if (!row) return null;
    const latestUsage = parseJsonSafely(readLatestUsageSnapshot.get(row.profile_id)?.payload_json, null);
    const capabilities = parseJsonSafely(row.capabilities_json, null);
    const revocations = listComplianceRevocations();
    const transportKind = row.provider === 'antigravity' && antigravityWslProfiles.size > 0
      ? 'wsl_isolated'
      : 'official_cli';
    const complianceDecision = evaluateComplianceOperation({
      provider: row.provider,
      transport: transportKind,
      planScope: row.workspace_type === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL',
      operation: 'interactive_chat',
      nowMilliseconds: now(),
      revocations,
    });

    const storedComplianceStatus = String(row.compliance_status ?? 'ALLOWED').trim().toUpperCase();
    const policyGateBlockedStatus = complianceDecision.allowed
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
          !['ALLOWED', 'CONDITIONAL'].includes(storedComplianceStatus) ||
          policyGateBlockedStatus === 'UNKNOWN'
        )
          ? 'UNKNOWN'
          : complianceDecision.status;
    const isComplianceBlocked = ['PROHIBITED', 'POLICY_BLOCKED', 'EXPIRED', 'UNKNOWN'].includes(effectiveComplianceStatus);

    const authenticationState = latestUsage?.errorCategory === 'AUTH_REQUIRED'
      ? 'AUTH_REQUIRED'
      : row.auth_state || 'AUTHENTICATED';
    const quotaState = latestUsage?.probeStatus === 'LIVE'
      ? (latestUsage.quotaState ?? 'OK')
      : latestUsage?.staleSnapshot?.probeStatus === 'LIVE'
        ? 'STALE'
        : 'UNKNOWN';
    const capable = row.status === 'ACTIVE' &&
      authenticationState === 'AUTHENTICATED' &&
      !isComplianceBlocked &&
      (capabilities ? Boolean(capabilities.capable) : true);

    return {
      profileId: row.profile_id,
      projectId: row.project_id,
      isGlobal: row.project_id === GLOBAL_ACCOUNT_POOL_PROJECT_ID,
      provider: row.provider,
      workspaceType: row.workspace_type,
      workspaceName: row.workspace_name ?? null,
      canonicalUserId: row.canonical_user_id ?? null,
      workspaceId: row.workspace_id ?? null,
      planType: row.plan_type ?? latestUsage?.planType ?? null,
      displayLabel: row.display_label ?? row.workspace_name ?? row.profile_id,
      fastMode: row.fast_mode,
      status: row.status,
      priority: row.priority,
      cooldownUntilUtc: row.cooldown_until_utc,
      createdAtUtc: row.created_at_utc,
      updatedAtUtc: row.updated_at_utc ?? row.created_at_utc,
      lastErrorCode: row.last_error_code ?? latestUsage?.errorCategory ?? null,
      authenticated: authenticationState === 'AUTHENTICATED',
      authState: authenticationState,
      capable,
      quotaState,
      policyStatus: effectiveComplianceStatus,
      complianceStatus: effectiveComplianceStatus,
      complianceReason: !isComplianceBlocked
        ? null
        : (!complianceDecision.allowed && complianceDecision.reason
          ? complianceDecision.reason
          : `Hồ sơ bị chặn theo trạng thái tuân thủ ${storedComplianceStatus || effectiveComplianceStatus} (fail-closed).`),
      ordinaryUsageAllowed: latestUsage?.ordinaryUsageAllowed ?? null,
      buckets: Array.isArray(latestUsage?.buckets) ? latestUsage.buckets : [],
      windows: latestUsage?.windows ?? { '5h': null, '7d': null },
      capabilities,
      usageSnapshot: latestUsage,
    };
  }

  /** Liệt kê toàn bộ hồ sơ trong Global Account Pool dùng chung giữa mọi dự án và phiên (ACC-07). */
  function listGlobalProfiles() {
    const rows = database.prepare(`
      SELECT * FROM account_profiles
      ORDER BY priority DESC, profile_id ASC
    `).all();
    return rows.map(formatGlobalProfileView);
  }

  const adaptiveWatchdog = createAdaptiveUsageWatchdog({
    probeProfileSnapshot: async (profileId) => {
      const profileRow = readProfileById.get(profileId);
      if (!profileRow || profileRow.status !== 'ACTIVE') {
        return { probeStatus: 'UNKNOWN', quotaState: 'UNKNOWN', reason: 'PROFILE_INACTIVE', errorCategory: 'PROFILE_INACTIVE' };
      }
      const probeResult = await probeProfileUsage(profileRow, { forceRefresh: true });
      const usageSnapshot = probeResult?.usage ?? null;
      if (usageSnapshot) {
        withImmediateTransaction(database, () => {
          database.prepare(`
            UPDATE account_profiles
            SET plan_type = COALESCE(?, plan_type),
                workspace_name = COALESCE(?, workspace_name),
                email_hash = COALESCE(?, email_hash),
                auth_state = ?,
                last_error_code = ?,
                updated_at_utc = ?
            WHERE profile_id = ?
          `).run(
            usageSnapshot.planType ?? null,
            usageSnapshot.workspaceName ?? null,
            usageSnapshot.emailHash ?? null,
            usageSnapshot.errorCategory === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'AUTHENTICATED',
            usageSnapshot.errorCategory ?? null,
            new Date(now()).toISOString(),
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
    },
  });

  /** Cập nhật thuộc tính hồ sơ (bật/tắt, fastMode, ưu tiên, tên hiển thị) mà không mất định danh (ACC-06). */
  function updateProfile(profileId, patch = {}, actor = 'owner') {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const existing = readProfileById.get(profileId);
    if (!existing) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');

    const nextStatus = patch.status !== undefined ? String(patch.status).toUpperCase() : existing.status;
    if (!['ACTIVE', 'DISABLED'].includes(nextStatus)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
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
    const existingComplianceStatus = String(existing.compliance_status ?? 'ALLOWED').trim().toUpperCase();
    const nextComplianceStatus = patch.complianceStatus !== undefined
      ? String(patch.complianceStatus).trim().toUpperCase()
      : existingComplianceStatus;
    if (!['ALLOWED', 'CONDITIONAL', 'POLICY_BLOCKED', 'PROHIBITED', 'EXPIRED', 'UNKNOWN'].includes(nextComplianceStatus)) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    // Bất biến POL-05: khóa cứng hồ sơ PROHIBITED / POLICY_BLOCKED (không cho thoát sang trạng thái khác)
    // và chặn mọi đường nâng ngược từ trạng thái bị chặn (kể cả EXPIRED / UNKNOWN) lên ALLOWED / CONDITIONAL.
    const immutableBlockedStates = new Set(['PROHIBITED', 'POLICY_BLOCKED']);
    const permissiveComplianceStates = new Set(['ALLOWED', 'CONDITIONAL']);
    if (patch.complianceStatus !== undefined) {
      if (immutableBlockedStates.has(existingComplianceStatus) && nextComplianceStatus !== existingComplianceStatus) {
        throw createFileSystemError('ERROR_COMPLIANCE_PROHIBITED');
      }
      if (!permissiveComplianceStates.has(existingComplianceStatus) && permissiveComplianceStates.has(nextComplianceStatus)) {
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
      WHERE profile_id = ? AND state IN ('RESERVED', 'RUNNING', 'START_UNKNOWN')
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
  function reorderProfiles(orderedProfileIds, actor = 'owner') {
    if (!Array.isArray(orderedProfileIds) || orderedProfileIds.length === 0 ||
      orderedProfileIds.some((identifier) => !isSafeId(identifier))) {
      throw createFileSystemError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const uniqueIdentifiers = [...new Set(orderedProfileIds)];
    const updatedAtUtc = new Date(now()).toISOString();
    withImmediateTransaction(database, () => {
      const totalCount = uniqueIdentifiers.length;
      for (let positionIndex = 0; positionIndex < totalCount; positionIndex += 1) {
        const assignedPriority = (totalCount - positionIndex) * 10;
        database.prepare(`
          UPDATE account_profiles SET priority = ?, updated_at_utc = ? WHERE profile_id = ?
        `).run(assignedPriority, updatedAtUtc, uniqueIdentifiers[positionIndex]);
      }
    });
    audit('ACCOUNT_PROFILES_REORDERED', actor, 'global-pool', { orderedProfileIds: uniqueIdentifiers });
    return listGlobalProfiles();
  }

  /** Làm mới danh sách model, effort và Fast 1.5x thực tế của một hồ sơ (ACC-05). */
  async function refreshProfileCapabilities(profileId, { executableOverride = null, executableArgs = [] } = {}) {
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    const profileRow = readProfileById.get(profileId);
    if (!profileRow) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');

    let capabilitySnapshot;
    if (profileRow.provider === 'codex') {
      capabilitySnapshot = await probeCodexCapabilitiesLive({
        authDir: profileRow.auth_dir,
        executable: executableOverride ?? resolveToolExecutable?.('codex'),
        executableArgs,
        now,
      });
    } else if (profileRow.provider === 'antigravity') {
      const antigravityUsageTransport = selectAntigravityWslUsage
        ? selectAntigravityWslUsage(antigravityWslProfiles, profileRow.auth_dir)
        : null;
      capabilitySnapshot = await probeAntigravityCapabilitiesLive({
        authDir: profileRow.auth_dir,
        executable: executableOverride ?? resolveToolExecutable?.('antigravity'),
        executableArgs,
        now,
        antigravityUsageTransport,
      });
    } else {
      capabilitySnapshot = {
        provider: profileRow.provider,
        capable: false,
        discoveredAtUtc: new Date(now()).toISOString(),
        reason: 'PROVIDER_NOT_ACTIVE',
        fastSupported: false,
        models: [],
      };
    }

    withImmediateTransaction(database, () => {
      database.prepare(`
        UPDATE account_profiles
        SET capabilities_json = ?, updated_at_utc = ?
        WHERE profile_id = ?
      `).run(JSON.stringify(capabilitySnapshot), new Date(now()).toISOString(), profileId);
    });
    return { profile: formatGlobalProfileView(readProfileById.get(profileId)), capabilities: capabilitySnapshot };
  }

  /** Tổng hợp danh sách model/effort/Fast khả dụng trên toàn Global Account Pool (ACC-05 / ACC-10). */
  function getPoolCapabilities(optionalProjectId = null) {
    const profiles = listGlobalProfiles(optionalProjectId);
    return synthesizeGlobalPoolCapabilities(profiles, policy);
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

  /** Tạo yêu cầu xác nhận chuyển khác hãng chờ Owner duyệt (POL-06), chặn cứng BUSINESS/WORK_CONFIDENTIAL -> PERSONAL. */
  function requestCrossProviderApproval({
    projectId = GLOBAL_ACCOUNT_POOL_PROJECT_ID,
    sessionId,
    taskId = null,
    fromProfileId = null,
    toProfileId = null,
    fromProvider,
    toProvider,
    fromWorkspaceType = 'PERSONAL',
    toWorkspaceType = 'PERSONAL',
    dataClassification = 'STANDARD',
    role = 'ORCHESTRATOR',
    targetModel,
    targetEffort = 'high',
    reason,
    capabilitySummary = {},
    ttlMilliseconds = DEFAULT_CROSS_PROVIDER_APPROVAL_TTL_MILLISECONDS,
    actor = 'owner',
  } = {}) {
    if (!isSafeId(sessionId) || typeof fromProvider !== 'string' || typeof toProvider !== 'string' ||
      fromProvider === toProvider || typeof targetModel !== 'string' || !targetModel.trim() ||
      typeof reason !== 'string' || !reason.trim()) {
      throw createFileSystemError('ERROR_CROSS_PROVIDER_APPROVAL_INVALID_INPUT');
    }

    const normalizedFromWorkspace = String(fromWorkspaceType).toUpperCase();
    const normalizedToWorkspace = String(toWorkspaceType).toUpperCase();
    const normalizedDataClass = String(dataClassification).toUpperCase();

    // Chặn cứng từ sớm trường hợp rò dữ liệu BUSINESS / WORK_CONFIDENTIAL sang PERSONAL (POL-06).
    if ((normalizedFromWorkspace === 'BUSINESS' || normalizedDataClass === 'WORK_CONFIDENTIAL') &&
      normalizedToWorkspace !== 'BUSINESS') {
      audit('CROSS_PROVIDER_BOUNDARY_BLOCKED', actor, sessionId, {
        fromProvider, toProvider, fromWorkspaceType: normalizedFromWorkspace,
        toWorkspaceType: normalizedToWorkspace, dataClassification: normalizedDataClass,
      }, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED');
      throw createFileSystemError('ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED');
    }

    const approvalId = randomUUID();
    const createdAtMilliseconds = now();
    const createdAtUtc = new Date(createdAtMilliseconds).toISOString();
    const expiresAtUtc = new Date(createdAtMilliseconds + ttlMilliseconds).toISOString();

    withImmediateTransaction(database, () => {
      database.prepare(`
        INSERT INTO cross_provider_approvals
          (approval_id, project_id, session_id, task_id, from_provider, to_provider, from_profile_id, to_profile_id,
           from_workspace_type, to_workspace_type, data_classification, role, target_model, target_effort,
           reason, capability_summary_json, status, expires_at_utc, created_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
      `).run(
        approvalId, projectId, sessionId, taskId, fromProvider, toProvider, fromProfileId, toProfileId,
        normalizedFromWorkspace, normalizedToWorkspace, normalizedDataClass, role, targetModel.trim(),
        targetEffort, reason.trim(), JSON.stringify(capabilitySummary ?? {}), expiresAtUtc, createdAtUtc,
      );
    });
    const record = getCrossProviderApproval(approvalId);
    publish({ projectId, type: 'cross-provider-approval-requested', data: record });
    return record;
  }

  /** Định dạng bản ghi phê duyệt chuyển khác hãng. */
  function formatCrossProviderApprovalRow(row) {
    if (!row) return null;
    return {
      approvalId: row.approval_id,
      projectId: row.project_id,
      sessionId: row.session_id,
      taskId: row.task_id,
      fromProvider: row.from_provider,
      toProvider: row.to_provider,
      fromProfileId: row.from_profile_id,
      toProfileId: row.to_profile_id,
      fromWorkspaceType: row.from_workspace_type,
      toWorkspaceType: row.to_workspace_type,
      dataClassification: row.data_classification,
      role: row.role,
      targetModel: row.target_model,
      targetEffort: row.target_effort,
      reason: row.reason,
      capabilitySummary: parseJsonSafely(row.capability_summary_json, {}),
      status: row.status,
      expiresAtUtc: row.expires_at_utc,
      createdAtUtc: row.created_at_utc,
      decidedAtUtc: row.decided_at_utc,
      decisionChannel: row.decision_channel,
    };
  }

  /** Đọc một bản ghi phê duyệt chuyển khác hãng theo mã. */
  function getCrossProviderApproval(approvalId) {
    return formatCrossProviderApprovalRow(
      database.prepare('SELECT * FROM cross_provider_approvals WHERE approval_id = ?').get(approvalId),
    );
  }

  /** Liệt kê các yêu cầu chuyển khác hãng (mặc định trả các bản đang PENDING hoặc tất cả nếu cần). */
  function listCrossProviderApprovals({ status = null } = {}) {
    const rows = status
      ? database.prepare('SELECT * FROM cross_provider_approvals WHERE status = ? ORDER BY created_at_utc DESC').all(status)
      : database.prepare('SELECT * FROM cross_provider_approvals ORDER BY created_at_utc DESC LIMIT 50').all();
    return rows.map(formatCrossProviderApprovalRow);
  }

  /** Ghi nhận quyết định phê duyệt hoặc từ chối chuyển khác hãng từ Desktop hoặc Mobile (POL-06). */
  function decideCrossProviderApproval({ approvalId, decision, decisionChannel = 'desktop', actor = 'owner' } = {}) {
    if (!isSafeId(approvalId) || !['APPROVED', 'REJECTED'].includes(String(decision).toUpperCase())) {
      throw createFileSystemError('ERROR_CROSS_PROVIDER_DECISION_INVALID');
    }
    const normalizedDecision = String(decision).toUpperCase();
    return withImmediateTransaction(database, () => {
      const existing = database.prepare('SELECT * FROM cross_provider_approvals WHERE approval_id = ?').get(approvalId);
      if (!existing) throw createFileSystemError('ERROR_CROSS_PROVIDER_APPROVAL_NOT_FOUND');
      if (existing.status !== 'PENDING') {
        throw createFileSystemError('ERROR_CROSS_PROVIDER_APPROVAL_ALREADY_DECIDED');
      }
      if (Date.parse(existing.expires_at_utc) <= now()) {
        database.prepare("UPDATE cross_provider_approvals SET status = 'EXPIRED' WHERE approval_id = ?").run(approvalId);
        throw createFileSystemError('ERROR_CROSS_PROVIDER_APPROVAL_EXPIRED');
      }
      const decidedAtUtc = new Date(now()).toISOString();
      database.prepare(`
        UPDATE cross_provider_approvals
        SET status = ?, decided_at_utc = ?, decision_channel = ?
        WHERE approval_id = ?
      `).run(normalizedDecision, decidedAtUtc, decisionChannel, approvalId);
      audit('CROSS_PROVIDER_APPROVAL_DECIDED', actor, approvalId, {
        decision: normalizedDecision, decisionChannel, fromProvider: existing.from_provider, toProvider: existing.to_provider,
      });
      const updated = formatCrossProviderApprovalRow(
        database.prepare('SELECT * FROM cross_provider_approvals WHERE approval_id = ?').get(approvalId),
      );
      publish({ projectId: existing.project_id, type: 'cross-provider-approval-decided', data: updated });
      return updated;
    });
  }

  /** Xác minh qua Cổng Tuân thủ và đánh dấu đã tiêu thụ phê duyệt chuyển khác hãng (POL-05 / POL-06). */
  function consumeCrossProviderApproval({
    approvalId,
    sourceProfile,
    targetProfile,
    expectedProjectId = null,
    expectedSessionId = null,
    dataClassification = 'STANDARD',
  } = {}) {
    return withImmediateTransaction(database, () => {
      const approvalRecord = approvalId
        ? formatCrossProviderApprovalRow(database.prepare('SELECT * FROM cross_provider_approvals WHERE approval_id = ?').get(approvalId))
        : null;
      const decision = evaluateProfileTransitionPolicy({
        sourceProfile,
        targetProfile,
        dataClassification,
        crossProviderApproval: approvalRecord,
        expectedProjectId,
        expectedSessionId,
        nowMilliseconds: now(),
        revocations: listComplianceRevocations(),
      });
      if (!decision.allowed) {
        throw createFileSystemError(decision.errorCode ?? 'ERROR_COMPLIANCE_PROHIBITED', { reason: decision.reason });
      }
      if (approvalRecord) {
        database.prepare("UPDATE cross_provider_approvals SET status = 'CONSUMED' WHERE approval_id = ? AND status = 'APPROVED'")
          .run(approvalRecord.approvalId);
      }
      return { allowed: true, approvalId: approvalRecord?.approvalId ?? null, reason: decision.reason };
    });
  }

  return {
    watchdog: adaptiveWatchdog,
    listGlobalProfiles,
    formatGlobalProfileView,
    updateProfile,
    deleteProfile,
    reorderProfiles,
    refreshProfileCapabilities,
    getPoolCapabilities,
    discoverWorkspacesForProfile,
    listComplianceRevocations,
    revokeCompliancePolicy,
    requestCrossProviderApproval,
    getCrossProviderApproval,
    listCrossProviderApprovals,
    decideCrossProviderApproval,
    consumeCrossProviderApproval,
    close: () => adaptiveWatchdog.close(),
  };
}
