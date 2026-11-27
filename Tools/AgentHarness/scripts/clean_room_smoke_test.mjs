import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { packageWindowsPortable } from './package_windows.mjs';

function verifyManifest(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'RELEASE_MANIFEST.json'), 'utf8'));
  const files = [];
  function visit(relativeDir) {
    for (const entry of fs.readdirSync(path.join(directory, relativeDir), { withFileTypes: true })) {
      const relativePath = path.posix.join(relativeDir, entry.name);
      if (relativePath === 'RELEASE_MANIFEST.json' || relativePath === 'data') continue;
      if (entry.isDirectory()) {
        visit(relativePath);
      } else {
        assert.ok(entry.isFile(), `Expected a regular package file at ${relativePath}`);
        const bytes = fs.readFileSync(path.join(directory, relativePath));
        files.push({ path: relativePath, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
    }
  }
  visit('');
  files.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  const records = files.map((file) => file.path + '\n' + file.sha256 + '\n').join('');
  const packageSha256 = createHash('sha256').update(records).digest('hex');
  assert.equal(manifest.appName, 'AgentHarness-Windows-Portable');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.releaseStage, 'CANDIDATE_PRE_CTO');
  assert.equal(manifest.ticketId, 'TASK-2026-1126-HARNESS-M2');
  assert.equal(manifest.candidateRevision, 'HEAD');
  assert.deepEqual(manifest.ctoApprovals, []);
  assert.equal(manifest.fileCount, files.length);
  assert.deepEqual(manifest.files, files);
  assert.equal(manifest.packageSha256, packageSha256);
  for (const file of ['Start-AgentHarness.cmd', 'Launch-AgentHarness-GUI.vbs', 'src/server.mjs']) {
    assert.ok(files.some((entry) => entry.path === file), `Missing ${file}`);
  }
  return manifest;
}

function removeTempDir(directory) {
  if (!directory) return;
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  assert.ok(!fs.existsSync(directory), `Temporary directory still exists at ${directory}`);
}

export async function runCleanRoomSmokeTest() {
  let cleanAppDir;
  let cleanDataDir;
  let app;
  let baseUrl;
  let token;

  async function start(createHarnessServer) {
    app = createHarnessServer({ repoRoot: cleanAppDir, dataDir: cleanDataDir });
    const listening = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await listening;
    baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  }

  async function request(endpoint, { body, status = 200, method = body === undefined ? 'GET' : 'POST' } = {}) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(baseUrl + endpoint, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${endpoint} returned ${JSON.stringify(result)}`);
    assert.equal(result.ok, status < 400);
    return result;
  }

  try {
    cleanAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'Agent Harness App-'));
    cleanDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'Agent Harness Data-'));
    packageWindowsPortable({ outDir: cleanAppDir });
    const manifest = verifyManifest(cleanAppDir);
    assert.ok(!fs.existsSync(path.join(cleanAppDir, '.agents')));
    const serverUrl = pathToFileURL(path.join(cleanAppDir, 'src', 'server.mjs'));
    const { createHarnessServer } = await import(serverUrl.href);
    await start(createHarnessServer);

    const generatedSecret = fs.readFileSync(path.join(cleanDataDir, 'owner_local_secret.key'), 'utf8').trim();
    assert.ok(generatedSecret.length >= 16);
    const login = await request('/api/auth/login', { body: { username: 'owner', password: generatedSecret } });
    token = login.token;
    assert.ok(token);
    assert.equal(login.activeSlotId, 'acc1-business');
    const { task } = await request('/api/tasks', { status: 201, body: {
      clientRequestId: 'clean-room-smoke-task', title: 'Kiểm thử phát hành Windows Portable',
      prompt: 'Kiểm tra hợp đồng UI và API cho dữ liệu điểm.', taskType: 'CROSS_DOMAIN_UI_API',
    } });
    assert.deepEqual(task.requiredCtoDomains, ['ui', 'backend']);
    const { taskId } = task;
    const { grant } = await request('/api/grants/approve', { body: {
      taskId, ownerApprovalOlId: 'OL-CLEAN-ROOM', slots: task.recommendedSlots,
    } });
    assert.equal(grant.taskId, taskId);
    const laneId = 'lane-clean-room';
    const { lane: revA } = await request('/api/lanes/dispatch', { status: 201, body: { taskId, laneId } });
    const { message: question } = await request('/api/mailbox/send', { status: 201, body: {
      taskId, laneId, fromActor: 'LEAD_UI', toActor: 'LEAD_BACKEND',
      candidateRevision: revA.candidateRevision, body: 'API biểu diễn điểm chưa nhập như thế nào?',
    } });
    const findingPayload = { studentId: 'SV01', scoreZero: 0, scoreUnset: null, note: '' };
    const { message: finding } = await request('/api/mailbox/send', { status: 201, body: {
      taskId, laneId, replyTo: question.msgId, msgType: 'FINDING', fromActor: 'TESTER', toActor: 'EXECUTOR',
      candidateRevision: revA.candidateRevision, body: 'F-01', dataPayload: findingPayload,
    } });
    assert.equal(finding.replyTo, question.msgId);
    assert.deepEqual(finding.dataPayload, findingPayload);
    const { lane: revB } = await request('/api/lanes/mutate-diff', { body: {
      laneId, newDiffSummary: 'Revision B preserves zero and null', actorSlotId: 'acc1-business',
    } });
    const candidateRevision = revB.candidateRevision;
    assert.notEqual(candidateRevision, revA.candidateRevision);
    const ctoUi = { laneId, role: 'CTO', actorId: 'cto-ui-smoke', domain: 'ui', candidateRevision, decision: 'APPROVE' };
    const earlyCto = await request('/api/verdicts', { status: 409, body: ctoUi });
    assert.equal(earlyCto.error, 'ERR_QA_PASS_REQUIRED_BEFORE_CTO');
    await request('/api/verdicts', { status: 201, body: {
      laneId, role: 'QA', actorId: 'qa-clean-room', candidateRevision, decision: 'PASS',
    } });
    await request('/api/verdicts', { status: 201, body: ctoUi });
    await request('/api/verdicts', { status: 201, body: { ...ctoUi, domain: 'backend', actorId: 'cto-backend-smoke' } });
    const { integratedReceipt } = await request('/api/lanes/integrate', { body: { laneId, expectedRevision: candidateRevision } });
    assert.ok(integratedReceipt.receiptId);
    assert.equal(integratedReceipt.revision, candidateRevision);
    assert.deepEqual(integratedReceipt.ctoApprovals.map(({ domain }) => domain), ['ui', 'backend']);

    const openLaneId = 'lane-clean-room-continuation';
    const { lane: openLane } = await request('/api/lanes/dispatch', { status: 201, body: { taskId, laneId: openLaneId } });
    const failover = await request('/api/agent/simulate-429', { body: { laneId: openLaneId } });
    assert.equal(failover.activeWorkspace, 'PERSONAL');
    assert.equal(failover.activeSlotId, 'acc1-personal');
    assert.deepEqual(failover.continuationBundle, {
      reason: '429_AUTO_FAILOVER', fromSlotId: 'acc1-business', toSlotId: 'acc1-personal',
      preservedRevision: openLane.candidateRevision, authorLineage: ['acc1-business', 'acc1-personal'],
    });
    const usage = await request('/api/usage');
    for (const platform of ['antigravity', 'codex']) {
      assert.equal(usage[platform].iconId, `icon-${platform}`);
      assert.match(usage[platform].iconSvg, new RegExp(`<svg\\b[^>]*data-testid="icon-${platform}"`));
    }
    assert.equal(usage.codex.workspaces.find((slot) => slot.slotId === 'acc1-business').usedPct, 100);
    const reconciled = await request('/api/agent/reconcile', { body: {} });
    assert.equal(reconciled.source, 'STANDALONE_SQLITE_RECONCILE');
    assert.ok(reconciled.reconciledLanes.some((lane) => lane.laneId === laneId));
    const denied = await request('/api/agent/test-grant', { status: 403, body: {} });
    assert.equal(denied.decision, 'DENIED');
    assert.equal(denied.cliStderrCode, 'ERR_INVARIANT_RESEARCHER');
    const beforeRestart = await request('/api/state');

    await app.close();
    app = null;
    for (const suffix of ['-wal', '-shm']) {
      assert.ok(!fs.existsSync(path.join(cleanDataDir, 'harness_state.db' + suffix)));
    }
    await start(createHarnessServer);
    const restored = await request('/api/state');
    assert.deepEqual(restored, beforeRestart);
    assert.equal(restored.session.activeSlotId, 'acc1-personal');
    assert.equal(restored.tasks.find((item) => item.taskId === taskId).status, 'INTEGRATED');
    assert.deepEqual(restored.lanes.find((lane) => lane.laneId === laneId).integratedReceipt, integratedReceipt);
    assert.deepEqual(restored.messages.find((message) => message.msgId === finding.msgId).dataPayload, findingPayload);
    await request('/api/auth/logout', { body: {} });
    const unauthorized = await request('/api/state', { status: 401 });
    assert.equal(unauthorized.error, 'UNAUTHORIZED');
    return { ok: true, manifestVerified: true, cleanRoomE2ePassed: true, packageSha256: manifest.packageSha256 };
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        removeTempDir(cleanDataDir);
      } finally {
        removeTempDir(cleanAppDir);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runCleanRoomSmokeTest(), null, 2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
