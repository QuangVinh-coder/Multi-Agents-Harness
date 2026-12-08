import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import os from 'node:os';
import filePath from 'node:path';
import { EventEmitter, once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { extractAntigravityUsageEntitlementGroups } from '../src/core/usage_probes.mjs';
import { createEventStream } from '../src/models/orchestration/event_stream.mjs';
import { createChatStreamRunner, createWindowsChatProcessRunner } from '../src/models/orchestration/chat_stream_runner.mjs';

const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = filePath.resolve(testDirectory, '../../..');
const modelPolicyPath = filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json');
const canonicalPath = fileSystem.realpathSync.native;

/** Kiểm tuyến Viewer và giành quyền đọc theo dự án đang mở qua HTTP thật. */
test('Wave 2 E-08/E-09/E-10 · Viewer phục vụ cùng entry và chỉ đọc dự án đã mở', async (testContext) => {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(testContext);
  const viewedPath = 'example.md';
  fileSystem.writeFileSync(filePath.join(fixture.projectAPath, viewedPath), '# Tiêu đề\r\nDòng hai');
  fileSystem.writeFileSync(filePath.join(fixture.projectBPath, viewedPath), 'Nội dung dự án khác');
  await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  const projectId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const otherProjectIdentifier = hashProjectRoot(canonicalPath(fixture.projectBPath));
  const viewer = await fetch(fixture.url + '/viewer?projectId=' + projectId + '&path=example.md&line=L2');
  assert.equal(viewer.status, 200);
  assert.equal(viewer.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(viewer.headers.get('cache-control'), 'no-store');
  assert.equal(viewer.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(viewer.headers.get('content-security-policy'),
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  assert.equal(await viewer.text(), await (await fetch(fixture.url + '/')).text());
  const opened = await fixture.requestJson('/api/project/file-content', { projectId, path: viewedPath + '#L2' });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.deepEqual(opened.body, { ok: true, path: filePath.join(canonicalPath(fixture.projectAPath), viewedPath),
    relativePath: viewedPath, fileName: viewedPath, language: 'markdown', isMarkdown: true,
    content: '# Tiêu đề\r\nDòng hai', lineCount: 2, truncated: false });
  assert.equal((await fixture.requestJson('/api/project/file-content', { projectId, path: viewedPath }, '')).status, 401);
  const forbidden = await fixture.requestJson('/api/project/file-content', { projectId: otherProjectIdentifier, path: viewedPath });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'ERR_FILE_VIEW_FORBIDDEN');

  const profileIdentifier = await registerFixtureCodex(fixture, 'viewer-company-profile');
  const started = await fixture.requestJson('/api/orchestration/start', {
    projectId, ['profileId']: profileIdentifier, orchestratorGeneration: 0,
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.supervisorState, 'ACTIVE');
  const openedProject = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectBPath });
  assert.equal(openedProject.status, 200, JSON.stringify(openedProject.body));
  const readActiveProject = await fixture.requestJson('/api/project/file-content', {
    ['projectId']: otherProjectIdentifier, path: viewedPath,
  });
  assert.equal(readActiveProject.status, 200, JSON.stringify(readActiveProject.body));
  assert.equal(readActiveProject.body.content, 'Nội dung dự án khác');
  assert.equal((await fixture.requestJson('/api/project/file-content', { projectId, path: viewedPath })).body.content,
    '# Tiêu đề\r\nDòng hai');

  const unopenedProjectRoot = filePath.join(fixture.baseDirectory, 'project-c');
  fileSystem.mkdirSync(unopenedProjectRoot);
  fileSystem.writeFileSync(filePath.join(unopenedProjectRoot, viewedPath), 'Nội dung chưa mở');
  const deniedProject = await fixture.requestJson('/api/project/file-content', {
    ['projectId']: hashProjectRoot(canonicalPath(unopenedProjectRoot)), path: viewedPath,
  });
  assert.equal(deniedProject.status, 403);
  assert.equal(deniedProject.body.error, 'ERR_FILE_VIEW_FORBIDDEN');
  assert.equal(Object.hasOwn(deniedProject.body, 'content'), false);
});

/** Kiểm hợp đồng công tắc xoay trả phí khi Owner đang ở Standby. */
test('Wave 2 D1 · công tắc xoay cùng hãng dùng Bearer và payload boolean duy nhất', async (testContext) => {
  const fixture = await createChatHttpFixture(testContext);
  const endpoint = '/api/account-profiles/rotation-policy';
  const initial = await fixture.requestJson(endpoint);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.policy.sameProviderPaidAutoRotationEnabled, false);
  assert.equal((await fixture.requestJson(endpoint, undefined, '')).status, 401);
  // Mỗi payload sai phải dùng cùng mã lỗi trước khi chạm chính sách đang lưu.
  for (const payload of [{}, { sameProviderPaidAutoRotationEnabled: 'true' },
    { sameProviderPaidAutoRotationEnabled: true, thresholdPercent: 1 }]) {
    const rejected = await fixture.requestJson(endpoint, payload);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error, 'ERR_INVALID_PROFILE_PAYLOAD');
  }
  const updated = await fixture.requestJson(endpoint, { sameProviderPaidAutoRotationEnabled: true });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.policy.sameProviderPaidAutoRotationEnabled, true);
  assert.deepEqual((await fixture.requestJson(endpoint)).body.policy, updated.body.policy);
});

/** Kiểm điểm vào tài khoản với hai hãng, số liệu cũ và lựa chọn ép quét danh mục. */
test('Wave 2 D1/D7 · reorder riêng theo hãng và refresh truyền forceCatalogRescan', async (testContext) => {
  let catalogReads = 0;
  const fixture = await createChatHttpFixture(testContext, {
    m32Options(paths) {
      const profileDirectory = filePath.join(paths.authDirectory, 'ordering-antigravity');
      fileSystem.mkdirSync(profileDirectory);
      return {
        discoverAccountsProbe: () => ({}),
        antigravityWindowsSubsystemProfiles: [{ profileDirectory, distributionName: 'Ordering', linuxUser: 'tester',
          accountDigest: 'a'.repeat(64) }],
        antigravityBindingVerifier: () => ({ verified: true }),
        async probeProfileSnapshot(profile) { return createCheckpointFixtureUsage(profile, Date.now(), 80); },
        antigravityWindowsSubsystemChatFixture() {
          return {
            async verifyIdentity() { return { verified: true }; },
            async listModels() {
              catalogReads++;
              return { value: Buffer.from('gemini-4-neon\tGemini 4 Neon\n') };
            },
          };
        },
      };
    },
  });
  const firstCodex = await registerFixtureCodex(fixture, 'order-codex-first', 75);
  const secondCodex = await registerFixtureCodex(fixture, 'order-codex-second', 30);
  const antigravityIdentifier = 'antigravity-wsl-ordering';
  const listEndpoint = '/api/account-profiles';
  const { body: initial } = await fixture.requestJson(listEndpoint);
  const registered = await fixture.requestJson(listEndpoint, { ['profileId']: antigravityIdentifier,
    provider: 'antigravity', workspaceType: 'UNKNOWN', bindingId: initial.antigravityBindings[0].bindingId, priority: 50 });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  const orderEndpoint = listEndpoint + '/reorder';
  const ordered = await fixture.requestJson(orderEndpoint,
    { provider: 'codex', orderedProfileIds: [secondCodex, firstCodex] });
  assert.equal(ordered.status, 200);
  assert.equal(ordered.body.profiles.find((profile) => profile.profileId === secondCodex).providerPriorityRank, 1);
  assert.equal(ordered.body.profiles.find((profile) => profile.profileId === antigravityIdentifier).priority, 50);
  assert.equal((await fixture.requestJson(orderEndpoint,
    { provider: 'codex', orderedProfileIds: [antigravityIdentifier] })).body.error, 'ERR_INVALID_PROFILE_PAYLOAD');
  assert.equal((await fixture.requestJson(orderEndpoint, { orderedProfileIds: [firstCodex, antigravityIdentifier] })).status, 200);

  const refreshEndpoint = listEndpoint + '/refresh';
  const regularInput = { ['profileId']: antigravityIdentifier, force: true, refreshCapabilities: true };
  const refreshed = await fixture.requestJson(refreshEndpoint, regularInput);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.equal(refreshed.body.capabilityRefresh.capabilities.catalog.completeness, 'COMPLETE');
  const catalogBaseline = catalogReads;
  assert.equal((await fixture.requestJson(refreshEndpoint, { ...regularInput, forceCatalogRescan: 'yes' })).body.error,
    'ERR_INVALID_PROFILE_PAYLOAD');
  const forced = await fixture.requestJson(refreshEndpoint, { ...regularInput, forceCatalogRescan: true });
  assert.equal(forced.status, 200, JSON.stringify(forced.body));
  assert.equal(catalogReads, catalogBaseline + 1);
  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  try {
    const profile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?').get(antigravityIdentifier);
    const currentTime = Date.now();
    const staleSnapshot = createCheckpointFixtureUsage(profile, currentTime - 75_000, 70);
    const observedAtUtc = new Date(currentTime).toISOString();
    const unavailable = { provider: 'antigravity', probeStatus: 'UNKNOWN', observedAtUtc, staleSnapshot };
    database.prepare('INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)')
      .run(antigravityIdentifier, 'UNKNOWN', observedAtUtc, observedAtUtc, JSON.stringify(unavailable));
    const listing = await fixture.requestJson(listEndpoint);
    const discovery = await fixture.requestJson('/api/accounts/discovered');
    assert.deepEqual(listing.body.rotationPolicy, discovery.body.rotationPolicy);
    // Hai route cùng giữ rank và cửa sổ hiển thị cũ của chính hồ sơ Antigravity.
    for (const entries of [listing.body.profiles, discovery.body.registeredProfiles]) {
      const account = entries.find((item) => item.profileId === antigravityIdentifier);
      assert.equal(account.providerPriorityRank, 1);
      assert.equal(account.quotaStale, true);
      assert.deepEqual(account.staleWindows, staleSnapshot.windows);
      assert.equal(account.staleObservedAtUtc, staleSnapshot.observedAtUtc);
    }
  } finally {
    database.close();
  }
});

/** Kiểm đường dẫn thật và các nhánh từ chối với metadata thống nhất trên HTTP và bản Portable. */
test('Wave 2 E-08/E-09 · URI, gốc Portable, junction, nội dung nhị phân, trần byte và đổi tệp khi đọc',
  async (testContext) => {
    const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
    const { readProjectFileContent } = await import('../src/core/project_file_reader.mjs');
    const fixture = await createChatHttpFixture(testContext);
    await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
    const projectRoot = canonicalPath(fixture.projectAPath);
    const projectIdentifier = hashProjectRoot(projectRoot);
    const firstFile = filePath.join(projectRoot, 'Việt Nam.txt');
    fileSystem.writeFileSync(firstFile, 'Dòng chữ tiếng Việt');
    fileSystem.writeFileSync(filePath.join(projectRoot, 'large.txt'), Buffer.alloc(512 * 1024 + 1, 65));
    fileSystem.writeFileSync(filePath.join(projectRoot, 'exact.txt'), Buffer.alloc(512 * 1024, 65));
    fileSystem.writeFileSync(filePath.join(projectRoot, 'binary.txt'), Buffer.from([65, 0, 66]));
    const restrictedFiles = ['.env', '.env.local', '.envrc', '.env_local', '.env-prod', '.env2', '.env\u2028local',
      'app.db', 'app.db-wal', 'app.db-shm', 'app.db-journal', 'app.db3', 'app.db.bak', 'app\u2028legacy.db3'];
    // Tạo tệp thật để lần kiểm phát hiện cả mã lỗi sai lẫn dữ liệu bị trả ra.
    for (const restrictedFile of restrictedFiles) {
      fileSystem.writeFileSync(filePath.join(projectRoot, restrictedFile), 'fixture marker');
    }
    fileSystem.writeFileSync(filePath.join(fixture.projectBPath, 'outside.txt'), 'fixture marker');
    fileSystem.symlinkSync(fixture.projectBPath, filePath.join(projectRoot, 'outside-link'),
      process.platform === 'win32' ? 'junction' : 'dir');
    fileSystem.linkSync(filePath.join(fixture.projectBPath, 'outside.txt'), filePath.join(projectRoot, 'linked.txt'));
    /** Gọi điểm đọc tệp thật bằng Bearer và đúng project được mở ở trên. */
    const requestViewedFile = (path) => fixture.requestJson('/api/project/file-content', { ['projectId']: projectIdentifier, path });
    const absoluteLink = pathToFileURL(firstFile).href + '#L1-L2';
    assert.equal((await requestViewedFile(absoluteLink)).body.content, 'Dòng chữ tiếng Việt');
    assert.equal((await requestViewedFile(firstFile)).body.relativePath, 'Việt Nam.txt');
    if (process.platform === 'win32') {
      const mountedPath = firstFile.replaceAll('\\', '/').replace(/^([a-z]):/iu, (_, driveLetter) =>
        '/mnt/' + driveLetter.toLowerCase());
      assert.equal((await requestViewedFile('file://' + encodeURI(mountedPath))).body.content, 'Dòng chữ tiếng Việt');
    }
    assert.equal((await requestViewedFile('docs/STATUS.md')).body.isMarkdown, true);
    assert.equal((await requestViewedFile('exact.txt')).body.content.length, 512 * 1024);
    const oversized = await requestViewedFile('large.txt');
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body.error, 'ERR_FILE_TOO_LARGE');
    assert.equal((await requestViewedFile('missing.txt')).body.error, 'ERR_FILE_NOT_FOUND');
    // Chỉ kiểm phản hồi từ chối với các tên giả lập trong thư mục test.
    for (const path of ['../project-b/outside.txt', '\\\\host\\share\\outer.txt', '//host/share/outer.txt',
      '\\\\.\\pipe\\outer', '\\\\?\\C:\\outside.txt', 'Việt Nam.txt:stream', '\u0000hidden.txt',
      ...restrictedFiles, 'folder/AUTH.JSON', 'CredenTials-other', 'storage.db-wal', 'backup.pfx',
      '.git/HEAD', '.codex/config.toml', '.gemini/config.json', 'outside-link/outside.txt',
      'outside-link/../Việt Nam.txt', 'linked.txt', 'binary.txt']) {
      const denied = await requestViewedFile(path);
      assert.equal(denied.status, 403, path);
      assert.equal(denied.body.error, 'ERR_FILE_VIEW_FORBIDDEN', path);
      assert.equal(Object.hasOwn(denied.body, 'content'), false, path);
      assert.doesNotMatch(JSON.stringify(denied.body), /fixture marker/u, path);
    }
    const sourceOptions = { physicalProjectRoot: projectRoot, harnessRepositoryRoot: canonicalPath(repositoryRoot), isPortable: true };
    assert.equal(readProjectFileContent(firstFile, sourceOptions).content, 'Dòng chữ tiếng Việt');
    assert.throws(() => readProjectFileContent('docs/STATUS.md', sourceOptions), { code: 'ERR_FILE_NOT_FOUND' });
    assert.throws(() => readProjectFileContent(filePath.join(repositoryRoot, 'docs', 'STATUS.md'), sourceOptions),
      { code: 'ERR_FILE_NOT_FOUND' });

    const racePath = filePath.join(projectRoot, 'race.txt');
    const replacementPath = filePath.join(projectRoot, 'replacement.txt');
    fileSystem.writeFileSync(racePath, 'original');
    fileSystem.writeFileSync(replacementPath, 'fixture marker');
    const originalRead = fileSystem.readSync;
    const originalIdentity = fileSystem.statSync(racePath, { bigint: true });
    let replaced = false;
    const race = testContext.mock.method(fileSystem, 'readSync', (...argumentsList) => {
      const metadata = fileSystem.fstatSync(argumentsList[0], { bigint: true });
      if (!replaced && metadata.ino === originalIdentity.ino && metadata.dev === originalIdentity.dev) {
        replaced = true;
        fileSystem.renameSync(racePath, racePath + '.old');
        fileSystem.renameSync(replacementPath, racePath);
      }
      return originalRead(...argumentsList);
    });
    try {
      assert.throws(() => readProjectFileContent(racePath, sourceOptions), { code: 'ERR_FILE_VIEW_FORBIDDEN' });
      assert.equal(replaced, true);
    } finally {
      race.mock.restore();
    }
  });

/** Kiểm đúng schema đã đo, UTF-8 cắt giữa ký tự và kết quả hoàn tất không lặp nội dung. */
test('Wave 2 E-12 · NDJSON giữ tiếng Việt, usage, tool activity và checkpoint theo hãng', async () => {
  const { createAntigravityStreamJsonParser, createCodexJsonLineParser } = await import('../src/core/cli_activity_parser.mjs');
  const conversationIdentifier = 'c94460dc-71a9-4a23-a45c-f0967ebe5f92';
  const threadIdentifier = '01a24212-b143-7443-9f22-2e7a78d84909';
  const antigravity = createAntigravityStreamJsonParser();
  const bytes = Buffer.from([
    { event: 'init', conversation_id: conversationIdentifier, init: { model: 'gemini-4-hydrogen' } },
    { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Việt' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n' } },
    { event: 'result', result: { conversation_id: conversationIdentifier, status: 'SUCCESS', response: 'Việt\n',
      usage: { input_tokens: 23, output_tokens: 3 } } },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const splitAt = bytes.indexOf(Buffer.from('ệ')) + 1;
  const batches = [antigravity.push(bytes.subarray(0, splitAt)), antigravity.push(bytes.subarray(splitAt)), antigravity.flush()];
  assert.deepEqual(batches.flatMap((batch) => batch.textDeltas), ['Việt', '\n']);
  assert.deepEqual(batches[0].checkpoints.conversationId, conversationIdentifier);
  assert.deepEqual(batches[2].checkpoints.usage, { inputTokens: 23, outputTokens: 3 });
  assert.equal(antigravity.emittedAssistantChars, 4);
  assert.deepEqual(antigravity.flush().textDeltas, []);

  const codex = createCodexJsonLineParser();
  const events = [
    { type: 'thread.started', thread_id: threadIdentifier },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'reasoning-one', type: 'reasoning', text: 'private reasoning' } },
    { type: 'item.updated', item: { id: 'command-one', type: 'command_execution', command: 'echo password=fixture-marker' } },
    { type: 'item.started', item: { id: 'read-one', type: 'mcp_tool_call', tool: 'read_file' } },
    { type: 'item.completed', item: { id: 'file-one', type: 'file_change',
      changes: [{ path: 'edited.txt', kind: 'update' }], status: 'completed' } },
    { type: 'item.updated', item: { id: 'assistant-one', type: 'agent_message', text_delta: 'Việt' } },
    { type: 'item.completed', item: { id: 'assistant-one', type: 'agent_message', text: 'Việt Nam' } },
    { type: 'turn.completed', usage: { input_tokens: 33, output_tokens: 5 } },
  ];
  const beforeFlush = codex.push(Buffer.from(events.map((event) => JSON.stringify(event)).join('\n')));
  assert.deepEqual(beforeFlush.textDeltas, ['Việt', ' Nam']);
  assert.equal(beforeFlush.checkpoints.threadId, threadIdentifier);
  assert.deepEqual(beforeFlush.checkpoints.fileChanges, [{ path: 'edited.txt', kind: 'update' }]);
  assert.deepEqual(beforeFlush.activities.map((activity) => activity.phase),
    ['PREPARING', 'THINKING', 'RUNNING_COMMAND', 'READING_FILE', 'WRITING_FILE', 'COMPOSING']);
  assert.doesNotMatch(JSON.stringify(beforeFlush.activities), /fixture-marker|private reasoning/u);
  assert.deepEqual(codex.flush().checkpoints.usage, { inputTokens: 33, outputTokens: 5 });

  const restrictedPaths = ['.envrc', '.env_local', '.env-prod', '.env2', 'config/.ENVrc'];
  const restrictedEvents = restrictedPaths.map((path) => ({
    type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path }] },
  }));
  const detailParser = createCodexJsonLineParser();
  const restrictedActivities = detailParser.push(
    Buffer.from(restrictedEvents.map((event) => JSON.stringify(event)).join('\n') + '\n'));
  assert.deepEqual(restrictedActivities.activities.map(({ detail }) => detail),
    restrictedPaths.map(() => '[Đã ẩn thông tin nhạy cảm]'));
});

/** Đọc một frame từ SSE HTTP và giữ phần thừa cho lần đọc kế tiếp. */
function createFixtureEventReader(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  return {
    cancel: () => reader.cancel(),
    /** Chờ frame kế tiếp, không làm mất frame theo sau trong cùng chunk. */
    async next() {
      // Đọc thêm đến dấu phân cách hoặc lần cuối server trả EOF.
      while (!buffered.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) return null;
        buffered += decoder.decode(value, { stream: true });
      }
      const boundary = buffered.indexOf('\n\n');
      const frame = buffered.slice(0, boundary);
      buffered = buffered.slice(boundary + 2);
      const event = /^event: (.+)$/mu.exec(frame)?.[1];
      const data = /^data: (.+)$/mu.exec(frame)?.[1];
      const identifier = /^id: (.+)$/mu.exec(frame)?.[1];
      return { event, identifier, data: data ? JSON.parse(data) : null };
    },
  };
}

/** Gửi chat thật qua HTTP và kiểm phát lại tiến độ khi tab mở sau lúc provider đã phát các bước. */
test('Wave 2 D4/D6 · SSE phát lại đúng 24 bước và lịch sử giữ đúng một câu trả lời', async (testContext) => {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const finish = Promise.withResolvers();
  const activitiesSent = Promise.withResolvers();
  const sendActivities = Promise.withResolvers();
  const readLiveActivity = Promise.withResolvers();
  testContext.after(() => {
    sendActivities.resolve();
    readLiveActivity.resolve();
    finish.resolve();
  });
  const ownerText = '  Câu hỏi giữ nguyên\r\n\n  [Chi tiết](docs/STATUS.md#L7)\n ';
  const fixture = await createChatHttpFixture(testContext, {
    m32Options: {
      windowsM4GuardPath: process.execPath, executables: { codex: process.execPath },
      async windowsChatProcessRunner(launch) {
        assert.ok(launch.commandArguments.includes('--json'));
        const delimiter = 'User message (unmodified):\n';
        assert.match(launch.standardInput, /Reply concisely in structured Markdown/u);
        assert.equal(launch.standardInput.split(delimiter)[1], ownerText);
        await sendActivities.promise;
        // Phát nhiều bước hơn sức chứa để kiểm phần replay thực sự bị giới hạn.
        for (let position = 0; position < 30; position++) {
          launch.onActivity({ phase: 'THINKING', label: 'Đang suy luận',
            detail: position === 29 ? 'config/.envrc' : 'Bước ' + position });
        }
        activitiesSent.resolve();
        await readLiveActivity.promise;
        launch.onActivity({ phase: 'THINKING', label: 'Đang suy luận', detail: 'Bước live' });
        await finish.promise;
        launch.onStandardOutput('Phản hồi duy nhất');
        return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
      },
    },
  });
  const projectIdentifier = hashProjectRoot(canonicalPath(fixture.projectAPath));
  await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  const profileIdentifier = await registerFixtureCodex(fixture, 'wave-two-sse');
  const accepted = await fixture.requestJson('/api/chat/stream', { ['projectId']: projectIdentifier,
    ['requestId']: 'wave-two-sse', text: ownerText, mode: 'plan_only',
    model: 'gpt-6.2-sol', effort: 'high', fast: false, ['profileId']: profileIdentifier });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const query = new URLSearchParams({ ['projectId']: projectIdentifier, ['taskId']: accepted.body.taskId });
  const historyEndpoint = '/api/chat/history?' + query;
  const earlyHistory = await fixture.requestJson(historyEndpoint);
  sendActivities.resolve();
  await Promise.race([activitiesSent.promise, new Promise((_, reject) => {
    const watchdog = setTimeout(() => reject(new Error('Fixture chưa phát tiến độ')), 2000);
    watchdog.unref();
  })]);
  const currentHistory = await fixture.requestJson(historyEndpoint);
  const response = await fetch(fixture.url + '/api/chat/events?' + query, {
    headers: { Authorization: 'Bearer ' + fixture.token, 'Last-Event-ID': earlyHistory.body.snapshotWatermark },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const stream = createFixtureEventReader(response.body);
  const companyResponse = await fetch(fixture.url + '/api/events/stream?projectId=' + projectIdentifier, {
    headers: { Authorization: 'Bearer ' + fixture.token },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(companyResponse.status, 200);
  const companyStream = createFixtureEventReader(companyResponse.body);
  try {
    assert.equal((await companyStream.next()).event, 'cursor');
    const activitySequences = [];
    const replayFinished = Promise.withResolvers();
    let cursor = earlyHistory.body.snapshotWatermark;
    let bufferedDetail;
    let finalMessage;
    /** Kiểm giới hạn replay trước khi mở khóa lượt, rồi chờ tin cuối cùng trên cùng kết nối. */
    async function readFrames() {
      // Duyệt đến tin ASSISTANT hoặc hết kết nối. Frame tiến độ dùng cùng run và có thời gian bắt đầu.
      for (let frame = await stream.next(); frame; frame = await stream.next()) {
        assert.match(frame.identifier, /^[a-f0-9-]+:\d+$/u);
        assert.equal(frame.identifier.split(':')[0], cursor.split(':')[0]);
        assert.ok(Number(frame.identifier.split(':')[1]) > Number(cursor.split(':')[1]));
        cursor = frame.identifier;
        if (frame.event === 'chat-activity') {
          const { data } = frame;
          assert.equal(data.runId, accepted.body.runId);
          assert.ok(Date.parse(data.timestampUtc) >= Date.parse(data.startedAtUtc));
          activitySequences.push(data.sequence);
          if (data.sequence === 31) {
            bufferedDetail = data.detail;
            replayFinished.resolve();
          }
        }
        if (frame.event === 'chat-message' && frame.data.role === 'ASSISTANT') {
          finalMessage = frame.data;
          return;
        }
      }
    }
    const reading = readFrames();
    await Promise.race([replayFinished.promise, reading]);
    assert.deepEqual(activitySequences, Array.from({ length: 24 }, (_, position) => position + 8));
    const snapshotResponse = await fetch(fixture.url + '/api/chat/events?' + query, {
      headers: { Authorization: 'Bearer ' + fixture.token, 'Last-Event-ID': currentHistory.body.snapshotWatermark },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(snapshotResponse.status, 200);
    const snapshotStream = createFixtureEventReader(snapshotResponse.body);
    try {
      // Snapshot sau khi CLI phát xong vẫn nhận đúng 24 bước.
      for (let sequence = 8; sequence <= 31; sequence++) {
        const frame = await snapshotStream.next();
        assert.equal(frame.event, 'chat-activity');
        assert.equal(frame.data.sequence, sequence);
      }
    } finally {
      await snapshotStream.cancel();
    }
    readLiveActivity.resolve();
    finish.resolve();
    await reading;
    assert.deepEqual(activitySequences, Array.from({ length: 25 }, (_, position) => position + 8));
    assert.equal(bufferedDetail, '[Đã ẩn thông tin nhạy cảm]');
    // Đọc đến tin cuối qua kênh Company để kiểm cả replay lẫn hoạt động live trong cùng khoảng thời gian.
    let companyReceivedFinalMessage = false;
    for (let frame = await companyStream.next(); frame; frame = await companyStream.next()) {
      assert.notEqual(frame.event, 'chat-activity-reference');
      assert.notEqual(frame.event, 'chat-activity');
      if (frame.event === 'chat-message' && frame.data.role === 'ASSISTANT') {
        companyReceivedFinalMessage = true;
        break;
      }
    }
    assert.equal(companyReceivedFinalMessage, true);
    assert.equal(finalMessage.text, 'Phản hồi duy nhất');
    const history = await fixture.requestJson(historyEndpoint);
    assert.deepEqual(history.body.messages.filter((message) => message.role === 'ASSISTANT').map((message) => message.text),
      ['Phản hồi duy nhất']);
  } finally {
    sendActivities.resolve();
    readLiveActivity.resolve();
    finish.resolve();
    await companyStream.cancel();
    await stream.cancel();
  }
});

/** Tạo hai thư mục auth riêng cho các hồ sơ giả lập Codex, dùng đường đăng ký HTTP của Owner. */
async function registerFixtureCodex(fixture, profileIdentifier, priority = 10) {
  const profileDirectory = filePath.join(fixture.authDirectory, profileIdentifier);
  fileSystem.mkdirSync(profileDirectory);
  const registered = await fixture.requestJson('/api/account-profiles', {
    ['profileId']: profileIdentifier, provider: 'codex', workspaceType: 'BUSINESS',
    ['authDir']: canonicalPath(profileDirectory), priority,
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  return profileIdentifier;
}

/** Tạo đồng hồ tiến trình để chạy từng lần kiểm quota đúng mốc, không đợi 20 giây thực. */
function createCheckpointFixtureClock() {
  let clock = Date.now();
  const timers = new Set();
  return {
    now: () => clock,
    /** Trả hàm hủy đúng hợp đồng Watchdog và jitter của runtime. */
    schedule(callback, delay) {
      const timer = { callback, time: clock + delay };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    /** Chạy các callback đến hạn theo thứ tự, dùng thời gian đích để probe ghi timestamp mới. */
    advanceTo(newTime) {
      clock = newTime;
      // Mỗi callback được gỡ trước khi thực thi để không thể kích hoạt hai lần.
      for (const timer of [...timers].sort((first, second) => first.time - second.time)) {
        if (timer.time <= clock && timers.delete(timer)) timer.callback();
      }
    },
  };
}

/** Dựng số đo trả phí LIVE với hai cửa sổ và mốc reset thích hợp cho fixture. */
function createCheckpointFixtureUsage(profile, time, remaining) {
  const resetAtUtc = new Date(time + 120_000).toISOString();
  const windows = { '5h': { remainingPct: remaining, resetAtUtc }, '7d': { remainingPct: remaining, resetAtUtc } };
  const buckets = Object.values(windows);
  const entitlementGroups = profile.provider === 'antigravity' ? extractAntigravityUsageEntitlementGroups({
    command: { data: { groups: [{ description: 'Models: Gemini 4 Neon', buckets }] } },
  }) : undefined;
  return { provider: profile.provider, workspaceType: profile.workspace_type, probeStatus: 'LIVE', planType: 'PRO',
    observedAtUtc: new Date(time).toISOString(), validUntilUtc: new Date(time + 60_000).toISOString(),
    ordinaryUsageAllowed: remaining > 0, windows, ...(entitlementGroups ? { buckets, entitlementGroups } : {}) };
}

/** Ghi số đo cho chính hồ sơ đã đăng ký để runtime dùng đường đọc SQLite thông thường. */
function storeCheckpointFixtureUsage(database, profileIdentifier, time, remaining) {
  const profile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?').get(profileIdentifier);
  const snapshot = createCheckpointFixtureUsage(profile, time, remaining);
  database.prepare('INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)')
    .run(profileIdentifier, snapshot.probeStatus, snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
}

/** Dùng broker, SQLite và HTTP thật, thay tiến trình nhà cung cấp tại ranh giới spawn. */
async function exerciseCheckpointRotation(testContext, provider, mode, {
  disableDuringJitter = false, waitBeforeStarting = false, rotationEnabled = true,
} = {}) {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const { buildCapabilitySnapshotV2 } = await import('../src/core/provider_capability_discovery.mjs');
  const { computeAntigravityIdentityRevision } = await import('../src/core/antigravity_windows_subsystem_transport.mjs');
  const clock = createCheckpointFixtureClock();
  const sourceProfileIdentifier = provider === 'codex' ? 'checkpoint-source' : 'antigravity-wsl-checkpoint-source';
  const targetProfileIdentifier = provider === 'codex' ? 'checkpoint-target' : 'antigravity-wsl-checkpoint-target';
  const probeCalls = [];
  const launches = [];
  const model = provider === 'codex' ? 'gpt-6.2-sol' : 'gemini-4-neon';
  const laneIdentifier = 'lane-checkpoint-rotation';
  const ownerText = 'Viết tiếp khi quota đang cạn';
  const threadIdentifier = '01a24212-b143-7443-9f22-2e7a78d84909';
  const conversationIdentifier = 'c94460dc-71a9-4a23-a45c-f0967ebe5f92';
  let database;
  let configuredBindings;
  const fixture = await createChatHttpFixture(testContext, {
    beforeCleanup: () => database?.close(),
    m32Options(paths) {
      const bindings = provider === 'codex' ? [] : ['Source', 'Target'].map((name, position) => {
        const profileDirectory = filePath.join(paths.authDirectory, 'rotation-' + name);
        fileSystem.mkdirSync(profileDirectory);
        return { distributionName: 'WaveTwo-' + name, linuxUser: 'tester', profileDirectory,
          accountDigest: String(position + 1).repeat(64) };
      });
      configuredBindings = bindings;
      return {
        now: clock.now, schedule: clock.schedule, rotationJitterMs: 20_000,
        executables: { codex: process.execPath }, windowsM4GuardPath: process.execPath,
        workspaceAllowlist: ['kept.txt'],
        antigravityWindowsSubsystemProfiles: bindings, antigravityBindingVerifier: () => ({ verified: true }),
        discoverAccountsProbe: () => ({}),
        antigravityWindowsSubsystemChatFixture() {
          return {
            async verifyIdentity() { return { verified: true }; },
            async discoverChatCapabilities() { return { supported: true, outputFormat: 'stream-json' }; },
            async resolveLinuxWorkingDirectory() { return { value: '/mnt/c/fixture' }; },
            async listModels() { return { value: Buffer.from('gemini-4-neon\tGemini 4 Neon\n') }; },
          };
        },
        async probeProfileSnapshot(profile) {
          probeCalls.push({ identifier: profile.profile_id, time: clock.now() });
          return createCheckpointFixtureUsage(profile, clock.now(), profile.profile_id === sourceProfileIdentifier ? 0 : 80);
        },
        async windowsChatProcessRunner(launch) {
          launches.push(launch);
          assert.equal(launch.provider, provider);
          assert.equal(launch.outputFormat, provider === 'codex' ? 'json' : 'stream-json');
          if (launches.length === 1) {
            assert.ok(launch.standardInput.endsWith(ownerText));
            if (provider === 'codex') {
              launch.onProviderEvent({ type: 'thread.started', thread_id: threadIdentifier });
            } else {
              launch.onCheckpoint({ conversationId: conversationIdentifier });
            }
            if (mode === 'workspace_write') {
              fileSystem.writeFileSync(filePath.join(launch.workingDirectory, 'kept.txt'), 'Giữ thay đổi của lượt A');
              if (provider === 'codex') launch.onProviderEvent({ type: 'item.completed', item: {
                type: 'file_change', status: 'completed', changes: [{ path: 'kept.txt', kind: 'add' }],
              } });
            }
            launch.onStandardOutput('Đã làm một phần');
            storeCheckpointFixtureUsage(database, sourceProfileIdentifier, clock.now(), 0);
            return { exitCode: 1, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: 'PROVIDER_QUOTA' };
          }
          assert.equal(launch.workingDirectory, launches[0].workingDirectory);
          assert.match(launch.standardInput, /Đã làm một phần/u);
          assert.match(launch.standardInput, /Viết tiếp khi quota đang cạn/u);
          assert.equal(launch.commandArguments.includes(threadIdentifier), false);
          if (mode === 'workspace_write') {
            assert.equal(fileSystem.readFileSync(filePath.join(launch.workingDirectory, 'kept.txt'), 'utf8'),
              'Giữ thay đổi của lượt A');
            assert.notEqual(launch.workingDirectory, canonicalPath(paths.projectAPath));
          }
          launch.onStandardOutput('Hoàn thành phần còn lại');
          return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
        },
      };
    },
  });
  const projectIdentifier = hashProjectRoot(canonicalPath(fixture.projectAPath));
  await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  if (provider === 'codex') {
    await registerFixtureCodex(fixture, sourceProfileIdentifier, 20);
    await registerFixtureCodex(fixture, targetProfileIdentifier, 10);
  } else {
    const accountState = await fixture.requestJson('/api/account-profiles');
    // Giữ hai binding độc lập và thứ tự nguồn trước đích.
    for (const [name, profileIdentifier] of [['Source', sourceProfileIdentifier], ['Target', targetProfileIdentifier]]) {
      const binding = accountState.body.antigravityBindings.find((item) => item.label === 'WaveTwo-' + name);
      const registered = await fixture.requestJson('/api/account-profiles', { ['profileId']: profileIdentifier,
        provider, workspaceType: 'UNKNOWN', bindingId: binding.bindingId, priority: name === 'Source' ? 20 : 10 });
      assert.equal(registered.status, 201, JSON.stringify(registered.body));
    }
  }
  database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  const initialTime = clock.now();
  if (provider === 'antigravity') {
    // Capability của hồ sơ WSL phải khớp chính binding và nhóm quyền mà quota trả về.
    for (const [position, profileIdentifier] of [sourceProfileIdentifier, targetProfileIdentifier].entries()) {
      const identityRevision = computeAntigravityIdentityRevision(configuredBindings[position]);
      const capability = buildCapabilitySnapshotV2({ ['profileId']: profileIdentifier, provider,
        transportKind: 'wsl_isolated', identityRevision, observedAtMilliseconds: initialTime,
        catalogModels: [{ modelId: model, label: 'Gemini 4 Neon', supportedEfforts: ['high'] }],
        entitlement: { status: 'VERIFIED', verifiedModelIdentifiers: [model],
          entitlementObservedAtUtc: new Date(initialTime).toISOString(),
          validUntilUtc: new Date(initialTime + 60_000).toISOString() } });
      database.prepare("UPDATE account_profiles SET capabilities_json = ?, auth_state = 'AUTHENTICATED' WHERE profile_id = ?")
        .run(JSON.stringify(capability), profileIdentifier);
    }
  }
  const remainingQuota = waitBeforeStarting ? 0 : 80;
  storeCheckpointFixtureUsage(database, sourceProfileIdentifier, initialTime, remainingQuota);
  storeCheckpointFixtureUsage(database, targetProfileIdentifier, initialTime, remainingQuota);
  const task = await fixture.requestJson('/api/tasks', { clientRequestId: 'wave-two-checkpoint-task',
    title: 'Checkpoint fixture', prompt: ownerText, taskType: 'UI_ONLY' });
  assert.equal(task.status, 201, JSON.stringify(task.body));
  const taskIdentifier = task.body.task.taskId;
  if (mode === 'workspace_write') {
    const granted = await fixture.requestJson('/api/grants/approve', { ['taskId']: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-04-A19', slots: [{ role: 'EXECUTOR', provider, model, effort: 'high', workerCount: 1 }] });
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    const lane = await fixture.requestJson('/api/lanes/dispatch', { ['taskId']: taskIdentifier,
      ['laneId']: laneIdentifier, role: 'EXECUTOR', model, effort: 'high' });
    assert.equal(lane.status, 201, JSON.stringify(lane.body));
  }
  const policyEndpoint = '/api/account-profiles/rotation-policy';
  assert.equal((await fixture.requestJson(policyEndpoint, { sameProviderPaidAutoRotationEnabled: rotationEnabled })).status, 200);
  const ledgerBefore = database.prepare('SELECT * FROM remediation_attempt_records').all();
  probeCalls.length = 0;
  const accepted = await fixture.requestJson('/api/chat/stream', { ['projectId']: projectIdentifier,
    ['taskId']: taskIdentifier, ['profileId']: sourceProfileIdentifier, ['requestId']: 'wave-two-checkpoint-send',
    ...(mode === 'workspace_write' ? { ['laneId']: laneIdentifier } : {}), text: ownerText, mode, model,
    effort: 'high', fast: false });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const waitStatus = waitBeforeStarting ? 'WAITING_USAGE' : 'PAUSED_QUOTA';
  await waitForChatRunStatus(database, accepted.body.runId, waitStatus);

  // Mở lại lịch sử trước khi đồng hồ chạy tiếp để kiểm dữ liệu hiện đếm ngược sau F5.
  const history = await fixture.requestJson(`/api/chat/history?projectId=${projectIdentifier}&taskId=${taskIdentifier}`);
  const historyRun = history.body.runs?.find((run) => run.runId === accepted.body.runId);
  const expectsWatchdog = waitBeforeStarting || !rotationEnabled;
  const expectedCheckTime = new Date(initialTime + (expectsWatchdog ? 120_000 : 20_000)).toISOString();
  assert.deepEqual({ status: history.status, runStatus: historyRun?.status,
    nextCheckAtUtc: historyRun?.nextCheckAtUtc, rotationNotice: historyRun?.rotationNotice }, {
    status: 200, runStatus: waitStatus, nextCheckAtUtc: expectedCheckTime,
    rotationNotice: { reason: expectsWatchdog ? 'WATCHDOG_WAIT' : 'ROTATION_JITTER_COOLDOWN',
      fromProfileId: sourceProfileIdentifier, ...(expectsWatchdog ? {} : { toProfileId: targetProfileIdentifier }),
      resumeAtUtc: expectedCheckTime },
  });
  if (waitBeforeStarting) {
    assert.equal(launches.length, 0);
    return;
  }
  const readCheckpoint = database.prepare('SELECT * FROM chat_usage_waits WHERE run_id = ?');
  const paused = readCheckpoint.get(accepted.body.runId);
  assert.equal(paused.next_check_at_utc, expectedCheckTime);
  if (!rotationEnabled) {
    assert.equal(paused.state, 'MID_RUN_PAUSED');
    assert.ok(Date.parse(paused.next_check_at_utc) > clock.now());
    assert.equal(launches.length, 1);
    return;
  }
  const envelope = JSON.parse(paused.chat_input_json);
  assert.equal(envelope.chatInput.mode, mode);
  assert.ok(envelope.checkpointAuthority.sessionIdentifier);
  assert.equal(envelope.providerCheckpoint.provider, provider);
  if (provider === 'codex') assert.equal(envelope.providerCheckpoint.threadId, threadIdentifier);
  else assert.equal(envelope.providerCheckpoint.conversationId, conversationIdentifier);
  const rotationCandidate = JSON.parse(paused.profile_candidates_json).find((candidate) => candidate.rotationReadyAtUtc);
  assert.equal(rotationCandidate?.profileId, targetProfileIdentifier);
  assert.equal(Date.parse(rotationCandidate.rotationReadyAtUtc), initialTime + 20_000);
  assert.equal(launches.length, 1);
  assert.deepEqual(probeCalls, []);
  if (disableDuringJitter) {
    assert.equal((await fixture.requestJson(policyEndpoint, { sameProviderPaidAutoRotationEnabled: false })).status, 200);
  }
  clock.advanceTo(initialTime + 20_000);
  if (disableDuringJitter) {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(readCheckpoint.get(accepted.body.runId).state, 'MID_RUN_PAUSED');
    assert.equal(launches.length, 1);
    return;
  }
  // Chờ fixture probe, claim và runner B commit. Không cần khởi chạy tiến trình nào ngoài server đã mở.
  for (let attempt = 0; attempt < 40 && !readCheckpoint.get(accepted.body.runId).claim_id; attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const claimed = readCheckpoint.get(accepted.body.runId);
  assert.ok(claimed.claim_id, JSON.stringify({ launches: launches.length, probes: probeCalls,
    blocked: database.prepare("SELECT outcome FROM audit_events WHERE action = 'CHAT_QUOTA_RESUME_BLOCKED'").all() }));
  await waitForChatRunStatus(database, claimed.claim_id, 'COMPLETED');
  assert.equal(claimed.chat_input_json, paused.chat_input_json);
  const continued = database.prepare('SELECT profile_reference FROM chat_runs WHERE run_id = ?').get(claimed.claim_id);
  assert.equal(continued.profile_reference, targetProfileIdentifier);
  assert.deepEqual(probeCalls, [{ identifier: targetProfileIdentifier, time: initialTime + 20_000 }]);
  assert.deepEqual(database.prepare('SELECT * FROM remediation_attempt_records').all(), ledgerBefore);
  assert.equal(launches.length, 2);
}

/** Kiểm lưu, nghỉ và nối đúng checkpoint ở sáu tổ hợp hãng và chế độ chat. */
test('Wave 2 D2 · PAUSED_QUOTA tự nối cả hai hãng trong ba chế độ và kiểm lại công tắc', async (testContext) => {
  await testContext.test('WAITING_USAGE khôi phục lịch Watchdog từ lịch sử', (scenario) =>
    exerciseCheckpointRotation(scenario, 'codex', 'plan_only', { waitBeforeStarting: true }));
  await testContext.test('PAUSED_QUOTA và Opt-in OFF khôi phục lịch Watchdog từ lịch sử', (scenario) =>
    exerciseCheckpointRotation(scenario, 'codex', 'plan_only', { rotationEnabled: false }));
  // Chạy tuần tự để từng tổ hợp có cơ sở dữ liệu và đồng hồ riêng.
  for (const provider of ['codex', 'antigravity']) {
    for (const mode of ['plan_only', 'auto_orchestrate', 'workspace_write']) {
      await testContext.test(provider + ' / ' + mode, (scenario) => exerciseCheckpointRotation(scenario, provider, mode));
    }
  }
  await testContext.test('Owner tắt công tắc trong jitter', (scenario) =>
    exerciseCheckpointRotation(scenario, 'codex', 'plan_only', { disableDuringJitter: true }));
});

/** Tạo thư mục fixture để các đường dẫn dự án và auth đều có đích vật lý riêng. */
function createFixtureDirectory() {
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-m4-chat-'));
  const projectAPath = filePath.join(baseDirectory, 'project-a');
  const projectBPath = filePath.join(baseDirectory, 'project-b');
  const dataDirectory = filePath.join(baseDirectory, 'data');
  const authDirectory = filePath.join(baseDirectory, 'auth');
  for (const directory of [projectAPath, projectBPath, dataDirectory, authDirectory]) {
    // Tạo từng gốc vật lý cần cho project registry, SQLite và auth sandbox.
    fileSystem.mkdirSync(directory, { recursive: true });
  }
  return { baseDirectory, projectAPath, projectBPath, dataDirectory, authDirectory };
}

/** Khởi động HTTP fixture loopback có policy M3.2 để kiểm route Owner chat thật. */
async function createChatHttpFixture(testContext, { chatExecutor, m32Options = {}, beforeCleanup } = {}) {
  const { createHttpHarnessServer } = await import('../src/controllers/hypertext_transfer_protocol_controller.mjs');
  const fixture = createFixtureDirectory();
  const password = 'm4-chat-fixture-owner';
  const additionalM32Options = typeof m32Options === 'function' ? m32Options(fixture) : m32Options;
  const app = createHttpHarnessServer({
    repoRoot: fixture.projectAPath,
    dataDir: fixture.dataDirectory,
    expectedPassword: password,
    m32: {
      policyPath: modelPolicyPath,
      authRoots: [canonicalPath(fixture.authDirectory)],
      brokerDir: filePath.join(fixture.dataDirectory, 'broker'),
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      ...(chatExecutor ? { chatExecutor } : {}),
      ...additionalM32Options,
    },
  });
  testContext.after(async () => {
    beforeCleanup?.();
    await app.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  const listening = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await listening;
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const loginResponse = await fetch(url + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password }),
  });
  const loginBody = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
  const token = loginBody.token;

  /** Gọi route JSON bằng cùng Bearer và trả trạng thái cùng body đã parse. */
  async function requestJson(endpoint, body, authorization = 'Bearer ' + token) {
    const response = await fetch(url + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.json() };
  }

  return { ...fixture, app, token, url, requestJson };
}

// Mô phỏng v24 không có bảng chat mới, rồi xác nhận migration lên v30 và từ chối v31 trước khi ghi.
test('M4.1 SQLite · v24 upgrades to v30 and v31 stays byte-identical', (t) => {
  const dataDirectory = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-m4-v25-'));
  t.after(() => fileSystem.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5 }));
  const initialDatabase = openHarnessDatabase({ dataDir: dataDirectory });
  assert.equal(initialDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
  initialDatabase.close();

  const databasePath = filePath.join(dataDirectory, 'harness_state.db');
  const version24Database = new DatabaseSync(databasePath);
  version24Database.exec(`
    DROP TABLE chat_message_deltas;
    DROP TABLE chat_attachments;
    DROP TABLE chat_messages;
    DROP INDEX idx_chat_runs_one_active_per_session;
    DROP TABLE chat_runs;
    PRAGMA user_version = 24;
  `);
  version24Database.close();

  const migratedDatabase = openHarnessDatabase({ dataDir: dataDirectory });
  assert.equal(migratedDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
  assert.equal(migratedDatabase.db.prepare('SELECT COUNT(*) AS count FROM account_pool').get().count, 2);
  assert.ok(migratedDatabase.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_messages'").get());
  for (const tableName of ['chat_conversations', 'chat_message_retirements', 'chat_rewind_previews', 'chat_rewind_commits']) {
    // Xác nhận migration v24→v25 tạo cả bảng phụ trợ Rewind mà không tăng schema version.
    assert.ok(migratedDatabase.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tableName));
  }
  assert.ok(migratedDatabase.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_chat_runs_one_active_per_session'").get());
  const attachmentMessageColumn = migratedDatabase.db.prepare('PRAGMA table_info(chat_attachments)')
    .all().find((column) => column.name === 'message_id');
  assert.equal(attachmentMessageColumn.notnull, 0);
  migratedDatabase.close();

  const olderV25Database = new DatabaseSync(databasePath);
  olderV25Database.exec(`
    DROP INDEX idx_chat_runs_one_active_per_session;
    CREATE UNIQUE INDEX idx_chat_runs_one_active_per_session
      ON chat_runs (project_id, task_id, session_id)
      WHERE status IN ('RUNNING', 'UNVERIFIED');
  `);
  olderV25Database.prepare(`
    INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest,
      status, created_at, updated_at)
    VALUES ('old-run', 'project-a', 'task-a', 'task-a', 'old-request', ?, 'UNVERIFIED', ?, ?)
  `).run('a'.repeat(64), '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');
  olderV25Database.exec(`
    DROP TABLE chat_rewind_file_intents;
    DROP TABLE chat_rewind_file_previews;
    DROP TABLE chat_rewind_commits;
    DROP TABLE chat_rewind_previews;
    DROP TABLE chat_message_retirements;
    DROP TABLE chat_conversations;
  `);
  olderV25Database.close();
  const normalizedDatabase = openHarnessDatabase({ dataDir: dataDirectory });
  assert.equal(normalizedDatabase.db.prepare('SELECT status FROM chat_runs WHERE run_id=?').get('old-run').status, 'STOP_UNVERIFIED');
  assert.ok(normalizedDatabase.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_rewind_commits'").get());
  const normalizedIndexSql = normalizedDatabase.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?")
    .get('idx_chat_runs_one_active_per_session').sql;
  for (const expectedStatus of ['PENDING', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED']) {
    // Kiểm tra từng trạng thái vòng đời đều nằm trong điều kiện khóa phiên.
    assert.ok(normalizedIndexSql.includes(`'${expectedStatus}'`));
  }
  normalizedDatabase.close();

  const version31Database = new DatabaseSync(databasePath);
  version31Database.exec('PRAGMA user_version = 31');
  version31Database.close();
  const beforeRejectedOpen = fileSystem.readFileSync(databasePath);
  assert.throws(() => openHarnessDatabase({ dataDir: dataDirectory }), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
  assert.deepEqual(fileSystem.readFileSync(databasePath), beforeRejectedOpen);
});

// Kiểm legacy history, v25 seed dedupe, auth/project isolation và binding bất biến qua HTTP.
test('M4.1 Chat HTTP · legacy history and v25 messages stay inside project/task', async (t) => {
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits the M3.2 runtime; full-overlay execution covers the HTTP fixture.');
    return;
  }
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(t);
  const projectAId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const projectBId = hashProjectRoot(canonicalPath(fixture.projectBPath));
  const projectAOpened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(projectAOpened.status, 200, JSON.stringify(projectAOpened.body));
  const taskAResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectAPath,
    clientRequestId: 'm4-chat-a', title: 'Legacy chat A', prompt: 'Seed prompt A', taskType: 'UI_ONLY' });
  assert.equal(taskAResult.status, 201, JSON.stringify(taskAResult.body));
  const taskAId = taskAResult.body.task.taskId;

  const projectBOpened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectBPath });
  assert.equal(projectBOpened.status, 200, JSON.stringify(projectBOpened.body));
  const taskBResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectBPath,
    clientRequestId: 'm4-chat-b', title: 'Live chat B', prompt: 'Seed prompt B', taskType: 'UI_ONLY' });
  assert.equal(taskBResult.status, 201, JSON.stringify(taskBResult.body));
  const taskBId = taskBResult.body.task.taskId;

  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  try {
    const insertLegacyMessage = database.prepare(`
      INSERT INTO messages (msg_id, task_id, lane_id, reply_to, msg_type, from_actor, to_actor,
        candidate_revision, body, data_payload_json, created_at)
      VALUES (?, ?, NULL, NULL, ?, ?, ?, NULL, ?, NULL, ?)
    `);
    insertLegacyMessage.run('legacy-turn-a', taskAId, 'UI_CHAT_TURN', 'owner', 'assistant', 'Legacy turn A', '2026-11-29T00:00:01.000Z');
    insertLegacyMessage.run('legacy-reply-a', taskAId, 'UI_CHAT_REPLY', 'assistant', 'owner', 'Legacy reply A', '2026-11-29T00:00:02.000Z');
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id, sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, NULL, 0, 'USER', ?, ?)
    `).run('live-seed-b', projectBId, taskBId, taskBId, 'Seed prompt B', '2026-11-29T00:00:03.000Z');

    const bindingBefore = database.prepare('SELECT orchestrator_project_id FROM sessions WHERE token=?').get(fixture.token);
    const historyA = await fixture.requestJson(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`);
    assert.equal(historyA.status, 200, JSON.stringify(historyA.body));
    assert.deepEqual(historyA.body.messages.map((message) => message.messageId), [
      `legacy-task-prompt:${taskAId}`, 'legacy:legacy-turn-a', 'legacy:legacy-reply-a',
    ]);
    assert.deepEqual(historyA.body.messages.map((message) => message.text), ['Seed prompt A', 'Legacy turn A', 'Legacy reply A']);
    const repeatedHistory = await fixture.requestJson(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`);
    assert.deepEqual(repeatedHistory.body.messages.map((message) => message.messageId), historyA.body.messages.map((message) => message.messageId));

    const historyB = await fixture.requestJson(`/api/chat/history?projectId=${projectBId}&taskId=${taskBId}`);
    assert.equal(historyB.status, 200, JSON.stringify(historyB.body));
    assert.deepEqual(historyB.body.messages.map((message) => message.messageId), ['live-seed-b']);
    assert.equal(historyB.body.messages.some((message) => message.text === 'Seed prompt B' && message.source === 'LEGACY_TASK_PROMPT'), false);

    const crossProject = await fixture.requestJson(`/api/chat/history?projectId=${projectAId}&taskId=${taskBId}`);
    assert.equal(crossProject.status, 403);
    assert.equal(crossProject.body.error, 'ERR_PROJECT_MISMATCH');
    const unauthorized = await fixture.requestJson(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`, undefined, 'Bearer invalid-token');
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(database.prepare('SELECT orchestrator_project_id FROM sessions WHERE token=?').get(fixture.token), bindingBefore);

    const eventResponse = await fetch(`${fixture.url}/api/chat/events?projectId=${projectAId}&taskId=${taskAId}`, {
      headers: { Authorization: 'Bearer ' + fixture.token, Accept: 'text/event-stream' }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(eventResponse.status, 200);
    const eventReader = eventResponse.body.getReader();
    t.after(() => eventReader.cancel().catch(() => {}));
    const firstFrame = await eventReader.read();
    assert.equal(firstFrame.done, false);
    assert.match(Buffer.from(firstFrame.value).toString('utf8'), /event: cursor/);
  } finally {
    database.close();
  }
});

test('M4.1 Antigravity WSL chat · bound launch and confirmed unit stop', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('WSL chat requires the Windows runtime.');
    return;
  }
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits the M3.2 runtime; run this fixture in the full source overlay.');
    return;
  }

  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const processRequests = [];
  const transportEvents = [];
  const stopResults = [true, false];
  const fixture = await createChatHttpFixture(t, { m32Options: (paths) => {
    const profileDirectory = filePath.join(paths.authDirectory, 'antigravity-wsl');
    fileSystem.mkdirSync(profileDirectory);
    return {
      antigravityWindowsSubsystemProfiles: [{ profileDirectory, distributionName: 'Ubuntu-Chat',
        linuxUser: 'fixtureuser', accountDigest: 'd'.repeat(64) }],
      antigravityBindingVerifier: () => ({ verified: true }),
      windowsM4GuardPath: process.execPath,
      // Thay riêng các lệnh WSL và runner trong fixture; không khởi chạy CLI hoặc tài khoản thật.
      antigravityWindowsSubsystemChatFixture(registration) {
        return {
          async listModels() { return { reason: 'FIXTURE_CATALOG_UNAVAILABLE' }; },
          async collect() { return { reason: 'FIXTURE_USAGE_UNAVAILABLE' }; },
          async verifyIdentity(options) {
            transportEvents.push('identity');
            assert.equal(options.cwd, registration.profileDirectory);
            return { verified: true };
          },
          async discoverChatCapabilities() {
            transportEvents.push('capabilities');
            return { supported: true };
          },
          async resolveLinuxWorkingDirectory(options, windowsDirectory) {
            transportEvents.push('wslpath');
            assert.equal(options.cwd, registration.profileDirectory);
            assert.equal(windowsDirectory, canonicalPath(paths.projectAPath));
            return { value: '/mnt/c/fixture/project-a' };
          },
          async stopChatUnit(options, unitName) {
            transportEvents.push('stop-finished:' + unitName);
            assert.equal(options.cwd, registration.profileDirectory);
            return { stopped: stopResults.shift() };
          },
        };
      },
      async windowsChatProcessRunner(request) {
        processRequests.push(request);
        assert.equal(filePath.basename(request.executablePath).toLowerCase(), 'wsl.exe');
        assert.equal(request.workingDirectory, canonicalPath(paths.projectAPath));
        assert.equal(request.commandArguments[0], '--distribution');
        assert.equal(request.commandArguments[1], 'Ubuntu-Chat');
        assert.equal(request.commandArguments[2], '--user');
        assert.equal(request.commandArguments[3], 'fixtureuser');
        assert.ok(request.commandArguments.includes('/usr/bin/systemd-run'));
        assert.ok(request.commandArguments.includes('--property=KillMode=control-group'));
        assert.ok(request.commandArguments.includes('--property=WorkingDirectory=/mnt/c/fixture/project-a'));
        assert.equal(request.commandArguments.some((argument) => argument === '--app-data-dir'), false);
        assert.equal(request.commandArguments.includes('--print'), false);
        assert.ok(request.commandArguments.includes('--settings'));
        const settingsIndex = request.commandArguments.indexOf('--settings');
        assert.deepEqual(JSON.parse(request.commandArguments[settingsIndex + 1]), {
          permissions: { allow: ['read_file(*)'], deny: ['command(*)', 'write_file(*)'] },
        });
        assert.ok(request.commandArguments.includes('--input-format'));
        assert.ok(request.commandArguments.includes('--output-format'));

        const cancellationMarker = ['cancel WSL uncertain', 'cancel WSL confirmed']
          .find((marker) => request.standardInput.includes(marker));
        if (!cancellationMarker) {
          request.onStandardOutput('fixture WSL response');
          return { exitCode: 0, processExited: true, outputDrained: true,
            stopConfirmed: false, quotaFailure: null };
        }

        request.onStandardOutput('partial WSL response');
        await new Promise((resolve) => {
          const confirmRunnerStopped = () => {
            transportEvents.push('runner-aborted:' + cancellationMarker);
            resolve();
          };
          if (request.abortSignal.aborted) confirmRunnerStopped();
          else request.abortSignal.addEventListener('abort', confirmRunnerStopped, { once: true });
        });
        // Unit Linux có thể thoát sạch trước khi Job Object nhận lệnh hủy.
        return { exitCode: 0, processExited: true, outputDrained: true,
          stopConfirmed: false, quotaFailure: null };
      },
    };
  } });

  const projectId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const opened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const taskResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectAPath,
    clientRequestId: 'm4-wsl-chat-task', title: 'WSL chat fixture', prompt: 'Read-only fixture', taskType: 'UI_ONLY' });
  assert.equal(taskResult.status, 201, JSON.stringify(taskResult.body));
  const taskId = taskResult.body.task.taskId;
  const bindings = await fixture.requestJson('/api/account-profiles?projectId=' + encodeURIComponent(projectId));
  assert.equal(bindings.status, 200, JSON.stringify(bindings.body));
  const profileResult = await fixture.requestJson('/api/account-profiles', { projectId,
    profileId: 'antigravity-wsl-chat', provider: 'antigravity', workspaceType: 'UNKNOWN',
    bindingId: bindings.body.antigravityBindings[0].bindingId });
  assert.equal(profileResult.status, 201, JSON.stringify(profileResult.body));

  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  try {
    const wrongProfileDirectory = filePath.join(fixture.authDirectory, 'unregistered-antigravity');
    fileSystem.mkdirSync(wrongProfileDirectory);
    const storedProfile = database.prepare('SELECT auth_dir FROM account_profiles WHERE profile_id=?')
      .get('antigravity-wsl-chat');
    database.prepare('UPDATE account_profiles SET auth_dir=? WHERE profile_id=?')
      .run(canonicalPath(wrongProfileDirectory), 'antigravity-wsl-chat');
    const wrongBinding = await fixture.requestJson('/api/chat/stream', { projectId, taskId,
      requestId: 'm4-wsl-chat-wrong-binding', text: 'must not reach Windows AGY', mode: 'plan_only',
      model: 'gemini-4-neon', effort: 'high', fast: false, profileId: 'antigravity-wsl-chat' });
    assert.equal(wrongBinding.status, 403, JSON.stringify(wrongBinding.body));
    assert.equal(wrongBinding.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
    assert.equal(processRequests.length, 0);
    assert.deepEqual(transportEvents, []);
    database.prepare('UPDATE account_profiles SET auth_dir=? WHERE profile_id=?')
      .run(storedProfile.auth_dir, 'antigravity-wsl-chat');

    const normalSend = await fixture.requestJson('/api/chat/stream', { projectId, taskId,
      requestId: 'm4-wsl-chat-complete', text: 'normal WSL fixture prompt', mode: 'plan_only',
      model: 'gemini-4-neon', effort: 'high', fast: false, profileId: 'antigravity-wsl-chat' });
    assert.equal(normalSend.status, 202, JSON.stringify(normalSend.body));
    await waitForChatRunStatus(database, normalSend.body.runId, 'COMPLETED');
    const normalRequest = processRequests[0];
    assert.ok(normalRequest.standardInput.includes('normal WSL fixture prompt'));
    assert.match(normalRequest.commandArguments.find((argument) => argument.startsWith('--unit=')),
      /^--unit=harness-chat-[a-f0-9]{32}$/u);
    assert.ok(transportEvents.indexOf('identity') < transportEvents.indexOf('capabilities'));
    assert.ok(transportEvents.indexOf('capabilities') < transportEvents.indexOf('wslpath'));

    async function sendAndStop(requestId, text, expectedStatus) {
      const expectedRunnerCount = processRequests.length + 1;
      const accepted = await fixture.requestJson('/api/chat/stream', { projectId, taskId,
        requestId, text, mode: 'plan_only', model: 'gemini-4-neon', effort: 'high',
        fast: false, profileId: 'antigravity-wsl-chat' });
      assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
      for (let attempt = 0; attempt < 100 && processRequests.length < expectedRunnerCount; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(processRequests.length, expectedRunnerCount);
      const request = processRequests.at(-1);
      const unitName = request.commandArguments.find((argument) => argument.startsWith('--unit=')).slice('--unit='.length);
      const stopped = await fixture.requestJson('/api/chat/stop', { projectId, taskId, runId: accepted.body.runId });
      assert.equal(stopped.status, 202, JSON.stringify(stopped.body));
      await waitForChatRunStatus(database, accepted.body.runId, expectedStatus);
      const stopEventIndex = transportEvents.lastIndexOf('stop-finished:' + unitName);
      const runnerAbortEventIndex = transportEvents.lastIndexOf('runner-aborted:' + text);
      assert.ok(stopEventIndex >= 0 && runnerAbortEventIndex > stopEventIndex,
        'The WSL unit stop must finish before the Windows runner receives cancellation.');
      return accepted.body.runId;
    }

    await sendAndStop('m4-wsl-chat-stop-confirmed', 'cancel WSL confirmed', 'STOPPED');
    await sendAndStop('m4-wsl-chat-stop-unconfirmed', 'cancel WSL uncertain', 'STOP_UNVERIFIED');
  } finally {
    database.close();
  }
});

// Kiểm Rewind HTTP với source ID v24, snapshot revision, retry, tombstone, attachment và tin gửi mới.
test('M4.1 Chat Rewind HTTP · hides a suffix without deleting source rows or blocking new sends', async (t) => {
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits the M3.2 runtime; full-overlay execution covers the Rewind HTTP fixture.');
    return;
  }
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  let chatExecutorCalls = 0;
  const fixture = await createChatHttpFixture(t, { chatExecutor: async ({ text }) => {
    chatExecutorCalls++;
    return 'fixture reply: ' + text;
  } });
  const projectId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const opened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const profileId = 'rewind-fixture-profile';
  const profileDirectory = filePath.join(fixture.authDirectory, profileId);
  fileSystem.mkdirSync(profileDirectory);
  const profile = await fixture.requestJson('/api/account-profiles', { projectId, profileId, provider: 'codex',
    workspaceType: 'BUSINESS', authDir: profileDirectory });
  assert.equal(profile.status, 201, JSON.stringify(profile.body));
  const taskResponse = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectAPath,
    clientRequestId: 'm4-rewind-task', title: 'Rewind fixture', prompt: 'Seed prompt A', taskType: 'UI_ONLY' });
  assert.equal(taskResponse.status, 201, JSON.stringify(taskResponse.body));
  const taskId = taskResponse.body.task.taskId;

  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  try {
    const insertLegacyMessage = database.prepare(`
      INSERT INTO messages (msg_id, task_id, lane_id, reply_to, msg_type, from_actor, to_actor,
        candidate_revision, body, data_payload_json, created_at)
      VALUES (?, ?, NULL, NULL, ?, 'owner', 'assistant', NULL, ?, NULL, ?)
    `);
    insertLegacyMessage.run('rewind-before', taskId, 'UI_CHAT_TURN', 'Earlier visible turn', '2026-11-29T00:00:01.000Z');
    insertLegacyMessage.run('rewind-target', taskId, 'UI_CHAT_TURN', 'Target turn', '2026-11-29T00:00:02.000Z');
    insertLegacyMessage.run('rewind-legacy-reply', taskId, 'UI_CHAT_REPLY', 'Legacy suffix reply', '2026-11-29T00:00:03.000Z');
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id, sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run('rewind-v25-user', projectId, taskId, taskId, 0, 'USER', 'Later v25 turn', '2026-11-29T00:00:04.000Z');
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id, sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run('rewind-v25-reply', projectId, taskId, taskId, 1, 'ASSISTANT', 'Later v25 reply', '2026-11-29T00:00:05.000Z');
    database.prepare(`
      INSERT INTO chat_attachments (attachment_id, project_id, task_id, message_id, storage_filename,
        content_type, content_length, content_sha256, created_at)
      VALUES (?, ?, ?, ?, ?, 'image/png', 8, ?, ?)
    `).run('11111111-1111-4111-8111-111111111111', projectId, taskId, 'rewind-v25-user',
      '11111111-1111-4111-8111-111111111111.png', 'a'.repeat(64), '2026-11-29T00:00:06.000Z');

    const historyBefore = await fixture.requestJson(`/api/chat/history?projectId=${projectId}&taskId=${taskId}`);
    assert.equal(historyBefore.status, 200, JSON.stringify(historyBefore.body));
    assert.equal(historyBefore.body.revision, 0);
    assert.equal(typeof historyBefore.body.snapshotWatermark, 'string');
    database.prepare(`
      INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest,
        status, created_at, updated_at)
      VALUES ('rewind-active-run', ?, ?, ?, 'rewind-active-request', ?, 'PENDING', ?, ?)
    `).run(projectId, taskId, taskId, 'b'.repeat(64), '2026-11-29T00:00:07.000Z', '2026-11-29T00:00:07.000Z');
    const previewInput = { projectId, taskId, targetMessageId: 'legacy:rewind-target' };
    const blockedPreview = await fixture.requestJson('/api/chat/rewind/preview', previewInput);
    assert.equal(blockedPreview.status, 409);
    assert.equal(blockedPreview.body.error, 'ERR_CHAT_RUN_ACTIVE');
    database.prepare("UPDATE chat_runs SET status='COMPLETED' WHERE run_id='rewind-active-run'").run();
    const firstPreview = await fixture.requestJson('/api/chat/rewind/preview', previewInput);
    const competingPreview = await fixture.requestJson('/api/chat/rewind/preview', previewInput);
    assert.equal(firstPreview.status, 201, JSON.stringify(firstPreview.body));
    assert.equal(competingPreview.status, 201, JSON.stringify(competingPreview.body));
    assert.deepEqual(firstPreview.body.messageIds, [
      'legacy:rewind-target', 'legacy:rewind-legacy-reply', 'rewind-v25-user', 'rewind-v25-reply',
    ]);
    assert.equal(firstPreview.body.preservedAttachmentCount, 1);

    const commitInput = { projectId, taskId, previewId: firstPreview.body.previewId,
      requestId: 'm4-rewind-commit', restoreFiles: false };
    const restoreFilesResult = await fixture.requestJson('/api/chat/rewind', { ...commitInput,
      requestId: 'm4-rewind-restore-files', restoreFiles: true });
    assert.equal(restoreFilesResult.status, 409);
    assert.equal(restoreFilesResult.body.error, 'ERR_CHAT_FILE_RESTORE_UNSUPPORTED');
    const replacementResult = await fixture.requestJson('/api/chat/rewind', { ...commitInput,
      requestId: 'm4-rewind-replacement', replacementText: 'unsupported replacement' });
    assert.equal(replacementResult.status, 400);
    assert.equal(replacementResult.body.error, 'ERR_INVALID_CHAT_REPLACEMENT_OPTIONS');

    const rewind = await fixture.requestJson('/api/chat/rewind', commitInput);
    assert.equal(rewind.status, 200, JSON.stringify(rewind.body));
    assert.equal(rewind.body.revision, 1);
    assert.equal(rewind.body.filesKept, true);
    assert.equal(rewind.body.filesRestored, false);
    assert.deepEqual((await fixture.requestJson('/api/chat/rewind', commitInput)).body, rewind.body);
    const conflictingRetry = await fixture.requestJson('/api/chat/rewind', { ...commitInput,
      previewId: competingPreview.body.previewId });
    assert.equal(conflictingRetry.status, 409);
    const stalePreview = await fixture.requestJson('/api/chat/rewind', { ...commitInput,
      previewId: competingPreview.body.previewId, requestId: 'm4-rewind-stale' });
    assert.equal(stalePreview.status, 409);

    const historyAfter = await fixture.requestJson(`/api/chat/history?projectId=${projectId}&taskId=${taskId}`);
    assert.deepEqual(historyAfter.body.messages.map((message) => message.messageId), [
      `legacy-task-prompt:${taskId}`, 'legacy:rewind-before',
    ]);
    assert.equal(historyAfter.body.revision, 1);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM messages WHERE task_id=?').get(taskId).count, 3);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE task_id=?').get(taskId).count, 2);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM chat_attachments WHERE task_id=?').get(taskId).count, 1);

    const newSend = await fixture.requestJson('/api/chat/stream', { projectId, taskId,
      requestId: 'm4-rewind-new-send', text: 'new visible turn', mode: 'plan_only',
      model: 'gpt-6.2-sol', effort: 'high', fast: false, profileId });
    assert.equal(newSend.status, 202, JSON.stringify(newSend.body));
    await waitForChatRunStatus(database, newSend.body.runId, 'COMPLETED');
    const historyAfterNewSend = await fixture.requestJson(`/api/chat/history?projectId=${projectId}&taskId=${taskId}`);
    assert.ok(historyAfterNewSend.body.messages.some((message) => message.messageId === newSend.body.userMessageId));
    assert.equal(historyAfterNewSend.body.revision, 2);
    assert.equal(database.prepare('SELECT sequence_number FROM chat_messages WHERE message_id=?')
      .get(newSend.body.userMessageId).sequence_number, 2);

    const replacementPreview = await fixture.requestJson('/api/chat/rewind/preview', { projectId, taskId,
      targetMessageId: newSend.body.userMessageId });
    assert.equal(replacementPreview.status, 201, JSON.stringify(replacementPreview.body));
    const replacementCommit = { projectId, taskId, previewId: replacementPreview.body.previewId,
      requestId: 'm4-rewind-replacement-commit', restoreFiles: false, replacementText: 'edited visible turn',
      replacementOptions: { mode: 'plan_only', model: 'gpt-6.2-sol', effort: 'high', fast: false, profileId } };
    const runCountBeforeInvalidReplacement = database.prepare('SELECT COUNT(*) AS count FROM chat_runs').get().count;
    const invalidReplacement = await fixture.requestJson('/api/chat/rewind', { ...replacementCommit,
      requestId: 'm4-rewind-invalid-replacement', replacementOptions: { ...replacementCommit.replacementOptions,
        profileId: 'missing-rewind-profile' } });
    assert.equal(invalidReplacement.body.error, 'ERR_PROFILE_NOT_FOUND');
    const historyAfterInvalidReplacement = await fixture.requestJson(`/api/chat/history?projectId=${projectId}&taskId=${taskId}`);
    assert.equal(historyAfterInvalidReplacement.body.revision, 2);
    assert.ok(historyAfterInvalidReplacement.body.messages.some((message) => message.messageId === newSend.body.userMessageId));
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM chat_runs').get().count, runCountBeforeInvalidReplacement);
    assert.equal(chatExecutorCalls, 1);

    const replacement = await fixture.requestJson('/api/chat/rewind', replacementCommit);
    assert.equal(replacement.status, 200, JSON.stringify(replacement.body));
    assert.equal(replacement.body.revision, 3);
    assert.match(replacement.body.replacement.requestId, /^rewind-[0-9a-f]{64}$/);
    assert.equal(typeof replacement.body.replacement.runId, 'string');
    assert.equal(typeof replacement.body.replacement.userMessageId, 'string');
    assert.equal(typeof replacement.body.replacement.assistantMessageId, 'string');
    await waitForChatRunStatus(database, replacement.body.replacement.runId, 'COMPLETED');
    assert.deepEqual((await fixture.requestJson('/api/chat/rewind', replacementCommit)).body, replacement.body);
    assert.equal(chatExecutorCalls, 2);
    const replacementConflict = await fixture.requestJson('/api/chat/rewind', { ...replacementCommit,
      replacementText: 'different replacement text' });
    assert.equal(replacementConflict.status, 409);
    assert.equal(replacementConflict.body.error, 'ERR_CHAT_REWIND_IDEMPOTENCY_CONFLICT');
    const historyAfterReplacement = await fixture.requestJson(`/api/chat/history?projectId=${projectId}&taskId=${taskId}`);
    assert.equal(historyAfterReplacement.body.revision, 3);
    assert.ok(!historyAfterReplacement.body.messages.some((message) => message.messageId === newSend.body.userMessageId));
    assert.ok(historyAfterReplacement.body.messages.some((message) =>
      message.messageId === replacement.body.replacement.userMessageId && message.text === 'edited visible turn'));
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM chat_runs WHERE request_id=?')
      .get(replacement.body.replacement.requestId).count, 1);

    const taskDeletion = await fixture.requestJson('/api/tasks/delete', { taskId });
    assert.equal(taskDeletion.status, 200, JSON.stringify(taskDeletion.body));
    for (const tableName of ['chat_conversations', 'chat_message_retirements', 'chat_rewind_previews', 'chat_rewind_commits']) {
      // Xóa task phải dọn cả revision, preview, kết quả idempotency và tombstone phụ thuộc.
      assert.equal(database.prepare(`SELECT COUNT(*) AS count FROM ${tableName} WHERE task_id=?`).get(taskId).count, 0);
    }
  } finally {
    database.close();
  }
});

// Kiểm tra bằng HTTP rằng chat SSE thuộc Bearer và không đổi theo binding Company.
// Kiểm tra query gợi ý đường dẫn, giới hạn kết quả và loại bỏ tệp nhạy cảm.
test('M4.1 project file suggestions HTTP · bounded and project scoped', async (t) => {
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs', 'stack_adapter.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits runtime modules; full-overlay execution covers the HTTP fixture.');
    return;
  }
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(t);
  fileSystem.writeFileSync(filePath.join(fixture.projectAPath, '.env'), 'fixture secret');
  fileSystem.mkdirSync(filePath.join(fixture.projectAPath, 'private'), { recursive: true });
  fileSystem.writeFileSync(filePath.join(fixture.projectAPath, 'private', '.env'), 'fixture nested secret');
  const projectId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const opened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));

  const suggestionsResponse = await fetch(fixture.url + '/api/project/files?projectId=' + encodeURIComponent(projectId) + '&q=a&limit=40', {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  const suggestions = await suggestionsResponse.json();
  assert.equal(suggestionsResponse.status, 200, JSON.stringify(suggestions));
  assert.equal(Array.isArray(suggestions.suggestions), true);
  assert.equal(suggestions.suggestions.length <= 40, true);
  assert.equal(suggestions.suggestions.every((relativePath) => typeof relativePath === 'string' &&
    !relativePath.startsWith('/') && !relativePath.startsWith('..') && !relativePath.includes(String.fromCharCode(92))), true);

  const sensitiveResponse = await fetch(fixture.url + '/api/project/files?projectId=' + encodeURIComponent(projectId) + '&q=env', {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  const sensitiveSuggestions = await sensitiveResponse.json();
  assert.equal(sensitiveResponse.status, 200, JSON.stringify(sensitiveSuggestions));
  assert.equal(sensitiveSuggestions.suggestions.some((relativePath) => ['.env', 'private/.env'].includes(relativePath.toLowerCase())), false);

  const invalidLimitResponse = await fetch(fixture.url + '/api/project/files?projectId=' + encodeURIComponent(projectId) + '&q=a&limit=41', {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(invalidLimitResponse.status, 400);
  const staleProjectResponse = await fetch(fixture.url + '/api/project/files?projectId=' + '0'.repeat(64) + '&q=a&limit=40', {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  assert.notEqual(staleProjectResponse.status, 200);
});

test('M4.1 Chat attachment HTTP · upload and download remain Owner and task scoped', async (t) => {
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits the M3.2 runtime; full-overlay execution covers the HTTP fixture.');
    return;
  }
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(t);
  const projectId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const opened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const taskResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectAPath,
    clientRequestId: 'm4-chat-attachment', title: 'Attachment task', prompt: 'Upload fixture', taskType: 'UI_ONLY' });
  assert.equal(taskResult.status, 201, JSON.stringify(taskResult.body));
  const taskId = taskResult.body.task.taskId;
  const fileSuggestionsResponse = await fetch(fixture.url + '/api/project/files?projectId=' + encodeURIComponent(projectId) + '&q=a&limit=40', {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  const fileSuggestions = await fileSuggestionsResponse.json();
  assert.equal(fileSuggestionsResponse.status, 200, JSON.stringify(fileSuggestions));
  assert.equal(Array.isArray(fileSuggestions.suggestions), true);
  assert.equal(fileSuggestions.suggestions.length <= 40, true);
  assert.equal(fileSuggestions.suggestions.every((relativePath) => typeof relativePath === 'string' &&
    !relativePath.startsWith('/') && !relativePath.startsWith('..') && !relativePath.includes(String.fromCharCode(92))), true);
  const endpoint = `/api/chat/attachments?projectId=${projectId}&taskId=${taskId}`;
  const pngBytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('fixture-png')]);

  const uploadResponse = await fetch(fixture.url + endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + fixture.token, 'Content-Type': 'application/octet-stream' },
    body: pngBytes, signal: AbortSignal.timeout(5000),
  });
  const upload = await uploadResponse.json();
  assert.equal(uploadResponse.status, 201, JSON.stringify(upload));
  assert.equal(upload.contentType, 'image/png');
  assert.equal(upload.contentLength, pngBytes.length);
  assert.equal(fileSystem.readFileSync(filePath.join(fixture.dataDirectory, 'projects', projectId, 'attachments', `${upload.attachmentId}.png`)).equals(pngBytes), true);

  const downloadResponse = await fetch(`${fixture.url}/api/chat/attachments/${upload.attachmentId}?projectId=${projectId}&taskId=${taskId}`, {
    headers: { Authorization: 'Bearer ' + fixture.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(downloadResponse.status, 200);
  assert.equal(downloadResponse.headers.get('content-type'), 'image/png');
  assert.equal(downloadResponse.headers.get('cache-control'), 'no-store');
  assert.equal(downloadResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await downloadResponse.arrayBuffer()), pngBytes);

  const invalidResponse = await fetch(fixture.url + endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + fixture.token, 'Content-Type': 'image/png' },
    body: Buffer.from('not an image'), signal: AbortSignal.timeout(5000),
  });
  assert.equal(invalidResponse.status, 400);
  const invalidBody = await invalidResponse.json();
  assert.equal(invalidBody.error, 'ERR_INVALID_CHAT_ATTACHMENT');

  const oversizedBody = new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.alloc(5 * 1024 * 1024 + 1, 1));
    controller.close();
  } });
  const oversizedResponse = await fetch(fixture.url + endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + fixture.token, 'Content-Type': 'image/png' },
    body: oversizedBody, duplex: 'half', signal: AbortSignal.timeout(5000),
  });
  assert.equal(oversizedResponse.status, 413);
  assert.equal((await oversizedResponse.json()).error, 'PAYLOAD_TOO_LARGE');

  const unauthorizedResponse = await fetch(fixture.url + endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer invalid-token', 'Content-Type': 'image/png' },
    body: pngBytes, signal: AbortSignal.timeout(5000),
  });
  assert.equal(unauthorizedResponse.status, 401);
});

test('M4.1 Chat SSE HTTP · logout revokes only the matching Bearer', async (t) => {
  const missingRuntimeModules = ['model_policy.mjs', 'workspace_isolation.mjs'].some((fileName) =>
    !fileSystem.existsSync(filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'core', fileName)));
  if (missingRuntimeModules) {
    t.skip('Sparse branch omits the M3.2 runtime; full-overlay execution covers the HTTP fixture.');
    return;
  }
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(t);
  const projectAOpened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(projectAOpened.status, 200, JSON.stringify(projectAOpened.body));
  const taskAResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectAPath,
    clientRequestId: 'm4-chat-logout-a', title: 'Logout stream A', prompt: 'Fixture A', taskType: 'UI_ONLY' });
  assert.equal(taskAResult.status, 201, JSON.stringify(taskAResult.body));
  const projectAId = hashProjectRoot(canonicalPath(fixture.projectAPath));

  const projectBOpened = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectBPath });
  assert.equal(projectBOpened.status, 200, JSON.stringify(projectBOpened.body));
  const taskBResult = await fixture.requestJson('/api/tasks', { projectPath: fixture.projectBPath,
    clientRequestId: 'm4-chat-logout-b', title: 'Logout stream B', prompt: 'Fixture B', taskType: 'UI_ONLY' });
  assert.equal(taskBResult.status, 201, JSON.stringify(taskBResult.body));
  const projectBId = hashProjectRoot(canonicalPath(fixture.projectBPath));

  const secondLoginResponse = await fetch(fixture.url + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'm4-chat-fixture-owner' }),
    signal: AbortSignal.timeout(5000),
  });
  const secondLoginBody = await secondLoginResponse.json();
  assert.equal(secondLoginResponse.status, 200, JSON.stringify(secondLoginBody));
  const secondToken = secondLoginBody.token;
  const companyStatus = await fixture.requestJson(`/api/orchestration/status?projectId=${projectBId}`);
  assert.equal(companyStatus.status, 200, JSON.stringify(companyStatus.body));
  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  const firstSession = database.prepare('SELECT session_id FROM sessions WHERE token=?').get(fixture.token);
  const secondSession = database.prepare('SELECT session_id FROM sessions WHERE token=?').get(secondToken);
  assert.ok(firstSession?.session_id);
  assert.equal(secondSession?.session_id, null);

  const streams = [];
  t.after(async () => Promise.all(streams.map((stream) => stream.reader.cancel().catch(() => {}))));
  /** Mở SSE cho một cặp project/task và đọc frame cursor xác nhận HTTP đã gắn kết. */
  async function openChatStream(token, projectId, taskId) {
    const response = await fetch(`${fixture.url}/api/chat/events?projectId=${projectId}&taskId=${taskId}`, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    const stream = { reader: response.body.getReader(), pendingRead: null };
    streams.push(stream);
    const initialFrame = await stream.reader.read();
    assert.equal(initialFrame.done, false);
    assert.match(Buffer.from(initialFrame.value).toString('utf8'), /event: cursor/);
    return stream;
  }
  /** Mở SSE Company để xác nhận đổi binding vẫn thu hồi đúng kênh điều phối. */
  async function openCompanyStream(projectId) {
    const response = await fetch(`${fixture.url}/api/events/stream?projectId=${projectId}`, {
      headers: { Authorization: 'Bearer ' + fixture.token, Accept: 'text/event-stream' }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    const stream = { reader: response.body.getReader(), pendingRead: null };
    streams.push(stream);
    const initialFrame = await stream.reader.read();
    assert.equal(initialFrame.done, false);
    assert.match(Buffer.from(initialFrame.value).toString('utf8'), /event: cursor/);
    return stream;
  }
  /** Chờ một frame hoặc ngắt kết nối; giữ lần đọc đang chờ giữa các assertion. */
  function readNextStreamState(stream) {
    stream.pendingRead ??= stream.reader.read().then((result) => result.done ? 'closed' : 'frame').catch(() => 'closed');
    return stream.pendingRead;
  }
  /** Xác nhận stream còn mở trong cửa sổ ngắn, kể cả khi nhận thêm frame. */
  async function assertStreamRemainsOpen(stream) {
    const deadline = Date.now() + 250;
    while (Date.now() < deadline) {
      let timeoutId;
      const state = await Promise.race([
        readNextStreamState(stream),
        new Promise((resolve) => { timeoutId = setTimeout(() => resolve('timeout'), deadline - Date.now()); }),
      ]);
      clearTimeout(timeoutId);
      if (state === 'timeout') return;
      stream.pendingRead = null;
      assert.notEqual(state, 'closed');
    }
  }
  /** Chờ tới khi server đóng stream sau logout và báo lỗi rõ nếu quá hạn. */
  async function assertStreamClosed(stream) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      let timeoutId;
      const state = await Promise.race([
        readNextStreamState(stream),
        new Promise((resolve) => { timeoutId = setTimeout(() => resolve('timeout'), deadline - Date.now()); }),
      ]);
      clearTimeout(timeoutId);
      if (state === 'closed') return;
      if (state === 'timeout') break;
      stream.pendingRead = null;
    }
    assert.fail('Chat SSE remained open after its Bearer was logged out.');
  }

  try {
    const companyStream = await openCompanyStream(projectBId);
    const firstProjectStreamA = await openChatStream(fixture.token, projectAId, taskAResult.body.task.taskId);
    const firstProjectStreamB = await openChatStream(fixture.token, projectBId, taskBResult.body.task.taskId);
    const secondProjectStreamA = await openChatStream(secondToken, projectAId, taskAResult.body.task.taskId);
    const secondProjectStreamB = await openChatStream(secondToken, projectBId, taskBResult.body.task.taskId);

    const rebound = await fixture.requestJson(`/api/orchestration/status?projectId=${projectAId}`);
    assert.equal(rebound.status, 200, JSON.stringify(rebound.body));
    assert.equal(database.prepare('SELECT orchestrator_project_id FROM sessions WHERE token=?').get(fixture.token).orchestrator_project_id, projectAId);
    await assertStreamClosed(companyStream);
    await assertStreamRemainsOpen(firstProjectStreamA);
    await assertStreamRemainsOpen(firstProjectStreamB);

    const secondLogout = await fixture.requestJson('/api/auth/logout', {}, 'Bearer ' + secondToken);
    assert.equal(secondLogout.status, 200, JSON.stringify(secondLogout.body));
    await assertStreamClosed(secondProjectStreamA);
    await assertStreamClosed(secondProjectStreamB);
    await assertStreamRemainsOpen(firstProjectStreamA);
    await assertStreamRemainsOpen(firstProjectStreamB);

    const firstLogout = await fixture.requestJson('/api/auth/logout', {}, 'Bearer ' + fixture.token);
    assert.equal(firstLogout.status, 200, JSON.stringify(firstLogout.body));
    await assertStreamClosed(firstProjectStreamA);
    await assertStreamClosed(firstProjectStreamB);
  } finally {
    database.close();
  }
});

// Kiểm SSE replay và live publish để task khác cùng project cũng không lọt stream.
test('M4.1 Chat SSE · replay and live events match project/task', (t) => {
  const eventStream = createEventStream({ heartbeatMs: 60_000 });
  t.after(() => eventStream.close());
  const resumeCursor = eventStream.cursor();
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-b', messageId: 'message-b' } });
  eventStream.publish({ projectId: 'project-b', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-other-project' } });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-a-replay' } });

  const response = new EventEmitter();
  Object.assign(response, {
    chunkedEncoding: false, writableLength: 0, writableEnded: false, destroyed: false, frames: [],
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    write(frame) { this.frames.push(Buffer.from(frame)); return true; },
    flushHeaders() {},
    end() { this.writableEnded = true; },
    destroy() { this.destroyed = true; },
  });
  const detach = eventStream.attach({ response, sessionId: 'owner-session', projectId: 'project-a', taskId: 'task-a', lastEventId: resumeCursor });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-b', messageId: 'message-b-live' } });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-a-live' } });
  const deliveredFrames = Buffer.concat(response.frames).toString('utf8');
  assert.match(deliveredFrames, /message-a-replay/);
  assert.match(deliveredFrames, /message-a-live/);
  assert.doesNotMatch(deliveredFrames, /message-b|message-other-project/);
  detach();
});

/** Chờ SQLite ghi trạng thái runner fixture mà không gọi provider hoặc tiến trình ngoài. */
async function waitForChatRunStatus(database, runId, expectedStatus) {
  const deadline = Date.now() + 3000;
  // Đọc lại trạng thái với khoảng chờ ngắn cho microtask runner; dừng khi đạt trạng thái hoặc hết hạn.
  while (Date.now() < deadline) {
    const row = database.prepare('SELECT status FROM chat_runs WHERE run_id=?').get(runId);
    if (row?.status === expectedStatus) return row.status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Chat run ${runId} did not reach ${expectedStatus}`);
}

// Kiểm idempotency, tạo task đúng một lần, khóa phiên, partial reply khi Hủy và runner plan_only.
test('M4.1 Chat runner · idempotent send and partial stop stay in one task session', async (t) => {
  const fixture = createFixtureDirectory();
  const { db, withTransaction, close } = openHarnessDatabase({ dataDir: fixture.dataDirectory });
  t.after(() => {
    close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  const projectRoot = canonicalPath(fixture.projectAPath);
  let createdTaskCount = 0;
  let waitForStop = true;
  let ignoreStopSignal = false;
  let markFirstExecutionStarted;
  const firstExecutionStarted = new Promise((resolve) => { markFirstExecutionStarted = resolve; });
  let markUnverifiedExecutionStarted;
  const unverifiedExecutionStarted = new Promise((resolve) => { markUnverifiedExecutionStarted = resolve; });
  const publishedEvents = [];
  const runner = createChatStreamRunner({
    database: db,
    withTransaction,
    authorizeChatRequest(token, projectId, taskId) {
      assert.equal(token, 'fixture-owner');
      assert.equal(projectId, 'project-a');
      const task = taskId ? db.prepare('SELECT * FROM tasks WHERE task_id=?').get(taskId) : null;
      if (taskId) assert.ok(task);
      return { session: { username: 'owner' }, projectId, projectRoot, task };
    },
    createTaskInTransaction(_session, taskInput) {
      createdTaskCount += 1;
      const taskId = 'chat-task-' + createdTaskCount;
      db.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'CREATED', '[]', '["ui"]', ?, ?)
      `).run(taskId, taskInput.clientRequestId, 'a'.repeat(64), taskInput.title, taskInput.prompt,
        taskInput.taskType, JSON.stringify({ projectPath: projectRoot }), '2026-11-29T00:00:00.000Z');
      return { ok: true, status: 201, task: { taskId } };
    },
    validateChatInput(input, context) {
      assert.equal(input.mode, 'plan_only');
      assert.equal(input.model, 'fixture-model');
      assert.equal(input.profileId, 'fixture-profile');
      return { ...input, projectRoot: context.projectRoot };
    },
    async executeChatRun({ mode, cwd, signal, onOutput }) {
      assert.equal(mode, 'plan_only');
      assert.equal(cwd, projectRoot);
      if (ignoreStopSignal) {
        await onOutput('uncertain partial reply');
        markUnverifiedExecutionStarted();
        await new Promise(() => {});
      }
      if (waitForStop) {
        await onOutput('partial reply');
        markFirstExecutionStarted();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        throw new Error('fixture observed cancellation');
      }
      await onOutput('complete reply');
    },
    publishChatEvent(event) { publishedEvents.push(event); },
    getCurrentTime: () => Date.parse('2026-11-29T00:00:00.000Z'),
    stopConfirmationTimeoutMs: 500,
  });

  const firstPayload = { projectId: 'project-a', requestId: 'request-1', text: 'fixture prompt',
    mode: 'plan_only', model: 'fixture-model', effort: 'low', fast: false, profileId: 'fixture-profile' };
  const firstSend = runner.send('fixture-owner', firstPayload);
  assert.equal(firstSend.status, 202);
  assert.equal(firstSend.state, 'PENDING');
  assert.equal(db.prepare('SELECT revision FROM chat_conversations WHERE task_id=?').get(firstSend.taskId).revision, 1);
  await firstExecutionStarted;
  assert.equal(db.prepare('SELECT status FROM chat_runs WHERE run_id=?').get(firstSend.runId).status, 'RUNNING');

  const repeatedSend = runner.send('fixture-owner', firstPayload);
  assert.equal(repeatedSend.status, 200);
  assert.equal(repeatedSend.taskId, firstSend.taskId);
  assert.equal(repeatedSend.runId, firstSend.runId);
  assert.equal(db.prepare('SELECT revision FROM chat_conversations WHERE task_id=?').get(firstSend.taskId).revision, 1);
  assert.equal(createdTaskCount, 1);
  const changedPayload = runner.send('fixture-owner', { ...firstPayload, text: 'changed prompt' });
  assert.equal(changedPayload.status, 409);
  assert.equal(changedPayload.error, 'ERR_CHAT_IDEMPOTENCY_CONFLICT');

  const concurrentSend = runner.send('fixture-owner', { ...firstPayload, taskId: firstSend.taskId,
    requestId: 'request-2', text: 'second prompt' });
  assert.equal(concurrentSend.status, 409);
  assert.equal(concurrentSend.error, 'ERR_CHAT_SESSION_BUSY');
  assert.equal(db.prepare('SELECT revision FROM chat_conversations WHERE task_id=?').get(firstSend.taskId).revision, 1);

  const stopResult = runner.stop('fixture-owner', { projectId: 'project-a', taskId: firstSend.taskId, runId: firstSend.runId });
  assert.equal(stopResult.status, 202);
  assert.equal(stopResult.state, 'STOPPING');
  await waitForChatRunStatus(db, firstSend.runId, 'STOPPED');
  assert.equal(db.prepare("SELECT body_text FROM chat_messages WHERE run_id=? AND role='ASSISTANT'").get(firstSend.runId).body_text, 'partial reply');
  assert.equal(runner.stop('fixture-owner', { projectId: 'project-a', taskId: firstSend.taskId,
    runId: firstSend.runId }).state, 'STOPPED');

  waitForStop = false;
  const secondSend = runner.send('fixture-owner', { ...firstPayload, taskId: firstSend.taskId,
    requestId: 'request-2', text: 'second prompt' });
  assert.equal(secondSend.status, 202);
  assert.equal(db.prepare('SELECT revision FROM chat_conversations WHERE task_id=?').get(firstSend.taskId).revision, 2);
  await waitForChatRunStatus(db, secondSend.runId, 'COMPLETED');
  assert.equal(db.prepare("SELECT body_text FROM chat_messages WHERE run_id=? AND role='ASSISTANT'").get(secondSend.runId).body_text, 'complete reply');
  assert.equal(createdTaskCount, 1);
  assert.ok(publishedEvents.some((event) => event.type === 'chat-run' && event.data.status === 'STOPPING'));

  ignoreStopSignal = true;
  const unverifiedSend = runner.send('fixture-owner', { ...firstPayload, taskId: firstSend.taskId,
    requestId: 'request-3', text: 'third prompt' });
  assert.equal(unverifiedSend.status, 202);
  assert.equal(db.prepare('SELECT revision FROM chat_conversations WHERE task_id=?').get(firstSend.taskId).revision, 3);
  await unverifiedExecutionStarted;
  assert.equal(runner.stop('fixture-owner', { projectId: 'project-a', taskId: firstSend.taskId,
    runId: unverifiedSend.runId }).status, 202);
  await waitForChatRunStatus(db, unverifiedSend.runId, 'STOP_UNVERIFIED');
  const blockedAfterUnverified = runner.send('fixture-owner', { ...firstPayload, taskId: firstSend.taskId,
    requestId: 'request-4', text: 'fourth prompt' });
  assert.equal(blockedAfterUnverified.status, 409);
  assert.equal(blockedAfterUnverified.error, 'ERR_CHAT_SESSION_BUSY');
});

/** Chạy child giả để kiểm bằng chứng exit/drain mà không mở CLI nhà cung cấp. */
async function runWindowsChatRunnerFixture({ stderrText, exitCode = 1, stdoutText = 'partial answer',
  provider = 'antigravity', outputFormat, commandArguments = [] }) {
  const child = new EventEmitter();
  child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let closedStreamCount = 0;
  let launchCount = 0;
  const closeAfterDrain = () => {
    closedStreamCount += 1;
    if (closedStreamCount === 2) child.emit('close', exitCode, null);
  };
  child.stdout.once('end', closeAfterDrain);
  child.stderr.once('end', closeAfterDrain);
  const runner = createWindowsChatProcessRunner({ spawnProcess: () => {
    launchCount++;
    setImmediate(() => {
      if (stdoutText.length > 0) child.stdout.write(stdoutText);
      child.stderr.write(stderrText);
      child.emit('exit', exitCode, null);
      child.stdout.end();
      child.stderr.end();
    });
    return child;
  } });
  const outputChunks = [];
  const activities = [];
  const outcome = await runner({ absoluteHelperPath: 'fixture-helper.exe', executablePath: 'agy.exe',
    commandArguments, workingDirectory: process.cwd(), environment: process.env, standardInput: 'prompt',
    provider, outputFormat, onStandardOutput: (text) => outputChunks.push(text),
    onActivity: (activity) => activities.push(activity) });
  return { outcome, outputChunks, activities, launchCount };
}

/** Kiểm cả ba cách chạy thoát thành công nhưng thiếu phản hồi và chọn fallback trước lần chạy duy nhất. */
test('Wave 2 E-12 · chỉ tiến độ trên stream-json, JSON Lines và text đều không hoàn tất rỗng', async () => {
  const { discoverAntigravityChatCapabilities, prepareAntigravityWindowsSubsystemChatLaunch } =
    await import('../src/models/orchestration/chat_stream_runner.mjs');
  // Mỗi cấu hình gọi cùng bộ chạy qua child giả, giữ quy tắc đóng cả stdout và stderr.
  for (const setup of [
    { provider: 'antigravity', outputFormat: 'stream-json',
      stdoutText: JSON.stringify({ event: 'step_update', step_update: { step_type: 'reasoning' } }) },
    { provider: 'codex', outputFormat: 'json',
      stdoutText: JSON.stringify({ type: 'item.started', item: { type: 'reasoning', text: 'fixture' } }) },
    { provider: 'antigravity', outputFormat: 'text', stdoutText: ' \r\n\t' },
  ]) {
    const result = await runWindowsChatRunnerFixture({ ...setup, stderrText: '', exitCode: 0 });
    assert.equal(result.launchCount, 1);
    assert.equal(result.outcome.noOutputDiagnostic, 'ERR_CHAT_PROVIDER_NO_OUTPUT');
    if (setup.outputFormat !== 'text') {
      assert.deepEqual(result.outputChunks, []);
      assert.equal(result.activities[0].phase, 'THINKING');
    }
  }
  const help = '--app-data-dir\n--mode (plan, auto)\n--sandbox\n--disable-slash-commands\n--model\n--effort\n' +
    '--input-format (text, stream-json)\n--print\n--output-format (text, json)';
  let helpCount = 0;
  const options = { executablePath: 'fixture-agy.exe', workingDirectory: process.cwd(), environment: {},
    spawnSyncProcess(_executable, argumentsList) {
      assert.deepEqual(argumentsList, ['--help']);
      helpCount++;
      return { status: 0, stdout: help, stderr: '' };
    } };
  assert.deepEqual(discoverAntigravityChatCapabilities(options), { supported: true, outputFormat: 'text' });
  assert.equal(discoverAntigravityChatCapabilities(options).outputFormat, 'text');
  assert.equal(helpCount, 1);
  const launch = await prepareAntigravityWindowsSubsystemChatLaunch({
    transport: {
      registration: { distributionName: 'Fixture', linuxUser: 'tester', accountDigest: 'a'.repeat(64) },
      async discoverChatCapabilities() { return discoverAntigravityChatCapabilities(options); },
      async resolveLinuxWorkingDirectory() { return { value: '/mnt/c/fixture' }; },
    },
    processOptions: {}, runId: 'lane-write', projectRoot: process.cwd(), workspaceWrite: true,
    validatedSlot: { model: 'gemini-4-neon', effort: 'high' }, assertProbeStopped() {},
  });
  assert.equal(launch.commandArguments[launch.commandArguments.indexOf('--output-format') + 1], 'text');
  const fallback = await runWindowsChatRunnerFixture({
    ...launch, stdoutText: 'Phản hồi văn bản', stderrText: '', exitCode: 0,
  });
  assert.equal(fallback.launchCount, 1);
  assert.deepEqual(fallback.outputChunks, ['Phản hồi văn bản']);
  assert.equal(fallback.outcome.noOutputDiagnostic, undefined);
});

test('M4.1 Windows chat runner · quota is typed after bounded stderr drain', async () => {
  const confirmedQuota = await runWindowsChatRunnerFixture({
    stderrText: '{"status":429,"error":"RESOURCE_EXHAUSTED"}\n' + 'x'.repeat(80 * 1024),
  });
  assert.deepEqual(confirmedQuota.outputChunks, ['partial answer']);
  assert.deepEqual(confirmedQuota.outcome, {
    exitCode: 1, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: 'PROVIDER_QUOTA',
  });
  assert.equal(JSON.stringify(confirmedQuota.outcome).includes('RESOURCE_EXHAUSTED'), false);

  const quotaBeyondLimit = await runWindowsChatRunnerFixture({
    stderrText: 'x'.repeat(64 * 1024) + '\nRESOURCE_EXHAUSTED',
  });
  assert.equal(quotaBeyondLimit.outcome.outputDrained, true);
  assert.equal(quotaBeyondLimit.outcome.quotaFailure, null);
});

test('M4.1 Chat runner · coordinator handoff forwards its exact prompt once and preserves an edited file', async (t) => {
  const fixture = createFixtureDirectory();
  const { db, withTransaction, close } = openHarnessDatabase({ dataDir: fixture.dataDirectory });
  t.after(() => {
    close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  const projectRoot = canonicalPath(fixture.projectAPath);
  const publishedEvents = [];
  let executorCallCount = 0;
  let fileWriteCount = 0;
  let workspaceFileContents = 'initial file';
  let ownerEditedWorkspace = false;
  const receivedHandoffCalls = [];
  let finalCheckpointWasPersisted = false;
  const runner = createChatStreamRunner({
    database: db,
    withTransaction,
    authorizeChatRequest(_token, projectId, taskId) {
      const task = taskId ? db.prepare('SELECT * FROM tasks WHERE task_id=?').get(taskId) : null;
      return { session: { username: 'owner' }, projectId, projectRoot, task };
    },
    createTaskInTransaction(_session, taskInput) {
      const taskId = 'quota-task';
      db.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'CREATED', '[]', '["ui"]', ?, ?)
      `).run(taskId, taskInput.clientRequestId, 'b'.repeat(64), taskInput.title, taskInput.prompt,
        taskInput.taskType, JSON.stringify({ projectPath: projectRoot }), '2026-11-29T00:00:00.000Z');
      return { ok: true, status: 201, task: { taskId } };
    },
    validateChatInput(input, context) {
      if (input.sourceRunId && ownerEditedWorkspace) {
        throw Object.assign(new Error('Owner workspace edit must be kept'), { code: 'ERR_CHAT_HANDOFF_FILES_CHANGED' });
      }
      return { ...input, mode: 'workspace_write', provider: 'codex',
      nativeChatTransport: true, projectRoot: context.projectRoot,
      resumeProfileCandidates: [
        { profileId: 'fixture-profile', provider: 'codex', workspaceType: 'BUSINESS', physicalDirKeySha256: 'c'.repeat(64) },
        { profileId: 'fixture-profile-b', provider: 'codex', workspaceType: 'BUSINESS', physicalDirKeySha256: 'd'.repeat(64) },
      ] };
    },
    async executeChatRun(input) {
      executorCallCount += 1;
      if (input.sourceRunId) {
        receivedHandoffCalls.push({ text: input.text, profileId: input.profileId, taskId: input.taskId, runId: input.runId });
        await input.onOutput('B response');
        return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
      }
      fileWriteCount += 1;
      workspaceFileContents = 'A wrote file ' + fileWriteCount;
      input.onProviderEvent({ type: 'thread.started', thread_id: '14ab0ade-03ac-4c67-b36f-a2b5328e2266' });
      input.onProviderEvent({ type: 'item.completed', item: { id: 'item_1', type: 'file_change', status: 'completed',
        changes: [{ path: 'fixture-lane-write.txt', kind: 'add' }] } });
      await input.onOutput('saved partial answer');
      return { exitCode: 1, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: 'PROVIDER_QUOTA' };
    },
    publishChatEvent(event) {
      if (event.type === 'chat-run' && event.data.status === 'PAUSED_QUOTA') {
        const run = db.prepare('SELECT status FROM chat_runs WHERE run_id=?').get(event.data.runId);
        const answer = db.prepare("SELECT body_text FROM chat_messages WHERE run_id=? AND role='ASSISTANT'")
          .get(event.data.runId);
        finalCheckpointWasPersisted = run?.status === 'PAUSED_QUOTA' && answer?.body_text === 'saved partial answer';
      }
      publishedEvents.push(event);
    },
  });
  const payload = { projectId: 'project-a', requestId: 'quota-request', text: 'continue work', mode: 'workspace_write',
    laneId: 'fixture-lane', model: 'fixture-model', effort: 'low', fast: false, profileId: 'fixture-profile' };

  const accepted = runner.send('fixture-owner', payload);
  assert.equal(accepted.status, 202);
  await waitForChatRunStatus(db, accepted.runId, 'PAUSED_QUOTA');
  assert.equal(executorCallCount, 1);
  assert.equal(finalCheckpointWasPersisted, true);
  assert.equal(db.prepare('SELECT status FROM chat_runs WHERE run_id=?').get(accepted.runId).status, 'PAUSED_QUOTA');
  assert.equal(db.prepare("SELECT body_text FROM chat_messages WHERE run_id=? AND role='ASSISTANT'")
    .get(accepted.runId).body_text, 'saved partial answer');
  const persistedCheckpoint = db.prepare(`
    SELECT state, chat_input_json FROM chat_usage_waits WHERE run_id = ?
  `).get(accepted.runId);
  assert.equal(persistedCheckpoint.state, 'MID_RUN_PAUSED');
  assert.deepEqual(JSON.parse(persistedCheckpoint.chat_input_json).providerCheckpoint, {
    provider: 'codex', threadId: '14ab0ade-03ac-4c67-b36f-a2b5328e2266',
    completedFileChangePaths: ['fixture-lane-write.txt'],
  });
  assert.deepEqual(publishedEvents.find((event) => event.type === 'chat-run' && event.data.status === 'PAUSED_QUOTA')
    ?.data.error, 'ERR_CHAT_PROVIDER_QUOTA');
  assert.deepEqual(publishedEvents.find((event) => event.type === 'chat-run' && event.data.status === 'PAUSED_QUOTA')
    ?.data.providerCheckpoint, JSON.parse(persistedCheckpoint.chat_input_json).providerCheckpoint);

  const coordinatorPrompt = 'Coordinator handoff: continue from A’s checkpoint and finish the remaining task.';
  const handoffInput = { ...payload, taskId: accepted.taskId, requestId: 'coordinator-handoff-1',
    sourceRunId: accepted.runId, text: coordinatorPrompt, profileId: 'fixture-profile-b' };
  const handoff = runner.resume('fixture-owner', handoffInput);
  assert.equal(handoff.status, 202);
  await waitForChatRunStatus(db, handoff.runId, 'COMPLETED');
  assert.deepEqual(receivedHandoffCalls, [{ text: coordinatorPrompt, profileId: 'fixture-profile-b',
    taskId: accepted.taskId, runId: handoff.runId }]);
  assert.equal(db.prepare('SELECT session_id FROM chat_runs WHERE run_id=?').get(handoff.runId).session_id, accepted.taskId);
  assert.equal(db.prepare('SELECT profile_reference FROM chat_runs WHERE run_id=?').get(handoff.runId).profile_reference,
    'fixture-profile-b');
  assert.equal(fileWriteCount, 1);

  const repeatedHandoff = runner.resume('fixture-owner', handoffInput);
  assert.equal(repeatedHandoff.status, 200);
  assert.equal(repeatedHandoff.runId, handoff.runId);
  const secondHandoff = runner.resume('fixture-owner', { ...handoffInput, requestId: 'coordinator-handoff-2' });
  assert.equal(secondHandoff.status, 409);
  assert.equal(secondHandoff.error, 'ERR_CHAT_HANDOFF_ALREADY_DISPATCHED');
  assert.equal(executorCallCount, 2);

  const ownerEditRun = runner.send('fixture-owner', { ...payload, taskId: accepted.taskId,
    requestId: 'quota-request-owner-edit', text: 'second A run' });
  assert.equal(ownerEditRun.status, 202);
  await waitForChatRunStatus(db, ownerEditRun.runId, 'PAUSED_QUOTA');
  workspaceFileContents = 'Owner manual edit';
  ownerEditedWorkspace = true;
  assert.throws(() => runner.resume('fixture-owner', { ...handoffInput,
    requestId: 'owner-edit-handoff', sourceRunId: ownerEditRun.runId }), { code: 'ERR_CHAT_HANDOFF_FILES_CHANGED' });
  assert.equal(db.prepare('SELECT status FROM chat_runs WHERE run_id=?').get(ownerEditRun.runId).status, 'PAUSED_QUOTA');
  assert.equal(db.prepare('SELECT state FROM chat_usage_waits WHERE run_id=?').get(ownerEditRun.runId).state, 'MID_RUN_PAUSED');
  assert.equal(workspaceFileContents, 'Owner manual edit');
  assert.equal(executorCallCount, 3);
  assert.equal(runner.stop('fixture-owner', { projectId: 'project-a', taskId: accepted.taskId,
    runId: accepted.runId }).state, 'PAUSED_QUOTA');
  assert.equal(executorCallCount, 3);
  await runner.close();
});

// Kiểm hồ sơ đã lưu theo thứ tự. Hồ sơ hết hạn mức hoặc dùng số đo cũ phải nhường lượt.
test('M4.1 quota handoff · skips empty and stale profiles before choosing a verified profile', async () => {
  const { selectVerifiedCodexHandoffCandidate } = await import('../src/models/orchestration/orchestration_runtime.mjs');
  const currentTimeMilliseconds = Date.parse('2026-11-30T12:00:00Z');
  const currentTimeUtc = new Date(currentTimeMilliseconds).toISOString();
  const resetAtUtc = new Date(currentTimeMilliseconds + 3_600_000).toISOString();
  const profileIds = ['source-profile', 'empty-profile', 'stale-profile', 'ready-profile'];
  const profiles = new Map(profileIds.map((profileId) => [profileId, {
    profile_id: profileId, provider: 'codex', status: 'ACTIVE', workspace_type: 'PERSONAL',
    physical_dir_key: 'fixture-directory-' + profileId,
  }]));
  const profileCandidates = profileIds.map((profileId) => ({
    profileId, provider: 'codex', workspaceType: 'PERSONAL',
    physicalDirKeySha256: createHash('sha256').update(profiles.get(profileId).physical_dir_key).digest('hex'),
  }));
  const selectOptions = {
    profileCandidates, sourceProfile: profiles.get('source-profile'), sourceProfileId: 'source-profile',
    currentTimeMilliseconds, currentTimeUtc, getProfile: (profileId) => profiles.get(profileId),
    getLatestUsage(profileId) {
      const validUntilUtc = new Date(currentTimeMilliseconds + (profileId === 'stale-profile' ? -1 : 10_000)).toISOString();
      return { provider: 'codex', workspaceType: 'PERSONAL', probeStatus: 'LIVE', observedAtUtc: currentTimeUtc, validUntilUtc,
        windows: { '5h': { remainingPct: 80, resetAtUtc },
          '7d': { remainingPct: profileId === 'empty-profile' ? 0 : 60, resetAtUtc } } };
    },
  };
  assert.equal(selectVerifiedCodexHandoffCandidate(selectOptions)?.profileId, 'ready-profile');
  assert.equal(selectVerifiedCodexHandoffCandidate({ ...selectOptions, expectedTargetProfileId: 'empty-profile' }), undefined);
});

// Kiểm lỗi thiếu windows_m4_guard.exe phải trả 503 ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE, không nuốt thành 500.
test('M4.1 Chat HTTP · thiếu windows_m4_guard.exe trả 503 ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE thay vì 500', async (testContext) => {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const fixture = await createChatHttpFixture(testContext, {
    m32Options: (directories) => ({
      windowsM4GuardPath: filePath.join(directories.baseDirectory, 'missing_windows_m4_guard.exe'),
      windowsChatProcessRunner() {
        throw new Error('must not spawn without guard');
      },
    }),
  });
  const openedProjectA = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(openedProjectA.status, 200, JSON.stringify(openedProjectA));
  const projectAId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const profileDirectory = filePath.join(fixture.authDirectory, 'codex-guard-missing');
  fileSystem.mkdirSync(profileDirectory, { recursive: true });
  const profileId = 'codex-guard-missing';
  const registered = await fixture.requestJson('/api/account-profiles', {
    projectId: projectAId, profileId, provider: 'codex', workspaceType: 'BUSINESS',
    authDir: canonicalPath(profileDirectory),
  });
  assert.equal(registered.status, 201, JSON.stringify(registered));
  const response = await fixture.requestJson('/api/chat/stream', {
    projectId: projectAId, requestId: 'guard-missing-req-1',
    text: 'xin chào', title: 'xin chào', mode: 'plan_only',
    model: 'gpt-6.2-sol', effort: 'medium', fast: false, profileId,
  });
  assert.equal(response.status, 503, JSON.stringify(response));
  assert.equal(response.body.error, 'ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE');
});

// Kiểm hồ sơ Antigravity WSL gắn khi mở dự án A vẫn gửi chat được ở dự án B trong cùng Global Account Pool.
test('M4.1 Chat cross-project · hồ sơ Antigravity WSL gắn ở dự án A vẫn dùng được khi mở dự án B', async (testContext) => {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  let registeredWslDirectory = '';
  const fixture = await createChatHttpFixture(testContext, {
    async chatExecutor({ onOutput }) {
      onOutput('OK từ Antigravity WSL');
      return { exitCode: 0 };
    },
    m32Options(paths) {
      registeredWslDirectory = filePath.join(paths.authDirectory, 'antigravity-wsl-cross-project');
      fileSystem.mkdirSync(registeredWslDirectory, { recursive: true });
      return {
        antigravityWindowsSubsystemProfiles: [{
          profileDirectory: canonicalPath(registeredWslDirectory),
          distributionName: 'Ubuntu-CrossProject',
          linuxUser: 'fixtureuser',
          accountDigest: 'b'.repeat(64),
          label: 'Antigravity Cross Project',
        }],
        antigravityBindingVerifier: () => ({ verified: true }),
        probeProfileSnapshot: (profile) => createCheckpointFixtureUsage(profile, Date.now(), 80),
      };
    },
  });
  const openedProjectA = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(openedProjectA.status, 200, JSON.stringify(openedProjectA));
  const projectAId = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const openedProjectB = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectBPath });
  assert.equal(openedProjectB.status, 200, JSON.stringify(openedProjectB));
  const projectBId = hashProjectRoot(canonicalPath(fixture.projectBPath));
  assert.notEqual(projectBId, projectAId);
  const bindings = await fixture.requestJson('/api/account-profiles?projectId=' + encodeURIComponent(projectAId));
  assert.equal(bindings.status, 200, JSON.stringify(bindings));
  const bindingId = bindings.body.antigravityBindings[0].bindingId;
  const profileId = 'antigravity-wsl-' + bindingId;
  const registered = await fixture.requestJson('/api/account-profiles', {
    projectId: projectAId, profileId, provider: 'antigravity', workspaceType: 'PERSONAL', bindingId,
  });
  assert.equal(registered.status, 201, JSON.stringify(registered));
  const response = await fixture.requestJson('/api/chat/stream', {
    projectId: projectBId, requestId: 'ag-wsl-cross-req-1',
    text: 'xin chào từ dự án B', title: 'xin chào', mode: 'plan_only',
    model: 'gemini-4-neon', effort: 'high', fast: false, profileId,
  });
  assert.equal(response.status, 202, JSON.stringify(response));
  assert.equal(response.body.ok, true);
  assert.equal(response.body.provider, 'antigravity');

  const startedOrchestrator = await fixture.requestJson('/api/orchestration/start', {
    projectId: projectBId, profileId, orchestratorGeneration: 0,
  });
  assert.equal(startedOrchestrator.status, 200, JSON.stringify(startedOrchestrator));
  assert.equal(startedOrchestrator.body.supervisorState, 'ACTIVE');
});

// Kiểm hồ sơ Codex trong Global Account Pool chạy được Workspace Write và bật đúng Windows sandbox unelevated (OL-2026-12-04-A14).
test('OL-2026-12-04-A14 · Global Account Pool Codex ghi lane với windows.sandbox=unelevated và giữ Plan Only chỉ đọc', async (testContext) => {
  const { hashProjectRoot } = await import('../src/core/workspace_isolation.mjs');
  const capturedRequests = [];
  const fixture = await createChatHttpFixture(testContext, {
    m32Options: () => ({
      windowsM4GuardPath: process.execPath,
      async windowsChatProcessRunner(launchRequest) {
        capturedRequests.push(launchRequest);
        launchRequest.onStandardOutput?.('OK');
        return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
      },
    }),
  });
  const openedProjectA = await fixture.requestJson('/api/projects/open', { projectPath: fixture.projectAPath });
  assert.equal(openedProjectA.status, 200, JSON.stringify(openedProjectA));
  const projectAIdentifier = hashProjectRoot(canonicalPath(fixture.projectAPath));
  const profileDirectory = filePath.join(fixture.authDirectory, 'codex-global-workspace-write');
  fileSystem.mkdirSync(profileDirectory, { recursive: true });
  const profileIdentifier = 'codex-global-workspace-write';
  const registeredProfile = await fixture.requestJson('/api/account-profiles', {
    projectId: 'global-account-pool', profileId: profileIdentifier, provider: 'codex', workspaceType: 'BUSINESS',
    authDir: canonicalPath(profileDirectory),
  });
  assert.equal(registeredProfile.status, 201, JSON.stringify(registeredProfile));

  const createdTask = await fixture.requestJson('/api/tasks', {
    clientRequestId: 'global-pool-write-task-1', title: 'Global Pool Write Test',
    prompt: 'Tạo tệp kiểm thử trên lane', taskType: 'UI_ONLY',
  });
  assert.equal(createdTask.status, 201, JSON.stringify(createdTask));
  const taskIdentifier = createdTask.body.task.taskId;
  const approvedGrant = await fixture.requestJson('/api/grants/approve', {
    taskId: taskIdentifier, ownerApprovalOlId: 'OL-2026-12-04-A14',
    slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }],
  });
  assert.equal(approvedGrant.status, 200, JSON.stringify(approvedGrant));
  const dispatchedLane = await fixture.requestJson('/api/lanes/dispatch', {
    taskId: taskIdentifier, laneId: 'lane-global-pool-write',
    role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high',
  });
  assert.equal(dispatchedLane.status, 201, JSON.stringify(dispatchedLane));

  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
  try {
    const writeResponse = await fixture.requestJson('/api/chat/stream', {
      projectId: projectAIdentifier, taskId: taskIdentifier, laneId: 'lane-global-pool-write',
      requestId: 'global-pool-write-chat-1', text: 'Ghi tệp trong lane', title: 'Ghi tệp trong lane',
      mode: 'workspace_write', model: 'gpt-6.2-sol', effort: 'high', fast: false, profileId: profileIdentifier,
    });
    assert.equal(writeResponse.status, 202, JSON.stringify(writeResponse));
    await waitForChatRunStatus(database, writeResponse.body.runId, 'COMPLETED');

    const planResponse = await fixture.requestJson('/api/chat/stream', {
      projectId: projectAIdentifier, taskId: taskIdentifier,
      requestId: 'global-pool-plan-chat-2', text: 'Chỉ đọc để kiểm tra', title: 'Chỉ đọc để kiểm tra',
      mode: 'plan_only', model: 'gpt-6.2-sol', effort: 'high', fast: false, profileId: profileIdentifier,
    });
    assert.equal(planResponse.status, 202, JSON.stringify(planResponse));
    await waitForChatRunStatus(database, planResponse.body.runId, 'COMPLETED');
  } finally {
    database.close();
  }

  assert.equal(capturedRequests.length, 2, `Expected 2 native chat launches, got ${capturedRequests.length}`);
  const [workspaceWriteRequest, planOnlyRequest] = capturedRequests;
  assert.ok(workspaceWriteRequest.commandArguments.includes('workspace-write'));
  if (process.platform === 'win32') {
    assert.ok(workspaceWriteRequest.commandArguments.includes('windows.sandbox="unelevated"'));
    assert.ok(workspaceWriteRequest.commandArguments.includes('approval_policy="never"'));
  }
  assert.ok(planOnlyRequest.commandArguments.includes('read-only'));
  assert.equal(planOnlyRequest.commandArguments.includes('windows.sandbox="unelevated"'), false);
  assert.equal(planOnlyRequest.commandArguments.includes('approval_policy="never"'), false);
});

// Kiểm runner báo ERR_CHAT_PROVIDER_NO_OUTPUT thay vì hoàn tất rỗng khi CLI thoát 0 với stderr no output produced (OL-2026-12-04-A16).
test('OL-2026-12-04-A16 · createWindowsChatProcessRunner báo ERR_CHAT_PROVIDER_NO_OUTPUT khi agy thoát 0 mà 0 byte stdout', async () => {
  const { outcome, outputChunks } = await runWindowsChatRunnerFixture({
    stderrText: 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.\n',
    exitCode: 0,
    stdoutText: '',
  });
  assert.deepEqual(outputChunks, []);
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.noOutputDiagnostic, 'ERR_CHAT_PROVIDER_NO_OUTPUT');
});

// Kiểm ma trận 4 tổ hợp (Plan Only / Workspace Write) × (An toàn / Toàn quyền) cho Antigravity và từ chối accessLevel lạ (OL-2026-12-04-A17).
test('OL-2026-12-04-A17 · resolveAntigravityPermissionSettings và buildAntigravityWindowsSubsystemChatLaunch áp đúng 4 tổ hợp quyền', async () => {
  const {
    ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS,
    ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS,
    ANTIGRAVITY_WORKSPACE_WRITE_FULL_ACCESS_SETTINGS,
    ANTIGRAVITY_WORKSPACE_WRITE_SAFE_SETTINGS,
    buildAntigravityWindowsSubsystemChatLaunch,
    resolveAntigravityPermissionSettings,
  } = await import('../src/core/antigravity_windows_subsystem_transport.mjs');

  assert.equal(resolveAntigravityPermissionSettings({ workspaceWrite: false, accessLevel: 'safe' }), ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS);
  assert.equal(resolveAntigravityPermissionSettings({ workspaceWrite: false, accessLevel: 'full' }), ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS);
  assert.equal(resolveAntigravityPermissionSettings({ workspaceWrite: true, accessLevel: 'safe' }), ANTIGRAVITY_WORKSPACE_WRITE_SAFE_SETTINGS);
  assert.equal(resolveAntigravityPermissionSettings({ workspaceWrite: true, accessLevel: 'full' }), ANTIGRAVITY_WORKSPACE_WRITE_FULL_ACCESS_SETTINGS);

  const readOnlySafe = JSON.parse(ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS);
  assert.ok(readOnlySafe.permissions.allow.includes('read_file(*)'));
  assert.ok(readOnlySafe.permissions.deny.includes('command(*)'));
  assert.ok(readOnlySafe.permissions.deny.includes('write_file(*)'));

  const readOnlyFull = JSON.parse(ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS);
  assert.ok(readOnlyFull.permissions.allow.includes('read_file(*)'));
  assert.ok(readOnlyFull.permissions.allow.includes('command(*)'));
  assert.ok(readOnlyFull.permissions.deny.includes('write_file(*)'));
  assert.ok(readOnlyFull.permissions.deny.includes('command(rm*)'));

  const registration = {
    distributionName: 'Harness-AGY-Slot-1',
    linuxUser: 'harness-pilot',
    accountDigest: 'a'.repeat(64),
    usePackagedHelpers: true,
  };
  const planFullLaunch = buildAntigravityWindowsSubsystemChatLaunch(registration, {
    runId: 'run-plan-full', linuxWorkingDirectory: '/mnt/d/project', model: 'gemini-4-neon', effort: 'high',
    workspaceWrite: false, accessLevel: 'full',
  });
  assert.ok(planFullLaunch.commandArguments.includes('plan'));
  assert.ok(planFullLaunch.commandArguments.includes(ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS));

  const writeFullLaunch = buildAntigravityWindowsSubsystemChatLaunch(registration, {
    runId: 'run-write-full', linuxWorkingDirectory: '/mnt/d/lane', model: 'gemini-4-neon', effort: 'high',
    workspaceWrite: true, accessLevel: 'full',
  });
  assert.ok(writeFullLaunch.commandArguments.includes('auto'));
  assert.ok(writeFullLaunch.commandArguments.includes(ANTIGRAVITY_WORKSPACE_WRITE_FULL_ACCESS_SETTINGS));
});
