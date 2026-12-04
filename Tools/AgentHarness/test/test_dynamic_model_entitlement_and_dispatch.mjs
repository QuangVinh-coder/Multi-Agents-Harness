/** Kiểm chuỗi khả dụng model, probe hồ sơ và quyền mở lại worker bằng fixture Node. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fileSystem from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { issueAssignmentGrant, verifyDispatchReadiness } from '../../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs';
import { analyzeArchitectureAndBusinessImpact } from '../../AIControlPlane/build_architecture_graph.mjs';
import { createIntegrationReceiptBridge, hashPhysicalProjectRoot, readPhysicalManifest } from '../src/core/integration_receipt_bridge.mjs';
import { evaluateModelAvailability, loadModelPolicy } from '../src/core/model_policy.mjs';
import { openProfileBroker } from '../src/core/profile_broker.mjs';
import {
  buildCapabilitySnapshotV2,
  hydrateAntigravitySnapshotEntitlement,
  probeCodexCapabilitiesLive,
  projectProfileModelChoices,
} from '../src/core/provider_capability_discovery.mjs';
import { executeCrossStoreLedgerSync, reconcileCrossStoreLedger } from '../src/core/remediation_attempt_ledger.mjs';
import { readIntegrationJournal } from '../src/core/rollback_journal.mjs';
import { computeThreeWayPlan, executeThreeWayIntegration } from '../src/core/three_way_synchronization.mjs';
import { extractAntigravityUsageEntitlementGroups, probeAgyUsageLive, runBoundedCli } from '../src/core/usage_probes.mjs';
import { openWorkerSupervisor } from '../src/core/worker_supervisor.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createGlobalAccountPoolService } from '../src/models/orchestration/global_account_pool_service.mjs';
import { createHarnessServer } from '../src/server.mjs';
const observedAt = '2026-12-04T01:00:00.000Z';
const observedMilliseconds = Date.parse(observedAt);
const hydrogen = { modelId: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' };
const neon = { modelId: 'gemini-4-neon', label: 'Gemini 4 Neon', supportedEfforts: ['high', 'xhigh'] };
const carbon = { modelId: 'gemini-4-carbon', label: 'Gemini 4 Carbon', supportedEfforts: ['high'] };
const sunsetModels = [
  { modelId: 'gemini-4-argon', label: 'Gemini 4 Argon' },
  { modelId: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
];
const catalogModels = [hydrogen, neon, carbon, ...sunsetModels];
const codexModel = 'gpt-6.2-sol';
// B?m byte fixture theo c?ng SHA-256 m? receipt l?u.
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const policyPath = filePath.join(repositoryRoot, '.agents/config/model-policy.json');
const policy = loadModelPolicy({ policyPath });
/** Giữ thư mục hồ sơ, project và SQLite tách biệt theo từng ca. */
function makeFixture(testContext) {
  const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'lane2b-dispatch-'));
  testContext.after(() => {
    fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}
/** Dùng cùng catalog và chỉ đổi nhóm quyền để kiểm hai hồ sơ Free/Pro. */
function antigravitySnapshot(profileIdentifier, models) {
  const entitlementGroups = extractAntigravityUsageEntitlementGroups({
    command: { data: { groups: models.map((model) => ({ description: model.label })) } },
  });
  return buildCapabilitySnapshotV2({
    profileId: profileIdentifier, provider: 'antigravity', catalogModels, entitlementGroups, observedAtUtc: observedAt,
  });
}
/** Dựng luồng stdin/stdout app-server. Mã sản phẩm vẫn tự xử lý trang và danh tính JSON-RPC. */
function createCodexAppServer(cursors, { cyclicCursor = false, workspaceIdentifier = 'Ctuet' } = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.stdin.on('data', (chunk) => {
    const message = JSON.parse(chunk.toString());
    if (!message.id) return;
    let result = {};
    if (message.method === 'account/read') {
      result = { account: { workspaceId: workspaceIdentifier, workspaceName: 'Ctuet', planType: 'business' } };
    }
    if (message.method === 'model/list') {
      const cursor = message.params.cursor ?? null;
      cursors.push(cursor);
      result = cursor
        ? { data: [{ model: 'gpt-6.2-astra', supportedReasoningEfforts: ['high'] }],
          nextCursor: cyclicCursor ? 'page-two' : null }
        : { data: [{ model: codexModel, supportedReasoningEfforts: ['high', 'xhigh'],
          defaultReasoningEffort: 'xhigh', serviceTiers: ['fast'] }], nextCursor: 'page-two' };
    }
    queueMicrotask(() => child.stdout.write(JSON.stringify({ id: message.id, result }) + '\n'));
  });
  child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0, null)));
  queueMicrotask(() => child.emit('spawn'));
  return child;
}
/** Ghi hồ sơ fixture với capabilities_json mặc định NULL như dữ liệu trước backfill. */
function addProfile(database, directory, { identifier, provider, projectIdentifier, workspaceType }) {
  database.prepare(`
    INSERT INTO account_profiles (profile_id, project_id, provider, workspace_type, auth_dir, physical_dir_key, fast_mode, status, priority, created_at_utc)
    VALUES (?, ?, ?, ?, ?, 'fixture-physical-key', 'off', 'ACTIVE', 1, ?)
  `).run(identifier, projectIdentifier, provider, workspaceType, directory, observedAt);
}
test('AC-REF-04 · Test-B Free và Test-A Pro nhận model theo usage groups, độc lập với catalog', () => {
  const freeSnapshot = antigravitySnapshot('test-b', [hydrogen]);
  const proSnapshot = antigravitySnapshot('test-a', [hydrogen, neon, carbon, ...sunsetModels]);
  const modelChoices = (snapshot) => projectProfileModelChoices({
    profile: { profileId: snapshot.profileId, provider: 'antigravity', workspaceType: 'PERSONAL' },
    capabilitySnapshot: snapshot, policy, nowUtcMs: observedMilliseconds,
  });
  const freeChoices = new Map(modelChoices(freeSnapshot).map((choice) => [choice.modelId, choice]));
  const proChoices = new Map(modelChoices(proSnapshot).map((choice) => [choice.modelId, choice]));
  assert.deepEqual(freeSnapshot.catalog.models, proSnapshot.catalog.models);
  assert.equal(freeChoices.get(hydrogen.modelId).status, 'AVAILABLE');
  for (const model of [neon, carbon]) {
    assert.equal(freeChoices.get(model.modelId).status, 'ENTITLEMENT_UNVERIFIED');
    assert.equal(freeChoices.get(model.modelId).reasonCode, 'MISSING_FROM_USAGE_QUOTA_GROUP');
    assert.equal(proChoices.get(model.modelId).status, 'AVAILABLE');
  }
  for (const model of sunsetModels) {
    assert.equal(evaluateModelAvailability({ provider: 'antigravity', modelId: model.modelId,
      capabilitySnapshot: proSnapshot, policy, nowUtcMs: observedMilliseconds }).reasonCode, 'MODEL_SUNSET');
    assert.equal(proChoices.get(model.modelId)?.status ?? evaluateModelAvailability({
      provider: 'antigravity', modelId: model.modelId, capabilitySnapshot: proSnapshot,
      policy, nowUtcMs: observedMilliseconds,
    }).status, 'POLICY_BLOCKED');
  }
});
test('AC-REF-05 · Codex Ctuet đọc hai trang và từ chối xác nhận khi cursor lặp hoặc sai workspace', async (testContext) => {
  const directory = makeFixture(testContext);
  const cursors = [];
  let parameters = {};
  const spawnStub = testContext.mock.method(childProcess, 'spawn', (executable, commandArguments) => {
    assert.equal(executable.toLowerCase(), process.execPath.toLowerCase());
    assert.deepEqual(commandArguments, ['app-server']);
    return createCodexAppServer(cursors, parameters);
  });
  syncBuiltinESMExports();
  try {
    const probe = () => probeCodexCapabilitiesLive({
      authDir: directory, executable: process.execPath,
      profileId: 'ctuet', expectedWorkspaceId: 'Ctuet', timeoutMs: 1000, now: () => observedMilliseconds,
    });
    const complete = await probe();
    assert.deepEqual(cursors, [null, 'page-two']);
    assert.equal(complete.workspaceIdentifier, 'Ctuet');
    assert.equal(complete.catalog.completeness, 'COMPLETE');
    assert.equal(complete.entitlement.status, 'VERIFIED');
    assert.deepEqual(complete.catalog.models.map((model) => model.modelId), [codexModel, 'gpt-6.2-astra']);
    assert.equal(complete.catalog.models[0].defaultEffort, 'xhigh');
    assert.equal(complete.catalog.models[0].fastSupported, true);
    assert.equal(evaluateModelAvailability({ provider: 'codex', modelId: 'gpt-fixture-missing',
      capabilitySnapshot: complete, policy, nowUtcMs: observedMilliseconds }).status, 'UNSUPPORTED_BY_ACCOUNT');
    parameters = { cyclicCursor: true };
    const partial = await probe();
    assert.equal(partial.catalog.completeness, 'PARTIAL');
    assert.equal(partial.entitlement.status, 'UNVERIFIED');
    parameters = { workspaceIdentifier: 'different' };
    const wrongWorkspace = await probe();
    assert.equal(wrongWorkspace.catalog.completeness, 'FAILED');
    assert.equal(wrongWorkspace.entitlement.reasonCode, 'WORKSPACE_IDENTITY_MISMATCH');
  } finally {
    spawnStub.mock.restore();
    syncBuiltinESMExports();
  }
});
test('AC-REF-05 · NULL capabilities, single-flight và hàng rào danh tính trong SQLite', async (testContext) => {
  const directory = makeFixture(testContext);
  const databaseHandle = openHarnessDatabase({ dataDir: directory });
  let service;
  let releaseProbe;
  try {
    const database = databaseHandle.db;
    const profileIdentifier = 'antigravity-windows-local';
    addProfile(database, directory, { identifier: profileIdentifier, provider: 'antigravity',
      projectIdentifier: 'global-account-pool', workspaceType: 'PERSONAL' });
    assert.equal(database.prepare('SELECT capabilities_json FROM account_profiles WHERE profile_id = ?')
      .get(profileIdentifier).capabilities_json, null);
    assert.equal(evaluateModelAvailability({ provider: 'antigravity', modelId: neon.modelId,
      policy, nowUtcMs: observedMilliseconds }).status, 'ENTITLEMENT_UNVERIFIED');
    let probeCount = 0;
    let enterProbe;
    const entered = new Promise((resolve) => { enterProbe = resolve; });
    const deferredSnapshot = new Promise((resolve) => { releaseProbe = resolve; });
    service = createGlobalAccountPoolService({ database, policy, now: () => observedMilliseconds,
      acquireProbeLease: () => () => {},
      withVerifiedAntigravityCapabilityProbe() {
        probeCount += 1;
        if (probeCount > 1) return antigravitySnapshot(profileIdentifier, [hydrogen, neon, carbon]);
        enterProbe();
        return deferredSnapshot;
      },
    });
    const firstRefresh = service.refreshProfileCapabilities(profileIdentifier);
    await entered;
    const sameIdentityRefresh = service.refreshProfileCapabilities(profileIdentifier);
    assert.equal(probeCount, 1);
    database.prepare('UPDATE account_profiles SET physical_dir_key = ? WHERE profile_id = ?').run('rebound-physical-key', profileIdentifier);
    const currentRefresh = await service.refreshProfileCapabilities(profileIdentifier);
    assert.equal(currentRefresh.status, 'UPDATED');
    assert.equal(probeCount, 2);
    const readSnapshot = () => database.prepare('SELECT capabilities_json FROM account_profiles WHERE profile_id = ?')
      .get(profileIdentifier).capabilities_json;
    const committedSnapshot = readSnapshot();
    releaseProbe(antigravitySnapshot(profileIdentifier, [hydrogen]));
    const results = await Promise.all([firstRefresh, sameIdentityRefresh]);
    assert.deepEqual(results.map((result) => result.status), ['STALE_PROBE_DISCARDED', 'STALE_PROBE_DISCARDED']);
    assert.equal(readSnapshot(), committedSnapshot);
    assert.ok(JSON.parse(committedSnapshot).entitlement.verifiedModelIdentifiers.includes(neon.modelId));
  } finally {
    releaseProbe?.(null);
    await service?.close();
    databaseHandle.close();
  }
});
test('AC-REF-07 · Dispatch giữ sàn dự kiến sau lượt và sàn tuần nghiêm ngặt cho QA', () => {
  const nearFloor = verifyDispatchReadiness({ windows: { '5h': 23, '7d': 80 }, estimatedTurnReservePct: 4 });
  assert.equal(nearFloor.status, 'WAIT_RESOURCE');
  assert.equal(nearFloor.blockingWindow, '5h');
  assert.equal(verifyDispatchReadiness({ windows: { '5h': 24, '7d': 80 }, estimatedTurnReservePct: 4 }).allowed, true);
  const qa = { role: 'TESTER', actorId: 'codex:gpt-6.2-astra-high-qa', authorLineage: ['codex:gpt-6.2-sol-xhigh-executor'] };
  assert.equal(verifyDispatchReadiness({ ...qa, windows: { '5h': 90, '7d': 14 } }).blockingWindow, '7d');
  assert.equal(verifyDispatchReadiness({ ...qa, windows: { '5h': 90, '7d': 15 } }).allowed, true);
  assert.equal(verifyDispatchReadiness({ windows: {} }).allowed, false);
});
/** Đặt các hàng sản phẩm cần trước khi thử dispatch và lưu một cạnh chưa có biên lai. */
function seedWaitingLane(database, projectDirectory, profileDirectory, projectIdentifier, dispatchSlot) {
  const insertSession = database.prepare(`
    INSERT INTO sessions (session_id, token, username, role, active_workspace, created_at, orchestrator_generation, orchestrator_project_id, supervisor_state)
    VALUES (?, ?, 'owner', 'OWNER', 'PERSONAL', ?, 0, ?, 'ACTIVE')
  `);
  insertSession.run('session-main', 'fixture-token-main', observedAt, projectIdentifier);
  insertSession.run('session-race', 'fixture-token-race', observedAt, projectIdentifier);
  database.prepare(`
    INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
      recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
    VALUES ('task-dispatch', 'task-request', ?, 'Fixture', 'Fixture', 'UI_ONLY',
      'GRANT_APPROVED', '[]', '["ui"]', ?, ?)
  `).run('a'.repeat(64), JSON.stringify({ projectPath: projectDirectory }), observedAt);
  database.prepare(`
    INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
    VALUES ('grant-dispatch', 'task-dispatch', 'OL-FIXTURE', ?, ?)
  `).run(JSON.stringify([dispatchSlot]), observedAt);
  addProfile(database, profileDirectory, { identifier: 'ctuet', provider: 'codex',
    projectIdentifier, workspaceType: 'PERSONAL' });
  const insertLane = database.prepare(`
    INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json,
      candidate_revision, diff_summary, status, updated_at, dispatched_generation, continuation_bundle_json)
    VALUES (?, 'task-dispatch', 'EXECUTOR', ?, 'high', 1, '[]', ?, '', ?, ?, 0, ?)
  `);
  insertLane.run('lane-producer', codexModel, 'b'.repeat(64), 'OPEN', observedAt, '{}');
  const checkpoint = JSON.stringify({ checkpointRevision: 'checkpoint-one', grantId: 'grant-dispatch' });
  insertLane.run('lane-consumer', codexModel, '', 'WAIT_DEPENDENCY', observedAt, checkpoint);
  insertLane.run('lane-other-contract', codexModel, '', 'WAIT_DEPENDENCY', observedAt, checkpoint);
  const insertEdge = database.prepare(`
    INSERT INTO lane_dependency_edges (edge_id, project_id, task_id, consumer_lane_id, producer_lane_id, status, created_at_utc, updated_at_utc)
    VALUES (?, ?, 'task-dispatch', ?, 'lane-producer', 'WAITING', ?, ?)
  `);
  insertEdge.run('fixture-edge', projectIdentifier, 'lane-consumer', observedAt, observedAt);
  insertEdge.run('edge-other-contract', projectIdentifier, 'lane-other-contract', observedAt, observedAt);
}
/** Ghi biên lai Company từ manifest, WAL và byte đã áp của producer trong fixture. */
function createProducerReceipt(testContext, database, projectDirectory, dataDirectory, projectIdentifier) {
  const contractFile = 'contract.txt';
  const after = Buffer.from('Producer contract revision v1\n');
  const companyRevision = digest('producer candidate');
  const branch = 'agents/branches/feature/receipt/codex-gpt-6.2-sol-high';
  const ticket = 'producer-ticket';
  const binding = { ticket, branch, companyRevision };
  const workspaceDirectory = filePath.join(dataDirectory, 'projects', projectIdentifier, 'workspaces', 'lane-producer');
  const workspaceTree = filePath.join(workspaceDirectory, 'tree');
  const baselineManifest = { version: 1, projectHash: projectIdentifier, laneId: 'lane-producer',
    entries: [], skippedSecrets: [], skippedLinks: [] };
  fileSystem.mkdirSync(workspaceTree, { recursive: true });
  fileSystem.mkdirSync(filePath.join(workspaceDirectory, 'baseline'));
  fileSystem.writeFileSync(filePath.join(workspaceTree, contractFile), after);
  const manifest = readPhysicalManifest(workspaceTree, [contractFile]);
  const registryPath = filePath.join(projectDirectory, 'agents/branches/.control/merge', digest(branch) + '.json');
  fileSystem.mkdirSync(filePath.dirname(registryPath), { recursive: true });
  const contract = { contractIdentifier: 'message-contract', contractRevision: 'v1', contractDigest: digest(after) };
  fileSystem.writeFileSync(registryPath, JSON.stringify({ version: 1, ticket, branch,
    allowedFiles: [contractFile], producedContracts: [contract] }));
  let companyReceipt;
  const openBridge = (connection) => createIntegrationReceiptBridge({ ['db']: connection,
    receiptDir: filePath.join(dataDirectory, 'receipts'), ['dataDir']: dataDirectory, persistCompanyBinding: true,
    readCandidateManifest: () => ({ binding, entries: manifest }), readCompanyReceipt: () => companyReceipt });
  const bridge = openBridge(database);
  const options = { sessionId: 'session-main', orchestratorGeneration: 0, laneId: 'lane-producer' };
  const staged = bridge.stageCandidate(options);
  const expected = { ...options, expectedRevision: staged.merkleRevision };
  assert.throws(() => bridge.recordIntegration(expected), { code: 'ERR_COMPANY_RECEIPT_MISMATCH' });
  // Giả lập duy nhất helper Win32 ngay cạnh các tệp tạm. Mã sản phẩm vẫn tạo WAL và đối soát receipt.
  const exists = fileSystem.existsSync;
  const existenceCheck = testContext.mock.method(fileSystem, 'existsSync', (target) =>
    typeof target === 'string' && filePath.basename(target) === 'windows_m4_guard.exe' ? true : exists(target));
  const subprocess = testContext.mock.method(childProcess, 'spawnSync', (executable, commandArguments) => {
    assert.equal(filePath.basename(executable), 'windows_m4_guard.exe');
    const [protocolFlag, operation, source, destination, sourceDevice, sourceInode, sourceDigest] = commandArguments;
    assert.equal(protocolFlag, '--m4-file-v1');
    assert.equal(operation, 'publish');
    assert.equal(filePath.dirname(source), projectDirectory);
    assert.equal(destination, filePath.join(projectDirectory, contractFile));
    assert.equal(digest(fileSystem.readFileSync(source)), sourceDigest);
    assert.equal(exists(destination), false);
    fileSystem.renameSync(source, destination);
    return { status: 0, stdout: JSON.stringify({ protocol: 'm4-file-v1', operation, status: 'applied',
      phase: 'published', win32Error: 0, sourceRetained: false, reason: '',
      sourceDev: sourceDevice, sourceIno: sourceInode, sourceSha256: sourceDigest }) };
  });
  syncBuiltinESMExports();
  const writeOptions = { ['dataDir']: dataDirectory, ['mainDir']: projectDirectory, ['laneDir']: workspaceTree,
    projectHash: projectIdentifier, ['runId']: 'producer-integration', guardedFileMutation: true };
  try {
    const plan = computeThreeWayPlan({ ...writeOptions, baselineManifest, allowlist: [contractFile] });
    const applied = executeThreeWayIntegration({ ...writeOptions, plan });
    assert.equal(applied.results.find((result) => result.path === contractFile).status, 'APPLIED');
  } finally {
    existenceCheck.mock.restore();
    subprocess.mock.restore();
    syncBuiltinESMExports();
  }
  const journal = readIntegrationJournal(writeOptions);
  const runDirectory = filePath.dirname(journal.journalPath);
  const postimagePath = 'postimages/000001.bin';
  fileSystem.mkdirSync(filePath.join(runDirectory, 'postimages'));
  fileSystem.writeFileSync(filePath.join(runDirectory, postimagePath), after);
  const evidencePath = filePath.join(runDirectory, 'company-apply-evidence.json');
  const { harnessBinding } = JSON.parse(fileSystem.readFileSync(registryPath, 'utf8'));
  const files = [{ file: contractFile, sha256: digest(after) }];
  const evidence = JSON.stringify({
    version: 1, runId: writeOptions.runId, journalPath: journal.journalPath, binding: harnessBinding,
    applyPrefix: journal.applyPrefix, approvedManifest: files, postManifest: manifest,
    preimages: [{ file: contractFile, path: null, sha256: null }],
    postimages: [{ file: contractFile, path: postimagePath, sha256: digest(after) }],
  });
  fileSystem.writeFileSync(evidencePath, evidence);
  const criterion = 'AC-PRODUCER';
  companyReceipt = { ...binding, revision: companyRevision, at: observedAt, files,
    requiredAcceptanceCriteria: [{ id: criterion, requireRealInteraction: false }],
    acceptanceEvidence: { candidateRevision: companyRevision,
      acceptanceResults: [{ id: criterion, status: 'PASS', evidenceLevel: 'UNIT', command: 'node --test producer',
        rawOutputSha256: companyRevision, exitCode: 0 }] },
    approvals: [{ role: 'qa', actor: 'fixture-qa', decision: 'PASS', revision: companyRevision, evidenceSha256: digest('qa') },
      { role: 'cto-ui', actor: 'fixture-cto', decision: 'APPROVE', revision: companyRevision, evidenceSha256: digest('cto') }],
    integration: { ...harnessBinding, runId: writeOptions.runId, journalPath: journal.journalPath,
      applyPrefix: journal.applyPrefix, evidencePath, evidenceSha256: digest(evidence) } };
  return { contract, record: (connection = database) => openBridge(connection).recordIntegration(expected),
    revision: staged.merkleRevision };
}
/** Chạy từng cửa sổ lỗi trên SQLite mới để cách ly trạng thái phục hồi. */
async function exerciseResumeRecovery(testContext, interruption) {
  const root = makeFixture(testContext);
  const projectDirectory = filePath.join(root, 'project');
  const profileDirectory = filePath.join(root, 'profile');
  const workspaceDirectory = filePath.join(root, 'worker');
  for (const directory of [projectDirectory, profileDirectory, workspaceDirectory]) fileSystem.mkdirSync(directory);
  const projectIdentifier = hashPhysicalProjectRoot(projectDirectory);
  const dataDirectory = filePath.join(root, 'database');
  const databaseHandle = openHarnessDatabase({ dataDir: dataDirectory });
  let competingHandle;
  let broker;
  let supervisor;
  let competingSupervisor;
  try {
    const database = databaseHandle.db;
    const dispatchSlot = { role: 'EXECUTOR', provider: 'codex', model: codexModel, effort: 'high',
      workerCount: 1, presetId: 'harness-default', routingMode: 'live_usage_dynamic' };
    seedWaitingLane(database, projectDirectory, profileDirectory, projectIdentifier, dispatchSlot);
    const producer = createProducerReceipt(testContext, database, projectDirectory, dataDirectory, projectIdentifier);
    // Hai cạnh cùng digest. Cạnh đối chứng đòi v2 nên vẫn chờ biên lai khớp.
    database.prepare(`
      UPDATE lane_dependency_edges SET contract_identifier = ?, required_contract_digest = ?, required_producer_revision = ?,
        required_contract_revision = CASE edge_id WHEN 'fixture-edge' THEN ? ELSE 'v2' END
    `).run(producer.contract.contractIdentifier, producer.contract.contractDigest,
      producer.revision, producer.contract.contractRevision);
    assert.equal(database.prepare("SELECT status FROM lane_dependency_edges WHERE edge_id = 'fixture-edge'").get().status, 'WAITING');
    let spawnCount = 0;
    let processIsAlive = true;
    let currentTime = observedMilliseconds;
    let ownerStartedAt = 1234;
    /** Đổi thời điểm khởi chạy để broker nhận ra phiên cũ đã mất. */
    const inspectProcess = () => processIsAlive ? { status: 'ALIVE', startTimeMs: ownerStartedAt } : { status: 'DEAD' };
    broker = interruption === 'after-claim' ? openProfileBroker({ brokerDir: filePath.join(root, 'broker'),
      authRoots: [profileDirectory], now: () => currentTime, inspectProcess }) : {
      acquireLease: () => ({ physicalDirKey: 'fixture-physical-key', leaseVersion: 1 }),
      describeAuthDir: () => ({ physicalDirKey: 'fixture-physical-key', canonicalDir: profileDirectory }),
      inspectProcess,
      listLeases: () => [],
      renewLease() {},
      releaseLease() {},
    };
    database.prepare("UPDATE account_profiles SET physical_dir_key = ? WHERE profile_id = 'ctuet'")
      .run(broker.describeAuthDir(profileDirectory).physicalDirKey);
    const settings = { broker, policy, now: () => currentTime,
      resolveLaunchSpec: () => ({ executable: process.execPath, args: [],
        cwd: workspaceDirectory, env: {}, stdin: '' }),
      spawnWorkerProcess() {
        spawnCount += 1;
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM worker_runs WHERE state = 'RESERVED'").get().count, 1);
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.pid = 12345;
        child.unref = () => {};
        if (interruption !== 'after-spawn') queueMicrotask(() => {
          child.emit('spawn');
          child.emit('exit', 0, null);
        });
        return child;
      },
    };
    supervisor = openWorkerSupervisor({ ...settings, ['db']: database });
    const request = { sessionId: 'session-main', orchestratorGeneration: 0,
      requestId: 'request-resume', taskId: 'task-dispatch', laneId: 'lane-consumer',
      grantId: 'grant-dispatch', role: 'EXECUTOR', model: codexModel, effort: 'high', profileId: 'ctuet' };
    await assert.rejects(supervisor.dispatchWorker(request), { code: 'WAIT_DEPENDENCY' });
    assert.equal(database.prepare('SELECT count(*) AS count FROM worker_runs').get().count, 0);
    if (interruption === 'before-enqueue') {
      // SQLite hủy giao dịch sau khi biên lai đã ghi xuống đĩa, ngay trước INSERT intent.
      database.exec(`CREATE TEMP TRIGGER interrupt_enqueue BEFORE INSERT ON lane_resume_intents
        BEGIN SELECT RAISE(ABORT, 'before enqueue'); END`);
      assert.throws(() => producer.record(), /before enqueue/u);
      assert.equal(fileSystem.readdirSync(filePath.join(dataDirectory, 'receipts')).length, 1);
      assert.equal(database.prepare('SELECT status FROM lane_dependency_edges WHERE edge_id = ?').get('fixture-edge').status, 'WAITING');
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM lane_resume_intents').get().count, 0);
    }
    competingHandle = openHarnessDatabase({ ['dataDir']: dataDirectory });
    const receipt = producer.record(competingHandle.db);
    assert.equal(producer.record().physicalReceiptSha256, receipt.physicalReceiptSha256);
    const readEdge = database.prepare('SELECT status, satisfied_receipt_sha256 FROM lane_dependency_edges WHERE edge_id = ?');
    const edge = readEdge.get('fixture-edge');
    assert.equal(edge.status, 'SATISFIED');
    assert.equal(edge.satisfied_receipt_sha256, receipt.physicalReceiptSha256);
    assert.equal(readEdge.get('edge-other-contract').status, 'WAITING');
    assert.equal(readEdge.get('edge-other-contract').satisfied_receipt_sha256, null);
    const intents = database.prepare('SELECT * FROM lane_resume_intents').all();
    assert.equal(intents.length, 1);
    const [intent] = intents;
    assert.equal(intent.status, 'PENDING');
    // Dùng phiên và kết nối khác để lượt thua đi qua giao dịch thay vì trùng request trong cùng phiên.
    competingSupervisor = openWorkerSupervisor({ ...settings, ['db']: competingHandle.db });
    const resume = { ...request, requestId: intent.deterministic_request_id, resumeIntentId: intent.intent_id };
    const readIntent = database.prepare('SELECT * FROM lane_resume_intents WHERE intent_id = ?');
    const readWorker = database.prepare('SELECT state, pid FROM worker_runs WHERE request_id = ?');
    if (interruption === 'after-claim') {
      // Giữ lượt cũ treo sau khi giữ chỗ để mô phỏng tiến trình chết trước khi spawn.
      const launchGate = Promise.withResolvers();
      const interruptedSupervisor = openWorkerSupervisor({ ...settings, ['db']: database,
        resolveLaunchSpec: () => launchGate.promise });
      void interruptedSupervisor.dispatchWorker(resume);
      const claimed = readIntent.get(intent.intent_id);
      const readLane = database.prepare('SELECT status FROM lanes WHERE lane_id = ?');
      const [lease] = broker.listLeases();
      assert.equal(claimed.status, 'CLAIMED');
      assert.deepEqual({ ...readWorker.get(resume.requestId) }, { state: 'RESERVED', pid: null });
      assert.equal(readLane.get(resume.laneId).status, 'OPEN');
      assert.equal(lease.claims[0].claimId, claimed.claimed_by_run_id);
      assert.equal(broker.reconcileLeases().preserved, 1);
      await assert.rejects(competingSupervisor.dispatchWorker({ ...resume, sessionId: 'session-race' }),
        { code: 'ERR_RESUME_INTENT_STALE' });
      assert.equal(spawnCount, 0);
      currentTime = Date.parse(lease.expiresAtUtc) + 1;
      ownerStartedAt += 1;
      assert.equal(broker.reconcileLeases().reclaimed, 1);
      assert.equal((await competingSupervisor.reconcileWorkers()).failedToStart, 1);
      assert.deepEqual({ ...readWorker.get(resume.requestId) }, { state: 'FAILED_TO_START', pid: null });
      const recovered = readIntent.get(intent.intent_id);
      assert.equal(recovered.status, 'PENDING');
      assert.equal(recovered.claimed_by_run_id, null);
      assert.equal(readLane.get(resume.laneId).status, 'READY_TO_RESUME');
      assert.equal(recovered.deterministic_request_id, resume.requestId);
      await competingSupervisor.dispatchWorker({ ...resume, sessionId: 'session-race',
        requestId: recovered.deterministic_request_id });
      assert.equal(spawnCount, 1);
      assert.equal(readIntent.get(intent.intent_id).status, 'DISPATCHED');
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM lane_resume_intents').get().count, 1);
      return;
    }
    if (interruption === 'after-spawn') {
      database.exec(`CREATE TEMP TRIGGER interrupt_dispatch BEFORE UPDATE OF status ON lane_resume_intents
        WHEN NEW.status = 'DISPATCHED' BEGIN SELECT RAISE(ABORT, 'after spawn'); END`);
      await assert.rejects(supervisor.dispatchWorker(resume), /after spawn/u);
      assert.equal(readWorker.get(resume.requestId).state, 'START_UNKNOWN');
      assert.equal(readIntent.get(intent.intent_id).status, 'CLAIMED');
      assert.equal((await competingSupervisor.reconcileWorkers()).alive, 1);
      assert.equal((await competingSupervisor.dispatchWorker(resume)).deduplicated, true);
      await assert.rejects(competingSupervisor.dispatchWorker({ ...resume, sessionId: 'session-race' }),
        { code: 'ERR_RESUME_INTENT_STALE' });
      await assert.rejects(competingSupervisor.dispatchWorker({ ...request, sessionId: 'session-race' }),
        { code: 'ERR_LANE_ALREADY_RUNNING' });
      assert.equal(spawnCount, 1);
      processIsAlive = false;
      assert.equal((await competingSupervisor.reconcileWorkers()).exited, 1);
      assert.equal(readWorker.get(resume.requestId).state, 'EXITED');
      return;
    }
    if (interruption.startsWith('AFTER_')) {
      const ledger = { ledgerFilePath: filePath.join(root, 'remediation.json'), database,
        taskIdentifier: request.taskId, projectId: projectIdentifier, laneId: request.laneId };
      const event = { kind: 'QA_VERDICT', outcome: 'QA_FAIL', eventId: 'interrupted-verdict',
        findingFingerprint: 'resume', findingId: 'F-02', recordedAtUtc: observedAt };
      assert.throws(() => executeCrossStoreLedgerSync({ ...ledger, event, faultInjectionHook(point) {
        if (point === interruption) throw new Error('interrupted ledger');
      } }), /interrupted ledger/u);
      const preparedJournal = JSON.parse(fileSystem.readFileSync(ledger.ledgerFilePath, 'utf8'));
      assert.equal(preparedJournal.qaVerdictEvents[0].syncState, 'PREPARED');
      const reopenedLedger = { ...ledger, database: competingHandle.db };
      assert.equal(reconcileCrossStoreLedger(reopenedLedger).qaVerdictEvents[0].syncState, 'COMMITTED');
      executeCrossStoreLedgerSync({ ...reopenedLedger, event });
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM remediation_attempt_records').get().count, 1);
      assert.equal(readIntent.get(intent.intent_id).status, 'PENDING');
      assert.equal(spawnCount, 0);
    }
    const results = await Promise.allSettled([supervisor.dispatchWorker(resume),
      competingSupervisor.dispatchWorker({ ...resume, sessionId: 'session-race' })]);
    assert.equal(results[0].status, 'fulfilled', String(results[0].reason));
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[1].reason.code, 'ERR_RESUME_INTENT_STALE');
    assert.equal(spawnCount, 1);
    assert.equal(database.prepare('SELECT count(*) AS count FROM worker_runs').get().count, 1);
    assert.equal(database.prepare('SELECT status FROM lane_resume_intents').get().status, 'DISPATCHED');
    assert.equal((await supervisor.dispatchWorker(resume)).deduplicated, true);
    assert.equal(spawnCount, 1);
  } finally {
    await competingSupervisor?.close();
    await supervisor?.close();
    broker?.close?.();
    competingHandle?.close();
    databaseHandle.close();
  }
}
for (const interruption of ['concurrent-claim', 'before-enqueue', 'after-claim', 'after-spawn',
  'AFTER_JSON_PREPARED_BEFORE_SQLITE_COMMIT', 'AFTER_SQLITE_COMMIT_BEFORE_JSON_COMMITTED']) {
  test(`AC-REF-08 · WAIT_DEPENDENCY / ${interruption}`, (testContext) => exerciseResumeRecovery(testContext, interruption));
}
test('A12-7 · Business Spec → Assignment Grant → SQLite v30 → Global Account Pool → HTTP', async (testContext) => {
  const directory = makeFixture(testContext);
  const requirementIdentifier = 'REQ-M4-14';
  const { businessGraphSha256, impactedReqsActive } = analyzeArchitectureAndBusinessImpact(repositoryRoot,
    { reqs: [requirementIdentifier], hops: 0 });
  assert.ok(impactedReqsActive.includes(requirementIdentifier));
  const graphPath = 'docs/architecture/business-graph.json';
  const graph = JSON.parse(fileSystem.readFileSync(filePath.join(repositoryRoot, graphPath), 'utf8'));
  const references = graph.nodes.flatMap((requirement) => [...(requirement.codeRefs ?? []), ...(requirement.testRefs ?? [])]);
  // Giữ nguyên byte các nguồn đã khóa, chỉ ghi Plan và Grant vào dự án tạm.
  for (const relativePath of new Set([graphPath, graph.specPath, 'docs/owner-log', '.agents/rules/error-ledger.md', ...references])) {
    const destination = filePath.join(directory, relativePath);
    fileSystem.mkdirSync(filePath.dirname(destination), { recursive: true });
    fileSystem.cpSync(filePath.join(repositoryRoot, relativePath), destination, { recursive: true });
  }
  const planPath = filePath.join(directory, 'plan.json');
  fileSystem.writeFileSync(planPath, JSON.stringify({ requirements: [
    { reqId: requirementIdentifier, disposition: 'IMPLEMENT', acIds: ['AC-A12-7'] },
  ] }));
  const grant = issueAssignmentGrant(directory, { taskId: 'reform-w2-seam', ownerApprovalOlId: 'OL-2026-12-03-A12',
    businessGraphSha256, planPath, slots: [{ slotId: 'comments', role: 'COMMENTER', provider: 'gemini',
      model: hydrogen.modelId, effort: 'high', maxTurns: 1, profileId: 'antigravity-windows-local' }] }, { nowIso: observedAt });
  assert.equal(grant.businessGraphSha256, businessGraphSha256);
  assert.deepEqual(grant.coveredReqIds, [requirementIdentifier]);
  const [slot] = grant.slots;
  const dataDirectory = filePath.join(directory, 'data');
  const databaseHandle = openHarnessDatabase({ ['dataDir']: dataDirectory });
  const database = databaseHandle.db;
  const service = createGlobalAccountPoolService({ database, policy, now: () => observedMilliseconds,
    acquireProbeLease: () => () => {},
    withVerifiedAntigravityCapabilityProbe: () => antigravitySnapshot(slot.profileId, [hydrogen]),
  });
  try {
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 30);
    addProfile(database, directory, { identifier: slot.profileId, provider: 'antigravity',
      projectIdentifier: 'global-account-pool', workspaceType: 'PERSONAL' });
    assert.equal((await service.refreshProfileCapabilities(slot.profileId)).status, 'UPDATED');
    const stored = database.prepare('SELECT capabilities_json FROM account_profiles WHERE profile_id = ?').get(slot.profileId);
    assert.deepEqual(JSON.parse(stored.capabilities_json).entitlement.verifiedModelIdentifiers, [slot.model]);
  } finally {
    await service.close();
    databaseHandle.close();
  }
  // HTTP mở kết nối SQLite riêng và tính lại model từ snapshot đã lưu.
  const application = createHarnessServer({ ['repoRoot']: directory, ['dataDir']: dataDirectory,
    expectedPassword: 'fixture-only-passcode', ['m32']: { policyPath, authRoots: [directory], now: () => observedMilliseconds } });
  try {
    application.server.listen(0, '127.0.0.1');
    await once(application.server, 'listening');
    const authorization = application.engine.login({ username: 'owner', password: 'fixture-only-passcode' });
    const response = await fetch(`http://127.0.0.1:${application.server.address().port}/api/account-profiles`,
      { headers: { Authorization: `Bearer ${authorization.token}` } });
    assert.equal(response.status, 200);
    const payload = await response.json();
    const profile = payload.profiles.find((entry) => entry.profileId === slot.profileId);
    const statusByModel = new Map(payload.capabilities.modelChoicesByProfile[profile.profileId]
      .map((choice) => [choice.modelId, choice.status]));
    assert.deepEqual([slot.model, neon.modelId, sunsetModels[0].modelId].map((modelIdentifier) => statusByModel.get(modelIdentifier)),
      ['AVAILABLE', 'ENTITLEMENT_UNVERIFIED', 'POLICY_BLOCKED']);
  } finally {
    await application.close();
  }
});

test('OL-2026-12-04-A14 · runBoundedCli không cách ly giả tiến trình đã thoát và giữ PID gốc khi cây tiến trình trống', async (testContext) => {
  const directory = makeFixture(testContext);
  const sleeperScript = filePath.join(directory, 'sleep-fixture.mjs');
  fileSystem.writeFileSync(sleeperScript, 'setTimeout(() => {}, 5000);');

  let inspectCallCount = 0;
  let uncertainCleanupCalled = false;
  let deadSpawnProcessIdentifier = null;
  const deadResult = await runBoundedCli({
    executable: process.execPath,
    args: [sleeperScript],
    cwd: operatingSystem.tmpdir(),
    env: process.env,
    timeoutMs: 80,
    maxBytes: 4096,
    onSpawn(processIdentifier) {
      deadSpawnProcessIdentifier = processIdentifier;
    },
    inspectProcess() {
      inspectCallCount += 1;
      return inspectCallCount === 1 ? { status: 'ALIVE', startTimeMs: 4242 } : { status: 'DEAD' };
    },
    inspectTree: () => [],
    onUncertainCleanup() {
      uncertainCleanupCalled = true;
    },
  });
  if (Number.isSafeInteger(deadSpawnProcessIdentifier)) {
    try { process.kill(deadSpawnProcessIdentifier, 'SIGKILL'); } catch { /* Tiến trình fixture đã thoát. */ }
  }
  assert.equal(deadResult.reason, 'TIMEOUT');
  assert.equal(uncertainCleanupCalled, false);

  let recordedMembers = null;
  let spawnProcessIdentifier = null;
  const aliveResult = await runBoundedCli({
    executable: process.execPath,
    args: [sleeperScript],
    cwd: operatingSystem.tmpdir(),
    env: process.env,
    timeoutMs: 80,
    maxBytes: 4096,
    onSpawn(processIdentifier) {
      spawnProcessIdentifier = processIdentifier;
    },
    inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 7777 }),
    inspectTree: () => [],
    onUncertainCleanup(members) {
      recordedMembers = members;
    },
  });
  assert.equal(aliveResult.reason, 'TIMEOUT');
  assert.ok(Array.isArray(recordedMembers) && recordedMembers.length === 1);
  assert.deepEqual(recordedMembers[0], { pid: spawnProcessIdentifier, startTimeMs: 7777 });
  if (Number.isSafeInteger(spawnProcessIdentifier)) {
    try { process.kill(spawnProcessIdentifier, 'SIGKILL'); } catch { /* Tiến trình fixture đã thoát. */ }
  }
});

test('OL-2026-12-04-A14 · profile_broker bảo toàn PID khi QUARANTINED rỗng và chỉ thu hồi rác cách ly rỗng đã quá hạn của chủ đã chết', (testContext) => {
  const directory = makeFixture(testContext);
  const authenticationRoot = filePath.join(directory, 'auth-root');
  const profileDirectory = filePath.join(authenticationRoot, 'antigravity-alpha');
  const orphanDirectory = filePath.join(authenticationRoot, 'antigravity-orphan');
  const liveMemberDirectory = filePath.join(authenticationRoot, 'antigravity-live-member');
  for (const targetDirectory of [profileDirectory, orphanDirectory, liveMemberDirectory]) {
    fileSystem.mkdirSync(targetDirectory, { recursive: true });
  }
  const brokerDirectory = filePath.join(directory, 'broker');
  let clockMilliseconds = observedMilliseconds;
  const aliveProcesses = new Map([[501, 5010], [502, 5020], [601, 6010], [602, 6020], [701, 7010], [702, 7020]]);
  /** Trả định danh tiến trình fixture cho broker. */
  const inspectProcess = (processIdentifier) => (
    aliveProcesses.has(processIdentifier)
      ? { status: 'ALIVE', startTimeMs: aliveProcesses.get(processIdentifier) }
      : { status: 'DEAD' }
  );
  const broker = openProfileBroker({
    brokerDir: brokerDirectory,
    authRoots: [authenticationRoot],
    now: () => clockMilliseconds,
    inspectProcess,
  });
  try {
    // 1. Khi previous.pid còn sống, renewLease QUARANTINED với members rỗng phải bảo toàn previous.pid thay vì xóa thành [].
    const liveOwner = { projectId: 'project-a', ownerPid: 501, ownerProcessStartMs: 5010, claimId: 'probe-a', authDir: profileDirectory };
    const leaseA = broker.acquireLease(liveOwner);
    const claimA = { ...liveOwner, physicalDirKey: leaseA.physicalDirKey, leaseVersion: leaseA.leaseVersion };
    broker.renewLease({ ...claimA, claim: { claimId: 'probe-a', phase: 'PROBING', pid: 502, startTimeMs: 5020 } });
    broker.renewLease({ ...claimA, claim: { claimId: 'probe-a', phase: 'QUARANTINED', members: [] } });
    const quarantinedA = broker.listLeases().find((entry) => entry.physicalDirKey === leaseA.physicalDirKey).claims[0];
    assert.deepEqual(quarantinedA.members, [{ pid: 502, startTimeMs: 5020 }]);
    aliveProcesses.delete(502);
    const reclaimedA = broker.acquireLease({ ...liveOwner, claimId: 'probe-a-after-dead' });
    assert.equal(reclaimedA.claims[0].claimId, 'probe-a-after-dead');

    // 2. Claim QUARANTINED rỗng thuộc chủ đã chết: chưa hết hạn thì giữ nguyên; quá hạn TTL thì reconcileLeases thu hồi được.
    const orphanOwner = { projectId: 'project-b', ownerPid: 601, ownerProcessStartMs: 6010, claimId: 'orphan-probe', authDir: orphanDirectory };
    const leaseB = broker.acquireLease(orphanOwner);
    broker.renewLease({
      ...orphanOwner,
      physicalDirKey: leaseB.physicalDirKey,
      leaseVersion: leaseB.leaseVersion,
      claim: { claimId: 'orphan-probe', phase: 'QUARANTINED', members: [] },
    });
    assert.equal(broker.reconcileLeases().reclaimed, 0);
    aliveProcesses.delete(601);
    assert.equal(broker.reconcileLeases().reclaimed, 0);

    // 3. Đối chứng âm: Claim QUARANTINED còn thành viên đang sống KHÔNG được thu hồi dù chủ chết và hết TTL.
    const guardedOwner = { projectId: 'project-c', ownerPid: 701, ownerProcessStartMs: 7010, claimId: 'live-member-probe', authDir: liveMemberDirectory };
    const leaseC = broker.acquireLease(guardedOwner);
    broker.renewLease({
      ...guardedOwner,
      physicalDirKey: leaseC.physicalDirKey,
      leaseVersion: leaseC.leaseVersion,
      claim: { claimId: 'live-member-probe', phase: 'QUARANTINED', members: [{ pid: 702, startTimeMs: 7020 }] },
    });
    aliveProcesses.delete(701);

    clockMilliseconds = Date.parse(leaseB.expiresAtUtc) + 1000;
    const reconciled = broker.reconcileLeases();
    assert.equal(reconciled.reclaimed, 1);
    const freshLeaseB = broker.acquireLease({
      projectId: 'project-b-new', ownerPid: 602, ownerProcessStartMs: 6020, claimId: 'fresh-claim', authDir: orphanDirectory,
    });
    assert.equal(freshLeaseB.ownerPid, 602);
    assert.throws(() => broker.acquireLease({
      projectId: 'project-c-new', ownerPid: 602, ownerProcessStartMs: 6020, claimId: 'blocked-claim', authDir: liveMemberDirectory,
    }), { code: 'ERR_PROFILE_LEASE_BUSY' });
  } finally {
    broker.close();
  }
});

test('OL-2026-12-04-A14 · Antigravity giữ quyền model đủ 15 phút sau khi cache quota 60 giây hết hạn, vẫn khóa fail-closed khi quá 15 phút và tự hydrate khi watchdog chạy', async (testContext) => {
  const directory = makeFixture(testContext);
  const usageFixtureScript = filePath.join(directory, 'agy-usage-fixture.mjs');
  const futureResetUtc = new Date(observedMilliseconds + 3_600_000).toISOString();
  fileSystem.writeFileSync(usageFixtureScript, `
    console.log(JSON.stringify({
      command: {
        data: {
          groups: [
            {
              description: 'Models: Gemini 4 Neon, Gemini 4 Hydrogen',
              quotas: [
                { id: 'gemini-5h', remaining_fraction: 0.9, reset_time: ${JSON.stringify(futureResetUtc)} },
                { id: 'gemini-weekly', remaining_fraction: 0.8, reset_time: ${JSON.stringify(futureResetUtc)} },
              ],
            },
          ],
        },
      },
    }));
  `);
  let clockMilliseconds = observedMilliseconds;
  const usageSnapshot = await probeAgyUsageLive({
    authDir: directory,
    policy,
    executable: process.execPath,
    executableArgs: [usageFixtureScript],
    now: () => clockMilliseconds,
  });
  assert.equal(usageSnapshot.probeStatus, 'LIVE');
  assert.equal(Date.parse(usageSnapshot.validUntilUtc), observedMilliseconds + 60_000);
  assert.equal(Date.parse(usageSnapshot.entitlementGroups.validUntilUtc), observedMilliseconds + 900_000);

  const initialSnapshot = buildCapabilitySnapshotV2({
    profileId: 'antigravity-wsl-pro',
    provider: 'antigravity',
    transportKind: 'windows_subsystem_linux',
    catalogModels,
    entitlementGroups: usageSnapshot.entitlementGroups,
    observedAtMilliseconds: observedMilliseconds,
  });

  // Sau 2 phút (quá cache quota 60s nhưng trong hạn capability 15 phút): model có quyền vẫn AVAILABLE, model không có quyền vẫn khóa.
  const twoMinutesLater = observedMilliseconds + 120_000;
  const hydratedAtTwoMinutes = hydrateAntigravitySnapshotEntitlement(
    initialSnapshot,
    usageSnapshot.entitlementGroups,
    'antigravity-wsl-pro',
    { nowUtcMs: twoMinutesLater, usageSnapshot },
  );
  assert.equal(hydratedAtTwoMinutes.entitlement.status, 'VERIFIED');
  const choicesAtTwoMinutes = new Map(projectProfileModelChoices({
    profile: {
      profileId: 'antigravity-wsl-pro',
      provider: 'antigravity',
      workspaceType: 'PERSONAL',
      capabilities: hydratedAtTwoMinutes,
      usageSnapshot,
    },
    policy,
    nowUtcMs: twoMinutesLater,
  }).map((choice) => [choice.modelId, choice]));
  assert.equal(choicesAtTwoMinutes.get(neon.modelId).status, 'AVAILABLE');
  assert.equal(choicesAtTwoMinutes.get(hydrogen.modelId).status, 'AVAILABLE');
  assert.equal(choicesAtTwoMinutes.get(carbon.modelId).status, 'ENTITLEMENT_UNVERIFIED');

  // Sau 15 phút + 1 giây: bắt buộc fail-closed ENTITLEMENT_SNAPSHOT_EXPIRED.
  const pastFifteenMinutes = observedMilliseconds + 901_000;
  const expiredAtFifteenMinutes = hydrateAntigravitySnapshotEntitlement(
    initialSnapshot,
    usageSnapshot.entitlementGroups,
    'antigravity-wsl-pro',
    { nowUtcMs: pastFifteenMinutes, usageSnapshot },
  );
  assert.equal(expiredAtFifteenMinutes.entitlement.status, 'UNVERIFIED');
  assert.equal(expiredAtFifteenMinutes.entitlement.reasonCode, 'ENTITLEMENT_SNAPSHOT_EXPIRED');

  // Đối chứng âm legacy fixture: entitlementGroups không có validUntilUtc và usageSnapshot đã quá hạn 60s vẫn bị từ chối fail-closed.
  const legacyUsageSnapshot = {
    ...usageSnapshot,
    entitlementGroups: {
      source: 'AGY_USAGE_GROUPS',
      status: 'VERIFIED',
      verifiedGroupDescriptions: usageSnapshot.entitlementGroups.verifiedGroupDescriptions,
      normalizedModelLabels: usageSnapshot.entitlementGroups.normalizedModelLabels,
    },
  };
  const expiredLegacy = hydrateAntigravitySnapshotEntitlement(
    initialSnapshot,
    legacyUsageSnapshot.entitlementGroups,
    'antigravity-wsl-pro',
    { nowUtcMs: twoMinutesLater, usageSnapshot: legacyUsageSnapshot },
  );
  assert.equal(expiredLegacy.entitlement.status, 'UNVERIFIED');
  assert.equal(expiredLegacy.entitlement.reasonCode, 'ENTITLEMENT_SNAPSHOT_EXPIRED');

  // Watchdog chạy probe LIVE mới tự hydrate capabilities_json trong SQLite khi catalog còn hạn.
  const modelsFixtureScript = filePath.join(directory, 'agy-models-fixture.mjs');
  fileSystem.writeFileSync(modelsFixtureScript, `
    console.log([
      'gemini-4-hydrogen-high\\tGemini 4 Hydrogen (High)',
      'gemini-4-neon-high\\tGemini 4 Neon (High)',
      'gemini-4-carbon-high\\tGemini 4 Carbon (High)',
    ].join('\\n'));
  `);
  const databaseHandle = openHarnessDatabase({ dataDir: directory });
  let shouldReturnLiveUsage = false;
  const service = createGlobalAccountPoolService({
    database: databaseHandle.db,
    policy,
    now: () => clockMilliseconds,
    acquireProbeLease: () => () => {},
    probeProfileUsage: async () => ({
      usage: shouldReturnLiveUsage
        ? usageSnapshot
        : { probeStatus: 'UNKNOWN', quotaState: 'UNKNOWN', reason: 'TIMEOUT', windows: { '5h': null, '7d': null }, buckets: [] },
    }),
  });
  try {
    addProfile(databaseHandle.db, directory, {
      identifier: 'antigravity-windows-local',
      provider: 'antigravity',
      projectIdentifier: 'global-account-pool',
      workspaceType: 'PERSONAL',
    });
    await service.refreshProfileCapabilities('antigravity-windows-local', {
      executableOverride: process.execPath,
      executableArgs: [modelsFixtureScript],
    });
    const beforeWatchdog = JSON.parse(databaseHandle.db.prepare('SELECT capabilities_json FROM account_profiles WHERE profile_id = ?')
      .get('antigravity-windows-local').capabilities_json);
    assert.equal(beforeWatchdog.entitlement.status, 'UNVERIFIED');
    shouldReturnLiveUsage = true;
    clockMilliseconds = observedMilliseconds + 10_000;
    const fresherUsageSnapshot = {
      ...usageSnapshot,
      observedAtUtc: new Date(clockMilliseconds).toISOString(),
      validUntilUtc: new Date(clockMilliseconds + 60_000).toISOString(),
      entitlementGroups: {
        ...usageSnapshot.entitlementGroups,
        entitlementObservedAtUtc: new Date(clockMilliseconds).toISOString(),
        validUntilUtc: new Date(clockMilliseconds + 900_000).toISOString(),
      },
    };
    Object.assign(usageSnapshot, fresherUsageSnapshot);
    await service.watchdog.triggerManualRefresh('antigravity-windows-local', { force: true });
    const persisted = JSON.parse(databaseHandle.db.prepare('SELECT capabilities_json FROM account_profiles WHERE profile_id = ?')
      .get('antigravity-windows-local').capabilities_json);
    assert.equal(persisted.entitlement.status, 'VERIFIED');
    assert.deepEqual(persisted.entitlement.verifiedModelIdentifiers.sort(), [hydrogen.modelId, neon.modelId]);
  } finally {
    await service.close();
    databaseHandle.close();
  }
});
