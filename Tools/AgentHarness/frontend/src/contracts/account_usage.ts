/** Kiểm hồ sơ tài khoản, model và số liệu quota trước khi hiển thị hoặc gửi lựa chọn. */
import { isList, isNonemptyText, isRecord } from './workspace_state.ts';

export const authenticationStateField = 'authState';

export const modelAvailabilityStatuses = [
  'AVAILABLE', 'POLICY_BLOCKED', 'UNSUPPORTED_BY_ACCOUNT', 'ENTITLEMENT_UNVERIFIED',
] as const;
export type ModelAvailabilityStatus = typeof modelAvailabilityStatuses[number];

export const accountQuotaStatuses = ['QUOTA_OK', 'WAIT_RESOURCE', 'QUOTA_THRESHOLD_BLOCKED'] as const;
export type AccountQuotaStatus = typeof accountQuotaStatuses[number];

const sunsetModelIdentifiers = new Set(['gemini-4-argon', 'gemini-pro-orchestrator-argon']);
const hiddenPolicyReasonCodes = new Set(['MODEL_SUNSET', 'CROSS_ECOSYSTEM_BLOCKED']);
const providerLabels: Record<string, string> = { codex: 'Codex', antigravity: 'Antigravity' };

export interface QuotaWindow { remainingPercentage: number; resetAtUtc: string | null; }

export interface OwnerRotationPolicy {
  schemaVersion?: number;
  sameProviderPaidAutoRotationEnabled: boolean;
  thresholdPercent: number;
  jitterMinSeconds: number;
  jitterMaxSeconds: number;
  updatedAtUtc: string | null;
}

export const DEFAULT_OWNER_ROTATION_POLICY: OwnerRotationPolicy = {
  sameProviderPaidAutoRotationEnabled: false,
  thresholdPercent: 10,
  jitterMinSeconds: 20,
  jitterMaxSeconds: 45,
  updatedAtUtc: null,
};

export interface ModelChoiceEffort {
  value: string; status: ModelAvailabilityStatus; reasonCode: string;
  fastStatus: ModelAvailabilityStatus; fastReasonCode: string;
}

export interface ModelChoice {
  profileId: string; provider: string; providerLabel: string; modelId: string; label: string;
  status: ModelAvailabilityStatus; reasonCode: string; reasonMessage: string | null;
  efforts: ModelChoiceEffort[]; defaultEffort: string | null;
  fastStatus: ModelAvailabilityStatus; fastReasonCode: string;
  snapshotRevision: string | null; policyRevision: string;
}

export interface CapabilitySnapshotSummary {
  observedAtUtc: string | null; validUntilUtc: string | null;
  source: string | null; entitlementStatus: string | null; reasonCode: string | null;
}

export type AntigravityPlanBadge = 'ULTRA' | 'PRO' | 'FREE' | 'UNKNOWN';

export interface AccountProfile {
  profileId: string;
  projectId?: string;
  provider: string;
  displayLabel?: string | null;
  accountEmail?: string | null;
  distributionName?: string | null;
  planTier?: string | null;
  planBadge?: AntigravityPlanBadge | null;
  nickname?: string | null;
  emailMasked?: string | null;
  workspaceType?: string | null;
  workspaceName?: string | null;
  status?: string;
  policyStatus?: string;
  [authenticationStateField]?: string;
  capable?: boolean;
  quotaState?: string;
  quotaStatus?: AccountQuotaStatus;
  fastMode?: string | null;
  priority?: number;
  providerPriorityRank?: number | null;
  windows?: Record<string, unknown>;
  staleWindows?: Record<string, unknown> | null;
  staleObservedAtUtc?: string | null;
  quotaStale?: boolean;
  capabilities?: {
    schemaVersion?: number;
    snapshotRevision?: string | null;
    models?: unknown[];
    observedAtUtc?: string | null;
    validUntilUtc?: string | null;
    source?: string | null;
    catalog?: unknown;
    entitlement?: unknown;
  } | null;
  capabilitySnapshot?: CapabilitySnapshotSummary | null;
  modelChoices?: ModelChoice[];
  capabilityVerificationState?: string | null;
  capabilityReasonCode?: string | null;
  lastErrorCode?: string | null;
  updatedAtUtc?: string | null;
}

export type AccountProfileSummary = AccountProfile;

export interface DiscoveredAccount {
  accountKey: string; provider: 'codex' | 'antigravity'; workspaceName: string;
  accountEmail: string | null; emailMasked: string | null; workspaceType: string; status: string;
  providerPriorityRank?: number | null; windows: Record<string, unknown>;
  staleWindows?: Record<string, unknown> | null; staleObservedAtUtc?: string | null; quotaStale?: boolean;
}

export interface AntigravityWindowsSubsystemEnvironment {
  distributionName: string;
  wslVersion: 1 | 2 | null;
  runtimeState: string;
  isWsl2: boolean;
  bindingId: string | null;
  label: string | null;
  status: 'bound' | 'unbound';
  verificationState: 'VERIFIED' | 'UNVERIFIED';
  detectedLinuxUser?: string | null;
  accountEmail?: string | null;
  planTier?: string | null;
  planBadge?: AntigravityPlanBadge | null;
  inspectReason?: string | null;
  hasAntigravityCli?: boolean | null;
  nickname?: string | null;
  inspectedAtUtc?: string | null;
  slotNumber?: number | null;
}

const windowsSubsystemSignInStates = ['STARTING', 'WAITING_FOR_CODE', 'VERIFYING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;

export interface AntigravityWindowsSubsystemSignIn {
  loginId: string;
  distributionName: string;
  linuxUser: string;
  state: typeof windowsSubsystemSignInStates[number];
  authorizationUrl: string | null;
}

export interface AccountModel {
  value: string;
  label: string;
  provider: string;
  efforts: string[];
  fastAvailable: boolean;
  profileIds: string[];
  status?: ModelAvailabilityStatus;
  reasonCode?: string | null;
  reasonMessage?: string | null;
  choicesByProfile?: Record<string, ModelChoice>;
}

/** Trả nhãn hiển thị chuẩn cho nhà cung cấp đang hoạt động. */
export function providerDisplayLabel(provider: string): string {
  return Object.hasOwn(providerLabels, provider) ? (providerLabels[provider] ?? provider) : provider;
}

/** Kiểm trạng thái khả dụng của model theo Hợp đồng tích hợp v1. */
export function isModelAvailabilityStatus(value: unknown): value is ModelAvailabilityStatus {
  return typeof value === 'string' && modelAvailabilityStatuses.some((status) => status === value);
}

/** Kiểm trạng thái hạn mức quota độc lập với quyền model. */
export function isAccountQuotaStatus(value: unknown): value is AccountQuotaStatus {
  return typeof value === 'string' && accountQuotaStatuses.some((status) => status === value);
}

/** Kiểm một mức suy luận gắn với lựa chọn model theo hồ sơ. */
export function isModelChoiceEffort(value: unknown): value is ModelChoiceEffort {
  return isRecord(value) &&
    isNonemptyText(value.value) &&
    isModelAvailabilityStatus(value.status) &&
    typeof value.reasonCode === 'string' &&
    isModelAvailabilityStatus(value.fastStatus) &&
    typeof value.fastReasonCode === 'string';
}

/** Kiểm đầy đủ bản ghi ModelChoice trả về từ backend hoặc tổng hợp capability. */
export function isModelChoice(value: unknown): value is ModelChoice {
  return isRecord(value) &&
    isNonemptyText(value.profileId) &&
    isNonemptyText(value.provider) &&
    typeof value.providerLabel === 'string' &&
    isNonemptyText(value.modelId) &&
    isNonemptyText(value.label) &&
    isModelAvailabilityStatus(value.status) &&
    typeof value.reasonCode === 'string' &&
    (value.reasonMessage === null || typeof value.reasonMessage === 'string') &&
    isList(value.efforts, isModelChoiceEffort) &&
    (value.defaultEffort === null || isNonemptyText(value.defaultEffort)) &&
    isModelAvailabilityStatus(value.fastStatus) &&
    typeof value.fastReasonCode === 'string' &&
    (value.snapshotRevision === null || typeof value.snapshotRevision === 'string') &&
    typeof value.policyRevision === 'string';
}

/** Kiểm bản tóm tắt snapshot capability để hiển thị nguồn và mốc xác minh trên thẻ tài khoản. */
export function isCapabilitySnapshotSummary(value: unknown): value is CapabilitySnapshotSummary {
  return isRecord(value) &&
    (value.observedAtUtc === null || typeof value.observedAtUtc === 'string') &&
    (value.validUntilUtc === null || typeof value.validUntilUtc === 'string') &&
    (value.source === null || typeof value.source === 'string') &&
    (value.entitlementStatus === null || typeof value.entitlementStatus === 'string') &&
    (value.reasonCode === null || typeof value.reasonCode === 'string');
}

/** Loại bỏ tuyệt đối các model đã khai tử, model chéo hệ sinh thái và provider tạm gác. */
export function isDisallowedModel(provider: string, modelId: string): boolean {
  const normalizedProvider = provider.trim().toLowerCase();
  const normalizedModel = modelId.trim().toLowerCase();
  if (!normalizedProvider || !normalizedModel) return true;
  if (normalizedProvider === 'claude' || normalizedProvider === 'custom_cli') return true;
  if (sunsetModelIdentifiers.has(normalizedModel)) return true;
  if (normalizedProvider === 'antigravity' && normalizedModel.startsWith('claude')) return true;
  return false;
}

/** Ẩn hoàn toàn model bị sunset hoặc chặn chéo hệ sinh thái khỏi mọi dropdown. */
export function isModelHiddenFromDropdown(choice: Pick<ModelChoice, 'provider' | 'modelId' | 'status' | 'reasonCode'>): boolean {
  if (isDisallowedModel(choice.provider, choice.modelId)) return true;
  return choice.status === 'POLICY_BLOCKED' && hiddenPolicyReasonCodes.has(choice.reasonCode);
}

/** Tạo nhãn lý do tiếng Việt chuẩn cho option không khả dụng, không bao giờ để undefined. */
export function formatModelUnavailableReason(status: ModelAvailabilityStatus, reasonMessage?: string | null): string {
  if (status === 'UNSUPPORTED_BY_ACCOUNT') return 'Tài khoản này chưa được mở model';
  if (status === 'ENTITLEMENT_UNVERIFIED') return 'Chưa xác minh được quyền, hãy làm mới hồ sơ';
  if (status === 'POLICY_BLOCKED') {
    return isNonemptyText(reasonMessage) ? reasonMessage : 'Bị chặn bởi chính sách';
  }
  return '';
}

/** Tạo nhãn option đầy đủ cho model bị che xám trong dropdown. */
export function formatDisabledModelOptionLabel(label: string, status: ModelAvailabilityStatus, reasonMessage?: string | null): string {
  const safeLabel = isNonemptyText(label) ? label : 'Model không xác định';
  const reason = formatModelUnavailableReason(status, reasonMessage);
  return reason ? `${safeLabel} — ${reason}` : safeLabel;
}

/** Đọc tóm tắt nguồn và thời điểm xác minh capability từ cấu trúc v2 hoặc fixture cũ. */
export function readCapabilitySnapshotSummary(profile: AccountProfile): CapabilitySnapshotSummary {
  if (profile.capabilitySnapshot) return profile.capabilitySnapshot;
  const capabilities = isRecord(profile.capabilities) ? profile.capabilities : null;
  const catalog = capabilities && isRecord(capabilities.catalog) ? capabilities.catalog : null;
  const entitlement = capabilities && isRecord(capabilities.entitlement) ? capabilities.entitlement : null;
  const observedAtUtc = isNonemptyText(capabilities?.observedAtUtc)
    ? capabilities.observedAtUtc
    : isNonemptyText(profile.updatedAtUtc) ? profile.updatedAtUtc : null;
  const validUntilUtc = isNonemptyText(capabilities?.validUntilUtc) ? capabilities.validUntilUtc : null;
  const source = isNonemptyText(entitlement?.source)
    ? entitlement.source
    : isNonemptyText(catalog?.source)
      ? catalog.source
      : isNonemptyText(capabilities?.source) ? capabilities.source : null;
  const entitlementStatus = isNonemptyText(entitlement?.status)
    ? entitlement.status
    : isNonemptyText(profile.capabilityVerificationState) ? profile.capabilityVerificationState : null;
  const reasonCode = isNonemptyText(entitlement?.reasonCode)
    ? entitlement.reasonCode
    : isNonemptyText(profile.capabilityReasonCode)
      ? profile.capabilityReasonCode
      : isNonemptyText(profile.lastErrorCode) ? profile.lastErrorCode : null;
  return { observedAtUtc, validUntilUtc, source, entitlementStatus, reasonCode };
}

/** Chỉ đưa liên kết OAuth Google qua bộ kiểm kiểu trước khi dùng làm href. */
export function isAntigravityWindowsSubsystemSignIn(value: unknown): value is AntigravityWindowsSubsystemSignIn {
  if (!isRecord(value) || !isNonemptyText(value.loginId) || !isNonemptyText(value.distributionName) ||
    !isNonemptyText(value.linuxUser) || !windowsSubsystemSignInStates.some((state) => value.state === state)) return false;
  if (value.authorizationUrl === null) return value.state !== 'WAITING_FOR_CODE';
  if (value.state !== 'WAITING_FOR_CODE' || typeof value.authorizationUrl !== 'string' ||
    !value.authorizationUrl.startsWith('https://accounts.google.com/')) return false;
  try {
    const url = new URL(value.authorizationUrl);
    return url.origin === 'https://accounts.google.com' && url.pathname.startsWith('/o/oauth2/');
  } catch {
    return false;
  }
}

/** Kiểm metadata hiển thị và định danh mờ trước khi tạo đường dẫn gỡ binding. */
export function isAntigravityWindowsSubsystemEnvironment(value: unknown): value is AntigravityWindowsSubsystemEnvironment {
  return isRecord(value) && isNonemptyText(value.distributionName) && isNonemptyText(value.runtimeState) &&
    (value.wslVersion === null || value.wslVersion === 1 || value.wslVersion === 2) &&
    value.isWsl2 === (value.wslVersion === 2) &&
    (value.bindingId === null || typeof value.bindingId === 'string' && /^[a-f0-9]{32}$/u.test(value.bindingId)) &&
    (value.label === null || typeof value.label === 'string') &&
    value.status === (value.bindingId === null ? 'unbound' : 'bound') &&
    (value.verificationState === 'VERIFIED' || value.verificationState === 'UNVERIFIED') &&
    (value.detectedLinuxUser === undefined || value.detectedLinuxUser === null || typeof value.detectedLinuxUser === 'string') &&
    (value.accountEmail === undefined || value.accountEmail === null || typeof value.accountEmail === 'string') &&
    (value.planTier === undefined || value.planTier === null || typeof value.planTier === 'string') &&
    isOptionalAntigravityPlanBadge(value.planBadge) && isOptionalAntigravityNickname(value.nickname) &&
    (value.inspectReason == null || ['NOT_SIGNED_IN', 'INSPECT_TIMEOUT', 'INSPECT_PARSE_FAILED',
      'AGY_NOT_FOUND', 'LINUX_USER_NOT_FOUND'].some((reason) => reason === value.inspectReason)) &&
    (value.hasAntigravityCli == null || typeof value.hasAntigravityCli === 'boolean') &&
    (value.inspectedAtUtc == null || typeof value.inspectedAtUtc === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value.inspectedAtUtc) &&
      Number.isFinite(Date.parse(value.inspectedAtUtc))) &&
    (value.slotNumber == null || typeof value.slotNumber === 'number' &&
      Number.isSafeInteger(value.slotNumber) && value.slotNumber > 0);
}

/** Chấp nhận bốn giá trị do backend cấp, gồm trạng thái chưa xác định. */
function isOptionalAntigravityPlanBadge(value: unknown): boolean {
  return value == null || value === 'ULTRA' || value === 'PRO' || value === 'FREE' || value === 'UNKNOWN';
}

/** Kiểm tên hiển thị nhận qua API trước khi đưa lên thẻ tài khoản. */
function isOptionalAntigravityNickname(value: unknown): boolean {
  return value == null || typeof value === 'string' && value.trim() === value &&
    value.length > 0 && value.length <= 80 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value) &&
    !/[^\s@<>]+@[^\s@<>.]+\.[^\s@<>.]+/u.test(value);
}

/** Kiểm khoảng 0–100 rồi làm tròn phần trăm để hiển thị. Giá trị 0% vẫn là số liệu đã biết. */
export function readQuotaWindow(value: unknown): QuotaWindow | null {
  if (!isRecord(value) || typeof value.remainingPct !== 'number' ||
      !Number.isFinite(value.remainingPct) || value.remainingPct < 0 || value.remainingPct > 100 ||
      !(value.resetAtUtc === null || (typeof value.resetAtUtc === 'string' && Number.isFinite(Date.parse(value.resetAtUtc))))) return null;
  return { remainingPercentage: Math.round(value.remainingPct), resetAtUtc: value.resetAtUtc };
}

/** Kiểm tập cửa sổ hạn mức có ít nhất một số đo 5h hoặc 7d hợp lệ để tránh ghi đè rỗng. */
export function hasAnyValidQuotaWindow(windows: Record<string, unknown> | null | undefined): boolean {
  if (!isRecord(windows)) return false;
  return readQuotaWindow(windows['5h']) !== null || readQuotaWindow(windows['7d']) !== null;
}

/** Giữ lại số đo hiện có khi bản khám phá mới trả cửa sổ rỗng toàn null. */
export function mergeQuotaWindows(
  profileWindows: Record<string, unknown> | null | undefined,
  discoveredWindows: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (hasAnyValidQuotaWindow(discoveredWindows)) return discoveredWindows ?? undefined;
  if (hasAnyValidQuotaWindow(profileWindows)) return profileWindows ?? undefined;
  return (profileWindows ?? discoveredWindows) ?? undefined;
}

/** Đọc chặt chính sách tự xoay tài khoản trả phí cùng hãng từ payload policy hoặc phản hồi bọc. */
export function parseOwnerRotationPolicy(payload: unknown): OwnerRotationPolicy | null {
  if (!isRecord(payload)) return null;
  const candidate = !Object.hasOwn(payload, 'sameProviderPaidAutoRotationEnabled') && isRecord(payload.policy)
    ? payload.policy
    : !Object.hasOwn(payload, 'sameProviderPaidAutoRotationEnabled') && isRecord(payload.rotationPolicy)
      ? payload.rotationPolicy
      : payload;
  const enabled = candidate.sameProviderPaidAutoRotationEnabled;
  const thresholdPercent = candidate.thresholdPercent;
  const jitterMinSeconds = candidate.jitterMinSeconds;
  const jitterMaxSeconds = candidate.jitterMaxSeconds;
  const updatedAtUtc = candidate.updatedAtUtc;
  const schemaVersion = candidate.schemaVersion;
  if (
    typeof enabled !== 'boolean' ||
    typeof thresholdPercent !== 'number' || !Number.isFinite(thresholdPercent) || thresholdPercent < 0 || thresholdPercent > 100 ||
    typeof jitterMinSeconds !== 'number' || !Number.isFinite(jitterMinSeconds) || jitterMinSeconds < 0 ||
    typeof jitterMaxSeconds !== 'number' || !Number.isFinite(jitterMaxSeconds) || jitterMaxSeconds < jitterMinSeconds ||
    (updatedAtUtc !== null && (typeof updatedAtUtc !== 'string' || !Number.isFinite(Date.parse(updatedAtUtc)))) ||
    (schemaVersion !== undefined && (typeof schemaVersion !== 'number' || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1))
  ) return null;
  return {
    ...(schemaVersion !== undefined ? { schemaVersion } : {}),
    sameProviderPaidAutoRotationEnabled: enabled,
    thresholdPercent, jitterMinSeconds, jitterMaxSeconds, updatedAtUtc,
  };
}

/** Kiểm cấu trúc bản ghi cửa sổ hạn mức 5h/7d do backend hoặc bản lưu cũ cung cấp. */
function isQuotaWindowsRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) &&
    Object.values(value).every((windowEntry) => windowEntry === null || readQuotaWindow(windowEntry) !== null);
}

/** Kiểm hồ sơ và các cửa sổ quota được trả kèm, giữ null cho trường hợp chưa đo được. */
export function isAccountProfile(value: unknown): value is AccountProfile {
  if (!isRecord(value) || !isNonemptyText(value.profileId) || !isNonemptyText(value.provider)) return false;
  const optionalText = [
    'displayLabel', 'accountEmail', 'emailMasked', 'workspaceType', 'workspaceName',
    'fastMode', 'capabilityVerificationState', 'capabilityReasonCode', 'lastErrorCode', 'updatedAtUtc', 'distributionName', 'planTier',
  ];
  const optionalStatus = ['projectId', 'status', 'policyStatus', authenticationStateField, 'quotaState'];
  return optionalText.every((field) => value[field] == null || typeof value[field] === 'string') &&
    isOptionalAntigravityPlanBadge(value.planBadge) && isOptionalAntigravityNickname(value.nickname) &&
    optionalStatus.every((field) => value[field] === undefined || typeof value[field] === 'string') &&
    (value.quotaStatus === undefined || isAccountQuotaStatus(value.quotaStatus)) &&
    (value.priority === undefined || (typeof value.priority === 'number' && Number.isSafeInteger(value.priority))) &&
    (value.providerPriorityRank === undefined || value.providerPriorityRank === null ||
      (typeof value.providerPriorityRank === 'number' && Number.isSafeInteger(value.providerPriorityRank) && value.providerPriorityRank >= 1)) &&
    (value.capable === undefined || typeof value.capable === 'boolean') &&
    (value.capabilities == null || (isRecord(value.capabilities) &&
      (value.capabilities.models === undefined || Array.isArray(value.capabilities.models)))) &&
    (value.capabilitySnapshot === undefined || value.capabilitySnapshot === null ||
      isCapabilitySnapshotSummary(value.capabilitySnapshot)) &&
    (value.modelChoices === undefined || isList(value.modelChoices, isModelChoice)) &&
    (value.windows === undefined || isQuotaWindowsRecord(value.windows)) &&
    (value.staleWindows === undefined || value.staleWindows === null || isQuotaWindowsRecord(value.staleWindows)) &&
    (value.staleObservedAtUtc === undefined || value.staleObservedAtUtc === null ||
      (typeof value.staleObservedAtUtc === 'string' && Number.isFinite(Date.parse(value.staleObservedAtUtc)))) &&
    (value.quotaStale === undefined || typeof value.quotaStale === 'boolean');
}

/** Kiểm danh sách đã sắp xếp mà API bể tài khoản trả về. */
export function isAccountProfiles(value: unknown): value is { profiles: AccountProfile[]; rotationPolicy?: OwnerRotationPolicy } {
  return isRecord(value) && isList(value.profiles, isAccountProfile) &&
    new Set(value.profiles.map((profile) => profile.profileId)).size === value.profiles.length &&
    (value.rotationPolicy === undefined || parseOwnerRotationPolicy(value.rotationPolicy) !== null);
}

interface LegacyCatalogRecord {
  modelId: string;
  provider: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  fastSupported: boolean;
  profileIds: string[];
}

/** Đọc mảng model cũ từ capabilities.models hoặc catalog.models và loại bỏ model bị cấm. */
function readLegacyCatalogRecords(rawModels: unknown, defaultProvider?: string): LegacyCatalogRecord[] {
  if (!Array.isArray(rawModels)) return [];
  const entries: unknown[] = rawModels;
  return entries.filter(isRecord).flatMap((entry) => {
    const modelId = isNonemptyText(entry.id) ? entry.id : isNonemptyText(entry.modelId) ? entry.modelId : '';
    const provider = isNonemptyText(entry.provider) ? entry.provider : (defaultProvider ?? '');
    if (!modelId || !provider || isDisallowedModel(provider, modelId)) return [];
    const label = isNonemptyText(entry.displayName)
      ? entry.displayName
      : isNonemptyText(entry.label) ? entry.label : modelId;
    const efforts = isList(entry.supportedEfforts, isNonemptyText)
      ? [...new Set(entry.supportedEfforts)]
      : (isList(entry.efforts, isNonemptyText) ? [...new Set(entry.efforts)] : []);
    const defaultEffort = efforts.length === 0
      ? null
      : (isNonemptyText(entry.defaultEffort) && efforts.includes(entry.defaultEffort)
        ? entry.defaultEffort
        : (efforts[0] ?? null));
    const profileIds = isList(entry.profileIds, isNonemptyText) ? entry.profileIds : [];
    return [{
      modelId,
      provider,
      label,
      efforts,
      defaultEffort,
      fastSupported: entry.fastSupported === true,
      profileIds,
    }];
  });
}

/** Tạo ModelChoice dự phòng an toàn cho fixture cũ chưa trả sẵn modelChoices. */
function buildFallbackModelChoice(
  profile: AccountProfile,
  record: LegacyCatalogRecord,
  status: ModelAvailabilityStatus,
  reasonCode: string,
  reasonMessage: string | null = null,
  snapshotRevision: string | null = null,
): ModelChoice {
  const fastAvailable = status === 'AVAILABLE' &&
    profile.provider === 'codex' &&
    record.fastSupported &&
    profile.policyStatus !== 'UNKNOWN' &&
    profile.workspaceType !== 'PERSONAL';
  const fastStatus: ModelAvailabilityStatus = fastAvailable ? 'AVAILABLE' : 'POLICY_BLOCKED';
  const fastReasonCode = fastAvailable ? 'OK' : 'FAST_UNSUPPORTED';
  return {
    profileId: profile.profileId,
    provider: profile.provider,
    providerLabel: providerDisplayLabel(profile.provider),
    modelId: record.modelId,
    label: record.label,
    status,
    reasonCode,
    reasonMessage,
    efforts: record.efforts.map((effortValue) => ({
      value: effortValue,
      status,
      reasonCode,
      fastStatus,
      fastReasonCode,
    })),
    defaultEffort: status === 'AVAILABLE' ? record.defaultEffort : null,
    fastStatus,
    fastReasonCode,
    snapshotRevision,
    policyRevision: 'legacy-fallback',
  };
}

/** Xác định trạng thái fallback đúng hợp đồng v1 cho model đọc từ catalog khi thiếu modelChoices. */
function resolveCatalogFallbackStatus(
  profile: AccountProfile,
  record: LegacyCatalogRecord,
  profileCapabilities: Record<string, unknown> | null,
  catalogRecord: Record<string, unknown> | null,
  entitlementRecord: Record<string, unknown> | null,
): {
  status: ModelAvailabilityStatus;
  reasonCode: string;
  reasonMessage: string | null;
} {
  const entitlementStatus = isNonemptyText(entitlementRecord?.status)
    ? entitlementRecord.status
    : isNonemptyText(profile.capabilitySnapshot?.entitlementStatus)
      ? profile.capabilitySnapshot.entitlementStatus
      : null;
  const entitlementReasonCode = isNonemptyText(entitlementRecord?.reasonCode)
    ? entitlementRecord.reasonCode
    : isNonemptyText(profile.capabilitySnapshot?.reasonCode)
      ? profile.capabilitySnapshot.reasonCode
      : null;
  const unverifiedOrFailedEntitlement = entitlementStatus === 'UNVERIFIED' || entitlementStatus === 'FAILED';
  if (unverifiedOrFailedEntitlement) {
    return {
      status: 'ENTITLEMENT_UNVERIFIED',
      reasonCode: entitlementReasonCode ?? (profile.provider === 'antigravity'
        ? 'MISSING_FROM_USAGE_QUOTA_GROUP'
        : 'CAPABILITY_UNVERIFIED'),
      reasonMessage: 'Chưa xác minh được quyền, hãy làm mới hồ sơ',
    };
  }
  const isAntigravitySnapshotV2 = profile.provider === 'antigravity' &&
    (profileCapabilities?.schemaVersion === 2 || catalogRecord !== null || entitlementRecord !== null);
  if (isAntigravitySnapshotV2) {
    if (entitlementStatus !== 'VERIFIED') {
      return {
        status: 'ENTITLEMENT_UNVERIFIED',
        reasonCode: entitlementReasonCode ?? 'MISSING_FROM_USAGE_QUOTA_GROUP',
        reasonMessage: 'Chưa xác minh được quyền, hãy làm mới hồ sơ',
      };
    }
    if (entitlementRecord && isList(entitlementRecord.explicitlyRejectedModels, isNonemptyText) &&
      entitlementRecord.explicitlyRejectedModels.includes(record.modelId)) {
      return {
        status: 'UNSUPPORTED_BY_ACCOUNT',
        reasonCode: 'EXPLICIT_ENTITLEMENT_REJECTED',
        reasonMessage: 'Tài khoản này chưa được mở model',
      };
    }
    if (entitlementRecord && Array.isArray(entitlementRecord.verifiedModelIdentifiers)) {
      const verifiedModels = isList(entitlementRecord.verifiedModelIdentifiers, isNonemptyText)
        ? entitlementRecord.verifiedModelIdentifiers
        : [];
      if (!verifiedModels.includes(record.modelId)) {
        return {
          status: 'ENTITLEMENT_UNVERIFIED',
          reasonCode: entitlementReasonCode ?? 'MISSING_FROM_USAGE_QUOTA_GROUP',
          reasonMessage: 'Chưa xác minh được quyền, hãy làm mới hồ sơ',
        };
      }
    }
  }
  return { status: 'AVAILABLE', reasonCode: 'OK', reasonMessage: null };
}

/** Đọc modelChoices theo từng hồ sơ từ payload v2 và fallback an toàn từ capabilities.models cho fixture cũ. */
export function readProfileModelChoices(result: unknown, profiles: AccountProfile[]): Record<string, ModelChoice[]> {
  const choicesByProfile: Record<string, ModelChoice[]> = {};
  const explicitByProfile = new Map<string, Map<string, ModelChoice>>();

  /** Lưu choice hợp lệ không thuộc danh sách cấm vào đúng hồ sơ. */
  function registerExplicitChoice(choice: ModelChoice) {
    if (isDisallowedModel(choice.provider, choice.modelId)) return;
    let mapForProfile = explicitByProfile.get(choice.profileId);
    if (!mapForProfile) {
      mapForProfile = new Map<string, ModelChoice>();
      explicitByProfile.set(choice.profileId, mapForProfile);
    }
    if (!mapForProfile.has(choice.modelId)) mapForProfile.set(choice.modelId, choice);
  }

  for (const profile of profiles) {
    for (const choice of profile.modelChoices ?? []) {
      registerExplicitChoice(choice);
    }
  }
  if (isRecord(result)) {
    if (isList(result.modelChoices, isModelChoice)) {
      for (const choice of result.modelChoices) registerExplicitChoice(choice);
    }
    if (isRecord(result.capabilities) && isList(result.capabilities.modelChoices, isModelChoice)) {
      for (const choice of result.capabilities.modelChoices) registerExplicitChoice(choice);
    }
    if (isRecord(result.choicesByProfile)) {
      for (const entry of Object.values(result.choicesByProfile)) {
        if (isList(entry, isModelChoice)) {
          for (const choice of entry) registerExplicitChoice(choice);
        }
      }
    }
  }

  const capabilitiesContainer = isRecord(result) && isRecord(result.capabilities) ? result.capabilities : result;
  const poolLegacyRecords = isRecord(capabilitiesContainer)
    ? readLegacyCatalogRecords(capabilitiesContainer.models)
    : [];

  for (const profile of profiles) {
    const explicitChoices = explicitByProfile.get(profile.profileId);
    if (explicitChoices && explicitChoices.size > 0) {
      choicesByProfile[profile.profileId] = [...explicitChoices.values()];
      continue;
    }

    const profileCapabilities = isRecord(profile.capabilities) ? profile.capabilities : null;
    const catalogRecord = profileCapabilities && isRecord(profileCapabilities.catalog) ? profileCapabilities.catalog : null;
    const entitlementRecord = profileCapabilities && isRecord(profileCapabilities.entitlement) ? profileCapabilities.entitlement : null;
    const snapshotRevision = isNonemptyText(profileCapabilities?.snapshotRevision)
      ? profileCapabilities.snapshotRevision
      : null;

    const rawProfileModels = profileCapabilities?.models ?? catalogRecord?.models;
    const profileLegacyRecords = readLegacyCatalogRecords(rawProfileModels, profile.provider);
    const providerPoolRecords = poolLegacyRecords.filter((record) => record.provider === profile.provider);
    const resolvedChoices = new Map<string, ModelChoice>();

    for (const record of profileLegacyRecords) {
      const resolved = resolveCatalogFallbackStatus(profile, record, profileCapabilities, catalogRecord, entitlementRecord);
      resolvedChoices.set(
        record.modelId,
        buildFallbackModelChoice(profile, record, resolved.status, resolved.reasonCode, resolved.reasonMessage, snapshotRevision),
      );
    }
    for (const record of providerPoolRecords) {
      if (resolvedChoices.has(record.modelId)) continue;
      const explicitlyIncluded = record.profileIds.includes(profile.profileId);
      const unattributed = record.profileIds.length === 0 && profile.capable !== false;
      if (explicitlyIncluded || unattributed) {
        const resolved = resolveCatalogFallbackStatus(profile, record, profileCapabilities, catalogRecord, entitlementRecord);
        resolvedChoices.set(
          record.modelId,
          buildFallbackModelChoice(profile, record, resolved.status, resolved.reasonCode, resolved.reasonMessage, snapshotRevision),
        );
      } else if (profile.capabilities == null && profile.capable === false) {
        resolvedChoices.set(
          record.modelId,
          buildFallbackModelChoice(
            profile,
            record,
            'ENTITLEMENT_UNVERIFIED',
            'CAPABILITY_UNVERIFIED',
            'Chưa xác minh được quyền, hãy làm mới hồ sơ',
            snapshotRevision,
          ),
        );
      } else if (profileLegacyRecords.length > 0 || record.profileIds.length > 0) {
        resolvedChoices.set(
          record.modelId,
          buildFallbackModelChoice(
            profile,
            record,
            'UNSUPPORTED_BY_ACCOUNT',
            'NOT_IN_AUTHENTICATED_CATALOG',
            'Tài khoản này chưa được mở model',
            snapshotRevision,
          ),
        );
      }
    }
    choicesByProfile[profile.profileId] = [...resolvedChoices.values()];
  }

  for (const [profileId, mapForProfile] of explicitByProfile.entries()) {
    if (!Object.hasOwn(choicesByProfile, profileId)) {
      choicesByProfile[profileId] = [...mapForProfile.values()];
    }
  }

  return choicesByProfile;
}

const statusPriorityOrder: Record<ModelAvailabilityStatus, number> = {
  AVAILABLE: 0,
  ENTITLEMENT_UNVERIFIED: 1,
  UNSUPPORTED_BY_ACCOUNT: 2,
  POLICY_BLOCKED: 3,
};

/** Đọc model khả dụng từ modelChoices và capability của bể, loại bỏ model sunset và chéo hệ sinh thái. */
export function readAccountModels(value: unknown, profiles?: AccountProfile[]): AccountModel[] {
  const resolvedProfiles = profiles ?? (isAccountProfiles(value) ? value.profiles : []);
  const choicesByProfile = readProfileModelChoices(value, resolvedProfiles);
  const aggregated = new Map<string, {
    value: string;
    label: string;
    provider: string;
    efforts: string[];
    fastAvailable: boolean;
    profileIds: string[];
    choices: Record<string, ModelChoice>;
  }>();

  const capabilities = isRecord(value) && isRecord(value.capabilities) ? value.capabilities : value;
  const legacyRecords = isRecord(capabilities) ? readLegacyCatalogRecords(capabilities.models) : [];
  for (const record of legacyRecords) {
    aggregated.set(`${record.provider}:${record.modelId}`, {
      value: record.modelId,
      label: record.label,
      provider: record.provider,
      efforts: [...record.efforts],
      fastAvailable: record.fastSupported,
      profileIds: [...record.profileIds],
      choices: {},
    });
  }

  for (const profileChoices of Object.values(choicesByProfile)) {
    for (const choice of profileChoices) {
      if (isModelHiddenFromDropdown(choice)) continue;
      const compositeKey = `${choice.provider}:${choice.modelId}`;
      let entry = aggregated.get(compositeKey);
      const availableEfforts = choice.efforts
        .filter((effortEntry) => effortEntry.status === 'AVAILABLE')
        .map((effortEntry) => effortEntry.value);
      const fallbackEfforts = choice.efforts.map((effortEntry) => effortEntry.value);
      const resolvedEfforts = availableEfforts.length > 0 ? availableEfforts : fallbackEfforts;
      if (!entry) {
        entry = {
          value: choice.modelId,
          label: choice.label,
          provider: choice.provider,
          efforts: resolvedEfforts,
          fastAvailable: choice.fastStatus === 'AVAILABLE',
          profileIds: [],
          choices: {},
        };
        aggregated.set(compositeKey, entry);
      } else if (availableEfforts.length > 0) {
        entry.efforts = [...new Set([...availableEfforts, ...entry.efforts])];
      }
      entry.choices[choice.profileId] = choice;
      if (choice.status === 'AVAILABLE') {
        if (!entry.profileIds.includes(choice.profileId)) entry.profileIds.push(choice.profileId);
        if (choice.fastStatus === 'AVAILABLE') entry.fastAvailable = true;
      } else {
        entry.profileIds = entry.profileIds.filter((identifier) => identifier !== choice.profileId);
      }
    }
  }

  return [...aggregated.values()].map((entry) => {
    const choiceList = Object.values(entry.choices);
    const bestChoice = choiceList.reduce<ModelChoice | null>((selected, candidate) => {
      if (!selected) return candidate;
      return statusPriorityOrder[candidate.status] < statusPriorityOrder[selected.status] ? candidate : selected;
    }, null);
    return {
      value: entry.value,
      label: entry.label,
      provider: entry.provider,
      efforts: entry.efforts,
      fastAvailable: entry.fastAvailable,
      profileIds: entry.profileIds,
      ...(bestChoice ? {
        status: bestChoice.status,
        reasonCode: bestChoice.reasonCode,
        reasonMessage: bestChoice.reasonMessage,
        choicesByProfile: entry.choices,
      } : {}),
    };
  });
}
