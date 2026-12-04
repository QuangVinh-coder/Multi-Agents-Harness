/** Tái xuất cổng AC/Evidence Gate dùng chung từ lõi AgentHarness để Hệ thống A và B dùng một nguồn duy nhất. */
import fileSystem from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyAcceptanceEvidencePacket } from '../AgentHarness/src/core/acceptance_evidence_gate.mjs';

export {
  EVIDENCE_CLASSES,
  validateArtifactEnvelopeAuthority,
  extractAcceptanceEvidencePacket,
  normalizeRequiredAcceptanceCriteria,
  verifyAcceptanceEvidencePacket,
} from '../AgentHarness/src/core/acceptance_evidence_gate.mjs';

/**
 * Đọc danh sách tiêu chí và bằng chứng từ tệp để kiểm đúng revision được truyền qua dòng lệnh.
 * @param {string[]} commandArguments Các cặp --criteria, --evidence và --revision, kèm cờ tùy chọn --verify-artifacts.
 * @returns {number} Mã thoát 0 khi đạt hoặc 1 khi cổng từ chối, kèm kết quả JSON trên stdout.
 */
export function runAcceptanceEvidenceGate(commandArguments) {
  try {
    const { values } = parseArgs({
      args: commandArguments,
      options: { criteria: { type: 'string' }, evidence: { type: 'string' }, revision: { type: 'string' },
        'verify-artifacts': { type: 'boolean' } },
    });
    if (!values.criteria || !values.evidence || !values.revision) {
      throw Object.assign(new Error('Cần đủ --criteria <jsonPath> --evidence <jsonOrMarkdownPath> --revision <sha256>.'), {
        code: 'ERROR_INVALID_ACCEPTANCE_GATE_ARGUMENTS',
      });
    }
    const criteriaText = fileSystem.readFileSync(values.criteria, 'utf8').replace(/^\uFEFF/u, '');
    const criteriaDocument = JSON.parse(criteriaText);
    const { verified, candidateRevision, verifiedCriteriaIds, scopeSummary, verifiedArtifactsCount } = verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: Array.isArray(criteriaDocument) ? criteriaDocument : criteriaDocument?.requiredAcceptanceCriteria,
      expectedCandidateRevision: values.revision,
      actualDiffFiles: criteriaDocument?.actualDiffFiles,
      allowedFiles: criteriaDocument?.allowedFiles,
      coveredReqIds: criteriaDocument?.coveredReqIds,
      preservedReqIds: criteriaDocument?.preservedReqIds,
      businessGraph: criteriaDocument?.businessGraph,
      rawEvidenceText: fileSystem.readFileSync(values.evidence, 'utf8'),
      verifyRawOutputArtifacts: Boolean(values['verify-artifacts']),
    });
    console.log(JSON.stringify({ verified, candidateRevision, verifiedCriteriaIds, scopeSummary, verifiedArtifactsCount }));
    return 0;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false, errorCode: error.code ?? 'ERROR_INVALID_ACCEPTANCE_CRITERIA_SPEC', message: error.message,
    }));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runAcceptanceEvidenceGate(process.argv.slice(2));
}
