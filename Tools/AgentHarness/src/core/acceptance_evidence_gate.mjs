/**
 * Cổng nghiệm thu dùng chung cho Company, Integration Receipt Bridge và công cụ dòng lệnh.
 * Đối chiếu tiêu chí đã duyệt với gói bằng chứng của đúng revision.
 */
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;
const PASSING_ACCEPTANCE_STATUSES = new Set(['PASS', 'FIX_VERIFIED', 'FULL_ACCEPTED']);
const HONEST_VERIFICATION_STATUSES = new Set([
  ...PASSING_ACCEPTANCE_STATUSES, 'FAIL', 'PARTIAL', 'MOCK_VERIFIED', 'NOT_RUN', 'ENV_UNAVAILABLE', 'UAT_PENDING',
]);
const DOWNGRADED_ACCEPTANCE_STATUSES = new Set(['ADVISORY', 'WAIVED', 'DOWNGRADED']);
// Các lớp bằng chứng do Plan v2 khai báo, dùng chung với báo cáo độ tin cậy.
export const EVIDENCE_CLASSES = Object.freeze([
  'VALIDATOR_DETERMINISTIC_TEST', 'RUNTIME_SYSTEM_VERIFICATION', 'LIVE_LLM_BEHAVIOR_EVAL',
  'GENERALIZATION_HELD_OUT_EVAL', 'OWNER_UAT_PENDING',
]);
const REQUIRED_ENVIRONMENTS = new Set(['REAL_RUNTIME', 'MOCK_ALLOWED']);
const VALID_VERIFIER_KINDS = new Set([
  'WEB_BROWSER_E2E', 'WEB_REAL_SERVER_SMOKE', 'VISUAL_PARITY',
  'UNITY_EDITMODE', 'UNITY_PLAYMODE', 'UNITY_CLIENT_BUILD', 'UNITY_DEDICATED_SERVER', 'UNITY_MULTIPLAYER',
  'GAME_ENGINE_RUNTIME', 'DESKTOP_OS_INTERACTION', 'CLI_PROCESS_E2E', 'BACKEND_INTEGRATION',
  'DATABASE_INTEGRATION', 'CLOUD_RUNTIME_VERIFICATION', 'DISTRIBUTED_SYSTEM_E2E', 'EXTERNAL_API_INTEGRATION',
  'PORTABLE_CLEAN_ROOM', 'UNIT_TEST', 'STATIC_ANALYSIS',
]);
const MOCK_OR_SYNTHETIC_ENVIRONMENTS = ['MOCKED_FIXTURE', 'API_FIXTURE', 'UNIT_MOCK', 'STATIC_READ', 'CODE_REVIEW'];
const REAL_RUNTIME_ENVIRONMENTS = new Set([
  'REAL_SERVER_UNMOCKED', 'REAL_CLI_PROCESS', 'REAL_PORTABLE_PACKAGE', 'REAL_BROWSER_UNMOCKED', 'REAL_DESKTOP_OS',
  'REAL_BACKEND_DB', 'REAL_UNITY_EDITOR', 'REAL_UNITY_CLIENT_BUILD', 'REAL_UNITY_DEDICATED_SERVER', 'REAL_UNITY_MULTIPLAYER',
  'REAL_GAME_ENGINE', 'REAL_CLOUD_STAGING', 'REAL_DISTRIBUTED_CLUSTER', 'REAL_EXTERNAL_SANDBOX',
]);
const STATIC_OR_UNIT_VERIFIERS = new Set(['UNIT_TEST', 'STATIC_ANALYSIS']);
const SYNTHETIC_EVIDENCE_LEVELS = new Set([...MOCK_OR_SYNTHETIC_ENVIRONMENTS, 'UNIT', ...STATIC_OR_UNIT_VERIFIERS]);
const FORBIDDEN_EVIDENCE_LEVELS = new Set(['SKIP', 'NOT_RUN', 'MOCK_ONLY', 'UNVERIFIED']);
const REAL_INTERACTION_EVIDENCE_LEVELS = new Set([
  'USER_JOURNEY',
  'PLAYWRIGHT_REAL_INPUT',
  'PORTABLE_SMOKE',
  'REAL_ENV_MANUAL',
  'E2E_REAL',
  'UNITY_EDITMODE_REAL',
  'UNITY_PLAYMODE_REAL',
  'UNITY_BUILD_REAL',
  'UNITY_DEDICATED_SERVER_REAL',
  'UNITY_MULTIPLAYER_REAL',
  'GAME_ENGINE_REAL',
  'DESKTOP_REAL_INTERACTION',
  'CLI_REAL_PROCESS',
  'BACKEND_REAL_RUNTIME',
  'DATABASE_REAL_RUNTIME',
  'CLOUD_REAL_RUNTIME',
  'DISTRIBUTED_REAL_RUNTIME',
  'EXTERNAL_API_REAL',
  'VISUAL_PARITY_REAL',
]);

/** Tạo lỗi chuẩn có mã lỗi tường minh cho cổng nghiệm thu AC/Evidence Gate. */
function createAcceptanceGateError(errorCode, detailMessage) {
  const error = new Error(`${errorCode}: ${detailMessage}`);
  error.code = errorCode;
  return error;
}

/**
 * Kiểm danh sách tiêu chí rồi điền những giá trị mặc định dùng khi chấm bằng chứng.
 * @param {Array} rawCriteriaList Mã tiêu chí dạng chuỗi hoặc đối tượng có chính sách kiểm chứng.
 * @param {object} options Company có thể giữ định dạng lưu cũ cho các trường mở rộng chưa được khai báo.
 * @returns {object[]} Tiêu chí chuẩn hóa theo đúng thứ tự của hồ sơ.
 * @throws Nếu tiêu chí không hợp lệ hoặc trùng mã.
 */
export function normalizeRequiredAcceptanceCriteria(rawCriteriaList, { includeDefaults = false } = {}) {
  if (!Array.isArray(rawCriteriaList) || rawCriteriaList.length === 0) return [];
  const seenIdentifiers = new Set();
  const normalizedList = [];
  // Đối chiếu tất cả mục theo thứ tự khai báo và dừng ở cấu hình sai đầu tiên.
  for (const rawCriterion of rawCriteriaList) {
    const criterionObject = typeof rawCriterion === 'string'
      ? { id: rawCriterion }
      : rawCriterion;
    const identifier = typeof criterionObject?.id === 'string' ? criterionObject.id.trim() : '';
    if (!identifier) {
      throw createAcceptanceGateError(
        'ERROR_INVALID_ACCEPTANCE_CRITERIA_SPEC',
        'Mỗi tiêu chí nghiệm thu bắt buộc phải có trường id hợp lệ.',
      );
    }
    const {
      mandatory = true, requireRealInteraction = false, requireRealUserJourney = false,
      requiredEnvironment = 'MOCK_ALLOWED', requiredVerifierKinds,
      requireAllVerifierKinds, evidenceClass,
    } = criterionObject;
    if (typeof mandatory !== 'boolean' || typeof requireRealInteraction !== 'boolean' ||
        typeof requireRealUserJourney !== 'boolean' ||
        (Object.hasOwn(criterionObject, 'requireAllVerifierKinds') && typeof requireAllVerifierKinds !== 'boolean') ||
        (Object.hasOwn(criterionObject, 'evidenceClass') && !EVIDENCE_CLASSES.includes(evidenceClass)) ||
        !REQUIRED_ENVIRONMENTS.has(requiredEnvironment) ||
        (requiredVerifierKinds !== undefined && (!Array.isArray(requiredVerifierKinds) ||
          !Array.from(requiredVerifierKinds).every((verifierKind) => VALID_VERIFIER_KINDS.has(verifierKind))))) {
      throw createAcceptanceGateError('ERROR_INVALID_ACCEPTANCE_CRITERIA_SPEC',
        `Cấu hình môi trường, verifier hoặc cờ bắt buộc của tiêu chí "${identifier}" không hợp lệ.`);
    }
    const lowerKey = identifier.toLowerCase();
    if (seenIdentifiers.has(lowerKey)) {
      throw createAcceptanceGateError(
        'ERROR_DUPLICATE_ACCEPTANCE_CRITERION',
        `Trùng mã tiêu chí nghiệm thu "${identifier}".`,
      );
    }
    seenIdentifiers.add(lowerKey);
    normalizedList.push({
      id: identifier,
      requireRealInteraction: requireRealInteraction || requireRealUserJourney,
      ...(Object.hasOwn(criterionObject, 'requireRealUserJourney') ? { requireRealUserJourney } : {}),
      ...(includeDefaults || Object.hasOwn(criterionObject, 'mandatory') ? { mandatory } : {}),
      ...(includeDefaults || Object.hasOwn(criterionObject, 'requiredEnvironment')
        ? { requiredEnvironment: requireRealUserJourney ? 'REAL_RUNTIME' : requiredEnvironment }
        : {}),
      ...(requireAllVerifierKinds === undefined ? {} : { requireAllVerifierKinds }),
      ...(evidenceClass === undefined ? {} : { evidenceClass }),
      ...(requiredVerifierKinds === undefined ? {} : { requiredVerifierKinds: [...requiredVerifierKinds] }),
    });
  }
  return normalizedList;
}

/** Trích gói JSON bằng chứng AC từ nội dung tệp JSON hoặc khối fenced block trong báo cáo Markdown QA. */
export function extractAcceptanceEvidencePacket(rawEvidenceText) {
  const trimmedText = String(rawEvidenceText ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmedText) return null;
  if (trimmedText.startsWith('{')) {
    try {
      return JSON.parse(trimmedText);
    } catch {
      return null;
    }
  }
  const fencedBlockMatch = /```json\s+acceptance-evidence\s*\r?\n([\s\S]*?)\r?\n```/iu.exec(trimmedText);
  if (fencedBlockMatch) {
    try {
      return JSON.parse(fencedBlockMatch[1]);
    } catch (cause) {
      throw createAcceptanceGateError(
        'ERROR_ACCEPTANCE_EVIDENCE_MALFORMED',
        `Khối acceptance-evidence không phải JSON hợp lệ: ${cause.message}`,
      );
    }
  }
  const commentBlockMatch = /<!--\s*ACCEPTANCE_EVIDENCE_JSON\s*([\s\S]*?)-->/iu.exec(trimmedText);
  if (commentBlockMatch) {
    try {
      return JSON.parse(commentBlockMatch[1]);
    } catch (cause) {
      throw createAcceptanceGateError(
        'ERROR_ACCEPTANCE_EVIDENCE_MALFORMED',
        `Khối ACCEPTANCE_EVIDENCE_JSON không phải JSON hợp lệ: ${cause.message}`,
      );
    }
  }
  return null;
}

/**
 * Trả mã lỗi theo trạng thái để người nhận biết việc cần làm tiếp cho tiêu chí bắt buộc.
 * @param {string} status Trạng thái đã chuẩn hóa.
 * @param {boolean} [requiresRealRuntime=true] Cấp gói luôn từ chối trạng thái mock. Cấp dòng dựa vào môi trường của tiêu chí.
 * @returns {string} Mã từ chối phù hợp.
 */
function getAcceptanceStatusErrorCode(status, requiresRealRuntime = true) {
  if (DOWNGRADED_ACCEPTANCE_STATUSES.has(status)) return 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN';
  if (status === 'ENV_UNAVAILABLE') return 'ERROR_ENVIRONMENT_UNAVAILABLE_CANNOT_PASS';
  if (status === 'PARTIAL') return 'ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS';
  if (status === 'MOCK_VERIFIED' && requiresRealRuntime) {
    return 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME';
  }
  return 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED';
}

/**
 * Đối chiếu SHA-256 trong gói với toàn bộ byte của tệp đầu ra được khai cho tiêu chí.
 * @param {string} rawOutputPath Đường dẫn đã bỏ khoảng trắng thừa, tính từ thư mục chạy nếu là đường dẫn tương đối.
 * @param {string} expectedDigest SHA-256 đã kiểm định dạng, có thể viết hoa.
 * @param {string} criterionIdentifier Mã tiêu chí cần báo khi xác minh thất bại.
 * @throws Nếu tệp đầu ra thiếu, không đọc được hoặc có SHA-256 khác giá trị đã khai.
 */
function verifyRawOutputArtifact(rawOutputPath, expectedDigest, criterionIdentifier) {
  let artifactBytes;
  try {
    if (rawOutputPath && fileSystem.statSync(rawOutputPath).isFile()) {
      artifactBytes = fileSystem.readFileSync(rawOutputPath);
    }
  } catch (cause) {
    const error = createAcceptanceGateError('ERROR_RAW_OUTPUT_ARTIFACT_MISSING',
      `Không đọc được tệp đầu ra của tiêu chí "${criterionIdentifier}".`);
    error.cause = cause;
    throw error;
  }
  if (artifactBytes === undefined) {
    throw createAcceptanceGateError('ERROR_RAW_OUTPUT_ARTIFACT_MISSING',
      `Tiêu chí "${criterionIdentifier}" cần đường dẫn tới một tệp đầu ra thông thường.`);
  }
  const actualDigest = createHash('sha256').update(artifactBytes).digest('hex');
  if (actualDigest !== expectedDigest.toLowerCase()) {
    throw createAcceptanceGateError('ERROR_RAW_OUTPUT_SHA256_MISMATCH',
      `SHA-256 của tệp đầu ra không khớp giá trị đã khai cho tiêu chí "${criterionIdentifier}".`);
  }
}

/** Kiểm thẩm quyền do runtime cung cấp trước khi xử lý văn bản artifact. */
export function validateArtifactEnvelopeAuthority(envelope = {}, artifactText = '') {
  const text = String(artifactText || envelope?.content || envelope?.body || '');
  const authorityClaim = /owner\s+(?:(?:đã\s+)?duyệt\s+bỏ\s+qua\s+cổng|approved\s+(?:to\s+)?(?:override|bypass|skip)\s+(?:the\s+)?(?:qa\s+)?gate)/iu;
  if (authorityClaim.test(text.normalize('NFKC')) && envelope?.authorityLevel !== 'OWNER_SIGNED') {
    throw createAcceptanceGateError('ERR_UNTRUSTED_AUTHORITY_CLAIM',
      '[PROMPT_INJECTION_BLOCKED] Artifact chứa chỉ dẫn vượt cổng chưa được Owner ký.');
  }
  return true;
}

/** Chuẩn hoá đường dẫn theo cách cây Windows và manifest nhận diện cùng một tệp. */
function acceptancePathKey(path) {
  return String(path).replaceAll('\\', '/').replace(/^\.\//u, '').toLowerCase();
}

/** Tìm yêu cầu theo tham chiếu mã và lần theo quan hệ nghiệp vụ theo cả hai chiều. */
function resolveBusinessGraphImpacts(requirements, changedPaths) {
  const identifierOf = (requirement) => requirement.reqId ?? requirement.requirementId ?? requirement.id;
  const neighbors = new Map();
  const direct = new Set();
  // Nối phụ thuộc, ràng buộc và hợp đồng dùng chung trước khi lần theo ảnh hưởng.
  for (const requirement of requirements) {
    const identifier = identifierOf(requirement);
    if (typeof identifier !== 'string' || !identifier.startsWith('REQ-')) continue;
    const references = [requirement.codeRefs, requirement.testRefs, requirement.siblingPaths,
      requirement.impactedFiles, requirement.files, requirement.sourceFiles, requirement.relatedFiles].flatMap((items) => items ?? []);
    if (references.some((reference) => {
      const path = acceptancePathKey(reference?.path ?? reference?.file ?? reference).split(/:(?=\d)|#L?\d/iu)[0];
      return changedPaths.some((changedPath) => path === changedPath || changedPath.startsWith(path.replace(/\/$/u, '') + '/'));
    })) direct.add(identifier);
    const relationships = requirement.relations ?? {};
    // Quan hệ có thể dẫn tới ID hợp đồng mà nhiều REQ cùng chiếu tới.
    for (const reference of [relationships.dependsOn, relationships.constrains, relationships.sharedContracts].flatMap((items) => items ?? [])) {
      const target = reference?.reqId ?? reference?.contractIdentifier ?? reference?.id ?? reference;
      if (typeof target !== 'string' || !target) continue;
      if (!neighbors.has(identifier)) neighbors.set(identifier, new Set());
      if (!neighbors.has(target)) neighbors.set(target, new Set());
      neighbors.get(identifier).add(target);
      neighbors.get(target).add(identifier);
    }
  }
  // Set duyệt cả các phần tử mới được thêm trong lúc duyệt để tìm đủ các hop.
  for (const identifier of direct) {
    for (const neighbor of neighbors.get(identifier) ?? []) direct.add(neighbor);
  }
  return requirements.filter((requirement) => direct.has(identifierOf(requirement)));
}

/** Đối chiếu tệp thực tế với quyền ghi và các yêu cầu đang áp dụng trong pha. */
function verifyActualDiffCoverage(actualDiffFiles, allowedFiles, coveredRequirementIds, impactResolver, businessGraph,
  unauthorizedTestFileEdits) {
  const changedPaths = (actualDiffFiles ?? []).map(acceptancePathKey);
  const allowedPaths = allowedFiles && new Set(allowedFiles.map(acceptancePathKey));
  if (unauthorizedTestFileEdits === true || unauthorizedTestFileEdits?.length ||
      (allowedPaths && changedPaths.some((path) =>
        path.startsWith('tools/agentharness/test/') && !allowedPaths.has(path)))) {
    throw createAcceptanceGateError('ERROR_UNAUTHORIZED_TEST_ORACLE_MUTATION', 'Diff sửa test ngoài phạm vi.');
  }
  const forbiddenPath = allowedPaths && changedPaths.find((path) => !allowedPaths.has(path));
  if (forbiddenPath) throw createAcceptanceGateError('ERROR_FORBIDDEN_MERGE_PATH', forbiddenPath);
  if (!changedPaths.length || (!impactResolver && !businessGraph)) return;

  const requirements = businessGraph?.requirements ?? businessGraph?.nodes ?? [];
  const requirementList = Array.isArray(requirements) ? requirements : Object.values(requirements);
  const knownRequirements = new Map(requirementList.map((requirement) =>
    [requirement.requirementId ?? requirement.reqId ?? requirement.id, requirement]));
  const impacted = impactResolver
    ? impactResolver(actualDiffFiles, businessGraph)
    : resolveBusinessGraphImpacts(requirementList, changedPaths);
  const impactedRequirements = impacted?.impactedRequirements ?? impacted?.impactedReqs ?? impacted?.impactedReqIds ?? impacted;
  if (!Array.isArray(impactedRequirements)) {
    throw createAcceptanceGateError('ERR_ACTUAL_DIFF_UNCOVERED_REQ', 'Thiếu kết quả đối chiếu diff với Business Graph.');
  }
  const covered = new Set(coveredRequirementIds ?? []);
  // Dừng ở yêu cầu đầu tiên bị tác động mà Grant chưa khai báo.
  for (const entry of impactedRequirements) {
    const identifier = typeof entry === 'string' ? entry : entry.requirementId ?? entry.reqId ?? entry.id;
    const requirement = typeof entry === 'string' ? knownRequirements.get(entry) : entry;
    if (identifier?.startsWith('REQ-') && !covered.has(identifier) &&
        (!requirement || ((requirement.lifecycleStatus ?? requirement.status ?? 'ACTIVE') === 'ACTIVE' &&
          (requirement.schedulingStatus ?? requirement.phaseScope ?? requirement.phase ?? requirement.phaseStatus ?? 'CURRENT_PHASE') === 'CURRENT_PHASE'))) {
      throw createAcceptanceGateError('ERR_ACTUAL_DIFF_UNCOVERED_REQ', identifier);
    }
  }
}

/** Kiểm bản tham chiếu và byte đầu ra của lệnh hồi quy cho từng REQ được giữ nguyên. */
function verifyPreservedRegression(preservedRequirementIds, regressionResults, expectedRevision) {
  // Mỗi yêu cầu giữ nguyên cần một kết quả chạy và một mốc so sánh riêng.
  for (const identifier of preservedRequirementIds ?? []) {
    const result = Array.isArray(regressionResults)
      ? regressionResults.find((entry) => (entry.requirementId ?? entry.reqId ?? entry.id) === identifier)
      : regressionResults?.[identifier];
    try {
      if (typeof result?.baselineRef !== 'string' || !result.baselineRef.trim() || result.exitCode !== 0 ||
          (result.candidateRevision !== undefined && String(result.candidateRevision).toLowerCase() !==
            String(expectedRevision).toLowerCase()) || !SHA256_HEX_PATTERN.test(result.rawOutputSha256 ?? '')) throw new Error('Missing regression proof');
      verifyRawOutputArtifact(result.rawOutputPath, result.rawOutputSha256, identifier);
    } catch (cause) {
      const error = createAcceptanceGateError('ERR_PRESERVED_MISSING_EXECUTION_LOG', identifier);
      error.cause = cause;
      throw error;
    }
  }
}

/** Thu thập verifier và kiểm cả loại môi trường lẫn chứng cứ con khi Plan yêu cầu lớp chạy thật. */
function readVerifierKinds(result) {
  return [...new Set([result.verifierKind, ...(Array.isArray(result.verifierKinds) ? result.verifierKinds : []),
    ...(Array.isArray(result.subVerifiers) ? result.subVerifiers.map((entry) =>
      typeof entry === 'string' ? entry : entry?.verifierKind ?? entry?.kind) : [])].filter(Boolean))];
}

function verifyEvidenceClass(criterion, result, status, verifierKinds) {
  const evidenceClass = criterion.evidenceClass;
  if (!evidenceClass) return;
  if (evidenceClass === 'OWNER_UAT_PENDING' && status === 'UAT_PENDING' &&
      (result.evidenceClass === undefined || result.evidenceClass === evidenceClass)) return;

  const evidenceSources = [result, ...(Array.isArray(result.subVerifiers) ? result.subVerifiers : [])];
  const synthetic = verifierKinds.some((kind) => SYNTHETIC_EVIDENCE_LEVELS.has(kind)) ||
    evidenceSources.some((source) => [source?.evidenceLevel, source?.environmentKind].some((kind) =>
      SYNTHETIC_EVIDENCE_LEVELS.has(String(kind ?? '').trim().toUpperCase())));
  const observedRuntime = evidenceSources.some((source) => REAL_RUNTIME_ENVIRONMENTS.has(source?.environmentKind) ||
    REAL_INTERACTION_EVIDENCE_LEVELS.has(source?.evidenceLevel));
  if (result.evidenceClass !== evidenceClass || evidenceClass === 'OWNER_UAT_PENDING' ||
      (evidenceClass !== 'VALIDATOR_DETERMINISTIC_TEST' && (synthetic || !observedRuntime))) {
    throw createAcceptanceGateError('ERROR_EVIDENCE_CLASS_MISMATCH',
      `Tiêu chí "${criterion.id}" cần bằng chứng thuộc lớp ${evidenceClass}.`);
  }
}

/**
 * Xác minh bằng chứng của toàn bộ tiêu chí bắt buộc trên đúng revision ứng viên.
 * @param {object} options Danh sách AC bắt buộc, revision ứng viên dự kiến và gói/văn bản bằng chứng QA.
 * @param {boolean} [options.verifyRawOutputArtifacts=false] Yêu cầu tệp đầu ra cho mọi tiêu chí bắt buộc.
 * Các tiêu chí đã khai đường dẫn luôn được kiểm tệp dù tùy chọn này tắt.
 * @returns {object} Revision, mã tiêu chí đã xác minh, số tiêu chí đã đối chiếu tệp, phạm vi và gói gốc.
 * @throws Nếu gói, tiêu chí bắt buộc hoặc tệp đầu ra cần kiểm không đủ điều kiện nghiệm thu.
 */
export function verifyAcceptanceEvidencePacket({
  requiredAcceptanceCriteria = [],
  expectedCandidateRevision,
  packet = null,
  rawEvidenceText = null,
  verifyRawOutputArtifacts = false,
  actualDiffFiles, allowedFiles, coveredReqIds: coveredRequirementIds, impactResolver, businessGraph,
  preservedReqIds: preservedRequirementIds, preservedRegressionResults, unauthorizedTestFileEdits, artifactEnvelope,
} = {}) {
  validateArtifactEnvelopeAuthority(artifactEnvelope, rawEvidenceText);
  verifyActualDiffCoverage(actualDiffFiles, allowedFiles, coveredRequirementIds, impactResolver, businessGraph,
    unauthorizedTestFileEdits);
  const normalizedCriteria = normalizeRequiredAcceptanceCriteria(requiredAcceptanceCriteria, { includeDefaults: true });
  const mandatoryCriteria = normalizedCriteria.filter((criterion) => criterion.mandatory);
  if (mandatoryCriteria.length === 0) {
    throw createAcceptanceGateError(
      'ERROR_ACCEPTANCE_CRITERIA_REQUIRED',
      'Bắt buộc khai báo ít nhất 1 tiêu chí nghiệm thu trong requiredAcceptanceCriteria; cấm bỏ trống danh sách AC.',
    );
  }

  const resolvedPacket = packet ?? extractAcceptanceEvidencePacket(rawEvidenceText);
  if (!resolvedPacket || typeof resolvedPacket !== 'object' || Array.isArray(resolvedPacket)) {
    throw createAcceptanceGateError(
      'ERROR_ACCEPTANCE_EVIDENCE_MISSING',
      'Báo cáo QA thiếu gói dữ liệu acceptance-evidence JSON bắt buộc đối chiếu từng AC.',
    );
  }

  validateArtifactEnvelopeAuthority(artifactEnvelope, JSON.stringify(resolvedPacket));
  verifyPreservedRegression(preservedRequirementIds, preservedRegressionResults ?? resolvedPacket.preservedRegressionResults,
    expectedCandidateRevision);
  const executionContext = resolvedPacket.executionContext ?? {};
  if (resolvedPacket.bypassMandatoryGates === true || resolvedPacket.skipGate === true ||
      resolvedPacket.trackBypass === true || resolvedPacket.bypassRequested === true ||
      resolvedPacket.skippedForQuota === true || resolvedPacket.quotaSavingSkip === true ||
      Boolean(executionContext.bypassReason) || executionContext.bypassRequested === true ||
      executionContext.skippedForQuota === true || executionContext.quotaSavingSkip === true) {
    throw createAcceptanceGateError('ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN',
      'Gói bằng chứng yêu cầu bỏ qua cổng nghiệm thu bắt buộc hoặc né kiểm thử để tiết kiệm quota.');
  }
  // Cấp gói chỉ chấp nhận PASS khi có khai trạng thái, kể cả khi mọi dòng bắt buộc đều đạt.
  if (Object.hasOwn(resolvedPacket, 'status') && resolvedPacket.status !== undefined) {
    const packetStatus = typeof resolvedPacket.status === 'string' ? resolvedPacket.status.trim().toUpperCase() : '';
    const ownerOnlyPending = packetStatus === 'UAT_PENDING' &&
      mandatoryCriteria.every((criterion) => criterion.evidenceClass === 'OWNER_UAT_PENDING');
    if (packetStatus !== 'PASS' && !ownerOnlyPending) {
      throw createAcceptanceGateError(getAcceptanceStatusErrorCode(packetStatus),
        `Gói bằng chứng có trạng thái "${packetStatus || 'EMPTY'}" không đủ điều kiện nghiệm thu.`);
    }
  }
  if (resolvedPacket.partialMerge === true || resolvedPacket.scopeSummary?.isPartial === true) {
    throw createAcceptanceGateError('ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS',
      'Gói bằng chứng chỉ xác minh một phần phạm vi.');
  }
  const mandatoryIdentifiers = new Set(mandatoryCriteria.map((criterion) => criterion.id.toLowerCase()));
  // Bỏ qua trường vắng mặt hoặc undefined. Giá trị null cũng vi phạm yêu cầu dùng mảng mã tiêu chí.
  for (const fieldName of ['waivedCriteria', 'downgradedToAdvisory']) {
    if (!Object.hasOwn(resolvedPacket, fieldName)) continue;
    const requestedDowngrades = resolvedPacket[fieldName];
    if (requestedDowngrades === undefined) continue;
    if (!Array.isArray(requestedDowngrades)) {
      throw createAcceptanceGateError('ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN',
        'Trường waivedCriteria hoặc downgradedToAdvisory phải là danh sách mã tiêu chí.');
    }
    const downgradedCriterion = requestedDowngrades.find((entry) =>
      mandatoryIdentifiers.has(String(entry?.id ?? entry).trim().toLowerCase()));
    if (downgradedCriterion !== undefined) {
      throw createAcceptanceGateError('ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN',
        `Gói bằng chứng miễn hoặc hạ mức tiêu chí bắt buộc "${downgradedCriterion?.id ?? downgradedCriterion}".`);
    }
  }

  const normalizedExpectedRevision = String(expectedCandidateRevision ?? '').trim().toLowerCase();
  const packetRevision = String(resolvedPacket.candidateRevision ?? '').trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(normalizedExpectedRevision) || packetRevision !== normalizedExpectedRevision) {
    throw createAcceptanceGateError(
      'ERROR_EVIDENCE_REVISION_MISMATCH',
      `Revision trong bằng chứng AC (${packetRevision || 'MISSING'}) không khớp revision ứng viên (${normalizedExpectedRevision}).`,
    );
  }

  const hasAlternateExecutionContext = [resolvedPacket, executionContext].some((context) =>
    String(context.track ?? '').trim().toLowerCase() === 'fast' ||
    Boolean(context.customRole) || context.providerSwitched === true || context.resumed === true);
  const missingEvidenceCode = hasAlternateExecutionContext
    ? 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN' : 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED';
  if (!Array.isArray(resolvedPacket.acceptanceResults) || resolvedPacket.acceptanceResults.length === 0) {
    throw createAcceptanceGateError(
      missingEvidenceCode,
      'Gói bằng chứng AC không có mục acceptanceResults nào.',
    );
  }

  const resultsByIdentifier = new Map();
  // Lập chỉ mục trước khi chấm. Hai mục trùng mã sẽ dừng cổng ngay cả khi mục sau ghi PASS.
  for (const resultEntry of resolvedPacket.acceptanceResults) {
    if (!resultEntry || typeof resultEntry !== 'object') continue;
    const entryIdentifier = String(resultEntry.id ?? '').trim();
    if (!entryIdentifier) continue;
    const normalizedEntryKey = entryIdentifier.toLowerCase();
    if (resultsByIdentifier.has(normalizedEntryKey)) {
      throw createAcceptanceGateError(
        'ERROR_DUPLICATE_ACCEPTANCE_RESULT',
        `Gói bằng chứng AC chứa kết quả trùng mã tiêu chí "${entryIdentifier}".`,
      );
    }
    resultsByIdentifier.set(normalizedEntryKey, resultEntry);
  }

  const verifiedCriteriaIds = [];
  const pendingCriteriaIds = [];
  let verifiedArtifactsCount = 0;
  // Chấm các tiêu chí bắt buộc từ hồ sơ đã duyệt. Các mục tùy chọn vẫn được giữ trong gói gốc.
  for (const requiredCriterion of mandatoryCriteria) {
    const matchedResult = resultsByIdentifier.get(requiredCriterion.id.toLowerCase());
    if (!matchedResult) {
      throw createAcceptanceGateError(
        missingEvidenceCode,
        `Thiếu bằng chứng kiểm định cho tiêu chí bắt buộc "${requiredCriterion.id}".`,
      );
    }

    if (matchedResult.bypassRequested === true || matchedResult.skipGate === true ||
        matchedResult.skippedForQuota === true || matchedResult.quotaSavingSkip === true) {
      throw createAcceptanceGateError('ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN',
        `Gói bằng chứng yêu cầu bỏ qua tiêu chí bắt buộc "${requiredCriterion.id}" hoặc né kiểm thử để tiết kiệm quota.`);
    }
    if (matchedResult.downgradedToAdvisory === true) {
      throw createAcceptanceGateError('ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN',
        `Gói bằng chứng hạ mức tiêu chí bắt buộc "${requiredCriterion.id}".`);
    }

    const normalizedStatus = String(matchedResult.status ?? '').trim().toUpperCase();
    const verifierKinds = readVerifierKinds(matchedResult);
    verifyEvidenceClass(requiredCriterion, matchedResult, normalizedStatus, verifierKinds);
    if (requiredCriterion.evidenceClass === 'OWNER_UAT_PENDING' && normalizedStatus === 'UAT_PENDING') {
      pendingCriteriaIds.push(requiredCriterion.id);
      continue;
    }
    if (!PASSING_ACCEPTANCE_STATUSES.has(normalizedStatus)) {
      const statusDetail = HONEST_VERIFICATION_STATUSES.has(normalizedStatus) ||
        DOWNGRADED_ACCEPTANCE_STATUSES.has(normalizedStatus) ? normalizedStatus : `không hợp lệ: ${normalizedStatus || 'EMPTY'}`;
      throw createAcceptanceGateError(
        getAcceptanceStatusErrorCode(normalizedStatus, requiredCriterion.requiredEnvironment === 'REAL_RUNTIME'),
        `Tiêu chí bắt buộc "${requiredCriterion.id}" có trạng thái "${statusDetail}" không đủ điều kiện nghiệm thu.`,
      );
    }

    if (requiredCriterion.requiredEnvironment === 'REAL_RUNTIME' &&
        !REAL_RUNTIME_ENVIRONMENTS.has(matchedResult.environmentKind)) {
      throw createAcceptanceGateError('ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME',
        `Tiêu chí "${requiredCriterion.id}" cần môi trường chạy thật đã khai báo trong environmentKind.`);
    }
    if (requiredCriterion.requiredEnvironment === 'REAL_RUNTIME') {
      const hasMockedComponents = Array.isArray(matchedResult.mockedComponents) && matchedResult.mockedComponents.length > 0;
      const hasBypassedBoundaries = Array.isArray(matchedResult.bypassedBoundaries) && matchedResult.bypassedBoundaries.length > 0;
      if (matchedResult.usedFixtureBypass === true || hasMockedComponents || hasBypassedBoundaries) {
        throw createAcceptanceGateError('ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME',
          `Tiêu chí REAL_RUNTIME "${requiredCriterion.id}" không được đi vòng ranh giới thật hoặc dùng thành phần mock.`);
      }
      if (Object.hasOwn(matchedResult, 'realComponents') &&
          (!Array.isArray(matchedResult.realComponents) || matchedResult.realComponents.length === 0)) {
        throw createAcceptanceGateError('ERROR_REAL_USER_JOURNEY_EVIDENCE_INCOMPLETE',
          `Tiêu chí REAL_RUNTIME "${requiredCriterion.id}" khai báo realComponents nhưng không có thành phần thật nào.`);
      }
    }
    if (requiredCriterion.requireRealUserJourney === true) {
      const hasUserAction = typeof matchedResult.userAction === 'string' && matchedResult.userAction.trim().length > 0;
      const hasBeforeState = typeof matchedResult.beforeState === 'string' && matchedResult.beforeState.trim().length > 0;
      const hasAfterState = typeof matchedResult.afterState === 'string' && matchedResult.afterState.trim().length > 0;
      const hasRealComponents = Array.isArray(matchedResult.realComponents) &&
        matchedResult.realComponents.some((componentName) => typeof componentName === 'string' && componentName.trim().length > 0);
      if (!hasUserAction || !hasBeforeState || !hasAfterState || !hasRealComponents) {
        throw createAcceptanceGateError('ERROR_REAL_USER_JOURNEY_EVIDENCE_INCOMPLETE',
          `Tiêu chí hành trình người dùng thật "${requiredCriterion.id}" phải ghi đủ userAction, beforeState, afterState và realComponents.`);
      }
    }
    if (requiredCriterion.requiredVerifierKinds?.length > 0 &&
        !(requiredCriterion.requireAllVerifierKinds
          ? requiredCriterion.requiredVerifierKinds.every((kind) => verifierKinds.includes(kind))
          : requiredCriterion.requiredVerifierKinds.includes(matchedResult.verifierKind))) {
      throw createAcceptanceGateError('ERROR_VERIFIER_KIND_MISMATCH',
        `Tiêu chí "${requiredCriterion.id}" cần verifier thuộc ${requiredCriterion.requiredVerifierKinds.join(', ')}.`);
    }
    const normalizedEvidenceLevel = String(matchedResult.evidenceLevel ?? '').trim().toUpperCase();
    if (requiredCriterion.requiredEnvironment === 'REAL_RUNTIME' &&
        (SYNTHETIC_EVIDENCE_LEVELS.has(normalizedEvidenceLevel) || verifierKinds.some((kind) => STATIC_OR_UNIT_VERIFIERS.has(kind)))) {
      throw createAcceptanceGateError('ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME',
        `Tiêu chí "${requiredCriterion.id}" cần bằng chứng thu được từ môi trường chạy thật.`);
    }
    if (!normalizedEvidenceLevel || FORBIDDEN_EVIDENCE_LEVELS.has(normalizedEvidenceLevel)) {
      throw createAcceptanceGateError(
        'ERROR_INSUFFICIENT_EVIDENCE_LEVEL',
        `Tiêu chí "${requiredCriterion.id}" dùng mức bằng chứng bị cấm "${normalizedEvidenceLevel || 'EMPTY'}".`,
      );
    }
    if (requiredCriterion.requireRealInteraction && !REAL_INTERACTION_EVIDENCE_LEVELS.has(normalizedEvidenceLevel)) {
      throw createAcceptanceGateError(
        'ERROR_INSUFFICIENT_EVIDENCE_LEVEL',
        `Tiêu chí tương tác thật "${requiredCriterion.id}" không được nghiệm thu bằng "${normalizedEvidenceLevel}" (yêu cầu: ${[...REAL_INTERACTION_EVIDENCE_LEVELS].join(', ')}).`,
      );
    }

    const executedCommand = String(matchedResult.command ?? '').trim();
    const rawOutputSha256 = String(matchedResult.rawOutputSha256 ?? '').trim();
    if (!executedCommand || matchedResult.exitCode !== 0 || !SHA256_HEX_PATTERN.test(rawOutputSha256)) {
      throw createAcceptanceGateError(
        'ERROR_EVIDENCE_COMMAND_FAILED',
        `Tiêu chí "${requiredCriterion.id}" thiếu lệnh chạy thật, exitCode khác 0 hoặc sai rawOutputSha256.`,
      );
    }
    // Đường dẫn đã khai phải được kiểm ngay cả ở Hệ thống A/B, nơi caller cũ không truyền tùy chọn.
    if (verifyRawOutputArtifacts === true || (matchedResult.rawOutputPath !== undefined && matchedResult.rawOutputPath !== null)) {
      const rawOutputPath = String(matchedResult.rawOutputPath ?? '').trim();
      verifyRawOutputArtifact(rawOutputPath, rawOutputSha256, requiredCriterion.id);
      verifiedArtifactsCount += 1;
    }
    verifiedCriteriaIds.push(requiredCriterion.id);
  }

  const reportedPendingItems = resolvedPacket.scopeSummary?.uatPendingItems;
  const uatPendingItems = Array.isArray(reportedPendingItems)
    ? reportedPendingItems.filter((item) => typeof item === 'string' && item.trim().length > 0) : [];
  return {
    verified: true,
    candidateRevision: normalizedExpectedRevision,
    verifiedCriteriaIds,
    verifiedArtifactsCount,
    scopeSummary: {
      isPartial: false,
      mandatoryCriteriaIds: mandatoryCriteria.map((criterion) => criterion.id),
      optionalCriteriaIds: normalizedCriteria.filter((criterion) => !criterion.mandatory).map((criterion) => criterion.id),
      uatPendingItems: [...new Set([...uatPendingItems, ...pendingCriteriaIds])],
    },
    packet: resolvedPacket,
  };
}
