/**
 * Nối phép đo hạn mức Antigravity trên Windows với hồ sơ Linux mà quản trị viên đã khai báo.
 * Mỗi thư mục hồ sơ Windows dẫn tới một bản Linux và một tài khoản Google đã xác nhận.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify, TextDecoder } from 'node:util';
import { createFileSystemError, ensureTreeDirectory, requirePhysicalDirectory,
  writeFileAtomicallyOnSameVolume } from './safe_file_system_operation.mjs';
import { runBoundedCli } from './usage_probes.mjs';

const ACCOUNT_DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const DISTRIBUTION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const LINUX_USER_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const MAXIMUM_REGISTERED_PROFILES = 32;
const WINDOWS_SUBSYSTEM_COMMAND_TIMEOUT_MILLISECONDS = 5_000;
const WINDOWS_SUBSYSTEM_IDENTITY_PROBE_TIMEOUT_MILLISECONDS = 15_000;
const WINDOWS_SUBSYSTEM_ACCOUNT_INSPECT_TIMEOUT_MILLISECONDS = 22_000;
const WINDOWS_SUBSYSTEM_DISTRIBUTION_CREATION_TIMEOUT_MILLISECONDS = 10 * 60_000;
const WINDOWS_SUBSYSTEM_SIGN_IN_TIMEOUT_MILLISECONDS = 5 * 60_000;
const WINDOWS_SUBSYSTEM_AUTHORIZATION_URL_TIMEOUT_MILLISECONDS = 40_000;
const WINDOWS_SUBSYSTEM_SIGN_IN_VERIFICATION_TIMEOUT_MILLISECONDS = 35_000;
const WINDOWS_SUBSYSTEM_SIGN_IN_STOP_GRACE_MILLISECONDS = 2_000;
const WINDOWS_SUBSYSTEM_SIGN_IN_OUTPUT_LIMIT = 32 * 1024;
// GNU tar áp dụng mẫu ngay trong distro nguồn, trước khi luồng archive đi qua Windows.
const ROOT_FILE_SYSTEM_EXCLUSIONS = Object.freeze([
  './home/*/.gemini', './home/*/.config/antigravity', './home/*/.local/state/harness-wsl-pilot',
  './root/.gemini', './root/.config/antigravity', './root/.local/state/harness-wsl-pilot',
  './tmp/*', './proc/*', './sys/*', './dev/*', './run/*', './mnt/*',
  // Áp dụng cùng quy tắc cho tài khoản có home ngoài /home và /root.
  '.gemini', '.config/antigravity', '.local/state/harness-wsl-pilot',
  // Giữ tệp phiên ngoài archive ngay cả khi cấu hình agy chuyển sang thư mục khác.
  'antigravity-oauth-token', 'credential-user-scope', 'verified-account.json', 'account_metadata.json',
]);
const WINDOWS_SUBSYSTEM_CONFIGURATION_FILENAME = 'antigravity-wsl-profiles.json';
const runWindowsSubsystemCommand = promisify(execFile);
const chatCapabilityCaches = new WeakMap();
export const NATIVE_ANTIGRAVITY_PROFILE_IDENTIFIER = 'antigravity-windows-local';
// Khóa rõ command(*) và write_file(*) ở chế độ chỉ đọc an toàn bằng đúng khóa quyền thật của agy 1.5.24.
export const ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['read_file(*)'],
    deny: ['command(*)', 'write_file(*)'],
  },
});
// Ở Plan Only + Toàn quyền, mở toàn quyền đọc/quét dự án (kể cả lệnh ghép ls/find/rg) nhưng khóa cứng write_file(*) và lệnh sửa/xóa tệp.
export const ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['read_file(*)', 'command(*)', 'read_url(*)'],
    deny: [
      'write_file(*)',
      'command(rm*)', 'command(mv*)', 'command(cp*)', 'command(mkdir*)', 'command(rmdir*)',
      'command(touch*)', 'command(chmod*)', 'command(chown*)', 'command(sed*)', 'command(tee*)',
      'command(dd*)', 'command(git commit*)', 'command(git push*)', 'command(git reset*)',
      'command(git checkout*)', 'command(git clean*)', 'command(git merge*)',
      'command(git rebase*)', 'command(cm checkin*)', 'command(cm undo*)',
    ],
  },
});
// Ở Workspace Write + An toàn (trong làn cách ly), cho đọc/ghi/chạy lệnh nhưng chặn đẩy remote và lệnh phá hủy hệ thống.
export const ANTIGRAVITY_WORKSPACE_WRITE_SAFE_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['read_file(*)', 'write_file(*)', 'command(*)'],
    deny: ['command(git push*)', 'command(cm checkin*)', 'command(rm -rf /*)', 'command(sudo*)'],
  },
});
// Ở Workspace Write + Toàn quyền (trong làn cách ly), mở toàn quyền lệnh, đọc/ghi và mạng trong sandbox của làn.
export const ANTIGRAVITY_WORKSPACE_WRITE_FULL_ACCESS_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'download_url(*)'],
  },
});

/** Chọn chuỗi JSON --settings tương ứng giữa chế độ chỉ đọc/ghi làn và mức quyền An toàn/Toàn quyền. */
export function resolveAntigravityPermissionSettings({ workspaceWrite = false, accessLevel = 'safe' } = {}) {
  const fullAccess = accessLevel === 'full';
  if (workspaceWrite) {
    return fullAccess
      ? ANTIGRAVITY_WORKSPACE_WRITE_FULL_ACCESS_SETTINGS
      : ANTIGRAVITY_WORKSPACE_WRITE_SAFE_SETTINGS;
  }
  return fullAccess
    ? ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS
    : ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS;
}
const CHAT_RUNTIME_LIMIT = '30m';
const CHAT_STOP_TIMEOUT_MILLISECONDS = 5_000;
const CHAT_HELP_TIMEOUT_MILLISECONDS = 4_000;
const CHAT_HELP_OUTPUT_BYTES = 32 * 1024;
export const REPOSITORY_WSL_HELPER_SCRIPTS = Object.freeze({
  launcherRelativePath: 'Tools/AgentHarness/scripts/wsl/harness_wsl_run_in_profile.sh',
  identityProbeRelativePath: 'Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py',
});
const CHAT_REQUIRED_OPTIONS = Object.freeze([
  '--mode', '--sandbox', '--disable-slash-commands', '--model', '--effort', '--input-format', '--print',
]);
const CHAT_IDENTITY_GATE = [
  'import json, os, subprocess, sys',
  'try:',
  '    result = subprocess.run([sys.executable, sys.argv[1]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True)',
  '    identity = json.loads(result.stdout)',
  'except Exception:',
  '    raise SystemExit(78)',
  'if identity.get("identity_digest") != sys.argv[2]:',
  '    raise SystemExit(77)',
  'launcher = sys.argv[3]',
  'os.execv(launcher, [launcher, *sys.argv[4:]])',
].join('\n');
const PACKAGED_CHAT_IDENTITY_GATE = [
  'import json, os, subprocess, sys',
  'try:',
  '    result = subprocess.run([sys.executable, "-c", sys.argv[1]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True)',
  '    identity = json.loads(result.stdout)',
  'except Exception:',
  '    raise SystemExit(78)',
  'if identity.get("identity_digest") != sys.argv[2]:',
  '    raise SystemExit(77)',
  'os.execv(sys.argv[3], sys.argv[3:])',
].join('\n');
// Dùng cùng cổng cho hai kiểu cài đặt. Chỉ mã băm được xét và đầu ra của đầu dò nằm trong Linux.
const PACKAGED_QUOTA_IDENTITY_GATE = [
  'import json, os, re, subprocess, sys',
  'probe_kind, probe_source, expected_digest = sys.argv[1:4]',
  'try:',
  '    probe_arguments = ["-B", "-c", probe_source] if probe_kind == "packaged" else ["-B", probe_source]',
  '    result = subprocess.run([sys.executable, *probe_arguments], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True)',
  '    digest = json.loads(result.stdout).get("identity_digest")',
  '    if not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest):',
  '        raise ValueError("invalid identity digest")',
  'except Exception:',
  '    raise SystemExit(78)',
  'if digest != expected_digest:',
  '    raise SystemExit(77)',
  'os.execv(sys.argv[4], sys.argv[4:])',
].join('\n');
const LINUX_EXECUTABLE_GUARD = [
  'set -eu',
  'PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"',
  'executable="$1"',
  'shift',
  'if [ -z "$executable" ]; then executable="$(command -v agy)"; fi',
  'executable="$(/usr/bin/realpath -e -- "$executable")"',
  'case "$executable" in /mnt/*|*.[eE][xX][eE]) exit 67;; esac',
  'if [ "$(/usr/bin/head -c 2 -- "$executable")" = MZ ]; then exit 67; fi',
  'exec "$executable" "$@"',
].join('\n');

/** Dùng WSL của hệ thống qua đường dẫn tuyệt đối, không tìm theo PATH của dự án. */
function windowsSubsystemExecutable() {
  return filePath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
}

/** Chạy một lệnh WSL giới hạn với danh sách đối số cố định và giữ nguyên byte đầu ra. */
async function executeWindowsSubsystemCommand(
  commandArguments,
  executeCommand = runWindowsSubsystemCommand,
  timeoutMilliseconds = WINDOWS_SUBSYSTEM_COMMAND_TIMEOUT_MILLISECONDS,
) {
  try {
    return await executeCommand(windowsSubsystemExecutable(), commandArguments, {
      shell: false, windowsHide: true, encoding: 'buffer',
      timeout: timeoutMilliseconds, maxBuffer: 128 * 1024,
    });
  } catch (error) {
    return { exitCode: error.code ?? 1, killed: error.killed === true };
  }
}

/** Nhận diện UTF-16LE có hoặc thiếu BOM và UTF-8 từ bộ liệt kê WSL. */
function decodeWindowsSubsystemListing(output) {
  const bytes = Buffer.isBuffer(output) ? output : Buffer.from(output ?? '');
  const isWide = bytes[0] === 255 && bytes[1] === 254 ||
    bytes.subarray(0, 32).some((byte, index) => index % 2 === 1 && byte === 0);
  return bytes.toString(isWide ? 'utf16le' : 'utf8').replace(/^\uFEFF/u, '').replaceAll('\0', '');
}

/** Chỉ đọc metadata của Windows. Distro ở trạng thái Stopped không bị khởi chạy. */
export async function discoverAntigravityWindowsSubsystemDistributions({
  executeCommand, verboseOnly = false, includeHidden = false,
} = {}) {
  if (process.platform !== 'win32' && !executeCommand) return [];
  const verbose = await executeWindowsSubsystemCommand(['--list', '--verbose'], executeCommand);
  const verboseEntries = decodeWindowsSubsystemListing(verbose.stdout).split(/\r?\n/u).flatMap((line) => {
    const match = /^\s*\*?\s*([A-Za-z0-9][A-Za-z0-9._-]{0,79})\s+(.+?)\s+([12])\s*$/u.exec(line);
    if (!match) return [];
    const wslVersion = Number(match[3]);
    return [{ distributionName: match[1], runtimeState: match[2], wslVersion, isWsl2: wslVersion === 2 }];
  });
  const quiet = verboseOnly || (!includeHidden && verboseEntries.length) ? null
    : await executeWindowsSubsystemCommand(['--list', '--quiet'], executeCommand);
  // Chế độ kiểm kê đầy đủ dùng để dọn cache. Lỗi liệt kê không chứng minh môi trường đã bị xóa.
  if (includeHidden && ((verbose.exitCode ?? verbose.code ?? 0) !== 0 || (quiet?.exitCode ?? quiet?.code ?? 0) !== 0)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
  }
  const knownNames = new Set(verboseEntries.map(({ distributionName }) => distributionName.toLowerCase()));
  const quietEntries = quiet ? decodeWindowsSubsystemListing(quiet.stdout).split(/\r?\n/u)
    .map((line) => line.trim()).filter((line) => DISTRIBUTION_NAME_PATTERN.test(line))
    .filter((distributionName) => !knownNames.has(distributionName.toLowerCase()))
    .map((distributionName) => ({ distributionName, runtimeState: 'UNKNOWN', wslVersion: null, isWsl2: false }))
    : [];
  const entries = [...verboseEntries, ...quietEntries];
  return includeHidden ? entries : entries.filter(({ distributionName }) => !/^docker-desktop/iu.test(distributionName));
}

/** Kiểm tên dùng để đăng ký distro và chọn thư mục cài mới bên dưới dataDir. */
export function isNewAntigravityWindowsSubsystemDistributionName(distributionName) {
  return typeof distributionName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{1,47}$/u.test(distributionName) &&
    !/^docker-desktop/iu.test(distributionName);
}

/** Nối stdout nhị phân của tar vào descriptor; bỏ stderr để lệnh Linux không đưa nội dung nhạy cảm về HTTP. */
async function archiveWindowsSubsystemRootFileSystem(commandArguments, destination, executeCommand) {
  const descriptor = fileSystem.openSync(destination, 'wx', 0o600);
  const options = {
    shell: false, windowsHide: true, stdio: ['ignore', descriptor, 'ignore'],
    timeout: WINDOWS_SUBSYSTEM_DISTRIBUTION_CREATION_TIMEOUT_MILLISECONDS,
  };
  try {
    if (executeCommand) {
      const result = await executeCommand(windowsSubsystemExecutable(), commandArguments, options);
      if ((result.exitCode ?? result.code ?? 0) !== 0) throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
    } else {
      await new Promise((resolve, reject) => {
        const childProcess = spawn(windowsSubsystemExecutable(), commandArguments, options);
        childProcess.once('error', reject);
        childProcess.once('close', (exitCode) => {
          if (exitCode === 0) resolve();
          else reject(createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED'));
        });
      });
    }
    if (fileSystem.fstatSync(descriptor).size === 0) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
    }
  } catch {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
  } finally {
    fileSystem.closeSync(descriptor);
  }
}

/** Tạo tar đã loại credential rồi import WSL2. Dọn archive tạm sau cả lỗi tar lẫn lỗi import. */
export async function createAntigravityWindowsSubsystemDistribution(
  { sourceDistributionName, newDistributionName, dataDirectory }, { executeCommand } = {},
) {
  if (!DISTRIBUTION_NAME_PATTERN.test(sourceDistributionName ?? '') || /^docker-desktop/iu.test(sourceDistributionName) ||
    !isNewAntigravityWindowsSubsystemDistributionName(newDistributionName)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (process.platform !== 'win32' && !executeCommand) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }
  const distributionKey = newDistributionName.toLowerCase();
  const directorySlug = distributionKey.replaceAll('.', '-') + '-' +
    createHash('sha256').update(distributionKey).digest('hex').slice(0, 10);
  const distributionsDirectory = ensureTreeDirectory(dataDirectory, 'wsl-distros');
  const installDirectory = filePath.join(distributionsDirectory, directorySlug);
  const exportDirectory = ensureTreeDirectory(dataDirectory, 'wsl-exports');
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(exportDirectory, 'root-filesystem-'));
  const archivePath = filePath.join(temporaryDirectory, 'root-filesystem.tar');
  let installDirectoryCreated = false;
  let imported = false;
  try {
    const existingInstallDirectory = fileSystem.lstatSync(installDirectory, { throwIfNoEntry: false });
    if (existingInstallDirectory && (!existingInstallDirectory.isDirectory() ||
      fileSystem.readdirSync(requirePhysicalDirectory(installDirectory)).length > 0)) {
      throw createFileSystemError('ERR_PROFILE_ALREADY_EXISTS');
    }
    await archiveWindowsSubsystemRootFileSystem([
      '--distribution', sourceDistributionName, '--user', 'root', '--cd', '/', '--exec',
      '/usr/bin/env', '-u', 'TAR_OPTIONS', '/bin/tar', '--one-file-system',
      ...ROOT_FILE_SYSTEM_EXCLUSIONS.map((pattern) => '--exclude=' + pattern),
      '--create', '--file=-', '--directory=/', '.',
    ], archivePath, executeCommand);
    requirePhysicalDirectory(distributionsDirectory);
    if (!existingInstallDirectory) {
      fileSystem.mkdirSync(installDirectory, { mode: 0o700 });
      installDirectoryCreated = true;
    }
    requirePhysicalDirectory(installDirectory);
    const result = await executeWindowsSubsystemCommand(
      ['--import', newDistributionName, installDirectory, archivePath, '--version', '2'],
      executeCommand, WINDOWS_SUBSYSTEM_DISTRIBUTION_CREATION_TIMEOUT_MILLISECONDS,
    );
    if ((result.exitCode ?? result.code ?? 0) !== 0) throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
    imported = true;
  } finally {
    try {
      requirePhysicalDirectory(temporaryDirectory);
      fileSystem.rmSync(archivePath, { force: true });
      fileSystem.rmdirSync(temporaryDirectory);
    } finally {
      if (installDirectoryCreated && !imported) {
        // Chỉ dọn thư mục rỗng do lượt này tạo; WSL có thể đã ghi dữ liệu cần giữ để đối soát lỗi import.
        try { fileSystem.rmdirSync(requirePhysicalDirectory(installDirectory)); } catch {
          // Giữ dữ liệu WSL đã tạo nếu thư mục không còn rỗng hoặc đường dẫn không còn an toàn.
        }
      }
    }
  }
}

/** Chọn user theo lựa chọn Owner hoặc dùng ứng viên /home như luồng kiểm tra hiện tại. Nếu /home trống, dùng user mặc định của distro. */
export async function resolveAntigravityWindowsSubsystemLinuxUser(distributionName, linuxUser, { executeCommand } = {}) {
  if (!DISTRIBUTION_NAME_PATTERN.test(distributionName ?? '') ||
    (linuxUser !== undefined && (typeof linuxUser !== 'string' || !LINUX_USER_NAME_PATTERN.test(linuxUser)))) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (linuxUser !== undefined) return linuxUser;
  const users = await executeWindowsSubsystemCommand(
    ['--distribution', distributionName, '--exec', '/bin/ls', '-1', '/home'], executeCommand,
    WINDOWS_SUBSYSTEM_IDENTITY_PROBE_TIMEOUT_MILLISECONDS,
  );
  const candidate = Buffer.from(users.stdout ?? '').toString('utf8').split(/\r?\n/u)
    .map((entry) => entry.trim()).find((entry) => entry !== 'lost+found' && LINUX_USER_NAME_PATTERN.test(entry));
  if (candidate) return candidate;
  const defaultUser = await executeWindowsSubsystemCommand(
    ['--distribution', distributionName, '--exec', '/usr/bin/id', '-un'], executeCommand,
  );
  const detectedUser = Buffer.from(defaultUser.stdout ?? '').toString('utf8').trim();
  return LINUX_USER_NAME_PATTERN.test(detectedUser) ? detectedUser : null;
}

/** Nạp helper từ bản cài Windows rồi chạy trong Linux với cwd Linux và user đã chọn. */
function antigravityWindowsSubsystemAccountCommand(distributionName, linuxUser, ...argumentsList) {
  if (!DISTRIBUTION_NAME_PATTERN.test(distributionName ?? '') || !LINUX_USER_NAME_PATTERN.test(linuxUser ?? '')) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  const source = fileSystem.readFileSync(new URL('../../scripts/wsl/harness_wsl_sign_in_account.py', import.meta.url), 'utf8');
  return ['--distribution', distributionName, '--user', linuxUser, '--cd', '/', '--exec',
    '/usr/bin/python3', '-B', '-c', source, ...argumentsList];
}

/** Gỡ các tệp phiên bằng unlink trong đúng home Linux; helper không mở tệp credential để đọc. */
export async function signOutAntigravityWindowsSubsystemDistribution({ distributionName, linuxUser }, { executeCommand } = {}) {
  if (process.platform !== 'win32' && !executeCommand) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }
  const result = await executeWindowsSubsystemCommand(
    antigravityWindowsSubsystemAccountCommand(distributionName, linuxUser, '--sign-out'), executeCommand,
  );
  if ((result.exitCode ?? result.code ?? 0) !== 0) throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
}

/** Yêu cầu WSL hủy đăng ký đúng distro mà runtime đã kiểm tra và Owner đã gõ tên xác nhận. */
export async function deleteAntigravityWindowsSubsystemDistribution(distributionName, { executeCommand } = {}) {
  if (!DISTRIBUTION_NAME_PATTERN.test(distributionName ?? '') || /^docker-desktop/iu.test(distributionName)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (process.platform !== 'win32' && !executeCommand) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }
  const result = await executeWindowsSubsystemCommand(['--unregister', distributionName], executeCommand,
    WINDOWS_SUBSYSTEM_DISTRIBUTION_CREATION_TIMEOUT_MILLISECONDS);
  if ((result.exitCode ?? result.code ?? 0) !== 0) throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
}

/** Chỉ cho phép URL OAuth Google do CLI trả về, không chuyển log PTY sang client. */
function readAntigravityGoogleAuthorizationUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://accounts.google.com/o/oauth2/')) return null;
  try {
    const url = new URL(value);
    return url.origin === 'https://accounts.google.com' && !url.username && !url.password &&
      url.pathname.startsWith('/o/oauth2/') ? url.href : null;
  } catch {
    return null;
  }
}

/** Mở CLI OAuth, đọc hai sự kiện đã lọc, giữ mã Owner gửi trên stdin và kết thúc tiến trình khi hủy hoặc quá hạn. */
export function openAntigravityWindowsSubsystemSignIn({ distributionName, linuxUser }, { spawnSignIn } = {}) {
  if (process.platform !== 'win32' && !spawnSignIn) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }
  const processHandle = (spawnSignIn ?? spawn)(windowsSubsystemExecutable(),
    antigravityWindowsSubsystemAccountCommand(distributionName, linuxUser), {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
  const result = { state: 'STARTING', authorizationUrl: null };
  const ready = Promise.withResolvers();
  const completion = Promise.withResolvers();
  let outputBytes = 0;
  let completionReported = false;
  let killTimer;
  let verificationTimer;
  const authorizationTimer = setTimeout(() => stop('FAILED'), WINDOWS_SUBSYSTEM_AUTHORIZATION_URL_TIMEOUT_MILLISECONDS);
  const lifetimeTimer = setTimeout(() => stop('FAILED'), WINDOWS_SUBSYSTEM_SIGN_IN_TIMEOUT_MILLISECONDS);
  authorizationTimer.unref();
  lifetimeTimer.unref();

  /** Đóng stdin để helper Linux dọn PTY; chỉ ép dừng WSL khi helper chưa thoát sau thời gian chờ. */
  function stop(state) {
    if (!['STARTING', 'WAITING_FOR_CODE', 'VERIFYING'].includes(result.state)) return;
    result.state = state;
    result.authorizationUrl = null;
    ready.resolve();
    killTimer = setTimeout(() => processHandle.kill(), WINDOWS_SUBSYSTEM_SIGN_IN_STOP_GRACE_MILLISECONDS);
    killTimer.unref();
    processHandle.stdin.end();
  }

  const lines = createInterface({ input: processHandle.stdout, crlfDelay: Infinity });
  processHandle.stdout.on('data', (chunk) => {
    outputBytes += Buffer.byteLength(chunk);
    if (outputBytes > WINDOWS_SUBSYSTEM_SIGN_IN_OUTPUT_LIMIT) stop('FAILED');
  });
  lines.on('error', () => stop('FAILED'));
  processHandle.stdin.on('error', () => stop('FAILED'));
  lines.on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (result.state === 'STARTING' && event?.event === 'auth_url') {
      result.authorizationUrl = readAntigravityGoogleAuthorizationUrl(event.url);
      if (!result.authorizationUrl) return stop('FAILED');
      clearTimeout(authorizationTimer);
      result.state = 'WAITING_FOR_CODE';
      ready.resolve();
    } else if (result.state === 'VERIFYING' && event?.event === 'completed') {
      completionReported = true;
    }
  });
  processHandle.once('error', () => stop('FAILED'));
  processHandle.once('close', (exitCode) => {
    clearTimeout(authorizationTimer);
    clearTimeout(lifetimeTimer);
    clearTimeout(killTimer);
    clearTimeout(verificationTimer);
    lines.close();
    if (['STARTING', 'WAITING_FOR_CODE', 'VERIFYING'].includes(result.state)) {
      result.state = exitCode === 0 && completionReported ? 'COMPLETED' : 'FAILED';
    }
    result.authorizationUrl = null;
    ready.resolve();
    completion.resolve();
  });
  return {
    result,
    ready: ready.promise,
    completion: completion.promise,
    /** Gửi duy nhất một mã khi CLI đang chờ và xóa URL khỏi phản hồi trạng thái. */
    submit(authorizationCode) {
      if (result.state !== 'WAITING_FOR_CODE') return false;
      result.state = 'VERIFYING';
      result.authorizationUrl = null;
      verificationTimer = setTimeout(() => stop('FAILED'), WINDOWS_SUBSYSTEM_SIGN_IN_VERIFICATION_TIMEOUT_MILLISECONDS);
      verificationTimer.unref();
      processHandle.stdin.write(JSON.stringify({ code: authorizationCode }) + '\n');
      return true;
    },
    /** Báo hủy qua EOF, sau đó runtime chờ `completion` nếu sắp sửa distro. */
    cancel() { stop('CANCELLED'); },
  };
}

/** Kiểm đường dẫn thực thi tuyệt đối trong Linux trước khi tạo binding. */
function isSafeAntigravityLinuxExecutable(executable) {
  return executable === undefined || typeof executable === 'string' &&
    /^\/[A-Za-z0-9_./+-]{1,254}$/u.test(executable) &&
    !/^\/mnt(?:\/|$)/iu.test(executable) &&
    !executable.split('/').slice(1).some((segment) => !segment || segment === '.' || segment === '..');
}

/** Nạp script đã đóng gói mà không truyền đường dẫn Windows hoặc email vào môi trường WSL. */
function readPackagedWindowsSubsystemIdentityScript() {
  return fileSystem.readFileSync(new URL('../../scripts/wsl/harness_wsl_identity_probe.py', import.meta.url), 'utf8');
}

/** Nạp script kiểm tra Gmail và gói Antigravity qua hook statusLine chính thức khi Owner bấm kiểm tra. */
function readPackagedWindowsSubsystemInspectScript() {
  return fileSystem.readFileSync(new URL('../../scripts/wsl/harness_wsl_inspect_account.py', import.meta.url), 'utf8');
}

/** Chuẩn hóa tên gói Antigravity trả về từ statusLine sang nhãn PRO/ULTRA/FREE/UNKNOWN cho giao diện. */
export function classifyAntigravityPlanBadge(planTier) {
  if (typeof planTier !== 'string' || !planTier.trim()) return 'UNKNOWN';
  const normalized = planTier.trim().toLowerCase();
  if (normalized.includes('ultra')) return 'ULTRA';
  if (normalized.includes('pro')) return 'PRO';
  if (normalized.includes('starter') || normalized.includes('free')) return 'FREE';
  return 'UNKNOWN';
}

/**
 * Chủ động dò user Linux, Gmail và gói Antigravity bên trong một distro WSL2 theo yêu cầu trực tiếp của Owner.
 * Không gọi tự động khi mở danh sách để không đánh thức distro đang Stopped trái quy ước.
 */
export async function inspectAntigravityWindowsSubsystemDistribution(
  { distributionName, linuxUser },
  { executeCommand } = {},
) {
  if (!DISTRIBUTION_NAME_PATTERN.test(distributionName ?? '')) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (linuxUser !== undefined && linuxUser !== null && linuxUser !== '' && !LINUX_USER_NAME_PATTERN.test(linuxUser)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (process.platform !== 'win32' && !executeCommand) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }

  const resolvedLinuxUser = await resolveAntigravityWindowsSubsystemLinuxUser(distributionName,
    linuxUser || undefined, { executeCommand });
  if (!resolvedLinuxUser) {
    return {
      distributionName,
      detectedLinuxUser: null,
      accountEmail: null,
      planTier: null,
      planBadge: 'UNKNOWN',
      hasAntigravityCli: null,
      inspectedAtUtc: new Date().toISOString(),
      verified: false,
      reason: 'LINUX_USER_NOT_FOUND',
    };
  }

  const inspectionResult = await executeWindowsSubsystemCommand(
    ['--distribution', distributionName, '--user', resolvedLinuxUser, '--exec',
      '/usr/bin/python3', '-B', '-c', readPackagedWindowsSubsystemInspectScript()],
    executeCommand,
    WINDOWS_SUBSYSTEM_ACCOUNT_INSPECT_TIMEOUT_MILLISECONDS,
  );
  try {
    if (inspectionResult.killed || (inspectionResult.exitCode ?? inspectionResult.code ?? 0) !== 0) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED');
    }
    const stdoutText = Buffer.from(inspectionResult.stdout ?? '').toString('utf8').trim();
    const lastLine = stdoutText.split(/\r?\n/u).filter(Boolean).at(-1) ?? '';
    const parsed = JSON.parse(lastLine);
    const accountEmail = parsed?.ok === true && parsed.has_antigravity_cli !== false &&
      typeof parsed.email === 'string' && parsed.email.length <= 254 &&
      /^[^\s@\p{C}]+@[^\s@.\p{C}]+(?:\.[^\s@.\p{C}]+)+$/u.test(parsed.email.trim())
      ? parsed.email.trim()
      : null;
    const planTier = accountEmail && typeof parsed.plan_tier === 'string' && parsed.plan_tier.length <= 80 &&
      parsed.plan_tier.trim() && !/[\p{C}\u2028\u2029@]/u.test(parsed.plan_tier)
      ? parsed.plan_tier.trim()
      : null;
    let reason = null;
    let hasAntigravityCli = true;
    if (!accountEmail) {
      reason = 'INSPECT_PARSE_FAILED';
      hasAntigravityCli = null;
      if (parsed?.ok === false && parsed.has_antigravity_cli === false && parsed.reason === 'AGY_NOT_FOUND') {
        reason = 'AGY_NOT_FOUND';
        hasAntigravityCli = false;
      } else if (parsed?.ok === false && parsed.has_antigravity_cli === true &&
        ['NOT_SIGNED_IN', 'INSPECT_TIMEOUT'].includes(parsed.reason)) {
        reason = parsed.reason;
        hasAntigravityCli = true;
      }
    }
    return {
      distributionName,
      detectedLinuxUser: resolvedLinuxUser,
      accountEmail,
      planTier,
      planBadge: classifyAntigravityPlanBadge(planTier),
      hasAntigravityCli,
      inspectedAtUtc: new Date().toISOString(),
      verified: Boolean(accountEmail),
      reason,
    };
  } catch {
    return {
      distributionName,
      detectedLinuxUser: resolvedLinuxUser,
      accountEmail: null,
      planTier: null,
      planBadge: 'UNKNOWN',
      hasAntigravityCli: null,
      inspectedAtUtc: new Date().toISOString(),
      verified: false,
      reason: (inspectionResult.killed || (inspectionResult.exitCode ?? inspectionResult.code) === 'ETIMEDOUT')
        ? 'INSPECT_TIMEOUT' : 'INSPECT_PARSE_FAILED',
    };
  }
}

/** Đọc digest khi Owner liên kết và chuyển mọi lỗi tiến trình thành mã đã lọc. */
export async function probeAntigravityWindowsSubsystemDistributionIdentity(
  { distributionName, linuxUser, antigravityExecutable }, { executeCommand } = {},
) {
  if (!DISTRIBUTION_NAME_PATTERN.test(distributionName ?? '') ||
    !LINUX_USER_NAME_PATTERN.test(linuxUser ?? '') || !isSafeAntigravityLinuxExecutable(antigravityExecutable)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  if (process.platform !== 'win32' && !executeCommand) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE');
  }
  const result = await executeWindowsSubsystemCommand(['--distribution', distributionName, '--user', linuxUser,
    '--exec', '/usr/bin/timeout', '4s', '/usr/bin/python3', '-c', readPackagedWindowsSubsystemIdentityScript()],
  executeCommand, WINDOWS_SUBSYSTEM_IDENTITY_PROBE_TIMEOUT_MILLISECONDS);
  if (result.exitCode === 78 || result.code === 78) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED');
  }
  try {
    if ((result.exitCode ?? result.code ?? 0) !== 0) throw new Error();
    const identity = JSON.parse(Buffer.from(result.stdout ?? '').toString('utf8'));
    if (typeof identity?.identity_digest === 'string' && ACCOUNT_DIGEST_PATTERN.test(identity.identity_digest)) {
      return { accountDigest: identity.identity_digest };
    }
  } catch {
    // Đầu ra của tiến trình có thể chứa metadata nhạy cảm. Chỉ trả mã lỗi bên dưới.
  }
  throw createFileSystemError('ERR_ANTIGRAVITY_BINDING_IDENTITY_NOT_VERIFIED');
}

/** Đọc cấu hình đã lưu với cùng validator dùng lúc khởi động runtime. */
export function readAntigravityWindowsSubsystemProfileFile(dataDirectory) {
  let registrations;
  try {
    registrations = JSON.parse(fileSystem.readFileSync(
      filePath.join(dataDirectory, WINDOWS_SUBSYSTEM_CONFIGURATION_FILENAME), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }
  return [...registerAntigravityWindowsSubsystemProfiles(registrations).values()];
}

/** Ghi danh sách đã xác minh qua tệp tạm cùng ổ đĩa, rồi thay tại một lần rename. */
export function writeAntigravityWindowsSubsystemProfileFile(dataDirectory, bindings) {
  const registrations = [...registerAntigravityWindowsSubsystemProfiles(bindings).values()];
  writeFileAtomicallyOnSameVolume(filePath.join(dataDirectory, WINDOWS_SUBSYSTEM_CONFIGURATION_FILENAME),
    JSON.stringify(registrations, null, 2) + '\n', { mode: 0o600 });
}

/**
 * Lấy tên mà Windows dùng để đối chiếu hai đường dẫn thư mục đã qua kiểm tra vật lý.
 * @param directory Đường dẫn tuyệt đối trả về từ Windows.
 * @returns Đường dẫn dùng làm khóa trong bảng hồ sơ.
 */
function normalizeProfileDirectory(directory) {
  return filePath.normalize(directory).toLowerCase();
}

/**
 * Đọc danh sách hồ sơ Antigravity từ cấu hình máy chủ. Khóa theo thư mục mà broker giữ quyền dùng.
 * @param registrations Cấu hình cục bộ, mỗi dòng chứa thư mục, tên bản Linux, user Linux và mã băm email.
 * @returns Map từ khóa thư mục Windows đến cấu hình hồ sơ.
 * @throws Khi phát hiện cấu hình sai, dùng chung bản Linux hoặc dùng chung tài khoản.
 */
export function registerAntigravityWindowsSubsystemProfiles(registrations) {
  const registeredProfiles = new Map();
  if (registrations === undefined) return registeredProfiles;
  if (!Array.isArray(registrations) ||
    registrations.length > MAXIMUM_REGISTERED_PROFILES) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
  }

  const distributions = new Set();
  const accountDigests = new Set();
  // Kiểm từng hồ sơ để bảo đảm hai dòng cấu hình không dẫn đến cùng kho đăng nhập.
  for (const registration of registrations) {
    if (!registration || typeof registration.profileDirectory !== 'string' ||
      !filePath.isAbsolute(registration.profileDirectory) ||
      typeof registration.distributionName !== 'string' ||
      !DISTRIBUTION_NAME_PATTERN.test(registration.distributionName) ||
      typeof registration.linuxUser !== 'string' || !LINUX_USER_NAME_PATTERN.test(registration.linuxUser) ||
      typeof registration.accountDigest !== 'string' || !ACCOUNT_DIGEST_PATTERN.test(registration.accountDigest) ||
      !isSafeAntigravityLinuxExecutable(registration.antigravityExecutable) ||
      (registration.usePackagedHelpers !== undefined && typeof registration.usePackagedHelpers !== 'boolean') ||
      (registration.label !== undefined && (typeof registration.label !== 'string' ||
        !/^[^\u0000-\u001f\u007f]{1,80}$/u.test(registration.label)))) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
    }

    const profileDirectory = fileSystem.realpathSync.native(registration.profileDirectory);
    const profileKey = normalizeProfileDirectory(profileDirectory);
    const distributionKey = registration.distributionName.toLowerCase();
    if (!fileSystem.statSync(profileDirectory).isDirectory() ||
      registeredProfiles.has(profileKey) || distributions.has(distributionKey) ||
      accountDigests.has(registration.accountDigest)) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID');
    }
    const { distributionName, linuxUser, accountDigest, label, antigravityExecutable, usePackagedHelpers } = registration;
    registeredProfiles.set(profileKey, { profileDirectory, distributionName, linuxUser, accountDigest,
      ...(label === undefined ? {} : { label }), ...(antigravityExecutable === undefined ? {} : { antigravityExecutable }),
      ...(usePackagedHelpers === undefined ? {} : { usePackagedHelpers }) });
    distributions.add(distributionKey);
    accountDigests.add(accountDigest);
  }
  return registeredProfiles;
}

/**
 * Tính khóa phiên bản danh tính SHA-256 cho binding WSL2 Antigravity.
 * Dùng làm khóa fencing để hủy kết quả probe cũ khi hồ sơ bị rebind giữa lúc probe đang chạy.
 * @param {object|null|undefined} registration Cấu hình binding WSL2 của hồ sơ Antigravity.
 * @returns {string} Mã băm SHA-256 64 ký tự hex từ distributionName, linuxUser, accountDigest và antigravityExecutablePath.
 */
export function computeAntigravityIdentityRevision(registration) {
  if (!registration || typeof registration !== 'object') {
    return createHash('sha256').update('unregistered').digest('hex');
  }
  const distributionName = typeof registration.distributionName === 'string'
    ? registration.distributionName.trim().toLowerCase()
    : '';
  const linuxUser = typeof registration.linuxUser === 'string'
    ? registration.linuxUser.trim()
    : '';
  const accountDigest = typeof registration.accountDigest === 'string'
    ? registration.accountDigest.trim().toLowerCase()
    : '';
  const antigravityExecutablePath = typeof registration.antigravityExecutablePath === 'string'
    ? registration.antigravityExecutablePath.trim()
    : typeof registration.antigravityExecutable === 'string'
      ? registration.antigravityExecutable.trim()
      : '';
  return createHash('sha256')
    .update([distributionName, linuxUser, accountDigest, antigravityExecutablePath].join('\0'))
    .digest('hex');
}

/** Tạo ID mờ để giao diện chọn một binding mà không nhận đường dẫn hay mã băm email. */
function antigravityWindowsSubsystemBindingId(registration) {
  return createHash('sha256')
    .update(registration.distributionName.toLowerCase() + '\0' + registration.linuxUser + '\0' + registration.accountDigest)
    .digest('hex').slice(0, 32);
}

/** Liệt kê các binding WSL đã cấu hình mà không trả về đường dẫn hồ sơ hoặc định danh email. */
export function listAntigravityWindowsSubsystemBindings(registeredProfiles) {
  return [...registeredProfiles.values()].map((registration) => ({
    bindingId: antigravityWindowsSubsystemBindingId(registration),
    label: registration.label ?? registration.distributionName,
  }));
}

/** Tìm binding từ ID phía giao diện và chỉ trả cấu hình cục bộ đã được kiểm tra lúc khởi động. */
export function findAntigravityWindowsSubsystemBinding(registeredProfiles, bindingId) {
  if (typeof bindingId !== 'string' || !/^[a-f0-9]{32}$/u.test(bindingId)) return null;
  for (const registration of registeredProfiles.values()) {
    if (antigravityWindowsSubsystemBindingId(registration) === bindingId) return registration;
  }
  return null;
}

/** Chỉ binding hoặc dấu hiệu Windows native tường minh được chọn transport. */
export function resolveAccountProfileTransport(registeredProfiles, profile) {
  if (profile?.provider !== 'antigravity') return 'official_cli';
  const profileDirectory = profile.auth_dir ?? profile.profileDirectory;
  if (typeof profileDirectory === 'string' &&
    registeredProfiles?.has(normalizeProfileDirectory(profileDirectory))) return 'wsl_isolated';
  if (profile.transportMode === 'windows_native' ||
    (profile.profile_id ?? profile.profileId) === NATIVE_ANTIGRAVITY_PROFILE_IDENTIFIER) return 'windows_native';
  return 'wsl_isolated';
}

/** Kiểm tra đường dẫn làm việc Linux và sinh argv cho một lượt chat thuộc đúng binding. */
export function buildAntigravityWindowsSubsystemChatLaunch(registration, { runId, linuxWorkingDirectory,
  model, effort, worker = false, workspaceWrite = false, accessLevel = 'safe', outputFormat = 'text' }) {
  if (!registration || typeof registration !== 'object' ||
    typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(runId) ||
    typeof linuxWorkingDirectory !== 'string' || !linuxWorkingDirectory.startsWith('/') ||
    /[\u0000-\u001f\u007f]/u.test(linuxWorkingDirectory) ||
    typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(model) ||
    typeof effort !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u.test(effort) ||
    !['text', 'stream-json'].includes(outputFormat)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CHAT_INVALID');
  }

  const unitName = getAntigravityWindowsSubsystemUnitName(runId, worker);
  const linuxHomeDirectory = '/home/' + registration.linuxUser;
  const launcher = linuxHomeDirectory + '/.local/bin/harness-pilot-run-in-profile';
  const identityProbe = linuxHomeDirectory + '/.local/state/harness-wsl-pilot/drive-identity-tui.py';
  const windowsSubsystemArguments = ['--distribution', registration.distributionName,
    '--user', registration.linuxUser, '--cd', linuxHomeDirectory, '--exec'];
  // agy CLI nhận prompt text trực tiếp qua stdin khi chạy không tương tác với --input-format text;
  // cấu hình --settings bám đúng 4 tổ hợp (chỉ đọc / ghi làn) × (An toàn / Toàn quyền) để không treo request-review.
  const isReadOnlyMode = !workspaceWrite;
  const permissionSettings = resolveAntigravityPermissionSettings({ workspaceWrite, accessLevel });
  const antigravityArguments = [
    'agy',
    '--mode', isReadOnlyMode ? 'plan' : 'auto',
    '--sandbox',
    '--disable-slash-commands',
    '--model', model,
    '--effort', effort,
    '--settings', permissionSettings,
    '--input-format', 'text',
    '--output-format', outputFormat,
  ];
  const identityCommand = registration.usePackagedHelpers
    ? ['/usr/bin/python3', '-c', PACKAGED_CHAT_IDENTITY_GATE, readPackagedWindowsSubsystemIdentityScript(),
      registration.accountDigest, ...buildPackagedAntigravityCommand(registration, antigravityArguments.slice(1))]
    : ['/usr/bin/python3', '-c', CHAT_IDENTITY_GATE, identityProbe, registration.accountDigest, launcher,
      ...antigravityArguments];
  const commandArguments = [...windowsSubsystemArguments, '/usr/bin/systemd-run', '--user', '--wait', '--pipe', '--collect',
    '--unit=' + unitName, '--property=KillMode=control-group', '--property=TimeoutStopSec=2s',
    '--property=RuntimeMaxSec=' + CHAT_RUNTIME_LIMIT, '--property=WorkingDirectory=' + linuxWorkingDirectory,
    '--', ...identityCommand];
  return { unitName, commandArguments, outputFormat };
}

/** Chỉ chọn stream-json nếu help liệt kê giá trị đó dưới đúng cờ định dạng đầu ra. */
export function advertisesAntigravityStreamOutput(helpText) {
  const outputOption = /(?:^|[ \t,])--output-format(?![\w-])[^\r\n]*(?:\r?\n[ \t]+(?![ \t]*-)[^\r\n]*){0,3}/imu.exec(helpText);
  return /(?:^|[^a-z-])stream-json(?:$|[^a-z-])/iu.test(outputOption?.[0] ?? '');
}

/** Dùng cùng định danh cho lệnh chạy và lệnh dừng, kể cả sau khi Harness mở lại. */
export function getAntigravityWindowsSubsystemUnitName(runIdentifier, worker = false) {
  return (worker ? 'harness-worker-' : 'harness-chat-') +
    createHash('sha256').update(runIdentifier).digest('hex').slice(0, 32);
}

/** Chạy binary Linux qua script cố định với mọi đối số bên ngoài được truyền theo argv. */
function buildPackagedAntigravityCommand(registration, commandArguments) {
  return ['/usr/bin/bash', '-c', LINUX_EXECUTABLE_GUARD, 'harness-antigravity',
    registration.antigravityExecutable ?? '', ...commandArguments];
}

/**
 * Chuẩn bị phép đo giới hạn theo hồ sơ đang giữ lease, ví dụ hồ sơ C chỉ gọi bản Linux của C.
 * @param registeredProfiles Bảng đã kiểm khi khởi động máy chủ.
 * @param profileDirectory Thư mục hồ sơ vừa được broker xác minh lại.
 * @returns Thông tin chạy và khóa cache của bản Linux, hoặc undefined nếu máy vẫn dùng cấu hình cũ.
 */
export function selectAntigravityWindowsSubsystemUsage(registeredProfiles, profileDirectory, profile,
  { runCommand = runBoundedCli } = {}) {
  const registration = typeof profileDirectory === 'string'
    ? registeredProfiles?.get(normalizeProfileDirectory(profileDirectory))
    : undefined;
  if (!registration) {
    if (profile && resolveAccountProfileTransport(registeredProfiles, profile) === 'windows_native') return undefined;
    // Hồ sơ thiếu binding không được đọc kho đăng nhập Windows, kể cả khi đã gỡ binding cuối.
    return {
      cacheScope: 'unregistered',
      identityRevision: computeAntigravityIdentityRevision(null),
      /** Trả lý do từ chối cho màn hình Usage mà không mở một tiến trình dùng sai kho. */
      async collect() {
        return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED' };
      },
      /** Trả cùng mã từ chối khi khám phá danh mục model trên hồ sơ chưa đăng ký binding WSL2. */
      async listModels() {
        return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED' };
      },
    };
  }

  const linuxHomeDirectory = '/home/' + registration.linuxUser;
  const launcher = linuxHomeDirectory + '/.local/bin/harness-pilot-run-in-profile';
  const identityProbe = linuxHomeDirectory + '/.local/state/harness-wsl-pilot/drive-identity-tui.py';
  const executable = filePath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
  const windowsSubsystemArguments = ['--distribution', registration.distributionName,
    '--user', registration.linuxUser, '--cd', linuxHomeDirectory, '--exec'];
  const identityCommand = registration.usePackagedHelpers
    ? ['/usr/bin/python3', '-c', readPackagedWindowsSubsystemIdentityScript()]
    : ['/usr/bin/python3', identityProbe];
  const chatCapabilityKey = JSON.stringify([executable, registration.distributionName, registration.linuxUser,
    registration.antigravityExecutable ?? 'agy', registration.usePackagedHelpers]);

  /** Chọn wrapper cùng loại với cách binding được thiết lập. */
  function antigravityCommand(commandArguments) {
    return registration.usePackagedHelpers ? buildPackagedAntigravityCommand(registration, commandArguments)
      : [launcher, 'agy', ...commandArguments];
  }

  /**
   * Chạy đúng một phép kiểm trong Linux và giữ giới hạn dọn tiến trình của bộ chạy Windows.
   * @param runningOptions Tùy chọn môi trường, giới hạn và callback dọn tiến trình của broker.
   * @param commandArguments Chương trình Linux và danh sách đối số cố định.
   * @returns Kết quả bộ chạy, gồm byte đầu ra hoặc mã lỗi.
   */
  function runBoundedLinuxCommand(runningOptions, commandArguments) {
    const linuxDeadlineMilliseconds = Math.max(1, runningOptions.timeoutMs - 250);
    return runCommand({ ...runningOptions, executable,
      args: [...windowsSubsystemArguments, '/usr/bin/timeout', '--kill-after=0.2s',
        String(linuxDeadlineMilliseconds / 1000) + 's', ...commandArguments],
    });
  }

  /** Xác nhận binding bằng digest trước khi giao hồ sơ cho chat hoặc Account Pool. */
  async function verifyIdentity(runningOptions) {
    const result = await runBoundedLinuxCommand(runningOptions, identityCommand);
    if (result.reason) return { verified: false, reason: result.reason };
    try {
      const identity = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.value));
      if (identity?.identity_digest !== registration.accountDigest) {
        return { verified: false, reason: 'ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED' };
      }
      return { verified: true };
    } catch {
      return { verified: false, reason: 'ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED' };
    }
  }

  /** Kiểm các option cần thiết bằng help của đúng CLI trong binding WSL đã chọn. */
  async function discoverChatCapabilities(runningOptions) {
    let capabilityCache = chatCapabilityCaches.get(runCommand);
    if (!capabilityCache) {
      capabilityCache = new Map();
      chatCapabilityCaches.set(runCommand, capabilityCache);
    }
    const cached = capabilityCache.get(chatCapabilityKey);
    if (cached?.expiresAt > Date.now()) return cached.capability;
    const result = await runBoundedLinuxCommand({ ...runningOptions,
      timeoutMs: Math.min(runningOptions.timeoutMs, CHAT_HELP_TIMEOUT_MILLISECONDS), maxBytes: CHAT_HELP_OUTPUT_BYTES },
    antigravityCommand(['--help']));
    if (result.reason) return { supported: false };
    const helpText = Buffer.concat([result.value, result.stderr ?? Buffer.alloc(0)]).toString('utf8');
    const hasEveryRequiredOption = CHAT_REQUIRED_OPTIONS.every((option) =>
      new RegExp('(^|[^\\w-])' + option.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&') + '(?=$|[^\\w-])', 'im').test(helpText));
    const hasReadOnlyMode = /--mode[^\r\n]{0,160}\bplan\b/i.test(helpText) &&
      /--input-format[^\r\n]{0,160}\btext\b/i.test(helpText);
    const capability = { supported: hasEveryRequiredOption && hasReadOnlyMode,
      supportedWithoutEffort: CHAT_REQUIRED_OPTIONS.filter((option) => option !== '--effort')
        .every((option) => new RegExp('(^|[^\\w-])' + option + '(?=$|[^\\w-])', 'im').test(helpText)) && hasReadOnlyMode,
      outputFormat: advertisesAntigravityStreamOutput(helpText) ? 'stream-json' : 'text' };
    if (capabilityCache.size >= MAXIMUM_REGISTERED_PROFILES) capabilityCache.delete(capabilityCache.keys().next().value);
    capabilityCache.set(chatCapabilityKey, { capability, expiresAt: Date.now() + 60_000 });
    return capability;
  }

  /** Đổi thư mục dự án Windows sang đường dẫn WSL bằng tiện ích của đúng distribution. */
  async function resolveLinuxWorkingDirectory(runningOptions, windowsWorkingDirectory) {
    if (typeof windowsWorkingDirectory !== 'string' || !filePath.isAbsolute(windowsWorkingDirectory)) {
      return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PATH_INVALID' };
    }
    const result = await runBoundedLinuxCommand({ ...runningOptions, maxBytes: 4096 },
      ['/usr/bin/wslpath', '-u', '-a', '--', windowsWorkingDirectory]);
    if (result.reason) return result;
    try {
      const linuxPath = new TextDecoder('utf-8', { fatal: true }).decode(result.value).replace(/\r?\n$/u, '');
      if (!linuxPath.startsWith('/') || /[\u0000-\u001f\u007f]/u.test(linuxPath)) {
        return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PATH_INVALID' };
      }
      return { value: linuxPath };
    } catch {
      return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PATH_INVALID' };
    }
  }

  /** Dừng riêng service chat đã tạo và chờ systemd xác nhận đóng đúng cgroup. */
  async function stopChatUnit(runningOptions, unitName) {
    if (typeof unitName !== 'string' || !/^harness-(?:chat|worker)-[a-f0-9]{32}$/u.test(unitName)) {
      return { stopped: false, reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CHAT_UNIT_INVALID' };
    }
    const stopTimeoutSeconds = (CHAT_STOP_TIMEOUT_MILLISECONDS - 500) / 1000;
    const result = await runBoundedCli({ ...runningOptions, executable,
      timeoutMs: CHAT_STOP_TIMEOUT_MILLISECONDS,
      args: [...windowsSubsystemArguments, '/usr/bin/timeout', '--kill-after=0.2s',
        stopTimeoutSeconds + 's', '/usr/bin/systemctl', '--user', 'stop', unitName + '.service'],
    });
    if (result.reason && unitName.startsWith('harness-worker-')) {
      const state = await runBoundedCli({ ...runningOptions, executable,
        timeoutMs: CHAT_STOP_TIMEOUT_MILLISECONDS,
        args: [...windowsSubsystemArguments, '/usr/bin/timeout', '--kill-after=0.2s',
          stopTimeoutSeconds + 's', '/usr/bin/bash', '-c',
          'state="$(/usr/bin/systemctl --user show --property=ActiveState --value "$1")" || exit 1; ' +
          '[ "$state" = inactive ] || [ "$state" = failed ]', 'harness-check-unit', unitName + '.service'],
      });
      if (!state.reason) return { stopped: true };
    }
    return result.reason ? { stopped: false, reason: result.reason } : { stopped: true };
  }

  /**
   * Kiểm tra đúng email trước khi đọc quota, rồi trả JSON của CLI cho bộ đọc hiện có.
   * @param runningOptions Tham số phép đo do runtime cung cấp khi vẫn giữ lease.
   * @returns Kết quả đọc quota. Nếu CLI báo email khác, trả mã lỗi để runtime giữ quota UNKNOWN.
   */
  async function collectVerifiedAntigravityQuota(runningOptions) {
    const quotaArguments = registration.usePackagedHelpers
      ? ['usage', '--output-format', 'json'] : ['--print', '/usage', '--output-format', 'json'];
    const result = await runBoundedLinuxCommand(runningOptions,
      ['/usr/bin/python3', '-B', '-c', PACKAGED_QUOTA_IDENTITY_GATE,
        registration.usePackagedHelpers ? 'packaged' : 'legacy', identityCommand.at(-1),
        registration.accountDigest, ...antigravityCommand(quotaArguments)]);
    if (result.exitCode === 77) return { reason: 'ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED' };
    if (result.exitCode === 78) return { reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED' };
    return result;
  }

  /** Đọc danh sách model thật trong đúng hồ sơ WSL sau khi xác minh accountDigest (ACC-05 / POL-03). */
  async function listModels(runningOptions) {
    const startedAtMilliseconds = performance.now();
    const identityResult = await verifyIdentity(runningOptions);
    if (!identityResult.verified) return { reason: identityResult.reason };
    const remainingMilliseconds = Math.floor(runningOptions.timeoutMs - (performance.now() - startedAtMilliseconds));
    if (remainingMilliseconds <= 250) return { reason: 'TIMEOUT' };
    return runBoundedLinuxCommand({ ...runningOptions, timeoutMs: remainingMilliseconds }, antigravityCommand(['models']));
  }

  return {
    // Cùng một thư mục có thể được cấu hình lại cho tài khoản khác khi mở máy chủ mới.
    cacheScope: [registration.distributionName.toLowerCase(), registration.linuxUser, registration.accountDigest].join('|'),
    identityRevision: computeAntigravityIdentityRevision(registration),
    collect: collectVerifiedAntigravityQuota,
    listModels,
    verifyIdentity,
    discoverChatCapabilities,
    resolveLinuxWorkingDirectory,
    stopChatUnit,
    registration,
  };
}

/**
 * Xác nhận khi máy đã bật chế độ hồ sơ WSL thì mọi lệnh chạy Antigravity tuyệt đối không được fallback sang agy.exe Windows (POL-03).
 * @param {Map} registeredProfiles Bảng cấu hình hồ sơ WSL của máy chủ.
 * @param {string} provider Nhà cung cấp sắp khởi chạy.
 * @param {string} executablePath Đường dẫn tệp thực thi sắp được spawn.
 * @param {string} profileDirectory Thư mục hồ sơ tài khoản đang dùng.
 */
export function assertNoAntigravityWindowsFallback(registeredProfiles, { provider, executablePath, profileDirectory,
  profileId, transportMode }) {
  if (provider !== 'antigravity' ||
    resolveAccountProfileTransport(registeredProfiles, { provider, profileDirectory, profileId, transportMode })
      === 'windows_native') return;
  const registration = typeof profileDirectory === 'string'
    ? registeredProfiles?.get(normalizeProfileDirectory(profileDirectory))
    : null;
  if (!registration) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
  }
  const executableBaseName = filePath.basename(String(executablePath ?? '')).toLowerCase();
  if (executableBaseName !== 'wsl.exe') {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_BLOCKED');
  }
}
