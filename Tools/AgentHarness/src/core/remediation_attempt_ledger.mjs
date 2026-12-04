/**
 * Lõi 1 — Sổ nhật ký Finding & 5 phương pháp khắc phục khác nhau cùng 10 cấp độ chống vòng lặp (BR-024).
 * Dùng chung cho Hệ thống A (control plane CLI) và Hệ thống B (runtime điều phối Agent Harness).
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { withImmediateTransaction } from '../models/harness_database.mjs';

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
export function detectWaitForGraphCycle(dependencyEdges = [], { useCanonicalCode = false } = {}) {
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
          errorCode: useCanonicalCode ? 'ERR_DEPENDENCY_CYCLE_DETECTED' : 'ERROR_WORKFLOW_DEPENDENCY_CYCLE',
          canonicalErrorCode: 'ERR_DEPENDENCY_CYCLE_DETECTED',
          legacyErrorCode: 'ERROR_WORKFLOW_DEPENDENCY_CYCLE',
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
    flush: true,
  });
  try {
    fileSystem.renameSync(temporaryFilePath, ledgerFilePath);
    // Trên POSIX, đồng bộ mục thư mục sau khi đổi tên để giữ bản mới khi mất điện.
    if (process.platform !== 'win32') {
      const directoryHandle = fileSystem.openSync(filePath.dirname(ledgerFilePath), 'r');
      try { fileSystem.fsyncSync(directoryHandle); } finally { fileSystem.closeSync(directoryHandle); }
    }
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
    qaVerdictEvents: [],
    remediationAttemptEvents: [],
    collaborationDisputes: {},
    issue_aliases: {},
    transientRetries: [],
    workerRestarts: [],
    handoffHistory: [],
    approvalEscalations: {},
    researchPlanDebateRoundsByVersion: {},
  };
}

/** Tuần tự hoá cập nhật JSON giữa các tiến trình. SQLite luôn lấy khóa sau khóa này. */
function withLedgerWriteLock(ledgerFilePath, action) {
  fileSystem.mkdirSync(filePath.dirname(ledgerFilePath), { recursive: true });
  // Khóa SQLite tự được giải phóng khi tiến trình chết, kể cả lúc JSON ở PREPARED.
  const lockName = '.writer-' + computeSha256Hex(filePath.basename(ledgerFilePath).toLowerCase()).slice(0, 24) + '.sqlite';
  const writerLock = new DatabaseSync(filePath.join(filePath.dirname(ledgerFilePath), lockName));
  try {
    writerLock.exec('PRAGMA busy_timeout = 5000');
    return withImmediateTransaction(writerLock, action);
  } finally {
    writerLock.close();
  }
}

/** Khôi phục các trường v1 cũ khi sổ được đọc bởi mã có journal. */
function initializeEventCollections(state) {
  state.qaVerdictEvents ??= [];
  state.remediationAttemptEvents ??= [];
  state.collaborationDisputes ??= {};
  state.issue_aliases ??= {};
  return state;
}

/** Ghi thời điểm và bản chiếu v1 từ một nhật ký đã được kiểm tra. */
function persistLedgerState(ledgerFilePath, state) {
  state.updatedAt = new Date().toISOString();
  writeLedgerAtomically(ledgerFilePath, state);
  return state;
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
    return initializeEventCollections(parsedState);
  }

  /** Cập nhật dấu thời gian và lưu bền vững trạng thái sổ nhật ký. */
  function persistState(stateObject) {
    return persistLedgerState(ledgerFilePath, stateObject);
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

  /** Gộp alias có cùng căn nguyên và áp trần vòng trao đổi theo quyết định đã xác thực. */
  function registerCollaborationRound({ issue, actorContext = {}, roundSummary, hasNewDiscriminatingEvidence = false }) {
    const state = readState();
    const identity = computeFindingCanonicalFingerprint(issue);
    const aliases = [...new Set([issue.issueId, issue.id, issue.alias, issue.canonicalIssueId,
      ...(issue.issue_aliases ?? issue.aliases ?? [])].map(normalizeKeyFragment).filter(Boolean))];
    const priorIdentifiers = new Set([state.issue_aliases[identity],
      ...aliases.map((alias) => Object.hasOwn(state.issue_aliases, alias) ? state.issue_aliases[alias] : null)]
      .filter(Boolean));
    if (priorIdentifiers.size > 1) throw createLedgerError('ERR_LEDGER_DIVERGENCE', 'Alias trỏ tới nhiều vấn đề.');
    const canonicalIssueId = [...priorIdentifiers][0] ?? identity;
    const dispute = state.collaborationDisputes[canonicalIssueId] ?? {
      canonicalIssueId, channelKind: 'COLLABORATION_DISPUTE', issue_aliases: [], rounds: [],
    };
    const authorization = actorContext.reopenAuthorization;
    const authorizationRef = authorization?.authorityLevel === 'OWNER_SIGNED' &&
      authorization.canonicalIssueId === canonicalIssueId && typeof authorization.decisionRef === 'string'
      ? authorization.decisionRef.trim() : '';
    const authorizations = dispute.rounds.filter((round) => round.reopenDecisionRef);
    const lastReopen = dispute.rounds.findLastIndex((round) => round.reopenDecisionRef);
    const requiresReopen = dispute.rounds.length - Math.max(lastReopen, 0) >= MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS;
    if (requiresReopen && (!authorizationRef || authorizations.some((round) => round.reopenDecisionRef === authorizationRef))) {
      throw createLedgerError('ERR_COLLABORATION_ROUND_CAP', canonicalIssueId);
    }
    const round = {
      roundNumber: dispute.rounds.length + 1, roundSummary: String(roundSummary ?? ''),
      actorId: actorContext.actorId ?? null, hasNewDiscriminatingEvidence: hasNewDiscriminatingEvidence === true,
      reopenDecisionRef: requiresReopen ? authorizationRef : null, recordedAtUtc: new Date().toISOString(),
    };
    dispute.rounds.push(round);
    dispute.issue_aliases = [...new Set([...dispute.issue_aliases, ...aliases])];
    state.collaborationDisputes[canonicalIssueId] = dispute;
    // Lưu cả căn nguyên đã biết để lượt sau nhận diện khi tác nhân bỏ alias.
    for (const alias of [...aliases, identity]) {
      Object.defineProperty(state.issue_aliases, alias, { value: canonicalIssueId, enumerable: true, configurable: true });
    }
    persistState(state);
    return { canonicalIssueId, channelKind: dispute.channelKind, issue_aliases: dispute.issue_aliases, ...round };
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
    appendLocalJournalEvent(stateObject, record, {
      kind: 'REMEDIATION_ATTEMPT', outcome: 'REGISTERED', attemptIdentifier, strategySignature,
    });
    record.attemptCount = record.distinctStrategies.length;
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
    const isVerdict = normalizedOutcome === 'QA_PASS' || normalizedOutcome === 'QA_FAIL';
    if (isVerdict) {
      const last = stateObject.qaVerdictEvents.findLast((event) => event.attemptIdentifier === attemptIdentifier &&
        event.findingFingerprint === record.canonicalFingerprint);
      if (last?.outcome === normalizedOutcome && last.candidateHash === (candidateHash ?? attemptEntry.candidateHash) &&
          (!tradeoffConflict || record.tradeoffConflict)) {
        return { findingId: record.findingId, consecutiveQaFails: record.consecutiveQaFails,
          rootCauseAnalysisCheckpointRequired: record.rootCauseAnalysisCheckpointRequired };
      }
      preserveLegacyQaCounters(stateObject, record);
      appendLocalJournalEvent(stateObject, record, {
        kind: 'QA_VERDICT', attemptIdentifier, outcome: normalizedOutcome,
        candidateHash: candidateHash ?? attemptEntry.candidateHash,
      });
    }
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
    if (isVerdict) projectLedgerEvents(stateObject);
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
    const rcaCheckpointId = randomUUID();
    record.rootCauseAnalysisCheckpoints.push({
      rcaCheckpointId, consumedByGrantId: null,
      rootCauseSummary: String(rootCauseSummary).trim(),
      evidenceReference: String(evidenceReference).trim(),
      recordedAt: new Date().toISOString(),
    });
    record.rootCauseAnalysisCheckpointRequired = false;
    persistState(stateObject);
    return { findingId: record.findingId, checkpointCount: record.rootCauseAnalysisCheckpoints.length, rcaCheckpointId };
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

  /** Tiêu checkpoint một lần, cho phép chạy lại cùng grant sau khi ghi bị gián đoạn. */
  function consumeRootCauseAnalysisCheckpoint({ findingId, rcaCheckpointId, grantId, attemptIdentifier }) {
    const state = readState();
    const record = resolveOrCreateFindingRecord(state, findingId);
    const checkpoint = record.rootCauseAnalysisCheckpoints.find((entry) => entry.rcaCheckpointId === rcaCheckpointId);
    if (!checkpoint || !grantId) throw createLedgerError('ERROR_INVALID_RCA_CHECKPOINT', findingId);
    checkpoint.consumedByGrantId = mergeCheckpointGrant(checkpoint.consumedByGrantId, grantId);
    checkpoint.consumedByAttemptId = mergeCheckpointGrant(checkpoint.consumedByAttemptId, attemptIdentifier);
    persistState(state);
    return checkpoint;
  }

  const mutations = {
    registerCollaborationRound,
    consumeRootCauseAnalysisCheckpoint,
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
  return {
    getSnapshot: readState,
    ...Object.fromEntries(Object.entries(mutations).map(([name, mutation]) =>
      [name, (input) => withLedgerWriteLock(ledgerFilePath, () => mutation(input))])),
  };
}

/** Giữ số đếm cũ làm mốc khi chuyển lần đầu sang journal có thứ tự. */
function preserveLegacyQaCounters(state, finding) {
  if (finding.legacyQaCounters || state.qaVerdictEvents.some((event) =>
      event.findingFingerprint === finding.canonicalFingerprint)) return;
  finding.legacyQaCounters = {
    consecutiveQaFails: finding.consecutiveQaFails ?? 0,
    totalQaFails: finding.totalQaFails ?? Math.max(finding.consecutiveQaFails ?? 0,
      finding.distinctStrategies.filter((entry) => entry.outcome === 'QA_FAIL').length),
  };
}

/** Ghi sự kiện từ đường JSON v1, giữ lịch sử trước khi có SQLite chung. */
function appendLocalJournalEvent(state, finding, fields) {
  const eventId = randomUUID();
  const causalSequence = [...state.qaVerdictEvents, ...state.remediationAttemptEvents]
    .reduce((largest, event) => Math.max(largest, event.causalSequence), 0) + 1;
  const event = { ...fields, eventId, syncIntentId: eventId, causalSequence,
    findingFingerprint: finding.canonicalFingerprint, findingId: finding.findingId,
    syncState: 'COMMITTED', localOnly: true, consumedByGrantId: null, recordedAtUtc: new Date().toISOString() };
  const collection = isQaVerdictEvent(event) ? state.qaVerdictEvents : state.remediationAttemptEvents;
  collection.push(event);
}

/** Ghép quyền tiêu checkpoint theo quy tắc ghi một lần. */
function mergeCheckpointGrant(previous, incoming) {
  if (previous && incoming && previous !== incoming) {
    throw createLedgerError('ERR_LEDGER_DIVERGENCE', 'Cùng checkpoint đã được cấp cho hai grant.');
  }
  return previous ?? incoming ?? null;
}

/** Sắp theo thứ tự nhân quả, giữ kết quả tất định giữa hai kho khi có phiên ghi khác nhau. */
function compareLedgerEvents(left, right) {
  return left.causalSequence - right.causalSequence || left.eventId.localeCompare(right.eventId, 'en');
}

function isQaVerdictEvent(event) {
  return event.kind === 'QA_VERDICT' || event.kind === 'QA_VERDICT_RECORDED' ||
    event.outcome === 'QA_PASS' || event.outcome === 'QA_FAIL';
}

/** Kiểm định danh và trường bắt buộc trước khi đưa sự kiện vào nhật ký. */
function validateJournalEvent(event) {
  const fields = ['eventId', 'syncIntentId', 'kind', 'findingFingerprint', 'outcome', 'recordedAtUtc'];
  if (fields.some((field) => typeof event?.[field] !== 'string' || !event[field].trim()) ||
      !Number.isSafeInteger(event.causalSequence) || event.causalSequence < 1 ||
      !Number.isFinite(Date.parse(event.recordedAtUtc)) ||
      (event.consumedByGrantId != null && (typeof event.consumedByGrantId !== 'string' ||
        !event.consumedByGrantId.trim()))) {
    throw createLedgerError('ERR_LEDGER_DIVERGENCE', 'Sự kiện thiếu định danh hoặc thứ tự nhân quả hợp lệ.');
  }
}

/** Hợp nhất theo cả hai khoá. Chỉ trạng thái commit và quyền tiêu grant được bổ sung một chiều. */
function mergeLedgerEvents(events) {
  const byIdentifier = new Map();
  const bySyncIntent = new Map();
  // Đọc mọi bản sao để phát hiện cùng định danh với payload hoặc grant khác.
  for (const event of events) {
    validateJournalEvent(event);
    const { syncState, consumedByGrantId, ...payload } = event;
    const existing = byIdentifier.get(event.eventId);
    const intentOwner = bySyncIntent.get(event.syncIntentId);
    if ((existing && !isDeepStrictEqual(existing.payload, payload)) || (intentOwner && intentOwner !== event.eventId)) {
      throw createLedgerError('ERR_LEDGER_DIVERGENCE', event.eventId);
    }
    bySyncIntent.set(event.syncIntentId, event.eventId);
    byIdentifier.set(event.eventId, {
      payload,
      syncState: syncState === 'COMMITTED' || existing?.syncState === 'COMMITTED' ? 'COMMITTED' : 'PREPARED',
      consumedByGrantId: mergeCheckpointGrant(existing?.consumedByGrantId, consumedByGrantId),
    });
  }
  return [...byIdentifier.values()].map(({ payload, ...fields }) => ({ ...payload, ...fields })).sort(compareLedgerEvents);
}

/** Đọc các bản đã commit trong đúng project, task và lane. */
function readSqliteEvents(database, scope) {
  return database.prepare(`
    SELECT * FROM remediation_attempt_records
    WHERE project_id = ? AND task_id = ? AND lane_id = ? AND sync_intent_id IS NOT NULL
  `).all(scope.projectId, scope.taskIdentifier, scope.laneId).map((row) => {
    try {
      const event = JSON.parse(row.event_sequence_json);
      if (event.eventId !== row.record_id || event.syncIntentId !== row.sync_intent_id ||
          event.findingFingerprint !== row.canonical_fingerprint || event.outcome !== row.outcome) {
        throw new Error('Conflicting SQLite event columns');
      }
      return { ...event, syncState: 'COMMITTED',
        consumedByGrantId: mergeCheckpointGrant(event.consumedByGrantId, row.grant_id) };
    } catch (cause) {
      const error = createLedgerError('ERR_LEDGER_DIVERGENCE', row.record_id);
      error.cause = cause;
      throw error;
    }
  });
}

/** Lưu sự kiện hoặc bổ sung quyền tiêu checkpoint đã có chứng cứ ở kho kia. */
function writeSqliteEvents(database, scope, events) {
  const insert = database.prepare(`
    INSERT INTO remediation_attempt_records (record_id, project_id, task_id, lane_id, finding_id,
      canonical_fingerprint, strategy_fingerprint, strategy_description, model, agent, grant_id,
      outcome, created_at_utc, sync_intent_id, channel_kind, canonical_issue_id, issue_alias_json, event_sequence_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(record_id) DO UPDATE SET grant_id = excluded.grant_id, event_sequence_json = excluded.event_sequence_json
    WHERE project_id = excluded.project_id AND task_id = excluded.task_id AND lane_id = excluded.lane_id
      AND sync_intent_id = excluded.sync_intent_id AND (grant_id IS NULL OR grant_id = excluded.grant_id)
  `);
  // Dùng một statement cho cả lần ghi đầu và lần phục hồi của cùng sự kiện.
  for (const event of events) {
    const result = insert.run(event.eventId, scope.projectId, scope.taskIdentifier, scope.laneId,
      event.findingId ?? event.findingFingerprint, event.findingFingerprint,
      event.strategySignature ?? event.strategyFingerprint ?? event.strategy?.strategySignature ?? '',
      event.strategyDescription ?? '', event.model ?? null, event.actorId ?? null, event.consumedByGrantId,
      event.outcome, event.recordedAtUtc, event.syncIntentId, event.channelKind ?? 'QA_REMEDIATION',
      event.canonicalIssueId ?? null, JSON.stringify(event.issue_aliases ?? event.issueAliases ?? []),
      JSON.stringify({ ...event, syncState: 'COMMITTED' }));
    if (result.changes !== 1) throw createLedgerError('ERR_LEDGER_DIVERGENCE', event.eventId);
  }
}

/** Lấy sự kiện của lane hiện tại. Journal v1 chưa ghi scope được nhận trong lần phát lại đầu. */
function readJsonEvents(state, scope) {
  return [...state.qaVerdictEvents, ...state.remediationAttemptEvents].filter((event) =>
    !event.localOnly &&
    (event.projectId === undefined || event.projectId === scope.projectId) &&
    (event.laneId === undefined || event.laneId === scope.laneId));
}

function updateJsonEventCollections(state, previousEvents, mergedEvents) {
  const previousIdentifiers = new Set(previousEvents.map((event) => event.eventId));
  state.qaVerdictEvents = [...state.qaVerdictEvents.filter((event) => !previousIdentifiers.has(event.eventId)),
    ...mergedEvents.filter(isQaVerdictEvent)].sort(compareLedgerEvents);
  state.remediationAttemptEvents = [
    ...state.remediationAttemptEvents.filter((event) => !previousIdentifiers.has(event.eventId)),
    ...mergedEvents.filter((event) => !isQaVerdictEvent(event)),
  ].sort(compareLedgerEvents);
}

/** Chiếu các sự kiện đã hợp nhất về trường đếm v1 mà API Grant và Company đang đọc. */
function projectLedgerEvents(state) {
  const findingEvents = Map.groupBy([...state.qaVerdictEvents, ...state.remediationAttemptEvents], (event) =>
    event.findingFingerprint);
  const checkpoints = new Map();
  // Lập chỉ mục checkpoint đã có để phát hiện tiêu kép kể cả qua alias khác.
  for (const finding of Object.values(state.findingsByFingerprint)) {
    for (const checkpoint of finding.rootCauseAnalysisCheckpoints) {
      if (checkpoint.rcaCheckpointId) checkpoints.set(checkpoint.rcaCheckpointId, checkpoint);
    }
  }
  // Chiếu độc lập từng finding. Lịch sử v1 tạo trước khi có journal vẫn được lưu.
  for (const [fingerprint, events] of findingEvents) {
    events.sort(compareLedgerEvents);
    const finding = Object.hasOwn(state.findingsByFingerprint, fingerprint) ? state.findingsByFingerprint[fingerprint]
      : { findingId: events.find((event) => event.findingId)?.findingId ?? fingerprint,
        canonicalFingerprint: fingerprint, distinctStrategies: [], rootCauseAnalysisCheckpoints: [],
        regressionReruns: [], diagnosticAttempts: [], aliasLineage: [] };
    const strategies = new Map(finding.distinctStrategies.map((strategy) => [strategy.strategySignature, strategy]));
    const verdicts = events.filter(isQaVerdictEvent);
    if (verdicts.length > 0) {
      let consecutiveQaFails = finding.legacyQaCounters?.consecutiveQaFails ?? 0;
      let totalQaFails = finding.legacyQaCounters?.totalQaFails ?? 0;
      // Chỉ đếm chuỗi QA_FAIL ở cuối lịch sử, QA_PASS đặt lại bộ đếm liên tiếp.
      for (const verdict of verdicts) {
        if (verdict.outcome === 'QA_PASS') consecutiveQaFails = 0;
        if (verdict.outcome === 'QA_FAIL') {
          consecutiveQaFails += 1;
          totalQaFails += 1;
        }
      }
      finding.consecutiveQaFails = consecutiveQaFails;
      finding.totalQaFails = totalQaFails;
    }
    // Giữ mọi chiến lược khác nhau và chuyển quyền tiêu nếu có bản ghi checkpoint.
    for (const event of events) {
      const signature = event.strategySignature ?? event.strategyFingerprint ?? event.strategy?.strategySignature;
      if (signature && !strategies.has(signature)) strategies.set(signature, {
        strategySignature: signature, attemptIdentifier: event.attemptIdentifier ?? event.eventId,
        strategy: event.strategy ?? null, outcome: event.outcome, registeredAt: event.recordedAtUtc,
      });
      const checkpointIdentifier = event.rcaCheckpointId ?? event.rootCauseAnalysisCheckpoint?.rcaCheckpointId;
      if (checkpointIdentifier) {
        let checkpoint = checkpoints.get(checkpointIdentifier);
        if (!checkpoint) {
          checkpoint = { ...event.rootCauseAnalysisCheckpoint, rcaCheckpointId: checkpointIdentifier,
            recordedAt: event.recordedAtUtc };
          checkpoints.set(checkpointIdentifier, checkpoint);
          finding.rootCauseAnalysisCheckpoints.push(checkpoint);
        }
        checkpoint.consumedByGrantId = mergeCheckpointGrant(checkpoint.consumedByGrantId, event.consumedByGrantId);
        if (event.consumedByGrantId && event.attemptIdentifier) {
          checkpoint.consumedByAttemptId = mergeCheckpointGrant(checkpoint.consumedByAttemptId, event.attemptIdentifier);
        }
      }
    }
    finding.distinctStrategies = [...strategies.values()];
    finding.attemptCount = new Set([
      ...finding.distinctStrategies.map((strategy) => strategy.attemptIdentifier),
      ...events.filter((event) => !isQaVerdictEvent(event) &&
        !/CHECKPOINT/u.test(event.kind) && event.channelKind !== 'COLLABORATION_DISPUTE')
        .map((event) => event.attemptIdentifier ?? event.eventId),
    ]).size;
    finding.rootCauseAnalysisCheckpointRequired =
      (finding.consecutiveQaFails ?? 0) >= ROOT_CAUSE_ANALYSIS_CONSECUTIVE_FAIL_THRESHOLD &&
      !finding.rootCauseAnalysisCheckpoints.some((checkpoint) => checkpoint.rootCauseSummary && checkpoint.evidenceReference);
    state.findingsByFingerprint[fingerprint] = finding;
    state.findingFingerprintByAlias[finding.findingId] = fingerprint;
  }
}

/** Thực hiện prepare, commit SQLite, rồi hoàn tất JSON. Gọi không có event để phục hồi cả hai phía. */
function synchronizeLedger({ ledgerFilePath, database, taskIdentifier, projectId, laneId, event, faultInjectionHook }) {
  const scope = { taskIdentifier, projectId, laneId };
  if (![taskIdentifier, projectId, laneId].every((value) => typeof value === 'string' && value.trim())) {
    throw createLedgerError('ERR_LEDGER_DIVERGENCE', 'Thiếu scope đồng bộ journal.');
  }
  const ledger = createRemediationAttemptLedger({ ledgerFilePath, taskIdentifier });
  return withLedgerWriteLock(ledgerFilePath, () => {
    const state = ledger.getSnapshot();
    for (const finding of Object.values(state.findingsByFingerprint)) preserveLegacyQaCounters(state, finding);
    const jsonEvents = readJsonEvents(state, scope);
    const databaseEvents = readSqliteEvents(database, scope);
    const priorEvents = mergeLedgerEvents([...jsonEvents, ...databaseEvents]);
    const previous = event && priorEvents.find((entry) => entry.eventId === event.eventId ||
      entry.syncIntentId === event.syncIntentId);
    if (event) {
      const nextSequence = [...priorEvents, ...state.qaVerdictEvents, ...state.remediationAttemptEvents]
        .reduce((largest, entry) => Math.max(largest, entry.causalSequence), 0) + 1;
      const eventIdentifier = event.eventId ?? previous?.eventId ?? randomUUID();
      const incoming = {
        ...event, eventId: eventIdentifier, syncIntentId: event.syncIntentId ?? previous?.syncIntentId ?? eventIdentifier,
        causalSequence: event.causalSequence ?? previous?.causalSequence ?? nextSequence,
        recordedAtUtc: event.recordedAtUtc ?? previous?.recordedAtUtc ?? new Date().toISOString(),
        projectId, laneId, syncState: 'PREPARED', consumedByGrantId: event.consumedByGrantId ?? null,
      };
      const prepared = mergeLedgerEvents([...priorEvents, incoming]);
      // Kiểm quyền tiêu checkpoint trước khi có bất kỳ bản ghi bền vững mới nào.
      const trial = structuredClone(state);
      updateJsonEventCollections(trial, jsonEvents, prepared);
      projectLedgerEvents(trial);
      updateJsonEventCollections(state, jsonEvents, prepared);
      persistLedgerState(ledgerFilePath, state);
      faultInjectionHook?.('AFTER_JSON_PREPARED_BEFORE_SQLITE_COMMIT');
    }
    const preparedEvents = readJsonEvents(state, scope);
    let committed;
    withImmediateTransaction(database, () => {
      const storedEvents = readSqliteEvents(database, scope);
      committed = mergeLedgerEvents([...preparedEvents, ...storedEvents])
        .map((entry) => ({ ...entry, syncState: 'COMMITTED' }));
      updateJsonEventCollections(state, preparedEvents, committed);
      projectLedgerEvents(state);
      const storedByIdentifier = new Map(storedEvents.map((entry) => [entry.eventId, entry]));
      writeSqliteEvents(database, scope, committed.filter((entry) =>
        !isDeepStrictEqual(entry, storedByIdentifier.get(entry.eventId))));
    });
    if (event) faultInjectionHook?.('AFTER_SQLITE_COMMIT_BEFORE_JSON_COMMITTED');
    const current = ledger.getSnapshot();
    if (!isDeepStrictEqual(current, state)) persistLedgerState(ledgerFilePath, state);
    return { ...state, events: committed };
  });
}

/** Ghi một sự kiện cùng định danh qua JSON và SQLite để lần chạy lại có thể nhận ra nó. */
export function executeCrossStoreLedgerSync(options) {
  if (!options?.event) throw createLedgerError('ERR_LEDGER_DIVERGENCE', 'Thiếu sự kiện cần đồng bộ.');
  return synchronizeLedger(options);
}

/** Phục hồi hai kho cùng scope sau gián đoạn và tính lại các bộ đếm. */
export function reconcileCrossStoreLedger(options) {
  return synchronizeLedger({ ...options, event: null });
}
