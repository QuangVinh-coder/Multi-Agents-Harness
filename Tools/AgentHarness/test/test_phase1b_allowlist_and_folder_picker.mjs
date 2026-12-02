import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHttpHarnessServer } from '../src/controllers/hypertext_transfer_protocol_controller.mjs';
import {
  SCOPED_PROJECT_TRACKING_MODE,
  isProjectFileAllowed,
  isScopedProjectFileExcluded,
  normalizeWorkspaceTrackingPolicy,
} from '../src/core/workspace_isolation.mjs';

const executeFileAsync = promisify(execFile);
const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = filePath.resolve(testDirectory, '../../..');
const modelPolicyPath = filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json');
const serverEntrypointPath = filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'server.mjs');
const canonicalPath = fileSystem.realpathSync.native;

/** Tạo thư mục dự án tạm, thư mục dữ liệu và xác thực sạch cho một ca kiểm thử. */
function createIsolatedFixtureDirectories(prefix) {
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  const projectDirectory = filePath.join(baseDirectory, 'project');
  const dataDirectory = filePath.join(baseDirectory, 'data');
  const authenticationDirectory = filePath.join(baseDirectory, 'authentication');
  for (const directory of [projectDirectory, dataDirectory, authenticationDirectory]) {
    fileSystem.mkdirSync(directory, { recursive: true });
  }
  return { baseDirectory, projectDirectory, dataDirectory, authenticationDirectory };
}

/** Ghi một tệp văn bản hoặc nhị phân trong thư mục dự án, tự tạo thư mục cha nếu cần. */
function writeProjectFixtureFile(projectDirectory, relativePath, content) {
  const absolutePath = filePath.join(projectDirectory, ...relativePath.split('/'));
  fileSystem.mkdirSync(filePath.dirname(absolutePath), { recursive: true });
  fileSystem.writeFileSync(absolutePath, content);
}

/** Khởi chạy server HTTP cục bộ và đăng nhập sẵn phiên Owner. */
async function startOwnerServer(options) {
  const ownerPasscode = randomUUID();
  const application = createHttpHarnessServer({ ...options, expectedPassword: ownerPasscode });
  const listening = once(application.server, 'listening');
  application.server.listen(0, '127.0.0.1');
  await listening;
  const serverUrl = `http://127.0.0.1:${application.server.address().port}`;
  const loginResponse = await fetch(`${serverUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: serverUrl, Connection: 'close' },
    body: JSON.stringify({ username: 'owner', password: ownerPasscode }),
  });
  const loginBody = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
  const token = loginBody.token;

  /** Gọi route JSON cục bộ bằng Bearer token của phiên Owner. */
  async function requestJson(endpoint, body) {
    const response = await fetch(`${serverUrl}${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        Connection: 'close',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    return { status: response.status, body: await response.json() };
  }

  return { application, serverUrl, token, requestJson };
}

test('1B-1 · AUD3-04 Scoped Project Tracking Policy filters VCS/build/secrets/oversized and preserves Unity .meta rewind', async () => {
  assert.deepEqual(normalizeWorkspaceTrackingPolicy(SCOPED_PROJECT_TRACKING_MODE), {
    mode: SCOPED_PROJECT_TRACKING_MODE,
    allowlist: new Set(),
  });
  assert.deepEqual(normalizeWorkspaceTrackingPolicy({ mode: SCOPED_PROJECT_TRACKING_MODE, allowlist: [] }), {
    mode: SCOPED_PROJECT_TRACKING_MODE,
    allowlist: new Set(),
  });
  assert.throws(() => normalizeWorkspaceTrackingPolicy({ mode: 'GLOBAL_ALL_DRIVES' }), /ERR_INVALID_ARG_VALUE/);
  assert.throws(() => normalizeWorkspaceTrackingPolicy(['../outside.txt']), /ERR_INVALID_ARG_VALUE/);

  assert.equal(isProjectFileAllowed('owner_local_secret.key', new Set()), false);
  assert.equal(isProjectFileAllowed('vault.dpapi', new Set()), false);
  assert.equal(isProjectFileAllowed('harness_state.db', new Set()), false);
  assert.equal(isProjectFileAllowed('.env.production', new Set()), false);
  assert.equal(isProjectFileAllowed('Assets/Player.cs.meta', new Set(), 'Unity'), true);
  assert.equal(isScopedProjectFileExcluded('dist/bundle.js', 'Node', 'file'), true);
  assert.equal(isScopedProjectFileExcluded('Library/ArtifactDB', 'Unity', 'file'), true);
  assert.equal(isScopedProjectFileExcluded('.git/config', 'Unity', 'file'), true);
  assert.equal(isScopedProjectFileExcluded('.plastic/plastic.workspace', 'Unity', 'file'), true);

  const fixture = createIsolatedFixtureDirectories('harness-1b1-allowlist-');
  writeProjectFixtureFile(fixture.projectDirectory, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.1f1\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Assets/Player.cs', 'public class Player { int health = 100; }\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Assets/Player.cs.meta', 'fileFormatVersion: 2\nguid: 11111111111111111111111111111111\n');
  writeProjectFixtureFile(fixture.projectDirectory, '.git/config', '[core]\n');
  writeProjectFixtureFile(fixture.projectDirectory, '.plastic/plastic.workspace', 'workspace\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Library/cache.dat', 'cache\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Temp/scratch.txt', 'scratch\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Obj/build.o', 'object\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'node_modules/pkg/index.js', 'export default 1;\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'dist/bundle.js', 'console.log(1);\n');
  writeProjectFixtureFile(fixture.projectDirectory, '.env', 'SECRET=1\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'secrets/local.key', 'private-key\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'secrets/protected.dpapi', 'dpapi\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'data/local.db', 'sqlite\n');
  writeProjectFixtureFile(fixture.projectDirectory, 'Assets/oversized_texture.bin', Buffer.alloc(8 * 1024 * 1024 + 64, 0));

  const serverSource = fileSystem.readFileSync(serverEntrypointPath, 'utf8');
  const productionOrchestrationSegment = serverSource.slice(
    serverSource.indexOf('function productionOrchestration'),
    serverSource.indexOf('function preferredPorts'),
  );
  const defaultBranchSegment = productionOrchestrationSegment.slice(0, productionOrchestrationSegment.indexOf('\n  try {'));
  assert.ok(
    defaultBranchSegment.includes('workspaceAllowlist') && defaultBranchSegment.includes('SCOPED_PROJECT_ROOT'),
    'productionOrchestration default branch must configure SCOPED_PROJECT_ROOT workspaceAllowlist',
  );

  let isolatedWorkspaceRoot = null;
  const server = await startOwnerServer({
    repoRoot: fixture.projectDirectory,
    dataDir: fixture.dataDirectory,
    m32: {
      policyPath: modelPolicyPath,
      authRoots: [canonicalPath(fixture.authenticationDirectory)],
      brokerDir: filePath.join(fixture.dataDirectory, 'broker'),
      workspaceAllowlist: { mode: SCOPED_PROJECT_TRACKING_MODE, allowlist: [] },
      executables: { codex: process.execPath },
      windowsM4GuardPath: process.execPath,
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      windowsChatProcessRunner: async (launchInput) => {
        isolatedWorkspaceRoot = launchInput.workingDirectory;
        writeProjectFixtureFile(
          launchInput.workingDirectory,
          'Assets/Player.cs',
          'public class Player { int health = 250; }\n',
        );
        writeProjectFixtureFile(
          launchInput.workingDirectory,
          'Assets/Player.cs.meta',
          'fileFormatVersion: 2\nguid: 22222222222222222222222222222222\n',
        );
        launchInput.onOutput?.('Đã cập nhật Player.cs và Player.cs.meta.');
        return {
          exitCode: 0,
          processExited: true,
          outputDrained: true,
          stopConfirmed: false,
          quotaFailure: null,
        };
      },
    },
  });

  try {
    const policyReply = await server.requestJson('/api/model-policy');
    assert.equal(policyReply.status, 200);
    const projectIdentifier = policyReply.body.projectId;
    const profileDirectory = filePath.join(canonicalPath(fixture.authenticationDirectory), 'codex-scoped');
    fileSystem.mkdirSync(profileDirectory, { recursive: true });
    const registerReply = await server.requestJson('/api/account-profiles', {
      projectId: projectIdentifier,
      profileId: 'codex-scoped',
      provider: 'codex',
      workspaceType: 'PERSONAL',
      authDir: profileDirectory,
    });
    assert.equal(registerReply.status, 201, JSON.stringify(registerReply.body));

    const taskReply = await server.requestJson('/api/tasks', {
      clientRequestId: 'scoped-allowlist-task-1',
      title: 'Scoped tracking test',
      prompt: 'Edit Player.cs',
      taskType: 'UI_ONLY',
    });
    assert.equal(taskReply.status, 201, JSON.stringify(taskReply.body));
    const taskIdentifier = taskReply.body.task.taskId;

    const grantReply = await server.requestJson('/api/grants/approve', {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-02-A02',
      slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }],
    });
    assert.equal(grantReply.status, 200, JSON.stringify(grantReply.body));

    const laneReply = await server.requestJson('/api/lanes/dispatch', {
      taskId: taskIdentifier,
      laneId: 'lane-scoped-unity',
      role: 'EXECUTOR',
      provider: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      workerCount: 1,
    });
    assert.equal(laneReply.status, 201, JSON.stringify(laneReply.body));

    const sendReply = await server.requestJson('/api/chat/stream', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      requestId: 'scoped-allowlist-run-1',
      text: 'Cập nhật Player.cs và Player.cs.meta',
      mode: 'workspace_write',
      laneId: 'lane-scoped-unity',
      model: 'gpt-6.2-sol',
      effort: 'high',
      fast: false,
      profileId: 'codex-scoped',
    });
    assert.equal(sendReply.status, 202, JSON.stringify(sendReply.body));
    const runIdentifier = sendReply.body.runId;
    assert.ok(runIdentifier, JSON.stringify(sendReply.body));

    let historyBody = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const historyReply = await server.requestJson(
        `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
      );
      assert.equal(historyReply.status, 200);
      historyBody = historyReply.body;
      const runRecord = historyBody.runs?.find((item) => item.runId === runIdentifier);
      if (runRecord && runRecord.status === 'COMPLETED') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    assert.ok(isolatedWorkspaceRoot, 'windowsChatProcessRunner must receive isolated workspace directory');
    const preparedManifestPath = filePath.join(
      fixture.dataDirectory,
      'projects',
      projectIdentifier,
      'chat-rewind',
      taskIdentifier,
      runIdentifier,
      'prepared.json',
    );
    assert.ok(fileSystem.existsSync(preparedManifestPath), 'prepared.json must be recorded in SCOPED_PROJECT_ROOT mode');
    const preparedManifest = JSON.parse(fileSystem.readFileSync(preparedManifestPath, 'utf8'));
    const trackedPaths = preparedManifest.files.map((item) => item.relativePath);
    assert.ok(trackedPaths.includes('Assets/Player.cs'));
    assert.ok(trackedPaths.includes('Assets/Player.cs.meta'));
    for (const forbiddenPath of [
      '.git/config',
      '.plastic/plastic.workspace',
      'Library/cache.dat',
      'Temp/scratch.txt',
      'Obj/build.o',
      'node_modules/pkg/index.js',
      'dist/bundle.js',
      '.env',
      'secrets/local.key',
      'secrets/protected.dpapi',
      'data/local.db',
      'Assets/oversized_texture.bin',
    ]) {
      assert.equal(trackedPaths.includes(forbiddenPath), false, `Forbidden path leaked into tracking: ${forbiddenPath}`);
    }

    const userMessage = historyBody.messages.find((item) => item.role === 'USER' && item.source === 'CHAT_V25');
    assert.ok(userMessage, 'user message must exist for rewind');
    const previewReply = await server.requestJson('/api/chat/rewind/preview', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      targetMessageId: userMessage.messageId,
    });
    assert.equal(previewReply.status, 201, JSON.stringify(previewReply.body));
    assert.equal(previewReply.body.filesRestoreAvailable, true, JSON.stringify(previewReply.body));
    const previewFiles = (previewReply.body.fileResults ?? []).map((item) => item.file ?? item.relativePath);
    assert.ok(previewFiles.includes('Assets/Player.cs'));
    assert.ok(previewFiles.includes('Assets/Player.cs.meta'));

    const commitReply = await server.requestJson('/api/chat/rewind', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      previewId: previewReply.body.previewId,
      requestId: 'scoped-allowlist-rewind-1',
      restoreFiles: false,
    });
    assert.equal(commitReply.status, 200, JSON.stringify(commitReply.body));
    assert.equal(commitReply.body.filesKept, true);
    assert.equal(
      fileSystem.readFileSync(filePath.join(isolatedWorkspaceRoot, 'Assets/Player.cs'), 'utf8'),
      'public class Player { int health = 250; }\n',
    );
  } finally {
    await server.application.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('1B-1 · RK-036 Windows real IFileDialog materializes visible top-level window with non-zero MainWindowHandle and cleans up on cancel/abort', {
  skip: process.platform !== 'win32',
}, async () => {
  const fixture = createIsolatedFixtureDirectories('harness-1b1-rk036-');
  const server = await startOwnerServer({
    repoRoot: fixture.projectDirectory,
    dataDir: fixture.dataDirectory,
  });

  /** Dò cửa sổ hộp thoại #32770 thật trên Windows theo tiêu đề và tùy chọn đóng bằng WM_CLOSE. */
  async function inspectRealWindowsDialog(expectedTitle, closeAfterInspect) {
    const inspectScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public struct HarnessInspectRect { public int Left; public int Top; public int Right; public int Bottom; }
public static class HarnessDialogInspector {
  public delegate bool EnumWindowsCallback(IntPtr windowHandle, IntPtr parameter);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr windowHandle);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr windowHandle, StringBuilder buffer, int maximumLength);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr windowHandle, StringBuilder buffer, int maximumLength);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr windowHandle, out HarnessInspectRect rectangle);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr windowHandle, out uint processIdentifier);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr windowHandle, uint messageIdentifier, IntPtr wordParameter, IntPtr longParameter);
}
'@
$targetTitle = $env:HARNESS_INSPECT_TITLE
$shouldClose = $env:HARNESS_INSPECT_CLOSE -eq '1'
$foundDialog = $null
for ($attempt = 0; $attempt -lt 60; $attempt++) {
  $script:matchedDialog = $null
  [void][HarnessDialogInspector]::EnumWindows({
    param($windowHandle, $parameter)
    $titleBuffer = New-Object System.Text.StringBuilder 256
    [void][HarnessDialogInspector]::GetWindowText($windowHandle, $titleBuffer, 256)
    if ($titleBuffer.ToString() -eq $targetTitle) {
      $classBuffer = New-Object System.Text.StringBuilder 64
      [void][HarnessDialogInspector]::GetClassName($windowHandle, $classBuffer, 64)
      $rectangle = New-Object HarnessInspectRect
      [void][HarnessDialogInspector]::GetWindowRect($windowHandle, [ref]$rectangle)
      [uint32]$windowProcessId = 0
      [void][HarnessDialogInspector]::GetWindowThreadProcessId($windowHandle, [ref]$windowProcessId)
      $ownerProcess = Get-Process -Id $windowProcessId -ErrorAction SilentlyContinue
      $script:matchedDialog = [pscustomobject]@{
        windowHandle = $windowHandle.ToInt64()
        className = $classBuffer.ToString()
        title = $titleBuffer.ToString()
        visible = [HarnessDialogInspector]::IsWindowVisible($windowHandle)
        width = ($rectangle.Right - $rectangle.Left)
        height = ($rectangle.Bottom - $rectangle.Top)
        processId = $windowProcessId
        mainWindowHandle = if ($ownerProcess) { $ownerProcess.MainWindowHandle.ToInt64() } else { 0 }
      }
      return $false
    }
    return $true
  }, [IntPtr]::Zero)
  if ($script:matchedDialog -and $script:matchedDialog.visible -and $script:matchedDialog.width -gt 300) {
    $foundDialog = $script:matchedDialog
    if ($shouldClose) {
      [void][HarnessDialogInspector]::SendMessage([IntPtr]$foundDialog.windowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    }
    break
  }
  Start-Sleep -Milliseconds 150
}
if ($null -eq $foundDialog) {
  Write-Output 'null'
} else {
  $foundDialog | ConvertTo-Json -Compress
}
`;
    const { stdout } = await executeFileAsync('powershell.exe', ['-NoProfile', '-Command', inspectScript], {
      encoding: 'utf8',
      timeout: 25_000,
      env: {
        ...process.env,
        HARNESS_INSPECT_TITLE: expectedTitle,
        HARNESS_INSPECT_CLOSE: closeAfterInspect ? '1' : '0',
      },
    });
    return JSON.parse(stdout.trim());
  }

  /** Kiểm tra tiến trình theo PID đã thoát sạch khỏi hệ điều hành hay chưa. */
  function isProcessAlive(processIdentifier) {
    try {
      process.kill(processIdentifier, 0);
      return true;
    } catch {
      return false;
    }
  }

  try {
    const cancelTitle = `RK-036-Cancel-${Date.now()}`;
    const pickPromise = fetch(`${server.serverUrl}/api/system/pick-folder`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
        Connection: 'close',
      },
      body: JSON.stringify({ title: cancelTitle }),
    });
    const dialogInformation = await inspectRealWindowsDialog(cancelTitle, true);
    assert.ok(dialogInformation, 'Real Windows #32770 folder picker dialog must appear');
    assert.equal(dialogInformation.className, '#32770');
    assert.equal(dialogInformation.title, cancelTitle);
    assert.equal(dialogInformation.visible, true);
    assert.ok(dialogInformation.width > 300 && dialogInformation.height > 200);
    assert.notEqual(dialogInformation.mainWindowHandle, 0, 'RK-036 regression: MainWindowHandle must be non-zero');

    const pickResponse = await pickPromise;
    assert.equal(pickResponse.status, 200);
    assert.deepEqual(await pickResponse.json(), { ok: true, status: 200, cancelled: true, path: null });

    const abortTitle = `RK-036-Abort-${Date.now()}`;
    const abortController = new AbortController();
    const abortedPromise = fetch(`${server.serverUrl}/api/system/pick-folder`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
        Connection: 'close',
      },
      body: JSON.stringify({ title: abortTitle }),
      signal: abortController.signal,
    }).catch(() => null);
    const abortDialogInformation = await inspectRealWindowsDialog(abortTitle, false);
    assert.ok(abortDialogInformation, 'Second real Windows folder picker dialog must appear before abort');
    abortController.abort();
    await abortedPromise;

    let exitedAfterAbort = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (!isProcessAlive(abortDialogInformation.processId)) {
        exitedAfterAbort = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(exitedAfterAbort, true, `Picker process ${abortDialogInformation.processId} must terminate cleanly after HTTP abort`);
  } finally {
    await server.application.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});
