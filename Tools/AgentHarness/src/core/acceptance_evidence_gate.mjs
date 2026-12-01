/**
 * Lõi 2 — Cổng Nghiệm thu AC/Evidence Gate dùng chung cho Hệ thống A (company_merge) và Hệ thống B (integration_receipt_bridge).
 * Chặn tuyệt đối nghiệm thu giả (thiếu AC, SKIP, NOT_RUN, UAT_PENDING, API_FIXTURE trên tiêu chí tương tác thật, sai revision, exitCode != 0).
 */

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;
const PASSING_ACCEPTANCE_STATUSES = new Set(['PASS', 'FIX_VERIFIED', 'FULL_ACCEPTED']);
const FORBIDDEN_EVIDENCE_LEVELS = new Set(['SKIP', 'NOT_RUN', 'MOCK_ONLY', 'UNVERIFIED']);
const REAL_INTERACTION_EVIDENCE_LEVELS = new Set([
  'USER_JOURNEY',
  'PLAYWRIGHT_REAL_INPUT',
  'PORTABLE_SMOKE',
  'REAL_ENV_MANUAL',
  'E2E_REAL',
]);

/** Tạo lỗi chuẩn có mã lỗi tường minh cho cổng nghiệm thu AC/Evidence Gate. */
function createAcceptanceGateError(errorCode, detailMessage) {
  const error = new Error(`${errorCode}: ${detailMessage}`);
  error.code = errorCode;
  return error;
}

/** Chuẩn hóa danh sách tiêu chí nghiệm thu bắt buộc từ mảng chuỗi hoặc object cấu hình. */
export function normalizeRequiredAcceptanceCriteria(rawCriteriaList) {
  if (!Array.isArray(rawCriteriaList) || rawCriteriaList.length === 0) return [];
  const seenIdentifiers = new Set();
  const normalizedList = [];
  for (const rawCriterion of rawCriteriaList) {
    const criterionObject = typeof rawCriterion === 'string'
      ? { id: rawCriterion, requireRealInteraction: false }
      : rawCriterion;
    const identifier = String(criterionObject?.id ?? '').trim();
    if (!identifier) {
      throw createAcceptanceGateError(
        'ERROR_INVALID_ACCEPTANCE_CRITERIA_SPEC',
        'Mỗi tiêu chí nghiệm thu bắt buộc phải có trường id hợp lệ.',
      );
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
      requireRealInteraction: Boolean(criterionObject.requireRealInteraction),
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
 * Xác minh toàn bộ tiêu chí nghiệm thu bắt buộc đạt bằng chứng thật, khớp đúng revision ứng viên.
 * @param {object} options Danh sách AC bắt buộc, revision ứng viên dự kiến và gói/văn bản bằng chứng QA.
 * @returns {{verified: boolean, candidateRevision: string, verifiedCriteriaIds: string[]}} Kết quả đã xác minh.
 */
export function verifyAcceptanceEvidencePacket({
  requiredAcceptanceCriteria = [],
  expectedCandidateRevision,
  packet = null,
  rawEvidenceText = null,
} = {}) {
  const normalizedCriteria = normalizeRequiredAcceptanceCriteria(requiredAcceptanceCriteria);
  if (normalizedCriteria.length === 0) {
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

  const normalizedExpectedRevision = String(expectedCandidateRevision ?? '').trim().toLowerCase();
  const packetRevision = String(resolvedPacket.candidateRevision ?? '').trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(normalizedExpectedRevision) || packetRevision !== normalizedExpectedRevision) {
    throw createAcceptanceGateError(
      'ERROR_EVIDENCE_REVISION_MISMATCH',
      `Revision trong bằng chứng AC (${packetRevision || 'MISSING'}) không khớp revision ứng viên (${normalizedExpectedRevision}).`,
    );
  }

  if (!Array.isArray(resolvedPacket.acceptanceResults) || resolvedPacket.acceptanceResults.length === 0) {
    throw createAcceptanceGateError(
      'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED',
      'Gói bằng chứng AC không có mục acceptanceResults nào.',
    );
  }

  const resultsByIdentifier = new Map();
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
  for (const requiredCriterion of normalizedCriteria) {
    const matchedResult = resultsByIdentifier.get(requiredCriterion.id.toLowerCase());
    if (!matchedResult) {
      throw createAcceptanceGateError(
        'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED',
        `Thiếu bằng chứng kiểm định cho tiêu chí bắt buộc "${requiredCriterion.id}".`,
      );
    }

    const normalizedStatus = String(matchedResult.status ?? '').trim().toUpperCase();
    if (!PASSING_ACCEPTANCE_STATUSES.has(normalizedStatus)) {
      throw createAcceptanceGateError(
        'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED',
        `Tiêu chí bắt buộc "${requiredCriterion.id}" có trạng thái "${normalizedStatus || 'EMPTY'}" không đủ điều kiện nghiệm thu.`,
      );
    }

    const normalizedEvidenceLevel = String(matchedResult.evidenceLevel ?? '').trim().toUpperCase();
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
    verifiedCriteriaIds.push(requiredCriterion.id);
  }

  return {
    verified: true,
    candidateRevision: normalizedExpectedRevision,
    verifiedCriteriaIds,
    packet: resolvedPacket,
  };
}
