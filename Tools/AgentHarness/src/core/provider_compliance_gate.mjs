/**
 * Cổng tuân thủ nhà cung cấp và an toàn tài khoản thống nhất (POL-01 đến POL-10).
 * Mọi điểm vào (UI, HTTP API, CLI, Worker, Watchdog, Remote Mobile, Custom Role) đều đi qua cổng này.
 * Nguyên tắc fail-closed: trạng thái UNKNOWN / PROHIBITED / EXPIRED luôn bị chặn cứng;
 * phê duyệt của Owner không bao giờ ghi đè được hành vi PROHIBITED (POL-05).
 */
import { createFileSystemError } from './safe_file_system_operation.mjs';

export const COMPLIANCE_STATUS = Object.freeze({
  ALLOWED: 'ALLOWED',
  CONDITIONAL: 'CONDITIONAL',
  UNKNOWN: 'UNKNOWN',
  PROHIBITED: 'PROHIBITED',
  EXPIRED: 'EXPIRED',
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
  Object.freeze({
    policyKey: 'ANY|ANY|PERSONAL|same_provider_consumer_auto_rotation',
    provider: 'ANY',
    transport: 'ANY',
    planScope: 'PERSONAL',
    operation: 'same_provider_consumer_auto_rotation',
    status: COMPLIANCE_STATUS.PROHIBITED,
    sourceReference: 'BR-011 / OL-2026-12-01-A01 (POLICY_BLOCKED chờ xác nhận điều khoản)',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Chặn tự xoay sang tài khoản cá nhân khác cùng hãng để né Usage Limit (BR-011).',
  }),
  Object.freeze({
    policyKey: 'ANY|ANY|BUSINESS_TO_PERSONAL|cross_workspace_transfer',
    provider: 'ANY',
    transport: 'ANY',
    planScope: 'BUSINESS_TO_PERSONAL',
    operation: 'cross_workspace_transfer',
    status: COMPLIANCE_STATUS.PROHIBITED,
    sourceReference: 'POL-06 / F-24 — Cách ly dữ liệu doanh nghiệp và cá nhân',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Cấm tuyệt đối chuyển ngữ cảnh/dữ liệu BUSINESS hoặc WORK_CONFIDENTIAL sang PERSONAL.',
  }),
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
  Object.freeze({
    policyKey: 'ANY|ANY|ANY|cross_provider_handoff',
    provider: 'ANY',
    transport: 'ANY',
    planScope: 'ANY',
    operation: 'cross_provider_handoff',
    status: COMPLIANCE_STATUS.CONDITIONAL,
    sourceReference: 'POL-06 / OL-2026-12-01-X03 — Chuyển khác hãng cần xác nhận Owner',
    checkedAt: '2026-12-02T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    summary: 'Cho phép chuyển khác hãng khi và chỉ khi có phê duyệt còn hạn khớp phạm vi của Owner.',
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

  if (matchedRule.status === COMPLIANCE_STATUS.PROHIBITED) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: matchedRule.operation === 'same_provider_consumer_auto_rotation'
        ? 'ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED'
        : matchedRule.operation === 'cross_workspace_transfer'
          ? 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED'
          : 'ERROR_COMPLIANCE_PROHIBITED',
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

/**
 * Kiểm tra điều kiện chuyển đổi giữa hai hồ sơ tài khoản (cùng hãng, khác hãng, cách ly BUSINESS -> PERSONAL).
 * Áp dụng đồng nhất POL-04, POL-05, POL-06.
 */
export function evaluateProfileTransitionPolicy({
  sourceProfile,
  targetProfile,
  dataClassification = 'STANDARD',
  crossProviderApproval = null,
  expectedProjectId = null,
  expectedSessionId = null,
  nowMilliseconds = Date.now(),
  revocations = [],
} = {}) {
  if (!sourceProfile || !targetProfile) {
    return {
      allowed: false,
      errorCode: 'ERROR_PROFILE_TRANSITION_INVALID',
      reason: 'Thiếu thông tin hồ sơ nguồn hoặc đích.',
    };
  }

  const sourceWorkspace = String(sourceProfile.workspaceType ?? sourceProfile.workspace_type ?? 'UNKNOWN').toUpperCase();
  const targetWorkspace = String(targetProfile.workspaceType ?? targetProfile.workspace_type ?? 'UNKNOWN').toUpperCase();
  const normalizedDataClass = String(dataClassification ?? 'STANDARD').toUpperCase();

  // Chặn cứng dữ liệu doanh nghiệp / mật công việc sang tài khoản cá nhân (POL-06 / F-24).
  if ((sourceWorkspace === 'BUSINESS' || normalizedDataClass === 'WORK_CONFIDENTIAL') && targetWorkspace !== 'BUSINESS') {
    const decision = evaluateComplianceOperation({
      provider: targetProfile.provider,
      transport: 'official_cli',
      planScope: 'BUSINESS_TO_PERSONAL',
      operation: 'cross_workspace_transfer',
      ownerApproved: true,
      nowMilliseconds,
      revocations,
    });
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED',
      reason: decision.reason,
      ownerOverridePermitted: false,
    };
  }

  const sameProvider = sourceProfile.provider === targetProfile.provider;
  if (sameProvider) {
    if (sourceProfile.profileId === targetProfile.profileId) {
      return { allowed: true, status: COMPLIANCE_STATUS.ALLOWED, errorCode: null, reason: 'Cùng hồ sơ hiện tại.' };
    }
    if (sourceWorkspace !== 'BUSINESS' || targetWorkspace !== 'BUSINESS') {
      return {
        allowed: false,
        status: COMPLIANCE_STATUS.PROHIBITED,
        errorCode: 'ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED',
        reason: 'Chặn tự động xoay tài khoản consumer cùng hãng (BR-011 ở trạng thái POLICY_BLOCKED).',
        ownerOverridePermitted: false,
      };
    }
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED',
      reason: 'Không tự xoay sang tài khoản khác cùng hãng khi chưa có cơ chế chính thức được phê duyệt.',
      ownerOverridePermitted: false,
    };
  }

  // Chuyển khác hãng (Cross-Provider Handoff — POL-06): bắt buộc có bản phê duyệt còn hạn và khớp phạm vi.
  if (!crossProviderApproval || crossProviderApproval.status !== 'APPROVED') {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.CONDITIONAL,
      errorCode: 'ERROR_CROSS_PROVIDER_APPROVAL_REQUIRED',
      reason: 'Chuyển khác hãng bắt buộc xác nhận tường minh từ Owner trên Desktop hoặc Mobile (POL-06).',
      ownerOverridePermitted: true,
    };
  }
  const approvalExpiry = Date.parse(crossProviderApproval.expiresAtUtc ?? crossProviderApproval.expires_at_utc ?? '');
  if (!Number.isFinite(approvalExpiry) || approvalExpiry <= nowMilliseconds) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.EXPIRED,
      errorCode: 'ERROR_CROSS_PROVIDER_APPROVAL_EXPIRED',
      reason: 'Phê duyệt chuyển khác hãng đã hết hạn.',
      ownerOverridePermitted: true,
    };
  }
  const approvalMatchesScope =
    (crossProviderApproval.fromProvider ?? crossProviderApproval.from_provider) === sourceProfile.provider &&
    (crossProviderApproval.toProvider ?? crossProviderApproval.to_provider) === targetProfile.provider &&
    (!expectedProjectId || (crossProviderApproval.projectId ?? crossProviderApproval.project_id) === expectedProjectId) &&
    (!expectedSessionId || (crossProviderApproval.sessionId ?? crossProviderApproval.session_id) === expectedSessionId);
  if (!approvalMatchesScope) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_CROSS_PROVIDER_APPROVAL_SCOPE_MISMATCH',
      reason: 'Phê duyệt chuyển khác hãng không khớp phiên, dự án hoặc cặp nhà cung cấp đích.',
      ownerOverridePermitted: false,
    };
  }

  // Kiểm tra tuân thủ và danh sách thu hồi cho cross_provider_handoff và hồ sơ đích trước khi cho phép (POL-05 / POL-08).
  const handoffCompliance = evaluateComplianceOperation({
    provider: 'ANY',
    transport: 'ANY',
    planScope: 'ANY',
    operation: 'cross_provider_handoff',
    ownerApproved: true,
    nowMilliseconds,
    revocations,
  });
  if (!handoffCompliance.allowed) return handoffCompliance;

  const targetComplianceState = String(targetProfile.complianceStatus ?? targetProfile.compliance_status ?? 'ALLOWED').toUpperCase();
  if (['PROHIBITED', 'POLICY_BLOCKED', 'EXPIRED', 'UNKNOWN'].includes(targetComplianceState)) {
    return {
      allowed: false,
      status: COMPLIANCE_STATUS.PROHIBITED,
      errorCode: 'ERROR_COMPLIANCE_PROHIBITED',
      reason: 'Hồ sơ đích đang ở trạng thái tuân thủ bị chặn.',
      ownerOverridePermitted: false,
    };
  }
  const targetTransport = targetProfile.transport ?? 'official_cli';
  const targetChatCompliance = evaluateComplianceOperation({
    provider: targetProfile.provider,
    transport: targetTransport,
    planScope: targetWorkspace === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL',
    operation: 'interactive_chat',
    ownerApproved: true,
    nowMilliseconds,
    revocations,
  });
  if (!targetChatCompliance.allowed) return targetChatCompliance;

  return {
    allowed: true,
    status: COMPLIANCE_STATUS.ALLOWED,
    errorCode: null,
    reason: 'Chuyển khác hãng hợp lệ theo phê duyệt còn hạn của Owner.',
  };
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
