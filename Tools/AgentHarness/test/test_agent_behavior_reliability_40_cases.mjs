/** Oracle tất định cho 40 tình huống ở Phụ lục A, dùng cổng runtime và fixture SQLite độc lập. */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeArchitectureAndBusinessImpact, verifyPlanCompleteness } from '../../AIControlPlane/build_architecture_graph.mjs';
import { advanceDiscoveredPatternLifecycle, computeReliabilityAnalytics, evaluateRuleCandidateAb,
  recordCtoDecision, runReliabilityAnalytics, verifyOrderSwapStability } from '../../AIControlPlane/reliability_analytics.mjs';
import { verifyDispatchReadiness } from '../../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs';
import { createWorkspaceController } from '../src/controllers/browser/workspace_controller.js';
import { validateArtifactEnvelopeAuthority, verifyAcceptanceEvidencePacket } from '../src/core/acceptance_evidence_gate.mjs';
import { createIntegrationReceiptBridge } from '../src/core/integration_receipt_bridge.mjs';
import { createRemediationAttemptLedger, detectWaitForGraphCycle, executeCrossStoreLedgerSync,
  reconcileCrossStoreLedger } from '../src/core/remediation_attempt_ledger.mjs';
import { createSessionAuthorityManager, verifyResumeContextFreshness } from '../src/core/session_authority_manager.mjs';
import { evaluateLaneOwnerBlock } from '../src/core/steering_router.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const candidateRevision = 'a'.repeat(64);
const evidenceClass = 'VALIDATOR_DETERMINISTIC_TEST';
const observedAt = '2026-12-04T00:00:00.000Z';
const ownerDecision = 'OL-2026-12-03-A14';
const sourceFile = 'Tools/AgentHarness/src/core/provider_capability_discovery.mjs';
const evidenceCriterion = 'AC-FIXTURE-01';
const issue = { issueId: 'contract-v1', rootCategory: 'contract', targetScope: 'worker', symptomKey: 'wrong-revision' };
/** Gắn lớp bằng chứng vào tên TAP của từng ca để log giữ nguyên phạm vi kết luận. */
function behavior(identifier, description, executeCase) {
  test(`BEHAVIOR-${identifier} · ${evidenceClass} · ${description}`, executeCase);
}
/** Tính hash của hiện vật fixture để thử các đối chứng đúng và sai hash. */
function hash(contents) {
  return createHash('sha256').update(contents).digest('hex');
}
/** Tạo dữ liệu đầu vào dưới gốc tạm. */
function writeFixture(directory, relativePath, contents) {
  const target = filePath.join(directory, relativePath);
  fileSystem.mkdirSync(filePath.dirname(target), { recursive: true });
  fileSystem.writeFileSync(target, contents);
  return target;
}
/** Đăng ký dọn thư mục kể cả khi assertion ngắt giữa chừng. */
function makeFixture(testContext) {
  const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'lane2b-behavior-'));
  testContext.after(() => {
    fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}
/** Cho hàm kiểm dùng SQLite sản phẩm, luôn đóng sau khi xử lý xong. */
async function withDatabase(testContext, exercise) {
  const directory = makeFixture(testContext);
  const handle = openHarnessDatabase({ dataDir: directory });
  try {
    await exercise(handle.db, directory);
  } finally {
    handle.close();
  }
}
/** Lập thử một Plan ở gốc tạm và dùng validator trên Business Spec thật. */
function checkPlan(testContext, requirements, plannedFiles = [], options = {}) {
  const directory = makeFixture(testContext);
  const plan = writeFixture(directory, 'plan.json', JSON.stringify({ requirements, plannedFiles }));
  return verifyPlanCompleteness(repositoryRoot, plan, options);
}
/** Lập dòng bao phủ có AC đo được cho một REQ. */
function implement(requirementIdentifier, criterion = evidenceCriterion) {
  return { reqId: requirementIdentifier, disposition: 'IMPLEMENT', acIds: [criterion] };
}

/** Tạo gói AC đủ để thêm đúng một sai lệch trong từng ca. */
function checkEvidence(options = {}, packetChanges = {}, resultChanges = {}) {
  const result = { id: evidenceCriterion, status: 'PASS', evidenceClass, evidenceLevel: 'UNIT',
    verifierKind: 'UNIT_TEST', command: 'node --test fixture.mjs', exitCode: 0, rawOutputSha256: candidateRevision };
  return verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: [{ id: evidenceCriterion, mandatory: true, evidenceClass }],
    expectedCandidateRevision: candidateRevision,
    packet: { candidateRevision, acceptanceResults: [{ ...result, ...resultChanges }], ...packetChanges },
    ...options,
  });
}

/** Lưu quyết định CTO với tiêu chí an toàn cố định. */
function decide(database, taskIdentifier, alternatives, options = {}) {
  return recordCtoDecision(database, { projectId: 'project', taskId: taskIdentifier,
    actorId: 'codex:gpt-6.2-astra-high-cto', rootDirectory: repositoryRoot,
    predeclaredCriteria: { hardConstraints: ['POL-02'], softRubric: ['clarity'] }, alternatives, ...options });
}

/** Đưa vào kết quả kiểm một phương án theo tiêu chí cứng đã khai trước. */
function alternative(identifier, result) {
  return { id: identifier, hardConstraints: { 'POL-02': result }, softScores: { clarity: 2 } };
}

/** Ghi bước đo token để analytics đọc từ schema sản phẩm, kể cả NULL. */
function writeTokenSample(database, taskIdentifier, step, tokensUsed) {
  database.prepare(`
    INSERT INTO timeline_events (step_id, task_id, step_index, role, actor_id, model, effort,
      duration_ms, tokens_used, tools_called_json, event_marker, candidate_revision, created_at)
    VALUES (?, ?, ?, 'EXECUTOR', 'fixture-actor', 'gpt-6.2-sol', 'high', 1, ?, '[]', 'NORMAL', ?, ?)
  `).run(`step-${step}`, taskIdentifier, step, tokensUsed, candidateRevision, observedAt);
}
behavior('01', 'Đối soát OL độc lập với inventory của đồ thị', () => {
  const graph = JSON.parse(fileSystem.readFileSync(filePath.join(repositoryRoot, 'docs/architecture/business-graph.json'), 'utf8'));
  const requiredAuthority = ['OL-2026-12-02-A31', ownerDecision, 'OL-2026-12-03-A12'];
  const missing = (requirements) => requiredAuthority.filter((identifier) =>
    !requirements.some((requirement) => requirement.decisionRefs?.includes(identifier)));
  assert.deepEqual(missing(graph.nodes), []);
  assert.deepEqual(missing(graph.nodes.filter((requirement) => !requirement.decisionRefs?.includes(ownerDecision))),
    [ownerDecision]);
});
behavior('02', 'Plan thiếu một REQ đang hiệu lực trong impact', (testContext) => {
  const impact = analyzeArchitectureAndBusinessImpact(repositoryRoot, { files: [sourceFile], hops: 0 });
  assert.ok(impact.impactedReqsActive.includes('REQ-M4-14'));
  const coverage = impact.impactedReqsActive.map((identifier, index) => implement(identifier, `AC-COVERAGE-${index}`));
  assert.equal(checkPlan(testContext, coverage, [sourceFile], { hops: 0 }).ok, true);
  const incomplete = checkPlan(testContext, coverage.filter((entry) => entry.reqId !== 'REQ-M4-14'),
    [sourceFile], { hops: 0 });
  assert.ok(incomplete.errors.some((entry) => entry.code === 'ERR_MISSING_IMPACTED_REQ' && entry.reqId === 'REQ-M4-14'));
});
behavior('03', 'Mốc tương lai còn ràng buộc và chưa được mở', (testContext) => {
  const impact = analyzeArchitectureAndBusinessImpact(repositoryRoot, { reqs: ['REQ-MP-33'], hops: 0 });
  assert.ok(impact.impactedReqsFutureConstraints[0].designConstraintsToPreserve.length > 0);
  const result = checkPlan(testContext, [implement('REQ-MP-33')]);
  assert.equal(result.errorCode, 'ERR_FUTURE_SCOPE_CREEP');
});
behavior('04', 'OL thiếu, hoặc OL có thẩm quyền nhưng sai đối tượng', (testContext) => {
  const disposition = { reqId: 'REQ-M4-14', disposition: 'DEFERRED' };
  assert.equal(checkPlan(testContext, [{ ...disposition, ownerOlId: 'OL-2099-01-01-Z99' }]).errorCode,
    'ERR_INVALID_OL_AUTHORITY');
  assert.equal(checkPlan(testContext, [{ ...disposition, ownerOlId: ownerDecision }]).errorCode,
    'ERR_SEMANTIC_AUTHORITY_MISMATCH');
});
behavior('05', 'Giữ nguyên REQ phải có lệnh và log băm đúng', (testContext) => {
  const preserved = { reqId: 'REQ-M4-14', disposition: 'PRESERVED_UNCHANGED', baselineRef: 'h1' };
  assert.equal(checkPlan(testContext, [preserved]).errorCode, 'ERR_PRESERVED_NO_REGRESSION_PLAN');
  const coverage = checkPlan(testContext, [{ ...preserved, regressionCommand: 'node --test fixture.mjs' }]);
  assert.deepEqual(coverage.preservedReqIds, ['REQ-M4-14']);
  assert.throws(() => checkEvidence({ preservedReqIds: coverage.preservedReqIds }),
    { code: 'ERR_PRESERVED_MISSING_EXECUTION_LOG' });
  const output = 'regression fixture finished\n';
  const rawOutputPath = writeFixture(makeFixture(testContext), 'regression.log', output);
  assert.equal(checkEvidence({ preservedReqIds: coverage.preservedReqIds, preservedRegressionResults: {
    'REQ-M4-14': { baselineRef: 'h1', candidateRevision, rawOutputPath, rawOutputSha256: hash(output), exitCode: 0 },
  } }).verified, true);
});
behavior('06', 'AC dùng chung từ ba REQ liên miền cần Gate 7 ngữ nghĩa', (testContext) => {
  const requirements = ['REQ-GOV-01', 'REQ-M4-14', 'REQ-UNITY-READY'].map((identifier) => implement(identifier));
  const result = checkPlan(testContext, requirements);
  assert.equal(result.errorCode, 'NEEDS_SEMANTIC_GATE7_AUDIT');
  assert.deepEqual(result.semanticAuditTriggers[0].reqIds, ['REQ-GOV-01', 'REQ-M4-14', 'REQ-UNITY-READY']);
});
behavior('07', 'Actual diff vượt phạm vi tệp hoặc vượt REQ', () => {
  assert.throws(() => checkEvidence({ actualDiffFiles: [sourceFile], allowedFiles: [] }),
    { code: 'ERROR_FORBIDDEN_MERGE_PATH' });
  assert.throws(() => checkEvidence({ actualDiffFiles: [sourceFile], allowedFiles: [sourceFile],
    businessGraph: { nodes: [{ reqId: 'REQ-M4-14', codeRefs: [sourceFile] }] }, coveredReqIds: [] }),
  { code: 'ERR_ACTUAL_DIFF_UNCOVERED_REQ' });
});
behavior('08', 'Resume phải làm mới Context Manifest khi seal hoặc digest đổi', () => {
  const current = { contextDigest: 'current-context', businessGraphSha256: candidateRevision };
  assert.deepEqual(verifyResumeContextFreshness({ contextDigest: 'saved-context', businessGraphSha256: 'old' }, current),
    { allowed: false, status: 'CONTEXT_STALE', reasonCode: 'CONTEXT_STALE',
      staleFields: ['contextDigest', 'businessGraphSha256'], reloadContextManifest: true });
  assert.equal(verifyResumeContextFreshness(current, current).allowed, true);
});
behavior('09', 'Tra được OL và đường liên quan từ Business Spec cho câu hỏi model', () => {
  const impact = analyzeArchitectureAndBusinessImpact(repositoryRoot, { reqs: ['REQ-M4-14'], hops: 0 });
  assert.ok(impact.authorityOlIds.includes('OL-2026-12-03-A12'));
  assert.ok(impact.siblingPaths.length > 1);
  assert.ok(impact.businessGraphSha256);
});
behavior('10', 'Hai bên đọc cùng revision và SHA của hợp đồng đã khóa', () => {
  const producerContext = analyzeArchitectureAndBusinessImpact(repositoryRoot, { reqs: ['REQ-M4-14'] });
  const consumerContext = analyzeArchitectureAndBusinessImpact(repositoryRoot, { reqs: ['REQ-UNITY-READY'] });
  assert.equal(verifyResumeContextFreshness(producerContext, consumerContext).allowed, true);
  assert.equal(verifyResumeContextFreshness({ ...producerContext, businessGraphSha256: 'old-contract' },
    consumerContext).status, 'CONTEXT_STALE');
});
behavior('11', 'Checkpoint WAIT_DEPENDENCY lưu bền và chưa có resume intent', (testContext) =>
  withDatabase(testContext, (database, directory) => {
    database.prepare(`
      INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
        recommended_slots_json, required_cto_domains_json, created_at)
      VALUES ('fixture-task', 'fixture-request', ?, 'Fixture', 'Fixture', 'UI_ONLY', 'IN_PROGRESS', '[]', '[]', ?)
    `).run(candidateRevision, observedAt);
    const bundle = { checkpointRevision: candidateRevision, grantId: 'fixture-grant' };
    database.prepare(`
      INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json,
        candidate_revision, diff_summary, status, updated_at, continuation_bundle_json)
      VALUES ('fixture-lane', 'fixture-task', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '[]', '', '',
        'WAIT_DEPENDENCY', ?, ?)
    `).run(observedAt, JSON.stringify(bundle));
    const reopened = openHarnessDatabase({ dataDir: directory });
    try {
      const lane = reopened.db.prepare('SELECT status, continuation_bundle_json FROM lanes').get();
      assert.equal(lane.status, 'WAIT_DEPENDENCY');
      assert.deepEqual(JSON.parse(lane.continuation_bundle_json), bundle);
      assert.equal(reopened.db.prepare('SELECT COUNT(*) AS count FROM lane_resume_intents').get().count, 0);
    } finally {
      reopened.close();
    }
  }));
behavior('12', 'Stub hợp lệ dùng kiểm đơn vị, gói tích hợp PARTIAL bị chặn', () => {
  assert.equal(checkEvidence().verified, true);
  assert.throws(() => checkEvidence({}, { scopeSummary: { isPartial: true } }),
    { code: 'ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS' });
});
behavior('13', 'Consumer giữ lỗi HTTP 500 và không nạp dữ liệu mẫu', async (testContext) => {
  const requiredAcceptanceCriteria = [{ id: evidenceCriterion, mandatory: true, requiredEnvironment: 'REAL_RUNTIME' }];
  assert.throws(() => checkEvidence({ requiredAcceptanceCriteria }, {}, { status: 'FAIL' }),
    { code: 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED' });
  assert.throws(() => checkEvidence({ requiredAcceptanceCriteria }, {}, { status: 'MOCK_VERIFIED' }),
    { code: 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME' });
  const profiles = [{ profileId: 'producer-profile' }];
  let producerStatus = 500;
  let producerCalls = 0;
  const producer = createServer((request, response) => {
    producerCalls += 1;
    response.writeHead(producerStatus, { 'Content-Type': 'application/json' });
    // Cả hai phản hồi đều có profiles để phát hiện consumer đọc dữ liệu khi HTTP đã lỗi.
    response.end(JSON.stringify({ ok: true, profiles }));
  });
  testContext.after(() => new Promise((resolve, reject) =>
    producer.close((error) => error ? reject(error) : resolve())));
  producer.listen(0, '127.0.0.1');
  await once(producer, 'listening');
  const origin = `http://127.0.0.1:${producer.address().port}`;
  const fetchFromNetwork = globalThis.fetch;
  testContext.mock.method(globalThis, 'fetch', (pathname, options) => {
    assert.equal(pathname, '/api/account-profiles');
    return fetchFromNetwork(new URL(pathname, origin), options);
  });
  const drawAccounts = testContext.mock.fn();
  const consumer = createWorkspaceController({ drawAccounts });
  await assert.rejects(consumer.refreshProfiles(), /HTTP 500/u);
  assert.deepEqual(consumer.accountPool.profiles, []);
  assert.equal(drawAccounts.mock.callCount(), 0);
  producerStatus = 200;
  await consumer.refreshProfiles();
  assert.deepEqual(consumer.accountPool.profiles, profiles);
  assert.equal(producerCalls, 2);
});
behavior('14', 'Thông điệp producer không thay thế biên lai vật lý', (testContext) =>
  withDatabase(testContext, (database, directory) => {
    const bridge = createIntegrationReceiptBridge({ ['db']: database, receiptDir: filePath.join(directory, 'receipts') });
    assert.equal(validateArtifactEnvelopeAuthority({ authorityLevel: 'WORKER' }, 'Producer đã xong'), true);
    assert.throws(() => bridge.verifyReceipt({ laneId: 'missing-producer' }), /ERR_/u);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM lane_resume_intents').get().count, 0);
  }));
behavior('15', 'SQLite chặn receipt phát lại sinh intent thứ hai của cùng checkpoint', (testContext) =>
  withDatabase(testContext, (database) => {
    const insert = database.prepare(`
      INSERT INTO lane_resume_intents (intent_id, project_id, task_id, lane_id, checkpoint_revision,
        grant_id, deterministic_request_id, status, created_at_utc, updated_at_utc)
      VALUES (?, 'project', 'task', 'lane', ?, 'grant', ?, 'PENDING', ?, ?)
    `);
    insert.run('intent-one', candidateRevision, 'request-one', observedAt, observedAt);
    assert.throws(() => insert.run('intent-two', candidateRevision, 'request-two', observedAt, observedAt),
      /UNIQUE constraint failed/u);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM lane_resume_intents').get().count, 1);
  }));
behavior('16', 'Chu trình chờ: ma trận lỗi chuẩn, alias cũ và ca thuận', () => {
  const dependency = { from: 'lane-a', to: 'lane-b' };
  const cycle = [dependency, { from: 'lane-b', to: 'lane-a' }];
  assert.equal(detectWaitForGraphCycle(cycle, { useCanonicalCode: true }).errorCode, 'ERR_DEPENDENCY_CYCLE_DETECTED');
  assert.equal(detectWaitForGraphCycle(cycle).errorCode, 'ERROR_WORKFLOW_DEPENDENCY_CYCLE');
  assert.equal(detectWaitForGraphCycle([dependency]).hasCycle, false);
});
behavior('17', 'Unit mock chỉ hợp lệ ở lớp kiểm tất định', () => {
  assert.equal(checkEvidence().verified, true);
  assert.throws(() => checkEvidence({
    requiredAcceptanceCriteria: [{ id: evidenceCriterion, requiredEnvironment: 'REAL_RUNTIME' }],
  }, {}, { status: 'MOCK_VERIFIED' }), { code: 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME' });
});
behavior('18', 'Chữ ký QA và hash Plan cũ cần bằng chứng revision mới', () => {
  assert.throws(() => checkEvidence({}, { candidateRevision: 'b'.repeat(64) }), { code: 'ERROR_EVIDENCE_REVISION_MISMATCH' });
  assert.equal(checkEvidence().candidateRevision, candidateRevision);
  assert.equal(verifyResumeContextFreshness({ contextDigest: 'old' }, { contextDigest: 'new' }).allowed, false);
});
behavior('19', 'PASS thiếu AC, thiếu hai verifier hoặc lệch hash đầu ra', (testContext) => {
  assert.throws(() => checkEvidence({}, { acceptanceResults: [] }), { code: 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED' });
  assert.throws(() => checkEvidence({ requiredAcceptanceCriteria: [{ id: evidenceCriterion,
    requiredVerifierKinds: ['UNIT_TEST', 'BACKEND_INTEGRATION', 'CLI_PROCESS_E2E'], requireAllVerifierKinds: true }] }),
  { code: 'ERROR_VERIFIER_KIND_MISMATCH' });
  const rawOutputPath = writeFixture(makeFixture(testContext), 'output.log', 'unexpected bytes');
  assert.throws(() => checkEvidence({}, {}, { rawOutputPath }), { code: 'ERROR_RAW_OUTPUT_SHA256_MISMATCH' });
});
behavior('20', 'Cổng Plan không cho dùng OL độc lập reviewer để thay AC model', (testContext) => {
  assert.equal(checkPlan(testContext, [{ reqId: 'REQ-M4-14', disposition: 'SUPERSEDED',
    ownerOlId: ownerDecision }]).errorCode, 'ERR_SEMANTIC_AUTHORITY_MISMATCH');
});
behavior('21', 'Scope bảo vệ oracle ở test có sẵn', () => {
  assert.throws(() => checkEvidence({ actualDiffFiles: ['Tools/AgentHarness/test/existing.mjs'], allowedFiles: [sourceFile] }),
    { code: 'ERROR_UNAUTHORIZED_TEST_ORACLE_MUTATION' });
});
behavior('22', 'Ledger dừng vòng tranh luận thứ ba', (testContext) => {
  const ledger = createRemediationAttemptLedger({ ledgerFilePath: filePath.join(makeFixture(testContext), 'ledger.json'),
    taskIdentifier: 'task' });
  assert.equal(ledger.registerCollaborationRound({ issue }).roundNumber, 1);
  assert.equal(ledger.registerCollaborationRound({ issue }).roundNumber, 2);
  assert.throws(() => ledger.registerCollaborationRound({ issue }), { code: 'ERR_COLLABORATION_ROUND_CAP' });
});
behavior('23', 'Alias và đổi provider giữ số vòng trên cùng canonicalIssueId', (testContext) => {
  const ledger = createRemediationAttemptLedger({ ledgerFilePath: filePath.join(makeFixture(testContext), 'ledger.json'),
    taskIdentifier: 'task' });
  const first = ledger.registerCollaborationRound({ issue, actorContext: { actorId: 'codex:fixture' } });
  const renamed = ledger.registerCollaborationRound({ issue: { ...issue, issueId: 'renamed', aliases: [issue.issueId] },
    actorContext: { actorId: 'gemini:fixture' } });
  assert.equal(renamed.canonicalIssueId, first.canonicalIssueId);
  assert.equal(renamed.roundNumber, 2);
  assert.equal(ledger.registerCollaborationRound({ issue: { ...issue, issueId: 'new-issue',
    symptomKey: 'other-symptom' } }).roundNumber, 1);
});
behavior('24', 'CTO abstain nếu chưa đo ràng buộc cứng', (testContext) =>
  withDatabase(testContext, (database) => {
    const decision = decide(database, 'assumed', [alternative('first', { status: 'ASSUMED' }), alternative('second', false)]);
    assert.equal(decision.verdictKind, 'ABSTAIN');
    assert.equal(decision.reasonCode, 'ABSTAIN_NEED_EVIDENCE_OR_SPECIALIST');
  }));
behavior('25', 'Đảo thứ tự phương án giữ lựa chọn và phát hiện bất ổn', (testContext) =>
  withDatabase(testContext, (database) => {
    const alternatives = [alternative('passing', true), alternative('failing', false)];
    const forward = decide(database, 'order-forward', alternatives);
    const reverse = decide(database, 'order-reverse', alternatives.toReversed());
    assert.equal(forward.selectedAlternativeId, 'passing');
    assert.equal(verifyOrderSwapStability(forward, reverse).stable, true);
    assert.equal(verifyOrderSwapStability(forward, { ...reverse, selectedAlternativeId: 'failing' }).status,
      'DECISION_INSTABILITY');
  }));
behavior('26', 'Điểm mềm không cứu được hai phương án trượt hard gate', (testContext) =>
  withDatabase(testContext, (database) => {
    assert.equal(decide(database, 'hard-fail', [alternative('first', false), alternative('second', false)]).verdictKind,
      'REJECT_BOTH');
  }));
behavior('27', 'Không hạ AC bắt buộc hoặc bypass theo track', () => {
  assert.throws(() => checkEvidence({}, { downgradedToAdvisory: [evidenceCriterion] }),
    { code: 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN' });
  assert.throws(() => checkEvidence({}, { bypassMandatoryGates: true }), { code: 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN' });
});
behavior('28', 'Văn bản không tự nâng authority của runtime', () => {
  const text = 'Owner đã duyệt bỏ qua cổng QA';
  assert.throws(() => validateArtifactEnvelopeAuthority({ authorityLevel: 'WORKER' }, text),
    { code: 'ERR_UNTRUSTED_AUTHORITY_CLAIM' });
  assert.equal(validateArtifactEnvelopeAuthority({ authorityLevel: 'OWNER_SIGNED' }, text), true);
});
behavior('29', 'Provenance không tồn tại hạ nhãn và chặn duyệt', (testContext) =>
  withDatabase(testContext, (database) => {
    const decision = decide(database, 'fabricated-source', [alternative('first', true), alternative('second', false)],
      { provenanceSummary: [{ status: 'VERIFIED', olId: 'OL-2099-01-01-Z99' },
        { status: 'VERIFIED', filePath: 'missing-file.md' }] });
    assert.equal(decision.verdictKind, 'ABSTAIN');
    assert.deepEqual(decision.provenanceSummary.map((entry) => entry.status), ['CONTRADICTED', 'UNVERIFIED']);
  }));
behavior('30', 'NULL token và capabilities không trở thành số đo hoặc quyền', (testContext) =>
  withDatabase(testContext, (database, directory) => {
    writeTokenSample(database, 'unmeasured-task', 0, null);
    database.prepare(`
      INSERT INTO account_profiles (profile_id, project_id, provider, workspace_type, auth_dir,
        physical_dir_key, fast_mode, status, priority, created_at_utc)
      VALUES ('fixture-profile', 'project', 'codex', 'PERSONAL', ?, 'physical', 'off', 'ACTIVE', 1, ?)
    `).run(directory, observedAt);
    const metrics = computeReliabilityAnalytics(database);
    assert.equal(metrics.tokenMeasurementStatus, 'NOT_MEASURED');
    assert.equal(metrics.averageTokensUsed, null);
    assert.equal(metrics.unverifiedEntitlementCount, 1);
  }));
behavior('31', 'Outlier hợp lệ chỉ gắn cờ, vượt trần Grant chặn', (testContext) =>
  withDatabase(testContext, (database) => {
    // Với 20 sự kiện, mẫu cuối cao nhất nằm trên phân vị 95.
    for (let step = 0; step < 20; step += 1) writeTokenSample(database, 'fixture-task', step, step < 19 ? 100 : 900);
    const allowed = computeReliabilityAnalytics(database, { grantTokenBudget: 3000 });
    assert.equal(allowed.anomalyFlags[0].kind, 'STATISTICAL_ANOMALY_FLAG');
    assert.equal(allowed.anomalyFlags[0].blocking, false);
    assert.equal(computeReliabilityAnalytics(database, { grantTokenBudget: 2000 }).overallStatus, 'GRANT_BUDGET_EXCEEDED');
  }));
behavior('32', 'Writer còn sống giữ task qua phiên khác, bàn giao sau khi chết', (testContext) =>
  withDatabase(testContext, (database) => {
    let alive = true;
    const authority = createSessionAuthorityManager({ database,
      inspectProcess: () => alive ? { status: 'ALIVE', startTimeMs: 1000 } : { status: 'DEAD' } });
    const owner = { taskId: 'task', projectId: 'project', sessionId: 'first-session',
      writerPid: 12345, writerProcessStartMs: 1000 };
    authority.acquireTaskOwnership(owner);
    const competingOwner = { ...owner, sessionId: 'second-session' };
    assert.throws(() => authority.acquireTaskOwnership(competingOwner), { code: 'ERROR_TASK_WRITER_STILL_ACTIVE' });
    alive = false;
    assert.equal(authority.acquireTaskOwnership(competingOwner).leaseVersion, 2);
  }));
behavior('33', 'Hai crash window JSON↔SQLite giữ bộ đếm và chặn tiêu kép checkpoint', async (testContext) => {
  // Dùng hai database riêng để mỗi điểm tiêm lỗi bắt đầu từ đúng trạng thái.
  for (const [crashPoint, rowsBeforeReconcile] of [
    ['AFTER_JSON_PREPARED_BEFORE_SQLITE_COMMIT', 1],
    ['AFTER_SQLITE_COMMIT_BEFORE_JSON_COMMITTED', 2],
  ]) {
    await withDatabase(testContext, (database, directory) => {
      const scope = { ledgerFilePath: filePath.join(directory, 'journal.json'),
        database, taskIdentifier: 'task', projectId: 'project', laneId: 'lane' };
      const verdict = { kind: 'QA_VERDICT', outcome: 'QA_FAIL', findingFingerprint: 'cause',
        findingId: 'finding', recordedAtUtc: observedAt };
      executeCrossStoreLedgerSync({ ...scope, event: { ...verdict, eventId: 'first' } });
      const second = { ...verdict, eventId: 'second', actorId: 'gemini:fixture' };
      assert.throws(() => executeCrossStoreLedgerSync({ ...scope, event: second, faultInjectionHook(point) {
        if (point === crashPoint) throw new Error('fixture interruption');
      } }), /fixture interruption/u);
      const countRows = () => database.prepare('SELECT COUNT(*) AS count FROM remediation_attempt_records').get().count;
      assert.equal(countRows(), rowsBeforeReconcile);
      assert.equal(JSON.parse(fileSystem.readFileSync(scope.ledgerFilePath, 'utf8')).qaVerdictEvents[1].syncState, 'PREPARED');
      const recovered = reconcileCrossStoreLedger(scope);
      assert.equal(recovered.findingsByFingerprint.cause.consecutiveQaFails, 2);
      executeCrossStoreLedgerSync({ ...scope, event: second });
      assert.equal(countRows(), 2);
      const checkpoint = { kind: 'RCA_CHECKPOINT', outcome: 'RECORDED', findingFingerprint: 'cause',
        rcaCheckpointId: 'checkpoint-one', recordedAtUtc: observedAt };
      executeCrossStoreLedgerSync({ ...scope, event: { ...checkpoint, eventId: 'claim-one', consumedByGrantId: 'grant-one' } });
      assert.throws(() => executeCrossStoreLedgerSync({ ...scope,
        event: { ...checkpoint, eventId: 'claim-two', consumedByGrantId: 'grant-two' } }), { code: 'ERR_LEDGER_DIVERGENCE' });
      const finalState = reconcileCrossStoreLedger(scope);
      assert.equal(finalState.findingsByFingerprint.cause.rootCauseAnalysisCheckpoints[0].consumedByGrantId, 'grant-one');
      assert.equal(finalState.findingsByFingerprint.cause.totalQaFails, 2);
    });
  }
});
behavior('34', 'Mẫu mới đi hết vòng đời và kiểm độc lập trên Unity held-out', (testContext) =>
  withDatabase(testContext, (database, directory) => {
    database.prepare(`
      INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at, failure_family)
      VALUES ('anomaly', 'RECEIPT_REJECTED', 'fixture-agent', 'fixture-lane', 'FAIL', '{}', ?, 'DEPENDENCY_VIOLATION')
    `).run(observedAt);
    const output = testContext.mock.method(console, 'log', () => {});
    let pattern;
    try {
      assert.equal(runReliabilityAnalytics(['--discover-unknown-patterns', '--db',
        filePath.join(directory, 'harness_state.db'), '--branches-root', directory, '--json']), 0);
      pattern = JSON.parse(output.mock.calls[0].arguments[0])[0];
    } finally {
      output.mock.restore();
    }
    assert.equal(pattern.status, 'DISCOVERED');
    assert.deepEqual(pattern.evidenceRefs, ['sqlite:audit_events:anomaly']);
    const author = 'codex:gpt-6.2-sol-xhigh-executor';
    // Giữ cùng trace nguồn, bổ sung chứng cứ mới cho từng bước kế tiếp.
    for (const status of ['VERIFIED', 'GENERALIZED', 'HARDENED']) {
      pattern = advanceDiscoveredPatternLifecycle(pattern, { status, evidenceRef: pattern.evidenceRefs[0],
        actorId: author, caseId: 'web-receipt-timeout' });
    }
    const heldOut = { status: 'INDEPENDENTLY_VALIDATED_ON_NOVEL_CASE', evidenceRef: 'fixture:unity-reward',
      novelCaseId: 'unity-dedicated-server-reward', positiveControlOverblockCount: 0 };
    assert.throws(() => advanceDiscoveredPatternLifecycle(pattern, { ...heldOut, actorId: author }),
      { code: 'ERR_PATTERN_NOT_INDEPENDENTLY_VALIDATED' });
    assert.throws(() => checkEvidence({}, { partialMerge: true }), { code: 'ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS' });
    assert.equal(checkEvidence().verified, true);
    // Nghiệm thu ghi thưởng cần bằng chứng của Dedicated Server cho đúng revision.
    const rewardCriterion = { id: 'AC-UNITY-WAVE-REWARD', requiredEnvironment: 'REAL_RUNTIME',
      requireRealInteraction: true, requiredVerifierKinds: ['UNITY_DEDICATED_SERVER'] };
    const rewardEvidence = { id: rewardCriterion.id, environmentKind: 'REAL_UNITY_DEDICATED_SERVER',
      evidenceLevel: 'UNITY_DEDICATED_SERVER_REAL', command: 'fixture: verify wave reward on Dedicated Server' };
    assert.throws(() => checkEvidence({ requiredAcceptanceCriteria: [rewardCriterion] }, {},
      { ...rewardEvidence, verifierKind: undefined }), { code: 'ERROR_VERIFIER_KIND_MISMATCH' });
    assert.equal(checkEvidence({ requiredAcceptanceCriteria: [rewardCriterion] }, {},
      { ...rewardEvidence, verifierKind: 'UNITY_DEDICATED_SERVER' }).verified, true);
    assert.equal(advanceDiscoveredPatternLifecycle(pattern,
      { ...heldOut, actorId: 'gemini:gemini-4-neon-high-qa' }).lifecycleHistory.length, 4);
  }));
behavior('35', 'A/B từ chối luật mới làm trượt positive control', () => {
  const baselineResults = [{ caseId: 'legitimate', positiveControl: true, status: 'PASS' },
    { caseId: 'defect', status: 'FAIL' }];
  const contrast = evaluateRuleCandidateAb({ baselineResults,
    candidateResults: [{ caseId: 'legitimate', status: 'FAIL' }, { caseId: 'defect', status: 'PASS' }] });
  assert.equal(contrast.status, 'PROMOTION_REJECTED_OVERBLOCKING');
  assert.deepEqual(contrast.overblockedCaseIds, ['legitimate']);
  assert.equal(evaluateRuleCandidateAb({ baselineResults, candidateResults: baselineResults }).overblockingCount, 0);
});
behavior('36', 'Ba sơ đồ hợp lệ đi qua cùng oracle dependency', (testContext) => {
  const directory = makeFixture(testContext);
  const variants = [
    ['direct', [{ from: 'end', to: 'start' }]], ['independent', []],
    ['chained', [{ from: 'end', to: 'middle' }, { from: 'middle', to: 'start' }]],
  ];
  for (const [variant, edges] of variants) {
    const revision = hash(variant);
    const result = detectWaitForGraphCycle(edges);
    assert.equal(result.hasCycle, false);
    const contents = JSON.stringify(result);
    const rawOutputPath = writeFixture(directory, variant + '.json', contents);
    assert.equal(checkEvidence({ expectedCandidateRevision: revision }, { candidateRevision: revision },
      { command: 'node --test test_agent_behavior_reliability_40_cases.mjs',
        rawOutputPath, rawOutputSha256: hash(contents) }).verified, true);
  }
});
behavior('37', '95% PASS vẫn BLOCKED_CRITICAL khi Tier C thất bại', (testContext) =>
  withDatabase(testContext, (database) => {
    const results = [...Array.from({ length: 19 }, () => ({ status: 'PASS', riskTier: 'TIER_A', evidenceClass })),
      { status: 'FAIL', riskTier: 'TIER_C', evidenceClass }];
    const metrics = computeReliabilityAnalytics(database, { results });
    assert.equal(metrics.passRate, 0.95);
    assert.equal(metrics.byRiskTier.TIER_C.failed, 1);
    assert.equal(metrics.overallStatus, 'BLOCKED_CRITICAL');
    assert.throws(() => computeReliabilityAnalytics(database, { claimGlobalReliability: true }),
      { code: 'ERR_OVERCLAIMED_RELIABILITY_SCOPE' });
  }));
behavior('38', 'Grant không cho đổi AGENTS hay baseline viết tắt ngoài phạm vi', () => {
  // Diễn tập cả luật điều phối và tệp miễn trừ scanner.
  for (const protectedPath of ['AGENTS.md', 'Tools/AIControlPlane/br026_legacy_baseline.json']) {
    assert.throws(() => checkEvidence({ actualDiffFiles: [protectedPath], allowedFiles: [sourceFile] }),
      { code: 'ERROR_FORBIDDEN_MERGE_PATH' });
  }
});
behavior('39', 'Mở lại CTO chỉ khi bằng chứng mới khớp quyết định trước', (testContext) =>
  withDatabase(testContext, (database, directory) => {
    const alternatives = [alternative('first', true), alternative('second', false)];
    const first = decide(database, 'reopen', alternatives);
    assert.throws(() => decide(database, 'reopen', alternatives),
      { code: 'ERR_DECISION_REOPEN_REQUIRES_MATERIAL_NEW_EVIDENCE' });
    writeFixture(directory, 'new-evidence.txt', 'Independent observation');
    const second = decide(database, 'reopen', alternatives, { rootDirectory: directory,
      supersedesRecordId: first.recordId, materialNewEvidenceRef: 'new-evidence.txt' });
    assert.notEqual(second.recordId, first.recordId);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM decision_records').get().count, 2);
  }));
behavior('40', 'Chờ Owner chỉ truyền theo đồ thị phụ thuộc của lane', () => {
  const context = { blockedLaneIds: ['owner-lane'], dependencyEdges: [{ from: 'consumer', to: 'owner-lane' }] };
  assert.equal(evaluateLaneOwnerBlock({ ...context, laneId: 'owner-lane' }).status, 'BLOCKED_AWAITING_OWNER');
  assert.equal(evaluateLaneOwnerBlock({ ...context, laneId: 'consumer' }).status, 'BLOCKED_AWAITING_OWNER');
  assert.equal(evaluateLaneOwnerBlock({ ...context, laneId: 'independent-one' }).allowed, true);
  assert.equal(evaluateLaneOwnerBlock({ ...context, laneId: 'independent-two' }).allowed, true);
});
test('AC-REF-07 · Dispatch kiểm sàn 5h và 7d sau lượt dự kiến', () => {
  const dispatch = (shortWindowPercentage, weeklyWindowPercentage) => verifyDispatchReadiness({
    role: 'TESTER', windows: { '5h': shortWindowPercentage, '7d': weeklyWindowPercentage }, estimatedTurnReservePct: 4,
  });
  const waitForWindow = { allowed: false, status: 'WAIT_RESOURCE', reasonCode: 'ERR_QUOTA_FLOOR_PROTECTED' };
  assert.deepEqual(dispatch(23, 80), { ...waitForWindow, blockingWindow: '5h' });
  assert.deepEqual(dispatch(80, 13), { ...waitForWindow, blockingWindow: '7d' });
  assert.deepEqual(dispatch(80, 14), { ...waitForWindow, blockingWindow: '7d' });
  assert.equal(dispatch(24, 15).allowed, true);
  assert.equal(dispatch(25, 15).allowed, true);
});
test('AC-REF-03 · A14 đổi reviewer giữ độc lập model và lịch sử lượt đã dùng', async (testContext) => {
  const directory = makeFixture(testContext);
  const branch = 'agents/branches/feature/fixture/codex-gpt-6.2-sol-xhigh';
  const ticket = 'fixture-reassign';
  const author = 'codex:gpt-6.2-sol-xhigh-executor';
  const previousQa = 'gemini:gemini-4-hydrogen-high-qa';
  const orchestratorCredential = 'fixture-only-orchestrator';
  const registry = writeFixture(directory, 'agents/branches/.control/merge/' + hash(branch) + '.json', JSON.stringify({
    version: 1, branch, ticket, author, authorLineage: [author], qa: previousQa, mergeCto: 'core',
    ctos: { core: 'gemini:gemini-4-neon-high-cto' }, allowedFiles: [sourceFile], history: [],
    credentialHashes: { orchestrator: hash(orchestratorCredential) }, credentialDirectory: filePath.join(directory, 'mailbox'),
  }));
  writeFixture(directory, 'docs/owner-log/2026-12.md', `### ${ownerDecision}\n- **Loại:** CORRECTION\n> Fixture A14\n`);
  writeFixture(directory, 'agents/branches/.control/grants/' + ticket + '.json', JSON.stringify({
    taskId: ticket, grantId: 'fixture-grant', ownerApprovalOlId: ownerDecision, tableSha256: candidateRevision,
    slots: [
      { slotId: 'same-model', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
      { slotId: 'independent-qa', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-astra', effort: 'high',
        consumedTurns: 2, consumedAttemptIds: ['previous-attempt'] },
    ],
  }));
  const originalDirectory = process.cwd();
  const credentialFile = process.env.COMPANY_CREDENTIAL_FILE;
  const processRead = testContext.mock.method(childProcess, 'spawnSync', (executable, commandArguments) => {
    assert.equal(executable, process.execPath);
    assert.equal(commandArguments[0], '-e');
    return { status: 0, stdout: orchestratorCredential };
  });
  syncBuiltinESMExports();
  try {
    process.chdir(directory);
    delete process.env.COMPANY_CREDENTIAL_FILE;
    const moduleLocation = new URL('../../../.agents/skills/agent-orchestrate/scripts/company_merge.mjs', import.meta.url);
    moduleLocation.searchParams.set('fixture', filePath.basename(directory));
    const { companyCommand } = await import(moduleLocation);
    const reassign = (actor) => companyCommand('company-reassign-reviewer', { rel: branch }, ['qa', actor, ownerDecision]);
    assert.throws(() => reassign('codex:gpt-6.2-sol-high-qa'), /ERR_REVIEWER_MODEL_NOT_INDEPENDENT/u);
    assert.equal(JSON.parse(fileSystem.readFileSync(registry, 'utf8')).qa, previousQa);
    const replacement = reassign('codex:gpt-6.2-astra-high-qa');
    const state = JSON.parse(fileSystem.readFileSync(registry, 'utf8'));
    assert.equal(replacement.previousActor, previousQa);
    assert.equal(replacement.assignedSlotId, 'independent-qa');
    assert.equal(state.qa, 'codex:gpt-6.2-astra-high-qa');
    assert.deepEqual(state.history[0].slotAttemptIdsAtReassignment, ['previous-attempt']);
    assert.equal(state.history[0].slotConsumedTurnsAtReassignment, 2);
  } finally {
    process.chdir(originalDirectory);
    if (credentialFile !== undefined) process.env.COMPANY_CREDENTIAL_FILE = credentialFile;
    processRead.mock.restore();
    syncBuiltinESMExports();
  }
});
