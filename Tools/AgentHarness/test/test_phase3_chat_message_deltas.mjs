/** Kiểm migration, số byte thực ghi và khả năng khôi phục journal chat qua HTTP/SSE loopback. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate as yieldToNetwork } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHttpHarnessServer } from '../src/controllers/hypertext_transfer_protocol_controller.mjs';
import { createIsolatedLaneWorkspace, hashProjectRoot } from '../src/core/workspace_isolation.mjs';
import { openHarnessDatabase, withImmediateTransaction } from '../src/models/harness_database.mjs';
import { appendChatMessageDelta } from '../src/models/orchestration/chat_message_deltas.mjs';
import { createChatStreamRunner } from '../src/models/orchestration/chat_stream_runner.mjs';
import { isChatDeltaEvent, isChatHistorySnapshot, isChatMessageEvent,
  isChatRunEvent } from '../frontend/src/contracts/chat_events.ts';

const TIMESTAMP = '2026-12-02T07:00:00.000Z';
const DIGEST = 'a'.repeat(64);
const POLICY_PATH = fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url));
const FINAL_STATUSES = new Set(['COMPLETED', 'STOPPED', 'PAUSED_QUOTA', 'STOP_UNVERIFIED', 'INTERRUPTED', 'FAILED']);

/** Tạo vùng đĩa tạm riêng cho một ca hoặc một nhánh phép đo rồi dọn khi ca kết thúc. */
function createFixtureDirectory(testContext) {
  const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-chat-delta-'));
  testContext.after(() => fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

/** Ghi một chat run trực tiếp cho fixture v27 và cho tình huống chết sau commit, trước publish. */
function insertFixtureRun(database, { runId, projectId, taskId, status }) {
  database.prepare(`
    INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(runId, projectId, taskId, taskId, runId, DIGEST, status, TIMESTAMP, TIMESTAMP);
}

/** Tạo task tối thiểu cho bảng conversation, dùng ở ca SQLite không qua HTTP. */
function insertFixtureTask(database, taskId) {
  database.prepare(`
    INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
      recommended_slots_json, required_cto_domains_json, created_at)
    VALUES (?, ?, ?, 'Fixture', 'Fixture', 'UI_ONLY', 'CREATED', '[]', '[]', ?)
  `).run(taskId, taskId, DIGEST, TIMESTAMP);
}

test('S31-AC-03 · v27 có chat, attachment và retirement lên v30 sau backup hợp lệ', (testContext) => {
  const directory = createFixtureDirectory(testContext);
  const initial = openHarnessDatabase({ dataDir: directory });
  assert.equal(initial.db.prepare('PRAGMA user_version').get().user_version, 30);
  assert.equal(initial.migrationBackup, null);
  initial.close();
  const databasePath = filePath.join(directory, 'harness_state.db');
  const legacy = new DatabaseSync(databasePath);
  try {
    insertFixtureTask(legacy, 'task-a');
    insertFixtureRun(legacy, { runId: 'run-a', projectId: 'project-a', taskId: 'task-a', status: 'COMPLETED' });
    legacy.exec(`
      DROP TABLE chat_message_deltas;
      PRAGMA user_version = 27;
      INSERT INTO chat_messages VALUES ('message-a', 'project-a', 'task-a', 'task-a', 'run-a', 0,
        'ASSISTANT', 'Nội dung v27', '${TIMESTAMP}');
      INSERT INTO chat_conversations VALUES ('project-a', 'task-a', 'task-a', 3, '${TIMESTAMP}');
      INSERT INTO chat_message_retirements VALUES ('message-a', 'project-a', 'task-a', 'task-a', 'rewind-a', '${TIMESTAMP}');
    `);
    legacy.prepare(`
      INSERT INTO chat_attachments VALUES ('attachment-a', 'project-a', 'task-a', 'message-a',
        'attachment-a.png', 'image/png', 8, ?, ?)
    `).run(DIGEST, TIMESTAMP);
  } finally {
    legacy.close();
  }

  const backupDirectory = filePath.join(directory, 'backups');
  fileSystem.writeFileSync(backupDirectory, 'fixture blocks creation of the backup directory');
  assert.throws(() => openHarnessDatabase({ dataDir: directory }));
  const failed = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(failed.prepare('PRAGMA user_version').get().user_version, 27);
    assert.equal(failed.prepare("SELECT name FROM sqlite_master WHERE name = 'chat_message_deltas'").get(), undefined);
    assert.equal(failed.prepare('SELECT body_text FROM chat_messages').get().body_text, 'Nội dung v27');
  } finally {
    failed.close();
  }
  fileSystem.unlinkSync(backupDirectory);

  const migrated = openHarnessDatabase({ dataDir: directory });
  try {
    const backup = migrated.migrationBackup;
    assert.equal(backup.integrityOk, true);
    assert.equal(backup.sha256, createHash('sha256').update(fileSystem.readFileSync(backup.backupPath)).digest('hex'));
    const verified = new DatabaseSync(backup.backupPath, { readOnly: true });
    try {
      assert.equal(verified.prepare('PRAGMA user_version').get().user_version, 27);
      assert.equal(verified.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      verified.close();
    }
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 30);
    assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.throws(() => migrated.db.prepare(`
      INSERT INTO chat_message_deltas VALUES ('message-a', 'foreign-project', 'task-a', 1, 0, 'fixture', ?)
    `).run(TIMESTAMP), /FOREIGN KEY/u);
  } finally {
    migrated.close();
  }
  const reopened = openHarnessDatabase({ dataDir: directory });
  try {
    assert.equal(reopened.migrationBackup, null);
    assert.equal(reopened.db.prepare('SELECT body_text FROM chat_messages').get().body_text, 'Nội dung v27');
    assert.equal(reopened.db.prepare('SELECT message_id FROM chat_attachments').get().message_id, 'message-a');
    assert.equal(reopened.db.prepare('SELECT message_id FROM chat_message_retirements').get().message_id, 'message-a');
  } finally {
    reopened.close();
  }
  const future = new DatabaseSync(databasePath);
  future.exec('PRAGMA user_version = 31');
  future.close();
  const futureBytes = fileSystem.readFileSync(databasePath);
  assert.throws(() => openHarnessDatabase({ dataDir: directory }), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
  assert.deepEqual(fileSystem.readFileSync(databasePath), futureBytes);
});

/** Dùng HTTP server production trên loopback và thay đúng executor provider bằng fixture. */
async function launchChatHarness(directory, chatExecutor) {
  const projectPath = filePath.join(directory, 'project');
  const authenticationDirectory = filePath.join(directory, 'credentials');
  const dataDirectory = filePath.join(directory, 'data');
  fileSystem.mkdirSync(projectPath, { recursive: true });
  fileSystem.mkdirSync(authenticationDirectory, { recursive: true });
  const password = 'phase3-fixture-owner';
  const application = createHttpHarnessServer({
    repoRoot: projectPath, dataDir: dataDirectory, expectedPassword: password,
    m32: {
      policyPath: POLICY_PATH, authRoots: [fileSystem.realpathSync.native(authenticationDirectory)],
      brokerDir: filePath.join(dataDirectory, 'broker'), chatExecutor,
      workspaceAllowlist: ['checkpoint.txt'],
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      probeProfileSnapshot: async () => ({
        provider: 'codex', probeStatus: 'UNKNOWN', reason: 'OFFLINE_FIXTURE', quotaState: 'UNKNOWN',
      }),
    },
  });
  const listening = once(application.server, 'listening');
  application.server.listen(0, '127.0.0.1');
  try {
    await listening;
    const baseUrl = 'http://127.0.0.1:' + application.server.address().port;
    const login = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password }), signal: AbortSignal.timeout(15_000),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    return { ...application, baseUrl, token, projectPath, authenticationDirectory,
      databasePath: filePath.join(dataDirectory, 'harness_state.db') };
  } catch (error) {
    await application.close();
    throw error;
  }
}

/** Gửi request JSON qua đúng tuyến HTTP và kiểm status trước khi dùng payload. */
async function requestChatJson(harness, endpoint, expectedStatus, body) {
  const response = await fetch(harness.baseUrl + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + harness.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(payload));
  return payload;
}

/** Mở project và tạo task. profile có thư mục auth riêng, mọi lượt chạy bằng executor fixture. */
async function registerChatScope(harness, name, projectPath = harness.projectPath, existingProfileId) {
  fileSystem.mkdirSync(projectPath, { recursive: true });
  await requestChatJson(harness, '/api/projects/open', 200, { projectPath });
  const projectId = hashProjectRoot(fileSystem.realpathSync.native(projectPath));
  const profileId = existingProfileId ?? 'delta-profile-' + name;
  if (!existingProfileId) {
    const profileDirectory = filePath.join(harness.authenticationDirectory, profileId);
    fileSystem.mkdirSync(profileDirectory);
    await requestChatJson(harness, '/api/account-profiles', 201, {
      projectId, profileId, provider: 'codex', workspaceType: 'BUSINESS', authDir: profileDirectory,
    });
  }
  const { task } = await requestChatJson(harness, '/api/tasks', 201, {
    projectPath, clientRequestId: 'delta-task-' + name, title: 'Chat fixture ' + name,
    prompt: 'Seed fixture ' + name, taskType: 'UI_ONLY',
  });
  return { projectId, taskId: task.taskId, profileId };
}

/** Đọc snapshot và chạy validator thật được giao cho frontend ở Sub-wave 3.1A. */
async function readHistory(harness, { projectId, taskId }) {
  const snapshot = await requestChatJson(harness, '/api/chat/history?' + new URLSearchParams({ projectId, taskId }), 200);
  assert.ok(isChatHistorySnapshot(snapshot), JSON.stringify(snapshot).slice(0, 400));
  return snapshot;
}

/** Ghi đúng envelope v27 và journal của lượt nguồn để API đọc được sau khi khởi động lại. */
function persistLegacyPause(harness, input, run, workspaceDirectory, threadId) {
  const { projectId, taskId, laneId } = input;
  const workspace = fileSystem.statSync(workspaceDirectory, { bigint: true });
  const workspaceIdentity = { device: String(workspace.dev), file: String(workspace.ino) };
  const binding = { projectId, taskId, runId: run.runId, laneId, mode: input.mode, workspaceIdentity };
  const dataDirectory = filePath.dirname(harness.databasePath);
  const journal = filePath.join(dataDirectory, 'projects', projectId, 'chat-rewind', taskId, run.runId);
  const relativePath = 'checkpoint.txt';
  const blobName = '000000.bin';
  const contents = Buffer.from('Đã ghi trước khi hết quota');
  const workspaceFile = filePath.join(workspaceDirectory, relativePath);
  fileSystem.writeFileSync(workspaceFile, contents);
  const postimage = fileSystem.statSync(workspaceFile, { bigint: true });
  const prepared = JSON.stringify({ version: 1, status: 'PREPARED', binding, files: [] });
  const preparedSha256 = createHash('sha256').update(prepared).digest('hex');
  const completed = JSON.stringify({ version: 1, status: 'READY', binding, preparedSha256, changes: [{
    relativePath, before: null, after: { device: String(postimage.dev), inode: String(postimage.ino),
      size: contents.length, sha256: createHash('sha256').update(contents).digest('hex'), blobName },
  }] });
  fileSystem.mkdirSync(filePath.join(journal, 'postimages'), { recursive: true });
  fileSystem.writeFileSync(filePath.join(journal, 'postimages', blobName), contents);
  fileSystem.writeFileSync(filePath.join(journal, 'prepared.json'), prepared);
  fileSystem.writeFileSync(filePath.join(journal, 'completed.json'), completed);
  const database = new DatabaseSync(harness.databasePath);
  try {
    const profileId = 'delta-profile-resume-target';
    const target = database.prepare('SELECT physical_dir_key FROM account_profiles WHERE project_id = ? AND profile_id = ?')
      .get(projectId, profileId);
    const candidates = [{ profileId, provider: 'codex', workspaceType: 'BUSINESS',
      physicalDirKeySha256: createHash('sha256').update(target.physical_dir_key).digest('hex') }];
    const savedInput = threadId === null ? '{' : JSON.stringify({ chatInput: input, providerCheckpoint: {
      provider: 'codex', threadId, completedFileChangePaths: [relativePath],
    } });
    database.prepare("UPDATE chat_runs SET status = 'PAUSED_QUOTA' WHERE run_id = ?").run(run.runId);
    database.prepare(`
      INSERT INTO chat_usage_waits (run_id, project_id, task_id, session_id, request_id, request_digest,
        requested_profile_id, profile_candidates_json, chat_input_json, user_message_id, assistant_message_id,
        assistant_sequence_number, next_check_at_utc, state, created_at, updated_at)
      SELECT run_id, project_id, task_id, session_id, request_id, body_digest, profile_reference, ?, ?, ?, ?,
        (SELECT sequence_number FROM chat_messages WHERE message_id = ?), ?, 'MID_RUN_PAUSED', ?, ?
      FROM chat_runs WHERE run_id = ?
    `).run(JSON.stringify(candidates), savedInput, run.userMessageId, run.assistantMessageId, run.assistantMessageId,
      TIMESTAMP, TIMESTAMP, TIMESTAMP, run.runId);
    database.prepare(`
      INSERT INTO chat_file_history VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, ?)
    `).run(run.runId, projectId, taskId, taskId, laneId, workspaceIdentity.device, workspaceIdentity.file,
      preparedSha256, createHash('sha256').update(completed).digest('hex'), TIMESTAMP, TIMESTAMP);
  } finally {
    database.close();
  }
}

test('F-01 · DB v27 nâng cấp, chỉ checkpoint Codex hợp lệ tiếp tục đúng một lượt', { timeout: 20_000 }, async (testContext) => {
  const directory = createFixtureDirectory(testContext);
  const resumed = Promise.withResolvers();
  const executeChat = async ({ sourceRunId, onOutput }) => {
    onOutput(sourceRunId ? 'Đã tiếp tục' : 'Đã lưu checkpoint');
    if (sourceRunId) resumed.resolve(sourceRunId);
    return {};
  };
  const initial = await launchChatHarness(directory, executeChat);
  let scope;
  let input;
  let valid;
  let invalid;
  let malformed;
  try {
    scope = await registerChatScope(initial, 'resume-source');
    await registerChatScope(initial, 'resume-target');
    const slot = { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
    const laneId = 'legacy-checkpoint-lane';
    await requestChatJson(initial, '/api/grants/approve', 200,
      { taskId: scope.taskId, ownerApprovalOlId: 'OL-2026-12-02-A17', slots: [slot] });
    await requestChatJson(initial, '/api/lanes/dispatch', 201, { ...slot, taskId: scope.taskId, laneId });
    const { laneDir: workspaceDirectory } = createIsolatedLaneWorkspace({
      dataDir: filePath.dirname(initial.databasePath), projectRoot: initial.projectPath, laneId, allowlist: ['checkpoint.txt'],
    });
    input = { ...scope, laneId, model: slot.model, effort: slot.effort, fast: false, mode: 'workspace_write',
      requestId: 'legacy-valid', text: 'Lượt dở từ v27' };
    valid = await requestChatJson(initial, '/api/chat/stream', 202, input);
    const invalidInput = { ...input, requestId: 'legacy-invalid', provider: 'codex' };
    invalid = await requestChatJson(initial, '/api/chat/stream', 202, invalidInput);
    const malformedInput = { ...input, requestId: 'legacy-malformed' };
    malformed = await requestChatJson(initial, '/api/chat/stream', 202, malformedInput);
    persistLegacyPause(initial, input, valid, workspaceDirectory, '14ab0ade-03ac-4c67-b36f-a2b5328e2266');
    persistLegacyPause(initial, invalidInput, invalid, workspaceDirectory, 'invalid-thread');
    persistLegacyPause(initial, malformedInput, malformed, workspaceDirectory, null);
  } finally {
    await initial.close();
  }
  const schemaFixture = new DatabaseSync(initial.databasePath);
  try {
    schemaFixture.exec(`
      DROP TABLE chat_message_deltas;
      ALTER TABLE chat_runs DROP COLUMN model;
      ALTER TABLE chat_runs DROP COLUMN effort;
      ALTER TABLE chat_runs DROP COLUMN provider;
      PRAGMA user_version = 27;
    `);
    assert.equal(schemaFixture.prepare('PRAGMA user_version').get().user_version, 27);
    assert.equal(schemaFixture.prepare("SELECT COUNT(*) AS total FROM pragma_table_info('chat_runs') WHERE name IN ('model', 'effort', 'provider')").get().total, 0);
  } finally {
    schemaFixture.close();
  }
  const upgraded = await launchChatHarness(directory, executeChat);
  try {
    await requestChatJson(upgraded, '/api/projects/open', 200, { projectPath: upgraded.projectPath });
    const metadata = { model: input.model, effort: input.effort, provider: 'codex' };
    const targetProfileId = 'delta-profile-resume-target';
    const resumeOptions = { laneId: input.laneId, targetProfileIds: [targetProfileId], fast: false };
    const migratedHistory = await readHistory(upgraded, scope);
    assert.deepEqual(migratedHistory.runs.find((run) => run.runId === valid.runId).resumeOptions, resumeOptions);
    const migrated = new DatabaseSync(upgraded.databasePath);
    try {
      assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 30);
      const readMetadata = migrated.prepare('SELECT model, effort, provider FROM chat_runs WHERE run_id = ?');
      assert.deepEqual({ ...readMetadata.get(valid.runId) }, metadata);
      const emptyMetadata = { model: null, effort: null, provider: null };
      assert.deepEqual({ ...readMetadata.get(invalid.runId) }, emptyMetadata);
      assert.deepEqual({ ...readMetadata.get(malformed.runId) }, emptyMetadata);
      // Mô phỏng cơ sở dữ liệu đã lên v28 trước bản sửa và vẫn còn cột trống.
      migrated.prepare("UPDATE chat_runs SET model = NULL, effort = '', provider = ' ' WHERE run_id = ?").run(valid.runId);
    } finally {
      migrated.close();
    }
    const history = await readHistory(upgraded, scope);
    const paused = history.runs.find((run) => run.runId === valid.runId);
    assert.deepEqual(paused.resumeOptions, resumeOptions);
    assert.deepEqual({ model: paused.model, effort: paused.effort, provider: paused.provider }, metadata);
    const resumeInput = { ...input, profileId: targetProfileId, requestId: 'resume-legacy', sourceRunId: valid.runId };
    // Kiểm cả payload JSON hỏng và checkpoint đọc được nhưng có thread không hợp lệ.
    for (const rejected of [invalid, malformed]) {
      assert.equal(history.runs.find((run) => run.runId === rejected.runId).resumeOptions, undefined);
      const refused = await requestChatJson(upgraded, '/api/chat/resume', 409, { ...resumeInput, sourceRunId: rejected.runId });
      assert.equal(refused.error, 'ERR_CHAT_HANDOFF_CHECKPOINT_UNAVAILABLE');
    }
    const accepted = await requestChatJson(upgraded, '/api/chat/resume', 202, resumeInput);
    assert.equal(await resumed.promise, valid.runId);
    const repeated = await requestChatJson(upgraded, '/api/chat/resume', 200, resumeInput);
    assert.equal(repeated.runId, accepted.runId);
    const final = await readHistory(upgraded, scope);
    const newRuns = final.runs.filter((run) => !history.runs.some((previous) => previous.runId === run.runId));
    assert.deepEqual(newRuns.map((run) => [run.runId, run.status]), [[accepted.runId, 'COMPLETED']]);
    assert.equal(final.messages.find((message) => message.messageId === accepted.assistantMessageId)?.text, 'Đã tiếp tục');
    assert.equal(final.runs.find((run) => run.runId === valid.runId).resumeOptions, undefined);
  } finally {
    await upgraded.close();
  }
});

/** Gửi chat qua route thật với lựa chọn policy xác định. */
function sendChat(harness, scope, requestId, text = 'Fixture prompt') {
  return requestChatJson(harness, '/api/chat/stream', 202, {
    ...scope, requestId, text, mode: 'plan_only', model: 'gpt-6.2-sol', effort: 'high', fast: false,
  });
}

/** Mở SSE bearer theo snapshot hoặc nhận cursor mặc định khi chưa có history. */
async function openChatFrames(harness, { projectId, taskId }, watermark) {
  const controller = new AbortController();
  const headers = { Authorization: 'Bearer ' + harness.token, Accept: 'text/event-stream' };
  if (watermark !== undefined) headers['Last-Event-ID'] = watermark;
  const endpoint = '/api/chat/events?' + new URLSearchParams({ projectId, taskId });
  const response = await fetch(harness.baseUrl + endpoint, { headers,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]) });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bufferedText = '';

  /** Trả một frame hoàn chỉnh, đếm cả id/event/data và dòng trống kết thúc trên đường truyền. */
  async function nextFrame() {
    // Một HTTP chunk có thể chứa nhiều frame hoặc cắt ở giữa UTF-8 của một frame.
    while (true) {
      const separator = bufferedText.indexOf('\n\n');
      if (separator < 0) {
        const { value, done } = await reader.read();
        if (done) return null;
        bufferedText += decoder.decode(value, { stream: true });
        continue;
      }
      const frame = bufferedText.slice(0, separator + 2);
      bufferedText = bufferedText.slice(separator + 2);
      if (frame.startsWith(':')) continue;
      const [identifierLine, typeLine, dataLine] = frame.split('\n');
      const type = typeLine.slice('event: '.length);
      const data = JSON.parse(dataLine.slice('data: '.length));
      if (type === 'chat-delta') assert.ok(isChatDeltaEvent(data), JSON.stringify(data).slice(0, 250));
      if (type === 'chat-message') assert.ok(isChatMessageEvent(data), JSON.stringify(data).slice(0, 250));
      if (type === 'chat-run') assert.ok(isChatRunEvent(data), JSON.stringify(data).slice(0, 250));
      return { cursor: identifierLine.slice('id: '.length), type, data, bytes: Buffer.byteLength(frame, 'utf8') };
    }
  }
  return { nextFrame, close: () => controller.abort() };
}

/** Đọc từ SSE đến đúng trạng thái cuối của run và giữ tất cả frame đã thấy để đối chiếu. */
async function collectThroughFinal(stream, runId) {
  const frames = [];
  // Khi lượt khác cùng task kết thúc, tiếp tục đọc đến khi đúng run đang chờ có chat-run cuối.
  while (true) {
    const frame = await stream.nextFrame();
    assert.ok(frame, 'SSE kết thúc trước trạng thái cuối');
    frames.push(frame);
    if (frame.type === 'chat-run' && frame.data.runId === runId && FINAL_STATUSES.has(frame.data.status)) return frames;
  }
}

/** Đếm tham số nội dung tại StatementSync.run và đặt cùng cấu hình WAL ở kết nối ghi production. */
function instrumentChatWrites(testContext) {
  const execute = DatabaseSync.prototype.exec;
  testContext.mock.method(DatabaseSync.prototype, 'exec', function (statement) {
    if (statement.includes('PRAGMA journal_mode = WAL')) {
      execute.call(this, 'PRAGMA page_size = 4096');
      execute.call(this, statement);
      execute.call(this, 'PRAGMA wal_autocheckpoint = 0');
      assert.equal(this.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint, 0);
      return;
    }
    return execute.call(this, statement);
  });
  const probe = new DatabaseSync(':memory:');
  const statementPrototype = Object.getPrototypeOf(probe.prepare('SELECT 1'));
  probe.close();
  const run = statementPrototype.run;
  const operations = [];
  testContext.mock.method(statementPrototype, 'run', function (...parameters) {
    const outcome = run.apply(this, parameters);
    const statement = this.sourceSQL.trim();
    if (!/^(?:INSERT INTO|UPDATE) chat_/u.test(statement)) return outcome;
    const delta = statement.startsWith('INSERT INTO chat_message_deltas');
    const finalBody = statement.startsWith('UPDATE chat_messages SET body_text');
    const userBody = statement.startsWith('INSERT INTO chat_messages') && statement.includes("'USER'");
    const text = delta ? parameters[5] : finalBody ? parameters[0] : userBody ? parameters[6] : '';
    operations.push({ delta, finalBody, bytes: Buffer.byteLength(text, 'utf8') });
    return outcome;
  });
  return operations;
}

/** Đo một lượt có số chunk cố định từ trước khi gửi cho đến chat-run cuối, dùng DB mới mỗi lần. */
async function measureStreamingRun(testContext, operations, chunkCount) {
  const directory = createFixtureDirectory(testContext);
  const chunk = 'x'.repeat(256);
  const harness = await launchChatHarness(directory, async ({ onOutput }) => {
    // Cho loopback đọc giữa các lần ghi để đo một subscriber theo kịp luồng.
    for (let index = 0; index < chunkCount; index++) {
      onOutput(chunk);
      await yieldToNetwork();
    }
    return { text: chunk.repeat(chunkCount) };
  });
  const connection = new DatabaseSync(harness.databasePath);
  let stream;
  try {
    const scope = await registerChatScope(harness, 'measurement');
    let historyRequests = 0;
    harness.server.prependListener('request', (request) => {
      if (request.method === 'GET' && request.url.startsWith('/api/chat/history?')) historyRequests++;
    });
    const snapshot = await readHistory(harness, scope);
    stream = await openChatFrames(harness, scope, snapshot.snapshotWatermark);
    assert.equal(connection.prepare('PRAGMA page_size').get().page_size, 4096);
    connection.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const walPath = harness.databasePath + '-wal';
    const initialWalBytes = fileSystem.statSync(walPath).size;
    assert.equal(initialWalBytes, 0);
    operations.length = 0;
    const accepted = await sendChat(harness, scope, 'request-measurement');
    const frames = await collectThroughFinal(stream, accepted.runId);
    const observedWalBytes = fileSystem.statSync(walPath).size;
    const recordedOperations = [...operations];
    const deltaFrames = frames.filter((frame) => frame.type === 'chat-delta');
    const assistantFrames = frames.filter((frame) => frame.type === 'chat-message' && frame.data.role === 'ASSISTANT');
    assert.equal(historyRequests, 1);
    assert.equal(deltaFrames.length, chunkCount);
    assert.equal(assistantFrames.length, 1);
    assert.equal(assistantFrames[0].data.text, chunk.repeat(chunkCount));
    const runFrames = frames.filter((frame) => frame.type === 'chat-run' && frame.data.runId === accepted.runId);
    assert.deepEqual(runFrames.map(({ data }) => data.status), ['PENDING', 'RUNNING', 'COMPLETED']);
    assert.ok(accepted.model && accepted.effort && accepted.provider);
    for (const { data } of runFrames) {
      assert.deepEqual([data.model, data.effort, data.provider], [accepted.model, accepted.effort, accepted.provider]);
    }
    // So từng sequence, offset và phần văn bản để phát hiện frame thiếu hoặc bị lặp.
    for (const [index, frame] of deltaFrames.entries()) {
      assert.equal(frame.data.sequence, index + 1);
      assert.equal(frame.data.offset, index * chunk.length);
      assert.equal(frame.data.deltaText, chunk);
      assert.equal(frame.data.messageId, accepted.assistantMessageId);
    }
    assert.equal(recordedOperations.filter((operation) => operation.delta).length, chunkCount);
    assert.equal(recordedOperations.filter((operation) => operation.finalBody).length, 1);
    const journal = connection.prepare(`
      SELECT COUNT(*) AS count, SUM(length(CAST(delta_text AS BLOB))) AS bytes
      FROM chat_message_deltas WHERE message_id = ?
    `).get(accepted.assistantMessageId);
    assert.equal(journal.count, chunkCount);
    assert.equal(journal.bytes, chunkCount * 256);
    assert.equal(connection.prepare('SELECT body_text FROM chat_messages WHERE message_id = ?')
      .get(accepted.assistantMessageId).body_text, chunk.repeat(chunkCount));
    assert.equal((observedWalBytes - 32) % (4096 + 24), 0);
    return { chunkCount, sseBytes: frames.reduce((total, frame) => total + frame.bytes, 0),
      sqliteBytes: recordedOperations.reduce((total, operation) => total + operation.bytes, 0),
      walBytes: observedWalBytes - initialWalBytes, sqlWrites: recordedOperations.length,
      journalBytes: journal.bytes, historyRequestsDuringRun: historyRequests - 1 };
  } finally {
    stream?.close();
    connection.close();
    await harness.close();
  }
}

test('S31-AC-04 · 256 và 512 chunk tăng gần tuyến tính qua runner, SQLite và HTTP/SSE', { timeout: 45_000 }, async (testContext) => {
  const operations = instrumentChatWrites(testContext);
  const smaller = await measureStreamingRun(testContext, operations, 256);
  const larger = await measureStreamingRun(testContext, operations, 512);
  const ratios = { sse: larger.sseBytes / smaller.sseBytes,
    sqlite: larger.sqliteBytes / smaller.sqliteBytes, wal: larger.walBytes / smaller.walBytes };
  testContext.diagnostic(JSON.stringify({ pageSize: 4096, autoCheckpoint: 0, smaller, larger, ratios }));
  assert.ok(ratios.sse <= 2.3);
  assert.ok(ratios.sqlite <= 2.3);
  assert.ok(ratios.wal <= 2.5);
  assert.equal(smaller.historyRequestsDuringRun + larger.historyRequestsDuringRun, 0);
});

test('S31-AC-04/05 · tin lớn có final gọn, chia Unicode an toàn và hết ring yêu cầu history', { timeout: 40_000 }, async (testContext) => {
  const directory = createFixtureDirectory(testContext);
  const chunk = 'x'.repeat(64 * 1024 - 1) + '👋\r\ne\u0301  ';
  const chunkCount = 36;
  const expectedText = chunk.repeat(chunkCount);
  const harness = await launchChatHarness(directory, async ({ onOutput }) => {
    // Mỗi lần ghi vượt ngân sách một delta và cả lượt vượt cửa sổ replay 2 MiB của SSE.
    for (let index = 0; index < chunkCount; index++) {
      onOutput(chunk);
      await yieldToNetwork();
    }
  });
  const streams = [];
  try {
    const scope = await registerChatScope(harness, 'large');
    const initial = await readHistory(harness, scope);
    const stream = await openChatFrames(harness, scope, initial.snapshotWatermark);
    streams.push(stream);
    const accepted = await sendChat(harness, scope, 'large-message');
    const frames = await collectThroughFinal(stream, accepted.runId);
    const deltas = frames.filter((frame) => frame.type === 'chat-delta').map((frame) => frame.data);
    assert.equal(deltas.length, chunkCount * 2);
    assert.ok(deltas.every((delta) => delta.deltaText.isWellFormed() &&
      Buffer.byteLength(delta.deltaText, 'utf8') <= 64 * 1024));
    assert.equal(deltas.map((delta) => delta.deltaText).join(''), expectedText);
    const finals = frames.filter((frame) => frame.type === 'chat-message' && frame.data.role === 'ASSISTANT');
    assert.equal(finals.length, 1);
    assert.ok(frames.every((frame) => frame.bytes < 512 * 1024));
    assert.deepEqual(finals[0].data, {
      taskId: scope.taskId, runId: accepted.runId, messageId: accepted.assistantMessageId,
      sequenceNumber: 1, role: 'ASSISTANT', status: 'COMPLETED', text: '', requiresHistory: true,
    });
    const expired = await openChatFrames(harness, scope, initial.snapshotWatermark);
    streams.push(expired);
    assert.equal((await expired.nextFrame()).type, 'resync-required');
    const snapshot = await readHistory(harness, scope);
    const messages = snapshot.messages.filter((message) => message.role === 'ASSISTANT');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].text, expectedText);
    assert.deepEqual(Buffer.from(messages[0].text, 'utf8'), Buffer.from(expectedText, 'utf8'));
    assert.equal(messages[0].lastDeltaSequence, deltas.length);
    assert.equal(messages[0].nextOffset, expectedText.length);
  } finally {
    for (const stream of streams) stream.close();
    await harness.close();
  }
});

/** Mô phỏng quyết định áp delta ở client fixture để kiểm chuỗi, replay và gap trên hợp đồng mạng. */
function applyFixtureDelta(message, delta) {
  if (delta.runId !== message.runId || delta.messageId !== message.messageId ||
    delta.taskId !== message.taskId || delta.sessionId !== message.taskId) return false;
  if (delta.sequence <= message.lastDeltaSequence) return true;
  if (delta.sequence !== message.lastDeltaSequence + 1 || delta.offset !== message.nextOffset) return false;
  message.text += delta.deltaText;
  message.lastDeltaSequence = delta.sequence;
  message.nextOffset += delta.deltaText.length;
  return true;
}

test('S31-AC-05 · snapshot giữa lượt, catch-up, replay trùng, gap, cancel, thu hồi và cô lập task/project',
  { timeout: 40_000 }, async (testContext) => {
    const directory = createFixtureDirectory(testContext);
    const continueOutput = Promise.withResolvers();
    const remainingOutputWritten = Promise.withResolvers();
    const leadingText = ' \tChào ';
    const expectedText = leadingText + '👋\r\ne\u0301 \u0000  ';
    const harness = await launchChatHarness(directory, async ({ text, onOutput, signal }) => {
      if (text !== 'Unicode fixture') return 'Reply to ' + text;
      onOutput(leadingText + '\uD83D');
      await continueOutput.promise;
      if (signal.aborted) return;
      onOutput('\uDC4B\r');
      onOutput('');
      onOutput('\ne\u0301 \u0000  ');
      remainingOutputWritten.resolve();
      await once(signal, 'abort');
      throw new Error('Fixture stopped');
    });
    const connection = new DatabaseSync(harness.databasePath);
    const streams = [];
    try {
      const primary = await registerChatScope(harness, 'primary');
      const sibling = await registerChatScope(harness, 'sibling', harness.projectPath, primary.profileId);
      const other = await registerChatScope(harness, 'other', filePath.join(directory, 'other-project'));
      const initial = await readHistory(harness, primary);
      const primaryStream = await openChatFrames(harness, primary, initial.snapshotWatermark);
      streams.push(primaryStream);
      const accepted = await sendChat(harness, primary, 'unicode-main', 'Unicode fixture');
      const selection = { model: 'gpt-6.2-sol', effort: 'high', provider: 'codex' };
      assert.deepEqual({ model: accepted.model, effort: accepted.effort, provider: accepted.provider }, selection);
      // Chờ delta đầu trên dây trước khi lấy snapshot, khi run vẫn đợi phần Unicode kế tiếp.
      let firstDelta;
      while (!firstDelta) {
        const frame = await primaryStream.nextFrame();
        assert.ok(frame);
        if (frame.type === 'chat-delta') firstDelta = frame.data;
      }
      assert.equal(firstDelta.deltaText, leadingText);
      assert.equal(connection.prepare('SELECT body_text FROM chat_messages WHERE message_id = ?')
        .get(accepted.assistantMessageId).body_text, '');
      const inProgress = await readHistory(harness, primary);
      const running = inProgress.runs.find((run) => run.runId === accepted.runId);
      assert.equal(running.status, 'RUNNING');
      assert.deepEqual({ model: running.model, effort: running.effort, provider: running.provider }, selection);
      const partial = inProgress.messages.find((message) => message.messageId === accepted.assistantMessageId);
      assert.equal(partial.runId, accepted.runId);
      assert.equal(partial.text, leadingText);
      assert.equal(partial.lastDeltaSequence, 1);
      assert.equal(partial.nextOffset, leadingText.length);

      const siblingStream = await openChatFrames(harness, sibling);
      streams.push(siblingStream);
      const siblingRun = await sendChat(harness, sibling, 'sibling-run', 'sibling only');
      const siblingFrames = await collectThroughFinal(siblingStream, siblingRun.runId);
      assert.deepEqual(siblingFrames.filter((frame) => frame.type === 'chat-delta')
        .map((frame) => [frame.data.taskId, frame.data.deltaText]), [[sibling.taskId, 'Reply to sibling only']]);
      const otherStream = await openChatFrames(harness, other);
      streams.push(otherStream);
      const otherRun = await sendChat(harness, other, 'other-run', 'other project only');
      const otherFrames = await collectThroughFinal(otherStream, otherRun.runId);
      assert.deepEqual(otherFrames.filter((frame) => frame.type === 'chat-delta')
        .map((frame) => [frame.data.taskId, frame.data.deltaText]), [[other.taskId, 'Reply to other project only']]);
      const wrongScope = '/api/chat/events?' + new URLSearchParams({ projectId: other.projectId, taskId: primary.taskId });
      await requestChatJson(harness, wrongScope, 403);

      continueOutput.resolve();
      await remainingOutputWritten.promise;
      const catchUp = await openChatFrames(harness, primary, inProgress.snapshotWatermark);
      streams.push(catchUp);
      const secondDelta = (await catchUp.nextFrame()).data;
      const thirdDelta = (await catchUp.nextFrame()).data;
      assert.deepEqual([secondDelta.sequence, thirdDelta.sequence], [2, 3]);
      const catchUpMessage = { ...partial };
      assert.equal(applyFixtureDelta(catchUpMessage, thirdDelta), false, 'Bỏ mất sequence 2 phải phát hiện gap');
      assert.equal(applyFixtureDelta(catchUpMessage, { ...secondDelta, offset: 0 }), false);
      assert.equal(catchUpMessage.text, leadingText);
      const recovered = await readHistory(harness, primary);
      const recoveredMessage = recovered.messages.find((message) => message.messageId === accepted.assistantMessageId);
      assert.equal(recoveredMessage.text, expectedText);
      assert.equal(applyFixtureDelta(catchUpMessage, secondDelta), true);
      assert.equal(applyFixtureDelta(catchUpMessage, thirdDelta), true);
      const duplicateReplay = await openChatFrames(harness, primary, initial.snapshotWatermark);
      streams.push(duplicateReplay);
      const stop = await requestChatJson(harness, '/api/chat/stop', 202, {
        projectId: primary.projectId, taskId: primary.taskId, runId: accepted.runId,
      });
      assert.equal(stop.state, 'STOPPING');
      const replayFrames = await collectThroughFinal(duplicateReplay, accepted.runId);
      const liveFrames = await collectThroughFinal(primaryStream, accepted.runId);
      assert.ok([...replayFrames, ...liveFrames].every((frame) => frame.data.taskId === primary.taskId));
      const runFrames = replayFrames.filter((frame) => frame.type === 'chat-run' && frame.data.runId === accepted.runId);
      assert.deepEqual(runFrames.map((frame) => frame.data.status), ['PENDING', 'RUNNING', 'STOPPING', 'STOPPED']);
      for (const { data } of runFrames) {
        assert.deepEqual({ model: data.model, effort: data.effort, provider: data.provider }, selection);
      }
      assert.deepEqual(replayFrames.filter((frame) => frame.type === 'chat-delta')
        .map((frame) => frame.data.sequence), [1, 2, 3]);
      for (const { data } of replayFrames.filter((frame) => frame.type === 'chat-delta')) {
        // Áp lại mọi delta đã có trong snapshot. Không đổi nội dung hay offset.
        assert.equal(applyFixtureDelta(catchUpMessage, data), true);
      }
      assert.equal(catchUpMessage.text, expectedText);
      assert.deepEqual(Buffer.from(catchUpMessage.text, 'utf8'), Buffer.from(expectedText, 'utf8'));
      const finals = replayFrames.filter((frame) => frame.type === 'chat-message' && frame.data.role === 'ASSISTANT');
      assert.equal(finals.length, 1);
      assert.equal(finals[0].data.status, 'STOPPED');
      assert.equal(finals[0].data.text, expectedText);
      assert.equal(replayFrames.at(-1).data.status, 'STOPPED');
      const final = await readHistory(harness, primary);
      const stored = final.messages.filter((message) => message.role === 'ASSISTANT');
      assert.equal(stored.length, 1);
      assert.equal(stored[0].text, expectedText);
      assert.equal(stored[0].nextOffset, expectedText.length);
      assert.equal(stored[0].lastDeltaSequence, 3);

      const revoked = await openChatFrames(harness, primary, final.snapshotWatermark);
      streams.push(revoked);
      const ended = revoked.nextFrame().then((frame) => frame === null, (error) => error.name !== 'TimeoutError');
      await requestChatJson(harness, '/api/auth/logout', 200, {});
      assert.equal(await ended, true);
      const revokedScope = '/api/chat/events?' + new URLSearchParams({ projectId: primary.projectId, taskId: primary.taskId });
      await requestChatJson(harness, revokedScope, 401);
    } finally {
      continueOutput.resolve();
      for (const stream of streams) stream.close();
      connection.close();
      await harness.close();
    }
  });

test('S31-AC-05 · rollback trước commit, phục hồi delta đã commit chưa publish và đổi epoch',
  { timeout: 30_000 }, async (testContext) => {
    const directory = createFixtureDirectory(testContext);
    const firstHarness = await launchChatHarness(directory, () => assert.fail('Không được gọi provider lúc recovery'));
    let scope;
    let watermark;
    try {
      scope = await registerChatScope(firstHarness, 'recovery');
      watermark = (await readHistory(firstHarness, scope)).snapshotWatermark;
    } finally {
      await firstHarness.close();
    }

    const connection = new DatabaseSync(firstHarness.databasePath);
    const runId = 'interrupted-run';
    const assistantMessageId = 'interrupted-message';
    const execution = { ...scope, runId, assistantMessageId, assistantSequenceNumber: 0 };
    const expectedText = ' \tđã commit 👋\r\n';
    try {
      insertFixtureRun(connection, { ...scope, runId, status: 'RUNNING' });
      assert.throws(() => appendChatMessageDelta(connection, execution, {
        sequence: 1, offset: 0, deltaText: 'không có giao dịch', timestampUtc: TIMESTAMP,
      }), { code: 'ERR_CHAT_DELTA_TRANSACTION_REQUIRED' });
      assert.throws(() => withImmediateTransaction(connection, () => {
        appendChatMessageDelta(connection, execution, {
          sequence: 1, offset: 0, deltaText: 'chưa commit', timestampUtc: TIMESTAMP,
        });
        throw new Error('fixture rolls back before commit');
      }), /rolls back/u);
      assert.equal(connection.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE run_id = ?').get(runId).count, 0);
      withImmediateTransaction(connection, () => appendChatMessageDelta(connection, execution, {
        sequence: 1, offset: 0, deltaText: expectedText, timestampUtc: TIMESTAMP,
      }));
      assert.equal(connection.prepare('SELECT body_text FROM chat_messages WHERE run_id = ?').get(runId).body_text, '');
    } finally {
      connection.close();
    }

    const recoveredHarness = await launchChatHarness(directory, () => assert.fail('Không được gọi provider lúc recovery'));
    let stream;
    try {
      stream = await openChatFrames(recoveredHarness, scope, watermark);
      const resync = await stream.nextFrame();
      assert.equal(resync.type, 'resync-required');
      assert.notEqual(resync.cursor.split(':')[0], watermark.split(':')[0]);
      const snapshot = await readHistory(recoveredHarness, scope);
      const assistantMessages = snapshot.messages.filter((message) => message.role === 'ASSISTANT');
      assert.equal(assistantMessages.length, 1);
      const [assistant] = assistantMessages;
      assert.equal(assistant.messageId, assistantMessageId);
      assert.equal(assistant.runId, runId);
      assert.equal(assistant.text, expectedText);
      assert.deepEqual(Buffer.from(assistant.text, 'utf8'), Buffer.from(expectedText, 'utf8'));
      assert.equal(assistant.lastDeltaSequence, 1);
      assert.equal(assistant.nextOffset, expectedText.length);
      assert.equal(snapshot.runs.find((run) => run.runId === runId).status, 'INTERRUPTED');

      const reopened = new DatabaseSync(recoveredHarness.databasePath);
      try {
        assert.equal(reopened.prepare('SELECT body_text FROM chat_messages WHERE run_id = ?').get(runId).body_text, expectedText);
        assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM chat_message_deltas').get().count, 1);
        reopened.prepare('DELETE FROM chat_messages WHERE run_id = ?').run(runId);
        assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM chat_message_deltas').get().count, 0);
      } finally {
        reopened.close();
      }
    } finally {
      stream?.close();
      await recoveredHarness.close();
    }
  });

test('S31-AC-05 · pause/resume giữ journal riêng và close timeout chốt partial đúng một lần', { timeout: 15_000 }, async (testContext) => {
  const directory = createFixtureDirectory(testContext);
  const { db: database, withTransaction, close } = openHarnessDatabase({ dataDir: directory });
  const scope = { projectId: 'project-a', taskId: 'task-a' };
  insertFixtureTask(database, scope.taskId);
  const events = [];
  const paused = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const startedTimeoutFixture = Promise.withResolvers();
  const allowLateOutput = Promise.withResolvers();
  const providerThread = '14ab0ade-03ac-4c67-b36f-a2b5328e2266';
  const runner = createChatStreamRunner({
    database, withTransaction,
    authorizeChatRequest() { return { projectRoot: directory }; },
    createTaskInTransaction() { assert.fail('Ca này dùng task đã có'); },
    validateChatInput(input) {
      return { ...input, nativeChatTransport: true, provider: 'codex',
        validatedSlot: { model: input.model, effort: input.effort },
        resumeProfileCandidates: [{ profileId: 'profile-b' }] };
    },
    async executeChatRun(input) {
      if (input.text === 'Close fixture') {
        input.onOutput('partial before close');
        startedTimeoutFixture.resolve();
        await allowLateOutput.promise;
        input.onOutput('late output');
        return { processExited: true, outputDrained: true, stopConfirmed: false, exitCode: 0 };
      }
      if (input.sourceRunId) {
        input.onOutput('resumed work');
        return { processExited: true, outputDrained: true, stopConfirmed: false, exitCode: 0 };
      }
      input.onProviderEvent({ type: 'thread.started', thread_id: providerThread });
      input.onOutput('unfinished ');
      input.onOutput('work');
      return { processExited: true, outputDrained: true, stopConfirmed: false, exitCode: 1, quotaFailure: 'PROVIDER_QUOTA' };
    },
    publishChatEvent(event) {
      events.push(event);
      if (event.type === 'chat-run' && event.data.status === 'PAUSED_QUOTA') paused.resolve(event.data);
      if (event.type === 'chat-run' && event.data.status === 'COMPLETED') completed.resolve(event.data);
    },
    drainTimeoutMs: 10,
  });
  try {
    const payload = { ...scope, requestId: 'pause', text: 'Work fixture',
      mode: 'workspace_write', model: 'fixture-model', effort: 'high', fast: false, profileId: 'profile-a' };
    const accepted = runner.send('fixture', payload);
    assert.equal(accepted.status, 202);
    const pausedRun = await paused.promise;
    assert.equal(pausedRun.providerCheckpoint.threadId, providerThread);
    assert.equal(database.prepare('SELECT body_text FROM chat_messages WHERE message_id = ?')
      .get(accepted.assistantMessageId).body_text, 'unfinished work');
    const resumed = runner.resume('fixture', { ...payload, requestId: 'resume', text: 'Continue fixture',
      profileId: 'profile-b', sourceRunId: accepted.runId });
    assert.equal(resumed.status, 202);
    assert.equal((await completed.promise).runId, resumed.runId);
    const deltaEvents = events.filter((event) => event.type === 'chat-delta').map(({ data }) => data);
    assert.deepEqual(deltaEvents.map((data) => [data.messageId, data.sequence, data.offset]), [
      [accepted.assistantMessageId, 1, 0], [accepted.assistantMessageId, 2, 11], [resumed.assistantMessageId, 1, 0],
    ]);
    const later = runner.send('fixture', { ...payload, requestId: 'close', text: 'Close fixture' });
    assert.equal(later.status, 202);
    await startedTimeoutFixture.promise;
    assert.deepEqual((await runner.close()).timedOutRunIds, [later.runId]);
    allowLateOutput.resolve();
    await yieldToNetwork();
    const finalMessages = events.filter((event) => event.type === 'chat-message' && event.data.role === 'ASSISTANT');
    assert.deepEqual(finalMessages.map(({ data }) => [data.messageId, data.status, data.text]), [
      [accepted.assistantMessageId, 'PAUSED_QUOTA', 'unfinished work'],
      [resumed.assistantMessageId, 'COMPLETED', 'resumed work'],
      [later.assistantMessageId, 'STOP_UNVERIFIED', 'partial before close'],
    ]);
    assert.equal(database.prepare('SELECT status FROM chat_runs WHERE run_id = ?').get(later.runId).status, 'STOP_UNVERIFIED');
    for (const { data } of events.filter((event) => event.type === 'chat-run')) {
      assert.deepEqual([data.model, data.effort, data.provider], ['fixture-model', 'high', 'codex']);
    }
    assert.equal(database.prepare('SELECT body_text FROM chat_messages WHERE message_id = ?')
      .get(later.assistantMessageId).body_text, 'partial before close');
  } finally {
    allowLateOutput.resolve();
    await runner.close();
    close();
  }
});
