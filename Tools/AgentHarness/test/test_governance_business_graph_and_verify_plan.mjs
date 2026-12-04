/** Kiểm hợp đồng nghiệp vụ hậu H1 bằng đồ thị thật và các Plan trong thư mục cách ly. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  analyzeArchitectureAndBusinessImpact,
  validateBusinessSpecificationSemantics,
  verifyPlanCompleteness,
  verifyProjectProfileInvariants,
  writeArchitectureGraphArtifacts,
} from '../../AIControlPlane/build_architecture_graph.mjs';
import { verifyAcceptanceEvidencePacket } from '../src/core/acceptance_evidence_gate.mjs';
import { verifyBootstrapGovernanceSeal } from '../../../.agents/skills/agent-orchestrate/scripts/gemini_turn.mjs';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const graphBuilderPath = 'Tools/AIControlPlane/build_architecture_graph.mjs';
const graphPath = 'docs/architecture/business-graph.json';
const specificationPath = 'docs/architecture/BUSINESS_SPECIFICATION.md';
const ownerLogPath = 'docs/owner-log/2026-12.md';
const planPath = 'plan.md';
const sourceFile = 'Tools/AgentHarness/src/source.mjs';
const candidateRevision = 'c'.repeat(64);
const evidenceClass = 'VALIDATOR_DETERMINISTIC_TEST';

/** Ghi một đầu vào được dựng riêng trong fixture. */
function writeFixtureFile(directory, relativePath, contents) {
  const targetPath = filePath.join(directory, relativePath);
  fileSystem.mkdirSync(filePath.dirname(targetPath), { recursive: true });
  fileSystem.writeFileSync(targetPath, contents);
  return targetPath;
}

/** Tạo gốc tạm cho phép sửa đồ thị, Plan và seal ngay cả khi ca kiểm thất bại. */
function makeFixture(testContext) {
  const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'lane2b-governance-'));
  testContext.after(() => {
    fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}

/** Băm đúng byte mà cổng đối chiếu khi đọc lại hiện vật. */
function hashText(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

/** Tạo chuỗi import hai hop và ba REQ thuộc hai miền để phân biệt kiểm độ sâu và Gate 7. */
function makePlanFixture(testContext) {
  const directory = makeFixture(testContext);
  writeFixtureFile(directory, sourceFile, "import './intermediate.mjs';\n");
  writeFixtureFile(directory, 'Tools/AgentHarness/src/intermediate.mjs', "import './endpoint.mjs';\n");
  writeFixtureFile(directory, 'Tools/AgentHarness/src/endpoint.mjs', 'export const endpoint = true;\n');
  const originalAuthorityIdentifier = 'OL-2026-12-04-T00';
  writeFixtureFile(directory, ownerLogPath,
    `### ${originalAuthorityIdentifier}\n- **Loại:** APPROVAL\n> Duyệt yêu cầu REQ-SOURCE.\n`);
  const requirements = [
    { reqId: 'REQ-SOURCE', domain: 'source', codeRefs: [sourceFile], decisionRefs: [originalAuthorityIdentifier] },
    { reqId: 'REQ-ENDPOINT', domain: 'delivery', codeRefs: ['Tools/AgentHarness/src/endpoint.mjs'] },
    { reqId: 'REQ-RECEIPT', domain: 'delivery', relations: { dependsOn: ['REQ-ENDPOINT'] } },
    { reqId: 'REQ-LATER', domain: 'delivery', schedulingStatus: 'FUTURE_PHASE',
      title: 'Wave 7', scheduledAfter: 'Wave 6', designConstraintsToPreserve: ['Keep receipt integrity'] },
  ].map((requirement) => ({ lifecycleStatus: 'ACTIVE', schedulingStatus: 'CURRENT_PHASE', ...requirement }));
  writeFixtureFile(directory, specificationPath,
    '```json business-requirements\n' + JSON.stringify({ requirements }) + '\n```\n');
  writeArchitectureGraphArtifacts(directory);
  return directory;
}

/** Tạo dòng bao phủ triển khai có AC riêng để dùng làm đối chứng dương. */
function cover(requirementIdentifier, criterionIdentifier = 'AC-FIXTURE-1') {
  return { reqId: requirementIdentifier, disposition: 'IMPLEMENT', acIds: [criterionIdentifier] };
}

/** Chạy CLI Node thực trên fixture. Kiểm cả exit code lẫn đầu ra có cấu trúc. */
async function runGraphCommand(testContext, directory, expectedExitCode, ...commandArguments) {
  const builderSource = fileSystem.readFileSync(filePath.join(repositoryRoot, graphBuilderPath));
  const executablePath = writeFixtureFile(directory, `fixtures/cli/${randomUUID()}.mjs`, builderSource);
  const originalArguments = process.argv;
  const originalExitCode = process.exitCode;
  const output = testContext.mock.method(console, 'log', () => {});
  try {
    process.argv = [process.execPath, executablePath, ...commandArguments];
    process.exitCode = 0;
    await import(pathToFileURL(executablePath).href);
    assert.equal(process.exitCode, expectedExitCode);
    assert.equal(output.mock.callCount(), 1);
    return JSON.parse(output.mock.calls[0].arguments[0]);
  } finally {
    process.argv = originalArguments;
    process.exitCode = originalExitCode;
    output.mock.restore();
  }
}

/** Dùng một oracle AC tất định để cô lập lỗi của cổng kiểm actualDiff. */
function verifyEvidence(options = {}) {
  return verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: [{ id: 'AC-FIXTURE-1', evidenceClass, mandatory: true }],
    expectedCandidateRevision: candidateRevision,
    packet: { candidateRevision, acceptanceResults: [{ id: 'AC-FIXTURE-1', status: 'PASS',
      verifierKind: 'UNIT_TEST', evidenceLevel: 'UNIT', evidenceClass, command: 'node --test fixture.mjs', exitCode: 0,
      rawOutputSha256: candidateRevision }] },
    ...options,
  });
}

test('AC-REF-01 · Ba workflow, nguồn lịch sử và quyết định A31 trong đặc tả thật', () => {
  const businessGraph = JSON.parse(fileSystem.readFileSync(filePath.join(repositoryRoot, graphPath), 'utf8'));
  assert.deepEqual(Object.keys(businessGraph.workflows).sort(), ['CURRENT', 'DESTINATION', 'TRANSITION']);
  assert.deepEqual([...new Set(businessGraph.nodes.map((node) => node.workflow))].sort(),
    ['CURRENT', 'DESTINATION', 'TRANSITION']);
  const sourcePaths = businessGraph.sourceInventory.map((source) => source.path);
  for (const sourcePath of ['docs/owner-log/2026-11.md', 'docs/owner-log/2026-12.md',
    'docs/CONTEXT_CONTINUITY.md', 'docs/RISK_REGISTER.md', 'docs/plans/2026-11-26-plan-for-harness.md',
    'docs/plans/2026-12-01-plan-harness-reform-master-plan.md',
    'docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md']) {
    assert.ok(sourcePaths.includes(sourcePath), sourcePath);
  }
  assert.ok(sourcePaths.filter((sourcePath) => sourcePath.startsWith('docs/plans/') &&
    !sourcePath.endsWith('/README.md')).length >= 13);
  const authorityCheck = validateBusinessSpecificationSemantics(repositoryRoot);
  assert.equal(authorityCheck.verifiedRequirementCount, businessGraph.nodeCount);
  const superseded = businessGraph.nodes.find((node) => node.supersedingOlId === 'OL-2026-12-02-A31');
  assert.equal(superseded.lifecycleStatus, 'SUPERSEDED');
  assert.match(superseded.summary, /410/u);
  assert.match(superseded.authorityEvidence.verbatimExcerpt, /giữ nguyên khả năng phân vai/u);
});

test('AC-REF-01 · CLI --check xanh trên bốn hiện vật rồi phát hiện drift', async (testContext) => {
  const directory = makePlanFixture(testContext);
  const check = await runGraphCommand(testContext, directory, 0, '--check');
  assert.deepEqual(check.driftedArtifacts, []);
  assert.deepEqual(check.semanticErrors, []);
  assert.equal(check.businessNodes, 4);

  const impact = await runGraphCommand(testContext, directory, 0, '--impact', sourceFile, '--hops', '2');
  assert.ok(impact.impactedCodeFiles.includes('Tools/AgentHarness/src/endpoint.mjs'));
  assert.deepEqual(impact.impactedReqsActive, ['REQ-ENDPOINT', 'REQ-RECEIPT', 'REQ-SOURCE']);
  const shallowImpact = analyzeArchitectureAndBusinessImpact(directory, { files: [sourceFile], hops: 1 });
  assert.deepEqual(shallowImpact.impactedReqsActive, ['REQ-SOURCE']);

  writeFixtureFile(directory, graphPath, '{}\n');
  const drift = await runGraphCommand(testContext, directory, 1, '--check');
  assert.equal(drift.errorCode, 'ERR_BUSINESS_GRAPH_DRIFT');
  assert.deepEqual(drift.driftedArtifacts, [{ artifact: graphPath, status: 'STALE' }]);
});

test('AC-REF-02 · Sáu chốt Plan đối soát missing, future, authority, preservation và Gate 7', (testContext) => {
  const directory = makePlanFixture(testContext);
  const validCoverage = [cover('REQ-SOURCE')];
  // Mỗi thay đổi fixture chỉ đưa vào một lỗi của vùng bao phủ cần kiểm.
  for (const [requirements, expectedCode] of [
    [[], 'ERR_MISSING_IMPACTED_REQ'],
    [[...validCoverage, cover('REQ-LATER')], 'ERR_FUTURE_SCOPE_CREEP'],
    [[...validCoverage, { reqId: 'REQ-ENDPOINT', disposition: 'DEFERRED', ownerOlId: 'OL-2099-01-01-Z99' }],
      'ERR_INVALID_OL_AUTHORITY'],
    [[...validCoverage, { reqId: 'REQ-ENDPOINT', disposition: 'PRESERVED_UNCHANGED', baselineRef: 'h1' }],
      'ERR_PRESERVED_NO_REGRESSION_PLAN'],
  ]) {
    writeFixtureFile(directory, 'plan.json', JSON.stringify({ requirements, plannedFiles: [sourceFile] }));
    const result = verifyPlanCompleteness(directory, 'plan.json', { hops: 0 });
    assert.equal(result.errorCode, expectedCode, JSON.stringify(result.errors));
  }
  const unrelatedQuote = 'Chốt một quy trình cho Mobile.';
  const authorityIdentifier = 'OL-2026-12-04-T01';
  fileSystem.appendFileSync(filePath.join(directory, ownerLogPath),
    `\n### ${authorityIdentifier}\n- **Loại:** APPROVAL\n> ${unrelatedQuote}\n`);
  writeFixtureFile(directory, 'plan.json', JSON.stringify({ requirements: [{
    reqId: 'REQ-ENDPOINT', disposition: 'SUPERSEDED', ownerOlId: authorityIdentifier,
    authorityEvidence: { olId: authorityIdentifier, decisionKind: 'APPROVAL', verbatimExcerpt: unrelatedQuote,
      excerptSha256: hashText(unrelatedQuote), targetKeywords: ['Mobile'], dispositionVerb: 'chốt' },
  }] }));
  const mismatch = verifyPlanCompleteness(directory, 'plan.json');
  assert.equal(mismatch.errorCode, 'ERR_SEMANTIC_AUTHORITY_MISMATCH');
  assert.match(mismatch.errors[0].message, /đối tượng/u);

  const broadCoverage = ['REQ-SOURCE', 'REQ-ENDPOINT', 'REQ-RECEIPT'].map((identifier) => cover(identifier));
  writeFixtureFile(directory, 'plan.json', JSON.stringify({ requirements: broadCoverage }));
  const semanticAudit = verifyPlanCompleteness(directory, 'plan.json');
  assert.equal(semanticAudit.errorCode, 'NEEDS_SEMANTIC_GATE7_AUDIT');
  assert.deepEqual(semanticAudit.semanticAuditTriggers[0].domains, ['delivery', 'source']);
  assert.equal(semanticAudit.semanticAuditTriggers[0].reqIds.length, 3);
  const auditPath = 'docs/reviews/fixture-gate7.md';
  const threadIdentifier = randomUUID();
  const auditBody = [
    'GATE_7_VERDICT: GATE_7_PASS', semanticAudit.planSha256, 'AC-FIXTURE-1 REQ-SOURCE REQ-ENDPOINT REQ-RECEIPT',
    'delivery source',
  ].join('\n');
  const auditText = `<!-- model: fixture | conversation: ${threadIdentifier} | read_only_verified: true | plan_sha256: ${semanticAudit.planSha256} -->\n${auditBody}\n`;
  writeFixtureFile(directory, auditPath, auditText);
  const tracePath = `agents/branches/.control/launch/${threadIdentifier}.json`;
  const trace = { status: 'COMPLETED', sandbox: 'read-only', threadId: threadIdentifier };
  writeFixtureFile(directory, tracePath, JSON.stringify({ ...trace, finalSha256: '0'.repeat(64) }));
  assert.equal(verifyPlanCompleteness(directory, 'plan.json', { gate7AuditRef: auditPath }).ok, false);
  writeFixtureFile(directory, tracePath, JSON.stringify({ ...trace, finalSha256: hashText(auditText) }));
  assert.equal(verifyPlanCompleteness(directory, 'plan.json', { gate7AuditRef: auditPath }).ok, true);
});

test('AC-REF-02 · R8 bỏ JSON và bảng nằm trong fence ví dụ, từ chối fence sai ở cấp ngoài', (testContext) => {
  const directory = makePlanFixture(testContext);
  const coverage = JSON.stringify({ plannedFiles: [sourceFile], requirements: [cover('REQ-SOURCE')] });
  const validBlock = '```json plan-coverage\n' + coverage + '\n```\n';
  const nestedExample = '~~~markdown\n' + validBlock +
    '| REQ-SOURCE | IMPLEMENT | AC-FIXTURE-1 |\n~~~~\n';
  writeFixtureFile(directory, planPath, nestedExample);
  assert.equal(verifyPlanCompleteness(directory, planPath, { plannedFiles: [sourceFile], hops: 0 }).errorCode,
    'ERR_MISSING_IMPACTED_REQ');

  writeFixtureFile(directory, planPath, nestedExample + validBlock);
  const validPlan = verifyPlanCompleteness(directory, planPath, { hops: 0 });
  assert.equal(validPlan.ok, true, JSON.stringify(validPlan.errors));
  assert.deepEqual(validPlan.coveredReqIds, ['REQ-SOURCE']);

  const table = '| REQ-SOURCE | IMPLEMENT | AC-FIXTURE-1 |\n';
  // Bảng hợp lệ ở ngoài vẫn không được dùng để lách khối JSON lỗi.
  for (const invalidBlock of [
    '```json plan-coverage\n{"requirements": [}\n```\n',
    validBlock + validBlock,
    '```json plan-coverage\n' + coverage + '\n',
    '~~~~json plan-coverage\n' + coverage + '\n~~~\n',
    '```json plan-coverage\n' + coverage + '\n~~~\n',
  ]) {
    writeFixtureFile(directory, planPath, table + invalidBlock);
    const invalidPlan = verifyPlanCompleteness(directory, planPath);
    assert.equal(invalidPlan.errorCode, 'ERR_AC_CONTRACT_INCOMPLETE');
    assert.deepEqual(invalidPlan.coveredReqIds, []);
  }
  writeFixtureFile(directory, planPath, nestedExample + table);
  assert.equal(verifyPlanCompleteness(directory, planPath, { plannedFiles: [sourceFile], hops: 0 }).ok, true);
});

test('AC-REF-02 · Seal hậu H1 kiểm từng neo độc lập, dấu hỏng và hash lệch', (testContext) => {
  const bootstrapOptions = { taskIdentifier: 'reform-w1-lane1a', bootstrapRequested: true };
  const emptyDirectory = makeFixture(testContext);
  assert.equal(verifyBootstrapGovernanceSeal(emptyDirectory, bootstrapOptions).bootstrapMode, true);
  assert.throws(() => verifyBootstrapGovernanceSeal(emptyDirectory,
    { ...bootstrapOptions, taskIdentifier: 'reform-w2-lane2b' }), { code: 'ERR_BOOTSTRAP_PERMANENTLY_SEALED' });
  const sealPath = 'agents/branches/.control/h1_governance_sealed.json';
  const anchors = [
    [graphPath, '{}'],
    [sealPath, '{"sealedAtUtc":"2026-12-04T00:00:00.000Z"}'],
    ['agents/branches/.control/merge/receipt.json', '{"ticket":"reform-w2-lane2b"}'],
    ['agents/branches/ORCHESTRATOR_STATE.json', '{"ticket":"reform-w3-host"}'],
  ];
  // Mỗi gốc mới chỉ có một neo, nên không thể đạt nhờ neo khác che lỗi.
  for (const [relativePath, contents] of anchors) {
    const directory = makeFixture(testContext);
    writeFixtureFile(directory, relativePath, contents);
    assert.throws(() => verifyBootstrapGovernanceSeal(directory, bootstrapOptions),
      { code: 'ERR_BOOTSTRAP_PERMANENTLY_SEALED' }, relativePath);
  }
  const directory = makeFixture(testContext);
  for (const invalidSeal of ['{}', '{', '{"sealedAtUtc":"unknown"}']) {
    writeFixtureFile(directory, sealPath, invalidSeal);
    assert.throws(() => verifyBootstrapGovernanceSeal(directory, bootstrapOptions),
      { code: 'ERR_BOOTSTRAP_SEAL_CORRUPTED' });
  }
  writeFixtureFile(directory, sealPath, anchors[1][1]);
  writeFixtureFile(directory, graphPath, '{}');
  const normalOptions = { taskIdentifier: 'reform-w2-lane2b', expectedBusinessGraphSha256: hashText('{}') };
  assert.equal(verifyBootstrapGovernanceSeal(directory, normalOptions).bootstrapMode, false);
  assert.throws(() => verifyBootstrapGovernanceSeal(directory,
    { ...normalOptions, expectedBusinessGraphSha256: hashText('different') }), { code: 'ERR_BUSINESS_GRAPH_DRIFT' });
});

test('AC-REF-02 · Cổng dùng actualDiff qua cạnh REQ và kiểm hash log hồi quy', (testContext) => {
  const directory = makeFixture(testContext);
  const graph = { nodes: [
    { reqId: 'REQ-SOURCE', codeRefs: [sourceFile], relations: { dependsOn: ['REQ-RECEIPT'] } },
    { reqId: 'REQ-RECEIPT' },
  ] };
  const scope = { actualDiffFiles: [sourceFile], allowedFiles: [sourceFile], businessGraph: graph,
    coveredReqIds: ['REQ-SOURCE'] };
  assert.throws(() => verifyEvidence(scope), { code: 'ERR_ACTUAL_DIFF_UNCOVERED_REQ' });
  const fullScope = { ...scope, coveredReqIds: ['REQ-SOURCE', 'REQ-RECEIPT'], preservedReqIds: ['REQ-RECEIPT'] };
  assert.throws(() => verifyEvidence(fullScope), { code: 'ERR_PRESERVED_MISSING_EXECUTION_LOG' });
  const output = 'fixture regression passed\n';
  const rawOutputPath = writeFixtureFile(directory, 'regression.log', output);
  const proof = { baselineRef: 'h1', exitCode: 0, candidateRevision, rawOutputPath };
  assert.throws(() => verifyEvidence({ ...fullScope, preservedRegressionResults: {
    'REQ-RECEIPT': { ...proof, rawOutputSha256: hashText('unrelated output') },
  } }), { code: 'ERR_PRESERVED_MISSING_EXECUTION_LOG' });
  const accepted = verifyEvidence({ ...fullScope, preservedRegressionResults: {
    'REQ-RECEIPT': { ...proof, rawOutputSha256: hashText(output) },
  } });
  assert.deepEqual(accepted.verifiedCriteriaIds, ['AC-FIXTURE-1']);
});

test('AC-REF-11 · Held-out Unity Dedicated Server với Plastic và positive controls', (testContext) => {
  const directory = makeFixture(testContext);
  const assetPath = 'Assets/Server/WaveReward.cs';
  const profile = { vcsKind: 'plastic', projectProfile: 'unity-dedicated-server' };
  writeFixtureFile(directory, assetPath, 'class WaveReward {}');
  writeFixtureFile(directory, '.git/HEAD', 'ref: refs/heads/example');
  assert.deepEqual(verifyProjectProfileInvariants(directory, profile).violations.map((entry) => entry.code),
    ['ERR_PLASTIC_VCS_VIOLATION', 'ERR_UNITY_MISSING_META_FILE']);
  writeFixtureFile(directory, assetPath + '.meta', 'guid: 1dcb6247ecfe43748c06a99313f807cb');
  assert.deepEqual(verifyProjectProfileInvariants(directory, { ...profile, vcsKind: 'git' }).violations, []);
  const plasticDirectory = makeFixture(testContext);
  writeFixtureFile(plasticDirectory, assetPath, 'class WaveReward {}');
  writeFixtureFile(plasticDirectory, assetPath + '.meta', 'guid: 1dcb6247ecfe43748c06a99313f807cb');
  writeFixtureFile(plasticDirectory, '.plastic/plastic.selector', 'repository "fixture"');
  assert.equal(verifyProjectProfileInvariants(plasticDirectory, profile).ok, true);
});

test('AC-REF-02 · CLI --verify-plan trả mã thoát theo đủ hoặc thiếu REQ', async (testContext) => {
  const directory = makePlanFixture(testContext);
  const plannedFiles = [sourceFile];
  const requirements = [cover('REQ-SOURCE', 'AC-FIRST'), cover('REQ-ENDPOINT', 'AC-SECOND'),
    cover('REQ-RECEIPT', 'AC-THIRD')];
  writeFixtureFile(directory, 'coverage.json', JSON.stringify({ plannedFiles, requirements }));
  const complete = await runGraphCommand(testContext, directory, 0, '--verify-plan', 'coverage.json');
  assert.equal(complete.mode, 'verify-plan');
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.coveredReqIds, ['REQ-ENDPOINT', 'REQ-RECEIPT', 'REQ-SOURCE']);
  writeFixtureFile(directory, 'coverage.json', JSON.stringify({ plannedFiles, requirements: requirements.slice(0, 2) }));
  const incomplete = await runGraphCommand(testContext, directory, 1, '--verify-plan', 'coverage.json');
  assert.equal(incomplete.errorCode, 'ERR_MISSING_IMPACTED_REQ');
  assert.equal(incomplete.errors[0].reqId, 'REQ-RECEIPT');
});
