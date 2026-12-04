/** Kho metadata hiển thị Antigravity của Owner, nằm riêng khỏi cơ sở dữ liệu và nhật ký. */
import { execFileSync } from 'node:child_process';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFileSystemError, inspectTreePath, requirePhysicalDirectory, syncDirectory, writeFileAtomicallyOnSameVolume,
} from './safe_file_system_operation.mjs';

const cacheFileName = 'antigravity-wsl-ui-cache.json';
const maximumCacheBytes = 1024 * 1024;
// Dùng chung giới hạn khi đọc, ghi và dành chỗ cho không gian mới.
export const MAXIMUM_ANTIGRAVITY_UI_CACHE_ENTRIES = 512;
const distributionNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const linuxUserPattern = /^[a-z][a-z0-9_-]{0,31}$/u;
const allowedPlanBadges = new Set(['ULTRA', 'PRO', 'FREE', 'UNKNOWN']);
const allowedInspectionReasons = new Set([
  null, 'NOT_SIGNED_IN', 'INSPECT_TIMEOUT', 'INSPECT_PARSE_FAILED', 'AGY_NOT_FOUND', 'LINUX_USER_NOT_FOUND',
]);
const cacheEntryFields = [
  'distributionName', 'detectedLinuxUser', 'accountEmail', 'planTier', 'planBadge',
  'hasAntigravityCli', 'inspectReason', 'nickname', 'inspectedAtUtc', 'updatedAtUtc',
];
// Giữ SID của tài khoản chạy Harness sau lần xác minh Windows thành công đầu tiên.
let windowsCacheOwnerSecurityIdentifier;

/** Nhận diện email cả khi nó được ghép với tên gói hoặc nằm giữa một nhãn dài hơn. */
export function containsEmailLikePattern(text) {
  return typeof text === 'string' && /[^\s@<>]+@[^\s@<>.]+\.[^\s@<>.]+/u.test(text);
}

/** Trả nickname đã chuẩn hóa. Chuỗi rỗng sau khi trim là yêu cầu bỏ tên. */
export function validateAntigravityNickname(rawNickname) {
  const invalid = { valid: false, nickname: null, errorCode: 'ERROR_INVALID_ANTIGRAVITY_NICKNAME' };
  if (typeof rawNickname !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(rawNickname)) return invalid;
  const nickname = rawNickname.trim();
  if (nickname.length > 80) return invalid;
  if (containsEmailLikePattern(nickname)) {
    return { ...invalid, errorCode: 'ERROR_ANTIGRAVITY_LABEL_CONTAINS_EMAIL' };
  }
  return { valid: true, nickname: nickname || null, errorCode: null };
}

/** Chấp nhận thời điểm UTC theo ISO, có hoặc không có ba chữ số mili giây. */
function isUtcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return false;
  const date = new Date(value);
  const normalized = value.length === 20 ? value.replace(/Z$/u, '.000Z') : value;
  return Number.isFinite(date.getTime()) && date.toISOString() === normalized;
}

/** Kiểm cả khóa và shape để chỉ dữ liệu được phép mới đi qua biên đọc hoặc ghi. */
function isCacheEntry(distributionKey, entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
    Object.keys(entry).length !== cacheEntryFields.length ||
    !cacheEntryFields.every((field) => Object.hasOwn(entry, field))) return false;
  return typeof entry.distributionName === 'string' && distributionNamePattern.test(entry.distributionName) &&
    distributionKey === entry.distributionName.toLowerCase() &&
    (entry.detectedLinuxUser === null ||
      typeof entry.detectedLinuxUser === 'string' && linuxUserPattern.test(entry.detectedLinuxUser)) &&
    (entry.accountEmail === null || typeof entry.accountEmail === 'string' && entry.accountEmail.length <= 254 &&
      /^[^\s@\p{C}]+@[^\s@.\p{C}]+(?:\.[^\s@.\p{C}]+)+$/u.test(entry.accountEmail)) &&
    (entry.planTier === null || typeof entry.planTier === 'string' && entry.planTier.length <= 80 &&
      !/[\p{C}\u2028\u2029]/u.test(entry.planTier) && !containsEmailLikePattern(entry.planTier)) &&
    allowedPlanBadges.has(entry.planBadge) && [null, true, false].includes(entry.hasAntigravityCli) &&
    allowedInspectionReasons.has(entry.inspectReason) &&
    (entry.nickname === null || validateAntigravityNickname(entry.nickname).nickname === entry.nickname) &&
    (entry.inspectedAtUtc === null || isUtcTimestamp(entry.inspectedAtUtc)) && isUtcTimestamp(entry.updatedAtUtc);
}

/**
 * Kiểm ACL của thư mục và cache hiện tại trong một lượt. Khi ghi, siết ACL của tệp tạm trước byte đầu.
 * @param {string} directory Thư mục vật lý chứa cache.
 * @param {string | null} existingPath Tệp cache hiện tại nếu đã tồn tại.
 * @param {string | null} [temporaryPath] Tệp tạm độc quyền vẫn còn rỗng.
 * @throws ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE Khi không xác minh được quyền hoặc không khóa được tệp tạm.
 */
function requirePrivateWindowsCacheAccess(directory, existingPath, temporaryPath = null) {
  if (process.platform !== 'win32') return;
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $owner = $env:HARNESS_WSL_UI_CACHE_OWNER_SID
    if (!$owner) { $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    $administrators = 'S-1-5-32-544'
    $trusted = @($owner, 'S-1-5-18', $administrators) | Select-Object -Unique
    $broad = @('S-1-1-0', 'S-1-5-32-545', 'S-1-5-11', 'S-1-5-32-546', 'S-1-5-7')
    $directory = $env:HARNESS_WSL_UI_CACHE_DIRECTORY
    $existingPath = $env:HARNESS_WSL_UI_CACHE_EXISTING_PATH
    $temporaryPath = $env:HARNESS_WSL_UI_CACHE_TEMPORARY_PATH

    # Kiểm thuộc tính trước khi đọc hoặc đổi quyền để không đi theo reparse point.
    function Assert-PhysicalPath($path, $isDirectory) {
      $attributes = [IO.File]::GetAttributes($path)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
          ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $isDirectory)) { exit 1 }
    }

    # Đọc SID trực tiếp từ DACL để kết quả độc lập với ngôn ngữ của Windows.
    function Read-Descriptor($access) {
      $descriptor = [System.Security.AccessControl.RawSecurityDescriptor]::new($access.GetSecurityDescriptorBinaryForm(), 0)
      if ($null -eq $descriptor.DiscretionaryAcl) { exit 1 }
      return $descriptor
    }

    # Cache đã có chỉ được chứa SID tin cậy. Tệp mới phải có quyền trực tiếp và đầy đủ.
    function Assert-PrivateFile($path, $requireProtectedAcl) {
      Assert-PhysicalPath $path $false
      $descriptor = Read-Descriptor ([IO.File]::GetAccessControl($path))
      if ($descriptor.Owner.Value -notin $trusted) { exit 1 }
      if ($requireProtectedAcl -and
          !($descriptor.ControlFlags -band [System.Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)) { exit 1 }
      $granted = @()
      foreach ($rule in $descriptor.DiscretionaryAcl) {
        if ($rule -isnot [System.Security.AccessControl.CommonAce] -or $rule.IsCallback -or
            $rule.SecurityIdentifier.Value -notin $trusted) { exit 1 }
        if ($requireProtectedAcl) {
          if ($rule.IsInherited -or $rule.AceQualifier -ne 'AccessAllowed' -or
              ($rule.AccessMask -band [int][System.Security.AccessControl.FileSystemRights]::FullControl) -ne
              [int][System.Security.AccessControl.FileSystemRights]::FullControl) { exit 1 }
          $granted += $rule.SecurityIdentifier.Value
        }
      }
      if ($requireProtectedAcl) {
        foreach ($identifier in $trusted) { if ($identifier -notin $granted) { exit 1 } }
      }
    }

    Assert-PhysicalPath $directory $true
    $directoryDescriptor = Read-Descriptor ([IO.Directory]::GetAccessControl($directory))
    if ($directoryDescriptor.Owner.Value -notin @($owner, $administrators)) { exit 1 }
    # Các SID nội bộ hẹp có thể xuất hiện ở thư mục cha, gồm ACL kế thừa của AppContainer.
    foreach ($rule in $directoryDescriptor.DiscretionaryAcl) {
      if ($rule -isnot [System.Security.AccessControl.QualifiedAce]) { exit 1 }
      if ($rule.AceQualifier -eq 'AccessAllowed' -and $rule.SecurityIdentifier.Value -in $broad) { exit 1 }
    }
    if ($existingPath) { Assert-PrivateFile $existingPath $false }
    if ($temporaryPath) {
      Assert-PhysicalPath $temporaryPath $false
      $permissions = @($trusted | ForEach-Object { '*' + $_ + ':(F)' })
      & $env:HARNESS_WSL_UI_CACHE_ICACLS $temporaryPath '/inheritance:r' '/grant:r' @permissions '/L' | Out-Null
      if ($LASTEXITCODE -ne 0) { exit 1 }
      Assert-PrivateFile $temporaryPath $true
    }
    [Console]::WriteLine($owner)
  `;
  const systemDirectory = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const executable = join(systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const owner = execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, HARNESS_WSL_UI_CACHE_DIRECTORY: directory,
        HARNESS_WSL_UI_CACHE_EXISTING_PATH: existingPath ?? '',
        HARNESS_WSL_UI_CACHE_TEMPORARY_PATH: temporaryPath ?? '',
        HARNESS_WSL_UI_CACHE_OWNER_SID: windowsCacheOwnerSecurityIdentifier ?? '',
        HARNESS_WSL_UI_CACHE_ICACLS: join(systemDirectory, 'icacls.exe') },
      windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 16 * 1024,
    }).trim();
    if (!/^S-1-[0-9]+(?:-[0-9]+)+$/u.test(owner) ||
      windowsCacheOwnerSecurityIdentifier && owner !== windowsCacheOwnerSecurityIdentifier) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE');
    }
    windowsCacheOwnerSecurityIdentifier = owner;
  } catch {
    throw createFileSystemError('ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE');
  }
}

/** Chặn liên kết, tệp nhiều hard link và tệp cũ có quyền đọc rộng trước khi mở hoặc thay thế. */
function inspectCacheFile(directory) {
  const entry = inspectTreePath(directory, cacheFileName);
  if (entry.kind === 'absent') return entry;
  if (entry.kind !== 'file' || Number(entry.stat.nlink) !== 1 ||
    process.platform !== 'win32' && (Number(entry.stat.mode) & 0o077) !== 0) {
    throw createFileSystemError('ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE');
  }
  return entry;
}

/** Nạp cache với giới hạn đọc cố định. Cache hỏng hoặc không an toàn được xem như chưa quét. */
export function readAntigravityWslUiCache(dataDirectory) {
  try {
    const directory = requirePhysicalDirectory(dataDirectory);
    const inspection = inspectCacheFile(directory);
    if (inspection.kind === 'absent' || Number(inspection.stat.size) > maximumCacheBytes) return new Map();
    requirePrivateWindowsCacheAccess(directory, inspection.target);
    const descriptor = openSync(inspection.target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let bytes;
    try {
      const stat = fstatSync(descriptor, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== inspection.stat.dev || stat.ino !== inspection.stat.ino ||
        stat.size > BigInt(maximumCacheBytes)) return new Map();
      const buffer = Buffer.alloc(Number(stat.size) + 1);
      const byteCount = readSync(descriptor, buffer, 0, buffer.length, 0);
      if (byteCount !== Number(stat.size)) return new Map();
      bytes = buffer.subarray(0, byteCount);
    } finally {
      closeSync(descriptor);
    }
    const document = JSON.parse(bytes.toString('utf8'));
    if (document?.schemaVersion !== 1 || !document.entries ||
      typeof document.entries !== 'object' || Array.isArray(document.entries)) return new Map();
    const entries = Object.entries(document.entries);
    if (entries.length > MAXIMUM_ANTIGRAVITY_UI_CACHE_ENTRIES) return new Map();
    return new Map(entries.filter(([distributionKey, entry]) => isCacheEntry(distributionKey, entry)));
  } catch {
    return new Map();
  }
}

/** Ghi cache bằng tệp tạm có quyền riêng tư ngay từ trước byte đầu tiên. */
export function writeAntigravityWslUiCache(dataDirectory, cacheMap) {
  if (!(cacheMap instanceof Map) || cacheMap.size > MAXIMUM_ANTIGRAVITY_UI_CACHE_ENTRIES ||
    ![...cacheMap].every(([distributionKey, entry]) => isCacheEntry(distributionKey, entry))) {
    throw createFileSystemError('ERROR_INVALID_ANTIGRAVITY_UI_CACHE');
  }
  const content = Buffer.from(JSON.stringify({ schemaVersion: 1, entries: Object.fromEntries(cacheMap) }));
  if (content.length > maximumCacheBytes) throw createFileSystemError('ERROR_INVALID_ANTIGRAVITY_UI_CACHE');
  const directory = requirePhysicalDirectory(dataDirectory);
  const existingFile = inspectCacheFile(directory);
  writeFileAtomicallyOnSameVolume(join(directory, cacheFileName), content, {
    mode: 0o600,
    /** Kiểm lại quyền của tệp vừa tạo khi chưa ghi metadata. */
    onTempCreated({ tempPath, stat }) {
      if (process.platform !== 'win32') return;
      requirePrivateWindowsCacheAccess(directory, existingFile.target ?? null, tempPath);
      const currentTemporaryFile = lstatSync(tempPath, { bigint: true });
      if (!currentTemporaryFile.isFile() || currentTemporaryFile.nlink !== 1n || currentTemporaryFile.size !== 0n ||
        currentTemporaryFile.dev !== stat.dev || currentTemporaryFile.ino !== stat.ino) {
        throw createFileSystemError('ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE');
      }
    },
    /** Kiểm lại đường dẫn và quyền trước mỗi lần công bố bản mới. */
    beforeCommit() {
      requirePhysicalDirectory(directory);
      const currentFile = inspectCacheFile(directory);
      if (process.platform === 'win32' && (currentFile.kind !== existingFile.kind ||
        currentFile.kind === 'file' && (currentFile.stat.dev !== existingFile.stat.dev ||
          currentFile.stat.ino !== existingFile.stat.ino || currentFile.stat.ctimeNs !== existingFile.stat.ctimeNs))) {
        throw createFileSystemError('ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE');
      }
    },
  });
  syncDirectory(directory);
}
