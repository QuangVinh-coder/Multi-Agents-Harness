/**
 * Cổng tuân thủ nhà cung cấp và an toàn tài khoản thống nhất (POL-01 đến POL-10).
 * Mọi điểm vào (UI, HTTP API, CLI, Worker, Watchdog, Remote Mobile, Custom Role) đều đi qua cổng này.
 * Nguyên tắc fail-closed: trạng thái UNKNOWN / PROHIBITED / EXPIRED luôn bị chặn cứng;
 * Công tắc A18 chỉ áp dụng cho mục quota trả phí cùng hãng được đánh dấu vùng xám.
 */
import { createFileSystemError } from './safe_file_system_operation.mjs';

export { verifyResumeContextFreshness } from './session_authority_manager.mjs';
export { evaluateLaneOwnerBlock } from './steering_router.mjs';

export const COMPLIANCE_STATUS = Object.freeze({
  ALLOWED: 'ALLOWED',
  CONDITIONAL: 'CONDITIONAL',
  UNKNOWN: 'UNKNOWN',
  PROHIBITED: 'PROHIBITED',
  EXPIRED: 'EXPIRED',
  POLICY_BLOCKED: 'POLICY_BLOCKED',
});

/** Danh mục quy tắc tuân thủ chính thức gắn nguồn tài liệu và ngày kiểm chứng (POL-01). */
export const DEFAULT_COMPLIANCE_REGISTRY = Object.freeze([
  Object.freeze({
    policyKey: 'codex|official_cli|PERSONAL|interactive_chat',
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'PERSONAL',
    operation: 'interactive_chat',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'https://developers.openai.com/codex/cli',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Chạy codex.exe chính thức trên tài khoản cá nhân trong phạm vi giới hạn bình thường.',
  }),
  Object.freeze({
    policyKey: 'codex|official_cli|BUSINESS|interactive_chat',
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'BUSINESS',
    operation: 'interactive_chat',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'https://developers.openai.com/codex/cli',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Chạy codex.exe chính thức trên workspace doanh nghiệp có cách ly dữ liệu.',
  }),
  Object.freeze({
    policyKey: 'codex|official_cli|ANY|usage_probe',
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'ANY',
    operation: 'usage_probe',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'codex-cli 0.170.0 app-server account/rateLimits/read',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Đọc hạn mức chính thức qua JSON-RPC app-server, không gửi suy luận.',
  }),
  Object.freeze({
    policyKey: 'codex|official_cli|ANY|workspace_discovery',
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'ANY',
    operation: 'workspace_discovery',
    status: COMPLIANCE_STATUS.CONDITIONAL,
    sourceReference: 'codex-cli 0.170.0 experimental accountSession/list',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Khám phá workspace theo Phương án A (cô lập app-server theo workspace) hoặc Phương án B.',
  }),
  Object.freeze({
    policyKey: 'antigravity|wsl_isolated|PERSONAL|interactive_chat',
    provider: 'antigravity',
    transport: 'wsl_isolated',
    planScope: 'PERSONAL',
    operation: 'interactive_chat',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'Antigravity CLI 1.5.21 + WSL2 per-account systemd isolation',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Chạy agy chính thức trong môi trường WSL cô lập đã xác minh accountDigest.',
  }),
  Object.freeze({
    policyKey: 'antigravity|official_cli|PERSONAL|interactive_chat',
    provider: 'antigravity',
    transport: 'official_cli',
    planScope: 'PERSONAL',
    operation: 'interactive_chat',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'Antigravity CLI 1.5.21 single-account Windows runtime',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Chạy agy.exe đơn tài khoản khi chưa bật cấu hình đa hồ sơ WSL.',
  }),
  Object.freeze({
    policyKey: 'antigravity|official_cli|ANY|usage_probe',
    provider: 'antigravity',
    transport: 'official_cli',
    planScope: 'ANY',
    operation: 'usage_probe',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'Antigravity CLI 1.5.21 /usage --output-format json',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Đọc hạn mức chính thức bằng lệnh /usage, không gửi suy luận.',
  }),
  Object.freeze({
    policyKey: 'antigravity|wsl_isolated|ANY|usage_probe',
    provider: 'antigravity',
    transport: 'wsl_isolated',
    planScope: 'ANY',
    operation: 'usage_probe',
    status: COMPLIANCE_STATUS.ALLOWED,
    sourceReference: 'Antigravity CLI 1.5.21 WSL verified identity + /usage',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Đọc hạn mức trong WSL sau khi xác minh accountDigest.',
  }),
  ...[
    ['antigravity', 'wsl_isolated'],
    ['antigravity', 'windows_native'],
    ['codex', 'official_cli'],
  ].map(([provider, transport]) => Object.freeze({
    policyKey: provider + '|' + transport + '|PAID|same_provider_quota_auto_rotation',
    provider,
    transport,
    planScope: 'PAID',
    operation: 'same_provider_quota_auto_rotation',
    status: COMPLIANCE_STATUS.PROHIBITED,
    evidenceStatus: 'UNVERIFIED_GRAY_AREA',
  })),
  Object.freeze({
    policyKey: 'ANY|raw_token_extraction|ANY|ANY',
    provider: 'ANY',
    transport: 'raw_token_extraction',
    planScope: 'ANY',
    operation: 'ANY',
    status: COMPLIANCE_STATUS.PROHIBITED,
    sourceReference: 'POL-02 — Cấm trích xuất OAuth token thô hoặc raw inference proxy',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Tuyệt đối cấm trích xuất raw OAuth token ngoài runtime chính thức của hãng.',
  }),
]);

/** Tìm mục tuân thủ khớp cụ thể nhất trong danh mục (chính xác trước, wildcard ANY sau). */
function findMatchingComplianceRule(registry, { provider, transport, planScope, operation }) {
  const normalizedProvider = String(provider ?? 'ANY').trim().toLowerCase();
  const normalizedTransport = String(transport ?? 'ANY').trim().toLowerCase();
  const normalizedScope = String(planScope ?? 'ANY').trim().toUpperCase();
  const normalizedOperation = String(operation ?? 'ANY').trim().toLowerCase();

  let bestRule = null;
  let bestSpecificityScore = -1;

  for (const rule of registry) {
    const providerMatch = rule.provider === 'ANY' || rule.provider.toLowerCase() === normalizedProvider;
    const transportMatch = rule.transport === 'ANY' || rule.transport.toLowerCase() === normalizedTransport;
    const scopeMatch = rule.planScope === 'ANY' || rule.planScope.toUpperCase() === normalizedScope;
    const operationMatch = rule.operation === 'ANY' || rule.operation.toLowerCase() === normalizedOperation;
    if (!providerMatch || !transportMatch || !scopeMatch || !operationMatch) continue;

    const specificityScore =
      (rule.provider === 'ANY' ? 0 : 8) +
      (rule.transport === 'ANY' ? 0 : 4) +
      (rule.planScope === 'ANY' ? 0 : 2) +
      (rule.operation === 'ANY' ? 0 : 1);
    if (specificityScore > bestSpecificityScore) {
      bestSpecificityScore = specificityScore;
      bestRule = rule;
    }
  }
  return bestRule;
}

/** Kiểm tra một mục thu hồi tuân thủ (gồm cả wildcard ANY trên 4 trường phân cách bằng |) có khớp thao tác hay không. */
function doesRevocationMatchOperation(revocationKey, { provider, transport, planScope, operation }) {
  if (typeof revocationKey !== 'string' || !revocationKey.trim()) return false;
  const trimmedKey = revocationKey.trim();
  const normalizedProvider = String(provider ?? 'ANY').trim().toLowerCase();
  const normalizedTransport = String(transport ?? 'ANY').trim().toLowerCase();
  const normalizedScope = String(planScope ?? 'ANY').trim().toUpperCase();
  const normalizedOperation = String(operation ?? 'ANY').trim().toLowerCase();
  if (trimmedKey === `*:${normalizedOperation}` || trimmedKey.toLowerCase() === `${normalizedProvider}:${normalizedOperation}`) {
    return true;
  }
  const parts = trimmedKey.split('|');
  if (parts.length !== 4) return false;
  const [ruleProvider, ruleTransport, ruleScope, ruleOperation] = parts.map((segment) => segment.trim());
  const providerMatches = ruleProvider.toUpperCase() === 'ANY' || ruleProvider.toLowerCase() === normalizedProvider;
  const transportMatches = ruleTransport.toUpperCase() === 'ANY' || ruleTransport.toLowerCase() === normalizedTransport;
  const scopeMatches = ruleScope.toUpperCase() === 'ANY' || ruleScope.toUpperCase() === normalizedScope;
  const operationMatches = ruleOperation.toUpperCase() === 'ANY' || ruleOperation.toLowerCase() === normalizedOperation;
  return providerMatches && transportMatches && scopeMatches && operationMatches;
}

/**
 * Đánh giá một thao tác theo Cổng Tuân thủ (POL-01, POL-05, POL-08).
 * Trả quyết định fail-closed và không cho phép Owner ghi đè trạng thái PROHIBITED.
 */
export function evaluateComplianceOperation({
  provider,
  transport = 'official_cli',
  planScope = 'PERSONAL',
  operation,
  ownerApproved = false,
  nowMilliseconds = Date.now(),
  registry = DEFAULT_COMPLIANCE_REGISTRY,
  revocations = [],
} = {}) {
  // Tách quota khỏi cổng thao tác CLI để wildcard hay xác nhận Owner không thể mở quyền xoay.
  if (operation === 'same_provider_quota_auto_rotation') {
    return evaluateQuotaPolicy({ provider, transport, planType: planScope, nowMilliseconds, registry, revocations });
  }
  const normalizedOperation = String(operation ?? '').toLowerCase();
  if (normalizedOperation === 'cross_provider_handoff' ||
    normalizedOperation === 'raw_token_extraction' || String(transport).toLowerCase() === 'raw_token_extraction') {
    return { allowed: false, status: COMPLIANCE_STATUS.PROHIBITED, ownerOverridePermitted: false,
      errorCode: normalizedOperation === 'cross_provider_handoff'
        ? 'ERROR_CROSS_PROVIDER_HANDOFF_REMOVED' : 'ERROR_COMPLIANCE_PROHIBITED' };
  }
  const exactPolicyKey = `${String(provider ?? 'ANY').toLowerCase()}|${String(transport ?? 'ANY').toLowerCase()}|${String(planScope ?? 'ANY').toUpperCase()}|${String(operation ?? 'ANY').toLowerCase()}`;
  const matchedRevocation = (revocations ?? []).find((revocationItem) =>
    doesRevocationMatchOperation(revocationItem?.policyKey, { provider, transport, planScope, operation }),
  );
  if (matchedRevocation) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_COMPLIANCE_REVOKED',
      policyKey: matchedRevocation.policyKey,
      reason: matchedRevocation.reason || 'Đường chạy đã bị thu hồi tuân thủ.',
      ownerOverridePermitted: false,
    };
  }

  const matchedRule = findMatchingComplianceRule(registry, { provider, transport, planScope, operation });
  if (!matchedRule) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.UNKNOWN,
      errorCode: 'ERROR_COMPLIANCE_UNKNOWN_POLICY',
      policyKey: exactPolicyKey,
      reason: 'Không tìm thấy metadata tuân thủ đã kiểm chứng cho thao tác này (fail-closed).',
      ownerOverridePermitted: false,
    };
  }

  const expiresAtMilliseconds = Date.parse(matchedRule.expiresAt ?? '');
  if (!Number.isFinite(expiresAtMilliseconds) || expiresAtMilliseconds <= nowMilliseconds) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.EXPIRED,
      errorCode: 'ERROR_COMPLIANCE_METADATA_EXPIRED',
      policyKey: matchedRule.policyKey,
      sourceReference: matchedRule.sourceReference,
      checkedAt: matchedRule.checkedAt,
      expiresAt: matchedRule.expiresAt,
      reason: 'Metadata tuân thủ nhà cung cấp đã hết hạn; tạm dừng an toàn chờ xác minh lại (POL-08).',
      ownerOverridePermitted: false,
    };
  }

  if (!isRunnableAccountComplianceStatus(matchedRule.status)) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_COMPLIANCE_PROHIBITED',
      policyKey: matchedRule.policyKey,
      sourceReference: matchedRule.sourceReference,
      checkedAt: matchedRule.checkedAt,
      reason: matchedRule.summary,
      ownerOverridePermitted: false,
    };
  }

  if (matchedRule.status === COMPLIANCE_STATUS.CONDITIONAL && ownerApproved !== true) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.CONDITIONAL,
      errorCode: 'ERROR_OWNER_APPROVAL_REQUIRED',
      policyKey: matchedRule.policyKey,
      sourceReference: matchedRule.sourceReference,
      checkedAt: matchedRule.checkedAt,
      reason: matchedRule.summary,
      ownerOverridePermitted: true,
    };
  }

  return {
    allowed: true,
    status: matchedRule.status,
    errorCode: null,
    policyKey: matchedRule.policyKey,
    sourceReference: matchedRule.sourceReference,
    checkedAt: matchedRule.checkedAt,
    expiresAt: matchedRule.expiresAt,
    reason: matchedRule.summary,
    ownerOverridePermitted: false,
  };
}

/** Chỉ hồ sơ được phép hoặc có điều kiện đã đăng ký mới được đưa vào đường chạy. */
export function isRunnableAccountComplianceStatus(status) {
  return status === COMPLIANCE_STATUS.ALLOWED || status === COMPLIANCE_STATUS.CONDITIONAL;
}

/** Kiểm dữ liệu theo phân loại dự án và workspace đích, kể cả ở lần chạy đầu. */
export function evaluateDataBoundaryPolicy({ dataClassification = 'STANDARD', targetWorkspace } = {}) {
  if (dataClassification === 'STANDARD' ||
    (dataClassification === 'WORK_CONFIDENTIAL' && targetWorkspace === 'BUSINESS')) {
    return { allowed: true, status: COMPLIANCE_STATUS.ALLOWED, errorCode: null };
  }
  return {
    allowed: false,
    status: COMPLIANCE_STATUS.PROHIBITED,
    errorCode: 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED',
    ownerOverridePermitted: false,
  };
}

/** Chuẩn hóa gói từ số đo chính thức; gói lạ giữ trạng thái chưa xác minh. */
export function classifyAccountQuotaPlan(planType) {
  const normalized = String(planType ?? '').trim().toUpperCase();
  if (normalized === 'FREE') return 'FREE';
  if (['PAID', 'PLUS', 'PRO', 'GO', 'TEAM', 'BUSINESS', 'ENTERPRISE', 'EDU',
    'PROLITE', 'PROMAX', 'SELF_SERVE_BUSINESS_PROLITE', 'SELF_SERVE_BUSINESS_USAGE_BASED',
    'ENT26', 'ENTERPRISE_CBP_AUTOMATION', 'ENTERPRISE_CBP_USAGE_BASED', 'EDU_PLUS', 'EDU_PRO',
    'ULTRA', 'GOOGLE_AI_PLUS', 'GOOGLE_AI_PRO', 'GOOGLE_AI_ULTRA'].includes(normalized)) return 'PAID';
  return 'UNKNOWN';
}

/** Chỉ mở tự xoay quota theo đúng khóa hãng, transport và bằng chứng còn hiệu lực. */
export function evaluateQuotaPolicy({ provider, transport, planType, sourceProvider = provider,
  nowMilliseconds = Date.now(), registry = DEFAULT_COMPLIANCE_REGISTRY, revocations = [],
  ownerOptInSameProviderPaidRotation = false } = {}) {
  const operation = 'same_provider_quota_auto_rotation';
  const planScope = classifyAccountQuotaPlan(planType);
  const policyKey = provider + '|' + transport + '|' + planScope + '|' + operation;
  const prohibit = (errorCode) => ({
    allowed: false, status: COMPLIANCE_STATUS.PROHIBITED, errorCode, policyKey, ownerOverridePermitted: false,
  });
  if (sourceProvider !== provider) return prohibit('ERROR_CROSS_PROVIDER_HANDOFF_REMOVED');
  if (planScope !== 'PAID') return prohibit('ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
  if (revocations.some((item) => doesRevocationMatchOperation(item?.policyKey,
    { provider, transport, planScope, operation }))) return prohibit('ERROR_COMPLIANCE_REVOKED');

  const evidence = registry.find((item) => item.policyKey === policyKey);
  if (ownerOptInSameProviderPaidRotation === true && DEFAULT_COMPLIANCE_REGISTRY.includes(evidence) &&
    evidence.evidenceStatus === 'UNVERIFIED_GRAY_AREA') {
    return { allowed: true, status: COMPLIANCE_STATUS.ALLOWED, errorCode: null, policyKey,
      reason: 'OWNER_OPT_IN_OL_2026_12_04_A18' };
  }
  const verifiedAt = Date.parse(evidence?.verifiedAtUtc);
  const expiresAt = Date.parse(evidence?.expiresAtUtc);
  if (evidence?.status !== COMPLIANCE_STATUS.ALLOWED || evidence.evidenceStatus !== 'VERIFIED_COMPLIANT' ||
    evidence.revokedAtUtc != null || evidence.revoked === true ||
    !Number.isFinite(verifiedAt) || verifiedAt > nowMilliseconds || !(expiresAt > nowMilliseconds)) {
    return prohibit('ERROR_POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED');
  }
  return { allowed: true, status: COMPLIANCE_STATUS.ALLOWED, errorCode: null, policyKey };
}

/** Ưu tiên hồ sơ đủ quota đã được kiểm model/effort ở điểm gọi và đã qua hai chính sách. */
export function selectNextPaidProfileByPriority(candidates, { sourceProvider, dataClassification,
  minimumRemainingPercentage = 10, nowMilliseconds, registry, revocations, ownerOptInSameProviderPaidRotation } = {}) {
  return candidates.filter(({ profile, snapshot, transport, modelSupported }) =>
    profile.status === 'ACTIVE' && isRunnableAccountComplianceStatus(profile.compliance_status) &&
    modelSupported === true && snapshot?.probeStatus === 'LIVE' && snapshot.ordinaryUsageAllowed === true &&
    ['5h', '7d'].every((windowName) => {
      const percentage = snapshot.windows?.[windowName]?.remainingPct;
      return Number.isFinite(percentage) && percentage > minimumRemainingPercentage && percentage <= 100;
    }) &&
    evaluateDataBoundaryPolicy({ dataClassification, targetWorkspace: profile.workspace_type }).allowed &&
    evaluateQuotaPolicy({ provider: profile.provider, transport, planType: snapshot.planType,
      sourceProvider, nowMilliseconds, registry, revocations, ownerOptInSameProviderPaidRotation }).allowed)
    .sort((first, second) => second.profile.priority - first.profile.priority ||
      first.profile.profile_id.localeCompare(second.profile.profile_id))[0]?.profile ?? null;
}

/** Phân loại lỗi runtime của CLI nhà cung cấp về trạng thái dừng an toàn chuẩn (POL-04). */
export function classifyProviderRuntimeError(errorMessage = '', exitCode = null) {
  const normalizedMessage = String(errorMessage ?? '').toLowerCase();
  if (/\b(?:suspended|banned|policy[\s_-]?violation|account\s+disabled|terms\s+of\s+service)\b/u.test(normalizedMessage)) {
    return { category: 'POLICY_SUSPENDED', nextState: 'POLICY_BLOCKED', retryable: false };
  }
  if (/\b(?:out\s+of\s+credits|insufficient\s+credits|credit\s+balance)\b/u.test(normalizedMessage)) {
    return { category: 'OUT_OF_CREDITS', nextState: 'PAUSED_QUOTA', retryable: false };
  }
  if (/\b(?:usage_limit_exceeded|usage\s+limit|quota\s+exceeded|rate\s+limit\s+reached)\b/u.test(normalizedMessage)) {
    return { category: 'USAGE_LIMIT_EXCEEDED', nextState: 'WAIT_RESOURCE', retryable: false };
  }
  if (/\b(?:429|too\s+many\s+requests|temporarily\s+rate\s+limited)\b/u.test(normalizedMessage)) {
    return { category: 'TRANSIENT_429', nextState: 'WAIT_RESOURCE', retryable: true };
  }
  if (/\b(?:401|unauthorized|auth_required|login\s+required|token\s+expired|not\s+logged\s+in)\b/u.test(normalizedMessage)) {
    return { category: 'AUTH_EXPIRED', nextState: 'AUTH_REQUIRED', retryable: false };
  }
  return {
    category: exitCode === 0 ? 'NONE' : 'RUNTIME_ERROR',
    nextState: exitCode === 0 ? 'READY' : 'FAILED',
    retryable: false,
  };
}

/** Tạo lỗi chuẩn có mã từ kết quả kiểm tra tuân thủ khi bị từ chối. */
export function assertComplianceAllowed(decision) {
  if (decision?.allowed) return decision;
  throw createFileSystemError(decision?.errorCode ?? 'ERROR_COMPLIANCE_PROHIBITED', {
    complianceStatus: decision?.status ?? COMPLIANCE_STATUS.PROHIBITED,
    reason: decision?.reason ?? 'Thao tác bị chặn bởi Cổng Tuân thủ.',
  });
}
