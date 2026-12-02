/**
 * Tạo bản Worker và bản gốc để orchestration runtime giao việc mà không sửa cây dự án đang mở.
 * Mỗi đường dẫn được kiểm tra tên, loại mục và danh tính thư mục trước khi đọc hoặc chép.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkSystemDriveSafetyFloor } from './data_directory_resolver.mjs';
import {
  describeFile as describeWorkspaceFile,
  ensureTreeDirectory as ensureWorkspaceTreeDirectory,
  createFileSystemError,
  isCaseTemp as isCaseTemporaryFile,
  isPathWithin as isPathInsideDirectory,
  isSafeId as isSafeIdentifier,
  isWriteTemp as isWriteTemporaryFile,
  readFileStatusOrNullWhenMissing as readFileStatusOrNull,
  pathKey as createPathKey,
  readRegularFile as readRegularFileAfterIdentityCheck,
  relativeParts as splitAndValidateRelativePath,
  reparsePoints as findReparsePoints,
  requirePhysicalDirectory,
  resolveRealPathFromNearestExistingPath,
  retryFileSystemOperationOnTransientError,
  sha256 as createSha256Hash,
  syncDirectory as syncDirectoryChanges,
  windows as isWindowsPlatform,
} from './safe_file_system_operation.mjs';
import {
  detectProjectStack,
  isStackExcludedPath,
  prepareLaneStackEnvironment,
} from './stack_adapter.mjs';

// Các tên này luôn bị lọc khỏi bản chụp vì thường chứa khóa, thông tin đăng nhập, chứng thư hoặc cơ sở dữ liệu nội bộ.
const SECRET_FILE_NAME_PATTERN =
  /^(?:\.env.*|.*\.(?:pem|key|p12|pfx|jks|dpapi|db|db-wal|db-shm|sqlite|sqlite3)|\.npmrc|\.pypirc|id_rsa.*|id_ed25519.*|.*(?:secret|credentials).*|photonappsettings\.asset)$/;

export const SCOPED_PROJECT_TRACKING_MODE = 'SCOPED_PROJECT_ROOT';
const SCOPED_PROJECT_EXTRA_EXCLUDED_DIRECTORY_NAMES = new Set(['dist']);

/**
 * So sánh hai tên theo thứ tự mã ký tự để giữ cách sắp xếp danh mục đã lưu.
 * @param firstName Tên đường dẫn thứ nhất.
 * @param secondName Tên đường dẫn thứ hai.
 * @returns -1, 0 hoặc 1 theo thứ tự tăng dần.
 */
function compareWorkspacePathNames(firstName, secondName) {
  if (firstName < secondName) return -1;
  if (firstName > secondName) return 1;
  return 0;
}

/**
 * Sắp một mục manifest theo đường dẫn tương đối.
 * @param firstEntry Mục thứ nhất trong danh sách manifest.
 * @param secondEntry Mục thứ hai trong danh sách manifest.
 * @returns Kết quả so sánh hai giá trị path.
 */
function compareWorkspaceManifestEntries(firstEntry, secondEntry) {
  return compareWorkspacePathNames(firstEntry.path, secondEntry.path);
}

/**
 * Tính mã nhận diện ổn định của dự án từ đường dẫn vật lý đã phân giải.
 * @param physicalProjectRoot Đường dẫn thật của thư mục dự án.
 * @returns SHA-256 của khóa đường dẫn theo quy tắc hiện hành.
 */
export const hashProjectRoot = (physicalProjectRoot) =>
  createSha256Hash(createPathKey(physicalProjectRoot));

/**
 * Kiểm tra từng đường dẫn ngoại lệ trước khi tạo tập tra cứu.
 * @param allowedRelativePaths Danh sách đường dẫn tương đối được phép đọc dù tên có vẻ nhạy cảm.
 * @returns Tập hợp đường dẫn đầy đủ để tra cứu chính xác.
 * @throws ERR_INVALID_ARG_VALUE nếu danh sách hoặc một đường dẫn không hợp lệ.
 */
export function validateAllowlist(allowedRelativePaths) {
  if (!Array.isArray(allowedRelativePaths)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }

  // relativeParts từ chối đường dẫn tuyệt đối, dấu chấm lùi cấp và dấu phân cách sai.
  for (const allowedRelativePath of allowedRelativePaths) {
    splitAndValidateRelativePath(allowedRelativePath);
  }

  return new Set(allowedRelativePaths);
}

/**
 * Chuẩn hóa cấu hình theo dõi tệp dự án giữa danh sách ngoại lệ tường minh và chính sách theo gốc dự án.
 * @param workspaceAllowlistInput Mảng đường dẫn ngoại lệ hoặc đối tượng chế độ SCOPED_PROJECT_ROOT.
 * @returns Chế độ theo dõi và tập đường dẫn ngoại lệ đã xác thực.
 * @throws ERR_INVALID_ARG_VALUE nếu cấu hình chứa đường dẫn hoặc chế độ không hợp lệ.
 */
export function normalizeWorkspaceTrackingPolicy(workspaceAllowlistInput) {
  if (workspaceAllowlistInput === SCOPED_PROJECT_TRACKING_MODE) {
    return { mode: SCOPED_PROJECT_TRACKING_MODE, allowlist: new Set() };
  }
  if (workspaceAllowlistInput && typeof workspaceAllowlistInput === 'object' && !Array.isArray(workspaceAllowlistInput)) {
    if (workspaceAllowlistInput.mode !== SCOPED_PROJECT_TRACKING_MODE) {
      throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    }
    return {
      mode: SCOPED_PROJECT_TRACKING_MODE,
      allowlist: validateAllowlist(workspaceAllowlistInput.allowlist ?? []),
    };
  }
  const validatedAllowlist = validateAllowlist(workspaceAllowlistInput);
  return {
    mode: validatedAllowlist.size > 0 ? 'EXPLICIT_ALLOWLIST' : 'DISABLED',
    allowlist: validatedAllowlist,
  };
}

/**
 * Kiểm tra đường dẫn có rơi vào thư mục sinh tự động bị loại cứng trong Scoped Project Tracking Policy hay không.
 * @param projectRelativePath Đường dẫn tương đối dùng dấu gạch chéo xuôi.
 * @param projectStack Stack đã phát hiện của dự án hoặc null.
 * @param entryType Loại mục directory hoặc file.
 * @returns true nếu đường dẫn phải bị loại khỏi phạm vi theo dõi.
 */
export function isScopedProjectFileExcluded(projectRelativePath, projectStack = null, entryType = 'file') {
  if (isStackExcludedPath(projectRelativePath, projectStack, entryType)) {
    return true;
  }
  const lowercasePathParts = projectRelativePath.toLowerCase().split('/');
  const directoryParts = entryType === 'file' ? lowercasePathParts.slice(0, -1) : lowercasePathParts;
  for (const directoryPart of directoryParts) {
    if (SCOPED_PROJECT_EXTRA_EXCLUDED_DIRECTORY_NAMES.has(directoryPart)) {
      return true;
    }
  }
  return false;
}

/**
 * Xác định một tệp có được đọc theo tên hay bị quy tắc stack loại khỏi workspace.
 * @param projectRelativePath Đường dẫn tệp tương đối trong dự án.
 * @param allowedRelativePaths Tập đường dẫn được cho phép ngoại lệ khi tên bị lọc.
 * @param projectStack Stack đã phát hiện, hoặc null để dùng quy tắc chung.
 * @returns true nếu tệp qua bộ lọc stack và không bị chặn bởi tên nhạy cảm.
 */
export function isProjectFileAllowed(projectRelativePath, allowedRelativePaths, projectStack = null) {
  const validatedPathParts = splitAndValidateRelativePath(projectRelativePath);
  const lowercasePathParts = [];

  // Chuyển từng thành phần sang chữ thường để nhận ra tên như .ENV và Client.SECRET.json.
  for (const pathPart of validatedPathParts) {
    lowercasePathParts.push(pathPart.toLowerCase());
  }

  // Ngoại lệ chỉ áp dụng cho tên nhạy cảm; nó không bỏ qua phần loại trừ riêng của stack.
  if (isStackExcludedPath(projectRelativePath, projectStack, 'file')) {
    return false;
  }

  // Dừng khi gặp tên nhạy cảm đầu tiên; chỉ khi đó mới tra tập đường dẫn ngoại lệ.
  for (const lowercasePathPart of lowercasePathParts) {
    if (SECRET_FILE_NAME_PATTERN.test(lowercasePathPart)) {
      return allowedRelativePaths.has(projectRelativePath);
    }
  }

  return true;
}

/**
 * Xác nhận các thư mục cha vẫn là đúng đối tượng đã mở lúc bắt đầu lần duyệt.
 * @param directoryIdentityChain Các đường dẫn kèm danh tính thiết bị và chỉ mục của chúng.
 * @throws ERR_WORKSPACE_SOURCE_CHANGED nếu thư mục bị thay, đổi tên qua liên kết hoặc không đọc được.
 */
function verifyDirectoryIdentityChain(directoryIdentityChain) {
  // Mỗi thư mục trong đường dẫn phải còn cùng dev và ino như lúc Harness ghi nhận.
  for (const { directoryPath, directoryIdentity } of directoryIdentityChain) {
    try {
      const currentDirectoryStatus = fileSystem.lstatSync(directoryPath, { bigint: true });

      // dev là thiết bị chứa thư mục; ino là số nhận diện thư mục trên thiết bị đó.
      if (currentDirectoryStatus.isDirectory()
        && !currentDirectoryStatus.isSymbolicLink()
        && currentDirectoryStatus.dev === directoryIdentity.dev
        && currentDirectoryStatus.ino === directoryIdentity.ino
        && createPathKey(fileSystem.realpathSync.native(directoryPath)) === createPathKey(directoryPath)) {
        continue;
      }
    } catch (cause) {
      throw createFileSystemError('ERR_WORKSPACE_SOURCE_CHANGED', { path: directoryPath }, cause);
    }

    throw createFileSystemError('ERR_WORKSPACE_SOURCE_CHANGED', { path: directoryPath });
  }
}

/**
 * Duyệt cây dự án để chụp bản gốc hoặc đọc các tệp trong workspace.
 * @param projectRoot Đường dẫn vật lý của cây cần duyệt.
 * @param allowedRelativePaths Đường dẫn được cho phép ngoại lệ khi lọc tệp nhạy cảm.
 * @param visitProjectEntry Nhận tên tương đối, loại mục và dữ liệu tệp nếu có.
 * @param options.snapshot Dừng nếu bản gốc có tên trùng hoặc mục đặc biệt.
 * @param options.beforeVisitEntry Hàm được gọi trước khi phân loại từng mục qua lọc tên.
 * @param options.stack Stack dùng để loại thư mục và tệp sinh tự động.
 * @returns Không trả về; gửi từng mục cho visitProjectEntry theo thứ tự đọc thư mục.
 * @throws Mã lỗi workspace nếu cây nguồn đổi, có tên trùng hoặc chứa mục không hỗ trợ khi chụp.
 */
export function walkProjectTree(
  projectRoot,
  allowedRelativePaths,
  visitProjectEntry,
  {
    snapshot = false,
    beforeVisitEntry: beforeVisitProjectEntry,
    stack: projectStack = null,
  } = {},
) {
  const allowedFilePaths = validateAllowlist(allowedRelativePaths);
  const allowedParentDirectoryPaths = new Set();

  // Ghi các thư mục cha để vẫn đi qua một thư mục nhạy cảm khi có tệp con được cho phép.
  for (const allowedFilePath of allowedFilePaths) {
    const allowedPathParts = allowedFilePath.split('/');

    // Mỗi tiền tố trước tệp là một thư mục có thể cần đi qua để tới tệp ngoại lệ.
    for (let parentPartCount = 1; parentPartCount < allowedPathParts.length; parentPartCount++) {
      allowedParentDirectoryPaths.add(allowedPathParts.slice(0, parentPartCount).join('/'));
    }
  }

  /**
   * Duyệt một thư mục và kiểm tra lại danh tính các thư mục cha quanh mỗi thao tác đọc.
   * @param currentDirectory Đường dẫn vật lý của thư mục đang quét.
   * @param relativeDirectoryPath Tên tương đối của thư mục trong dự án.
   * @param inheritedSecret true khi một thư mục cha có tên nhạy cảm.
   * @param currentDirectoryIdentityChain Danh tính các thư mục từ gốc đến thư mục hiện tại.
   */
  function visitDirectory(
    currentDirectory,
    relativeDirectoryPath,
    inheritedSecret,
    currentDirectoryIdentityChain,
  ) {
    /**
     * Kiểm lại toàn bộ thư mục cha trước hoặc sau khi đọc mục con.
     * @returns Không trả về; ném lỗi nếu một thư mục đã đổi danh tính.
     */
    function verifyParentDirectories() {
      verifyDirectoryIdentityChain(currentDirectoryIdentityChain);
    }

    verifyParentDirectories();
    const directoryEntries = fileSystem.readdirSync(currentDirectory, { withFileTypes: true });
    verifyParentDirectories();

    const candidateEntries = [];

    // Giữ thứ tự readdirSync để callback tiếp tục nhận mục theo thứ tự như trước.
    for (const directoryEntry of directoryEntries) {
      const entryName = directoryEntry.name;
      const projectRelativePath = relativeDirectoryPath
        ? relativeDirectoryPath + '/' + entryName
        : entryName;
      const absoluteEntryPath = filePath.join(currentDirectory, entryName);
      let entryType;

      if (directoryEntry.isDirectory()) {
        entryType = 'directory';
      } else if (directoryEntry.isFile()) {
        entryType = 'file';
      }

      // Loại mục theo stack trước; tệp tạm chỉ bị bỏ qua khi đang đối chiếu workspace.
      if (isStackExcludedPath(projectRelativePath, projectStack, entryType)) {
        continue;
      }
      if (!snapshot && (isWriteTemporaryFile(entryName) || isCaseTemporaryFile(entryName))) {
        continue;
      }

      candidateEntries.push({
        name: entryName,
        relativePath: projectRelativePath,
        absolutePath: absoluteEntryPath,
        entryType,
      });
    }

    const candidateFileStatuses = [];

    // Lấy lstat trước khi kiểm liên kết để không theo symlink tới tệp hoặc thư mục khác.
    for (const candidateEntry of candidateEntries) {
      candidateFileStatuses.push(
        fileSystem.lstatSync(candidateEntry.absolutePath, { bigint: true }),
      );
    }

    const pathsToCheckForReparsePoints = [];

    // reparsePoints cần kiểm các mục chưa được lstat nhận ra là symbolic link.
    for (let candidateIndex = 0; candidateIndex < candidateEntries.length; candidateIndex++) {
      if (!candidateFileStatuses[candidateIndex].isSymbolicLink()) {
        pathsToCheckForReparsePoints.push(candidateEntries[candidateIndex].absolutePath);
      }
    }

    const reparsePointPaths = findReparsePoints(pathsToCheckForReparsePoints);
    verifyParentDirectories();

    const entryNameCounts = new Map();

    // Đếm tên theo quy tắc phân biệt hoa thường của nền tảng để phát hiện va chạm trước khi đọc.
    for (const candidateEntry of candidateEntries) {
      const entryNameKey = createPathKey(candidateEntry.name);
      entryNameCounts.set(entryNameKey, (entryNameCounts.get(entryNameKey) ?? 0) + 1);
    }

    // Phân loại theo đúng thứ tự mục; snapshot báo lỗi ngay nếu tên trùng hoặc nguồn có mục đặc biệt.
    for (const [candidateIndex, candidateEntry] of candidateEntries.entries()) {
      const {
        name: entryName,
        relativePath: projectRelativePath,
        absolutePath: absoluteEntryPath,
      } = candidateEntry;

      beforeVisitProjectEntry?.(projectRelativePath);
      verifyParentDirectories();
      splitAndValidateRelativePath(projectRelativePath);

      const entryFileStatus = candidateFileStatuses[candidateIndex];
      const entryNameKey = createPathKey(entryName);
      if (entryNameCounts.get(entryNameKey) > 1) {
        if (snapshot) {
          throw createFileSystemError('ERR_WORKSPACE_PATH_COLLISION', {
            path: projectRelativePath,
          });
        }
        visitProjectEntry(projectRelativePath, 'collision');
        continue;
      }

      if (entryFileStatus.isSymbolicLink() || reparsePointPaths.has(absoluteEntryPath)) {
        visitProjectEntry(projectRelativePath, 'link');
        continue;
      }

      const isInsideSecretDirectory = inheritedSecret
        || SECRET_FILE_NAME_PATTERN.test(entryName.toLowerCase());
      if (isInsideSecretDirectory) {
        // Chỉ đi vào thư mục nhạy cảm khi một đường dẫn ngoại lệ cụ thể nằm bên dưới.
        const isAllowedSecretEntry = entryFileStatus.isDirectory()
          ? allowedParentDirectoryPaths.has(projectRelativePath)
          : entryFileStatus.isFile() && allowedFilePaths.has(projectRelativePath);

        if (!isAllowedSecretEntry) {
          visitProjectEntry(projectRelativePath, 'secret');
          continue;
        }
      }

      if (entryFileStatus.isDirectory()) {
        const childDirectoryIdentityChain = [
          ...currentDirectoryIdentityChain,
          { directoryPath: absoluteEntryPath, directoryIdentity: entryFileStatus },
        ];
        verifyDirectoryIdentityChain(childDirectoryIdentityChain);
        visitProjectEntry(projectRelativePath, 'directory');
        visitDirectory(
          absoluteEntryPath,
          projectRelativePath,
          isInsideSecretDirectory,
          childDirectoryIdentityChain,
        );
      } else if (entryFileStatus.isFile()) {
        visitProjectEntry(
          projectRelativePath,
          'file',
          absoluteEntryPath,
          entryFileStatus,
          verifyParentDirectories,
        );
        verifyParentDirectories();
      } else {
        if (snapshot) {
          throw createFileSystemError('ERR_WORKSPACE_UNSUPPORTED_ENTRY', {
            path: projectRelativePath,
          });
        }
        visitProjectEntry(projectRelativePath, 'special');
      }
    }
  }

  // Ghi danh tính thư mục gốc để các lần đọc sau cùng được kiểm tra như mọi thư mục con.
  visitDirectory(
    projectRoot,
    '',
    false,
    [{
      directoryPath: projectRoot,
      directoryIdentity: fileSystem.lstatSync(projectRoot, { bigint: true }),
    }],
  );
}

/**
 * Tạo cây Worker và bản gốc dưới projects/<hash>/workspaces/<laneId>.
 * @param options.dataDir Thư mục dữ liệu tuyệt đối, nằm ngoài cây dự án.
 * @param options.projectRoot Thư mục dự án tuyệt đối cần sao chép.
 * @param options.laneId Mã lane dùng trong đường dẫn workspace.
 * @param options.allowlist Danh sách đường dẫn được cho phép ngoại lệ khi lọc dữ liệu nhạy cảm.
 * @param options.safetyFloorOptions Tùy chọn kiểm tra dung lượng ổ hệ thống Windows.
 * @param options.beforeVisitEntry Hàm quan sát từng mục trước khi phân loại.
 * @param options.stack Stack đã chọn; null hoặc thiếu thì phát hiện theo stackAware.
 * @param options.stackAware false tắt nhận diện tự động; khi không truyền stack thì manifest không có trường stack.
 * @returns Đường dẫn dự án, cây Worker, bản gốc, manifest và môi trường stack.
 * @throws ERR_WORKSPACE_ALREADY_EXISTS nếu workspace của lane đã có dữ liệu.
 */
export function createIsolatedLaneWorkspace({
  dataDir: dataDirectory,
  projectRoot: requestedProjectRoot,
  laneId: laneIdentifier,
  allowlist: allowedRelativePaths = [],
  safetyFloorOptions,
  beforeVisitEntry: beforeVisitProjectEntry,
  stack: requestedProjectStack,
  stackAware: isStackDetectionEnabled = true,
} = {}) {
  if (!isSafeIdentifier(laneIdentifier)
    || typeof dataDirectory !== 'string'
    || !filePath.isAbsolute(dataDirectory)
    || typeof requestedProjectRoot !== 'string'
    || !filePath.isAbsolute(requestedProjectRoot)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  validateAllowlist(allowedRelativePaths);

  const physicalProjectRoot =
    requirePhysicalDirectory(fileSystem.realpathSync.native(requestedProjectRoot));
  const projectStack = requestedProjectStack
    ?? (isStackDetectionEnabled === false
      ? null
      : detectProjectStack(physicalProjectRoot).stack);
  const projectRootIdentityHash = hashProjectRoot(physicalProjectRoot);
  const physicalDataDirectory = resolveRealPathFromNearestExistingPath(dataDirectory);
  const workspaceParentRelativePath =
    'projects/' + projectRootIdentityHash + '/workspaces';
  const workspaceDirectoryPath =
    filePath.join(physicalDataDirectory, workspaceParentRelativePath, laneIdentifier);
  const physicalWorkspaceDirectoryPath = resolveRealPathFromNearestExistingPath(workspaceDirectoryPath);

  // Kiểm cả đường dẫn đã nhập lẫn đường dẫn thật để dataDir không đi vào dự án qua junction.
  if (isPathInsideDirectory(physicalProjectRoot, physicalWorkspaceDirectoryPath)
    || isPathInsideDirectory(physicalProjectRoot, workspaceDirectoryPath)) {
    throw createFileSystemError('ERR_WORKSPACE_INSIDE_PROJECT', {
      path: workspaceDirectoryPath,
    });
  }
  if (readFileStatusOrNull(workspaceDirectoryPath)) {
    throw createFileSystemError('ERR_WORKSPACE_ALREADY_EXISTS', {
      path: workspaceDirectoryPath,
    });
  }

  // Kiểm tra mức sàn trước khi tạo thư mục dữ liệu trên ổ hệ thống Windows.
  checkSystemDriveSafetyFloor(physicalDataDirectory, safetyFloorOptions);
  fileSystem.mkdirSync(physicalDataDirectory, { recursive: true });
  requirePhysicalDirectory(physicalDataDirectory);

  const workspaceParentDirectory = ensureWorkspaceTreeDirectory(
    physicalDataDirectory,
    workspaceParentRelativePath,
  );
  // randomUUID của Node.js tạo tên staging riêng để hai lane không ghi chung một thư mục tạm.
  const stagingDirectory = fileSystem.mkdtempSync(
    filePath.join(workspaceParentDirectory, '.ah-stage-' + randomUUID() + '-'),
  );
  const workerTreeDirectory = filePath.join(workspaceDirectoryPath, 'tree');
  let hasPublishedWorkspace = false;
  let hasCompletedWorkspace = false;
  let stagingDirectoryIdentity;
  let stackEnvironment = null;

  // Manifest v1 ghi thứ tự và hash của cây gốc; trường stack chỉ có mặt khi đã nhận diện stack.
  const baselineManifest = {
    version: 1,
    projectHash: projectRootIdentityHash,
    laneId: laneIdentifier,
    entries: [],
    skippedSecrets: [],
    skippedLinks: [],
  };
  if (projectStack !== null) {
    baselineManifest.stack = projectStack;
  }

  try {
    stagingDirectoryIdentity = fileSystem.lstatSync(stagingDirectory, { bigint: true });
    const stagedWorkerTreeDirectory = filePath.join(stagingDirectory, 'tree');
    const stagedBaselineDirectory = filePath.join(stagingDirectory, 'baseline');

    // Tạo hai gốc song song để Worker sửa cây riêng và sync so với bản gốc đã chụp.
    for (const stagedCopyRoot of [stagedWorkerTreeDirectory, stagedBaselineDirectory]) {
      fileSystem.mkdirSync(stagedCopyRoot);
    }

    /**
     * Ghi mục đã kiểm tra vào danh mục, hoặc chép tệp vào cả cây Worker và bản gốc.
     * @param projectRelativePath Đường dẫn tương đối của mục trong dự án.
     * @param entryKind secret, link, directory hoặc file do walkProjectTree phân loại.
     * @param absoluteSourcePath Đường dẫn tệp nguồn khi entryKind là file.
     * @param sourceFileStatus Danh tính tệp nguồn lấy bằng lstat.
     * @param verifySourceParents Hàm kiểm tra lại danh tính thư mục cha quanh lúc đọc.
     */
    function copyProjectEntry(
      projectRelativePath,
      entryKind,
      absoluteSourcePath,
      sourceFileStatus,
      verifySourceParents,
    ) {
      if (entryKind === 'secret') {
        baselineManifest.skippedSecrets.push(projectRelativePath);
      } else if (entryKind === 'link') {
        baselineManifest.skippedLinks.push(projectRelativePath);
      } else if (entryKind === 'directory') {
        // Tạo thư mục trong cả hai cây trước khi các tệp con được duyệt.
        for (const stagedCopyRoot of [stagedWorkerTreeDirectory, stagedBaselineDirectory]) {
          fileSystem.mkdirSync(filePath.join(stagedCopyRoot, projectRelativePath));
        }
        baselineManifest.entries.push({
          path: projectRelativePath,
          kind: entryKind,
          isBinary: false,
          rawSha256: null,
          normalizedSha256: null,
          hasBom: false,
          eol: null,
          size: 0,
        });
      } else {
        // snapshot=true đã dừng ở collision hoặc special; nhánh này chỉ nhận tệp thường.
        const fileBytes = readRegularFileAfterIdentityCheck(
          absoluteSourcePath,
          sourceFileStatus,
          verifySourceParents,
        );

        // Mỗi tệp mới chỉ được tạo một lần trong từng cây; Linux và macOS giữ quyền tệp gốc.
        for (const stagedCopyRoot of [stagedWorkerTreeDirectory, stagedBaselineDirectory]) {
          const stagedFilePath = filePath.join(stagedCopyRoot, projectRelativePath);
          fileSystem.writeFileSync(stagedFilePath, fileBytes, { flag: 'wx' });
          if (!isWindowsPlatform) {
            fileSystem.chmodSync(stagedFilePath, Number(sourceFileStatus.mode & 0o7777n));
          }
        }

        baselineManifest.entries.push(describeWorkspaceFile(projectRelativePath, fileBytes));
      }
    }

    // Mỗi mục đã qua kiểm tra nguồn được ghi vào manifest hoặc cả hai bản sao.
    walkProjectTree(
      physicalProjectRoot,
      allowedRelativePaths,
      copyProjectEntry,
      {
        snapshot: true,
        beforeVisitEntry: beforeVisitProjectEntry,
        stack: projectStack,
      },
    );

    // Sắp các danh mục ổn định để manifest không phụ thuộc thứ tự hệ thống tệp.
    baselineManifest.entries.sort(compareWorkspaceManifestEntries);
    baselineManifest.skippedSecrets.sort(compareWorkspacePathNames);
    baselineManifest.skippedLinks.sort(compareWorkspacePathNames);

    const stagedManifestPath = filePath.join(stagingDirectory, 'baseline-manifest.json');
    fileSystem.writeFileSync(
      stagedManifestPath,
      JSON.stringify(baselineManifest, null, 2) + '\n',
      { flag: 'wx' },
    );

    /**
     * Đổi tên cây staging thành workspace sau khi kiểm tra lại đường dẫn đích.
     * @returns Không trả về; ném lỗi nếu đích đã có dữ liệu hoặc đổi tên thất bại.
     */
    function publishStagedWorkspace() {
      if (readFileStatusOrNull(workspaceDirectoryPath)) {
        throw createFileSystemError('ERR_WORKSPACE_ALREADY_EXISTS', {
          path: workspaceDirectoryPath,
        });
      }

      try {
        fileSystem.renameSync(stagingDirectory, workspaceDirectoryPath);
      } catch (error) {
        if (readFileStatusOrNull(workspaceDirectoryPath)) {
          throw createFileSystemError(
            'ERR_WORKSPACE_ALREADY_EXISTS',
            { path: workspaceDirectoryPath },
            error,
          );
        }
        throw error;
      }
    }

    // Chỉ công bố thư mục sau khi hai cây và manifest đã ghi xong; mỗi lần retry đều kiểm lại đích.
    retryFileSystemOperationOnTransientError(publishStagedWorkspace);

    hasPublishedWorkspace = true;
    if (projectStack !== null) {
      stackEnvironment = prepareLaneStackEnvironment({
        laneDir: workerTreeDirectory,
        projectRoot: physicalProjectRoot,
        stack: projectStack,
      });
    }
    syncDirectoryChanges(workspaceParentDirectory);
    hasCompletedWorkspace = true;
  } finally {
    if (!hasCompletedWorkspace) {
      const workspacePathToClean = hasPublishedWorkspace
        ? workspaceDirectoryPath
        : stagingDirectory;

      // Sau khi công bố, chỉ xóa đích nếu nó vẫn cùng thư mục staging đã đổi tên.
      if (hasPublishedWorkspace) {
        verifyDirectoryIdentityChain([{
          directoryPath: workspaceDirectoryPath,
          directoryIdentity: stagingDirectoryIdentity,
        }]);
      }

      // fs.rmSync của Node.js xóa cả cây staging hoặc cây vừa công bố nếu bước chuẩn bị thất bại.
      fileSystem.rmSync(workspacePathToClean, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 50,
      });
    }
  }

  // Giữ nguyên tên trường để runtime, đồng bộ ba chiều và journal đọc cùng hợp đồng.
  return {
    projectRoot: physicalProjectRoot,
    projectHash: projectRootIdentityHash,
    laneId: laneIdentifier,
    laneDir: workerTreeDirectory,
    stack: projectStack,
    stackEnvironment,
    baselineDir: filePath.join(workspaceDirectoryPath, 'baseline'),
    manifestPath: filePath.join(workspaceDirectoryPath, 'baseline-manifest.json'),
    baselineManifest,
  };
}
