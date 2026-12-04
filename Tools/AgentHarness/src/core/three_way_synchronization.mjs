/**
 * Core lập kế hoạch đồng bộ giữa bản gốc, cây Worker sửa và cây chính của Owner.
 * Khi áp kế hoạch, module ghi nhật ký hoàn tác trước mỗi lần sửa và lưu riêng các bản xung đột.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import {
  absent, applyTextFormat, writeFileAtomicallyOnSameVolume, describeFile, ensureTreeDirectory,
  createFileSystemError,
  runFileSystemMutationWithSafetyCheck, inspectTreePath, isCaseTemp, isPathWithin, isSafeId, isSafeRelativePath, isSha256,
  isWriteTemp, readFileStatusOrNullWhenMissing, makeCaseTemp, makeWriteTemp, normalizeLfNoBom, pathKey, readRegularFile,
  readTreeFile, renameCaseAware, requirePhysicalDirectory, resolveRealPathFromNearestExistingPath, runGuardedFileMutation,
  sha256, syncDirectory, unsafe, windows, writeAll,
} from './safe_file_system_operation.mjs';
import {
  assertNoPendingIntegration as assertNoUnfinishedIntegration,
  openIntegrationJournal as openIntegrationWriteAheadLog,
  requireMainState as requireExpectedMainState,
  sameState as hasSameFileState,
  stateOf as getFileState,
} from './rollback_journal.mjs';
import { auditUnityMetaPlan as auditUnityMetadataPlan } from './stack_adapter.mjs';
import {
  hashProjectRoot as getProjectRootHash,
  isProjectFileAllowed as isAllowedProjectFile,
  validateAllowlist as validateAllowedPaths,
  walkProjectTree as walkAllowedProjectTree,
} from './workspace_isolation.mjs';

// Manifest lưu đường dẫn tương đối với dấu `/`, kể cả khi Harness chạy trên Windows.
/** Lấy tên thư mục cha theo quy ước đường dẫn trong manifest. */
const getRelativeDirectoryName = filePath.posix.dirname;
/** Lấy tên tệp cuối cùng trong đường dẫn tương đối của manifest. */
const getRelativeBaseName = filePath.posix.basename;
/** Tạo đường dẫn tệp tạm nằm cạnh đường dẫn dự án đang được xử lý. */
const getSiblingRelativePath = (relativePath, siblingName) =>
  filePath.posix.join(getRelativeDirectoryName(relativePath), siblingName);
// Các lỗi này phát sinh từ cấu trúc đường dẫn nên được giữ là xung đột dù nội dung có khớp.
const STRUCTURAL_CONFLICT_REASONS = new Set(['UNSAFE_PATH', 'PATH_COLLISION', 'PARENT_CASE_RENAME']);
/** So sánh hai đường dẫn để sắp kế hoạch theo thứ tự từ điển. */
const compareRelativePaths = (firstPath, secondPath) => firstPath < secondPath ? -1 : Number(firstPath > secondPath);
/** Tạo lỗi khi manifest hoặc kế hoạch tích hợp vi phạm hợp đồng. */
const createInvalidIntegrationPlanError = (details, cause) =>
  createFileSystemError('ERR_INTEGRATION_PLAN_INVALID', details, cause);
/** Tạo lỗi khi cây chính đã khác với mốc mà kế hoạch yêu cầu. */
const createMainChangedSincePlanError = (relativePath) =>
  createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: relativePath });

/**
 * Kiểm tra và trả về ba thư mục gốc mà một kế hoạch tích hợp được phép đọc hoặc sửa.
 * @param laneDirectory Thư mục `tree` của lane; thư mục `baseline` nằm cạnh thư mục lane.
 * @param mainDirectory Cây chính mà Owner đang dùng.
 * @param projectHash Mã băm SHA-256 dùng để ràng buộc các thư mục với đúng dự án.
 * @returns Các đường dẫn vật lý dưới tên trường `laneDir`, `mainDir` và `baselineDir` như hợp đồng nội bộ hiện có.
 * @throws ERR_INTEGRATION_PLAN_INVALID nếu đường dẫn, mã dự án hoặc quan hệ giữa ba thư mục không hợp lệ.
 */
function resolveIntegrationRoots(laneDirectory, mainDirectory, projectHash) {
  if (![laneDirectory, mainDirectory].every((directoryPath) =>
    typeof directoryPath === 'string' && filePath.isAbsolute(directoryPath)) || !isSha256(projectHash)) {
    throw createInvalidIntegrationPlanError();
  }
  let physicalLaneDirectory;
  let physicalMainDirectory;
  let physicalBaselineDirectory;
  try {
    physicalLaneDirectory = requirePhysicalDirectory(laneDirectory);
    physicalMainDirectory = requirePhysicalDirectory(mainDirectory);
    physicalBaselineDirectory = requirePhysicalDirectory(
      filePath.join(filePath.dirname(physicalLaneDirectory), 'baseline'),
    );
  } catch (cause) {
    throw createInvalidIntegrationPlanError({}, cause);
  }
  if (filePath.basename(physicalLaneDirectory) !== 'tree' ||
    getProjectRootHash(physicalMainDirectory) !== projectHash ||
    [physicalLaneDirectory, physicalBaselineDirectory].some((directoryPath) =>
      isPathWithin(physicalMainDirectory, directoryPath) || isPathWithin(directoryPath, physicalMainDirectory))) {
    throw createInvalidIntegrationPlanError();
  }
  return {
    laneDir: physicalLaneDirectory,
    mainDir: physicalMainDirectory,
    baselineDir: physicalBaselineDirectory,
  };
}

/**
 * Kiểm tra các trường của trạng thái tệp trước khi dùng nó trong kế hoạch.
 * @param versionReference Trạng thái `absent`, `unsafe` hoặc `file` từ manifest/kế hoạch.
 * @returns `true` nếu các trường đường dẫn, hash, kích thước và định dạng khớp loại trạng thái.
 */
function isValidPlannedVersion(versionReference) {
  if (!versionReference || typeof versionReference !== 'object') return false;
  if (versionReference.kind === 'absent') {
    return versionReference.path === null && versionReference.rawSha256 === null;
  }
  if (!isSafeRelativePath(versionReference.path)) return false;
  if (versionReference.kind === 'unsafe') return versionReference.rawSha256 === null;
  if (versionReference.kind !== 'file' || !isSha256(versionReference.rawSha256) ||
    !Number.isSafeInteger(versionReference.size) || versionReference.size < 0) {
    return false;
  }
  if (versionReference.isBinary === true) {
    return versionReference.normalizedSha256 === null && versionReference.hasBom === false &&
      versionReference.eol === null;
  }
  return versionReference.isBinary === false && isSha256(versionReference.normalizedSha256) &&
    typeof versionReference.hasBom === 'boolean' && ['LF', 'CRLF'].includes(versionReference.eol);
}

/**
 * Kiểm tra manifest lúc tạo lane và lập bảng tra cứu các phiên bản tệp trong bản gốc.
 * @param baselineManifest Manifest có phiên bản 1, mã lane, mã dự án và danh sách mục đã kiểm kê.
 * @returns Map tra cứu theo đường dẫn đã chuẩn hóa; nếu hai cách viết cùng trỏ một đường dẫn thì lưu mục xung đột.
 * @throws ERR_INTEGRATION_PLAN_INVALID nếu manifest hoặc một mục của nó không đúng hợp đồng.
 */
function buildBaselineFileIndex(baselineManifest) {
  if (baselineManifest?.version !== 1 || !isSafeId(baselineManifest.laneId) ||
    !isSha256(baselineManifest.projectHash) || !Array.isArray(baselineManifest.entries)) {
    throw createInvalidIntegrationPlanError();
  }
  // Map cho phép tìm mục theo đường dẫn đã chuẩn hóa mà vẫn giữ nguyên đường dẫn gốc để hiển thị.
  const baselineFileIndex = new Map();
  // Giữ nguyên thứ tự manifest để khi hai mục trùng đường dẫn, cùng một mục luôn được ghi nhận là va chạm.
  for (const versionReference of baselineManifest.entries) {
    const isValidDirectoryEntry = versionReference?.kind === 'directory' &&
      isSafeRelativePath(versionReference.path) && versionReference.rawSha256 === null &&
      versionReference.normalizedSha256 === null && versionReference.isBinary === false &&
      versionReference.hasBom === false && versionReference.eol === null && versionReference.size === 0;
    if (!isValidDirectoryEntry &&
      (versionReference?.kind !== 'file' || !isValidPlannedVersion(versionReference))) {
      throw createInvalidIntegrationPlanError();
    }
    const normalizedPathKey = pathKey(versionReference.path);
    baselineFileIndex.set(normalizedPathKey, baselineFileIndex.has(normalizedPathKey)
      ? { kind: 'collision', path: versionReference.path }
      : versionReference);
  }
  // Các đường dẫn này được lưu trong manifest để giải thích những gì bộ kiểm kê đã chủ động bỏ qua.
  for (const skippedPathListName of ['skippedSecrets', 'skippedLinks']) {
    if (!Array.isArray(baselineManifest[skippedPathListName]) ||
      !baselineManifest[skippedPathListName].every(isSafeRelativePath)) {
      throw createInvalidIntegrationPlanError();
    }
  }
  return baselineFileIndex;
}

/**
 * Lập bảng tra cứu tệp hiện có sau khi chỉ đi qua các đường dẫn được phép của dự án.
 * @param treeRootDirectory Gốc vật lý của baseline, lane hoặc cây chính.
 * @param allowedRelativePaths Các đường dẫn được phép đọc dù khớp mẫu tên nhạy cảm.
 * @param stackType Loại dự án, dùng để áp quy tắc riêng của Unity khi cần.
 * @returns Map tra nhanh mục cây theo khóa đường dẫn đã chuẩn hóa.
 */
function buildCurrentFileIndex(treeRootDirectory, allowedRelativePaths, stackType) {
  const currentFileIndex = new Map();
  walkAllowedProjectTree(treeRootDirectory, allowedRelativePaths,
    (relativePath, entryKind, targetPath, fileStatus, verifyParentDirectories) => {
      let fileEntry = { kind: entryKind, path: relativePath };
      if (entryKind === 'file') {
        const fileBytes = readRegularFile(targetPath, fileStatus, verifyParentDirectories);
        fileEntry = describeFile(relativePath, fileBytes);
      }
      const normalizedPathKey = pathKey(relativePath);
      if (!currentFileIndex.has(normalizedPathKey)) currentFileIndex.set(normalizedPathKey, fileEntry);
    }, { stack: stackType });
  return currentFileIndex;
}

/**
 * Trả phiên bản của một đường dẫn và phát hiện tệp nằm dưới mục không an toàn.
 * @param fileIndex Map mục trong một cây.
 * @param relativePath Đường dẫn cần so với ba cây.
 * @returns Trường `ref` giữ trạng thái tệp; `collision` được đặt khi nhiều cách viết trùng nhau.
 */
function getVersionForPath(fileIndex, relativePath) {
  const fileEntry = fileIndex.get(pathKey(relativePath));
  if (fileEntry?.kind === 'file') return { ref: fileEntry };
  if (fileEntry) return { ref: unsafe(fileEntry.path), collision: fileEntry.kind === 'collision' };
  // Đi dần lên các thư mục cha vì một tệp không thể tồn tại bên dưới một đường dẫn tệp hoặc va chạm.
  for (let parentDirectory = getRelativeDirectoryName(relativePath);
    parentDirectory !== '.';
    parentDirectory = getRelativeDirectoryName(parentDirectory)) {
    const parentEntry = fileIndex.get(pathKey(parentDirectory));
    if (parentEntry?.kind === 'directory') break;
    if (parentEntry) return { ref: unsafe(relativePath), collision: parentEntry.kind === 'collision' };
  }
  return { ref: absent };
}

/**
 * Phát hiện tên thư mục cha bị đổi chữ hoa/thường giữa các cây trên Windows.
 * @param fileIndexes Map tra cứu của baseline, lane và cây chính theo đúng thứ tự đó.
 * @param relativePath Đường dẫn cần kiểm tra cùng các thư mục cha của nó.
 * @returns `true` khi ít nhất hai cây dùng cách viết khác nhau cho cùng một thư mục cha.
 */
function hasParentPathCaseChange(fileIndexes, relativePath) {
  if (!windows) return false;
  // Trên Windows, kiểm từng thư mục cha vì đổi cách viết của thư mục có thể làm hai đường dẫn va chạm.
  for (let parentDirectory = getRelativeDirectoryName(relativePath);
    parentDirectory !== '.';
    parentDirectory = getRelativeDirectoryName(parentDirectory)) {
    const observedSpellings = new Set(
      fileIndexes.map((fileIndex) => fileIndex.get(pathKey(parentDirectory))?.path).filter(Boolean),
    );
    if (observedSpellings.size > 1) return true;
  }
  return false;
}

/**
 * Chọn hành động theo khác biệt giữa bản gốc, lane và cây chính.
 * @param baselineVersion Trạng thái lúc tạo lane.
 * @param laneVersion Trạng thái Worker muốn áp vào cây chính.
 * @param mainVersion Trạng thái hiện tại của Owner.
 * @returns Cặp hành động và nguyên nhân, ví dụ `['APPLY_WRITE', null]` hoặc `['CONFLICT', 'DIVERGED']`.
 */
function decideFileIntegrationAction(baselineVersion, laneVersion, mainVersion) {
  if ([baselineVersion, laneVersion, mainVersion].some((version) => version.kind === 'unsafe')) {
    return ['CONFLICT', 'UNSAFE_PATH'];
  }
  if (windows && new Set([baselineVersion, laneVersion, mainVersion]
    .filter((version) => version.path).map((version) => getRelativeDirectoryName(version.path))).size > 1) {
    return ['CONFLICT', 'PARENT_CASE_RENAME'];
  }
  const hashPropertyName = [baselineVersion, laneVersion, mainVersion]
    .some((version) => version.isBinary) ? 'rawSha256' : 'normalizedSha256';
  // Chỉ so hash văn bản đã chuẩn hóa khi cả ba trạng thái đều là văn bản; file nhị phân so byte gốc.
  const hasSameVersion = (firstVersion, secondVersion) => firstVersion.kind === secondVersion.kind &&
    firstVersion.path === secondVersion.path && firstVersion[hashPropertyName] === secondVersion[hashPropertyName];
  if (hasSameVersion(laneVersion, baselineVersion) || hasSameVersion(laneVersion, mainVersion)) {
    return ['NOOP', null];
  }
  if (!hasSameVersion(mainVersion, baselineVersion)) return ['CONFLICT', 'DIVERGED'];
  if (laneVersion.kind === 'absent') return ['APPLY_DELETE', null];
  if (mainVersion.kind === 'file' && laneVersion.path !== mainVersion.path) return ['APPLY_CASE_RENAME', null];
  return ['APPLY_WRITE', null];
}

/**
 * Lập kế hoạch tích hợp bằng cách so từng đường dẫn trong bản gốc, lane và cây chính.
 * @param options.baselineManifest Manifest lúc tạo lane, dùng làm mốc so sánh.
 * @param options.laneDir Thư mục `tree` do Worker sửa; thư mục `baseline` nằm cạnh nó.
 * @param options.mainDir Cây chính của Owner.
 * @param [options.allowlist] Đường dẫn tương đối được phép đọc dù khớp mẫu tên nhạy cảm.
 * @returns Kế hoạch phiên bản 1, gồm trạng thái của ba cây và hành động đã chọn theo từng đường dẫn.
 * @throws ERR_INTEGRATION_PLAN_INVALID nếu manifest, danh sách cho phép hoặc quan hệ giữa các cây không hợp lệ.
 */
export function computeThreeWayPlan({
  baselineManifest,
  laneDir: laneDirectory,
  mainDir: mainDirectory,
  allowlist: allowedRelativePaths = [],
} = {}) {
  validateAllowedPaths(allowedRelativePaths);
  const baselineFileIndex = buildBaselineFileIndex(baselineManifest);
  const { projectHash, laneId, stack: stackType = null } = baselineManifest;
  const integrationRoots = resolveIntegrationRoots(laneDirectory, mainDirectory, projectHash);
  if (filePath.basename(filePath.dirname(integrationRoots.laneDir)) !== laneId) {
    throw createInvalidIntegrationPlanError();
  }
  const fileIndexes = [baselineFileIndex,
    buildCurrentFileIndex(integrationRoots.laneDir, allowedRelativePaths, stackType),
    buildCurrentFileIndex(integrationRoots.mainDir, allowedRelativePaths, stackType)];
  const changedRelativePathsByKey = new Map();
  // Gộp đường dẫn có tệp hoặc va chạm từ cả ba cây, để mỗi đường dẫn chỉ được quyết định một lần.
  for (const fileIndex of fileIndexes) {
    // Giữ khóa và cách viết đường dẫn riêng: khóa so sánh không phân biệt chữ hoa/thường trên Windows.
    for (const [normalizedPathKey, fileEntry] of fileIndex) {
      if (['file', 'collision'].includes(fileEntry.kind)) {
        changedRelativePathsByKey.set(normalizedPathKey, fileEntry.path);
      }
    }
  }
  const planEntries = [];
  // Xét từng đường dẫn theo đúng cách viết mà lane, main hoặc baseline đang dùng.
  for (const relativePath of changedRelativePathsByKey.values()) {
    const observedVersions = fileIndexes.map((fileIndex) => getVersionForPath(fileIndex, relativePath));
    const [baselineVersion, laneVersion, mainVersion] = observedVersions.map(({ ref }) => ref);
    const entryPath = laneVersion.path ?? mainVersion.path ?? baselineVersion.path;
    // Kiểm đường dẫn trước nội dung vì hai tệp giống nhau vẫn có thể trỏ tới vị trí xung đột.
    let action = 'CONFLICT';
    let reason;
    if (observedVersions.some(({ collision }) => collision)) {
      reason = 'PATH_COLLISION';
    } else if (observedVersions.some(({ ref }) => ref.kind === 'unsafe')) {
      reason = 'UNSAFE_PATH';
    } else if (hasParentPathCaseChange(fileIndexes, entryPath)) {
      reason = 'PARENT_CASE_RENAME';
    } else {
      [action, reason] = decideFileIntegrationAction(baselineVersion, laneVersion, mainVersion);
    }
    planEntries.push({ path: entryPath, action, reason, baseline: baselineVersion, lane: laneVersion, main: mainVersion });
  }
  // Giữ thứ tự từ điển để cùng một kế hoạch luôn tạo nhật ký và kết quả theo cùng thứ tự.
  planEntries.sort((firstEntry, secondEntry) => compareRelativePaths(firstEntry.path, secondEntry.path));
  const plan = { version: 1, projectHash, laneId, ...integrationRoots, entries: planEntries };
  if (stackType === 'Unity') {
    plan.stack = stackType;
    plan.unityMetaAudit = auditUnityMetadataPlan(plan, integrationRoots);
  }
  return plan;
}

/**
 * Kiểm tra kế hoạch trước khi mở nhật ký hoặc sửa cây chính.
 * @param options Gồm `dataDir`, `projectHash`, `runId`, `plan`, `laneDir` và `mainDir` theo API hiện có.
 * @returns Các gốc đã xác minh cùng `dataDir` đã phân giải về đường dẫn vật lý gần nhất.
 * @throws ERR_INVALID_ARG_VALUE nếu mã lượt hoặc thư mục dữ liệu không hợp lệ.
 * @throws ERR_INTEGRATION_PLAN_INVALID nếu kế hoạch không khớp dự án, đường dẫn hoặc trạng thái hiện tại.
 */
function validatePlan({ dataDir, projectHash, runId, plan, laneDir, mainDir }) {
  if (!isSafeId(runId) || typeof dataDir !== 'string' || !filePath.isAbsolute(dataDir)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  if (plan?.version !== 1 || plan.projectHash !== projectHash || !isSafeId(plan.laneId) ||
    !Array.isArray(plan.entries) || plan.entries.length > 999999) {
    throw createInvalidIntegrationPlanError();
  }
  const integrationRoots = resolveIntegrationRoots(laneDir, mainDir, projectHash);
  const physicalDataDirectory = resolveRealPathFromNearestExistingPath(dataDir);
  const expectedLaneDirectory = filePath.join(physicalDataDirectory, 'projects', projectHash,
    'workspaces', plan.laneId, 'tree');
  if (isPathWithin(integrationRoots.mainDir, physicalDataDirectory) ||
    pathKey(expectedLaneDirectory) !== pathKey(integrationRoots.laneDir) ||
    Object.entries(integrationRoots).some(([rootName, directoryPath]) => plan[rootName] !== directoryPath)) {
    throw createInvalidIntegrationPlanError();
  }
  let previousRelativePath = '';
  const seenNormalizedPaths = new Set();
  // Kế hoạch phải tăng dần theo tên và không được lặp cùng một đường dẫn trên hệ thống không phân biệt hoa/thường.
  for (const planEntry of plan.entries) {
    const relativePath = planEntry?.path;
    if (!isSafeRelativePath(relativePath) || relativePath <= previousRelativePath) {
      throw createInvalidIntegrationPlanError({ path: relativePath });
    }
    const normalizedPathKey = pathKey(relativePath);
    if (seenNormalizedPaths.has(normalizedPathKey) ||
      relativePath.split('/').some((pathComponent) => isWriteTemp(pathComponent) || isCaseTemp(pathComponent))) {
      throw createInvalidIntegrationPlanError({ path: relativePath });
    }
    const {
      baseline: baselineVersion,
      lane: laneVersion,
      main: mainVersion,
      action,
      reason,
    } = planEntry;
    if (![baselineVersion, laneVersion, mainVersion].every((versionReference) =>
      isValidPlannedVersion(versionReference) &&
      (versionReference.path === null || pathKey(versionReference.path) === normalizedPathKey)) ||
      relativePath !== (laneVersion.path ?? mainVersion.path ?? baselineVersion.path)) {
      throw createInvalidIntegrationPlanError({ path: relativePath });
    }
    const [expectedAction, expectedReason] =
      decideFileIntegrationAction(baselineVersion, laneVersion, mainVersion);
    if (!(action === 'CONFLICT' && STRUCTURAL_CONFLICT_REASONS.has(reason)) &&
      (action !== expectedAction || reason !== expectedReason)) {
      throw createInvalidIntegrationPlanError({ path: relativePath });
    }
    seenNormalizedPaths.add(normalizedPathKey);
    previousRelativePath = relativePath;
  }
  return { ...integrationRoots, dataDir: physicalDataDirectory };
}

/**
 * Đọc lại một phiên bản tệp và báo lỗi nếu nó khác mốc đã lưu trong kế hoạch.
 * @param treeRootDirectory Gốc vật lý của baseline hoặc lane.
 * @param relativePath Đường dẫn của mục trong kế hoạch.
 * @param expectedVersion Trạng thái và hash đã ghi khi lập kế hoạch.
 * @param mismatchErrorCode Mã lỗi riêng cho baseline hoặc lane.
 * @returns Tham chiếu đã đọc cùng byte của tệp, hoặc tham chiếu `unsafe` đã có trong kế hoạch.
 * @throws Mã `mismatchErrorCode` nếu tệp hiện tại khác trạng thái đã duyệt.
 */
function readAndVerifyPlannedVersion(treeRootDirectory, relativePath, expectedVersion, mismatchErrorCode) {
  if (expectedVersion.kind === 'unsafe') return { ref: expectedVersion };
  const observedFile = readTreeFile(treeRootDirectory, expectedVersion.path ?? relativePath);
  if (observedFile.ref.kind !== expectedVersion.kind || !hasSameFileState(observedFile.ref, expectedVersion) ||
    ['isBinary', 'normalizedSha256', 'hasBom', 'eol', 'size']
      .some((propertyName) => observedFile.ref[propertyName] !== expectedVersion[propertyName])) {
    throw createFileSystemError(mismatchErrorCode, { path: relativePath });
  }
  return observedFile;
}

/**
 * Dựng byte cần ghi: giữ nguyên file nhị phân hoặc phục hồi định dạng văn bản của baseline.
 * @param laneVersion Byte và trạng thái tệp Worker muốn áp.
 * @param baselineVersion Định dạng ban đầu, dùng để giữ BOM và kiểu xuống dòng nếu đó là tệp văn bản.
 * @returns Byte cuối cùng sẽ được ghi vào cây chính.
 */
function createPlannedFileBytes(laneVersion, baselineVersion) {
  if (laneVersion.ref.isBinary) return laneVersion.bytes;
  const textFormatVersion = baselineVersion.kind === 'file' && !baselineVersion.isBinary
    ? baselineVersion
    : laneVersion.ref;
  return Buffer.from(applyTextFormat(normalizeLfNoBom(laneVersion.bytes.toString('utf8')), textFormatVersion));
}

/**
 * Xác nhận các thư mục cha trên cây chính vẫn nằm đúng đường dẫn đã lập kế hoạch.
 * @param treeRootDirectory Gốc vật lý của cây chính.
 * @param relativePath Đường dẫn tệp đang chuẩn bị ghi hoặc xóa.
 * @returns Dừng ở thư mục cha hợp lệ đầu tiên; ném lỗi nếu gặp đường dẫn đã đổi loại hoặc tên.
 */
function verifyParentDirectories(treeRootDirectory, relativePath) {
  // Kiểm từng thư mục cha từ gần tệp lên trên để không ghi qua tệp hoặc một đường dẫn đã bị đổi.
  for (let parentDirectory = getRelativeDirectoryName(relativePath);
    parentDirectory !== '.';
    parentDirectory = getRelativeDirectoryName(parentDirectory)) {
    const currentParent = inspectTreePath(treeRootDirectory, parentDirectory);
    if (currentParent.kind === 'directory' && currentParent.path === parentDirectory) return;
    if (currentParent.kind !== 'absent') throw createMainChangedSincePlanError(relativePath);
  }
}

/** Đọc lại tệp thường và lấy dev/ino cùng SHA-256 để Win32 helper khóa đúng nguồn. */
function captureGuardedFileIdentity(treeRootDirectory, relativePath, expectedFileState, includeModificationState = false) {
  verifyParentDirectories(treeRootDirectory, relativePath);
  const fileInformation = inspectTreePath(treeRootDirectory, relativePath);
  if (fileInformation.kind !== 'file' || fileInformation.path !== relativePath) {
    throw createMainChangedSincePlanError(relativePath);
  }
  const fileBytes = readRegularFile(
    fileInformation.target,
    fileInformation.stat,
    () => verifyParentDirectories(treeRootDirectory, relativePath),
  );
  const actualFileState = { path: relativePath, rawSha256: sha256(fileBytes) };
  if (expectedFileState && !hasSameFileState(actualFileState, expectedFileState)) {
    throw createMainChangedSincePlanError(relativePath);
  }
  if (includeModificationState) {
    const observed = readFileStatusOrNullWhenMissing(fileInformation.target, { bigint: true });
    if (!observed || observed.dev !== fileInformation.stat.dev || observed.ino !== fileInformation.stat.ino ||
      observed.size !== fileInformation.stat.size || observed.mtimeNs !== fileInformation.stat.mtimeNs ||
      BigInt(fileBytes.length) !== observed.size) throw createMainChangedSincePlanError(relativePath);
  }
  return {
    dev: String(fileInformation.stat.dev),
    ino: String(fileInformation.stat.ino),
    sha256: actualFileState.rawSha256,
    ...(includeModificationState ? {
      size: fileInformation.stat.size,
      modificationTimeNanoseconds: fileInformation.stat.mtimeNs,
    } : {}),
  };
}

/** So danh tính vật lý và nội dung, kể cả lượt lưu lại cùng byte nhưng khác mốc thời gian. */
function matchesMainFileIdentity(expected, observed) {
  return expected.dev === observed.dev && expected.ino === observed.ino && expected.size === observed.size &&
    expected.modificationTimeNanoseconds === observed.modificationTimeNanoseconds && expected.sha256 === observed.sha256;
}

/** Gọi adapter Win32 và trả rõ các đường dẫn cần đối soát nếu helper báo lỗi. */
function callGuardedFileMutation(operation, sourcePath, destinationPath, expectedFile, relativePath) {
  try {
    const result = runGuardedFileMutation({ operation, sourcePath, destinationPath, expectedFile });
    if (!result.ok) {
      if (!result.outcomeUnknown && result.sourceRetained &&
        ['expected-state-mismatch', 'source-missing', 'reparse-file', 'reparse-path', 'destination-exists'].includes(result.reason)) {
        throw createMainChangedSincePlanError(relativePath);
      }
      throw createFileSystemError('ERR_WINDOWS_GUARDED_MUTATION_FAILED', {
        operation,
        sourcePath,
        destinationPath,
        recoveryPath: result.recoveryPath,
        faultPaths: result.recoveryPath ? [result.recoveryPath] : [sourcePath, destinationPath],
        outcomeUnknown: result.outcomeUnknown,
        nativeErrorCode: result.nativeErrorCode,
      });
    }
    return result;
  } catch (cause) {
    if (cause.code === 'ERR_WINDOWS_GUARDED_MUTATION_FAILED' || cause.code === 'ERR_MAIN_CHANGED_SINCE_PLAN') throw cause;
    throw createFileSystemError('ERR_WINDOWS_GUARDED_MUTATION_FAILED', {
      operation,
      sourcePath,
      destinationPath,
      recoveryPath: cause.recoveryPath ?? null,
      faultPaths: [sourcePath, destinationPath],
      outcomeUnknown: Boolean(cause.outcomeUnknown),
    }, cause);
  }
}

/** Tạo staging mới độc quyền, ghi WAL nhận dạng trước byte đầu rồi fsync tệp và thư mục. */
function createGuardedFileStage(treeRootDirectory, stageRelativePath, fileBytes, stepIndex, targetRelativePath, writeAheadLog) {
  const stageFilePath = filePath.join(treeRootDirectory, stageRelativePath);
  const stageFileDescriptor = fileSystem.openSync(stageFilePath, 'wx', 0o600);
  let stageIdentity;
  try {
    syncDirectory(filePath.dirname(stageFilePath));
    const fileInformation = fileSystem.fstatSync(stageFileDescriptor, { bigint: true });
    if (!fileInformation.isFile()) throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: stageRelativePath });
    stageIdentity = { dev: String(fileInformation.dev), ino: String(fileInformation.ino) };
    writeAheadLog.append({
      type: 'GUARDED_STAGE_CREATED', version: 1, stepIndex, path: targetRelativePath,
      stagePath: stageRelativePath, ...stageIdentity,
    });
    writeAll(stageFileDescriptor, fileBytes);
    fileSystem.fsyncSync(stageFileDescriptor);
  } finally {
    fileSystem.closeSync(stageFileDescriptor);
  }
  syncDirectory(filePath.dirname(stageFilePath));
  const completedStageIdentity = captureGuardedFileIdentity(
    treeRootDirectory,
    stageRelativePath,
    { path: stageRelativePath, rawSha256: sha256(fileBytes) },
  );
  if (completedStageIdentity.dev !== stageIdentity.dev || completedStageIdentity.ino !== stageIdentity.ino) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: stageRelativePath });
  }
  writeAheadLog.append({
    type: 'GUARDED_STAGE_READY', version: 1, stepIndex, path: targetRelativePath,
    stagePath: stageRelativePath, ...completedStageIdentity,
  });
  return completedStageIdentity;
}

/** Xóa bản Main đã retire chỉ sau khi publish mới và mốc APPLIED đã được ghi bền vững. */
function removeGuardedRetiredFile(treeRootDirectory, retiredFile) {
  const expectedFileState = { path: retiredFile.path, rawSha256: retiredFile.sha256 };
  const currentIdentity = captureGuardedFileIdentity(treeRootDirectory, retiredFile.path, expectedFileState);
  if (currentIdentity.dev !== retiredFile.dev || currentIdentity.ino !== retiredFile.ino) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: retiredFile.path });
  }
  const retiredFilePath = filePath.join(treeRootDirectory, retiredFile.path);
  fileSystem.unlinkSync(retiredFilePath);
  syncDirectory(filePath.dirname(retiredFilePath));
}

/** Áp một mục Windows bằng stage độc quyền và hai thao tác retire/publish không thay thế. */
function applyGuardedIntegrationEntry({
  treeRootDirectory,
  relativePath,
  action,
  plannedMainState,
  intendedState,
  plannedBytes,
  writeTempPath,
  guardedPlan,
  fileExistedBeforeApply,
  prepareStepIndex,
  writeAheadLog,
  verifyMainState,
  checkBeforeMutation,
  mutationState,
}) {
  const deletesFile = action === 'APPLY_DELETE';
  const renamesFileCase = action === 'APPLY_CASE_RENAME';
  if (!fileExistedBeforeApply && !deletesFile && getRelativeDirectoryName(relativePath) !== '.') {
    verifyMainState();
    try {
      ensureTreeDirectory(treeRootDirectory, getRelativeDirectoryName(relativePath),
        (directoryPath, fileInformation) => writeAheadLog.append({
          type: 'DIR_CREATED', stepIndex: prepareStepIndex, path: directoryPath,
          dev: String(fileInformation.dev), ino: String(fileInformation.ino),
        }));
    } catch (error) {
      if (error.code === 'ERR_FS_UNSAFE_PATH') throw createMainChangedSincePlanError(relativePath);
      throw error;
    }
  }

  const stagedCandidateIdentity = writeTempPath
    ? createGuardedFileStage(
      treeRootDirectory, writeTempPath, plannedBytes, prepareStepIndex, relativePath, writeAheadLog,
    )
    : null;
  if (renamesFileCase) {
    writeAheadLog.append({ type: 'CASE_STAGE1', stepIndex: prepareStepIndex, phase: 'apply', caseTempPath: guardedPlan.retiredPath });
  }

  if (fileExistedBeforeApply) {
    checkBeforeMutation(deletesFile ? 'delete' : renamesFileCase ? 'rename' : 'replace');
    const retiredFilePath = filePath.join(treeRootDirectory, guardedPlan.retiredPath);
    callGuardedFileMutation(
      'retire',
      filePath.join(treeRootDirectory, plannedMainState.path),
      retiredFilePath,
      guardedPlan.beforeIdentity,
      relativePath,
    );
    syncDirectory(filePath.dirname(retiredFilePath));
    const retiredIdentity = captureGuardedFileIdentity(
      treeRootDirectory,
      guardedPlan.retiredPath,
      { path: guardedPlan.retiredPath, rawSha256: guardedPlan.beforeIdentity.sha256 },
    );
    if (retiredIdentity.dev !== guardedPlan.beforeIdentity.dev ||
      retiredIdentity.ino !== guardedPlan.beforeIdentity.ino) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: guardedPlan.retiredPath });
    }
    writeAheadLog.append({
      type: 'GUARDED_MUTATION_COMPLETED', version: 1, stepIndex: prepareStepIndex,
      path: relativePath, operation: 'retire', sourcePath: plannedMainState.path,
      destinationPath: guardedPlan.retiredPath, ...guardedPlan.beforeIdentity,
    });
  }

  if (!deletesFile) {
    const publishSourceRelativePath = writeTempPath ?? guardedPlan.retiredPath;
    const publishIdentity = stagedCandidateIdentity ?? guardedPlan.beforeIdentity;
    const publishSourceFilePath = filePath.join(treeRootDirectory, publishSourceRelativePath);
    const targetFilePath = filePath.join(treeRootDirectory, relativePath);
    if (!fileExistedBeforeApply) checkBeforeMutation('create');
    verifyParentDirectories(treeRootDirectory, relativePath);
    if (inspectTreePath(treeRootDirectory, relativePath).kind !== 'absent') {
      throw createMainChangedSincePlanError(relativePath);
    }
    const actualStageIdentity = captureGuardedFileIdentity(
      treeRootDirectory,
      publishSourceRelativePath,
      { path: publishSourceRelativePath, rawSha256: publishIdentity.sha256 },
    );
    if (actualStageIdentity.dev !== publishIdentity.dev || actualStageIdentity.ino !== publishIdentity.ino) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: publishSourceRelativePath });
    }
    callGuardedFileMutation('publish', publishSourceFilePath, targetFilePath, publishIdentity, relativePath);
    syncDirectory(filePath.dirname(targetFilePath));
    const publishedIdentity = captureGuardedFileIdentity(treeRootDirectory, relativePath, intendedState);
    if (publishedIdentity.dev !== publishIdentity.dev || publishedIdentity.ino !== publishIdentity.ino) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: relativePath });
    }
    writeAheadLog.append({
      type: 'GUARDED_MUTATION_COMPLETED', version: 1, stepIndex: prepareStepIndex,
      path: relativePath, operation: 'publish', sourcePath: publishSourceRelativePath,
      destinationPath: relativePath, ...publishedIdentity,
    });
  } else if (inspectTreePath(treeRootDirectory, relativePath).kind !== 'absent') {
    throw createMainChangedSincePlanError(relativePath);
  }

  syncDirectory(filePath.dirname(filePath.join(treeRootDirectory, relativePath)));
  if (fileExistedBeforeApply && writeTempPath) {
    mutationState.retiredFileToRemove = {
      path: guardedPlan.retiredPath,
      dev: guardedPlan.beforeIdentity.dev,
      ino: guardedPlan.beforeIdentity.ino,
      sha256: guardedPlan.beforeIdentity.sha256,
    };
  } else if (fileExistedBeforeApply && deletesFile) {
    mutationState.retiredFileToRemove = {
      path: guardedPlan.retiredPath,
      dev: guardedPlan.beforeIdentity.dev,
      ino: guardedPlan.beforeIdentity.ino,
      sha256: guardedPlan.beforeIdentity.sha256,
    };
  }
  return intendedState.rawSha256;
}

/**
 * Áp một mục đã kiểm trong kế hoạch và ghi đủ mốc để lần sau có thể hoàn tác.
 * @param options.treeRootDirectory Cây chính đã được xác minh.
 * @param options.entry Mục có đường dẫn, hành động và trạng thái Main trong kế hoạch.
 * @param options.fileVersions Phiên bản baseline và lane đã được đọc lại.
 * @param options.prepareStepIndex Số thứ tự của mốc `PREPARING` trong nhật ký.
 * @param options.writeAheadLog Đối tượng ghi preimage và các mốc WAL trước mỗi thao tác.
 * @param options.mutationState Đối tượng nhận trạng thái tạm khi đổi chữ hoa/thường bị ngắt.
 * @param options.guardedFileMutationEnabled Chỉ bật protocol Win32 cho writer M4 đã được tin cậy.
 * @returns SHA-256 của nội dung sau áp; khi xóa, giá trị là `null` như trạng thái dự kiến.
 * @throws ERR_MAIN_CHANGED_SINCE_PLAN nếu cây chính hoặc một thư mục cha đã đổi sau khi lập kế hoạch.
 */
function applyIntegrationEntry({
  treeRootDirectory,
  entry,
  fileVersions,
  prepareStepIndex,
  writeAheadLog,
  mutationState,
  guardedFileMutationEnabled = false,
  beforeFileMutation,
}) {
  const { path: relativePath, action } = entry;
  const plannedMainState = getFileState(entry.main);
  const currentMainFile = readTreeFile(treeRootDirectory, relativePath);
  if (currentMainFile.ref.kind === 'unsafe' || !hasSameFileState(currentMainFile.ref, plannedMainState)) {
    throw createMainChangedSincePlanError(relativePath);
  }
  verifyParentDirectories(treeRootDirectory, relativePath);

  const deletesFile = action === 'APPLY_DELETE';
  const renamesFileCase = action === 'APPLY_CASE_RENAME';
  const plannedBytes = deletesFile ? null : createPlannedFileBytes(fileVersions.lane, entry.baseline);
  const intendedState = deletesFile
    ? getFileState(absent)
    : { path: relativePath, rawSha256: sha256(plannedBytes) };
  const writeTempPath = !deletesFile && (!renamesFileCase || plannedMainState.rawSha256 !== intendedState.rawSha256)
    ? getSiblingRelativePath(relativePath, makeWriteTemp())
    : null;
  const caseTempPath = renamesFileCase
    ? getSiblingRelativePath(plannedMainState.path, makeCaseTemp(getRelativeBaseName(plannedMainState.path)))
    : null;
  const intermediateStates = renamesFileCase
    ? [{ path: caseTempPath, rawSha256: plannedMainState.rawSha256 }]
    : [];
  if (renamesFileCase && writeTempPath && !guardedFileMutationEnabled) {
    intermediateStates.push({ path: relativePath, rawSha256: plannedMainState.rawSha256 });
  }
  const fileExistedBeforeApply = plannedMainState.path !== null;
  const originalMainIdentity = fileExistedBeforeApply
    ? captureGuardedFileIdentity(treeRootDirectory, plannedMainState.path, plannedMainState, true)
    : null;
  const guardedPlan = guardedFileMutationEnabled ? {
    version: 1,
    protocol: 'm4-file-v1',
    beforeIdentity: originalMainIdentity && {
      dev: originalMainIdentity.dev, ino: originalMainIdentity.ino, sha256: originalMainIdentity.sha256,
    },
    retiredPath: fileExistedBeforeApply
      ? caseTempPath ?? getSiblingRelativePath(relativePath, makeWriteTemp())
      : null,
    stagePath: writeTempPath,
  } : null;
  // Lưu preimage trước mốc PREPARING để hoàn tác còn byte gốc nếu tiến trình dừng giữa hai lần ghi.
  const preimagePath = fileExistedBeforeApply
    ? writeAheadLog.storePreimage(prepareStepIndex, currentMainFile.bytes)
    : null;
  // Các trường này là định dạng WAL v1. Giữ thứ tự và tên trường để nhật ký cũ vẫn đọc được.
  writeAheadLog.append({
    type: 'PREPARING', stepIndex: prepareStepIndex, path: relativePath, action,
    before: plannedMainState, intended: intendedState, existed: fileExistedBeforeApply,
    preimagePath, preimageSha256: plannedMainState.rawSha256, preimageMode: currentMainFile.mode ?? null,
    writeTempPath, caseTempPath, intermediate: intermediateStates,
    ...(guardedPlan === null ? {} : { guardedFileMutation: guardedPlan }),
  });

  let expectedMainState = plannedMainState;
  /**
   * Xác nhận cây chính còn đúng trạng thái dự kiến trước thao tác.
   * @param [caseTemporaryRelativePath=caseTempPath] Tên tạm được phép khi đổi chữ hoa/thường.
   * @throws ERR_MAIN_CHANGED_SINCE_PLAN nếu thư mục cha hoặc tệp đã đổi.
   */
  const verifyMainState = (caseTemporaryRelativePath = caseTempPath) => {
    verifyParentDirectories(treeRootDirectory, relativePath);
    requireExpectedMainState(treeRootDirectory, relativePath, expectedMainState, caseTemporaryRelativePath);
  };
  /** Chạy hook ngay trước lần kiểm cuối rồi xác minh danh tính, kích thước, mtime và hash của nguồn. */
  const checkBeforeMutation = (operation, caseTemporaryRelativePath = caseTempPath) => {
    beforeFileMutation?.(relativePath, operation);
    if (originalMainIdentity === null || renamesFileCase) verifyMainState(caseTemporaryRelativePath);
    if (originalMainIdentity === null) return;
    try {
      const observedIdentity = captureGuardedFileIdentity(treeRootDirectory, expectedMainState.path, expectedMainState, true);
      if (!matchesMainFileIdentity(originalMainIdentity, observedIdentity)) throw createMainChangedSincePlanError(relativePath);
    } catch (error) {
      if (['ERR_FS_UNSAFE_PATH', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) {
        throw createMainChangedSincePlanError(relativePath);
      }
      throw error;
    }
  };
  const targetFilePath = filePath.join(treeRootDirectory, relativePath);
  if (guardedPlan !== null) {
    return applyGuardedIntegrationEntry({
      treeRootDirectory,
      relativePath,
      action,
      plannedMainState,
      intendedState,
      plannedBytes,
      writeTempPath,
      guardedPlan,
      fileExistedBeforeApply,
      prepareStepIndex,
      writeAheadLog,
      verifyMainState,
      checkBeforeMutation,
      mutationState,
    });
  }
  if (deletesFile) {
    // Xóa chỉ sau khi kiểm tra lại cây chính, để không xóa nội dung Owner vừa thay.
    runFileSystemMutationWithSafetyCheck(() => checkBeforeMutation('delete'), () => fileSystem.unlinkSync(targetFilePath));
  } else {
    if (!fileExistedBeforeApply && getRelativeDirectoryName(relativePath) !== '.') {
      verifyMainState();
      try {
        // Ghi từng thư mục Harness vừa tạo vào WAL để có thể dọn chúng theo thứ tự ngược khi hoàn tác.
        ensureTreeDirectory(treeRootDirectory, getRelativeDirectoryName(relativePath),
          (directoryPath, fileStatus) => writeAheadLog.append({
            type: 'DIR_CREATED', stepIndex: prepareStepIndex, path: directoryPath,
            dev: String(fileStatus.dev), ino: String(fileStatus.ino),
          }));
      } catch (error) {
        if (error.code === 'ERR_FS_UNSAFE_PATH') throw createMainChangedSincePlanError(relativePath);
        throw error;
      }
    }
    if (renamesFileCase) {
      verifyMainState();
      const caseTemporaryPath = filePath.join(treeRootDirectory, caseTempPath);
      try {
        renameCaseAware(filePath.join(treeRootDirectory, plannedMainState.path), targetFilePath, {
          tempPath: caseTemporaryPath,
          /**
           * Kiểm lại trạng thái trước mỗi lần đổi tên, kể cả bước qua tên tạm.
           * @param sourcePath Đường dẫn nguồn của lần đổi tên.
           * @param destinationPath Đích của lần đổi tên.
           * @throws ERR_MAIN_CHANGED_SINCE_PLAN nếu cây chính đã đổi.
           */
          beforeRename(sourcePath, destinationPath) {
            checkBeforeMutation('rename', destinationPath === caseTemporaryPath ? null : caseTempPath);
          },
          /**
           * Cập nhật trạng thái kỳ vọng sau từng chặng đổi tên hoa/thường.
           * @param sourcePath Đường dẫn nguồn vừa được chuyển.
           * @param destinationPath Đích nhận tệp ở chặng này.
           */
          afterRename(sourcePath, destinationPath) {
            expectedMainState = {
              path: destinationPath === caseTemporaryPath ? caseTempPath : relativePath,
              rawSha256: plannedMainState.rawSha256,
            };
            mutationState.caseState = intermediateStates.find((fileState) =>
              hasSameFileState(fileState, expectedMainState));
          },
        });
      } catch (error) {
        const renameErrorCode = error.code === 'ERR_FS_CASE_RENAME_INCOMPLETE'
          ? error.cause?.code
          : error.code;
        // EEXIST là mã Node.js báo đích đã có tệp; ENOENT báo một đường dẫn biến mất giữa lúc đổi tên.
        // Kiểm tra lại cây chính với cả hai lỗi này rồi mới trả nguyên lỗi cho bên gọi.
        if (['ERR_FS_TARGET_EXISTS', 'ERR_FS_UNSAFE_PATH', 'EEXIST', 'ENOENT'].includes(renameErrorCode)) {
          verifyMainState();
        }
        throw error;
      }
    }
    if (writeTempPath) {
      // Ghi tệp tạm cùng ổ đĩa rồi thay đích sau lần kiểm tra cuối để giữ nguyên hành vi ghi an toàn hiện có.
      writeFileAtomicallyOnSameVolume(targetFilePath, plannedBytes, {
        tempPath: filePath.join(treeRootDirectory, writeTempPath),
        mode: currentMainFile.mode ?? fileVersions.lane.mode,
        /** Kiểm lại cây chính ngay trước khi thay tệp đích bằng tệp tạm. */
        beforeCommit: () => checkBeforeMutation(fileExistedBeforeApply ? 'replace' : 'create'),
      });
    }
  }
  syncDirectory(filePath.dirname(targetFilePath));
  return intendedState.rawSha256;
}

/**
 * Kiểm lại kế hoạch, lưu xung đột B/L/M và áp các mục hợp lệ vào cây chính.
 * @param options.plan Kế hoạch phiên bản 1 từ `computeThreeWayPlan`.
 * @param options.projectHash Mã dự án gắn với baseline, lane và cây chính.
 * @param options.runId ID lượt tích hợp dùng trong thư mục xung đột và nhật ký hoàn tác.
 * @param [options.faultInjector] Hàm kiểm thử nhận số lần sửa đã hoàn tất và đường dẫn vừa sửa.
 * @param [options.beforeFileMutation] Hàm kiểm thử chạy trước lần kiểm cuối cho mỗi thao tác sửa tệp.
 * @param options.dataDir Thư mục dữ liệu Harness nằm ngoài cây chính.
 * @param options.laneDir Thư mục `tree` của lane.
 * @param options.mainDir Cây chính của Owner.
 * @param options.guardedFileMutation Chỉ writer M4 nội bộ được đặt `true` để dùng helper Win32.
 * @returns Trạng thái lượt chạy, đường dẫn nhật ký, thư mục xung đột và kết quả theo thứ tự kế hoạch.
 * @throws ERR_INVALID_ARG_VALUE nếu `faultInjector` được cung cấp nhưng không phải hàm.
 * @throws ERR_GUARDED_FILE_MUTATION_UNSUPPORTED nếu yêu cầu protocol Win32 ngoài Windows.
 * @throws ERR_INTEGRATION_INTERRUPTED nếu lỗi xảy ra khi áp, kèm ID lượt và vị trí bước đang xử lý.
 */
export function executeThreeWayIntegration(options = {}) {
  const { plan, projectHash, runId, faultInjector, beforeFileMutation } = options;
  const guardedFileMutationEnabled = options.guardedFileMutation === true;
  if (options.guardedFileMutation !== undefined && typeof options.guardedFileMutation !== 'boolean') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { option: 'guardedFileMutation' });
  }
  if (guardedFileMutationEnabled && !windows) {
    throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_UNSUPPORTED');
  }
  if ((faultInjector !== undefined && typeof faultInjector !== 'function') ||
    (beforeFileMutation !== undefined && typeof beforeFileMutation !== 'function')) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const { mainDir: mainDirectory, baselineDir: baselineDirectory, laneDir: laneDirectory, dataDir } =
    validatePlan(options);
  const integrationRun = { dataDir, projectHash, runId, mainDir: mainDirectory };
  const previousGuardedRunOrder = assertNoUnfinishedIntegration(integrationRun);
  // Đọc lại baseline và lane trước khi mở nhật ký để phát hiện dữ liệu đã trôi khỏi kế hoạch.
  const verifiedFileVersions = plan.entries.map((planEntry) => {
    const baselineFile = readAndVerifyPlannedVersion(
      baselineDirectory, planEntry.path, planEntry.baseline, 'ERR_BASELINE_MISMATCH');
    const laneFile = readAndVerifyPlannedVersion(
      laneDirectory, planEntry.path, planEntry.lane, 'ERR_LANE_DRIFT');
    return planEntry.action === 'NOOP' ? null : { baseline: baselineFile, lane: laneFile };
  });
  const isUnityProject = plan.unityMetaAudit != null || plan.stack === 'Unity';
  if (isUnityProject) {
    const unityMetadataAudit = auditUnityMetadataPlan(plan, {
      baselineDir: baselineDirectory, laneDir: laneDirectory, mainDir: mainDirectory,
    });
    if (!unityMetadataAudit.ok) {
      throw createFileSystemError('ERR_UNITY_META_INTEGRITY_FAILED', { issues: unityMetadataAudit.issues });
    }
  }
  const conflictRelativePath = 'projects/' + projectHash + '/conflicts/' + runId;
  const conflictRootDirectory = filePath.join(dataDir, conflictRelativePath);
  const physicalConflictRoot = resolveRealPathFromNearestExistingPath(conflictRootDirectory);
  if ([conflictRootDirectory, physicalConflictRoot].some((directoryPath) =>
    isPathWithin(mainDirectory, directoryPath) || isPathWithin(directoryPath, mainDirectory))) {
    throw createInvalidIntegrationPlanError();
  }
  if (readFileStatusOrNullWhenMissing(conflictRootDirectory)) {
    throw createFileSystemError('ERR_INTEGRATION_RUN_EXISTS', { runId });
  }
  // Company M4 gọi đoạn này dưới khóa project writer; thứ tự chỉ đếm các WAL cùng hash dự án.
  const writeAheadLog = openIntegrationWriteAheadLog({ ...integrationRun,
    guardedFileMutation: guardedFileMutationEnabled,
    ...(guardedFileMutationEnabled ? { guardedRunOrder: previousGuardedRunOrder + 1 } : {}) });
  const { journalPath } = writeAheadLog;
  let conflictDirectory = null;
  let faultInjectorMutationCount = 0;
  let prepareStepIndex = 0;
  let integrationContext = { stepIndex: 0, path: null };

  /**
   * Tạo bản xung đột B/L/M chỉ từ đường dẫn có trong kế hoạch rồi ghi manifest.
   * @param planEntry Mục xung đột và ba trạng thái baseline/lane/main đã lập kế hoạch.
   * @param entryIndex Vị trí mục trong kế hoạch, dùng tạo thư mục số thứ tự có sáu chữ số.
   * @param conflictReason Lý do xung đột đã được bộ so sánh xác định.
   * @param conflictStatus `CONFLICT` lúc đầu hoặc `CONFLICT_LATE_DRIFT` nếu Main đổi sau đó.
   * @returns Kết quả tệp xung đột và đường dẫn tới thư mục chứa bản B/L/M.
   */
  function exportConflictArtifact(planEntry, entryIndex, conflictReason, conflictStatus) {
    const { baseline: baselineFile, lane: laneFile } = verifiedFileVersions[entryIndex];
    const plannedFileVersions = [planEntry.baseline, planEntry.lane, planEntry.main]
      .filter((versionReference) => versionReference.kind === 'file');
    const allowedRelativePaths = new Set(plannedFileVersions.map((versionReference) => versionReference.path));
    const mainFile = readTreeFile(mainDirectory, planEntry.path, {
      /** Chỉ cho đọc đường dẫn có trong ba phiên bản của mục xung đột này. */
      allowFile: (relativePath) => isAllowedProjectFile(
        relativePath, allowedRelativePaths, isUnityProject ? 'Unity' : null),
    });
    if (conflictDirectory === null) {
      const conflictParentDirectory = ensureTreeDirectory(dataDir, getRelativeDirectoryName(conflictRelativePath));
      // 0o700 giới hạn quyền thư mục cho tài khoản chạy Harness trên hệ thống áp dụng quyền POSIX.
      fileSystem.mkdirSync(conflictRootDirectory, { mode: 0o700 });
      syncDirectory(conflictParentDirectory);
      conflictDirectory = conflictRootDirectory;
    }
    const artifactDirectory = filePath.join(
      conflictDirectory, String(entryIndex + 1).padStart(6, '0'));
    fileSystem.mkdirSync(artifactDirectory, { mode: 0o700 });
    // Giữ nhãn và thứ tự B, L, M trong file xung đột: bản gốc, bản lane và cây chính.
    for (const [artifactLabel, fileVersion] of [
      ['B', baselineFile], ['L', laneFile], ['M', mainFile],
    ]) {
      if (fileVersion.ref.kind === 'file') {
        writeFileAtomicallyOnSameVolume(filePath.join(artifactDirectory, artifactLabel), fileVersion.bytes, { mode: 0o600 });
      }
    }
    const conflictManifest = {
      path: planEntry.path, status: conflictStatus, reason: conflictReason,
      baseline: baselineFile.ref, lane: laneFile.ref, main: mainFile.ref,
    };
    writeFileAtomicallyOnSameVolume(filePath.join(artifactDirectory, 'conflict.json'),
      JSON.stringify(conflictManifest, null, 2) + '\n', { mode: 0o600 });
    syncDirectory(artifactDirectory);
    syncDirectory(conflictDirectory);
    return {
      path: planEntry.path, status: conflictStatus, action: planEntry.action,
      postimageSha256: null, artifactDir: artifactDirectory,
    };
  }

  try {
    const plannedMutationCount = plan.entries
      .filter(({ action }) => action !== 'NOOP' && action !== 'CONFLICT').length;
    writeAheadLog.append({
      type: 'RUN_STARTED', plannedSteps: plannedMutationCount,
      ...(guardedFileMutationEnabled ? { fileMutationProtocol: 'm4-file-v1' } : {}),
    });
    const results = plan.entries.map((planEntry, entryIndex) => {
      if (planEntry.action !== 'CONFLICT') return null;
      integrationContext = { stepIndex: 0, path: planEntry.path };
      return exportConflictArtifact(planEntry, entryIndex, planEntry.reason, 'CONFLICT');
    });
    // Áp theo thứ tự đã sắp trong kế hoạch để WAL, trạng thái trả về và rollback cùng thứ tự xác định.
    for (const [entryIndex, planEntry] of plan.entries.entries()) {
      const { path: relativePath, action } = planEntry;
      if (results[entryIndex]) continue;
      if (action === 'NOOP') {
        results[entryIndex] = {
          path: relativePath, status: 'NOOP', action, postimageSha256: null, artifactDir: null,
        };
        continue;
      }
      prepareStepIndex++;
      integrationContext = { stepIndex: faultInjectorMutationCount + 1, path: relativePath };
      const mutationState = {};
      let postimageSha256;
      try {
        postimageSha256 = applyIntegrationEntry({
          treeRootDirectory: mainDirectory,
          entry: planEntry,
          fileVersions: verifiedFileVersions[entryIndex],
          prepareStepIndex,
          writeAheadLog,
          mutationState,
          guardedFileMutationEnabled,
          beforeFileMutation,
        });
      } catch (error) {
        if (error.code !== 'ERR_MAIN_CHANGED_SINCE_PLAN') throw error;
        const conflictResult = exportConflictArtifact(
          planEntry, entryIndex, 'MAIN_CHANGED_SINCE_PLAN', 'CONFLICT_LATE_DRIFT');
        writeAheadLog.append({
          type: 'CONFLICT_LATE_DRIFT', stepIndex: prepareStepIndex, path: relativePath,
          artifactDir: conflictResult.artifactDir,
          ...(mutationState.caseState ? { caseState: mutationState.caseState } : {}),
        });
        results[entryIndex] = { ...conflictResult, status: 'SKIPPED_OWNER_MODIFIED' };
        continue;
      }
      // `?.` chỉ chạy biểu thức bên trong khi có faultInjector, nên số lần đếm giữ nguyên nếu không cài hàm này.
      faultInjector?.(++faultInjectorMutationCount, relativePath);
      writeAheadLog.append({
        type: 'APPLIED', stepIndex: prepareStepIndex, path: relativePath, postimageSha256,
      });
      if (mutationState.retiredFileToRemove) {
        removeGuardedRetiredFile(mainDirectory, mutationState.retiredFileToRemove);
      }
      results[entryIndex] = {
        path: relativePath, status: 'APPLIED', action, postimageSha256, artifactDir: null,
      };
    }
    writeAheadLog.append({ type: 'RUN_COMPLETED' });
    return {
      runId,
      status: conflictDirectory ? 'COMPLETED_WITH_CONFLICTS' : 'COMPLETED',
      journalPath,
      conflictDir: conflictDirectory,
      results,
    };
  } catch (cause) {
    throw createFileSystemError('ERR_INTEGRATION_INTERRUPTED', {
      runId, journalPath, ...integrationContext,
      ...(cause.faultPaths ? {
        faultPaths: cause.faultPaths,
        recoveryPath: cause.recoveryPath ?? null,
        outcomeUnknown: Boolean(cause.outcomeUnknown),
      } : {}),
    }, cause);
  } finally {
    // Đóng nhật ký cả khi áp tệp hoặc xuất xung đột lỗi để giải phóng mã mở tệp của Node.js.
    writeAheadLog.close();
  }
}
