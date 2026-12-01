import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createFileSystemError, reparsePoints, requirePhysicalDirectory } from '../../core/safe_file_system_operation.mjs';

const CODEX_THREAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROFILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;
const ROLLOUT_DIRECTORY_PARTS = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/];
const MAXIMUM_ROLLOUT_HEADER_BYTES = 64 * 1024;
const DEFAULT_MAXIMUM_ROLLOUT_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAXIMUM_SESSION_TREE_ENTRIES = 20_000;
const SAFE_PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Tạo lỗi có mã ổn định để runtime có thể giữ nguyên trạng thái chờ an toàn. */
function failWithCode(errorCode) {
  throw createFileSystemError(errorCode);
}

/** Chuẩn hóa đường dẫn để so sánh cùng cách trên Windows và hệ điều hành khác. */
function normalizePathForComparison(targetPath) {
  const normalizedPath = filePath.resolve(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath;
}

/** Kiểm tra một đường dẫn có nằm trong thư mục gốc đã được cấp hay không. */
function isContainedPath(rootDirectory, targetPath) {
  const relativePath = filePath.relative(rootDirectory, targetPath);
  return relativePath === '' || (!filePath.isAbsolute(relativePath) && relativePath !== '..' &&
    !relativePath.startsWith('..' + filePath.sep));
}

/** Yêu cầu thư mục vật lý và thu thập đường dẫn để kiểm tra junction/reparse sau lượt quét. */
function inspectPhysicalDirectory(directoryPath, pathsToInspect) {
  let physicalDirectory;
  try {
    physicalDirectory = requirePhysicalDirectory(directoryPath);
  } catch {
    failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
  }
  if (normalizePathForComparison(directoryPath) !== normalizePathForComparison(physicalDirectory)) {
    failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
  }
  pathsToInspect.push(physicalDirectory);
  return physicalDirectory;
}

/** Chặn mọi symlink, junction hoặc điểm chuyển hướng trong các đường dẫn đã duyệt. */
function rejectReparsePoints(pathsToInspect) {
  let points;
  try {
    points = reparsePoints([...new Set(pathsToInspect)]);
  } catch {
    failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
  }
  if (points.size > 0) failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
}

/** Đọc riêng dòng session_meta để kiểm định lượt mà không nạp transcript vào bộ nhớ. */
function readRolloutHeader(rolloutPath) {
  const descriptor = fileSystem.openSync(rolloutPath, 'r');
  const chunks = [];
  let totalBytes = 0;
  try {
    while (totalBytes <= MAXIMUM_ROLLOUT_HEADER_BYTES) {
      const chunk = Buffer.alloc(Math.min(4096, MAXIMUM_ROLLOUT_HEADER_BYTES + 1 - totalBytes));
      const bytesRead = fileSystem.readSync(descriptor, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      const usedChunk = chunk.subarray(0, bytesRead);
      const newlineIndex = usedChunk.indexOf(0x0a);
      chunks.push(newlineIndex === -1 ? usedChunk : usedChunk.subarray(0, newlineIndex));
      totalBytes += newlineIndex === -1 ? bytesRead : newlineIndex + 1;
      if (newlineIndex !== -1) break;
    }
  } finally {
    fileSystem.closeSync(descriptor);
  }
  if (totalBytes > MAXIMUM_ROLLOUT_HEADER_BYTES) failWithCode('ERR_CODEX_RESUME_ROLLOUT_INVALID');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/\r$/, ''));
  } catch {
    failWithCode('ERR_CODEX_RESUME_ROLLOUT_INVALID');
  }
}

/** Kiểm tra đúng thread UUID và thư mục làm việc đã được ghi trong dòng đầu của rollout. */
function validateRolloutHeader(rolloutPath, threadId, workingDirectory) {
  const header = readRolloutHeader(rolloutPath);
  const payload = header?.payload;
  if (header?.type !== 'session_meta' || payload?.id !== threadId || typeof payload.cwd !== 'string' ||
    normalizePathForComparison(payload.cwd) !== normalizePathForComparison(workingDirectory)) {
    failWithCode('ERR_CODEX_RESUME_ROLLOUT_SCOPE_MISMATCH');
  }
  return header;
}

/** Xác nhận hồ sơ đến từ pool đã quản lý và hai đầu cùng hãng, dự án, loại workspace. */
function validateManagedProfilePair({ sourceProfile, targetProfile, projectId, profilesRoot }) {
  const validProfile = (profile) => profile && typeof profile === 'object' &&
    typeof profile.profileId === 'string' && PROFILE_ID_PATTERN.test(profile.profileId) &&
    typeof profile.authDirectory === 'string' && profile.status === 'ACTIVE' && profile.provider === 'codex' &&
    profile.projectId === projectId && ['BUSINESS', 'PERSONAL'].includes(profile.workspaceType);
  if (!validProfile(sourceProfile) || !validProfile(targetProfile) || sourceProfile.profileId === targetProfile.profileId ||
    sourceProfile.workspaceType !== targetProfile.workspaceType) {
    failWithCode('ERR_CODEX_RESUME_SCOPE_INVALID');
  }
  const physicalProfilesRoot = requirePhysicalDirectory(profilesRoot);
  const getManagedHome = (profile) => {
    const expectedHome = filePath.join(physicalProfilesRoot, 'codex-' + profile.profileId);
    if (normalizePathForComparison(profile.authDirectory ?? '') !== normalizePathForComparison(expectedHome)) {
      failWithCode('ERR_CODEX_RESUME_SCOPE_INVALID');
    }
    return expectedHome;
  };
  return { physicalProfilesRoot, sourceHome: getManagedHome(sourceProfile), targetHome: getManagedHome(targetProfile) };
}

/** Tìm duy nhất một rollout Codex trong thư mục ngày và không đọc nội dung hội thoại. */
function findExactRollout({ sessionsRoot, threadId, workingDirectory, maximumEntries, maximumRolloutBytes, pathsToInspect }) {
  const directoryStack = [{ directoryPath: sessionsRoot, depth: 0 }];
  const matchingRollouts = [];
  let inspectedEntryCount = 0;
  while (directoryStack.length > 0) {
    const current = directoryStack.pop();
    const entries = fileSystem.readdirSync(current.directoryPath, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      inspectedEntryCount += 1;
      if (inspectedEntryCount > maximumEntries || entry.isSymbolicLink()) {
        failWithCode('ERR_CODEX_RESUME_ROLLOUT_UNSAFE');
      }
      const entryPath = filePath.join(current.directoryPath, entry.name);
      pathsToInspect.push(entryPath);
      const entryStat = fileSystem.lstatSync(entryPath, { bigint: true });
      if (entryStat.isSymbolicLink()) failWithCode('ERR_CODEX_RESUME_ROLLOUT_UNSAFE');
      if (entry.isDirectory() && current.depth < ROLLOUT_DIRECTORY_PARTS.length &&
        ROLLOUT_DIRECTORY_PARTS[current.depth].test(entry.name)) {
        directoryStack.push({ directoryPath: entryPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || current.depth !== ROLLOUT_DIRECTORY_PARTS.length ||
        !/^rollout-[A-Za-z0-9._-]+\.jsonl$/i.test(entry.name) ||
        !entry.name.toLowerCase().endsWith('-' + threadId.toLowerCase() + '.jsonl')) continue;
      if (entryStat.nlink !== 1n || entryStat.size <= 0n || entryStat.size > BigInt(maximumRolloutBytes)) {
        failWithCode('ERR_CODEX_RESUME_ROLLOUT_UNSAFE');
      }
      const header = validateRolloutHeader(entryPath, threadId, workingDirectory);
      if (header.payload.id === threadId) matchingRollouts.push(entryPath);
    }
  }
  if (matchingRollouts.length !== 1) {
    failWithCode(matchingRollouts.length === 0
      ? 'ERR_CODEX_RESUME_ROLLOUT_NOT_FOUND' : 'ERR_CODEX_RESUME_ROLLOUT_AMBIGUOUS');
  }
  return matchingRollouts[0];
}

/** Tìm một lượt trong đúng hồ sơ Codex nguồn đã được kiểm tra với cùng thư mục làm việc. */
export function findCodexSessionRollout({ profilesRoot, sourceProfile, targetProfile, projectId, threadId,
  workingDirectory, maximumRolloutBytes = DEFAULT_MAXIMUM_ROLLOUT_BYTES,
  maximumSessionTreeEntries = DEFAULT_MAXIMUM_SESSION_TREE_ENTRIES } = {}) {
  if (!SAFE_PROJECT_ID_PATTERN.test(projectId ?? '') || typeof profilesRoot !== 'string' ||
    typeof workingDirectory !== 'string' || workingDirectory.length === 0 ||
    !CODEX_THREAD_ID_PATTERN.test(threadId ?? '') || !Number.isSafeInteger(maximumRolloutBytes) ||
    maximumRolloutBytes < 1 || maximumRolloutBytes > DEFAULT_MAXIMUM_ROLLOUT_BYTES ||
    !Number.isSafeInteger(maximumSessionTreeEntries) || maximumSessionTreeEntries < 1 ||
    maximumSessionTreeEntries > DEFAULT_MAXIMUM_SESSION_TREE_ENTRIES) {
    failWithCode('ERR_CODEX_RESUME_INPUT_INVALID');
  }
  const pathsToInspect = [];
  const { physicalProfilesRoot, sourceHome } = validateManagedProfilePair({ sourceProfile, targetProfile,
    projectId, profilesRoot });
  const physicalWorkingDirectory = inspectPhysicalDirectory(workingDirectory, pathsToInspect);
  const physicalSourceHome = inspectPhysicalDirectory(sourceHome, pathsToInspect);
  if (!isContainedPath(physicalProfilesRoot, physicalSourceHome)) failWithCode('ERR_CODEX_RESUME_SCOPE_INVALID');
  const sessionsRoot = filePath.join(physicalSourceHome, 'sessions');
  const physicalSessionsRoot = inspectPhysicalDirectory(sessionsRoot, pathsToInspect);
  const rolloutPath = findExactRollout({ sessionsRoot: physicalSessionsRoot, threadId, workingDirectory: physicalWorkingDirectory,
    maximumEntries: maximumSessionTreeEntries, maximumRolloutBytes, pathsToInspect });
  rejectReparsePoints(pathsToInspect);
  return { rolloutPath, sessionsRoot: physicalSessionsRoot, workingDirectory: physicalWorkingDirectory,
    relativeRolloutPath: filePath.relative(physicalSessionsRoot, rolloutPath) };
}

/** So sánh danh tính tệp trước và sau khi sao chép để phát hiện thay đổi giữa chừng. */
function hasSameFileSnapshot(leftStat, rightStat) {
  return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino && leftStat.size === rightStat.size &&
    leftStat.mtimeNs === rightStat.mtimeNs && leftStat.ctimeNs === rightStat.ctimeNs && leftStat.nlink === 1n;
}

/** Tính SHA-256 theo từng khối để đối chiếu bản sao mà không giữ transcript trong bộ nhớ. */
function hashRegularFile(targetPath) {
  const digest = createHash('sha256');
  const descriptor = fileSystem.openSync(targetPath, 'r');
  const buffer = Buffer.alloc(64 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = fileSystem.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      digest.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fileSystem.closeSync(descriptor);
  }
  return digest.digest('hex');
}

/** Tạo từng thư mục con sau khi xác nhận mỗi nút hiện có vẫn là thư mục vật lý riêng. */
function ensurePhysicalSubdirectories(rootDirectory, relativeParts, pathsToInspect) {
  let currentDirectory = rootDirectory;
  for (const part of relativeParts) {
    currentDirectory = filePath.join(currentDirectory, part);
    if (!fileSystem.existsSync(currentDirectory)) fileSystem.mkdirSync(currentDirectory);
    const physicalDirectory = inspectPhysicalDirectory(currentDirectory, pathsToInspect);
    if (normalizePathForComparison(physicalDirectory) !== normalizePathForComparison(currentDirectory)) {
      failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
    }
  }
  return currentDirectory;
}

/** Sao chép đúng rollout đã chọn bằng tệp mới, giới hạn byte và kiểm tra lại danh tính nguồn. */
function copyExactRollout(sourcePath, targetPath, maximumRolloutBytes) {
  const sourceStatBefore = fileSystem.lstatSync(sourcePath, { bigint: true });
  if (!sourceStatBefore.isFile() || sourceStatBefore.isSymbolicLink() || sourceStatBefore.nlink !== 1n ||
    sourceStatBefore.size <= 0n || sourceStatBefore.size > BigInt(maximumRolloutBytes)) {
    failWithCode('ERR_CODEX_RESUME_ROLLOUT_UNSAFE');
  }
  const sourceDescriptor = fileSystem.openSync(sourcePath, 'r');
  let targetDescriptor = null;
  let targetCreated = false;
  let totalBytes = 0;
  let copyError = null;
  let copyResult = null;
  const sourceDigest = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  try {
    if (!hasSameFileSnapshot(sourceStatBefore, fileSystem.fstatSync(sourceDescriptor, { bigint: true }))) {
      failWithCode('ERR_CODEX_RESUME_ROLLOUT_CHANGED');
    }
    targetDescriptor = fileSystem.openSync(targetPath, 'wx', 0o600);
    targetCreated = true;
    let bytesRead;
    while ((bytesRead = fileSystem.readSync(sourceDescriptor, buffer, 0, buffer.length, null)) > 0) {
      totalBytes += bytesRead;
      if (totalBytes > maximumRolloutBytes) failWithCode('ERR_CODEX_RESUME_ROLLOUT_TOO_LARGE');
      const chunk = buffer.subarray(0, bytesRead);
      sourceDigest.update(chunk);
      let writtenBytes = 0;
      while (writtenBytes < bytesRead) {
        const chunkBytesWritten = fileSystem.writeSync(targetDescriptor, chunk, writtenBytes, bytesRead - writtenBytes);
        if (chunkBytesWritten < 1) failWithCode('ERR_CODEX_RESUME_ROLLOUT_COPY_INVALID');
        writtenBytes += chunkBytesWritten;
      }
    }
    fileSystem.fsyncSync(targetDescriptor);
    if (!hasSameFileSnapshot(sourceStatBefore, fileSystem.fstatSync(sourceDescriptor, { bigint: true }))) {
      failWithCode('ERR_CODEX_RESUME_ROLLOUT_CHANGED');
    }
    const targetStat = fileSystem.fstatSync(targetDescriptor, { bigint: true });
    const targetDigest = sourceDigest.digest('hex');
    if (!targetStat.isFile() || targetStat.nlink !== 1n || targetStat.size !== BigInt(totalBytes) ||
      (targetStat.dev === sourceStatBefore.dev && targetStat.ino === sourceStatBefore.ino) ||
      hashRegularFile(targetPath) !== targetDigest) {
      failWithCode('ERR_CODEX_RESUME_ROLLOUT_COPY_INVALID');
    }
    copyResult = { size: totalBytes };
  } catch (error) {
    copyError = error;
  } finally {
    if (targetDescriptor !== null) fileSystem.closeSync(targetDescriptor);
    fileSystem.closeSync(sourceDescriptor);
  }
  if (copyError) {
    if (targetCreated) {
      try { fileSystem.unlinkSync(targetPath); } catch { /* Keep the original copy error for the caller. */ }
    }
    throw copyError;
  }
  return copyResult;
}

/** Gieo riêng một JSONL thread sang hồ sơ Codex cùng phạm vi và khóa tranh chấp theo thread. */
export function seedCodexSessionRollout(options = {}) {
  const { profilesRoot, sourceProfile, targetProfile, projectId, threadId, workingDirectory,
    maximumRolloutBytes = DEFAULT_MAXIMUM_ROLLOUT_BYTES,
    maximumSessionTreeEntries = DEFAULT_MAXIMUM_SESSION_TREE_ENTRIES } = options;
  const located = findCodexSessionRollout({ profilesRoot, sourceProfile, targetProfile, projectId, threadId,
    workingDirectory, maximumRolloutBytes, maximumSessionTreeEntries });
  const targetHome = filePath.join(requirePhysicalDirectory(profilesRoot), 'codex-' + targetProfile.profileId);
  const pathsToInspect = [targetHome];
  const physicalTargetHome = inspectPhysicalDirectory(targetHome, pathsToInspect);
  const physicalProfilesRoot = requirePhysicalDirectory(profilesRoot);
  if (!isContainedPath(physicalProfilesRoot, physicalTargetHome)) failWithCode('ERR_CODEX_RESUME_SCOPE_INVALID');
  const lockPath = filePath.join(physicalProfilesRoot,
    '.codex-resume-' + targetProfile.profileId + '-' + threadId + '.lock');
  let lockDescriptor;
  try {
    lockDescriptor = fileSystem.openSync(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') failWithCode('ERR_CODEX_RESUME_CONCURRENT');
    throw error;
  }
  let targetCreated = false;
  let targetPath = null;
  try {
    const relativeParts = located.relativeRolloutPath.split(filePath.sep);
    if (relativeParts.length !== ROLLOUT_DIRECTORY_PARTS.length + 1 ||
      !relativeParts.slice(0, -1).every((part, index) => ROLLOUT_DIRECTORY_PARTS[index].test(part))) {
      failWithCode('ERR_CODEX_RESUME_ROLLOUT_UNSAFE');
    }
    rejectReparsePoints(pathsToInspect);
    const targetSessionsRoot = filePath.join(physicalTargetHome, 'sessions');
    if (!fileSystem.existsSync(targetSessionsRoot)) fileSystem.mkdirSync(targetSessionsRoot);
    const physicalTargetSessionsRoot = inspectPhysicalDirectory(targetSessionsRoot, pathsToInspect);
    const targetParent = ensurePhysicalSubdirectories(physicalTargetSessionsRoot, relativeParts.slice(0, -1), pathsToInspect);
    targetPath = filePath.join(targetParent, relativeParts.at(-1));
    if (!isContainedPath(physicalTargetHome, targetPath)) failWithCode('ERR_CODEX_RESUME_PATH_UNSAFE');
    if (fileSystem.existsSync(targetPath)) failWithCode('ERR_CODEX_RESUME_ROLLOUT_EXISTS');
    const copied = copyExactRollout(located.rolloutPath, targetPath, maximumRolloutBytes);
    targetCreated = true;
    validateRolloutHeader(targetPath, threadId, located.workingDirectory);
    rejectReparsePoints([...pathsToInspect, located.rolloutPath, targetPath]);
    return { threadId, seeded: true, sourcePath: located.rolloutPath, targetPath, size: copied.size };
  } catch (error) {
    if (targetCreated && targetPath) {
      try { fileSystem.unlinkSync(targetPath); } catch { /* Do not replace the original validation error. */ }
    }
    throw error;
  } finally {
    const openedLockStat = fileSystem.fstatSync(lockDescriptor, { bigint: true });
    fileSystem.closeSync(lockDescriptor);
    try {
      const currentLockStat = fileSystem.lstatSync(lockPath, { bigint: true });
      if (currentLockStat.isFile() && !currentLockStat.isSymbolicLink() && currentLockStat.nlink === 1n &&
        currentLockStat.dev === openedLockStat.dev && currentLockStat.ino === openedLockStat.ino) {
        fileSystem.unlinkSync(lockPath);
      }
    } catch { /* A leftover lock fails future resumes closed and needs owner review. */ }
  }
}

/** Lập đúng argv được CLI Codex quảng bá cho exec resume và không bật quyền vượt sandbox. */
export function buildCodexExecResumeArguments({ threadId, prompt = '-', model, effort,
  sandboxMode = 'workspace-write', fastModeEnabled = false, imagePaths = [] } = {}) {
  if (!CODEX_THREAD_ID_PATTERN.test(threadId ?? '') || typeof prompt !== 'string' || prompt.length === 0 ||
    typeof model !== 'string' || model.trim().length === 0 || typeof effort !== 'string' || effort.trim().length === 0 ||
    !['read-only', 'workspace-write'].includes(sandboxMode) || typeof fastModeEnabled !== 'boolean' ||
    !Array.isArray(imagePaths) ||
    imagePaths.some((imagePath) => typeof imagePath !== 'string' || imagePath.length === 0)) {
    failWithCode('ERR_CODEX_RESUME_INPUT_INVALID');
  }
  const argumentsList = ['exec', '--sandbox', sandboxMode, '--skip-git-repo-check', 'resume', '--json', '--model', model, '-c',
    'model_reasoning_effort=' + JSON.stringify(effort)];
  if (fastModeEnabled) argumentsList.push('-c', 'service_tier="fast"');
  for (const imagePath of imagePaths) argumentsList.push('--image', imagePath);
  argumentsList.push(threadId, prompt);
  return argumentsList;
}
