/** Điều phối làm mới danh mục model và kiểm tra quyền cho lượt chạy. */
import { evaluateModelAvailability, validateSlotWithPolicy } from '../../core/model_policy.mjs';
import { buildCapabilitySnapshotV2 } from '../../core/provider_capability_discovery.mjs';
import { createFileSystemError, isSafeId } from '../../core/safe_file_system_operation.mjs';
import { withImmediateTransaction } from '../harness_database.mjs';

/**
 * Dùng snapshot đang hiệu lực để kiểm quyền model, effort, Fast và hạn mức tại thời điểm chạy.
 * @param {object} options Hồ sơ, cấu hình model và điều kiện của lượt sắp chạy.
 * @param {number} [options.interactiveChatQuotaFloorPercent] Ngưỡng phần trăm còn lại cho Chat.
 * Worker dùng sàn và phần dự phòng của chính sách giao việc khi không truyền ngưỡng này.
 */
export function revalidateExecutionModelTuple({ policy, profile, model, effort, role, fastMode = false,
  projectSecurityClassification, nowUtcMs, allowLegacyFixture = false, waitingForQuota = false,
  interactiveChatQuotaFloorPercent }) {
  if (profile?.status !== 'ACTIVE') throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
  const snapshot = profile.capabilities;
  const choice = evaluateModelAvailability({
    policy, provider: profile.provider, modelId: model, effort, role, fastRequested: fastMode,
    workspaceType: profile.workspaceType, profileFastMode: profile.fastMode, nowUtcMs,
    projectSecurityClassification,
    capabilitySnapshot: snapshot?.schemaVersion === 2 && snapshot.profileId === profile.profileId ? snapshot : null,
  });
  const requiresProfileSnapshot = ['codex', 'antigravity'].includes(profile.provider);
  // Snapshot v2 lưu độ đầy đủ trong catalog, còn kết quả probe cũ dùng trường cấp ngoài.
  const hasCompleteCatalog = snapshot?.catalog?.completeness === 'COMPLETE' || snapshot?.catalogCompleteness === 'COMPLETE';
  // Chỉ fixture có bộ chạy giả được dùng snapshot thiếu dữ liệu hoặc danh mục mẫu một model.
  const legacyFixture = allowLegacyFixture === true && (
    !hasCompleteCatalog ||
    (snapshot.catalog?.models?.length === 1 && snapshot.catalog.models[0]?.modelId === 'fixture-model')
  );
  const entitlementRequired = requiresProfileSnapshot && !legacyFixture;
  if (choice.status === 'POLICY_BLOCKED' || (entitlementRequired && choice.status !== 'AVAILABLE')) {
    throw createFileSystemError(choice.status, { reasonCode: choice.reasonCode });
  }
  if (entitlementRequired && profile.authState !== 'AUTHENTICATED') {
    throw createFileSystemError('ENTITLEMENT_UNVERIFIED', { reasonCode: 'PROFILE_AUTH_REQUIRED' });
  }
  if (entitlementRequired && fastMode && choice.fastStatus !== 'AVAILABLE') {
    throw createFileSystemError(choice.fastStatus, { reasonCode: choice.fastReasonCode });
  }
  if (!waitingForQuota) {
    if (Number.isFinite(interactiveChatQuotaFloorPercent)) {
      assertInteractiveChatQuota(profile, interactiveChatQuotaFloorPercent, nowUtcMs);
    } else {
      if (profile.quotaStatus !== 'QUOTA_OK' && !legacyFixture) throw createFileSystemError(profile.quotaStatus);
      if (entitlementRequired) assertProjectedQuota(profile, role, policy, nowUtcMs);
    }
  }
  const advertisedModel = snapshot?.models?.find((entry) => (entry.modelId ?? entry.id) === model) ??
    snapshot?.catalog?.models?.find((entry) => entry.modelId === model);
  const variant = `${model}-${effort}`;
  const rawVariant = profile.provider === 'antigravity' && /^gemini-4-(?:neon|carbon|hydrogen)$/.test(model) &&
    advertisedModel?.rawVariants?.includes(variant) ? variant : null;
  return { choice, rawVariant };
}

/** Lấy các cửa sổ hạn mức từ số đo LIVE còn hiệu lực, hỗ trợ cả hồ sơ lưu bằng danh sách bucket. */
function readLiveQuotaWindows(usage, nowUtcMs) {
  if (usage?.probeStatus !== 'LIVE' || !(Date.parse(usage.validUntilUtc) > nowUtcMs)) return [];
  const windows = Object.entries(usage.windows ?? {}).filter(([name, window]) => ['5h', '7d', 'weekly'].includes(name) && window);
  return windows.length ? windows : (usage.buckets ?? []).map((bucket) => [bucket.windowKey ?? bucket.kind, bucket]);
}

/** Cho Chat dùng trực tiếp số dư đã đo và giữ chặn cứng do bể tài khoản xác định. */
function assertInteractiveChatQuota(profile, floorPercent, nowUtcMs) {
  const { quotaStatus } = profile;
  if (quotaStatus !== 'QUOTA_OK' && quotaStatus !== 'QUOTA_THRESHOLD_BLOCKED') {
    throw createFileSystemError(quotaStatus);
  }
  const remainingPercentages = readLiveQuotaWindows(profile.usageSnapshot, nowUtcMs)
    .map(([, window]) => window.remainingPct).filter(Number.isFinite);
  // Hồ sơ chỉ có dạng windows vẫn cần bị chặn cứng khi một cửa sổ đã cạn.
  if (remainingPercentages.some((remaining) => remaining <= 0)) throw createFileSystemError('WAIT_RESOURCE');
  // Giữ trạng thái chặn cũ nếu chưa có số đo LIVE để đối chiếu với ngưỡng của Chat.
  if (remainingPercentages.some((remaining) => remaining <= floorPercent) ||
      (remainingPercentages.length === 0 && quotaStatus === 'QUOTA_THRESHOLD_BLOCKED')) {
    throw createFileSystemError('QUOTA_THRESHOLD_BLOCKED');
  }
}

/** Giữ lại số dư dự kiến của từng cửa sổ đã đo trên hồ sơ đang dùng. */
function assertProjectedQuota(profile, role, policy, nowUtcMs) {
  // Từng cửa sổ phải giữ đủ phần dự phòng cho lượt worker và số dư tối thiểu của vai trò.
  for (const [name, bucket] of readLiveQuotaWindows(profile.usageSnapshot, nowUtcMs)) {
    const remaining = bucket.remainingPct;
    if (!Number.isFinite(remaining)) continue;
    const weekly = name === '7d' || name === 'weekly';
    const reserve = bucket.estimatedTurnReservePct ?? 4;
    const floor = bucket.floorPct ?? (weekly ? 10 : policy.routingPolicy.orchestratorQuotaFloorPct);
    const projected = remaining - reserve;
    if (projected < floor || (weekly && role === 'TESTER' && projected <= 10)) {
      throw createFileSystemError('WAIT_RESOURCE', { reasonCode: 'ERR_QUOTA_FLOOR_PROTECTED', blockingWindow: name });
    }
  }
}

/** Giữ kiểm tra preset và scope khi một model mới được danh mục tài khoản xác nhận. */
export function validateExecutionSlot(policyOptions, evaluation) {
  return validateSlotWithPolicy({ ...policyOptions, liveModelObservation: evaluation.choice.status === 'AVAILABLE' ? {
    verifiedInCatalog: true,
    entitlementStatus: 'AVAILABLE',
    supportedEfforts: evaluation.choice.efforts.map((entry) => entry.value),
  } : null });
}

/** Trả cặp đối số AGY, ưu tiên đúng định danh biến thể do chính CLI công bố. */
export function buildAntigravityModelArguments(model, effort, rawVariant) {
  return rawVariant ? ['--model', rawVariant] : ['--model', model, '--effort', effort];
}

/** Thay đúng cặp đối số của bộ dựng lệnh WSL và giữ nguyên lớp kiểm tra danh tính phía Linux. */
export function applyAntigravityWindowsSubsystemModelArguments(commandArguments, model, effort, rawVariant) {
  if (!rawVariant) return commandArguments;
  const modelArgumentIndex = commandArguments.lastIndexOf('--model');
  if (modelArgumentIndex < 0 || commandArguments[modelArgumentIndex + 1] !== model ||
      commandArguments[modelArgumentIndex + 2] !== '--effort' || commandArguments[modelArgumentIndex + 3] !== effort) {
    throw createFileSystemError('ERR_DISPATCH_BINDING_STALE');
  }
  return commandArguments.toSpliced(modelArgumentIndex, 4, ...buildAntigravityModelArguments(model, effort, rawVariant));
}

/** Nối các thao tác đăng ký, làm mới và điền bù tới bộ probe hiện có của bể tài khoản. */
export function createAccountCapabilityCoordinator({ database, pool, now, isClosing, readIdentityRevision,
  readProbeOptions, supportsAutomaticProbe, readTransportKind }) {
  const readProfile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?');
  const activeProfileIds = database.prepare(`
    SELECT profile_id FROM account_profiles WHERE status = 'ACTIVE' AND COALESCE(auth_state, '') <> 'UNBOUND'
    ORDER BY profile_id
  `);
  const nativeRegistrations = new Map();
  const nativeCatalogProbes = new Map();

  /** Ghi kết quả AGY đã đọc lúc liên kết nếu hồ sơ vẫn giữ danh tính và chưa có kết quả mới hơn. */
  function saveNativeCatalog(profile, catalog, usage) {
    const identityRevision = readIdentityRevision(profile);
    const entitlementExpiryUtc = usage?.entitlementGroups?.validUntilUtc ?? usage?.validUntilUtc;
    const freshUsage = usage?.probeStatus === 'LIVE' && Date.parse(entitlementExpiryUtc) > now();
    const entitlementGroups = freshUsage && usage.entitlementGroups ? {
      ...usage.entitlementGroups,
      entitlementObservedAtUtc: usage.entitlementGroups.entitlementObservedAtUtc ?? usage.observedAtUtc,
      validUntilUtc: entitlementExpiryUtc,
    } : null;
    const capabilities = buildCapabilitySnapshotV2({
      profileId: profile.profile_id, provider: 'antigravity', identityRevision,
      observedAtUtc: catalog.observedAtUtc, catalogCompleteness: catalog.catalog.completeness,
      catalogModels: catalog.catalog.models, entitlementGroups, reasonCode: catalog.reason,
    });
    return persistCapabilitySnapshot(profile, { ...catalog, ...capabilities });
  }

  /** Chỉ lưu snapshot nếu lần đo vẫn thuộc danh tính hiện hành của hồ sơ. */
  function persistCapabilitySnapshot(profile, snapshot, onlyIfUnverified = false) {
    return withImmediateTransaction(database, () => {
      const current = readProfile.get(profile.profile_id);
      if (current?.status !== 'ACTIVE' || readIdentityRevision(current) !== snapshot.identityRevision) return false;
      const previous = JSON.parse(current.capabilities_json ?? 'null');
      if (Date.parse(previous?.observedAtUtc) > Date.parse(snapshot.observedAtUtc)) return false;
      if (onlyIfUnverified && previous?.identityRevision === snapshot.identityRevision &&
        previous.entitlement?.status === 'VERIFIED' && Date.parse(previous.validUntilUtc) > now()) return false;
      database.prepare('UPDATE account_profiles SET capabilities_json = ?, updated_at_utc = ? WHERE profile_id = ?')
        .run(JSON.stringify(snapshot), new Date(now()).toISOString(), profile.profile_id);
      return true;
    });
  }

  /** Dùng chung lần đọc danh mục nếu hai yêu cầu liên kết native cùng đến một thư mục. */
  function discoverNativeCatalog(physicalDirectoryKey, collect) {
    const previous = nativeCatalogProbes.get(physicalDirectoryKey);
    if (previous) return previous;
    const discovery = Promise.resolve().then(collect).finally(() => nativeCatalogProbes.delete(physicalDirectoryKey));
    nativeCatalogProbes.set(physicalDirectoryKey, discovery);
    return discovery;
  }

  /** Đọc capability qua bộ probe có single-flight theo hồ sơ và fencing do Lane 1C cung cấp. */
  async function refreshCapabilities(profileId, options) {
    if (isClosing()) throw createFileSystemError('ERR_M32_NOT_CONFIGURED');
    if (!isSafeId(profileId)) throw createFileSystemError('ERR_INVALID_PROFILE_ID');
    if (nativeRegistrations.has(profileId)) await nativeRegistrations.get(profileId);
    if (isClosing()) throw createFileSystemError('ERR_M32_NOT_CONFIGURED');
    return pool.refreshProfileCapabilities(profileId, { ...readProbeOptions(readProfile.get(profileId)), ...options });
  }

  /** Trả lỗi probe cùng hồ sơ đã commit để UI còn hiển thị và cho phép làm mới lại. */
  async function refreshRegisteredProfile(profileId, options) {
    if (isClosing()) return { status: 'FAILED', reasonCode: 'ERR_M32_NOT_CONFIGURED', profile: null };
    const profile = readProfile.get(profileId);
    const identityRevision = profile ? readIdentityRevision(profile) : null;
    const observedAtMilliseconds = now();
    if (profile && !supportsAutomaticProbe(profile)) {
      return { status: 'UNVERIFIED', reasonCode: 'CAPABILITY_PROBE_UNAVAILABLE', profile: pool.formatGlobalProfileView(profile) };
    }
    try {
      return await refreshCapabilities(profileId, options);
    } catch (error) {
      const reasonCode = error.code ?? 'CAPABILITY_PROBE_FAILED';
      if (isClosing()) return { status: 'FAILED', reasonCode, profile: null };
      if (profile?.provider === 'antigravity' && readTransportKind(profile) === 'wsl_isolated' && reasonCode !== 'ERR_PROFILE_LEASE_BUSY') {
        const snapshot = buildCapabilitySnapshotV2({ profileId, provider: 'antigravity',
          transportKind: 'windows_subsystem_linux', identityRevision, observedAtMilliseconds,
          catalogCompleteness: 'FAILED', reasonCode });
        persistCapabilitySnapshot(profile, snapshot, true);
      }
      const current = pool.formatGlobalProfileView(readProfile.get(profileId));
      return { status: 'FAILED', reasonCode, profile: current, capabilities: current?.capabilities ?? null };
    }
  }

  /** Ghép danh mục native đã có với quyền lấy từ cùng phép đo quota trong lúc liên kết. */
  function completeNativeRegistration(profile, catalog, readUsage) {
    const profileId = profile.profile_id;
    if (nativeRegistrations.has(profileId)) return nativeRegistrations.get(profileId);
    const completion = Promise.resolve().then(async () => {
      if (isClosing()) return null;
      let usage = null;
      try { usage = await readUsage(); } catch { /* Danh mục vẫn ghi được với quyền chưa xác minh. */ }
      if (isClosing()) return null;
      if (catalog) saveNativeCatalog(profile, catalog, usage);
      return pool.formatGlobalProfileView(readProfile.get(profileId));
    }).finally(() => nativeRegistrations.delete(profileId));
    nativeRegistrations.set(profileId, completion);
    return completion;
  }

  /** Giữ payload quota cũ và thêm kết quả đo danh mục khi client yêu cầu. */
  async function refreshUsage(profileId, { force = false, refreshCapabilities: includeCapabilities = true } = {}) {
    const result = await pool.watchdog.triggerManualRefresh(profileId, { force });
    const capabilityRefresh = includeCapabilities && !isClosing() ? await refreshRegisteredProfile(profileId) : null;
    return { profileId, ...result.snapshot, watchdogSchedule: result.schedule, coalesced: result.coalesced,
      ...(capabilityRefresh ? { capabilityRefresh } : {}) };
  }

  /** Làm mới lần lượt các hồ sơ hoạt động để mỗi hồ sơ có kết quả riêng khi probe lỗi. */
  async function refreshPool(input) {
    const profiles = [];
    for (const row of activeProfileIds.all()) {
      if (isClosing()) break;
      try { profiles.push(await refreshUsage(row.profile_id, input)); }
      catch (error) { profiles.push({ profileId: row.profile_id, error: error.code ?? 'PROBE_FAILED' }); }
    }
    return { profiles };
  }

  /** Điền bù hồ sơ cũ còn thiếu snapshot, dừng trước khi mở thêm probe lúc server đóng. */
  async function backfill() {
    if (isClosing()) return;
    for (const row of activeProfileIds.all()) {
      if (isClosing()) return;
      if (readProfile.get(row.profile_id)?.capabilities_json === null) await refreshRegisteredProfile(row.profile_id);
    }
  }

  return { refreshCapabilities, refreshRegisteredProfile, discoverNativeCatalog, completeNativeRegistration,
    refreshUsage, refreshPool, backfill };
}
