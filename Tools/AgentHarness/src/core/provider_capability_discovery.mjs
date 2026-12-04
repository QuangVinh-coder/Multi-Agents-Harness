/**
 * Khám phá năng lực model, mức effort và chế độ Fast 1.5x thực tế từ từng hồ sơ tài khoản (ACC-05 / Hợp đồng v1 Mục 1).
 * Không gửi lượt suy luận đốt quota; chỉ đọc metadata từ model/list (Codex) và agy models + agy usage (Antigravity).
 */
import fileSystem from 'node:fs';
import { homedir } from 'node:os';
import filePath from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { createFileSystemError, sha256, windows } from './safe_file_system_operation.mjs';
import {
  BUNDLED_DEFAULT_POLICY,
  evaluateModelAvailability,
  isolatedCliEnv,
  nativeExecutable,
} from './model_policy.mjs';
import { normalizeAntigravityModelLabel, runBoundedCli } from './usage_probes.mjs';

const DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS = 8_000;
const DEFAULT_WINDOWS_SUBSYSTEM_CAPABILITY_TIMEOUT_MILLISECONDS = 20_000;
const MAXIMUM_CAPABILITY_OUTPUT_BYTES = 524_288;
export const DEFAULT_CAPABILITY_TTL_MILLISECONDS = 15 * 60 * 1000;
export const MAXIMUM_CODEX_MODEL_LIST_PAGES = 16;
const EFFORT_SUFFIX_PATTERN = /^(.*?)-(low|medium|high|xhigh|max|ultra)$/iu;
const CANONICAL_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const VALID_WORKSPACE_TYPES = new Set(['BUSINESS', 'PERSONAL', 'UNKNOWN']);
const VALID_FAST_MODES = new Set(['auto_promo', 'always_on', 'off']);

/** Chuẩn hóa danh sách mức effort và sắp theo thứ tự tăng dần chuẩn. */
function normalizeEffortList(rawEfforts) {
  const uniqueEfforts = new Set();
  for (const rawItem of rawEfforts ?? []) {
    const effortValue = typeof rawItem === 'string'
      ? rawItem
      : typeof rawItem?.reasoningEffort === 'string'
        ? rawItem.reasoningEffort
        : typeof rawItem?.effort === 'string'
          ? rawItem.effort
          : '';
    const normalized = effortValue.trim().toLowerCase();
    if (normalized) uniqueEfforts.add(normalized);
  }
  return [...uniqueEfforts].sort((left, right) => {
    const leftOrder = CANONICAL_EFFORT_ORDER.indexOf(left);
    const rightOrder = CANONICAL_EFFORT_ORDER.indexOf(right);
    if (leftOrder !== -1 && rightOrder !== -1) return leftOrder - rightOrder;
    if (leftOrder !== -1) return -1;
    if (rightOrder !== -1) return 1;
    return left.localeCompare(right);
  });
}

/** Chuẩn hóa chính sách đầu vào về bộ chính sách đầy đủ để đánh giá 3 tầng an toàn. */
function resolveEffectivePolicy(policy) {
  if (policy && typeof policy === 'object' && policy.providers && policy.banned && policy.fastModePolicy) {
    return policy;
  }
  return BUNDLED_DEFAULT_POLICY;
}

/** Chuyển một phần tử model từ danh mục khám phá sang đúng dạng CatalogModel của CapabilitySnapshot v2. */
function toCatalogModelV2(rawModelItem, provider) {
  const modelIdentifier = String(rawModelItem?.modelId ?? rawModelItem?.model ?? rawModelItem?.id ?? '').trim();
  const label = String(rawModelItem?.label ?? rawModelItem?.displayName ?? modelIdentifier).trim() || modelIdentifier;
  const verifiedEfforts = Array.isArray(rawModelItem?.verifiedEfforts)
    ? normalizeEffortList(rawModelItem.verifiedEfforts)
    : Array.isArray(rawModelItem?.supportedEfforts)
      ? normalizeEffortList(rawModelItem.supportedEfforts)
      : [];
  const rawDefaultEffort = typeof rawModelItem?.verifiedDefaultEffort === 'string' && rawModelItem.verifiedDefaultEffort.trim()
    ? rawModelItem.verifiedDefaultEffort.trim().toLowerCase()
    : typeof rawModelItem?.defaultEffort === 'string' && rawModelItem.defaultEffort.trim()
      ? rawModelItem.defaultEffort.trim().toLowerCase()
      : null;
  const defaultEffort = verifiedEfforts.length === 0
    ? null
    : (rawDefaultEffort && verifiedEfforts.includes(rawDefaultEffort) ? rawDefaultEffort : verifiedEfforts[0]);
  return {
    modelId: modelIdentifier,
    label,
    supportedEfforts: verifiedEfforts,
    defaultEffort,
    fastSupported: provider === 'antigravity' ? false : Boolean(rawModelItem?.fastSupported),
  };
}

/** Kiểm tra thời hạn của nguồn nhóm quyền Antigravity theo validUntilUtc hoặc entitlementObservedAtUtc + TTL. */
export function isAntigravityEntitlementExpired(
  entitlementSource,
  nowUtcMs,
  fallbackTimeToLiveMilliseconds = DEFAULT_CAPABILITY_TTL_MILLISECONDS,
) {
  if (!entitlementSource || typeof entitlementSource !== 'object' || !Number.isFinite(nowUtcMs)) {
    return false;
  }
  const hasExplicitValidUntil = entitlementSource.validUntilUtc !== undefined;
  if (hasExplicitValidUntil) {
    if (typeof entitlementSource.validUntilUtc !== 'string') return true;
    const validUntilMilliseconds = Date.parse(entitlementSource.validUntilUtc);
    if (!Number.isFinite(validUntilMilliseconds) || nowUtcMs >= validUntilMilliseconds) {
      return true;
    }
  }
  const rawObservedUtc = entitlementSource.entitlementObservedAtUtc ?? entitlementSource.observedAtUtc;
  if (rawObservedUtc !== undefined) {
    const hasExplicitTimeToLive = Number.isFinite(entitlementSource.ttlMs) && entitlementSource.ttlMs > 0;
    if (!hasExplicitValidUntil || hasExplicitTimeToLive) {
      if (typeof rawObservedUtc !== 'string') return true;
      const observedMilliseconds = Date.parse(rawObservedUtc);
      const effectiveTimeToLiveMilliseconds = hasExplicitTimeToLive
        ? entitlementSource.ttlMs
        : fallbackTimeToLiveMilliseconds;
      if (!Number.isFinite(observedMilliseconds) || nowUtcMs >= observedMilliseconds + effectiveTimeToLiveMilliseconds) {
        return true;
      }
    }
  }
  return false;
}

/** Kiểm tra nguồn nhóm quyền Antigravity có ít nhất một mốc thời gian hợp lệ (`validUntilUtc` hoặc `observedAtUtc`) và còn hạn tại `nowUtcMs`. */
export function hasValidAntigravityEntitlementFreshness(
  entitlementSource,
  nowUtcMs,
  fallbackTimeToLiveMilliseconds = DEFAULT_CAPABILITY_TTL_MILLISECONDS,
) {
  if (!entitlementSource || typeof entitlementSource !== 'object' || !Number.isFinite(nowUtcMs)) {
    return false;
  }
  const hasExplicitValidUntil = entitlementSource.validUntilUtc !== undefined && entitlementSource.validUntilUtc !== null;
  const rawObservedUtc = entitlementSource.entitlementObservedAtUtc ?? entitlementSource.observedAtUtc;
  const hasExplicitObserved = rawObservedUtc !== undefined && rawObservedUtc !== null;
  if (!hasExplicitValidUntil && !hasExplicitObserved) {
    return false;
  }
  if (hasExplicitValidUntil) {
    if (typeof entitlementSource.validUntilUtc !== 'string') return false;
    const validUntilMilliseconds = Date.parse(entitlementSource.validUntilUtc);
    if (!Number.isFinite(validUntilMilliseconds) || nowUtcMs >= validUntilMilliseconds) {
      return false;
    }
  }
  if (hasExplicitObserved) {
    if (typeof rawObservedUtc !== 'string') return false;
    const observedMilliseconds = Date.parse(rawObservedUtc);
    if (!Number.isFinite(observedMilliseconds)) return false;
    const hasExplicitTimeToLive = Number.isFinite(entitlementSource.ttlMs) && entitlementSource.ttlMs > 0;
    if (!hasExplicitValidUntil || hasExplicitTimeToLive) {
      const effectiveTimeToLiveMilliseconds = hasExplicitTimeToLive
        ? entitlementSource.ttlMs
        : fallbackTimeToLiveMilliseconds;
      if (nowUtcMs >= observedMilliseconds + effectiveTimeToLiveMilliseconds) {
        return false;
      }
    }
  }
  return true;
}

/** Chỉ cho phép hydrate lại sau lỗi USAGE_ENTITLEMENT_REFRESH_FAILED khi có usage LIVE mới hơn snapshot và còn hạn validUntilUtc. */
export function canHydrateAfterUsageRefreshFailure(
  rawSnapshot,
  entitlementGroups,
  usageSnapshot,
  nowUtcMs,
) {
  if (!rawSnapshot || !entitlementGroups || entitlementGroups.status !== 'VERIFIED') return false;
  if (!usageSnapshot || usageSnapshot.probeStatus !== 'LIVE') return false;
  const snapshotObservedMilliseconds = Date.parse(rawSnapshot.observedAtUtc ?? '');
  const rawUsageObservedUtc = usageSnapshot.observedAtUtc ??
    entitlementGroups.entitlementObservedAtUtc ??
    entitlementGroups.observedAtUtc;
  const usageObservedMilliseconds = typeof rawUsageObservedUtc === 'string'
    ? Date.parse(rawUsageObservedUtc)
    : Number.NaN;
  const rawValidUntilUtc = entitlementGroups.validUntilUtc ?? usageSnapshot.validUntilUtc;
  const validUntilMilliseconds = typeof rawValidUntilUtc === 'string'
    ? Date.parse(rawValidUntilUtc)
    : Number.NaN;
  if (
    !Number.isFinite(snapshotObservedMilliseconds) ||
    !Number.isFinite(usageObservedMilliseconds) ||
    !Number.isFinite(validUntilMilliseconds) ||
    !Number.isFinite(nowUtcMs)
  ) {
    return false;
  }
  if (usageObservedMilliseconds <= snapshotObservedMilliseconds) return false;
  if (nowUtcMs >= validUntilMilliseconds) return false;
  if (entitlementGroups.validUntilUtc === undefined && isAntigravityEntitlementExpired(usageSnapshot, nowUtcMs)) return false;
  if (isAntigravityEntitlementExpired(entitlementGroups, nowUtcMs)) return false;
  return true;
}

/** Tính mã băm snapshotRevision duy nhất cho một CapabilitySnapshot schemaVersion 2 đã chuẩn hóa. */
export function computeCapabilitySnapshotRevision(snapshot) {
  return sha256(JSON.stringify({
    schemaVersion: 2,
    profileId: snapshot.profileId ?? null,
    provider: snapshot.provider,
    transportKind: snapshot.transportKind,
    workspaceIdentifier: snapshot.workspaceIdentifier ?? null,
    identityRevision: snapshot.identityRevision,
    observedAtUtc: snapshot.observedAtUtc,
    validUntilUtc: snapshot.validUntilUtc,
    catalog: snapshot.catalog,
    entitlement: snapshot.entitlement,
  }));
}

/**
 * Đối chiếu danh mục model từ `agy models` với các nhóm quyền model trích từ `agy usage --output-format json`.
 * Trả trạng thái quyền Tầng 3 theo Hợp đồng v1 Mục 1 và từ chối nhóm quyền đã hết hạn.
 */
export function matchAntigravityEntitlementModels(catalogModels, entitlementGroups, options = {}) {
  const nowUtcMs = Number.isFinite(options?.nowUtcMs) ? options.nowUtcMs : null;
  const verifiedGroupDescriptions = Array.isArray(entitlementGroups?.verifiedGroupDescriptions)
    ? [...new Set(entitlementGroups.verifiedGroupDescriptions.filter((item) => typeof item === 'string' && item.trim()))]
    : [];
  if (nowUtcMs !== null && isAntigravityEntitlementExpired(entitlementGroups, nowUtcMs)) {
    return {
      source: 'AGY_USAGE_GROUPS',
      status: 'UNVERIFIED',
      verifiedGroupDescriptions,
      verifiedModelIdentifiers: [],
      reasonCode: 'ENTITLEMENT_SNAPSHOT_EXPIRED',
    };
  }
  if (!entitlementGroups || entitlementGroups.status !== 'VERIFIED') {
    return {
      source: 'AGY_USAGE_GROUPS',
      status: 'UNVERIFIED',
      verifiedGroupDescriptions,
      verifiedModelIdentifiers: [],
      reasonCode: entitlementGroups?.reasonCode ?? 'ENTITLEMENT_SOURCE_UNVERIFIED',
    };
  }
  const normalizedAllowedLabels = new Set(
    (Array.isArray(entitlementGroups.normalizedModelLabels) ? entitlementGroups.normalizedModelLabels : [])
      .map((labelItem) => normalizeAntigravityModelLabel(labelItem))
      .filter(Boolean),
  );
  const verifiedModelIdentifiers = [];
  for (const modelItem of catalogModels ?? []) {
    const modelIdentifier = String(modelItem?.modelId ?? modelItem?.id ?? modelItem?.model ?? '').trim();
    if (!modelIdentifier) continue;
    const candidateKeys = [
      normalizeAntigravityModelLabel(modelItem?.label ?? ''),
      normalizeAntigravityModelLabel(modelItem?.displayName ?? ''),
      normalizeAntigravityModelLabel(modelIdentifier),
    ].filter(Boolean);
    if (candidateKeys.some((candidateKey) => normalizedAllowedLabels.has(candidateKey))) {
      if (!verifiedModelIdentifiers.includes(modelIdentifier)) {
        verifiedModelIdentifiers.push(modelIdentifier);
      }
    }
  }
  const rawObservedEntitlementUtc = entitlementGroups.entitlementObservedAtUtc ?? entitlementGroups.observedAtUtc;
  const effectiveTimeToLiveMilliseconds = Number.isFinite(entitlementGroups.ttlMs) && entitlementGroups.ttlMs > 0
    ? entitlementGroups.ttlMs
    : (Number.isFinite(options?.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : DEFAULT_CAPABILITY_TTL_MILLISECONDS);
  const resolvedObservedAtUtc = rawObservedEntitlementUtc !== undefined
    ? rawObservedEntitlementUtc
    : (nowUtcMs !== null ? new Date(nowUtcMs).toISOString() : undefined);
  const resolvedObservedMilliseconds = typeof resolvedObservedAtUtc === 'string'
    ? Date.parse(resolvedObservedAtUtc)
    : Number.NaN;
  const resolvedValidUntilUtc = entitlementGroups.validUntilUtc !== undefined
    ? entitlementGroups.validUntilUtc
    : (Number.isFinite(resolvedObservedMilliseconds)
      ? new Date(resolvedObservedMilliseconds + effectiveTimeToLiveMilliseconds).toISOString()
      : (nowUtcMs !== null
        ? new Date(nowUtcMs + effectiveTimeToLiveMilliseconds).toISOString()
        : undefined));
  return {
    source: 'AGY_USAGE_GROUPS',
    status: 'VERIFIED',
    verifiedGroupDescriptions,
    verifiedModelIdentifiers,
    ...(resolvedValidUntilUtc !== undefined ? { validUntilUtc: resolvedValidUntilUtc } : {}),
    ...(resolvedObservedAtUtc !== undefined ? {
      observedAtUtc: resolvedObservedAtUtc,
      entitlementObservedAtUtc: resolvedObservedAtUtc,
    } : {}),
    ...(Number.isFinite(entitlementGroups.ttlMs) && entitlementGroups.ttlMs > 0 ? { ttlMs: entitlementGroups.ttlMs } : {}),
    reasonCode: null,
  };
}

/**
 * Xây dựng bản ghi CapabilitySnapshot schemaVersion 2 theo đúng Hợp đồng tích hợp v1 Mục 1.
 * Dùng chung cho cả phép đo Codex app-server, Antigravity native/WSL2 và bước tổng hợp quyền trong pool.
 */
export function buildCapabilitySnapshotV2({
  profileId = null,
  provider,
  transportKind = provider === 'codex' ? 'app_server' : 'native',
  workspaceIdentifier = null,
  identityRevision = null,
  observedAtUtc = null,
  observedAtMilliseconds = null,
  ttlMs = DEFAULT_CAPABILITY_TTL_MILLISECONDS,
  catalogSource = provider === 'codex' ? 'CODEX_MODEL_LIST' : 'AGY_MODELS',
  catalogScope = provider === 'codex' ? 'PROFILE_WORKSPACE' : 'PROFILE_TRANSPORT',
  catalogCompleteness = 'COMPLETE',
  catalogModels = [],
  entitlement = null,
  entitlementGroups = null,
  explicitlyRejectedModels = undefined,
  reasonCode = null,
} = {}) {
  const parsedObservedMilliseconds = Number.isFinite(observedAtMilliseconds)
    ? observedAtMilliseconds
    : (typeof observedAtUtc === 'string' && Number.isFinite(Date.parse(observedAtUtc))
      ? Date.parse(observedAtUtc)
      : Date.now());
  const effectiveTimeToLiveMilliseconds = Number.isFinite(ttlMs) && ttlMs > 0
    ? ttlMs
    : DEFAULT_CAPABILITY_TTL_MILLISECONDS;
  const effectiveObservedAtUtc = new Date(parsedObservedMilliseconds).toISOString();
  const effectiveValidUntilUtc = new Date(parsedObservedMilliseconds + effectiveTimeToLiveMilliseconds).toISOString();

  const normalizedCatalogModels = [];
  const seenIdentifiers = new Set();
  for (const rawModelItem of catalogModels ?? []) {
    const normalizedModel = toCatalogModelV2(rawModelItem, provider);
    if (!normalizedModel.modelId || seenIdentifiers.has(normalizedModel.modelId)) continue;
    seenIdentifiers.add(normalizedModel.modelId);
    normalizedCatalogModels.push(normalizedModel);
  }

  let resolvedEntitlement;
  if (entitlement && typeof entitlement === 'object') {
    const observedEntitlementUtc = entitlement.entitlementObservedAtUtc ?? entitlement.observedAtUtc;
    resolvedEntitlement = {
      source: typeof entitlement.source === 'string' && entitlement.source.trim()
        ? entitlement.source.trim()
        : (provider === 'antigravity' ? 'AGY_USAGE_GROUPS' : catalogSource),
      status: ['VERIFIED', 'UNVERIFIED', 'FAILED'].includes(entitlement.status)
        ? entitlement.status
        : 'UNVERIFIED',
      verifiedGroupDescriptions: Array.isArray(entitlement.verifiedGroupDescriptions)
        ? [...entitlement.verifiedGroupDescriptions]
        : [],
      verifiedModelIdentifiers: Array.isArray(entitlement.verifiedModelIdentifiers)
        ? [...new Set(entitlement.verifiedModelIdentifiers)]
        : [],
      ...(Array.isArray(entitlement.explicitlyRejectedModels)
        ? { explicitlyRejectedModels: [...new Set(entitlement.explicitlyRejectedModels)] }
        : {}),
      ...(entitlement.validUntilUtc !== undefined ? { validUntilUtc: entitlement.validUntilUtc } : {}),
      ...(observedEntitlementUtc !== undefined ? { entitlementObservedAtUtc: observedEntitlementUtc } : {}),
      ...(Number.isFinite(entitlement.ttlMs) && entitlement.ttlMs > 0 ? { ttlMs: entitlement.ttlMs } : {}),
      reasonCode: entitlement.reasonCode ?? null,
    };
  } else if (provider === 'antigravity') {
    if (catalogCompleteness === 'FAILED') {
      resolvedEntitlement = {
        source: 'AGY_USAGE_GROUPS',
        status: 'FAILED',
        verifiedGroupDescriptions: [],
        verifiedModelIdentifiers: [],
        reasonCode: reasonCode ?? 'CAPABILITY_PROBE_FAILED',
      };
    } else {
      resolvedEntitlement = matchAntigravityEntitlementModels(normalizedCatalogModels, entitlementGroups, {
        nowUtcMs: parsedObservedMilliseconds,
        ttlMs: effectiveTimeToLiveMilliseconds,
      });
    }
  } else if (provider === 'codex') {
    if (catalogCompleteness === 'COMPLETE') {
      resolvedEntitlement = {
        source: 'CODEX_MODEL_LIST',
        status: 'VERIFIED',
        verifiedGroupDescriptions: [],
        verifiedModelIdentifiers: normalizedCatalogModels.map((modelItem) => modelItem.modelId),
        reasonCode: null,
      };
    } else {
      resolvedEntitlement = {
        source: 'CODEX_MODEL_LIST',
        status: catalogCompleteness === 'FAILED' ? 'FAILED' : 'UNVERIFIED',
        verifiedGroupDescriptions: [],
        verifiedModelIdentifiers: [],
        reasonCode: reasonCode ?? (catalogCompleteness === 'FAILED' ? 'CAPABILITY_PROBE_FAILED' : 'PARTIAL_CATALOG'),
      };
    }
  } else {
    resolvedEntitlement = {
      source: catalogSource,
      status: catalogCompleteness === 'FAILED' ? 'FAILED' : 'UNVERIFIED',
      verifiedGroupDescriptions: [],
      verifiedModelIdentifiers: [],
      reasonCode: reasonCode ?? 'ENTITLEMENT_SOURCE_UNVERIFIED',
    };
  }

  if (Array.isArray(explicitlyRejectedModels) && explicitlyRejectedModels.length > 0) {
    resolvedEntitlement.explicitlyRejectedModels = [...new Set([
      ...(resolvedEntitlement.explicitlyRejectedModels ?? []),
      ...explicitlyRejectedModels,
    ])];
  }

  const effectiveIdentityRevision = typeof identityRevision === 'string' && identityRevision.trim()
    ? identityRevision.trim()
    : sha256([provider ?? '', profileId ?? '', transportKind ?? '', workspaceIdentifier ?? ''].join('|'));

  const catalog = {
    source: catalogSource,
    scope: catalogScope,
    completeness: ['COMPLETE', 'PARTIAL', 'FAILED'].includes(catalogCompleteness)
      ? catalogCompleteness
      : 'FAILED',
    models: normalizedCatalogModels,
  };

  const snapshotRevision = computeCapabilitySnapshotRevision({
    profileId,
    provider,
    transportKind,
    workspaceIdentifier,
    identityRevision: effectiveIdentityRevision,
    observedAtUtc: effectiveObservedAtUtc,
    validUntilUtc: effectiveValidUntilUtc,
    catalog,
    entitlement: resolvedEntitlement,
  });

  return {
    schemaVersion: 2,
    profileId,
    provider,
    transportKind,
    workspaceIdentifier,
    identityRevision: effectiveIdentityRevision,
    snapshotRevision,
    observedAtUtc: effectiveObservedAtUtc,
    validUntilUtc: effectiveValidUntilUtc,
    catalog,
    entitlement: resolvedEntitlement,
  };
}

/**
 * Phân tích đầu ra của lệnh `agy models` (dạng `<model-id>\t<Display Name>`).
 * Gom các biến thể hậu tố `-low/-medium/-high/-xhigh/-max/-ultra` về đúng model gốc, giữ `verifiedEfforts` có chứng cứ thật.
 */
export function parseAntigravityModelsOutput(stdoutText, options = {}) {
  const strictVerifiedEfforts = Boolean(options?.strictVerifiedEfforts);
  const modelsByBaseIdentifier = new Map();
  const lines = String(stdoutText ?? '').split(/\r?\n/u);
  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine || /^fetching\b/iu.test(trimmedLine)) continue;
    const columns = trimmedLine.split('\t');
    const rawIdentifier = columns[0]?.trim();
    if (!rawIdentifier || !/^[a-z0-9][a-z0-9._-]{1,127}$/iu.test(rawIdentifier)) continue;
    const rawDisplayName = (columns[1] ?? rawIdentifier).trim();
    const effortMatch = EFFORT_SUFFIX_PATTERN.exec(rawIdentifier);
    const baseModelIdentifier = effortMatch ? effortMatch[1] : rawIdentifier;
    const effortLevel = effortMatch ? effortMatch[2].toLowerCase() : null;
    const cleanDisplayName = effortMatch
      ? rawDisplayName.replace(/\s*\((?:low|medium|high|xhigh|max|ultra)\)\s*$/iu, '').trim() || baseModelIdentifier
      : rawDisplayName;

    let modelEntry = modelsByBaseIdentifier.get(baseModelIdentifier);
    if (!modelEntry) {
      modelEntry = {
        id: baseModelIdentifier,
        model: baseModelIdentifier,
        displayName: cleanDisplayName,
        supportedEfforts: new Set(),
        rawVariants: new Set(),
        defaultEffort: null,
        fastSupported: false,
      };
      modelsByBaseIdentifier.set(baseModelIdentifier, modelEntry);
    }
    modelEntry.rawVariants.add(rawIdentifier);
    if (effortLevel) modelEntry.supportedEfforts.add(effortLevel);
  }

  return [...modelsByBaseIdentifier.values()].map((entry) => {
    const verifiedEfforts = normalizeEffortList([...entry.supportedEfforts]);
    const supportedEfforts = strictVerifiedEfforts
      ? verifiedEfforts
      : (verifiedEfforts.length > 0 ? verifiedEfforts : ['medium']);
    const defaultEffort = strictVerifiedEfforts
      ? (verifiedEfforts[0] ?? null)
      : (verifiedEfforts.includes('high')
        ? 'high'
        : verifiedEfforts.includes('medium')
          ? 'medium'
          : verifiedEfforts[0] ?? 'medium');
    return {
      id: entry.id,
      model: entry.model,
      modelId: entry.id,
      label: entry.displayName,
      displayName: entry.displayName,
      supportedEfforts,
      verifiedEfforts,
      verifiedDefaultEffort: verifiedEfforts[0] ?? null,
      defaultEffort,
      fastSupported: false,
      rawVariants: [...entry.rawVariants],
    };
  });
}

/** Chuẩn hóa danh sách model từ phản hồi JSON-RPC `model/list` của Codex CLI 0.170. */
export function parseCodexModelListPayload(modelListResult, options = {}) {
  const strictVerifiedEfforts = Boolean(options?.strictVerifiedEfforts);
  const rawModels = Array.isArray(modelListResult?.data)
    ? modelListResult.data
    : Array.isArray(modelListResult?.models)
      ? modelListResult.models
      : [];
  const normalizedModels = [];
  for (const rawModel of rawModels) {
    if (!rawModel || typeof rawModel !== 'object' || rawModel.hidden === true) continue;
    const modelIdentifier = String(rawModel.model ?? rawModel.id ?? '').trim();
    if (!modelIdentifier) continue;
    const verifiedEfforts = normalizeEffortList(rawModel.supportedReasoningEfforts ?? rawModel.supportedEfforts);
    const rawDefaultEffort = typeof rawModel.defaultReasoningEffort === 'string' && rawModel.defaultReasoningEffort.trim()
      ? rawModel.defaultReasoningEffort.trim().toLowerCase()
      : null;
    const verifiedDefaultEffort = verifiedEfforts.length === 0
      ? null
      : (rawDefaultEffort && verifiedEfforts.includes(rawDefaultEffort) ? rawDefaultEffort : verifiedEfforts[0]);
    const legacySupportedEfforts = verifiedEfforts.length > 0
      ? verifiedEfforts
      : (rawDefaultEffort ? [rawDefaultEffort] : []);
    const supportedEfforts = strictVerifiedEfforts ? verifiedEfforts : legacySupportedEfforts;
    const defaultEffort = strictVerifiedEfforts
      ? verifiedDefaultEffort
      : (rawDefaultEffort ?? verifiedEfforts[0] ?? null);
    const rawTiers = [
      ...(Array.isArray(rawModel.serviceTiers) ? rawModel.serviceTiers : []),
      ...(Array.isArray(rawModel.additionalSpeedTiers) ? rawModel.additionalSpeedTiers : []),
    ].map((tierItem) => {
      if (typeof tierItem === 'string') return tierItem.trim().toLowerCase();
      return String(tierItem?.tier ?? tierItem?.id ?? tierItem?.name ?? '').trim().toLowerCase();
    }).filter(Boolean);
    const fastSupported = rawTiers.includes('fast') ||
      String(rawModel.defaultServiceTier ?? '').trim().toLowerCase() === 'fast';
    const displayName = typeof rawModel.displayName === 'string' && rawModel.displayName.trim()
      ? rawModel.displayName.trim()
      : modelIdentifier;

    normalizedModels.push({
      id: modelIdentifier,
      model: modelIdentifier,
      modelId: modelIdentifier,
      label: displayName,
      displayName,
      supportedEfforts,
      verifiedEfforts,
      verifiedDefaultEffort,
      defaultEffort,
      isDefault: Boolean(rawModel.isDefault),
      fastSupported,
      serviceTiers: [...new Set(rawTiers)],
    });
  }
  return normalizedModels;
}

/** Tạo giao thức JSON-RPC hỏi `account/read` và duyệt hết các trang `model/list` (`nextCursor`) trên `codex app-server`. */
function createCodexCapabilitiesProtocol({ maximumPages = MAXIMUM_CODEX_MODEL_LIST_PAGES } = {}) {
  const decoder = new StringDecoder('utf8');
  let pendingLine = '';
  let initialized = false;
  let accountReplyReceived = false;
  let accountReply = null;
  let modelListCompleted = false;
  let pendingModelListRequestIdentifier = null;
  let nextRequestIdentifier = 3;
  let pagesFetched = 0;
  let catalogCompleteness = 'COMPLETE';
  const seenCursors = new Set();
  const modelsByIdentifier = new Map();
  let parsedCapabilityResult = null;

  /** Gửi một thông điệp JSON-RPC hợp lệ trên stdin của Codex app-server. */
  const writeMessage = (stream, method, identifier, parameters = {}) => {
    const payload = identifier === undefined
      ? { jsonrpc: '2.0', method, params: parameters }
      : { jsonrpc: '2.0', id: identifier, method, params: parameters };
    stream.write(JSON.stringify(payload) + '\n');
  };

  /** Chốt kết quả sau khi đã nhận đủ thông tin tài khoản và hoàn tất duyệt trang danh mục model. */
  const finishIfReady = (stream) => {
    if (!accountReplyReceived || !modelListCompleted) return;
    const account = accountReply?.account ?? null;
    const accountExplicitlyNull = Boolean(
      accountReply && typeof accountReply === 'object' && Object.hasOwn(accountReply, 'account') && accountReply.account === null,
    );
    const accountAuthenticated = Boolean(
      account &&
      typeof account === 'object' &&
      !Array.isArray(account) &&
      [
        'workspaceId',
        'accountId',
        'organizationId',
        'orgId',
        'userId',
        'id',
        'sub',
        'subject',
        'email',
        'login',
        'username',
      ].some((identityKey) => {
        if (!Object.hasOwn(account, identityKey)) return false;
        const fieldValue = account[identityKey];
        if (typeof fieldValue === 'string') return fieldValue.trim().length > 0;
        if (typeof fieldValue === 'number') return Number.isFinite(fieldValue);
        return false;
      }),
    );
    const models = [...modelsByIdentifier.values()];
    const workspaceIdentifier = typeof account?.workspaceId === 'string' && account.workspaceId.trim()
      ? account.workspaceId.trim()
      : typeof account?.accountId === 'string' && account.accountId.trim()
        ? account.accountId.trim()
        : typeof account?.organizationId === 'string' && account.organizationId.trim()
          ? account.organizationId.trim()
          : null;
    parsedCapabilityResult = {
      provider: 'codex',
      capable: accountAuthenticated && catalogCompleteness === 'COMPLETE' && models.length > 0,
      accountAuthenticated,
      accountExplicitlyNull,
      planType: account?.planType ?? null,
      workspaceName: account?.workspaceName ?? null,
      workspaceIdentifier,
      canonicalUserId: account?.userId ?? account?.canonicalUserId ?? null,
      catalogCompleteness,
      pagesFetched,
      fastSupported: models.some((modelItem) => modelItem.fastSupported),
      models,
    };
    stream.end();
  };

  /** Xử lý từng dòng JSON-RPC từ stdout, duyệt lần lượt `nextCursor` tối đa `maximumPages` trang. */
  const handleLine = (line, stream) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (message.id === undefined || message.id === null) return;
    const expectedIdentifier = message.id === 1 || message.id === 2 || message.id === pendingModelListRequestIdentifier;
    if (!expectedIdentifier) return;
    if (message.method || message.error || !message.result || (message.id !== 1 && !initialized)) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    if (message.id === 1) {
      if (initialized) throw createFileSystemError('INVALID_RESPONSE');
      initialized = true;
      writeMessage(stream, 'initialized');
      writeMessage(stream, 'account/read', 2);
      pendingModelListRequestIdentifier = 3;
      writeMessage(stream, 'model/list', pendingModelListRequestIdentifier, { includeHidden: false });
      return;
    }
    if (message.id === 2) {
      if (accountReplyReceived) throw createFileSystemError('INVALID_RESPONSE');
      accountReplyReceived = true;
      accountReply = message.result;
      finishIfReady(stream);
      return;
    }
    if (message.id === pendingModelListRequestIdentifier) {
      pendingModelListRequestIdentifier = null;
      pagesFetched += 1;
      for (const modelItem of parseCodexModelListPayload(message.result)) {
        if (!modelsByIdentifier.has(modelItem.id)) {
          modelsByIdentifier.set(modelItem.id, modelItem);
        }
      }
      const nextCursor = typeof message.result?.nextCursor === 'string' && message.result.nextCursor.trim()
        ? message.result.nextCursor.trim()
        : null;
      if (nextCursor) {
        if (pagesFetched >= maximumPages || seenCursors.has(nextCursor)) {
          catalogCompleteness = 'PARTIAL';
          modelListCompleted = true;
          finishIfReady(stream);
          return;
        }
        seenCursors.add(nextCursor);
        nextRequestIdentifier += 1;
        pendingModelListRequestIdentifier = nextRequestIdentifier;
        writeMessage(stream, 'model/list', pendingModelListRequestIdentifier, {
          includeHidden: false,
          cursor: nextCursor,
        });
      } else {
        modelListCompleted = true;
        finishIfReady(stream);
      }
    }
  };

  return {
    start: (stream) => writeMessage(stream, 'initialize', 1, {
      clientInfo: { name: 'agent-harness-capabilities', version: '2.6.0' },
    }),
    receive(chunk, stream) {
      pendingLine += decoder.write(chunk);
      const lines = pendingLine.split(/\r?\n/u);
      pendingLine = lines.pop();
      for (const line of lines) handleLine(line, stream);
    },
    result() {
      if ((pendingLine + decoder.end()).trim()) throw createFileSystemError('INVALID_RESPONSE');
      return parsedCapabilityResult;
    },
  };
}

/** Đo danh sách model, effort và khả năng Fast 1.5x thực tế của một hồ sơ Codex, xuất CapabilitySnapshot v2 đầy đủ. */
export async function probeCodexCapabilitiesLive({
  authDir,
  executable,
  executableArgs = [],
  timeoutMs = DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS,
  now = Date.now,
  profileId = null,
  workspaceIdentifier = null,
  expectedWorkspaceId = null,
  identityRevision = null,
  ttlMs = DEFAULT_CAPABILITY_TTL_MILLISECONDS,
  maximumPages = MAXIMUM_CODEX_MODEL_LIST_PAGES,
} = {}) {
  const requestedWorkspaceIdentifier = typeof expectedWorkspaceId === 'string' && expectedWorkspaceId.trim()
    ? expectedWorkspaceId.trim()
    : typeof workspaceIdentifier === 'string' && workspaceIdentifier.trim()
      ? workspaceIdentifier.trim()
      : null;
  const resolvedExecutable = nativeExecutable(executable);
  let canonicalDirectory = null;
  if (typeof authDir === 'string' && filePath.isAbsolute(authDir)) {
    try {
      canonicalDirectory = fileSystem.realpathSync.native(authDir);
    } catch {
      canonicalDirectory = null;
    }
  }
  if (!canonicalDirectory || !resolvedExecutable) {
    const observedAtMilliseconds = now();
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'codex',
      transportKind: 'app_server',
      workspaceIdentifier: requestedWorkspaceIdentifier,
      identityRevision,
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'CODEX_MODEL_LIST',
      catalogScope: 'PROFILE_WORKSPACE',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      reasonCode: 'CAPABILITY_PROBE_INVALID_OPTIONS',
    });
    return {
      ...snapshot,
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: 'CAPABILITY_PROBE_INVALID_OPTIONS',
      fastSupported: false,
      models: [],
    };
  }
  const execution = await runBoundedCli({
    executable: resolvedExecutable,
    args: [...executableArgs, 'app-server'],
    cwd: canonicalDirectory,
    env: isolatedCliEnv('CODEX_HOME', canonicalDirectory),
    timeoutMs,
    maxBytes: MAXIMUM_CAPABILITY_OUTPUT_BYTES,
    protocol: createCodexCapabilitiesProtocol({ maximumPages }),
  });
  const observedAtMilliseconds = now();
  if (execution.reason || !execution.value) {
    const failureReason = execution.reason ?? 'CAPABILITY_PROBE_FAILED';
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'codex',
      transportKind: 'app_server',
      workspaceIdentifier: requestedWorkspaceIdentifier,
      identityRevision: identityRevision ?? sha256(['codex', canonicalDirectory.toLowerCase(), requestedWorkspaceIdentifier ?? ''].join('|')),
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'CODEX_MODEL_LIST',
      catalogScope: 'PROFILE_WORKSPACE',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      reasonCode: failureReason,
    });
    return {
      ...snapshot,
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: failureReason,
      fastSupported: false,
      models: [],
    };
  }
  const actualWorkspaceIdentifier = typeof execution.value.workspaceIdentifier === 'string' &&
    execution.value.workspaceIdentifier.trim()
    ? execution.value.workspaceIdentifier.trim()
    : null;
  const isAccountUnauthenticated = execution.value.accountExplicitlyNull === true ||
    execution.value.accountAuthenticated !== true;
  const isWorkspaceMismatch = requestedWorkspaceIdentifier !== null &&
    actualWorkspaceIdentifier !== requestedWorkspaceIdentifier;
  if (isAccountUnauthenticated || isWorkspaceMismatch) {
    const identityFailureReasonCode = isAccountUnauthenticated
      ? 'ACCOUNT_IDENTITY_UNVERIFIED'
      : (actualWorkspaceIdentifier ? 'WORKSPACE_IDENTITY_MISMATCH' : 'ACCOUNT_IDENTITY_UNVERIFIED');
    const resolvedIdentityRevision = identityRevision ?? sha256([
      'codex',
      canonicalDirectory.toLowerCase(),
      actualWorkspaceIdentifier ?? '',
      execution.value.planType ?? '',
    ].join('|'));
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'codex',
      transportKind: 'app_server',
      workspaceIdentifier: actualWorkspaceIdentifier ?? null,
      identityRevision: resolvedIdentityRevision,
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'CODEX_MODEL_LIST',
      catalogScope: 'PROFILE_WORKSPACE',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      entitlement: {
        source: 'CODEX_MODEL_LIST',
        status: 'UNVERIFIED',
        verifiedGroupDescriptions: [],
        verifiedModelIdentifiers: [],
        reasonCode: identityFailureReasonCode,
      },
      reasonCode: identityFailureReasonCode,
    });
    return {
      ...execution.value,
      ...snapshot,
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: identityFailureReasonCode,
      fastSupported: false,
      models: [],
    };
  }
  const resolvedWorkspaceIdentifier = actualWorkspaceIdentifier ?? requestedWorkspaceIdentifier ?? null;
  const resolvedIdentityRevision = identityRevision ?? sha256([
    'codex',
    canonicalDirectory.toLowerCase(),
    resolvedWorkspaceIdentifier ?? '',
    execution.value.planType ?? '',
  ].join('|'));
  const completeness = execution.value.catalogCompleteness === 'PARTIAL' ? 'PARTIAL' : 'COMPLETE';
  const snapshot = buildCapabilitySnapshotV2({
    profileId,
    provider: 'codex',
    transportKind: 'app_server',
    workspaceIdentifier: resolvedWorkspaceIdentifier,
    identityRevision: resolvedIdentityRevision,
    observedAtMilliseconds,
    ttlMs,
    catalogSource: 'CODEX_MODEL_LIST',
    catalogScope: 'PROFILE_WORKSPACE',
    catalogCompleteness: completeness,
    catalogModels: execution.value.models,
    reasonCode: completeness === 'PARTIAL' ? 'PARTIAL_CATALOG' : null,
  });
  return {
    ...execution.value,
    ...snapshot,
    capable: completeness === 'COMPLETE' && execution.value.models.length > 0,
    discoveredAtUtc: snapshot.observedAtUtc,
    reason: completeness === 'PARTIAL' ? 'PARTIAL_CATALOG' : null,
  };
}

/** Đo danh sách model và effort thực tế của hồ sơ Antigravity qua lệnh `agy models`, gắn CapabilitySnapshot v2. */
export async function probeAntigravityCapabilitiesLive({
  authDir,
  executable,
  executableArgs = [],
  timeoutMs,
  now = Date.now,
  antigravityUsageTransport = null,
  profileId = null,
  identityRevision = null,
  entitlementGroups = null,
  ttlMs = DEFAULT_CAPABILITY_TTL_MILLISECONDS,
} = {}) {
  const transportKind = antigravityUsageTransport ? 'windows_subsystem_linux' : 'native';
  const resolvedTimeoutMilliseconds = timeoutMs !== undefined
    ? timeoutMs
    : (antigravityUsageTransport?.registration
      ? DEFAULT_WINDOWS_SUBSYSTEM_CAPABILITY_TIMEOUT_MILLISECONDS
      : DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS);
  const resolvedExecutable = nativeExecutable(executable);
  let canonicalDirectory = null;
  if (typeof authDir === 'string' && filePath.isAbsolute(authDir)) {
    try {
      canonicalDirectory = fileSystem.realpathSync.native(authDir);
    } catch {
      canonicalDirectory = null;
    }
  }
  if (!canonicalDirectory) {
    const observedAtMilliseconds = now();
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'antigravity',
      transportKind,
      workspaceIdentifier: null,
      identityRevision,
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'AGY_MODELS',
      catalogScope: 'PROFILE_TRANSPORT',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      reasonCode: 'CAPABILITY_PROBE_INVALID_OPTIONS',
    });
    return {
      ...snapshot,
      status: 'UNKNOWN',
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: 'CAPABILITY_PROBE_INVALID_OPTIONS',
      fastSupported: false,
      models: [],
    };
  }
  const resolvedIdentityRevision = identityRevision
    ?? antigravityUsageTransport?.identityRevision
    ?? sha256(['antigravity', transportKind, canonicalDirectory.toLowerCase()].join('|'));
  const commandOptions = {
    executable: resolvedExecutable,
    args: [...executableArgs, 'models'],
    cwd: canonicalDirectory,
    env: isolatedCliEnv(null, canonicalDirectory),
    timeoutMs: resolvedTimeoutMilliseconds,
    maxBytes: MAXIMUM_CAPABILITY_OUTPUT_BYTES,
    protocol: null,
  };
  // Trên Windows, agy đọc phiên của user đang chạy Harness từ kho dưới thư mục người dùng.
  if (windows && !antigravityUsageTransport) commandOptions.env.USERPROFILE = homedir();
  let execution;
  if (antigravityUsageTransport && typeof antigravityUsageTransport.listModels === 'function') {
    execution = await antigravityUsageTransport.listModels(commandOptions);
  } else if (antigravityUsageTransport) {
    const observedAtMilliseconds = now();
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'antigravity',
      transportKind,
      workspaceIdentifier: null,
      identityRevision: resolvedIdentityRevision,
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'AGY_MODELS',
      catalogScope: 'PROFILE_TRANSPORT',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      reasonCode: 'ERROR_ANTIGRAVITY_WSL_MODELS_UNSUPPORTED',
    });
    return {
      ...snapshot,
      status: 'UNKNOWN',
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: 'ERROR_ANTIGRAVITY_WSL_MODELS_UNSUPPORTED',
      fastSupported: false,
      models: [],
    };
  } else if (resolvedExecutable) {
    execution = await runBoundedCli(commandOptions);
  } else {
    execution = { reason: 'SPAWN_FAILED' };
  }
  const observedAtMilliseconds = now();
  if (execution.reason || !execution.value) {
    const failureReason = execution.reason ?? 'CAPABILITY_PROBE_FAILED';
    const snapshot = buildCapabilitySnapshotV2({
      profileId,
      provider: 'antigravity',
      transportKind,
      workspaceIdentifier: null,
      identityRevision: resolvedIdentityRevision,
      observedAtMilliseconds,
      ttlMs,
      catalogSource: 'AGY_MODELS',
      catalogScope: 'PROFILE_TRANSPORT',
      catalogCompleteness: 'FAILED',
      catalogModels: [],
      reasonCode: failureReason,
    });
    return {
      ...snapshot,
      status: 'UNKNOWN',
      capable: false,
      discoveredAtUtc: snapshot.observedAtUtc,
      reason: failureReason,
      fastSupported: false,
      models: [],
    };
  }
  const models = parseAntigravityModelsOutput(Buffer.from(execution.value).toString('utf8'));
  const hasModels = models.length > 0;
  const snapshot = buildCapabilitySnapshotV2({
    profileId,
    provider: 'antigravity',
    transportKind,
    workspaceIdentifier: null,
    identityRevision: resolvedIdentityRevision,
    observedAtMilliseconds,
    ttlMs,
    catalogSource: 'AGY_MODELS',
    catalogScope: 'PROFILE_TRANSPORT',
    catalogCompleteness: hasModels ? 'COMPLETE' : 'FAILED',
    catalogModels: models,
    entitlementGroups,
    reasonCode: hasModels ? null : 'NO_MODELS_DISCOVERED',
  });
  return {
    ...snapshot,
    status: hasModels ? 'LIVE' : 'UNKNOWN',
    capable: hasModels,
    discoveredAtUtc: snapshot.observedAtUtc,
    reason: hasModels ? null : 'NO_MODELS_DISCOVERED',
    fastSupported: false,
    models,
  };
}

/** Gắn metadata thời hạn từ usageSnapshot vào nhóm quyền Antigravity nếu nhóm quyền chưa mang trực tiếp. */
function enrichAntigravityEntitlementGroups(entitlementGroups, usageSnapshot) {
  if (!entitlementGroups || typeof entitlementGroups !== 'object') return null;
  if (!usageSnapshot || entitlementGroups !== usageSnapshot.entitlementGroups) {
    return entitlementGroups;
  }
  const nextValidUntilUtc = entitlementGroups.validUntilUtc !== undefined
    ? entitlementGroups.validUntilUtc
    : usageSnapshot.validUntilUtc;
  const nextObservedUtc = entitlementGroups.entitlementObservedAtUtc !== undefined
    ? entitlementGroups.entitlementObservedAtUtc
    : (entitlementGroups.observedAtUtc !== undefined
      ? entitlementGroups.observedAtUtc
      : (usageSnapshot.entitlementObservedAtUtc ?? usageSnapshot.observedAtUtc));
  const nextTimeToLiveMilliseconds = Number.isFinite(entitlementGroups.ttlMs) && entitlementGroups.ttlMs > 0
    ? entitlementGroups.ttlMs
    : (Number.isFinite(usageSnapshot.ttlMs) && usageSnapshot.ttlMs > 0 ? usageSnapshot.ttlMs : undefined);
  return {
    ...entitlementGroups,
    ...(nextValidUntilUtc !== undefined ? { validUntilUtc: nextValidUntilUtc } : {}),
    ...(nextObservedUtc !== undefined ? { entitlementObservedAtUtc: nextObservedUtc } : {}),
    ...(nextTimeToLiveMilliseconds !== undefined ? { ttlMs: nextTimeToLiveMilliseconds } : {}),
  };
}

/** Kết hợp entitlementGroups mới nhất từ agy usage vào CapabilitySnapshot v2 của Antigravity và tính lại snapshotRevision. */
export function hydrateAntigravitySnapshotEntitlement(
  rawSnapshot,
  entitlementGroups,
  profileIdentifier,
  options = {},
) {
  if (!rawSnapshot || rawSnapshot.schemaVersion !== 2) return null;
  const effectiveNowUtcMs = Number.isFinite(options?.nowUtcMs) ? options.nowUtcMs : Date.now();
  const usageSnapshot = options?.usageSnapshot ?? null;
  const snapshotProfileIdentifier = typeof rawSnapshot.profileId === 'string' && rawSnapshot.profileId.trim()
    ? rawSnapshot.profileId.trim()
    : null;
  const targetProfileIdentifier = typeof profileIdentifier === 'string' && profileIdentifier.trim()
    ? profileIdentifier.trim()
    : null;
  if (snapshotProfileIdentifier && targetProfileIdentifier && snapshotProfileIdentifier !== targetProfileIdentifier) {
    return rawSnapshot;
  }

  const effectiveProfileIdentifier = snapshotProfileIdentifier ?? targetProfileIdentifier ?? null;
  /** Gắn profileId đã xác định và cập nhật lại snapshotRevision nếu snapshot gốc thiếu profileId. */
  const withResolvedProfile = (snapshotCandidate) => {
    if (effectiveProfileIdentifier === snapshotCandidate.profileId) return snapshotCandidate;
    const updatedSnapshot = {
      ...snapshotCandidate,
      profileId: effectiveProfileIdentifier,
    };
    return {
      ...updatedSnapshot,
      snapshotRevision: computeCapabilitySnapshotRevision(updatedSnapshot),
    };
  };

  if (rawSnapshot.provider !== 'antigravity' || rawSnapshot.catalog?.completeness !== 'COMPLETE') {
    return withResolvedProfile(rawSnapshot);
  }

  /** Tạo snapshot hợp nhất mới kèm một mã snapshotRevision duy nhất sau khi cập nhật entitlement. */
  const buildMergedSnapshot = (nextEntitlement) => {
    const mergedSnapshot = {
      ...rawSnapshot,
      profileId: effectiveProfileIdentifier,
      entitlement: nextEntitlement,
    };
    return {
      ...mergedSnapshot,
      snapshotRevision: computeCapabilitySnapshotRevision(mergedSnapshot),
    };
  };

  const enrichedEntitlementGroups = enrichAntigravityEntitlementGroups(entitlementGroups, usageSnapshot);
  const isRefreshFailedSnapshot = rawSnapshot.entitlement?.reasonCode === 'USAGE_ENTITLEMENT_REFRESH_FAILED';
  if (isRefreshFailedSnapshot) {
    if (!canHydrateAfterUsageRefreshFailure(rawSnapshot, enrichedEntitlementGroups, usageSnapshot, effectiveNowUtcMs)) {
      return withResolvedProfile(rawSnapshot);
    }
    const matchedAfterFailure = matchAntigravityEntitlementModels(
      rawSnapshot.catalog.models,
      enrichedEntitlementGroups,
      { nowUtcMs: effectiveNowUtcMs },
    );
    if (Array.isArray(rawSnapshot.entitlement?.explicitlyRejectedModels)) {
      matchedAfterFailure.explicitlyRejectedModels = [...rawSnapshot.entitlement.explicitlyRejectedModels];
    }
    return buildMergedSnapshot(matchedAfterFailure);
  }

  const hasUsageSnapshotExpired = Boolean(
    usageSnapshot &&
    enrichedEntitlementGroups &&
    entitlementGroups === usageSnapshot.entitlementGroups &&
    (
      (usageSnapshot.probeStatus !== undefined && usageSnapshot.probeStatus !== 'LIVE') ||
      (entitlementGroups.validUntilUtc === undefined && isAntigravityEntitlementExpired(usageSnapshot, effectiveNowUtcMs))
    ),
  );
  const hasGroupsExpired = Boolean(
    enrichedEntitlementGroups &&
    isAntigravityEntitlementExpired(enrichedEntitlementGroups, effectiveNowUtcMs),
  );
  const hasMissingGroupFreshness = Boolean(
    enrichedEntitlementGroups &&
    enrichedEntitlementGroups.status === 'VERIFIED' &&
    !hasValidAntigravityEntitlementFreshness(enrichedEntitlementGroups, effectiveNowUtcMs),
  );
  const hasExistingEntitlementExpired = Boolean(
    rawSnapshot.entitlement?.status === 'VERIFIED' &&
    (
      isAntigravityEntitlementExpired(rawSnapshot.entitlement, effectiveNowUtcMs) ||
      !hasValidAntigravityEntitlementFreshness(rawSnapshot.entitlement, effectiveNowUtcMs)
    ),
  );

  if (hasGroupsExpired || hasUsageSnapshotExpired || hasMissingGroupFreshness) {
    const expiredEntitlement = {
      source: 'AGY_USAGE_GROUPS',
      status: 'UNVERIFIED',
      verifiedGroupDescriptions: Array.isArray(enrichedEntitlementGroups?.verifiedGroupDescriptions)
        ? [...enrichedEntitlementGroups.verifiedGroupDescriptions]
        : (Array.isArray(rawSnapshot.entitlement?.verifiedGroupDescriptions)
          ? [...rawSnapshot.entitlement.verifiedGroupDescriptions]
          : []),
      verifiedModelIdentifiers: [],
      ...(Array.isArray(rawSnapshot.entitlement?.explicitlyRejectedModels)
        ? { explicitlyRejectedModels: [...rawSnapshot.entitlement.explicitlyRejectedModels] }
        : {}),
      reasonCode: 'ENTITLEMENT_SNAPSHOT_EXPIRED',
    };
    return buildMergedSnapshot(expiredEntitlement);
  }

  if (!enrichedEntitlementGroups) {
    if (hasExistingEntitlementExpired) {
      const expiredExistingEntitlement = {
        source: rawSnapshot.entitlement?.source ?? 'AGY_USAGE_GROUPS',
        status: 'UNVERIFIED',
        verifiedGroupDescriptions: Array.isArray(rawSnapshot.entitlement?.verifiedGroupDescriptions)
          ? [...rawSnapshot.entitlement.verifiedGroupDescriptions]
          : [],
        verifiedModelIdentifiers: [],
        ...(Array.isArray(rawSnapshot.entitlement?.explicitlyRejectedModels)
          ? { explicitlyRejectedModels: [...rawSnapshot.entitlement.explicitlyRejectedModels] }
          : {}),
        reasonCode: 'ENTITLEMENT_SNAPSHOT_EXPIRED',
      };
      return buildMergedSnapshot(expiredExistingEntitlement);
    }
    return withResolvedProfile(rawSnapshot);
  }

  const matchedEntitlement = matchAntigravityEntitlementModels(
    rawSnapshot.catalog.models,
    enrichedEntitlementGroups,
    { nowUtcMs: effectiveNowUtcMs },
  );
  if (Array.isArray(rawSnapshot.entitlement?.explicitlyRejectedModels)) {
    matchedEntitlement.explicitlyRejectedModels = [...rawSnapshot.entitlement.explicitlyRejectedModels];
  }
  return buildMergedSnapshot(matchedEntitlement);
}

/**
 * Chiếu danh sách ModelChoice đầy đủ 3 tầng cho đúng một hồ sơ tài khoản bằng `evaluateModelAvailability`.
 * Bao gồm cả model bị chặn hoặc chưa xác minh quyền để giao diện hiển thị che xám cùng `reasonMessage` chính xác.
 */
export function projectProfileModelChoices({
  profile,
  policy = null,
  projectSecurityClassification = 'STANDARD',
  role = null,
  nowUtcMs = Date.now(),
  capabilitySnapshot = null,
  entitlementGroups = null,
} = {}) {
  const effectivePolicy = resolveEffectivePolicy(policy);
  const effectiveNowUtcMs = Number.isFinite(nowUtcMs) ? nowUtcMs : Date.now();
  const provider = profile?.provider ?? capabilitySnapshot?.provider ?? null;
  const targetProfileIdentifier = typeof profile?.profileId === 'string' && profile.profileId.trim()
    ? profile.profileId.trim()
    : null;
  const rawSnapshot = capabilitySnapshot ?? profile?.capabilities ?? null;
  const snapshotProfileIdentifier = typeof rawSnapshot?.profileId === 'string' && rawSnapshot.profileId.trim()
    ? rawSnapshot.profileId.trim()
    : null;
  const profileIdentifier = targetProfileIdentifier ?? snapshotProfileIdentifier ?? null;
  if (!provider) return [];

  const isSnapshotProfileMismatch = Boolean(
    snapshotProfileIdentifier &&
    targetProfileIdentifier &&
    snapshotProfileIdentifier !== targetProfileIdentifier,
  );
  const workspaceType = VALID_WORKSPACE_TYPES.has(profile?.workspaceType) ? profile.workspaceType : 'UNKNOWN';
  const profileFastMode = VALID_FAST_MODES.has(profile?.fastMode) ? profile.fastMode : undefined;
  const effectiveEntitlementGroups = entitlementGroups ?? profile?.usageSnapshot?.entitlementGroups ?? null;
  const effectiveSnapshot = isSnapshotProfileMismatch
    ? null
    : hydrateAntigravitySnapshotEntitlement(
      rawSnapshot,
      effectiveEntitlementGroups,
      profileIdentifier,
      { nowUtcMs: effectiveNowUtcMs, usageSnapshot: profile?.usageSnapshot ?? null },
    );

  const candidates = new Map();
  const sourceCatalogModels = isSnapshotProfileMismatch
    ? (rawSnapshot?.catalog?.models ?? [])
    : (effectiveSnapshot?.catalog?.models ?? []);
  for (const catalogModel of sourceCatalogModels) {
    const modelIdentifier = String(catalogModel?.modelId ?? catalogModel?.id ?? '').trim();
    if (!modelIdentifier || candidates.has(modelIdentifier)) continue;
    candidates.set(modelIdentifier, {
      modelId: modelIdentifier,
      label: catalogModel?.label ?? catalogModel?.displayName ?? modelIdentifier,
    });
  }
  const configuredModels = effectivePolicy.providers?.[provider]?.models ?? {};
  for (const [modelIdentifier, modelDefinition] of Object.entries(configuredModels)) {
    if (candidates.has(modelIdentifier)) continue;
    candidates.set(modelIdentifier, {
      modelId: modelIdentifier,
      label: modelDefinition?.label ?? modelIdentifier,
    });
  }

  const isComplianceBlocked = ['PROHIBITED', 'POLICY_BLOCKED', 'EXPIRED', 'UNKNOWN'].includes(profile?.complianceStatus);
  const isAuthenticationRequired = profile?.authState === 'AUTH_REQUIRED' || profile?.authState === 'UNAUTHENTICATED';
  const isDisabledProfile = profile?.status !== undefined && profile.status !== 'ACTIVE';

  const choices = [];
  for (const candidate of candidates.values()) {
    const evaluated = evaluateModelAvailability({
      policy: effectivePolicy,
      provider,
      modelId: candidate.modelId,
      modelLabel: candidate.label,
      role,
      workspaceType,
      profileFastMode,
      projectSecurityClassification,
      capabilitySnapshot: effectiveSnapshot,
      nowUtcMs: effectiveNowUtcMs,
    });
    const baseChoice = {
      ...evaluated,
      profileId: profileIdentifier ?? evaluated.profileId ?? null,
    };
    if (baseChoice.status === 'POLICY_BLOCKED') {
      choices.push(baseChoice);
      continue;
    }
    if (isComplianceBlocked) {
      choices.push({
        ...baseChoice,
        status: 'POLICY_BLOCKED',
        reasonCode: 'PROFILE_COMPLIANCE_BLOCKED',
        reasonMessage: profile?.complianceReason ?? 'Hồ sơ đang bị chặn tuân thủ',
        efforts: [],
        defaultEffort: null,
        fastStatus: 'POLICY_BLOCKED',
        fastReasonCode: 'PROFILE_COMPLIANCE_BLOCKED',
      });
      continue;
    }
    if (isDisabledProfile) {
      choices.push({
        ...baseChoice,
        status: 'POLICY_BLOCKED',
        reasonCode: 'PROFILE_DISABLED',
        reasonMessage: 'Hồ sơ đang tạm tắt',
        efforts: [],
        defaultEffort: null,
        fastStatus: 'POLICY_BLOCKED',
        fastReasonCode: 'PROFILE_DISABLED',
      });
      continue;
    }
    if (isSnapshotProfileMismatch) {
      choices.push({
        ...baseChoice,
        status: 'ENTITLEMENT_UNVERIFIED',
        reasonCode: 'SNAPSHOT_PROFILE_MISMATCH',
        reasonMessage: 'Snapshot năng lực không khớp hồ sơ tài khoản, hãy làm mới hồ sơ',
        efforts: [],
        defaultEffort: null,
        fastStatus: 'ENTITLEMENT_UNVERIFIED',
        fastReasonCode: 'SNAPSHOT_PROFILE_MISMATCH',
        snapshotRevision: null,
      });
      continue;
    }
    if (isAuthenticationRequired) {
      choices.push({
        ...baseChoice,
        status: 'ENTITLEMENT_UNVERIFIED',
        reasonCode: 'PROFILE_AUTH_REQUIRED',
        reasonMessage: 'Hồ sơ cần đăng nhập lại trước khi dùng',
        efforts: [],
        defaultEffort: null,
        fastStatus: 'ENTITLEMENT_UNVERIFIED',
        fastReasonCode: 'PROFILE_AUTH_REQUIRED',
      });
      continue;
    }
    const snapshotEntitlementReasonCode = effectiveSnapshot?.entitlement?.reasonCode ?? null;
    if (
      baseChoice.status === 'ENTITLEMENT_UNVERIFIED' &&
      snapshotEntitlementReasonCode &&
      (
        baseChoice.reasonCode === 'ENTITLEMENT_SOURCE_UNVERIFIED' ||
        (
          baseChoice.reasonCode === 'PARTIAL_CATALOG' &&
          (snapshotEntitlementReasonCode === 'WORKSPACE_IDENTITY_MISMATCH' ||
            snapshotEntitlementReasonCode === 'ACCOUNT_IDENTITY_UNVERIFIED')
        )
      )
    ) {
      const reasonMessage = snapshotEntitlementReasonCode === 'ENTITLEMENT_SNAPSHOT_EXPIRED'
        ? 'Dữ liệu nhóm quyền model đã hết hạn, hãy làm mới hồ sơ'
        : snapshotEntitlementReasonCode === 'USAGE_ENTITLEMENT_REFRESH_FAILED'
          ? 'Không làm mới được nhóm quyền từ usage, hãy kiểm tra hoặc làm mới hồ sơ'
          : snapshotEntitlementReasonCode === 'WORKSPACE_IDENTITY_MISMATCH'
            ? 'Workspace xác thực không khớp hồ sơ đã đăng ký, hãy kiểm tra lại đăng nhập'
            : snapshotEntitlementReasonCode === 'ACCOUNT_IDENTITY_UNVERIFIED'
              ? 'Chưa xác minh được danh tính tài khoản Codex, hãy đăng nhập lại'
              : baseChoice.reasonMessage;
      choices.push({
        ...baseChoice,
        reasonCode: snapshotEntitlementReasonCode,
        reasonMessage,
        fastReasonCode: snapshotEntitlementReasonCode,
      });
      continue;
    }
    choices.push(baseChoice);
  }
  return choices;
}

/** Kiểm nhanh Layer 2 policy cho mô hình mock Codex cũ chưa mang schemaVersion 2; tuyệt đối không tự tạo VERIFIED cho Antigravity. */
function evaluateLegacyMockModelPolicy({
  policy,
  provider,
  modelItem,
  workspaceType,
  profileFastMode,
  projectSecurityClassification,
  role,
  nowUtcMs,
}) {
  const modelIdentifier = String(modelItem?.modelId ?? modelItem?.model ?? modelItem?.id ?? '').trim();
  if (!modelIdentifier) return null;
  const resolvedEntitlement = provider === 'codex'
    ? {
      source: 'CODEX_MODEL_LIST',
      status: 'VERIFIED',
      verifiedGroupDescriptions: [],
      verifiedModelIdentifiers: [modelIdentifier],
      reasonCode: null,
    }
    : {
      source: 'UNSUPPORTED_PROVIDER',
      status: 'UNVERIFIED',
      verifiedGroupDescriptions: [],
      verifiedModelIdentifiers: [],
      reasonCode: 'ENTITLEMENT_SOURCE_UNVERIFIED',
    };
  const syntheticSnapshot = buildCapabilitySnapshotV2({
    profileId: null,
    provider,
    transportKind: provider === 'codex' ? 'app_server' : 'native',
    observedAtMilliseconds: nowUtcMs,
    ttlMs: DEFAULT_CAPABILITY_TTL_MILLISECONDS,
    catalogSource: provider === 'codex' ? 'CODEX_MODEL_LIST' : 'AGY_MODELS',
    catalogScope: provider === 'codex' ? 'PROFILE_WORKSPACE' : 'PROFILE_TRANSPORT',
    catalogCompleteness: 'COMPLETE',
    catalogModels: [modelItem],
    entitlement: resolvedEntitlement,
  });
  return evaluateModelAvailability({
    policy,
    provider,
    modelId: modelIdentifier,
    modelLabel: modelItem?.label ?? modelItem?.displayName ?? modelIdentifier,
    role,
    workspaceType,
    profileFastMode,
    projectSecurityClassification,
    capabilitySnapshot: syntheticSnapshot,
    nowUtcMs,
  });
}

/**
 * Tổng hợp năng lực model, effort và Fast 1.5x khả dụng trên toàn Global Account Pool theo đúng kiến trúc 3 tầng.
 * Không coi `capabilities === null` là khả dụng, không union effort xuyên hồ sơ và không OR Fast xuyên hồ sơ.
 */
export function synthesizeGlobalPoolCapabilities(profiles, policy = null, options = {}) {
  const effectivePolicy = resolveEffectivePolicy(policy);
  const projectSecurityClassification = options?.projectSecurityClassification ?? 'STANDARD';
  const role = options?.role ?? null;
  const nowUtcMs = Number.isFinite(options?.nowUtcMs) ? options.nowUtcMs : Date.now();
  const projectIdentifier = options?.projectId ?? null;

  const providerBuckets = {
    codex: {
      provider: 'codex',
      status: 'NO_ACCOUNT',
      capableProfiles: 0,
      activeProfiles: 0,
      fastSupported: false,
      models: [],
    },
    antigravity: {
      provider: 'antigravity',
      status: 'NO_ACCOUNT',
      capableProfiles: 0,
      activeProfiles: 0,
      fastSupported: false,
      models: [],
    },
    claude: {
      provider: 'claude',
      status: 'DEFERRED',
      reason: 'Tạm gác đăng nhập Claude Code.',
      capableProfiles: 0,
      activeProfiles: 0,
      fastSupported: false,
      models: [],
    },
    custom_cli: {
      provider: 'custom_cli',
      status: 'UNSUPPORTED_FUTURE',
      reason: 'Custom CLI đang ở trạng thái mở rộng tương lai, chưa hỗ trợ chạy trực tiếp.',
      capableProfiles: 0,
      activeProfiles: 0,
      fastSupported: false,
      models: [],
    },
  };

  const modelChoicesByProfile = {};
  const modelChoices = [];
  const groupedModelsByProvider = {
    codex: [],
    antigravity: [],
    claude: [],
    custom_cli: [],
  };

  for (const profile of profiles ?? []) {
    if (!profile || !profile.provider) continue;
    const providerBucket = providerBuckets[profile.provider];
    const profileIdentifier = profile.profileId ?? profile.capabilities?.profileId ?? null;
    let choicesForProfile = [];

    if (providerBucket && providerBucket.status !== 'DEFERRED' && providerBucket.status !== 'UNSUPPORTED_FUTURE') {
      choicesForProfile = projectProfileModelChoices({
        profile,
        policy: effectivePolicy,
        projectSecurityClassification,
        role,
        nowUtcMs,
        entitlementGroups: profile.usageSnapshot?.entitlementGroups ?? null,
      });
      if (profileIdentifier) {
        modelChoicesByProfile[profileIdentifier] = choicesForProfile;
      }
      modelChoices.push(...choicesForProfile);
      groupedModelsByProvider[profile.provider].push(...choicesForProfile);
    }

    if (profile.status !== 'ACTIVE') continue;
    if (profile.complianceStatus === 'PROHIBITED' || profile.complianceStatus === 'POLICY_BLOCKED' ||
      profile.complianceStatus === 'EXPIRED' || profile.complianceStatus === 'UNKNOWN') {
      continue;
    }
    if (profile.authState === 'AUTH_REQUIRED' || profile.authState === 'UNAUTHENTICATED') continue;
    if (!providerBucket || providerBucket.status === 'DEFERRED' || providerBucket.status === 'UNSUPPORTED_FUTURE') continue;
    if (projectSecurityClassification === 'WORK_CONFIDENTIAL' && profile.workspaceType === 'PERSONAL') continue;

    providerBucket.activeProfiles += 1;

    // Hồ sơ chưa có CapabilitySnapshot tuyệt đối không được suy diễn là khả dụng.
    if (!profile.capabilities || typeof profile.capabilities !== 'object') {
      continue;
    }

    const workspaceType = VALID_WORKSPACE_TYPES.has(profile.workspaceType) ? profile.workspaceType : 'UNKNOWN';
    const profileFastMode = VALID_FAST_MODES.has(profile.fastMode) ? profile.fastMode : undefined;

    if (profile.capabilities.schemaVersion === 2 || profile.provider === 'antigravity') {
      const availableChoices = choicesForProfile.filter((choice) => choice.status === 'AVAILABLE');
      if (availableChoices.length === 0) continue;

      providerBucket.capableProfiles += 1;
      providerBucket.status = 'CAPABLE';
      for (const choice of availableChoices) {
        const modelFastSupported = choice.fastStatus === 'AVAILABLE';
        if (modelFastSupported) providerBucket.fastSupported = true;
        providerBucket.models.push({
          id: choice.modelId,
          model: choice.modelId,
          modelId: choice.modelId,
          label: choice.label,
          displayName: choice.label,
          provider: choice.provider,
          providerLabel: choice.providerLabel,
          profileId: choice.profileId,
          profileIds: choice.profileId ? [choice.profileId] : [],
          workspaceType,
          supportedEfforts: choice.efforts.map((effortItem) => effortItem.value),
          efforts: choice.efforts,
          defaultEffort: choice.defaultEffort,
          fastSupported: modelFastSupported,
          fastStatus: choice.fastStatus,
          fastReasonCode: choice.fastReasonCode,
          status: choice.status,
          reasonCode: choice.reasonCode,
          snapshotRevision: choice.snapshotRevision,
          policyRevision: choice.policyRevision,
        });
      }
      continue;
    }

    // Nhánh tương thích ngược cho mock profile Codex cũ không có schemaVersion 2, vẫn ép lọc Tầng 2 và không gộp xuyên hồ sơ.
    if (profile.capabilities.capable === false) continue;
    const legacyModels = Array.isArray(profile.capabilities.models) ? profile.capabilities.models : [];
    if (legacyModels.length === 0) continue;
    const callableLegacyEntries = [];
    for (const modelItem of legacyModels) {
      const policyEvaluation = evaluateLegacyMockModelPolicy({
        policy: effectivePolicy,
        provider: profile.provider,
        modelItem,
        workspaceType,
        profileFastMode,
        projectSecurityClassification,
        role,
        nowUtcMs,
      });
      if (!policyEvaluation || policyEvaluation.status !== 'AVAILABLE') continue;
      const modelFastSupported = policyEvaluation.fastStatus === 'AVAILABLE';
      callableLegacyEntries.push({
        id: policyEvaluation.modelId,
        model: policyEvaluation.modelId,
        modelId: policyEvaluation.modelId,
        label: policyEvaluation.label,
        displayName: policyEvaluation.label,
        provider: profile.provider,
        providerLabel: policyEvaluation.providerLabel,
        profileId: profileIdentifier,
        profileIds: profileIdentifier ? [profileIdentifier] : [],
        workspaceType,
        supportedEfforts: policyEvaluation.efforts.map((effortItem) => effortItem.value),
        efforts: policyEvaluation.efforts,
        defaultEffort: policyEvaluation.defaultEffort,
        fastSupported: modelFastSupported,
        fastStatus: policyEvaluation.fastStatus,
        fastReasonCode: policyEvaluation.fastReasonCode,
        status: 'AVAILABLE',
        reasonCode: 'VERIFIED_AVAILABLE',
        snapshotRevision: null,
        policyRevision: effectivePolicy.updatedAt,
      });
    }
    if (callableLegacyEntries.length === 0) continue;
    providerBucket.capableProfiles += 1;
    providerBucket.status = 'CAPABLE';
    for (const entry of callableLegacyEntries) {
      if (entry.fastSupported) providerBucket.fastSupported = true;
      providerBucket.models.push(entry);
    }
  }

  const callableModels = [];
  const providers = {};
  for (const [providerKey, bucket] of Object.entries(providerBuckets)) {
    const effectiveStatus = bucket.status === 'DEFERRED' || bucket.status === 'UNSUPPORTED_FUTURE' || bucket.status === 'CAPABLE'
      ? bucket.status
      : (bucket.activeProfiles > 0 ? 'ENTITLEMENT_UNVERIFIED' : 'NO_ACCOUNT');
    const defaultReason = effectiveStatus === 'CAPABLE'
      ? null
      : effectiveStatus === 'ENTITLEMENT_UNVERIFIED'
        ? 'Chưa xác minh được quyền model cho tài khoản đang hoạt động, hãy làm mới hồ sơ.'
        : 'Chưa có tài khoản khả dụng.';
    providers[providerKey] = {
      provider: providerKey,
      status: effectiveStatus,
      reason: bucket.reason ?? defaultReason,
      capableProfiles: bucket.capableProfiles,
      fastSupported: bucket.fastSupported,
      models: bucket.models,
    };
    callableModels.push(...bucket.models);
  }

  return {
    projectId: projectIdentifier,
    projectSecurityClassification,
    role,
    hasCallableModel: callableModels.length > 0,
    totalCallableModels: callableModels.length,
    providers,
    models: callableModels,
    modelChoices,
    modelChoicesByProfile,
    groupedModelsByProvider,
  };
}
