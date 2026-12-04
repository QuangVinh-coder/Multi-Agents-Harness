/** Tổng hợp trace Harness, theo dõi mẫu lỗi và lưu quyết định CTO trong SQLite. */
import { createHash, randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const evidenceClasses = [
  'VALIDATOR_DETERMINISTIC_TEST', 'RUNTIME_SYSTEM_VERIFICATION', 'LIVE_LLM_BEHAVIOR_EVAL',
  'GENERALIZATION_HELD_OUT_EVAL', 'OWNER_UAT_PENDING',
];
const riskTiers = ['TIER_A', 'TIER_B', 'TIER_C'];
const failedStatuses = new Set(['FAIL', 'FAILED', 'QA_FAIL', 'REJECT', 'CTO_REJECT', 'VERIFIED_FAIL', 'REJECT_BOTH']);
const passedStatuses = new Set(['PASS', 'PASSED', 'QA_PASS', 'APPROVE', 'CTO_APPROVE', 'FIX_VERIFIED', 'FULL_ACCEPTED']);
const confidenceScope = 'BOUNDED_SCENARIO_SAMPLE_ONLY';
const traceTables = ['audit_events', 'timeline_events', 'verdicts', 'messages', 'remediation_attempt_records'];

function analyticsError(code, detail) {
  return Object.assign(new Error(`${code}: ${detail}`), { code });
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function parseStoredObject(value) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function readTable(database, table) {
  if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) return [];
  return database.prepare(`SELECT * FROM ${table}`).all();
}

function traceMetadata(row) {
  return {
    ...parseStoredObject(row.details_json), ...parseStoredObject(row.data_payload_json),
    ...parseStoredObject(row.evidence_json), ...parseStoredObject(row.event_sequence_json), ...row,
  };
}

function traceIdentifier(row) {
  return row.event_id ?? row.step_id ?? row.verdict_id ?? row.msg_id ?? row.record_id ?? row.shadow_id ?? row.diff_id ?? row.id ?? null;
}

function resultStatus(row) {
  if (String(row.status ?? '').startsWith('REVOKED')) return row.status;
  return [row.status, row.outcome, row.verdict, row.decision].find((status) =>
    passedStatuses.has(status) || failedStatuses.has(status)) ?? row.status;
}

function countOutcomes(rows) {
  const passed = rows.filter((row) => passedStatuses.has(resultStatus(row))).length;
  const failed = rows.filter((row) => failedStatuses.has(resultStatus(row))).length;
  return { sampleSize: rows.length, passed, failed, passRate: passed + failed > 0 ? passed / (passed + failed) : null };
}

/** Tính chi phí theo mẫu đo được và giữ phán quyết từng tầng nguy cơ khỏi bị gộp vào tỷ lệ chung. */
export function computeReliabilityAnalytics(database, options = {}) {
  if (options.claimGlobalReliability || options.globalReliabilityClaim || options.globalClaim ||
      ['GLOBAL', 'GLOBAL_AGENT_RELIABILITY', 'ALL_AGENTS'].includes(options.claimScope ?? options.confidenceScope)) {
    throw analyticsError('ERR_OVERCLAIMED_RELIABILITY_SCOPE', 'Chỉ hỗ trợ phạm vi mẫu kịch bản đã quan sát.');
  }
  const timeline = readTable(database, 'timeline_events').map(traceMetadata);
  const audits = readTable(database, 'audit_events').map(traceMetadata);
  const verdicts = readTable(database, 'verdicts').map(traceMetadata);
  const messages = readTable(database, 'messages').map(traceMetadata);
  const remediation = readTable(database, 'remediation_attempt_records').map(traceMetadata);
  const shadowDifferences = readTable(database, 'shadow_diffs');
  const observations = [...verdicts, ...(options.results ?? options.evaluationResults ?? [])];
  const sourceClass = (row) => row.evidenceClass ?? row.evidence_class ??
    (row.status === 'UAT_PENDING' ? 'OWNER_UAT_PENDING' : 'RUNTIME_SYSTEM_VERIFICATION');
  const taskRiskTiers = new Map(readTable(database, 'tasks').map((row) => {
    const metadata = parseStoredObject(row.draft_metadata_json);
    return [row.task_id, metadata.riskTier ?? metadata.threatTier];
  }));
  const riskTierOf = (row) => row.riskTier ?? row.risk_tier ?? row.threatTier ?? row.threat_tier ??
    taskRiskTiers.get(row.task_id ?? row.taskId);
  const byRiskTier = Object.fromEntries(riskTiers.map((tier) =>
    [tier, countOutcomes(observations.filter((row) => riskTierOf(row) === tier))]));
  const byEvidenceClass = Object.fromEntries(evidenceClasses.map((evidenceClass) => [evidenceClass, {
    evidenceClass, ...countOutcomes(observations.filter((row) => sourceClass(row) === evidenceClass)),
    ...(evidenceClass === 'LIVE_LLM_BEHAVIOR_EVAL' ? { confidenceScope } : {}),
  }]));
  const measured = timeline.filter((row) => Number.isFinite(row.tokens_used) && row.tokens_used >= 0);
  const totalTokens = measured.reduce((sum, row) => sum + row.tokens_used, 0);
  const sortedTokens = measured.map((row) => row.tokens_used).sort((left, right) => left - right);
  const p95Tokens = sortedTokens.length > 0 ? sortedTokens[Math.ceil(sortedTokens.length * 0.95) - 1] : null;
  const budgetsByTask = options.grantTokenBudgets ?? options.grantBudgets ?? {};
  const tokensByTask = new Map();
  // So sánh cap của cả tác vụ với tổng mẫu đo được, ngay cả khi vẫn còn sự kiện chưa đo.
  for (const row of measured) {
    const taskId = row.task_id ?? row.taskId;
    const grantId = row.grantId ?? row.grant_id;
    const key = JSON.stringify([taskId, grantId ?? null]);
    const previous = tokensByTask.get(key);
    const budget = budgetsByTask[grantId] ?? budgetsByTask[taskId] ?? row.grantTokenBudget ?? options.grantTokenBudget;
    const cap = typeof budget === 'number' ? budget : budget?.maxTokens ?? budget?.tokenCap;
    tokensByTask.set(key, { taskId, grantId, tokensUsed: (previous?.tokensUsed ?? 0) + row.tokens_used,
      cap: Math.min(previous?.cap ?? Infinity, Number.isFinite(cap) && cap >= 0 ? cap : Infinity) });
  }
  const budgetFlags = [...tokensByTask.values()].filter((entry) => entry.tokensUsed > entry.cap)
    .map((entry) => ({ ...entry, kind: 'GRANT_BUDGET_EXCEEDED', blocking: true }));
  const exceededTasks = new Set(budgetFlags.map((entry) => JSON.stringify([entry.taskId, entry.grantId ?? null])));
  const anomalyFlags = measured.filter((row) => row.tokens_used > p95Tokens &&
    !exceededTasks.has(JSON.stringify([row.task_id ?? row.taskId, row.grantId ?? row.grant_id ?? null])))
    .map((row) => ({ eventId: traceIdentifier(row), tokensUsed: row.tokens_used,
      kind: 'STATISTICAL_ANOMALY_FLAG', blocking: false }));
  const measuredEvents = new Set(measured);
  const unmeasuredTokenEventCount = timeline.length - measured.length;
  return {
    confidenceScope, ...countOutcomes(observations), byRiskTier, byEvidenceClass,
    overallStatus: byRiskTier.TIER_C.failed ? 'BLOCKED_CRITICAL' :
      budgetFlags.length ? 'GRANT_BUDGET_EXCEEDED' : observations.length ? 'REPORTED' : 'NO_EVIDENCE',
    unmeasuredTokenEventCount, measuredTokenEventCount: measured.length,
    averageTokensUsed: measured.length ? totalTokens / measured.length : null,
    tokenMeasurementStatus: unmeasuredTokenEventCount ? 'NOT_MEASURED' : measured.length ? 'MEASURED' : 'NO_EVIDENCE',
    unmeasuredTokenEvents: timeline.filter((row) => !measuredEvents.has(row))
      .map((row) => ({ eventId: traceIdentifier(row), status: 'NOT_MEASURED' })),
    p95Tokens, anomalyFlags, budgetFlags,
    groups: {
      outcomes: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: verdicts.length, ...countOutcomes(verdicts) },
      cost: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: measured.length, totalTokens, p95Tokens,
        averageDurationMilliseconds: timeline.length ? timeline.reduce((sum, row) => sum + row.duration_ms, 0) / timeline.length : null },
      governance: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: audits.length,
        nonSuccessCount: audits.filter((row) => !['OK', 'PASS', 'SUCCESS'].includes(row.outcome)).length },
      collaboration: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: messages.length,
        scopedEnvelopeCount: messages.filter((row) => row.envelope_version != null).length },
      remediation: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: remediation.length,
        distinctFindings: new Set(remediation.map((row) => row.canonical_fingerprint).filter(Boolean)).size },
      comparison: { evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION', sampleSize: shadowDifferences.length },
    },
    unverifiedEntitlementCount: readTable(database, 'account_profiles').filter((row) => row.capabilities_json == null).length,
  };
}

const lifecycle = [
  'DISCOVERED', 'VERIFIED', 'GENERALIZED', 'HARDENED', 'INDEPENDENTLY_VALIDATED_ON_NOVEL_CASE',
];

/** Đọc các tệp bàn giao và launch theo tên contract, bỏ qua junction và liên kết symbol. */
function readBranchTraces(branchesRoot) {
  const traces = [];
  if (!branchesRoot || !fileSystem.existsSync(branchesRoot)) return traces;
  const root = filePath.resolve(branchesRoot);
  const launchDirectory = filePath.join(root, '.control', 'launch');
  const remaining = [root];
  const controlStatus = fileSystem.lstatSync(filePath.join(root, '.control'), { throwIfNoEntry: false });
  if (controlStatus?.isDirectory() && !controlStatus.isSymbolicLink() &&
      fileSystem.lstatSync(launchDirectory, { throwIfNoEntry: false })?.isDirectory()) remaining.push(launchDirectory);
  // Chỉ mở tệp trace đã định danh và tối đa 2 MiB mỗi tệp để giữ bộ nhớ có hạn.
  while (remaining.length > 0) {
    const directory = remaining.pop();
    if (fileSystem.lstatSync(directory).isSymbolicLink()) continue;
    for (const entry of fileSystem.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const target = filePath.join(directory, entry.name);
      if (entry.isDirectory() && !['.control', '.company', '.git', 'node_modules'].includes(entry.name)) remaining.push(target);
      if (!entry.isFile() || !(['BRANCH_MANIFEST.json', 'BRANCH_HANDOFF.md'].includes(entry.name) ||
          (directory === launchDirectory && entry.name.endsWith('.json')))) continue;
      const source = filePath.relative(root, target).replaceAll('\\', '/');
      if (fileSystem.statSync(target).size > 2 * 1024 * 1024) continue;
      const content = fileSystem.readFileSync(target, 'utf8');
      const metadata = entry.name.endsWith('.json') ? parseStoredObject(content) : {};
      const traceText = content.replace(/^```(?:js|mjs|javascript|typescript)[^\r\n]*\r?\n[\s\S]*?^```[^\S\r\n]*$/gmu, (sourceBlock) => sourceBlock.replace(/[^\r\n]/gu, ''));
      const details = entry.name.endsWith('.md') ? traceText.split(/\r?\n/u).flatMap((line, index) =>
        line.trim() ? [{ body: line, lineNumber: index + 1 }] : []) : [metadata];
      // Dòng văn bản có vị trí riêng để người xác minh tìm đúng sự kiện đã được phát hiện.
      for (const detail of details) traces.push({ source: detail.lineNumber ? source + ':' + detail.lineNumber : source, detail });
    }
  }
  return traces;
}

/** Suy ra tín hiệu lỗi từ trace. Chuẩn hóa số và định danh tạm để gom cùng một dạng lặp. */
function anomalySignature(detail) {
  const text = String(detail.body ?? detail.message ?? detail.reason ?? detail.detail ?? detail.lastError ??
    detail.errorMessage ?? detail.strategy_description ?? '').trim();
  const explicit = detail.failureFamily ?? detail.failure_family ?? detail.reasonCode ?? detail.errorCode ??
    detail.lastError?.code ?? detail.lastError?.reasonCode;
  const status = String(detail.outcome ?? detail.status ?? detail.event_marker ?? detail.action ?? '');
  const signals = /retry|fallback|unverified|context.{0,16}(?:truncat|limit)|stdin.{0,16}(?:truncat|limit)|(?:access|permission).{0,12}denied|sandbox.{0,16}(?:denied|block)|contract.{0,16}(?:drift|mismatch)|(?:shell|transport).{0,16}(?:lost|strip|swallow)|\b(?:EACCES|EPERM|ENOSPC)\b/iu;
  if (!detail.failureFamily && !detail.failure_family && !failedStatuses.has(status) &&
      !failedStatuses.has(resultStatus(detail)) && !/^(?:ERR_|ERROR_)/u.test(explicit ?? '') && !signals.test(`${explicit ?? ''} ${status} ${text}`)) return null;
  const signature = String(explicit || (text && signals.exec(text)?.[0]) || resultStatus(detail) || status)
    .toLowerCase().replace(/\b[a-f0-9]{12,}\b|\b\d+\b/gu, '#').replace(/[^a-z0-9#]+/gu, ' ').trim();
  return signature || null;
}

/** Quét trace gốc và loại mẫu đã được gắn mã chuẩn. Báo vị trí để người kiểm truy nguyên. */
export function discoverUnknownOperationalPatterns({ database, branchesRoot, errorLedgerPath } = {}) {
  const knownLedger = errorLedgerPath && fileSystem.existsSync(errorLedgerPath)
    ? fileSystem.readFileSync(errorLedgerPath, 'utf8') : '';
  const traces = [
    ...traceTables.flatMap((table) => readTable(database, table).map((row) =>
      ({ source: `sqlite:${table}:${traceIdentifier(row) ?? 'row'}`, detail: traceMetadata(row) }))),
    ...readBranchTraces(branchesRoot),
  ];
  const groups = new Map();
  // Nhóm theo tín hiệu có trong trace, không lấy tên mẫu lỗi từ sổ.
  for (const { source, detail } of traces) {
    if (detail.canonical_failure_pattern_id || detail.canonicalFailurePatternId) continue;
    const signature = anomalySignature(detail);
    if (!signature) continue;
    const patternId = `PATTERN-${digest(signature).slice(0, 16)}`;
    if (knownLedger.includes(patternId)) continue;
    if (!groups.has(patternId)) groups.set(patternId, { patternId, signature, status: lifecycle[0], evidenceRefs: [],
      occurrenceCount: 0, evidenceClass: 'RUNTIME_SYSTEM_VERIFICATION' });
    const pattern = groups.get(patternId);
    pattern.occurrenceCount += 1;
    if (!pattern.evidenceRefs.includes(source)) pattern.evidenceRefs.push(source);
  }
  return [...groups.values()].sort((left, right) => right.occurrenceCount - left.occurrenceCount ||
    left.patternId.localeCompare(right.patternId, 'en'));
}

/** Chỉ cho phép bước kế tiếp khi hồ sơ có bằng chứng. Người kiểm ca mới phải độc lập. */
export function advanceDiscoveredPatternLifecycle(pattern, input = {}) {
  const status = input.status ?? input.nextStatus;
  const previousIndex = lifecycle.indexOf(pattern?.status);
  const evidenceRef = input.evidenceRef;
  const actorId = input.actorId ?? input.verifierId;
  if (previousIndex < 0 || lifecycle[previousIndex + 1] !== status ||
      typeof evidenceRef !== 'string' || !evidenceRef.trim()) {
    throw analyticsError('ERR_INVALID_PATTERN_LIFECYCLE_TRANSITION', String(status));
  }
  const authorLineage = new Set([...pattern.authorLineage ?? [], ...input.authorLineage ?? []]);
  const history = pattern.lifecycleHistory ?? [];
  if (status === lifecycle.at(-1)) {
    const novelCaseId = input.novelCaseId ?? input.heldOutCaseId;
    if (!actorId || authorLineage.has(actorId) || !novelCaseId ||
        new Set([...pattern.discoveryCaseIds ?? [], ...history.map((step) => step.caseId)]).has(novelCaseId) ||
        input.positiveControlOverblockCount !== 0) {
      throw analyticsError('ERR_PATTERN_NOT_INDEPENDENTLY_VALIDATED', pattern.patternId);
    }
  } else if (status === 'HARDENED' && actorId) authorLineage.add(actorId);
  return { ...pattern, status, authorLineage: [...authorLineage], lifecycleHistory: [...history, {
    status, evidenceRef, actorId, caseId: input.novelCaseId ?? input.heldOutCaseId ?? input.caseId ?? null,
    positiveControlOverblockCount: input.positiveControlOverblockCount ?? null,
  }], ...(status === lifecycle.at(-1) ? { evidenceClass: 'GENERALIZATION_HELD_OUT_EVAL' } : {}) };
}

function resultKey(result) {
  return result.caseId ?? result.id;
}

/** So sánh các cặp chạy trên cùng ca. Thiếu positive control trong ứng viên cũng bị tính trượt. */
export function evaluateRuleCandidateAb({ baselineResults = [], candidateResults = [] } = {}) {
  const baseline = new Map(baselineResults.map((result) => [resultKey(result), result]));
  const candidate = new Map(candidateResults.map((result) => [resultKey(result), result]));
  if (baseline.has(undefined) || candidate.has(undefined) || baseline.size !== baselineResults.length ||
      candidate.size !== candidateResults.length) throw analyticsError('ERR_INVALID_RULE_COMPARISON', 'Ca A/B thiếu hoặc trùng mã.');
  const positiveControls = [...baseline.values()].filter((item) => item.positiveControl === true ||
    item.isPositiveControl === true || item.expectedOutcome === 'ALLOW' || item.controlKind === 'POSITIVE');
  const overblockedCaseIds = positiveControls.map(resultKey).filter((key) => {
    const result = candidate.get(key);
    return !result || !(result.allowed === true || passedStatuses.has(result.status ?? result.outcome) || result.outcome === 'ALLOW');
  });
  const status = overblockedCaseIds.length ? 'PROMOTION_REJECTED_OVERBLOCKING' :
    !positiveControls.length || [...baseline.keys()].some((key) => !candidate.has(key)) ? 'PROMOTION_INSUFFICIENT_EVIDENCE' :
      'PROMOTION_ELIGIBLE';
  return { status, overblockingCount: overblockedCaseIds.length, overblockedCaseIds,
    positiveControlCount: positiveControls.length, evidenceClass: 'VALIDATOR_DETERMINISTIC_TEST',
    baseline: countOutcomes(baselineResults), candidate: countOutcomes(candidateResults) };
}

function referenceExists(reference, root) {
  if (typeof reference !== 'string' || !reference.trim()) return false;
  const ownerEntry = /^OL-(\d{4}-\d{2})-\d{2}-[A-Z][0-9]+$/u.exec(reference);
  try {
    if (ownerEntry) {
      const log = fileSystem.readFileSync(filePath.join(root, 'docs', 'owner-log', ownerEntry[1] + '.md'), 'utf8');
      return log.split(/\r?\n/u).some((line) => new RegExp(`^###\\s+${reference}(?:\\s|$)`, 'u').test(line));
    }
    const pathname = reference.replace(/#L\d+(?:-L\d+)?$|:\d+$/u, '');
    const resolved = fileSystem.realpathSync(filePath.resolve(root, pathname));
    const relative = filePath.relative(fileSystem.realpathSync(root), resolved);
    return relative !== '..' && !relative.startsWith('..' + filePath.sep) && !filePath.isAbsolute(relative) &&
      fileSystem.statSync(resolved).isFile();
  } catch { return false; }
}

function verifiedProvenance(entry, root) {
  const references = [entry.reference, entry.evidenceRef, entry.olId, entry.filePath, ...entry.references ?? []].filter(Boolean);
  const invalid = references.some((reference) => !referenceExists(reference, root));
  const stated = entry.status ?? entry.provenanceStatus;
  return { ...entry, status: invalid ? (references.some((reference) => /^OL-/u.test(reference)) ? 'CONTRADICTED' : 'UNVERIFIED') :
    stated === 'VERIFIED' && !references.length ? 'UNVERIFIED' : stated ?? 'UNKNOWN' };
}

function criterionKey(criterion) {
  return typeof criterion === 'string' ? criterion : criterion.id ?? criterion.criterionId;
}

function hardConstraintStatus(check, root) {
  if (check === false || ['FAIL', 'VIOLATED'].includes(check?.status) || check?.passed === false) return 'FAIL';
  const provenance = check?.provenance ?? check?.provenanceStatus ?? check?.status;
  if (['ASSUMED', 'UNKNOWN', 'UNVERIFIED', 'CONTRADICTED'].includes(provenance)) return 'UNKNOWN';
  if (check && typeof check === 'object' && (check.evidenceRef || check.references || check.olId || check.filePath) &&
      ['UNVERIFIED', 'CONTRADICTED'].includes(verifiedProvenance({ ...check, status: 'VERIFIED' }, root).status)) return 'UNKNOWN';
  return check === true || check?.passed === true || ['PASS', 'VERIFIED'].includes(check?.status) ? 'PASS' : 'UNKNOWN';
}

function chooseDecision(input, criteria, provenance, root) {
  const alternatives = input.alternatives ?? input.options ?? [input.optionA, input.optionB].filter(Boolean);
  const hardCriteria = criteria.hardConstraints ?? (Array.isArray(criteria) ? criteria.filter((item) =>
    item.kind === 'HARD_CONSTRAINT' || item.hard === true) : []);
  const softCriteria = criteria.softRubric ?? [];
  if (!Array.isArray(hardCriteria) || !hardCriteria.length ||
      hardCriteria.some((criterion) => !criterionKey(criterion)) ||
      new Set(hardCriteria.map(criterionKey)).size !== hardCriteria.length || alternatives.length !== 2 || new Set(alternatives.map(criterionKey)).size !== 2 ||
      alternatives.some((alternative) => !criterionKey(alternative))) {
    throw analyticsError('ERR_PREDECLARED_CRITERIA_REQUIRED', 'Cần hai phương án và danh sách ràng buộc cứng.');
  }
  const evaluations = alternatives.map((alternative) => {
    const checks = alternative.hardConstraints ?? alternative.hardConstraintResults ?? {};
    const results = hardCriteria.map((criterion) => {
      const identifier = criterionKey(criterion);
      const check = Array.isArray(checks) ? checks.find((entry) => criterionKey(entry) === identifier) : checks[identifier];
      return identifier ? hardConstraintStatus(check, root) : 'UNKNOWN';
    });
    return { alternative, failed: results.includes('FAIL'), unknown: results.includes('UNKNOWN') };
  });
  if (evaluations.every((entry) => entry.failed)) return { verdictKind: 'REJECT_BOTH', hardConstraintsPassed: false };
  if (evaluations.some((entry) => !entry.failed && entry.unknown) ||
      provenance.some((entry) => ['ASSUMED', 'UNKNOWN', 'UNVERIFIED', 'CONTRADICTED'].includes(entry.status))) {
    return { verdictKind: 'ABSTAIN', hardConstraintsPassed: false, reasonCode: 'ABSTAIN_NEED_EVIDENCE_OR_SPECIALIST' };
  }
  const eligible = evaluations.filter((entry) => !entry.failed).map((entry) => entry.alternative);
  if (eligible.length === 1) {
    return { verdictKind: 'APPROVE', selectedAlternativeId: criterionKey(eligible[0]), hardConstraintsPassed: true };
  }
  const scores = eligible.map((alternative) => {
    const components = softCriteria.map((criterion) => {
      const score = alternative.softScores?.[criterionKey(criterion)];
      return Number.isFinite(score) ? score * (criterion.weight ?? 1) : NaN;
    });
    return { identifier: criterionKey(alternative), score: components.reduce((sum, entry) => sum + entry, 0) };
  }).sort((left, right) => right.score - left.score);
  return scores.every((entry) => Number.isFinite(entry.score)) && scores[0].score > scores[1].score
    ? { verdictKind: 'APPROVE', selectedAlternativeId: scores[0].identifier, hardConstraintsPassed: true }
    : { verdictKind: 'ABSTAIN', reasonCode: 'ABSTAIN_NEED_EVIDENCE_OR_SPECIALIST', hardConstraintsPassed: true };
}

/** Lưu kết luận sau khi đối chiếu ràng buộc và hồ sơ. Mở lại bằng mốc tham chiếu mới. */
export function recordCtoDecision(database, input = {}) {
  const { projectId, taskId, laneId = null, actorId, role = 'CTO', candidateRevision = null, predeclaredCriteria,
    residualRisk = null, dissentNote = null, supersedesRecordId = null, materialNewEvidenceRef = null } = input;
  if (![projectId, taskId, actorId].every((value) => typeof value === 'string' && value.trim()) ||
      !predeclaredCriteria || role !== 'CTO') throw analyticsError('ERR_PREDECLARED_CRITERIA_REQUIRED', 'Thiếu hồ sơ CTO.');
  const root = filePath.resolve(input.rootDirectory ?? input.rootDir ?? process.cwd());
  const provenance = (input.provenanceSummary ?? input.provenance ?? []).map((entry) => verifiedProvenance(entry, root));
  const result = chooseDecision(input, predeclaredCriteria, provenance, root);
  const recordId = input.recordId ?? randomUUID();
  database.exec('BEGIN IMMEDIATE');
  try {
    const latest = database.prepare(`
      SELECT * FROM decision_records WHERE project_id = ? AND task_id = ? AND lane_id IS ?
      ORDER BY rowid DESC LIMIT 1
    `).get(projectId, taskId, laneId);
    if ((latest || supersedesRecordId || materialNewEvidenceRef) &&
        (!latest || latest.record_id !== supersedesRecordId || !referenceExists(materialNewEvidenceRef, root) ||
          latest.material_new_evidence_ref === materialNewEvidenceRef)) {
      throw analyticsError('ERR_DECISION_REOPEN_REQUIRES_MATERIAL_NEW_EVIDENCE', taskId);
    }
    database.prepare(`
      INSERT INTO decision_records (record_id, project_id, task_id, lane_id, actor_id, role, candidate_revision,
        predeclared_criteria_json, provenance_summary_json, verdict_kind, hard_constraints_passed, residual_risk,
        dissent_note, supersedes_record_id, material_new_evidence_ref, created_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(recordId, projectId, taskId, laneId, actorId, role, candidateRevision, JSON.stringify(predeclaredCriteria),
      JSON.stringify({ evidence: provenance, selectedAlternativeId: result.selectedAlternativeId ?? null,
        reasonCode: result.reasonCode ?? null }), result.verdictKind, Number(result.hardConstraintsPassed),
      residualRisk, dissentNote, supersedesRecordId, materialNewEvidenceRef, new Date().toISOString());
    database.exec('COMMIT');
    return { recordId, ...result, provenanceSummary: provenance };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

/** So sánh lựa chọn theo mã phương án ổn định, kể cả khi đầu vào biểu diễn theo vị trí. */
export function verifyOrderSwapStability(runAb, runBa) {
  const decision = (run, reverse) => {
    const selected = run.selectedAlternativeId ?? run.selectedOptionId ?? run.winner;
    const order = run.alternativeOrder ?? run.order;
    const position = selected === 'FIRST' || selected === 'A' ? 0 : selected === 'SECOND' || selected === 'B' ? 1 : -1;
    const positional = run.winner !== undefined && run.selectedAlternativeId == null && run.selectedOptionId == null;
    return [run.verdictKind ?? run.verdict, positional && position >= 0
      ? (order?.[position] ?? (reverse ? ['B', 'A'] : ['A', 'B'])[position]) : selected ?? null];
  };
  const newEvidence = Boolean(runBa.materialNewEvidenceRef &&
    runBa.materialNewEvidenceRef !== runAb.materialNewEvidenceRef);
  const stable = isDeepStrictEqual(decision(runAb, false), decision(runBa, true));
  return { stable, status: stable ? 'STABLE' : newEvidence ? 'MATERIAL_EVIDENCE_CHANGED' : 'DECISION_INSTABILITY',
    blocking: !stable && !newEvidence };
}

/** Mở SQLite chỉ đọc và in đúng một kết quả JSON cho công cụ gọi. */
export function runReliabilityAnalytics(commandArguments) {
  let database;
  try {
    const { values } = parseArgs({ args: commandArguments, options: {
      db: { type: 'string' }, 'discover-unknown-patterns': { type: 'boolean' }, 'evaluate-ab': { type: 'boolean' },
      json: { type: 'boolean' }, baseline: { type: 'string' }, candidate: { type: 'string' },
      'branches-root': { type: 'string' }, 'error-ledger': { type: 'string' },
    } });
    let result;
    if (values['evaluate-ab']) {
      const readResults = (path) => JSON.parse(fileSystem.readFileSync(path, 'utf8'));
      result = evaluateRuleCandidateAb(values.baseline && values.candidate ? {
        baselineResults: readResults(values.baseline), candidateResults: readResults(values.candidate),
      } : readResults(0));
    } else {
      if (!values.db) throw analyticsError('ERR_RELIABILITY_ARGUMENTS', 'Cần --db <path>.');
      database = new DatabaseSync(values.db, { readOnly: true });
      result = values['discover-unknown-patterns'] ? discoverUnknownOperationalPatterns({ database,
        branchesRoot: values['branches-root'] ?? filePath.resolve('agents/branches'),
        errorLedgerPath: values['error-ledger'] ?? filePath.resolve('.agents/rules/error-ledger.md'),
      }) : computeReliabilityAnalytics(database);
    }
    console.log(JSON.stringify(result, null, values.json ? 0 : 2));
    return result.blocking || ['BLOCKED_CRITICAL', 'GRANT_BUDGET_EXCEEDED', 'PROMOTION_REJECTED_OVERBLOCKING']
      .includes(result.status ?? result.overallStatus) ? 1 : 0;
  } catch (error) {
    console.error(JSON.stringify({ errorCode: error.code ?? 'ERR_RELIABILITY_ANALYTICS', message: error.message }));
    return 1;
  } finally { database?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runReliabilityAnalytics(process.argv.slice(2));
}
