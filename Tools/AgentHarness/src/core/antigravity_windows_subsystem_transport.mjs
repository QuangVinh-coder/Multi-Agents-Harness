/**
 * Nối phép đo hạn mức Antigravity trên Windows với hồ sơ Linux mà quản trị viên đã khai báo.
 * Mỗi thư mục hồ sơ Windows dẫn tới một bản Linux và một tài khoản Google đã xác nhận.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { createFileSystemError } from './safe_file_system_operation.mjs';
import { runBoundedCli } from './usage_probes.mjs';

const ACCOUNT_DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const DISTRIBUTION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const LINUX_USER_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const MAXIMUM_REGISTERED_PROFILES = 32;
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
  if (process.platform !== 'win32' || !Array.isArray(registrations) ||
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
      typeof registration.accountDigest !== 'string' || !ACCOUNT_DIGEST_PATTERN.test(registration.accountDigest)) {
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
    const { distributionName, linuxUser, accountDigest } = registration;
    registeredProfiles.set(profileKey, { profileDirectory, distributionName, linuxUser, accountDigest });
    distributions.add(distributionKey);
    accountDigests.add(accountDigest);
  }
  return registeredProfiles;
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
    label: registration.linuxUser + '@' + registration.distributionName,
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

/** Kiểm tra đường dẫn làm việc Linux và sinh argv cho một lượt chat thuộc đúng binding. */
export function buildAntigravityWindowsSubsystemChatLaunch(registration, { runId, linuxWorkingDirectory,
  model, effort }) {
  if (!registration || typeof registration !== 'object' ||
    typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(runId) ||
    typeof linuxWorkingDirectory !== 'string' || !linuxWorkingDirectory.startsWith('/') ||
    /[\u0000-\u001f\u007f]/u.test(linuxWorkingDirectory) ||
    typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(model) ||
    typeof effort !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u.test(effort)) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CHAT_INVALID');
  }

  const unitName = 'harness-chat-' + createHash('sha256').update(runId).digest('hex').slice(0, 32);
  const linuxHomeDirectory = '/home/' + registration.linuxUser;
  const launcher = linuxHomeDirectory + '/.local/bin/harness-pilot-run-in-profile';
  const identityProbe = linuxHomeDirectory + '/.local/state/harness-wsl-pilot/drive-identity-tui.py';
  const windowsSubsystemArguments = ['--distribution', registration.distributionName,
    '--user', registration.linuxUser, '--cd', linuxHomeDirectory, '--exec'];
  const antigravityArguments = ['agy', '--mode', 'plan', '--sandbox', '--disable-slash-commands',
    '--model', model, '--effort', effort, '--input-format', 'text', '--print'];
  const commandArguments = [...windowsSubsystemArguments, '/usr/bin/systemd-run', '--user', '--wait', '--pipe', '--collect',
    '--unit=' + unitName, '--property=KillMode=control-group', '--property=TimeoutStopSec=2s',
    '--property=RuntimeMaxSec=' + CHAT_RUNTIME_LIMIT, '--property=WorkingDirectory=' + linuxWorkingDirectory,
    '--', '/usr/bin/python3', '-c', CHAT_IDENTITY_GATE, identityProbe, registration.accountDigest,
    launcher, ...antigravityArguments];
  return { unitName, commandArguments };
}

/**
 * Chuẩn bị phép đo giới hạn theo hồ sơ đang giữ lease, ví dụ hồ sơ C chỉ gọi bản Linux của C.
 * @param registeredProfiles Bảng đã kiểm khi khởi động máy chủ.
 * @param profileDirectory Thư mục hồ sơ vừa được broker xác minh lại.
 * @returns Thông tin chạy và khóa cache của bản Linux, hoặc undefined nếu máy vẫn dùng cấu hình cũ.
 */
export function selectAntigravityWindowsSubsystemUsage(registeredProfiles, profileDirectory) {
  const registration = registeredProfiles.get(normalizeProfileDirectory(profileDirectory));
  if (!registration) {
    if (registeredProfiles.size === 0) return undefined;
    // Máy đã dùng hồ sơ WSL. Một thư mục ngoài danh sách không được đọc kho đăng nhập Windows.
    return {
      cacheScope: 'unregistered',
      /** Trả lý do từ chối cho màn hình Usage mà không mở một tiến trình dùng sai kho. */
      async collect() {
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

  /**
   * Chạy đúng một phép kiểm trong Linux và giữ giới hạn dọn tiến trình của bộ chạy Windows.
   * @param runningOptions Tùy chọn môi trường, giới hạn và callback dọn tiến trình của broker.
   * @param commandArguments Chương trình Linux và danh sách đối số cố định.
   * @returns Kết quả bộ chạy, gồm byte đầu ra hoặc mã lỗi.
   */
  function runBoundedLinuxCommand(runningOptions, commandArguments) {
    const linuxDeadlineMilliseconds = Math.max(1, runningOptions.timeoutMs - 250);
    return runBoundedCli({ ...runningOptions, executable,
      args: [...windowsSubsystemArguments, '/usr/bin/timeout', '--kill-after=0.2s',
        String(linuxDeadlineMilliseconds / 1000) + 's', ...commandArguments],
    });
  }

  /** Xác nhận binding bằng digest trước khi giao hồ sơ cho chat hoặc Account Pool. */
  async function verifyIdentity(runningOptions) {
    const result = await runBoundedLinuxCommand(runningOptions, ['/usr/bin/python3', identityProbe]);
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
    const result = await runBoundedLinuxCommand({ ...runningOptions,
      timeoutMs: Math.min(runningOptions.timeoutMs, CHAT_HELP_TIMEOUT_MILLISECONDS), maxBytes: CHAT_HELP_OUTPUT_BYTES },
    [launcher, 'agy', '--help']);
    if (result.reason) return { supported: false };
    const helpText = Buffer.concat([result.value, result.stderr ?? Buffer.alloc(0)]).toString('utf8');
    const hasEveryRequiredOption = CHAT_REQUIRED_OPTIONS.every((option) =>
      new RegExp('(^|[^\\w-])' + option.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&') + '(?=$|[^\\w-])', 'im').test(helpText));
    const hasReadOnlyMode = /--mode[^\r\n]{0,160}\bplan\b/i.test(helpText) &&
      /--input-format[^\r\n]{0,160}\btext\b/i.test(helpText);
    return { supported: hasEveryRequiredOption && hasReadOnlyMode };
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
    if (typeof unitName !== 'string' || !/^harness-chat-[a-f0-9]{32}$/u.test(unitName)) {
      return { stopped: false, reason: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CHAT_UNIT_INVALID' };
    }
    const stopTimeoutSeconds = (CHAT_STOP_TIMEOUT_MILLISECONDS - 500) / 1000;
    const result = await runBoundedCli({ ...runningOptions, executable,
      timeoutMs: CHAT_STOP_TIMEOUT_MILLISECONDS,
      args: [...windowsSubsystemArguments, '/usr/bin/timeout', '--kill-after=0.2s',
        stopTimeoutSeconds + 's', '/usr/bin/systemctl', '--user', 'stop', unitName + '.service'],
    });
    return result.reason ? { stopped: false, reason: result.reason } : { stopped: true };
  }

  /**
   * Kiểm tra đúng email trước khi đọc quota, rồi trả JSON của CLI cho bộ đọc hiện có.
   * @param runningOptions Tham số phép đo do runtime cung cấp khi vẫn giữ lease.
   * @returns Kết quả đọc quota. Nếu CLI báo email khác, trả mã lỗi để runtime giữ quota UNKNOWN.
   */
  async function collectVerifiedAntigravityQuota(runningOptions) {
    const startedAtMilliseconds = performance.now();
    const identityResult = await verifyIdentity(runningOptions);
    if (!identityResult.verified) return { reason: identityResult.reason };
    // Hai tiến trình dùng chung một ngân sách thời gian. Phép kiểm danh tính chậm không kéo dài vòng đọc quota.
    const remainingMilliseconds = Math.floor(runningOptions.timeoutMs - (performance.now() - startedAtMilliseconds));
    if (remainingMilliseconds <= 250) return { reason: 'TIMEOUT' };
    return runBoundedLinuxCommand({ ...runningOptions, timeoutMs: remainingMilliseconds },
      [launcher, 'agy', '--print', '/usage', '--output-format', 'json']);
  }

  /** Đọc danh sách model thật trong đúng hồ sơ WSL sau khi xác minh accountDigest (ACC-05 / POL-03). */
  async function listModels(runningOptions) {
    const startedAtMilliseconds = performance.now();
    const identityResult = await verifyIdentity(runningOptions);
    if (!identityResult.verified) return { reason: identityResult.reason };
    const remainingMilliseconds = Math.floor(runningOptions.timeoutMs - (performance.now() - startedAtMilliseconds));
    if (remainingMilliseconds <= 250) return { reason: 'TIMEOUT' };
    return runBoundedLinuxCommand({ ...runningOptions, timeoutMs: remainingMilliseconds },
      [launcher, 'agy', 'models']);
  }

  return {
    // Cùng một thư mục có thể được cấu hình lại cho tài khoản khác khi mở máy chủ mới.
    cacheScope: [registration.distributionName.toLowerCase(), registration.linuxUser, registration.accountDigest].join('|'),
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
export function assertNoAntigravityWindowsFallback(registeredProfiles, { provider, executablePath, profileDirectory }) {
  if (provider !== 'antigravity' || !registeredProfiles || registeredProfiles.size === 0) return;
  const registration = typeof profileDirectory === 'string'
    ? registeredProfiles.get(normalizeProfileDirectory(profileDirectory))
    : null;
  if (!registration) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
  }
  const executableBaseName = filePath.basename(String(executablePath ?? '')).toLowerCase();
  if (executableBaseName !== 'wsl.exe') {
    throw createFileSystemError('ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_BLOCKED');
  }
}
