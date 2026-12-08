/** Đọc văn bản cho trang Viewer sau khi runtime đã cấp quyền trên gốc dự án. */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createFileSystemError } from './safe_file_system_operation.mjs';

const maximumFileBytes = 512 * 1024;
const harnessDocumentDirectories = new Set(['docs', '.agents']);
const windowsDrivePrefix = /^[a-z]:\//iu;
const controlCharacters = /[\u0000-\u001f\u007f]/u;
const forbiddenComponent = /^(?:\.env.*|.*\.db[^/]*|.*\.(?:key|pem|pfx|p12)|.*secret.*|auth\.json|credentials.*|antigravity-wsl-(?:ui-cache|profiles)\.json|\.git|\.codex|\.gemini)$/isu;
const windowsDeviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;
const languages = new Map([
  ['.md', 'markdown'], ['.mdx', 'markdown'], ['.markdown', 'markdown'],
  ['.mjs', 'javascript'], ['.cjs', 'javascript'], ['.js', 'javascript'], ['.jsx', 'javascript'],
  ['.ts', 'typescript'], ['.tsx', 'typescript'], ['.cs', 'csharp'], ['.py', 'python'],
  ['.html', 'html'], ['.css', 'css'], ['.json', 'json'], ['.yaml', 'yaml'], ['.yml', 'yaml'],
  ['.xml', 'xml'], ['.sql', 'sql'], ['.ps1', 'powershell'], ['.sh', 'shell'],
]);

/** Gom mọi trường hợp vượt quyền vào cùng mã lỗi, không đính kèm đường dẫn đĩa. */
function forbiddenFile() {
  return createFileSystemError('ERR_FILE_VIEW_FORBIDDEN');
}

/** Tách dòng đích và giải mã URI mà chưa rút gọn "..", để còn kiểm tra ranh giới. */
function normalizeViewerPath(requestedPath) {
  if (typeof requestedPath !== 'string' || !requestedPath || controlCharacters.test(requestedPath)) throw forbiddenFile();
  let normalized = requestedPath.replace(/#L\d+(?:-L?\d+)?$/iu, '');
  if (/^file:/iu.test(normalized)) {
    const match = /^file:\/\/(\/[^?]*)$/iu.exec(normalized);
    if (!match) throw forbiddenFile();
    try { normalized = decodeURIComponent(match[1]); } catch { throw forbiddenFile(); }
    normalized = normalized.replace(/^\/(?=[a-z]:\/)/iu, '');
  }
  normalized = normalized.replaceAll('\\', '/');
  if (process.platform === 'win32') {
    normalized = normalized.replace(/^\/mnt\/([a-z])(?=\/)/iu, (_, driveLetter) => driveLetter.toUpperCase() + ':');
  }
  const withoutDrive = normalized.replace(windowsDrivePrefix, '');
  if (!normalized || normalized.startsWith('//') || controlCharacters.test(normalized) || withoutDrive.includes(':') ||
    (process.platform === 'win32' && normalized.startsWith('/'))) throw forbiddenFile();
  // Kiểm cả các thành phần sẽ bị bỏ khi rút gọn đường dẫn.
  for (const component of withoutDrive.split('/')) {
    if (!component || component === '.' || component === '..') continue;
    if (forbiddenComponent.test(component) || (process.platform === 'win32' &&
      (/[. ]$/u.test(component) || /[<>|?*"]/u.test(component) || windowsDeviceName.test(component)))) {
      throw forbiddenFile();
    }
  }
  return normalized;
}

/** Lấy phần nằm sau gốc tuyệt đối, giữ nguyên thành phần để kiểm ".." tại gốc đó. */
function relativeToTrustedRoot(normalized, root) {
  const normalizedRoot = root.replaceAll('\\', '/').replace(/\/$/u, '');
  const comparePath = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  const compareRoot = process.platform === 'win32' ? normalizedRoot.toLowerCase() : normalizedRoot;
  if (comparePath === compareRoot) return '';
  if (!comparePath.startsWith(compareRoot + '/')) return null;
  return normalized.slice(normalizedRoot.length + 1);
}

/** Rút gọn tên tương đối, giữ những thư mục bị ".." bỏ qua để vẫn kiểm liên kết. */
function collectPathComponents(relativePath) {
  const components = [];
  const canceledDirectories = [];
  // Duyệt từ gốc sang đích để phát hiện thời điểm ".." bước ra ngoài gốc.
  for (const component of relativePath.split('/')) {
    if (!component || component === '.') continue;
    if (component === '..') {
      if (!components.length) throw forbiddenFile();
      canceledDirectories.push([...components]);
      components.pop();
    } else {
      components.push(component);
    }
  }
  return { components, canceledDirectories };
}

/** Xác minh gốc và từng cấp vật lý trước khi trả tên tệp cùng danh tính trên đĩa. */
function inspectViewerPath(root, components, expectFile = true) {
  let target = root;
  const identities = [];
  // Kiểm gốc rồi mới đi vào từng cấp con. Tệp cuối cùng phải là tệp thường.
  for (let componentIndex = 0; componentIndex <= components.length; componentIndex++) {
    if (componentIndex > 0) target = filePath.join(target, components[componentIndex - 1]);
    const metadata = fileSystem.lstatSync(target, { bigint: true });
    const expectRegularFile = expectFile && componentIndex === components.length;
    if (metadata.isSymbolicLink() || (expectRegularFile ? !metadata.isFile() : !metadata.isDirectory()) ||
      filePath.relative(target, fileSystem.realpathSync.native(target)) !== '') throw forbiddenFile();
    identities.push(metadata);
  }
  return { target, identities };
}

/** So mã thiết bị và inode để nhận diện cùng một mục trên đĩa. */
function sameFileIdentity(first, second) {
  return first.dev === second.dev && first.ino === second.ino;
}

/** Đọc tối đa 512 KiB và một byte phát hiện tệp phình, đối chiếu đường dẫn và descriptor trước/sau. */
function readViewerText(root, { components, canceledDirectories }) {
  // Tên dạng folder/../file vẫn phải đi qua một thư mục thật, kể cả khi folder bị rút gọn.
  for (const canceledDirectory of canceledDirectories) inspectViewerPath(root, canceledDirectory, false);
  const initial = inspectViewerPath(root, components);
  let descriptor;
  /** Kiểm lại tên đã mở, cả chuỗi thư mục và đối tượng thật mà descriptor đang giữ. */
  function verifyOpenFile() {
    const current = inspectViewerPath(root, components);
    const openedMetadata = fileSystem.fstatSync(descriptor, { bigint: true });
    // Một hard link có thể đặt lại tên cho tệp bí mật bên ngoài gốc. Chỉ đọc tệp có đúng một tên vật lý.
    if (!openedMetadata.isFile() || openedMetadata.nlink !== 1n || !sameFileIdentity(openedMetadata, current.identities.at(-1)) ||
      current.identities.some((metadata, identityIndex) => !sameFileIdentity(metadata, initial.identities[identityIndex]))) {
      throw forbiddenFile();
    }
    if (openedMetadata.size > BigInt(maximumFileBytes)) throw createFileSystemError('ERR_FILE_TOO_LARGE');
  }
  try {
    descriptor = fileSystem.openSync(initial.target, fileSystem.constants.O_RDONLY |
      (fileSystem.constants.O_NOFOLLOW ?? 0) | (fileSystem.constants.O_NONBLOCK ?? 0));
    verifyOpenFile();
    const buffer = Buffer.allocUnsafe(maximumFileBytes + 1);
    let bytesRead = 0;
    // Đọc tiếp đến EOF hoặc byte vượt trần, kể cả khi một lần đọc chỉ trả một phần dữ liệu.
    while (bytesRead < buffer.length) {
      const receivedBytes = fileSystem.readSync(descriptor, buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!receivedBytes) break;
      bytesRead += receivedBytes;
    }
    if (bytesRead > maximumFileBytes) throw createFileSystemError('ERR_FILE_TOO_LARGE');
    verifyOpenFile();
    const contents = buffer.subarray(0, bytesRead);
    if (contents.includes(0)) throw forbiddenFile();
    return { path: initial.target, content: contents.toString('utf8') };
  } catch (error) {
    // Sau khi đã xác minh đường dẫn ban đầu, tên biến mất là thay đổi trong lúc đọc.
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw forbiddenFile();
    throw error;
  } finally {
    if (descriptor !== undefined) fileSystem.closeSync(descriptor);
  }
}

/** Chọn đúng gốc vật lý và trả văn bản cùng metadata cho hợp đồng trang Viewer. */
export function readProjectFileContent(requestedPath, { physicalProjectRoot, harnessRepositoryRoot, isPortable }) {
  const normalized = normalizeViewerPath(requestedPath);
  const isAbsolute = filePath.isAbsolute(normalized) || windowsDrivePrefix.test(normalized);
  const projectPath = isAbsolute ? relativeToTrustedRoot(normalized, physicalProjectRoot) : normalized;
  const harnessPath = isAbsolute ? relativeToTrustedRoot(normalized, harnessRepositoryRoot) : normalized;
  const harnessTarget = harnessPath === null ? null : collectPathComponents(harnessPath);
  const isHarnessDocument = harnessDocumentDirectories.has(harnessTarget?.components[0]?.toLowerCase()) &&
    harnessTarget.canceledDirectories.every(([directory]) => harnessDocumentDirectories.has(directory?.toLowerCase()));
  const candidates = [];
  if (projectPath !== null) candidates.push({ root: physicalProjectRoot, target: collectPathComponents(projectPath) });
  if (isHarnessDocument && !isPortable && harnessRepositoryRoot !== physicalProjectRoot) {
    candidates.push({ root: harnessRepositoryRoot, target: harnessTarget });
  }
  const isPortableExternalDocument = isPortable && (isHarnessDocument ||
    /(?:^|\/)Multi-Agents-Harness\/(?:docs|\.agents)\//iu.test(normalized));
  if (isPortableExternalDocument && projectPath === null && normalized.split('/').includes('..')) throw forbiddenFile();
  if (!candidates.length && !isPortableExternalDocument) throw forbiddenFile();
  // Đường dẫn tương đối ưu tiên dự án. Chỉ tìm thêm ở tài liệu Harness khi tệp dự án vắng mặt.
  for (const { root, target } of candidates) {
    const { components } = target;
    if (!components.length) throw forbiddenFile();
    let document;
    try { document = readViewerText(root, target); }
    catch (error) {
      if (error.code === 'ERR_FILE_TOO_LARGE' || error.code === 'ERR_FILE_VIEW_FORBIDDEN') throw error;
      if (error.code === 'ENOENT') continue;
      throw forbiddenFile();
    }
    const fileName = components.at(-1);
    const language = languages.get(filePath.extname(fileName).toLowerCase()) ?? 'text';
    return { ok: true, ...document, relativePath: components.join('/'), fileName, language,
      isMarkdown: language === 'markdown', lineCount: document.content.split(/\r?\n/u).length, truncated: false };
  }
  throw createFileSystemError('ERR_FILE_NOT_FOUND');
}
