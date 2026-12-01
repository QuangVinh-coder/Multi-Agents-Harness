/**
 * Kiểm thử Phase 0 Slice 0C — Cô lập bảo mật Remote Access và chặn đọc tệp tùy ý cục bộ.
 * Bảo vệ các tiêu chí nghiệm thu P0-AC-07 (AUD3-07 / N13) và P0-AC-08 (F-16 / N14).
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import hypertextTransferProtocol from 'node:http';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createHttpHarnessServer } from '../src/controllers/hypertext_transfer_protocol_controller.mjs';
import {
  createRemoteAccessController,
  isAllowedRemoteHostHeader,
  isLoopbackHostHeader,
} from '../src/controllers/remote_access.mjs';

const REPOSITORY_ROOT = filePath.resolve(import.meta.dirname, '..', '..', '..');
const FIXTURE_PASSCODE = 'phase0-slice0c-passcode-not-a-real-secret';

/** Tạo thư mục tạm riêng cho mỗi ca kiểm thử; caller chịu trách nhiệm đóng server/SQLite trước khi gọi cleanup. */
function createTemporaryDirectory() {
  const workspaceDirectory = fileSystem.realpathSync.native(
    fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-phase0-slice0c-')),
  );
  return {
    directoryPath: workspaceDirectory,
    cleanup() {
      fileSystem.rmSync(workspaceDirectory, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Gửi yêu cầu HTTP trực tiếp tới loopback với toàn quyền kiểm soát header để kiểm thử biên bảo mật. */
function sendHypertextTransferProtocolRequest({ port, requestPath, method = 'GET', headers = {}, bodyText = null }) {
  return new Promise((resolve, reject) => {
    const request = hypertextTransferProtocol.request({
      hostname: '127.0.0.1',
      port,
      path: requestPath,
      method,
      headers: { Connection: 'close', ...headers },
      agent: false,
      signal: AbortSignal.timeout(5_000),
    }, (response) => {
      response.setEncoding('utf8');
      let responseText = '';
      response.on('data', (chunk) => { responseText += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        let parsedBody = null;
        try {
          parsedBody = JSON.parse(responseText);
        } catch {
          parsedBody = responseText;
        }
        resolve({ status: response.statusCode, headers: response.headers, body: parsedBody, rawText: responseText });
      });
    });
    request.on('error', reject);
    if (bodyText !== null) request.write(bodyText);
    request.end();
  });
}

test('P0-AC-07 · AUD3-07 rejects client-supplied keepAwakePath and UNC paths on /api/remote/status', async () => {
  const temporaryHandle = createTemporaryDirectory();
  const temporaryDirectory = temporaryHandle.directoryPath;
  const dataDirectory = filePath.join(temporaryDirectory, 'data');
  const outsideDirectory = filePath.join(temporaryDirectory, 'outside-secret-area');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(outsideDirectory, { recursive: true });

  const outsideStateFilePath = filePath.join(outsideDirectory, 'external_keepawake_state.json');
  fileSystem.writeFileSync(outsideStateFilePath, JSON.stringify({
    pid: process.pid,
    mode: 'ExternalCanaryLeak',
    busyNames: ['CANARY_OUTSIDE_DATA_DIRECTORY'],
  }), 'utf8');

  const internalKeepAwakeStatePath = filePath.join(dataDirectory, 'keepawake_state.json');
  fileSystem.writeFileSync(internalKeepAwakeStatePath, JSON.stringify({
    pid: process.pid,
    mode: 'InternalSafeState',
    busyNames: [],
  }), 'utf8');

  const application = createHttpHarnessServer({
    repoRoot: REPOSITORY_ROOT,
    dataDir: dataDirectory,
    expectedPassword: FIXTURE_PASSCODE,
    keepAwakeStatePath: internalKeepAwakeStatePath,
    remoteControlRunner: () => ({ status: 1, stdout: '', stderr: 'offline-fixture' }),
  });
  try {
    const listeningReady = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listeningReady;

    const localPort = application.server.address().port;
    const loginResponse = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: { Host: `127.0.0.1:${localPort}`, 'Content-Type': 'application/json' },
      bodyText: JSON.stringify({ username: 'owner', password: FIXTURE_PASSCODE }),
    });
    assert.equal(loginResponse.status, 200, JSON.stringify(loginResponse.body));
    const ownerToken = loginResponse.body.token;

    // Chặn hoàn toàn đường dẫn cục bộ ngoài dataDir truyền qua query keepAwakePath.
    const arbitraryPathResponse = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: `/api/remote/status?keepAwakePath=${encodeURIComponent(outsideStateFilePath)}`,
      method: 'GET',
      headers: { Host: `127.0.0.1:${localPort}`, Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(arbitraryPathResponse.status, 400, JSON.stringify(arbitraryPathResponse.body));
    assert.equal(arbitraryPathResponse.body.error, 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED');
    assert.equal(arbitraryPathResponse.rawText.includes('ExternalCanaryLeak'), false);
    assert.equal(arbitraryPathResponse.rawText.includes('CANARY_OUTSIDE_DATA_DIRECTORY'), false);

    // Chặn đường dẫn UNC có thể kích hoạt truy cập mạng SMB/NTLM ra ngoài.
    const universalNamingConventionPathResponse = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: `/api/remote/status?keepAwakePath=${encodeURIComponent('\\\\127.0.0.1\\share\\keepawake_state.json')}`,
      method: 'GET',
      headers: { Host: `127.0.0.1:${localPort}`, Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(universalNamingConventionPathResponse.status, 400, JSON.stringify(universalNamingConventionPathResponse.body));
    assert.equal(universalNamingConventionPathResponse.body.error, 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED');

    // Chặn luôn khi gọi trực tiếp engine với keepAwakePath từ caller.
    const directEngineResult = application.engine.getRemoteControlStatus(ownerToken, {
      keepAwakePath: outsideStateFilePath,
    });
    assert.equal(directEngineResult.ok, false);
    assert.equal(directEngineResult.status, 400);
    assert.equal(directEngineResult.error, 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED');

    // Yêu cầu hợp lệ không truyền keepAwakePath vẫn đọc đúng tệp nội bộ đã cấu hình.
    const legitimateStatusResponse = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: '/api/remote/status',
      method: 'GET',
      headers: { Host: `127.0.0.1:${localPort}`, Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(legitimateStatusResponse.status, 200, JSON.stringify(legitimateStatusResponse.body));
    assert.equal(legitimateStatusResponse.body.keepAwake.mode, 'InternalSafeState');
  } finally {
    await application.close();
    temporaryHandle.cleanup();
  }
});

test('P0-AC-08 · F-16 hardens remote pickFolder, login Content-Type/Origin/rate-limit, token revocation and IPv6 loopback', async () => {
  const temporaryHandle = createTemporaryDirectory();
  const temporaryDirectory = temporaryHandle.directoryPath;
  const dataDirectory = filePath.join(temporaryDirectory, 'data');
  const remoteDataDirectory = filePath.join(temporaryDirectory, 'remote-data');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(remoteDataDirectory, { recursive: true });

  let folderPickerCallCount = 0;
  const fakeNetworkInterfaces = () => ({
    Tailscale: [{ address: '100.80.1.2', family: 'IPv4', internal: false }],
  });

  const application = createHttpHarnessServer({
    repoRoot: REPOSITORY_ROOT,
    dataDir: dataDirectory,
    expectedPassword: FIXTURE_PASSCODE,
    system: {
      networkInterfaces: fakeNetworkInterfaces,
      pickFolder: async () => {
        folderPickerCallCount += 1;
        return { path: temporaryDirectory };
      },
    },
  });
  const remoteApplication = createHttpHarnessServer({
    repoRoot: REPOSITORY_ROOT,
    dataDir: remoteDataDirectory,
    expectedPassword: FIXTURE_PASSCODE,
    system: {
      networkInterfaces: fakeNetworkInterfaces,
      pickFolder: async () => {
        folderPickerCallCount += 1;
        return { path: temporaryDirectory };
      },
    },
  });
  let dummyPrimaryServer = null;
  let remoteController = null;

  try {
    const listeningReady = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listeningReady;

    const localPort = application.server.address().port;
    const localHost = `127.0.0.1:${localPort}`;

    // 1. Kiểm tra từ chối Content-Type không phải application/json và Origin ngoại lai trên /api/auth/login.
    const textPlainLogin = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: { Host: localHost, 'Content-Type': 'text/plain' },
      bodyText: JSON.stringify({ username: 'owner', password: FIXTURE_PASSCODE }),
    });
    assert.equal(textPlainLogin.status, 415, JSON.stringify(textPlainLogin.body));
    assert.equal(textPlainLogin.body.error, 'ERROR_UNSUPPORTED_MEDIA_TYPE');

    const foreignOriginLogin = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: {
        Host: localHost,
        'Content-Type': 'application/json',
        Origin: 'https://evil-cross-site.example',
      },
      bodyText: JSON.stringify({ username: 'owner', password: FIXTURE_PASSCODE }),
    });
    assert.equal(foreignOriginLogin.status, 403, JSON.stringify(foreignOriginLogin.body));
    assert.equal(foreignOriginLogin.body.error, 'ERROR_INVALID_ORIGIN');

    // 2. Kiểm tra giới hạn tần suất brute-force trên /api/auth/login (5 lần sai -> lần thứ 6 trả 429 không ghi SQLite).
    for (let attemptIndex = 0; attemptIndex < 5; attemptIndex += 1) {
      const failedLogin = await sendHypertextTransferProtocolRequest({
        port: localPort,
        requestPath: '/api/auth/login',
        method: 'POST',
        headers: { Host: localHost, 'Content-Type': 'application/json', Origin: `http://${localHost}` },
        bodyText: JSON.stringify({ username: 'owner', password: `wrong-attempt-${attemptIndex}` }),
      });
      assert.equal(failedLogin.status, 401, JSON.stringify(failedLogin.body));
    }

    const databaseBeforeThrottle = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    const unauthorizedAuditCountBefore = databaseBeforeThrottle.prepare(
      "SELECT COUNT(*) AS total FROM audit_events WHERE action = 'LOGIN' AND outcome = 'UNAUTHORIZED'",
    ).get().total;
    databaseBeforeThrottle.close();

    const rateLimitedLogin = await sendHypertextTransferProtocolRequest({
      port: localPort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: { Host: localHost, 'Content-Type': 'application/json', Origin: `http://${localHost}` },
      bodyText: JSON.stringify({ username: 'owner', password: FIXTURE_PASSCODE }),
    });
    assert.equal(rateLimitedLogin.status, 429, JSON.stringify(rateLimitedLogin.body));
    assert.equal(rateLimitedLogin.body.error, 'ERROR_AUTHENTICATION_RATE_LIMITED');

    const databaseAfterThrottle = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    const unauthorizedAuditCountAfter = databaseAfterThrottle.prepare(
      "SELECT COUNT(*) AS total FROM audit_events WHERE action = 'LOGIN' AND outcome = 'UNAUTHORIZED'",
    ).get().total;
    databaseAfterThrottle.close();
    assert.equal(unauthorizedAuditCountAfter, unauthorizedAuditCountBefore);

    // Mở server thứ hai với cửa sổ sạch để kiểm tra Remote pickFolder và thu hồi token tức thì khi tắt Remote.
    const remoteListeningReady = once(remoteApplication.server, 'listening');
    remoteApplication.server.listen(0, '127.0.0.1');
    await remoteListeningReady;

    const secondLocalPort = remoteApplication.server.address().port;
    const secondLocalHost = `127.0.0.1:${secondLocalPort}`;
    const localLogin = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: { Host: secondLocalHost, 'Content-Type': 'application/json', Origin: `http://${secondLocalHost}` },
      bodyText: JSON.stringify({ username: 'owner', password: FIXTURE_PASSCODE }),
    });
    assert.equal(localLogin.status, 200, JSON.stringify(localLogin.body));
    const localToken = localLogin.body.token;

    // Bật Remote Access và đăng nhập từ kênh Remote bằng khóa owner_local_secret.key.
    const enableRemoteResponse = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/remote/web-access',
      method: 'POST',
      headers: { Host: secondLocalHost, 'Content-Type': 'application/json', Authorization: `Bearer ${localToken}` },
      bodyText: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableRemoteResponse.status, 200, JSON.stringify(enableRemoteResponse.body));
    const remoteUniformResourceLocator = new URL(enableRemoteResponse.body.preferredUrl);
    const remotePort = Number(remoteUniformResourceLocator.port);
    const remoteHost = `100.80.1.2:${remotePort}`;
    const ownerRemoteKey = fileSystem.readFileSync(filePath.join(remoteDataDirectory, 'owner_local_secret.key'), 'utf8').trim();

    const remoteLoginResponse = await sendHypertextTransferProtocolRequest({
      port: remotePort,
      requestPath: '/api/auth/login',
      method: 'POST',
      headers: { Host: remoteHost, 'Content-Type': 'application/json', Origin: `http://${remoteHost}` },
      bodyText: JSON.stringify({ username: 'owner', password: ownerRemoteKey }),
    });
    assert.equal(remoteLoginResponse.status, 200, JSON.stringify(remoteLoginResponse.body));
    const remoteToken = remoteLoginResponse.body.token;

    // 3. Kênh Remote tuyệt đối không được kích hoạt hộp thoại chọn thư mục trên desktop máy Owner.
    const remotePickFolderResponse = await sendHypertextTransferProtocolRequest({
      port: remotePort,
      requestPath: '/api/system/pick-folder',
      method: 'POST',
      headers: { Host: remoteHost, 'Content-Type': 'application/json', Authorization: `Bearer ${remoteToken}` },
      bodyText: JSON.stringify({}),
    });
    assert.equal(remotePickFolderResponse.status, 403, JSON.stringify(remotePickFolderResponse.body));
    assert.equal(remotePickFolderResponse.body.error, 'ERROR_REMOTE_FOLDER_PICKER_FORBIDDEN');
    assert.equal(folderPickerCallCount, 0);

    // Kênh Local vẫn mở được hộp thoại chọn thư mục bình thường.
    const localPickFolderResponse = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/system/pick-folder',
      method: 'POST',
      headers: { Host: secondLocalHost, 'Content-Type': 'application/json', Authorization: `Bearer ${localToken}` },
      bodyText: JSON.stringify({}),
    });
    assert.equal(localPickFolderResponse.status, 200, JSON.stringify(localPickFolderResponse.body));
    assert.equal(folderPickerCallCount, 1);

    // 4. Tắt Remote Access phải thu hồi ngay mọi session token cấp qua Remote, đồng thời giữ phiên Local hoạt động.
    const disableRemoteResponse = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/remote/web-access',
      method: 'POST',
      headers: { Host: secondLocalHost, 'Content-Type': 'application/json', Authorization: `Bearer ${localToken}` },
      bodyText: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRemoteResponse.status, 200, JSON.stringify(disableRemoteResponse.body));
    assert.equal(disableRemoteResponse.body.enabled, false);

    const revokedRemoteTokenCheck = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/state',
      method: 'GET',
      headers: { Host: secondLocalHost, Authorization: `Bearer ${remoteToken}` },
    });
    assert.equal(revokedRemoteTokenCheck.status, 401, JSON.stringify(revokedRemoteTokenCheck.body));

    const localTokenStillAlive = await sendHypertextTransferProtocolRequest({
      port: secondLocalPort,
      requestPath: '/api/state',
      method: 'GET',
      headers: { Host: secondLocalHost, Authorization: `Bearer ${localToken}` },
    });
    assert.equal(localTokenStillAlive.status, 200);

    // 5. Kiểm tra IPv6 loopback [::1] và giới hạn cổng hợp lệ (1..65535).
    assert.equal(isLoopbackHostHeader('[::1]'), true);
    assert.equal(isLoopbackHostHeader('[::1]:4790'), true);
    assert.equal(isLoopbackHostHeader('127.0.0.1:4790'), true);
    assert.equal(isLoopbackHostHeader('localhost:4790'), true);
    assert.equal(isLoopbackHostHeader('[::1]:0'), false);
    assert.equal(isLoopbackHostHeader('[::1]:99999'), false);
    assert.equal(isLoopbackHostHeader('127.0.0.1:70000'), false);
    assert.equal(isLoopbackHostHeader('[::2]:4790'), false);
    assert.equal(isAllowedRemoteHostHeader('[::1]:4790', { remoteEnabled: true }), true);

    // 6. Kiểm tra companion server giữ listener lỗi sau khi mở cổng để tránh crash tiến trình.
    dummyPrimaryServer = hypertextTransferProtocol.createServer((_request, response) => response.end('ok'));
    const primaryReady = once(dummyPrimaryServer, 'listening');
    dummyPrimaryServer.listen(0, '127.0.0.1');
    await primaryReady;
    let capturedCompanionServer = null;
    const originalCreateServer = hypertextTransferProtocol.createServer;
    remoteController = createRemoteAccessController({
      server: dummyPrimaryServer,
      engine: {
        requireOwner: () => ({ ok: true, session: { username: 'owner' } }),
        prepareRemoteLogin: () => {},
        revokeRemoteSessions: () => {},
      },
      serveRequest: (_request, response) => response.end('ok'),
      system: { networkInterfaces: fakeNetworkInterfaces },
    });
    hypertextTransferProtocol.createServer = function interceptedCreateServer(...argumentsList) {
      const createdServer = originalCreateServer.apply(this, argumentsList);
      capturedCompanionServer = createdServer;
      return createdServer;
    };
    try {
      const controllerEnabled = await remoteController.setEnabled('owner-token', { enabled: true });
      assert.equal(controllerEnabled.ok, true);
    } finally {
      hypertextTransferProtocol.createServer = originalCreateServer;
    }
    assert.ok(capturedCompanionServer);
    assert.ok(capturedCompanionServer.listenerCount('error') >= 1);
    // Phát một lỗi giả lập trên companion đang chạy không được gây uncaughtException làm sập tiến trình.
    assert.doesNotThrow(() => {
      capturedCompanionServer.emit('error', new Error('Simulated runtime socket error'));
    });
  } finally {
    if (remoteController) await remoteController.close();
    if (dummyPrimaryServer) await new Promise((resolve) => dummyPrimaryServer.close(() => resolve()));
    await remoteApplication.close();
    await application.close();
    temporaryHandle.cleanup();
  }
});
