/**
 * Nhận diện công nghệ dự án (stack), loại tệp sinh tự động và chuẩn bị thư mục riêng cho Worker.
 * Startup Doctor và workspace isolation dùng cùng một thứ tự nhận diện.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import {
  createFileSystemError,
  inspectTreePath,
  isPathWithin as isPathInsideDirectory,
  readFileStatusOrNullWhenMissing as readFileStatusOrNull,
  pathKey as createPathKey,
  readTreeFile as readTreeFileAfterIdentityCheck,
  reparsePoints as findReparsePoints,
  requirePhysicalDirectory,
  windows as isWindowsPlatform,
} from './safe_file_system_operation.mjs';

// Thứ tự này quyết định stack chính khi một dự án có dấu của nhiều ngôn ngữ.
const STACK_MARKER_CANDIDATES = [
  ['Unity', ['ProjectSettings/ProjectVersion.txt']],
  ['Node', ['package.json']],
  ['Python', ['pyproject.toml', 'requirements.txt', 'setup.py']],
  ['Native', ['CMakeLists.txt', 'Cargo.toml', 'Makefile']],
];

// Các thư mục này không được chụp cho bất kỳ stack nào vì chứa metadata hoặc gói phụ thuộc.
const GLOBAL_EXCLUDED_DIRECTORY_NAMES = new Set([
  '.git',
  '.plastic',
  'node_modules',
  '.venv',
]);

// Các thư mục sinh tự động cũ vẫn bị loại để workspace không mang theo cache dùng chung.
const LEGACY_GENERATED_DIRECTORY_NAMES = ['library', 'temp', 'logs', 'obj'];
const BASE_EXCLUDED_DIRECTORY_NAMES = [
  ...GLOBAL_EXCLUDED_DIRECTORY_NAMES,
  ...LEGACY_GENERATED_DIRECTORY_NAMES,
];

// Những thư mục này chỉ bị loại ở gốc Unity hoặc bên dưới một thư mục đã bị loại.
const UNITY_ROOT_EXCLUDED_DIRECTORY_NAMES = new Set([
  ...LEGACY_GENERATED_DIRECTORY_NAMES,
  'build',
  'builds',
  'usersettings',
  '.vs',
  'memorycaptures',
  'recordings',
]);

// Unity sinh các tệp dự án này ở gốc; giữ nguyên phần mở rộng và không loại tệp cùng tên trong Assets.
const UNITY_ROOT_PROJECT_FILE_PATTERN = /\.(?:csproj|sln|csproj\.lscache)$/i;

// Mỗi stack mở rộng danh sách chung bằng thư mục sinh riêng của stack đó.
const STACK_SPECIFIC_EXCLUSIONS = new Map([
  ['Unity', {
    excludedDirectoryNames: new Set([
      ...BASE_EXCLUDED_DIRECTORY_NAMES,
      ...UNITY_ROOT_EXCLUDED_DIRECTORY_NAMES,
    ]),
    excludedFilePatterns: [UNITY_ROOT_PROJECT_FILE_PATTERN],
  }],
  ['Python', {
    excludedDirectoryNames: new Set([
      ...BASE_EXCLUDED_DIRECTORY_NAMES,
      'venv',
      '__pycache__',
      '.pytest_cache',
      '.mypy_cache',
      '.ruff_cache',
      '.tox',
      '.eggs',
    ]),
    excludedFilePatterns: [],
    directoryNamePattern: /\.egg-info$/,
  }],
  ['Native', {
    excludedDirectoryNames: new Set([
      ...BASE_EXCLUDED_DIRECTORY_NAMES,
      'target',
      '.ah-native-build',
    ]),
    excludedFilePatterns: [],
    directoryNamePattern: /^cmake-build-/,
  }],
]);

// Dự án chưa nhận diện được stack vẫn bỏ các thư mục chung và thư mục sinh tự động cũ.
const BASE_EXCLUSIONS = {
  excludedDirectoryNames: new Set(BASE_EXCLUDED_DIRECTORY_NAMES),
  excludedFilePatterns: [],
};

// Unity ghi mã định danh tài nguyên vào tệp .meta nằm cạnh tài nguyên đó.
const UNITY_META_FILE_SUFFIX_PATTERN = /\.meta$/i;
const UNITY_ASSETS_RELATIVE_PATH_PREFIX = createPathKey('Assets/');

/**
 * Tìm các dấu stack ở thư mục gốc dự án theo độ ưu tiên đã công bố.
 * @param projectRoot Thư mục dự án người dùng đang mở.
 * @returns Stack đầu tiên, mọi stack đã phát hiện và đường dẫn marker theo thứ tự.
 * @throws ERR_DOCTOR_PROJECT_UNAVAILABLE nếu không đọc được thư mục dự án.
 */
export function detectProjectStack(projectRoot) {
  try {
    const projectRootEntries = fileSystem.readdirSync(projectRoot, { withFileTypes: true });

    /**
     * Xác nhận marker là tệp thường; thư mục cùng tên không được tính là dấu stack.
     * @param projectRelativeFilePath Đường dẫn marker tương đối từ gốc dự án.
     * @returns true nếu Node.js thấy một tệp tại đường dẫn đó.
     */
    function isRegularProjectFile(projectRelativeFilePath) {
      try {
        return fileSystem.statSync(
          filePath.join(projectRoot, projectRelativeFilePath),
          { throwIfNoEntry: false },
        )?.isFile();
      } catch (error) {
        // ENOTDIR nghĩa là một thành phần cha là tệp, nên đường dẫn marker này không tồn tại.
        if (error.code === 'ENOTDIR') {
          return false;
        }
        throw error;
      }
    }

    const nativeProjectMarkerPaths = [];

    // Chỉ tệp .vcxproj ở gốc mới đánh dấu dự án Native; sắp theo tên như hợp đồng hiện tại.
    for (const projectRootEntry of projectRootEntries) {
      const isNativeProjectFile = /\.vcxproj$/i.test(projectRootEntry.name);
      if (isNativeProjectFile && isRegularProjectFile(projectRootEntry.name)) {
        nativeProjectMarkerPaths.push(projectRootEntry.name);
      }
    }
    nativeProjectMarkerPaths.sort();

    const detectedStacks = [];
    const detectedMarkerPaths = [];

    // Xét Unity, Node, Python rồi Native để giữ nguyên độ ưu tiên trong dự án hỗn hợp.
    for (const [projectStack, markerCandidatePaths] of STACK_MARKER_CANDIDATES) {
      const matchedMarkerPaths = [];

      // Giữ thứ tự marker đã khai báo, ví dụ Python trả pyproject.toml trước requirements.txt.
      for (const markerCandidatePath of markerCandidatePaths) {
        if (isRegularProjectFile(markerCandidatePath)) {
          matchedMarkerPaths.push(markerCandidatePath);
        }
      }

      // Native còn nhận tệp .vcxproj ở gốc sau các marker CMake, Cargo và Makefile.
      if (projectStack === 'Native') {
        matchedMarkerPaths.push(...nativeProjectMarkerPaths);
      }

      if (matchedMarkerPaths.length > 0) {
        detectedStacks.push(projectStack);
        detectedMarkerPaths.push(...matchedMarkerPaths);
      }
    }

    return {
      stack: detectedStacks[0] ?? 'UNKNOWN',
      detectedStacks,
      markers: detectedMarkerPaths,
    };
  } catch (cause) {
    throw createFileSystemError('ERR_DOCTOR_PROJECT_UNAVAILABLE', {}, cause);
  }
}

/**
 * Trả bản sao các danh sách loại trừ để caller không sửa quy tắc dùng cho lượt sau.
 * @param projectStack Tên stack như Unity, Python hoặc Native.
 * @returns Tập thư mục và mảng biểu thức chính quy được phép bỏ qua.
 */
export function getStackExclusions(projectStack) {
  const stackExclusions =
    STACK_SPECIFIC_EXCLUSIONS.get(projectStack) ?? BASE_EXCLUSIONS;

  return {
    excludedDirs: new Set(stackExclusions.excludedDirectoryNames),
    excludedFileRegexes: [...stackExclusions.excludedFilePatterns],
  };
}

/**
 * Xác định đường dẫn tương đối có nằm trong thư mục hoặc tệp sinh tự động của stack không.
 * @param relativePath Đường dẫn dự án dùng dấu gạch chéo xuôi.
 * @param projectStack Stack đã phát hiện, hoặc null để chỉ dùng quy tắc chung.
 * @param entryType directory, file hoặc loại mục chưa được xác định.
 * @returns true nếu đường dẫn phải bị bỏ khỏi bản chụp workspace.
 */
export function isStackExcludedPath(relativePath, projectStack, entryType) {
  const lowercasePathParts = relativePath.toLowerCase().split('/');
  const leafName = lowercasePathParts.at(-1);

  if (projectStack === 'Unity') {
    // .git, .plastic, node_modules và .venv bị loại ở mọi độ sâu.
    for (const pathPart of lowercasePathParts) {
      if (GLOBAL_EXCLUDED_DIRECTORY_NAMES.has(pathPart)) {
        return true;
      }
    }

    // Library ở gốc là cache; tệp tên Library và thư mục cùng tên trong Assets vẫn được giữ.
    const isRootUnityGeneratedDirectory =
      lowercasePathParts.length > 1 || entryType !== 'file';
    if (isRootUnityGeneratedDirectory
      && UNITY_ROOT_EXCLUDED_DIRECTORY_NAMES.has(lowercasePathParts[0])) {
      return true;
    }

    // Chỉ bỏ tệp build Unity ở gốc; thư mục hoặc tệp cùng tên trong Assets không bị ảnh hưởng.
    return lowercasePathParts.length === 1
      && entryType !== 'directory'
      && UNITY_ROOT_PROJECT_FILE_PATTERN.test(lowercasePathParts[0]);
  }

  const stackExclusions =
    STACK_SPECIFIC_EXCLUSIONS.get(projectStack) ?? BASE_EXCLUSIONS;

  // Tên thư mục chung vẫn bị loại khi nó xuất hiện làm tên mục cuối.
  if (BASE_EXCLUSIONS.excludedDirectoryNames.has(leafName)) {
    return true;
  }

  const directoryPathParts = entryType === 'file'
    ? lowercasePathParts.slice(0, -1)
    : lowercasePathParts;

  // Python và Native có thêm tên mẫu cho cache và thư mục build.
  for (const directoryName of directoryPathParts) {
    if (stackExclusions.excludedDirectoryNames.has(directoryName)
      || stackExclusions.directoryNamePattern?.test(directoryName)) {
      return true;
    }
  }

  // Tập hiện có chủ yếu chứa quy tắc thư mục; vẫn giữ kiểm tệp cho marker cấu hình tương lai.
  if (entryType !== 'directory') {
    // Thử từng mẫu với tên tệp; chỉ cần một mẫu khớp là mục này bị loại khỏi danh sách.
    for (const excludedFilePattern of stackExclusions.excludedFilePatterns) {
      if (excludedFilePattern.test(leafName)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Trả đường dẫn vật lý của thư mục và từ chối điểm chuyển hướng Windows (reparse point), như junction.
 * @param directoryPath Đường dẫn thư mục cần dùng trong lane.
 * @returns Đường dẫn vật lý đã được xác nhận an toàn.
 * @throws ERR_FS_UNSAFE_PATH nếu thư mục là reparse point.
 */
function resolveSafePhysicalDirectory(directoryPath) {
  const physicalDirectoryPath = requirePhysicalDirectory(directoryPath);

  if (findReparsePoints([physicalDirectoryPath]).size > 0) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: directoryPath });
  }

  return physicalDirectoryPath;
}

/**
 * Tạo thư mục build nếu còn thiếu rồi kiểm tra lại đường dẫn vật lý.
 * @param laneDirectory Cây Worker đã được cách ly.
 * @param directoryName Tên thư mục build riêng cho stack.
 * @returns Đường dẫn vật lý của thư mục vừa chọn.
 */
function createLaneDirectory(laneDirectory, directoryName) {
  const laneSubdirectoryPath = filePath.join(laneDirectory, directoryName);

  if (!readFileStatusOrNull(laneSubdirectoryPath)) {
    fileSystem.mkdirSync(laneSubdirectoryPath, { recursive: true });
  }

  return resolveSafePhysicalDirectory(laneSubdirectoryPath);
}

/**
 * Chuẩn bị cache hoặc môi trường build bên trong cây Worker, tách khỏi cây dự án đang mở.
 * @param options.laneDir Cây Worker đã chụp.
 * @param options.projectRoot Thư mục dự án gốc dùng để kiểm khoảng cách.
 * @param options.stack Stack đã phát hiện khi tạo workspace.
 * @returns Đường dẫn cache riêng và kết quả kiểm cặp .meta nếu là dự án Unity.
 * @throws ERR_WORKSPACE_INSIDE_PROJECT hoặc ERR_FS_UNSAFE_PATH nếu đường dẫn không an toàn.
 */
export function prepareLaneStackEnvironment({
  laneDir: laneDirectory,
  projectRoot: projectDirectory,
  stack: projectStack,
}) {
  const physicalLaneDirectory = requirePhysicalDirectory(laneDirectory);
  const physicalProjectRoot = fileSystem.realpathSync.native(projectDirectory);

  // Từ chối hai cây lồng nhau để cache của lane không đụng dự án thật.
  if (isPathInsideDirectory(physicalProjectRoot, physicalLaneDirectory)
    || isPathInsideDirectory(physicalLaneDirectory, physicalProjectRoot)) {
    throw createFileSystemError('ERR_WORKSPACE_INSIDE_PROJECT', { path: laneDirectory });
  }
  if (findReparsePoints([physicalLaneDirectory]).size > 0) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: laneDirectory });
  }

  if (projectStack === 'Unity') {
    const unityLibraryDirectory = createLaneDirectory(physicalLaneDirectory, 'Library');
    return {
      stack: projectStack,
      isolatedPaths: { libraryDir: unityLibraryDirectory },
      metaAudit: auditUnityMetaPairs(physicalLaneDirectory),
    };
  }

  if (projectStack === 'Python') {
    const pythonVirtualEnvironmentDirectory =
      createLaneDirectory(physicalLaneDirectory, '.venv');
    const expectedPythonExecutablePath = filePath.join(
      pythonVirtualEnvironmentDirectory,
      isWindowsPlatform ? 'Scripts/python.exe' : 'bin/python',
    );

    return {
      stack: projectStack,
      isolatedPaths: {
        venvDir: pythonVirtualEnvironmentDirectory,
        expectedPythonPath: expectedPythonExecutablePath,
      },
    };
  }

  if (projectStack === 'Native') {
    const nativeBuildDirectory =
      createLaneDirectory(physicalLaneDirectory, '.ah-native-build');
    return {
      stack: projectStack,
      isolatedPaths: { buildDir: nativeBuildDirectory },
    };
  }

  return { stack: projectStack, isolatedPaths: {} };
}

/**
 * Xác định mục có phải tài nguyên Unity cần ghép với tệp .meta hay không.
 * @param projectRelativePath Đường dẫn dùng dấu gạch chéo xuôi trong cây Assets.
 * @returns true nếu đây là tài nguyên không ẩn và không phải tệp .meta.
 */
function isUnityAsset(projectRelativePath) {
  const pathParts = projectRelativePath.split('/');
  let hasHiddenAssetPathPart = false;

  // Bỏ qua thư mục hoặc tệp ẩn bên trong Assets khi tìm cặp tài nguyên với .meta.
  for (const pathPart of pathParts.slice(1)) {
    if (pathPart.startsWith('.')) {
      hasHiddenAssetPathPart = true;
      break;
    }
  }

  return createPathKey(projectRelativePath).startsWith(UNITY_ASSETS_RELATIVE_PATH_PREFIX)
    && !UNITY_META_FILE_SUFFIX_PATTERN.test(projectRelativePath)
    && !hasHiddenAssetPathPart;
}

/**
 * Tìm tài nguyên Unity thiếu .meta và tệp .meta không còn tài nguyên cùng đường dẫn.
 * @param laneDirectory Cây Worker cần kiểm tra.
 * @returns Danh sách thiếu, danh sách mồ côi và tổng số tệp .meta đã thấy.
 */
export function auditUnityMetaPairs(laneDirectory) {
  const assetsTree = inspectTreePath(laneDirectory, 'Assets');
  const assetEntriesByPathKey = new Map();

  /**
   * Quét một thư mục Assets, bỏ qua liên kết và ghi từng tệp theo khóa đường dẫn.
   * @param currentDirectory Đường dẫn vật lý của thư mục đang quét.
   * @param relativeDirectoryPath Đường dẫn tương đối bắt đầu bằng Assets.
   */
  function scanAssetsDirectory(currentDirectory, relativeDirectoryPath) {
    const directoryEntries = fileSystem.readdirSync(currentDirectory, {
      withFileTypes: true,
    });
    const supportedEntries = [];

    // Chỉ xét tệp và thư mục thường; mục thiết bị đặc biệt không phải Unity asset.
    for (const directoryEntry of directoryEntries) {
      if (directoryEntry.isFile() || directoryEntry.isDirectory()) {
        supportedEntries.push(directoryEntry);
      }
    }

    const entryPaths = [];

    // Tạo đường dẫn tuyệt đối để kiểm junction trước khi đọc nội dung thư mục con.
    for (const directoryEntry of supportedEntries) {
      entryPaths.push(filePath.join(currentDirectory, directoryEntry.name));
    }
    const reparsePointPaths = findReparsePoints(entryPaths);

    // Bỏ liên kết trước khi ghi cặp tài nguyên; thư mục thường được quét đệ quy.
    for (let entryIndex = 0; entryIndex < supportedEntries.length; entryIndex++) {
      const directoryEntry = supportedEntries[entryIndex];
      const absoluteEntryPath = entryPaths[entryIndex];

      if (reparsePointPaths.has(absoluteEntryPath)) {
        continue;
      }

      const projectRelativePath =
        relativeDirectoryPath + '/' + directoryEntry.name;
      assetEntriesByPathKey.set(createPathKey(projectRelativePath), {
        relativePath: projectRelativePath,
        isFile: directoryEntry.isFile(),
      });

      if (directoryEntry.isDirectory()) {
        scanAssetsDirectory(
          requirePhysicalDirectory(absoluteEntryPath),
          projectRelativePath,
        );
      }
    }
  }

  if (assetsTree.kind === 'directory') {
    scanAssetsDirectory(assetsTree.target, assetsTree.path);
  }

  const missingMetaPaths = [];
  const orphanedMetaPaths = [];
  let metaFileCount = 0;

  // Mỗi tệp .meta phải có tài nguyên cùng tên; mỗi tài nguyên cần có tệp .meta kế bên.
  for (const [assetPathKey, assetEntry] of assetEntriesByPathKey) {
    if (assetEntry.isFile
      && UNITY_META_FILE_SUFFIX_PATTERN.test(assetEntry.relativePath)) {
      metaFileCount++;

      if (!assetEntriesByPathKey.has(assetPathKey.slice(0, -5))) {
        orphanedMetaPaths.push(assetEntry.relativePath);
      }
    } else if (isUnityAsset(assetEntry.relativePath)
      && !assetEntriesByPathKey.get(assetPathKey + '.meta')?.isFile) {
      missingMetaPaths.push(assetEntry.relativePath);
    }
  }

  return {
    missingMeta: missingMetaPaths.sort(),
    orphanedMeta: orphanedMetaPaths.sort(),
    metaCount: metaFileCount,
  };
}

/**
 * Đọc mã định danh toàn cục (GUID) của Unity từ tệp .meta và chuẩn hóa chữ thường.
 * @param unityMetaBytesOrText Nội dung tệp dạng Buffer hoặc chuỗi.
 * @returns GUID gồm 32 ký tự hex hoặc null nếu không khớp định dạng.
 */
export function extractUnityMetaGuid(unityMetaBytesOrText) {
  const guidMatch = /^[\t ]*guid:[\t ]*([0-9a-f]{32})[\t ]*\r?$/im.exec(
    String(unityMetaBytesOrText).replace(/^\uFEFF/u, ''),
  );

  return guidMatch?.[1].toLowerCase() ?? null;
}

/**
 * Kiểm cặp tài nguyên và mã định danh (GUID) trong .meta theo cây dự kiến sau tích hợp.
 * @param integrationPlan Các mục cùng hành động, dữ liệu baseline, lane và cây chính.
 * @param options.baselineDir Bản gốc dùng để đối chiếu mã định danh trong .meta.
 * @param options.laneDir Bản Worker dùng để đọc .meta đã sửa.
 * @param [options.mainDir] Cây chính dùng để kiểm thư mục còn tồn tại.
 * @returns Đối tượng ok và danh sách issues theo hợp đồng hiện có.
 * @throws ERR_BASELINE_MISMATCH hoặc ERR_LANE_DRIFT khi nội dung tệp lệch hash đã lập.
 */
export function auditUnityMetaPlan(
  integrationPlan,
  {
    baselineDir: baselineDirectory,
    laneDir: laneDirectory,
    mainDir: mainDirectory = integrationPlan.mainDir ?? laneDirectory,
  },
) {
  const issues = [];
  const liveAssetFilePathKeys = new Set();
  const liveAssetParentPathKeys = new Set();

  /**
   * Cho biết hành động có ghi một tệp từ lane sang cây chính hay không.
   * @param actionName Mã hành động trong kế hoạch tích hợp.
   * @returns true cho ghi thường hoặc đổi tên chỉ khác hoa thường.
   */
  function isWriteAction(actionName) {
    return actionName === 'APPLY_WRITE' || actionName === 'APPLY_CASE_RENAME';
  }

  // Dựng danh mục sau tích hợp, bỏ các tệp bị xóa và giữ nguyên thứ tự plan.entries.
  for (const planEntry of integrationPlan.entries) {
    const {
      action,
      lane: laneEntry,
      main: mainEntry,
    } = planEntry;
    if (action === 'APPLY_DELETE') {
      continue;
    }

    const projectedAssetEntry = isWriteAction(action) ? laneEntry : mainEntry;
    if (projectedAssetEntry.kind !== 'file'
      || !createPathKey(projectedAssetEntry.path)
        .startsWith(UNITY_ASSETS_RELATIVE_PATH_PREFIX)) {
      continue;
    }
    liveAssetFilePathKeys.add(createPathKey(projectedAssetEntry.path));

    // Ghi các thư mục Assets cha để xóa .meta không thể làm hỏng một thư mục còn tệp con.
    let parentAssetPath = filePath.posix.dirname(projectedAssetEntry.path);
    // Ghi các thư mục Assets cha của file đang sống; dừng khi đã ghi thư mục đó hoặc đã ra khỏi Assets.
    while (isUnityAsset(parentAssetPath)) {
      const parentAssetPathKey = createPathKey(parentAssetPath);
      if (liveAssetParentPathKeys.has(parentAssetPathKey)) {
        break;
      }
      liveAssetParentPathKeys.add(parentAssetPathKey);
      parentAssetPath = filePath.posix.dirname(parentAssetPath);
    }
  }

  const checkedNewAssetPathKeys = new Set();

  /**
   * Ghi lỗi khi tài nguyên mới chưa có .meta trong cây sau tích hợp.
   * @param projectRelativeAssetPath Đường dẫn tài nguyên hoặc thư mục tài nguyên mới.
   */
  function checkNewAssetHasMeta(projectRelativeAssetPath) {
    const assetPathKey = createPathKey(projectRelativeAssetPath);
    if (checkedNewAssetPathKeys.has(assetPathKey)) {
      return;
    }

    checkedNewAssetPathKeys.add(assetPathKey);
    if (!liveAssetFilePathKeys.has(assetPathKey + '.meta')) {
      issues.push({
        type: 'newAssetWithoutMeta',
        path: projectRelativeAssetPath,
      });
    }
  }

  // Xét từng thay đổi trong plan để kiểm tra .meta cũ và tài nguyên mới.
  for (const planEntry of integrationPlan.entries) {
    const {
      path: projectRelativePath,
      action,
      baseline: baselineEntry,
      lane: laneEntry,
    } = planEntry;

    if (!createPathKey(projectRelativePath)
      .startsWith(UNITY_ASSETS_RELATIVE_PATH_PREFIX)) {
      continue;
    }

    if (UNITY_META_FILE_SUFFIX_PATTERN.test(projectRelativePath)
      && baselineEntry.kind === 'file') {
      if (action === 'APPLY_DELETE') {
        const assetRelativePath = projectRelativePath.slice(0, -5);
        const assetPathKey = createPathKey(assetRelativePath);

        // Giữ .meta nếu tài nguyên hoặc thư mục chứa tài nguyên vẫn còn sau tích hợp.
        // Phép || đoản mạch nên chỉ dò cây chính khi hai tập hợp đường dẫn đều chưa khớp.
        if (liveAssetFilePathKeys.has(assetPathKey)
          || liveAssetParentPathKeys.has(assetPathKey)
          || inspectTreePath(mainDirectory, assetRelativePath).kind === 'directory') {
          issues.push({
            type: 'deletedMetaWithLiveAsset',
            path: projectRelativePath,
          });
        }
      } else if (isWriteAction(action)
        && laneEntry.kind === 'file'
        && baselineEntry.rawSha256 !== laneEntry.rawSha256) {
        const baselineMetaFile = readTreeFileAfterIdentityCheck(
          baselineDirectory,
          baselineEntry.path,
        );
        const laneMetaFile = readTreeFileAfterIdentityCheck(
          laneDirectory,
          laneEntry.path,
        );

        if (baselineMetaFile.ref.rawSha256 !== baselineEntry.rawSha256) {
          throw createFileSystemError('ERR_BASELINE_MISMATCH', {
            path: projectRelativePath,
          });
        }
        if (laneMetaFile.ref.rawSha256 !== laneEntry.rawSha256) {
          throw createFileSystemError('ERR_LANE_DRIFT', {
            path: projectRelativePath,
          });
        }

        const baselineGuid = baselineMetaFile.bytes === undefined
          ? null
          : extractUnityMetaGuid(baselineMetaFile.bytes);
        const laneGuid = laneMetaFile.bytes === undefined
          ? null
          : extractUnityMetaGuid(laneMetaFile.bytes);

        // Chỉ chặn khi .meta cũ có GUID hợp lệ và nội dung lane đổi GUID đó.
        if (baselineGuid && baselineGuid !== laneGuid) {
          issues.push({
            type: 'guidChanged',
            path: projectRelativePath,
            baselineGuid,
            laneGuid,
          });
        }
      }
    } else if (isWriteAction(action)
      && baselineEntry.kind === 'absent'
      && laneEntry.kind === 'file'
      && isUnityAsset(projectRelativePath)) {
      checkNewAssetHasMeta(projectRelativePath);

      // Thư mục Assets mới cũng cần .meta; dừng khi đã xét hoặc baseline đã có thư mục đó.
      let parentAssetPath = filePath.posix.dirname(projectRelativePath);
      // Kiểm tra .meta cho từng thư mục Assets mới đi lên; dừng khi đã xét hoặc thư mục đã có trong baseline.
      while (isUnityAsset(parentAssetPath)) {
        if (checkedNewAssetPathKeys.has(createPathKey(parentAssetPath))
          || inspectTreePath(baselineDirectory, parentAssetPath).kind !== 'absent') {
          break;
        }

        checkNewAssetHasMeta(parentAssetPath);
        parentAssetPath = filePath.posix.dirname(parentAssetPath);
      }
    }
  }

  return { ok: issues.length === 0, issues };
}
