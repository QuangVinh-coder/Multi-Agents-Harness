/**
 * Lõi 1 — Sổ nhật ký Finding & 5 phương pháp khắc phục khác nhau cùng 10 cấp độ chống vòng lặp (BR-024).
 * Dùng chung cho Hệ thống A (control plane CLI) và Hệ thống B (runtime điều phối Agent Harness).
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES = 5;
export const ROOT_CAUSE_ANALYSIS_CONSECUTIVE_FAIL_THRESHOLD = 2;
export const MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING = 2;
export const MAXIMUM_TRANSIENT_RETRIES_PER_TASK = 2;
export const MAXIMUM_WORKER_RESTARTS_PER_TASK = 2;
export const MAXIMUM_HANDOFF_HOPS_WITHOUT_PROGRESS = 2;
export const MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS = 2;
export const MAXIMUM_IDENTICAL_CANDIDATE_RERUNS = 2;

const ALLOWED_TRANSIENT_REASON_CODES = new Set([
  'NETWORK',
  'TRANSIENT_429',
  'LOCK_BUSY',
]);

/** Ném lỗi nghiệp vụ chuẩn với mã lỗi rõ ràng cho runtime và kiểm thử đối kháng. */
function createLedgerError(errorCode, detailMessage) {
  const error = new Error(`${errorCode}: ${detailMessage}`);
  error.code = errorCode;
  return error;
}

/** Chuẩn hóa chuỗi khóa để so sánh bất biến theo chữ thường và khoảng trắng gọn. */
function normalizeKeyFragment(rawValue) {
  return String(rawValue ?? '').trim().toLowerCase().replace(/\s+/gu, ' ');
}

/** Băm SHA-256 chuỗi chuẩn hóa để tạo dấu vân tay bất biến. */
function computeSha256Hex(rawText) {
  return createHash('sha256').update(String(rawText)).digest('hex');
}

/** Tính dấu vân tay bất biến cho một Finding nhằm ngăn đổi tên để reset lịch sử. */
export function computeFindingCanonicalFingerprint({ rootCategory, targetScope, symptomKey } = {}) {
  const normalizedCategory = normalizeKeyFragment(rootCategory);
  const normalizedScope = normalizeKeyFragment(targetScope);
  const normalizedSymptom = normalizeKeyFragment(symptomKey);
  if (!normalizedCategory || !normalizedScope || !normalizedSymptom) {
    throw createLedgerError(
      'ERROR_INVALID_FINDING_IDENTITY',
      'Finding bắt buộc khai báo đủ rootCategory, targetScope và symptomKey.',
    );
  }
  return computeSha256Hex(`${normalizedCategory}|${normalizedScope}|${normalizedSymptom}`);
}

/** Tính chữ ký chiến lược dựa trên giả thuyết nguyên nhân, thành phần mục tiêu và cơ chế thay đổi. */
export function computeRemediationStrategySignature(strategy) {
  if (!strategy || typeof strategy !== 'object' || Array.isArray(strategy)) {
    throw createLedgerError('ERROR_INVALID_REMEDIATION_STRATEGY', 'Thiếu cấu trúc chiến lược khắc phục.');
  }
  const normalizedHypothesis = normalizeKeyFragment(strategy.rootCauseHypothesis);
  const normalizedTarget = normalizeKeyFragment(strategy.targetLayerOrComponent);
  const normalizedMechanism = normalizeKeyFragment(strategy.changeMechanism);
  const normalizedOutcome = normalizeKeyFragment(strategy.expectedDiscriminatingOutcome);
  if (!normalizedHypothesis || !normalizedTarget || !normalizedMechanism || !normalizedOutcome) {
    throw createLedgerError(
      'ERROR_INVALID_REMEDIATION_STRATEGY',
      'Chiến lược sửa phải khai báo đủ rootCauseHypothesis, targetLayerOrComponent, changeMechanism và expectedDiscriminatingOutcome.',
    );
  }
  return computeSha256Hex(`${normalizedTarget}|${normalizedMechanism}|${normalizedHypothesis}`);
}

/**
 * Cấp 1 (Workflow) — Kiểm tra đồ thị chờ giữa các lane/role nhằm chặn deadlock chu trình.
 * @param {Array<{from: string, to: string}>} dependencyEdges Danh sách cạnh phụ thuộc đang chờ.
 * @returns {{hasCycle: boolean, cyclePath: string[], errorCode: string|null}} Kết quả phát hiện chu trình.
 */
export function detectWaitForGraphCycle(dependencyEdges = []) {
  const adjacencyMap = new Map();
  for (const edge of Array.isArray(dependencyEdges) ? dependencyEdges : []) {
    if (!edge || typeof edge.from !== 'string' || typeof edge.to !== 'string') continue;
    const fromNode = edge.from.trim();
    const toNode = edge.to.trim();
    if (!fromNode || !toNode) continue;
    if (!adjacencyMap.has(fromNode)) adjacencyMap.set(fromNode, []);
    adjacencyMap.get(fromNode).push(toNode);
  }

  const visitState = new Map();
  const activeStack = [];

  /** Duyệt sâu tìm cạnh ngược tạo thành chu trình chờ trong đồ thị. */
  function depthFirstSearch(currentNode) {
    visitState.set(currentNode, 'VISITING');
    activeStack.push(currentNode);
    for (const neighborNode of adjacencyMap.get(currentNode) ?? []) {
      const neighborState = visitState.get(neighborNode);
      if (neighborState === 'VISITING') {
        const cycleStartIndex = activeStack.indexOf(neighborNode);
        return [...activeStack.slice(cycleStartIndex), neighborNode];
      }
      if (!neighborState) {
        const discoveredCycle = depthFirstSearch(neighborNode);
        if (discoveredCycle) return discoveredCycle;
      }
    }
    activeStack.pop();
    visitState.set(currentNode, 'VISITED');
    return null;
  }

  for (const nodeIdentifier of adjacencyMap.keys()) {
    if (!visitState.has(nodeIdentifier)) {
      const cyclePath = depthFirstSearch(nodeIdentifier);
      if (cyclePath) {
        return {
          hasCycle: true,
          cyclePath,
          errorCode: 'ERROR_WORKFLOW_DEPENDENCY_CYCLE',
        };
      }
    }
  }
  return { hasCycle: false, cyclePath: [], errorCode: null };
}

/** Ghi trạng thái sổ nhật ký nguyên tử qua tệp tạm cùng thư mục để không mất dữ liệu giữa chừng. */
function writeLedgerAtomically(ledgerFilePath, stateObject) {
  fileSystem.mkdirSync(filePath.dirname(ledgerFilePath), { recursive: true });
  const temporaryFilePath = `${ledgerFilePath}.${randomUUID()}.tmp`;
  fileSystem.writeFileSync(temporaryFilePath, JSON.stringify(stateObject, null, 2) + '\n', {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  try {
    fileSystem.renameSync(temporaryFilePath, ledgerFilePath);
  } finally {
    fileSystem.rmSync(temporaryFilePath, { force: true });
  }
}

/** Tạo bản ghi trạng thái khởi tạo cho một task mới trong sổ nhật ký chống lặp. */
function createInitialLedgerState(taskIdentifier) {
  return {
    schemaVersion: 1,
    taskIdentifier,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    findingsByFingerprint: {},
    findingFingerprintByAlias: {},
    acceptanceHistory: [],
    transientRetries: [],
    workerRestarts: [],
    handoffHistory: [],
    approvalEscalations: {},
    researchPlanDebateRoundsByVersion: {},
  };
}

/**
 * Khởi tạo hoặc nạp lại Sổ nhật ký Finding & Chống vòng lặp 10 cấp độ cho một task.
 * @param {object} options Đường dẫn tệp lưu trữ bền vững và mã định danh task.
 * @returns {object} Bộ hàm ghi nhận và cưỡng chế toàn bộ 10 cấp độ chống lặp.
 */
export function createRemediationAttemptLedger({ ledgerFilePath, taskIdentifier }) {
  if (typeof ledgerFilePath !== 'string' || !ledgerFilePath.trim()) {
    throw createLedgerError('ERROR_INVALID_LEDGER_PATH', 'Thiếu đường dẫn tệp sổ nhật ký.');
  }
  if (typeof taskIdentifier !== 'string' || !taskIdentifier.trim()) {
    throw createLedgerError('ERROR_INVALID_TASK_IDENTIFIER', 'Thiếu mã định danh task.');
  }

  /** Đọc bản trạng thái mới nhất trên đĩa hoặc khởi tạo trạng thái sạch cho task. */
  function readState() {
    if (!fileSystem.existsSync(ledgerFilePath)) {
      return createInitialLedgerState(taskIdentifier);
    }
    const parsedState = JSON.parse(fileSystem.readFileSync(ledgerFilePath, 'utf8'));
    if (parsedState.taskIdentifier !== taskIdentifier) {
      throw createLedgerError('ERROR_LEDGER_TASK_MISMATCH', 'Tệp sổ nhật ký thuộc task khác.');
    }
    return parsedState;
  }

  /** Cập nhật dấu thời gian và lưu bền vững trạng thái sổ nhật ký. */
  function persistState(stateObject) {
    stateObject.updatedAt = new Date().toISOString();
    writeLedgerAtomically(ledgerFilePath, stateObject);
    return stateObject;
  }

  /** Tra cứu hoặc khởi tạo bản ghi Finding theo dấu vân tay bất biến và đồng bộ danh sách alias. */
  function resolveOrCreateFindingRecord(stateObject, findingInput) {
    if (typeof findingInput === 'string') {
      const normalizedAlias = findingInput.trim();
      const fingerprint = stateObject.findingFingerprintByAlias[normalizedAlias];
      if (!fingerprint || !stateObject.findingsByFingerprint[fingerprint]) {
        throw createLedgerError('ERROR_FINDING_NOT_FOUND', `Không tìm thấy finding "${normalizedAlias}".`);
      }
      return stateObject.findingsByFingerprint[fingerprint];
    }

    const findingId = String(findingInput?.findingId ?? '').trim();
    if (!findingId) {
      throw createLedgerError('ERROR_INVALID_FINDING_IDENTITY', 'Finding thiếu findingId.');
    }
    const canonicalFingerprint = computeFindingCanonicalFingerprint(findingInput);
    let record = stateObject.findingsByFingerprint[canonicalFingerprint];
    if (!record) {
      record = {
        findingId,
        canonicalFingerprint,
        aliasLineage: [findingId],
        rootCategory: findingInput.rootCategory,
        targetScope: findingInput.targetScope,
        symptomKey: findingInput.symptomKey,
        distinctStrategies: [],
        regressionReruns: [],
        diagnosticAttempts: [],
        consecutiveQaFails: 0,
        rootCauseAnalysisCheckpointRequired: false,
        rootCauseAnalysisCheckpoints: [],
        tradeoffConflict: false,
        createdAt: new Date().toISOString(),
      };
      stateObject.findingsByFingerprint[canonicalFingerprint] = record;
    } else if (!record.aliasLineage.includes(findingId)) {
      record.aliasLineage.push(findingId);
    }
    stateObject.findingFingerprintByAlias[findingId] = canonicalFingerprint;
    return record;
  }

  /** Cấp 2 (Task): ghi nhận tập AC lỗi của ứng viên và phát hiện dao động chéo A <-> B. */
  function recordCandidateAcceptanceResult({ candidateHash, failingAcceptanceIds = [] }) {
    if (typeof candidateHash !== 'string' || !candidateHash.trim()) {
      throw createLedgerError('ERROR_INVALID_CANDIDATE_HASH', 'Thiếu candidateHash của ứng viên.');
    }
    const normalizedIds = [...new Set(
      (Array.isArray(failingAcceptanceIds) ? failingAcceptanceIds : [])
        .map((identifier) => String(identifier).trim())
        .filter(Boolean),
    )].sort();
    const failingAcceptanceSetHash = computeSha256Hex(JSON.stringify(normalizedIds));

    const stateObject = readState();
    const previousEntries = stateObject.acceptanceHistory;
    let oscillationDetected = false;
    if (normalizedIds.length > 0 && previousEntries.length >= 2) {
      const lastEntry = previousEntries.at(-1);
      const appearedEarlier = previousEntries
        .slice(0, -1)
        .some((entry) => entry.failingAcceptanceSetHash === failingAcceptanceSetHash);
      if (appearedEarlier && lastEntry.failingAcceptanceSetHash !== failingAcceptanceSetHash) {
        oscillationDetected = true;
      }
    }

    stateObject.acceptanceHistory.push({
      candidateHash,
      failingAcceptanceIds: normalizedIds,
      failingAcceptanceSetHash,
      oscillationDetected,
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);

    if (oscillationDetected) {
      throw createLedgerError(
        'ERROR_ACCEPTANCE_OSCILLATION_DETECTED',
        `Phát hiện dao động chéo A<->B trên tập AC lỗi [${normalizedIds.join(', ')}]; bắt buộc dừng chuyển phân tích kiến trúc hoặc trình Owner.`,
      );
    }
    return { candidateHash, failingAcceptanceSetHash, oscillationDetected: false };
  }

  /** Cấp 3 (Finding): đăng ký 1 phương pháp khắc phục mới sau khi kiểm trùng chiến lược, RCA và trần 5 phương pháp. */
  function registerRemediationAttempt({ finding, strategy, candidateHash, actorContext = {} }) {
    const stateObject = readState();
    const record = resolveOrCreateFindingRecord(stateObject, finding);
    if (record.tradeoffConflict) {
      throw createLedgerError(
        'ERROR_TRADEOFF_CONFLICT_LOCKED',
        `Finding "${record.findingId}" đang khóa do TRADEOFF_CONFLICT.`,
      );
    }

    const strategySignature = computeRemediationStrategySignature(strategy);
    const duplicateEntry = record.distinctStrategies.find(
      (entry) => entry.strategySignature === strategySignature,
    );
    if (duplicateEntry) {
      throw createLedgerError(
        'ERROR_DUPLICATE_REMEDIATION_STRATEGY',
        `Chiến lược sửa trùng với phương pháp đã thử (${duplicateEntry.attemptIdentifier}); đổi model/agent/prompt hoặc đổi tên finding không tạo chiến lược mới.`,
      );
    }

    if (record.rootCauseAnalysisCheckpointRequired) {
      throw createLedgerError(
        'ERROR_ROOT_CAUSE_ANALYSIS_CHECKPOINT_REQUIRED',
        `Finding "${record.findingId}" đã có ${record.consecutiveQaFails} lần QA_FAIL liên tiếp; bắt buộc hoàn tất RCA Checkpoint trước khi mở chiến lược tiếp theo.`,
      );
    }

    if (record.distinctStrategies.length >= MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES) {
      throw createLedgerError(
        'ERROR_FINDING_STRATEGY_CAP_EXCEEDED',
        `Finding "${record.findingId}" đã dùng hết trần cứng ${MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES} phương pháp khắc phục khác nhau (BR-024); bắt buộc dừng và báo Owner.`,
      );
    }

    const attemptIdentifier = `strategy-${record.distinctStrategies.length + 1}-${randomUUID().slice(0, 8)}`;
    record.distinctStrategies.push({
      attemptIdentifier,
      strategySignature,
      strategy: {
        rootCauseHypothesis: strategy.rootCauseHypothesis,
        targetLayerOrComponent: strategy.targetLayerOrComponent,
        changeMechanism: strategy.changeMechanism,
        expectedDiscriminatingOutcome: strategy.expectedDiscriminatingOutcome,
      },
      candidateHash: candidateHash ?? null,
      actorContext: { ...actorContext },
      outcome: 'REGISTERED',
      registeredAt: new Date().toISOString(),
    });
    persistState(stateObject);

    return {
      findingId: record.findingId,
      canonicalFingerprint: record.canonicalFingerprint,
      attemptIdentifier,
      distinctStrategyCount: record.distinctStrategies.length,
      remainingStrategySlots: MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES - record.distinctStrategies.length,
    };
  }

  /** Cập nhật kết quả QA cho một chiến lược đã đăng ký và bật cổng RCA khi chạm 2 QA_FAIL liên tiếp. */
  function recordAttemptOutcome({ findingId, attemptIdentifier, outcome, candidateHash = null, tradeoffConflict = false }) {
    const stateObject = readState();
    const record = resolveOrCreateFindingRecord(stateObject, findingId);
    const attemptEntry = record.distinctStrategies.find((entry) => entry.attemptIdentifier === attemptIdentifier);
    if (!attemptEntry) {
      throw createLedgerError('ERROR_ATTEMPT_NOT_FOUND', `Không tìm thấy attempt "${attemptIdentifier}".`);
    }
    const normalizedOutcome = String(outcome ?? '').trim().toUpperCase();
    attemptEntry.outcome = normalizedOutcome;
    if (candidateHash) attemptEntry.candidateHash = candidateHash;
    attemptEntry.completedAt = new Date().toISOString();

    if (tradeoffConflict) {
      record.tradeoffConflict = true;
    }
    if (normalizedOutcome === 'QA_FAIL') {
      record.consecutiveQaFails += 1;
      if (
        record.consecutiveQaFails >= ROOT_CAUSE_ANALYSIS_CONSECUTIVE_FAIL_THRESHOLD &&
        record.rootCauseAnalysisCheckpoints.length === 0
      ) {
        record.rootCauseAnalysisCheckpointRequired = true;
      }
    } else if (normalizedOutcome === 'QA_PASS') {
      record.consecutiveQaFails = 0;
      record.rootCauseAnalysisCheckpointRequired = false;
    }
    persistState(stateObject);
    return {
      findingId: record.findingId,
      consecutiveQaFails: record.consecutiveQaFails,
      rootCauseAnalysisCheckpointRequired: record.rootCauseAnalysisCheckpointRequired,
    };
  }

  /** Ghi nhận hoàn tất RCA Checkpoint sau 2 lần QA_FAIL liên tiếp để mở quyền thử chiến lược 3..5. */
  function recordRootCauseAnalysisCheckpoint({ findingId, rootCauseSummary, evidenceReference }) {
    if (!String(rootCauseSummary ?? '').trim() || !String(evidenceReference ?? '').trim()) {
      throw createLedgerError(
        'ERROR_INVALID_RCA_CHECKPOINT',
        'RCA Checkpoint phải có rootCauseSummary và evidenceReference cụ thể.',
      );
    }
    const stateObject = readState();
    const record = resolveOrCreateFindingRecord(stateObject, findingId);
    record.rootCauseAnalysisCheckpoints.push({
      rootCauseSummary: String(rootCauseSummary).trim(),
      evidenceReference: String(evidenceReference).trim(),
      recordedAt: new Date().toISOString(),
    });
    record.rootCauseAnalysisCheckpointRequired = false;
    persistState(stateObject);
    return { findingId: record.findingId, checkpointCount: record.rootCauseAnalysisCheckpoints.length };
  }

  /** Ghi nhận lượt Regression Rerun hợp lệ sau khi đổi candidateHash mà không tiêu thêm slot chiến lược mới. */
  function registerRegressionRerun({ finding, candidateHash, reason }) {
    if (typeof candidateHash !== 'string' || !candidateHash.trim()) {
      throw createLedgerError('ERROR_INVALID_CANDIDATE_HASH', 'Regression rerun phải gắn với candidateHash.');
    }
    const stateObject = readState();
    const record = resolveOrCreateFindingRecord(stateObject, finding);
    const sameCandidateRerunCount = record.regressionReruns.filter(
      (entry) => entry.candidateHash === candidateHash,
    ).length;
    if (sameCandidateRerunCount >= MAXIMUM_IDENTICAL_CANDIDATE_RERUNS) {
      throw createLedgerError(
        'ERROR_REDUNDANT_RERUN_CAP_EXCEEDED',
        `Đã chạy lại quá ${MAXIMUM_IDENTICAL_CANDIDATE_RERUNS} lần trên cùng candidateHash "${candidateHash}" mà không có thay đổi mã.`,
      );
    }
    record.regressionReruns.push({
      candidateHash,
      reason: String(reason ?? '').trim() || 'REGRESSION_RERUN',
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);
    return {
      findingId: record.findingId,
      distinctStrategyCount: record.distinctStrategies.length,
      regressionRerunCount: record.regressionReruns.length,
    };
  }

  /** Cấp 5 (Diagnostic): tối đa 2 lượt chẩn đoán có giả thuyết và bằng chứng phân biệt cho mỗi finding. */
  function registerDiagnosticAttempt({ findingId, hypothesisToEliminate, discriminatingEvidenceNeeded }) {
    if (!String(hypothesisToEliminate ?? '').trim() || !String(discriminatingEvidenceNeeded ?? '').trim()) {
      throw createLedgerError(
        'ERROR_INVALID_DIAGNOSTIC_ATTEMPT',
        'Lượt chẩn đoán phải nêu rõ hypothesisToEliminate và discriminatingEvidenceNeeded.',
      );
    }
    const stateObject = readState();
    const record = resolveOrCreateFindingRecord(stateObject, findingId);
    if (record.diagnosticAttempts.length >= MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING) {
      throw createLedgerError(
        'ERROR_DIAGNOSTIC_BUDGET_EXCEEDED',
        `Finding "${record.findingId}" đã dùng hết ${MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING} lượt chẩn đoán.`,
      );
    }
    record.diagnosticAttempts.push({
      hypothesisToEliminate: String(hypothesisToEliminate).trim(),
      discriminatingEvidenceNeeded: String(discriminatingEvidenceNeeded).trim(),
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);
    return { findingId: record.findingId, diagnosticAttemptCount: record.diagnosticAttempts.length };
  }

  /** Cấp 6 (Retry Transient): chỉ chấp nhận mã lỗi tạm thời và giới hạn tối đa 2 lần thử lại. */
  function registerTransientRetry({ reasonCode, detail = '' }) {
    const normalizedCode = String(reasonCode ?? '').trim().toUpperCase();
    if (!ALLOWED_TRANSIENT_REASON_CODES.has(normalizedCode)) {
      throw createLedgerError(
        'ERROR_NON_TRANSIENT_RETRY_FORBIDDEN',
        `Mã lỗi "${normalizedCode}" không thuộc nhóm tạm thời (${[...ALLOWED_TRANSIENT_REASON_CODES].join(', ')}); cấm retry cho lỗi tất định.`,
      );
    }
    const stateObject = readState();
    if (stateObject.transientRetries.length >= MAXIMUM_TRANSIENT_RETRIES_PER_TASK) {
      throw createLedgerError(
        'ERROR_TRANSIENT_RETRY_CAP_EXCEEDED',
        `Đã vượt trần ${MAXIMUM_TRANSIENT_RETRIES_PER_TASK} lần thử lại lỗi tạm thời.`,
      );
    }
    stateObject.transientRetries.push({
      reasonCode: normalizedCode,
      detail: String(detail ?? '').trim(),
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);
    return { transientRetryCount: stateObject.transientRetries.length };
  }

  /** Cấp 7 (Worker Restart): giới hạn tối đa 2 lần khởi động lại tiến trình cho mỗi task. */
  function registerWorkerRestart({ workerIdentifier, reason }) {
    const stateObject = readState();
    if (stateObject.workerRestarts.length >= MAXIMUM_WORKER_RESTARTS_PER_TASK) {
      throw createLedgerError(
        'ERROR_WORKER_RESTART_CAP_EXCEEDED',
        `Task "${taskIdentifier}" đã vượt trần ${MAXIMUM_WORKER_RESTARTS_PER_TASK} lần khởi động lại worker.`,
      );
    }
    stateObject.workerRestarts.push({
      workerIdentifier: String(workerIdentifier ?? '').trim() || 'worker',
      reason: String(reason ?? '').trim() || 'RESTART',
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);
    return { workerRestartCount: stateObject.workerRestarts.length };
  }

  /** Cấp 8 (Handoff): giới hạn hop không có tiến độ mới và chặn ping-pong A -> B -> A. */
  function registerHandoffHop({ fromIdentifier, toIdentifier, hasNewProgress = false }) {
    const normalizedFrom = String(fromIdentifier ?? '').trim();
    const normalizedTo = String(toIdentifier ?? '').trim();
    if (!normalizedFrom || !normalizedTo || normalizedFrom === normalizedTo) {
      throw createLedgerError('ERROR_INVALID_HANDOFF_HOP', 'Bàn giao cần hai định danh nguồn và đích khác nhau.');
    }
    const stateObject = readState();
    const recentWithoutProgress = [];
    for (let index = stateObject.handoffHistory.length - 1; index >= 0; index -= 1) {
      const entry = stateObject.handoffHistory[index];
      if (entry.hasNewProgress) break;
      recentWithoutProgress.push(entry);
    }
    const isPingPong = !hasNewProgress && recentWithoutProgress.some(
      (entry) => entry.fromIdentifier === normalizedTo && entry.toIdentifier === normalizedFrom,
    );
    if (isPingPong) {
      throw createLedgerError(
        'ERROR_HANDOFF_PING_PONG_BLOCKED',
        `Phát hiện bàn giao qua lại (${normalizedFrom} <-> ${normalizedTo}) không có tiến độ mới.`,
      );
    }
    if (!hasNewProgress && recentWithoutProgress.length >= MAXIMUM_HANDOFF_HOPS_WITHOUT_PROGRESS) {
      throw createLedgerError(
        'ERROR_HANDOFF_HOP_CAP_EXCEEDED',
        `Đã vượt quá ${MAXIMUM_HANDOFF_HOPS_WITHOUT_PROGRESS} bước bàn giao liên tiếp không có tiến độ mới.`,
      );
    }
    stateObject.handoffHistory.push({
      fromIdentifier: normalizedFrom,
      toIdentifier: normalizedTo,
      hasNewProgress: Boolean(hasNewProgress),
      recordedAt: new Date().toISOString(),
    });
    persistState(stateObject);
    return { handoffCount: stateObject.handoffHistory.length };
  }

  /** Cấp 9 (Approval): khử trùng lặp báo cáo xin duyệt Owner theo (blockerId, stateVersion). */
  function registerApprovalEscalation({ blockerId, stateVersion, summary }) {
    const normalizedBlocker = String(blockerId ?? '').trim();
    if (!normalizedBlocker || stateVersion === undefined || stateVersion === null) {
      throw createLedgerError('ERROR_INVALID_APPROVAL_ESCALATION', 'Thiếu blockerId hoặc stateVersion.');
    }
    const deduplicationKey = `${normalizedBlocker}::${String(stateVersion)}`;
    const stateObject = readState();
    if (Object.hasOwn(stateObject.approvalEscalations, deduplicationKey)) {
      throw createLedgerError(
        'ERROR_APPROVAL_DUPLICATE_BLOCKED',
        `Đã gửi báo cáo leo thang cho (${normalizedBlocker}, v${stateVersion}); cấm spam Owner khi chưa có quyết định mới.`,
      );
    }
    stateObject.approvalEscalations[deduplicationKey] = {
      blockerId: normalizedBlocker,
      stateVersion,
      summary: String(summary ?? '').trim(),
      status: 'PENDING_OWNER',
      recordedAt: new Date().toISOString(),
    };
    persistState(stateObject);
    return { deduplicationKey, deduplicated: false };
  }

  /** Cấp 10 (Research & Plan): giới hạn tối đa 2 vòng phản biện Researcher <-> Planner cho cùng 1 bản Plan. */
  function registerResearchPlanDebateRound({ planVersion, summary = '' }) {
    const normalizedVersion = String(planVersion ?? '').trim();
    if (!normalizedVersion) {
      throw createLedgerError('ERROR_INVALID_PLAN_VERSION', 'Thiếu planVersion.');
    }
    const stateObject = readState();
    const existingRounds = stateObject.researchPlanDebateRoundsByVersion[normalizedVersion] ?? [];
    if (existingRounds.length >= MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS) {
      throw createLedgerError(
        'ERROR_RESEARCH_PLAN_DEBATE_CAP_REACHED',
        `Plan "${normalizedVersion}" đã chạm trần ${MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS} vòng phản biện Researcher <-> Planner; chốt báo cáo xung đột trình Owner.`,
      );
    }
    existingRounds.push({
      roundNumber: existingRounds.length + 1,
      summary: String(summary ?? '').trim(),
      recordedAt: new Date().toISOString(),
    });
    stateObject.researchPlanDebateRoundsByVersion[normalizedVersion] = existingRounds;
    persistState(stateObject);
    return { planVersion: normalizedVersion, roundNumber: existingRounds.length };
  }

  return {
    getSnapshot: readState,
    recordCandidateAcceptanceResult,
    registerRemediationAttempt,
    recordAttemptOutcome,
    recordRootCauseAnalysisCheckpoint,
    registerRegressionRerun,
    registerDiagnosticAttempt,
    registerTransientRetry,
    registerWorkerRestart,
    registerHandoffHop,
    registerApprovalEscalation,
    registerResearchPlanDebateRound,
  };
}
