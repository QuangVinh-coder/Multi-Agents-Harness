
/**
 * Core ghi nhật ký ghi trước (WAL) và bản byte trước khi sửa (preimage) để tiếp tục sau khi bị ngắt.
 * Khi hoàn tác, module giữ lại tệp Owner đã sửa và chỉ phục hồi trạng thái do lượt tích hợp tạo ra.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  writeFileAtomicallyOnSameVolume, ensureTreeDirectory, createFileSystemError,
  runFileSystemMutationWithSafetyCheck, inspectTreePath, isCaseTemp,
  isPathWithin, isSafeId, isSafeRelativePath, isSha256, isWriteTemp, readFileStatusOrNullWhenMissing, makeCaseTemp, makeWriteTemp,
  pathKey, readRegularFile, readTreeFile, registerCaseReservation, renameCaseAware, requirePhysicalDirectory, resolveRealPathFromNearestExistingPath, sha256, syncDirectory,
  runGuardedFileMutation, windows, writeAll,
} from './safe_file_system_operation.mjs';
import { hashProjectRoot as getProjectRootHash } from './workspace_isolation.mjs';

// Các trạng thái và hành động này được ghi vào journal.jsonl v1 nên phải giữ nguyên tên trên đĩa.
const INTEGRATION_ACTIONS = new Set(['APPLY_WRITE', 'APPLY_DELETE', 'APPLY_CASE_RENAME']);
const TERMINAL_ROLLBACK_STATUSES = new Set(['ROLLED_BACK', 'NOT_APPLIED', 'SKIPPED_OWNER_MODIFIED']);
const EMPTY_FILE_STATE = Object.freeze({ path: null, rawSha256: null });
/** Lấy thư mục cha theo dấu `/` mà manifest lưu cho mọi hệ điều hành. */
const getRelativeDirectoryName = (relativePath) => filePath.posix.dirname(relativePath);
/** Tạo đường dẫn tệp tạm cùng thư mục với tệp đang được xử lý. */
const getSiblingRelativePath = (relativePath, siblingName) =>
  filePath.posix.join(getRelativeDirectoryName(relativePath), siblingName);
/** Lấy tên tệp cuối cùng trong một đường dẫn manifest. */
const getRelativeBaseName = (relativePath) => filePath.posix.basename(relativePath);
/** Chỉ nhận số thứ tự bước nguyên dương để tạo tên preimage. */
const isValidStepIndex = (stepIndex) => Number.isSafeInteger(stepIndex) && stepIndex > 0;
/** Dựng lỗi duy nhất dùng khi WAL không khớp định dạng đã phát hành. */
const createInvalidRollbackJournalError = () => createFileSystemError('ERR_ROLLBACK_JOURNAL_INVALID');
/** Giữ nguyên quy ước `preimages/<step>.bin` của journal.jsonl v1. */
const getPreimageRelativePath = (stepIndex) => 'preimages/' + stepIndex + '.bin';
/** Tạo đúng chuỗi marker mà Harness đặt trong tên tạm khi đổi hoa/thường. */
const createCaseReservationBytes = (caseReservationToken) =>
  Buffer.from('__AH_CASE_RESERVE_V1__:' + caseReservationToken + '\r\n', 'utf8');
/** Tạo bản ghi WAL cho mốc đổi tên đầu tiên mà parser cũ đã biết. */
const createCaseStageRecord = ({ stepIndex, caseTempPath }, phase) =>
  ({ type: 'CASE_STAGE1', stepIndex, phase, caseTempPath });
/** Kiểm tra byte tệp tạm có phải phần đầu của preimage đã lưu không. */
const hasExpectedBytePrefix = (candidateBytes, expectedPreimageBytes) =>
  candidateBytes.length <= expectedPreimageBytes.length &&
  expectedPreimageBytes.subarray(0, candidateBytes.length).equals(candidateBytes);

/**
 * Trả đúng hai trường trạng thái đã dùng trong kế hoạch và nhật ký hoàn tác.
 * @param fileVersion Trạng thái có đường dẫn và SHA-256 byte gốc.
 * @returns Bản sao giữ nguyên đúng hai trường `path` và `rawSha256`.
 */
export function stateOf(fileVersion) {
  return { path: fileVersion.path, rawSha256: fileVersion.rawSha256 };
}

/**
 * So sánh đường dẫn và SHA-256 byte gốc của hai trạng thái tệp.
 * @param firstFileState Trạng thái thứ nhất.
 * @param secondFileState Trạng thái cần đối chiếu.
 * @returns `true` khi cả đường dẫn và nội dung byte đều bằng nhau.
 */
export function sameState(firstFileState, secondFileState) {
  return firstFileState.path === secondFileState.path &&
    firstFileState.rawSha256 === secondFileState.rawSha256;
}

/**
 * Đọc tệp trong luồng đổi tên chỉ khác chữ hoa/thường và tính hash từ byte thực tế.
 * @param treeRootDirectory Gốc cây đang chứa tệp.
 * @param relativePath Đường dẫn tệp bên trong cây.
 * @returns Tham chiếu tệp; nếu là file thì kèm byte và SHA-256 byte gốc.
 */
function readCaseFile(treeRootDirectory, relativePath) {
  const fileVersion = inspectTreePath(treeRootDirectory, relativePath);
  if (fileVersion.kind !== 'file') return { ref: fileVersion };
  const fileBytes = readRegularFile(fileVersion.target, fileVersion.stat);
  return { ref: { ...fileVersion, rawSha256: sha256(fileBytes) }, bytes: fileBytes };
}

/**
 * Lấy danh tính thiết bị và tệp trước đổi tên để xác nhận vẫn thao tác đúng tệp ban đầu.
 * @param treeRootDirectory Gốc cây chứa tệp.
 * @param expectedFileState Đường dẫn và hash cần còn nguyên trước khi đổi tên.
 * @returns `dev` và `ino` dưới dạng chuỗi để ghi vào WAL.
 * @throws ERR_MAIN_CHANGED_SINCE_PLAN nếu tệp đã đổi sau khi lập kế hoạch.
 */
function readCaseSourceIdentity(treeRootDirectory, expectedFileState) {
  const { ref: fileVersion } = readCaseFile(treeRootDirectory, expectedFileState.path);
  if (fileVersion.kind !== 'file' || !sameState(fileVersion, expectedFileState)) {
    throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: expectedFileState.path });
  }
  // dev là số thiết bị của Node.js; ino là số nhận dạng tệp trong thiết bị đó.
  // Chuyển cả hai sang chuỗi vì journal.jsonl ghi chúng dưới dạng văn bản ổn định.
  return { dev: String(fileVersion.stat.dev), ino: String(fileVersion.stat.ino) };
}

/**
 * Kiểm tra Node.js vẫn nhìn thấy đúng thiết bị và số nhận dạng của tệp đã ghi trong WAL.
 * @param fileVersion Trạng thái tệp vừa đọc từ hệ điều hành.
 * @param expectedIdentity Cặp `dev`/`ino` đã lưu trước thao tác đổi tên.
 * @returns `true` khi cùng thiết bị và cùng tệp.
 */
function matchesCaseSource(fileVersion, expectedIdentity) {
  return fileVersion.kind === 'file' && String(fileVersion.stat.dev) === expectedIdentity.dev &&
    String(fileVersion.stat.ino) === expectedIdentity.ino;
}

/**
 * Dừng đổi tên nếu đường dẫn hiện tại không còn chứa đúng tệp đã ghi nhận.
 * @param treeRootDirectory Gốc cây đang được cập nhật.
 * @param relativePath Đường dẫn hiện tại của tệp.
 * @param expectedIdentity `dev`/`ino` đã lưu trong WAL.
 * @throws ERR_FS_UNSAFE_PATH nếu tên hoặc danh tính tệp đã thay đổi.
 */
function verifyCaseSourceIdentity(treeRootDirectory, relativePath, expectedIdentity) {
  const fileVersion = inspectTreePath(treeRootDirectory, relativePath);
  if (fileVersion.path !== relativePath || !matchesCaseSource(fileVersion, expectedIdentity)) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: relativePath });
  }
}

/** Kiểm tra một trạng thái có đúng dạng hai trường `path` và `rawSha256` trong WAL không. */
function isValidFileState(fileState) {
  return fileState && (fileState.path === null ? fileState.rawSha256 === null :
    isSafeRelativePath(fileState.path) && isSha256(fileState.rawSha256));
}

/** Kiểm tra dev/ino đã lưu dưới dạng số thập phân và hash của đúng tệp nguồn. */
function isValidFileIdentity(fileIdentity, expectedSha256) {
  return typeof fileIdentity?.dev === 'string' && /^(?:0|[1-9][0-9]*)$/.test(fileIdentity.dev) &&
    typeof fileIdentity?.ino === 'string' && /^(?:0|[1-9][0-9]*)$/.test(fileIdentity.ino) &&
    fileIdentity.sha256 === expectedSha256 &&
    (expectedSha256 === null || isSha256(fileIdentity.sha256));
}

/**
 * Chấp nhận tên tệp tạm chỉ khi nó nằm cạnh đích và khớp bộ tạo tên tương ứng.
 * @param temporaryRelativePath Đường dẫn tạm trong cây dự án.
 * @param targetRelativePath Đường dẫn đích của thao tác.
 * @param acceptsTemporaryName Hàm kiểm tra tiền tố tên tệp tạm đúng loại.
 * @returns `true` khi đường dẫn an toàn, khác đích và ở cùng thư mục với đích.
 */
function isValidTemporaryPath(temporaryRelativePath, targetRelativePath, acceptsTemporaryName) {
  return isSafeRelativePath(temporaryRelativePath) &&
    pathKey(temporaryRelativePath) !== pathKey(targetRelativePath) &&
    getRelativeDirectoryName(temporaryRelativePath) === getRelativeDirectoryName(targetRelativePath) &&
    acceptsTemporaryName(getRelativeBaseName(temporaryRelativePath));
}

/**
 * Ném `ERR_MAIN_CHANGED_SINCE_PLAN` nếu cây chính đã lệch đường dẫn hoặc nội dung dự kiến.
 * @param treeRootDirectory Gốc vật lý của cây chính.
 * @param relativePath Đường dẫn dự án đang được kiểm tra.
 * @param expectedFileState Đường dẫn và SHA-256 cần còn nguyên.
 * @param [caseTemporaryRelativePath] Đường dẫn tạm được phép xuất hiện trong lúc đổi hoa/thường.
 * @throws ERR_MAIN_CHANGED_SINCE_PLAN nếu tệp đổi hoặc một đường dẫn phụ chiếm chỗ.
 */
export function requireMainState(treeRootDirectory, relativePath, expectedFileState, caseTemporaryRelativePath = null) {
  const actualFile = readTreeFile(treeRootDirectory, expectedFileState.path ?? relativePath);
  const hasExpectedFileState = actualFile.ref.kind !== 'unsafe' && sameState(actualFile.ref, expectedFileState);
  const otherExpectedPaths = new Set([relativePath, caseTemporaryRelativePath]
    .filter((candidatePath) => candidatePath && pathKey(candidatePath) !== pathKey(expectedFileState.path)));
  if (!hasExpectedFileState ||
    [...otherExpectedPaths].some((candidatePath) => inspectTreePath(treeRootDirectory, candidatePath).kind !== 'absent')) {
    throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: relativePath });
  }
}

/**
 * Kiểm tra vị trí thư mục nhật ký và trả về các đường dẫn vật lý của lượt tích hợp.
 * @param options.dataDir Thư mục dữ liệu Harness.
 * @param options.projectHash Mã băm của dự án.
 * @param options.runId ID lượt tích hợp.
 * @param options.mainDir Cây chính cần bảo vệ.
 * @param rootErrorCode Mã lỗi cần giữ theo thao tác gọi hàm.
 * @returns Các đường dẫn `main`, `data`, `relative`, `directory` và `journalPath` như hợp đồng nội bộ hiện có.
 * @throws ERR_INVALID_ARG_VALUE nếu tham số không hợp lệ; hoặc `rootErrorCode` nếu gốc không khớp.
 */
function resolveIntegrationRunLocation({
  dataDir,
  projectHash,
  runId,
  mainDir: mainDirectory,
}, rootErrorCode) {
  if (!isSafeId(runId) || !isSha256(projectHash) || typeof dataDir !== 'string' || !filePath.isAbsolute(dataDir) ||
    typeof mainDirectory !== 'string' || !filePath.isAbsolute(mainDirectory)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  let physicalMainDirectory;
  try {
    physicalMainDirectory = requirePhysicalDirectory(mainDirectory);
  } catch (cause) {
    throw createFileSystemError(rootErrorCode, { mainDir: mainDirectory }, cause);
  }
  if (getProjectRootHash(physicalMainDirectory) !== projectHash) {
    throw createFileSystemError(rootErrorCode, { mainDir: mainDirectory });
  }
  const physicalDataDirectory = resolveRealPathFromNearestExistingPath(dataDir);
  const relativeRunDirectory = 'projects/' + projectHash + '/rollback/' + runId;
  const runDirectory = filePath.join(physicalDataDirectory, relativeRunDirectory);
  const physicalRunDirectory = resolveRealPathFromNearestExistingPath(runDirectory);
  if (isPathWithin(physicalMainDirectory, runDirectory) ||
    isPathWithin(physicalMainDirectory, physicalRunDirectory) ||
    isPathWithin(physicalRunDirectory, physicalMainDirectory)) {
    throw createFileSystemError(rootErrorCode, { mainDir: mainDirectory });
  }
  return {
    main: physicalMainDirectory,
    data: physicalDataDirectory,
    relative: relativeRunDirectory,
    directory: runDirectory,
    journalPath: filePath.join(runDirectory, 'journal.jsonl'),
  };
}

/**
 * Tạo file preimage mới độc quyền, đẩy byte xuống đĩa rồi đồng bộ thư mục chứa nó.
 * @param filePathName Đường dẫn file mới.
 * @param fileBytes Byte cần giữ lại để hoàn tác.
 */
function createDurableFile(filePathName, fileBytes) {
  // 0o600 chỉ cấp quyền đọc/ghi cho tài khoản Harness trên hệ thống hỗ trợ quyền POSIX.
  const fileDescriptor = fileSystem.openSync(filePathName, 'wx', 0o600);
  try {
    writeAll(fileDescriptor, fileBytes);
    fileSystem.fsyncSync(fileDescriptor);
  } finally {
    fileSystem.closeSync(fileDescriptor);
  }
  syncDirectory(filePath.dirname(filePathName));
}

/**
 * Thêm đúng một dòng JSON vào WAL rồi đồng bộ xuống đĩa trước khi bên gọi sửa cây.
 * @param journalFileDescriptor Mã mở file do Node.js trả khi mở journal.jsonl.
 * @param journalRecord Bản ghi cần nối vào cuối nhật ký.
 */
function appendJournalRecord(journalFileDescriptor, journalRecord) {
  writeAll(journalFileDescriptor, Buffer.from(JSON.stringify(journalRecord) + '\n'));
  // Ghi bền vững mốc trước khi bên gọi bắt đầu thao tác mà mốc đó mô tả.
  fileSystem.fsyncSync(journalFileDescriptor);
}

/**
 * Mở nhật ký mới cho một lượt tích hợp.
 * @param options Gồm thư mục dữ liệu, cây chính, mã dự án và ID lượt tích hợp.
 * @param options.guardedFileMutation Chọn giao thức Win32 guarded M4.
 * @param options.guardedRunOrder Thứ tự tăng dần đã cấp dưới khóa project writer cho WAL guarded.
 * @returns Đường dẫn nhật ký và các hàm thêm mốc, lưu bản tệp trước khi sửa, đóng tệp.
 * @throws ERR_INTEGRATION_RUN_EXISTS nếu thư mục lượt chạy đã có dữ liệu.
 */
export function openIntegrationJournal(options) {
  const { projectHash, runId, guardedFileMutation = false, guardedRunOrder } = options;
  // Chỉ WAL guarded M4 nhận thứ tự dương; không để chế độ legacy ghi nhầm trường này.
  if (typeof guardedFileMutation !== 'boolean' ||
    (guardedFileMutation && (!Number.isSafeInteger(guardedRunOrder) || guardedRunOrder < 1)) ||
    (!guardedFileMutation && guardedRunOrder !== undefined)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const {
    main: mainDirectory,
    data: dataDirectory,
    relative: relativeRunDirectory,
    directory: runDirectory,
    journalPath,
  } =
    resolveIntegrationRunLocation(options, 'ERR_INTEGRATION_PLAN_INVALID');
  if (readFileStatusOrNullWhenMissing(runDirectory)) {
    throw createFileSystemError('ERR_INTEGRATION_RUN_EXISTS', { runId, journalPath });
  }
  requirePhysicalDirectory(dataDirectory);
  ensureTreeDirectory(dataDirectory, getRelativeDirectoryName(relativeRunDirectory));
  try {
    fileSystem.mkdirSync(runDirectory);
  } catch (cause) {
    // EEXIST là mã Node.js cho biết thư mục lượt đã xuất hiện giữa lần kiểm tra và mkdirSync.
    if (cause.code === 'EEXIST') {
      throw createFileSystemError('ERR_INTEGRATION_RUN_EXISTS', { runId, journalPath }, cause);
    }
    throw cause;
  }
  syncDirectory(filePath.dirname(runDirectory));
  const preimageDirectory = filePath.join(runDirectory, 'preimages');
  fileSystem.mkdirSync(preimageDirectory);
  syncDirectory(runDirectory);
  // 0o600 giới hạn quyền đọc và ghi nhật ký ở tài khoản đang chạy Harness.
  let journalFileDescriptor = fileSystem.openSync(journalPath, 'ax', 0o600);
  let unregisterCaseReservation;
  /** Hủy đăng ký giữ chỗ và đóng descriptor một lần; gọi lại sau đó không làm gì. */
  const close = () => {
    if (journalFileDescriptor === null) return;
    unregisterCaseReservation?.();
    const descriptorToClose = journalFileDescriptor;
    journalFileDescriptor = null;
    fileSystem.closeSync(descriptorToClose);
  };
  /** Thêm mốc thường hoặc ghi mốc giữ chỗ trước khi đổi tên chỉ khác chữ hoa/thường. */
  const append = (record) => {
    if (record.type === 'PREPARING') {
      unregisterCaseReservation?.();
      unregisterCaseReservation = undefined;
      if (record.caseTempPath != null) {
        const caseReservationToken = randomUUID();
        const caseSourceIdentity = readCaseSourceIdentity(mainDirectory, record.before);
        appendJournalRecord(journalFileDescriptor, { ...record, caseReserveToken: caseReservationToken, caseSourceIdentity });
        let hasRecordedFirstCaseRenameStage = false;
        // Bên áp kế hoạch tạo đúng tên tệp giữ chỗ đã ghi trong PREPARING.
        // Chỉ ghi CASE_STAGE1 một lần dù thao tác hệ thống thử lại bước đổi tên.
        unregisterCaseReservation = registerCaseReservation(
          filePath.join(mainDirectory, record.caseTempPath),
          createCaseReservationBytes(caseReservationToken),
          () => {
            verifyCaseSourceIdentity(mainDirectory, record.before.path, caseSourceIdentity);
            if (!hasRecordedFirstCaseRenameStage) {
              appendJournalRecord(journalFileDescriptor, createCaseStageRecord(record, 'apply'));
              hasRecordedFirstCaseRenameStage = true;
              verifyCaseSourceIdentity(mainDirectory, record.before.path, caseSourceIdentity);
            }
          });
        return;
      }
    }
    appendJournalRecord(journalFileDescriptor, record);
  };
  try {
    // WAL M4 lưu thứ tự đã cấp dưới khóa project; journal legacy giữ header cũ.
    append({ type: 'BEGIN', version: 1, projectHash, runId, mainDir: mainDirectory,
      ...(guardedFileMutation ? { guardedRunOrder } : {}) });
    syncDirectory(runDirectory);
  } catch (error) {
    close();
    throw error;
  }
  return {
    journalPath, append, close,
    /** Lưu byte gốc dưới `preimages/<step>.bin` trước khi Harness thay tệp tương ứng. */
    storePreimage(stepIndex, bytes) {
      if (!isValidStepIndex(stepIndex) || !Buffer.isBuffer(bytes) || journalFileDescriptor === null) {
        throw createFileSystemError('ERR_INVALID_ARG_VALUE');
      }
      const preimageRelativePath = getPreimageRelativePath(stepIndex);
      requirePhysicalDirectory(preimageDirectory);
      createDurableFile(filePath.join(runDirectory, preimageRelativePath), bytes);
      return preimageRelativePath;
    },
  };
}

/** Liệt kê các vị trí trung gian mà một lần đổi tên hoa/thường có thể để lại khi bị ngắt. */
function getCaseRenameIntermediateStates(sourceFileState, targetFileState, caseTemporaryRelativePath) {
  if (caseTemporaryRelativePath === null) return [];
  const intermediateStates = [{ path: caseTemporaryRelativePath, rawSha256: sourceFileState.rawSha256 }];
  if (sourceFileState.rawSha256 !== targetFileState.rawSha256) {
    intermediateStates.push({ path: targetFileState.path, rawSha256: sourceFileState.rawSha256 });
  }
  return intermediateStates;
}

/** So sánh lần lượt các trạng thái trung gian theo đúng thứ tự đã ghi trong WAL. */
function haveEqualFileStates(actualStates, expectedStates) {
  return Array.isArray(actualStates) && actualStates.length === expectedStates.length &&
    actualStates.every((fileState, stateIndex) =>
      isValidFileState(fileState) && sameState(fileState, expectedStates[stateIndex]));
}

/** Kiểm tra toàn bộ trường PREPARING để parser chỉ tiếp nhận các thao tác mà Harness tạo được. */
function validatePreparing(record, fileMutationProtocol = null) {
  const { stepIndex, path: relativePath, action, before, intended, existed, preimagePath, preimageSha256, preimageMode,
    writeTempPath, caseTempPath, intermediate } = record;
  const guardedPlan = record.guardedFileMutation;
  if (!INTEGRATION_ACTIONS.has(action) || !isValidFileState(before) || !isValidFileState(intended) ||
    existed !== (before.path !== null)) throw createInvalidRollbackJournalError();
  if (existed) {
    const isValidPreimageMode = windows
      ? preimageMode === null
      : Number.isInteger(preimageMode) && preimageMode >= 0 && preimageMode <= 0o7777;
    if (preimagePath !== getPreimageRelativePath(stepIndex) || preimageSha256 !== before.rawSha256 ||
      !isValidPreimageMode) throw createInvalidRollbackJournalError();
  } else if ([preimageMode, preimagePath, preimageSha256].some((value) => value !== null)) {
    throw createInvalidRollbackJournalError();
  }
  const isCaseRename = action === 'APPLY_CASE_RENAME';
  const isDeletion = action === 'APPLY_DELETE';
  if (isDeletion ? intended.path !== null || before.path !== relativePath : intended.path !== relativePath) {
    throw createInvalidRollbackJournalError();
  }
  if (isCaseRename) {
    if (!windows || !existed || before.path === relativePath || pathKey(before.path) !== pathKey(relativePath) ||
      getRelativeDirectoryName(before.path) !== getRelativeDirectoryName(relativePath) ||
      !isValidTemporaryPath(caseTempPath, before.path,
        (temporaryName) => isCaseTemp(temporaryName) &&
          temporaryName.startsWith(getRelativeBaseName(before.path) + '.__ah_case_tmp__'))) {
      throw createInvalidRollbackJournalError();
    }
  } else if (caseTempPath !== null || (existed && before.path !== relativePath)) {
    throw createInvalidRollbackJournalError();
  }
  const needsWrite = !isDeletion && (!isCaseRename || before.rawSha256 !== intended.rawSha256);
  if (needsWrite
    ? !isValidTemporaryPath(writeTempPath, relativePath, isWriteTemp)
    : writeTempPath !== null) throw createInvalidRollbackJournalError();
  if (fileMutationProtocol === 'm4-file-v1') {
    if (guardedPlan?.version !== 1 || guardedPlan.protocol !== fileMutationProtocol ||
      guardedPlan.stagePath !== writeTempPath ||
      (existed
        ? !isValidFileIdentity(guardedPlan.beforeIdentity, before.rawSha256)
        : guardedPlan.beforeIdentity !== null)) {
      throw createInvalidRollbackJournalError();
    }
    if (action === 'APPLY_CASE_RENAME') {
      if (guardedPlan.retiredPath !== caseTempPath) throw createInvalidRollbackJournalError();
    } else if (existed
      ? !isValidTemporaryPath(guardedPlan.retiredPath, relativePath, isWriteTemp) ||
        (writeTempPath !== null && pathKey(guardedPlan.retiredPath) === pathKey(writeTempPath))
      : guardedPlan.retiredPath !== null) {
      throw createInvalidRollbackJournalError();
    }
    const guardedIntermediateStates = action === 'APPLY_CASE_RENAME'
      ? [{ path: caseTempPath, rawSha256: before.rawSha256 }]
      : [];
    if (!haveEqualFileStates(intermediate, guardedIntermediateStates)) {
      throw createInvalidRollbackJournalError();
    }
  } else if (guardedPlan !== undefined ||
    !haveEqualFileStates(intermediate, getCaseRenameIntermediateStates(before, intended, caseTempPath))) {
    throw createInvalidRollbackJournalError();
  }
}

/**
 * Đọc các dòng JSON hoàn chỉnh và bỏ phần cuối có thể bị cắt khi tiến trình đang ghi thì bị dừng.
 * @param journalBytes Toàn bộ byte đã đọc từ `journal.jsonl`.
 * @returns `end` là độ dài phần có thể giữ lại; `records` giữ đúng thứ tự các dòng đã phân tích.
 * @throws ERR_ROLLBACK_JOURNAL_INVALID nếu không có dòng hoàn chỉnh hoặc UTF-8/JSON không hợp lệ.
 */
function parseLines(journalBytes) {
  // Dòng cuối chưa có dấu xuống dòng có thể do tiến trình bị ngắt giữa lần ghi. Chỉ đọc các dòng đã kết thúc.
  const completeJournalByteLength = journalBytes.lastIndexOf(10) + 1;
  if (completeJournalByteLength === 0) throw createInvalidRollbackJournalError();
  const completeJournalText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(journalBytes.subarray(0, completeJournalByteLength - 1));
  return { end: completeJournalByteLength, records: completeJournalText.split('\n').map(JSON.parse) };
}

/** Kiểm tra trạng thái nguồn và các đường dẫn tạm trong một mốc ROLLBACK_PREPARING. */
function validateRollbackPreparing(record, rollbackStep) {
  const integrationStep = rollbackStep.preparing;
  const {
    from: rollbackSourceState,
    writeTempPath,
    caseTempPath,
    intermediate,
  } = record;
  const originalFileState = integrationStep.before;
  let allowedSourceStates;
  if (rollbackStep.late) {
    allowedSourceStates = rollbackStep.late.caseState ? [rollbackStep.late.caseState] : [];
  } else if (rollbackStep.applied) {
    allowedSourceStates = [integrationStep.intended];
  } else {
    allowedSourceStates = [integrationStep.intended, ...integrationStep.intermediate];
  }
  if (!rollbackStep.applied && !rollbackStep.late && integrationStep.action === 'APPLY_CASE_RENAME') {
    allowedSourceStates.push(originalFileState);
  }
  if (!isValidFileState(rollbackSourceState) ||
    !allowedSourceStates.some((candidateState) => sameState(candidateState, rollbackSourceState))) {
    throw createInvalidRollbackJournalError();
  }
  const isCaseRename = rollbackSourceState.path !== null && originalFileState.path !== null &&
    rollbackSourceState.path !== originalFileState.path &&
    pathKey(rollbackSourceState.path) === pathKey(originalFileState.path);
  if (isCaseRename
    ? !isValidTemporaryPath(caseTempPath, originalFileState.path,
      (temporaryName) => isCaseTemp(temporaryName) &&
        temporaryName.startsWith(getRelativeBaseName(rollbackSourceState.path) + '.__ah_case_tmp__'))
    : caseTempPath !== null) {
    throw createInvalidRollbackJournalError();
  }
  const needsWrite = originalFileState.path !== null &&
    rollbackSourceState.rawSha256 !== originalFileState.rawSha256;
  if (needsWrite
    ? !isValidTemporaryPath(writeTempPath, originalFileState.path, isWriteTemp)
    : writeTempPath !== null) {
    throw createInvalidRollbackJournalError();
  }
  if (!haveEqualFileStates(intermediate,
    getCaseRenameIntermediateStates(rollbackSourceState, originalFileState, caseTempPath))) {
    throw createInvalidRollbackJournalError();
  }
}

/** Trả chuỗi thư mục cha theo thứ tự từ gốc ra ngoài để WAL cố định phạm vi vật lý. */
function getGuardedRollbackParentPaths(relativePath) {
  const parentPaths = [];
  for (let parentPath = getRelativeDirectoryName(relativePath);
    parentPath !== '.';
    parentPath = getRelativeDirectoryName(parentPath)) {
    // Ghi từ cấp gần gốc đến cấp gần tệp để lần chạy lại kiểm đúng cùng chuỗi thư mục.
    parentPaths.unshift(parentPath);
  }
  return parentPaths;
}

/** Kiểm tra WAL ghi đủ dev/ino cho thư mục gốc và từng thư mục cha an toàn. */
function isValidGuardedRollbackDirectoryIdentity(identity) {
  return typeof identity?.dev === 'string' && /^(?:0|[1-9][0-9]*)$/.test(identity.dev) &&
    typeof identity?.ino === 'string' && /^(?:0|[1-9][0-9]*)$/.test(identity.ino);
}

/** Lấy danh tính publish đã lưu khi bước tích hợp đưa đúng bản mới vào cây chính. */
function getGuardedAppliedFileIdentity(rollbackStep) {
  const publishRecord = rollbackStep.guardedMutations?.findLast(({ operation }) => operation === 'publish');
  return publishRecord
    ? { dev: publishRecord.dev, ino: publishRecord.ino, sha256: publishRecord.sha256 }
    : null;
}

/** Xác nhận mọi retire/publish mà WAL v1 yêu cầu đã có mốc hoàn tất trước rollback. */
function isGuardedApplyMutationSetComplete(rollbackStep) {
  const preparingRecord = rollbackStep.preparing;
  const mutations = rollbackStep.guardedMutations ?? [];
  const hasCompletedOperation = (operation) => mutations.some((record) => record.operation === operation);
  if (!preparingRecord?.guardedFileMutation) return false;
  if (preparingRecord.intended.path === null) return hasCompletedOperation('retire');
  return hasCompletedOperation('publish') &&
    (!preparingRecord.existed || hasCompletedOperation('retire'));
}

/** Kiểm tra kế hoạch rollback guarded khớp hoàn toàn với PREPARING và các mốc apply đã lưu. */
function validateGuardedRollbackPreparing(record, rollbackStep) {
  if (!record || !rollbackStep?.preparing || !record.guardedFileMutation ||
    typeof record.guardedFileMutation !== 'object') throw createInvalidRollbackJournalError();
  const integrationPreparingRecord = rollbackStep.preparing;
  const guardedPlan = record.guardedFileMutation;
  const currentIdentity = getGuardedAppliedFileIdentity(rollbackStep);
  const beforeIdentity = integrationPreparingRecord.guardedFileMutation.beforeIdentity;
  const parentAnchorPath = integrationPreparingRecord.before.path ?? integrationPreparingRecord.intended.path;
  const expectedParentPaths = getGuardedRollbackParentPaths(parentAnchorPath);
  const hasValidParentDirectories = Array.isArray(guardedPlan.parentDirectories) &&
    guardedPlan.parentDirectories.length === expectedParentPaths.length &&
    guardedPlan.parentDirectories.every((directoryRecord, directoryIndex) =>
      Object.keys(directoryRecord).length === 3 &&
      directoryRecord.path === expectedParentPaths[directoryIndex] &&
      isValidGuardedRollbackDirectoryIdentity(directoryRecord));
  const hasValidStagePath = integrationPreparingRecord.before.path === null
    ? guardedPlan.stagePath === null
    : isValidTemporaryPath(guardedPlan.stagePath, integrationPreparingRecord.before.path, isWriteTemp);
  const hasValidRetiredPath = currentIdentity === null
    ? guardedPlan.retiredPath === null
    : isValidTemporaryPath(guardedPlan.retiredPath, integrationPreparingRecord.intended.path, isWriteTemp);

  if (!isGuardedApplyMutationSetComplete(rollbackStep) ||
    Object.keys(record).length !== 9 || record.version !== 1 ||
    !sameState(record.from, integrationPreparingRecord.intended) ||
    !sameState(record.before, integrationPreparingRecord.before) ||
    record.preimagePath !== integrationPreparingRecord.preimagePath ||
    record.preimageSha256 !== integrationPreparingRecord.preimageSha256 ||
    Object.keys(guardedPlan).length !== 10 || guardedPlan.version !== 1 ||
    guardedPlan.protocol !== 'm4-file-v1' ||
    !isDeepStrictEqual(guardedPlan.currentIdentity, currentIdentity) ||
    !isDeepStrictEqual(guardedPlan.beforeIdentity, beforeIdentity) ||
    guardedPlan.preimagePath !== integrationPreparingRecord.preimagePath ||
    guardedPlan.preimageSha256 !== integrationPreparingRecord.preimageSha256 ||
    !isValidGuardedRollbackDirectoryIdentity(guardedPlan.rootIdentity) ||
    !hasValidParentDirectories || !hasValidStagePath || !hasValidRetiredPath ||
    (guardedPlan.stagePath !== null && guardedPlan.retiredPath !== null &&
      pathKey(guardedPlan.stagePath) === pathKey(guardedPlan.retiredPath)) ||
    (integrationPreparingRecord.before.path === null
      ? guardedPlan.beforeIdentity !== null || guardedPlan.preimagePath !== null ||
        guardedPlan.preimageSha256 !== null
      : !isValidFileIdentity(guardedPlan.beforeIdentity, integrationPreparingRecord.before.rawSha256) ||
        !isSafeRelativePath(guardedPlan.preimagePath) || !isSha256(guardedPlan.preimageSha256)) ||
    (integrationPreparingRecord.intended.path === null
      ? guardedPlan.currentIdentity !== null
      : !isValidFileIdentity(guardedPlan.currentIdentity, integrationPreparingRecord.intended.rawSha256))) {
    throw createInvalidRollbackJournalError();
  }
}

/** Tính thao tác guarded kế tiếp chỉ từ kế hoạch rollback và các thao tác đã ghi xong. */
function getNextGuardedRollbackMutation(guardedRollback) {
  const completedOperations = guardedRollback.mutations
    .filter(({ completed }) => completed)
    .map(({ intent }) => intent.operation);
  const plan = guardedRollback.preparing.guardedFileMutation;
  if (plan.currentIdentity && !completedOperations.includes('retire')) {
    return {
      operation: 'retire',
      sourcePath: guardedRollback.preparing.from.path,
      destinationPath: plan.retiredPath,
      expectedFile: plan.currentIdentity,
    };
  }
  if (guardedRollback.preparing.before.path && !completedOperations.includes('publish')) {
    return {
      operation: 'publish',
      sourcePath: plan.stagePath,
      destinationPath: guardedRollback.preparing.before.path,
      expectedFile: guardedRollback.stageReady
        ? { dev: guardedRollback.stageReady.dev, ino: guardedRollback.stageReady.ino,
          sha256: guardedRollback.stageReady.sha256 }
        : null,
    };
  }
  return null;
}

/** Kiểm tra mốc mutation WAL khớp đúng thao tác và danh tính mà kế hoạch đang chờ. */
function isExpectedGuardedRollbackMutation(mutationRecord, guardedRollback) {
  const expectedMutation = getNextGuardedRollbackMutation(guardedRollback);
  return expectedMutation !== null && mutationRecord.operation === expectedMutation.operation &&
    mutationRecord.sourcePath === expectedMutation.sourcePath &&
    mutationRecord.destinationPath === expectedMutation.destinationPath &&
    mutationRecord.dev === expectedMutation.expectedFile?.dev &&
    mutationRecord.ino === expectedMutation.expectedFile?.ino &&
    mutationRecord.sha256 === expectedMutation.expectedFile?.sha256;
}

/**
 * Đọc các bản ghi WAL theo thứ tự và kiểm tra mọi chuyển trạng thái của lượt tích hợp/hoàn tác.
 * @param journalRecords Các dòng sau `BEGIN`, theo đúng thứ tự chúng được ghi.
 * @param runLocation Các đường dẫn `main`, `data`, `relative`, `directory` đã được kiểm tra.
 * @param options.projectHash Mã dự án ghi trong header WAL.
 * @param options.runId ID của lượt tích hợp ghi trong header WAL.
 * @returns Map bước cùng cờ `rolledBack` và `pending` để caller quyết định có cho phép lượt mới không.
 * @throws ERR_ROLLBACK_JOURNAL_INVALID nếu một bản ghi vi phạm thứ tự hoặc dạng WAL v1.
 */
function validateSteps(journalRecords, runLocation, { projectHash, runId }) {
  // Map cho phép tìm lại trạng thái của từng bước theo stepIndex khi parser đọc mốc kế tiếp.
  const stepsByIndex = new Map();
  // Các Set ngăn WAL v1 lặp đường dẫn, thư mục mới tạo hoặc token giữ chỗ.
  const seenRelativePathKeys = new Set();
  const seenCreatedDirectoryPathKeys = new Set();
  const seenCaseReservationTokens = new Set();
  const fileMutationProtocol = journalRecords[0]?.fileMutationProtocol ?? null;
  if (fileMutationProtocol !== null && fileMutationProtocol !== 'm4-file-v1') {
    throw createInvalidRollbackJournalError();
  }
  /** Kiểm tra marker và danh tính tệp trước khi bộ đọc nhật ký cho phép tiếp tục đổi tên. */
  const validateCaseReservation = ({
    caseTempPath: caseTemporaryRelativePath,
    caseReserveToken: caseReservationToken,
    caseSourceIdentity,
  }) => {
    if (caseTemporaryRelativePath === null) {
      if (caseReservationToken != null || caseSourceIdentity != null) throw createInvalidRollbackJournalError();
      return;
    }
    // Mỗi bước đổi tên có một token UUID riêng, kèm dev/ino để khớp với đúng tệp đã giữ chỗ.
    if (typeof caseSourceIdentity?.dev !== 'string' || !caseSourceIdentity.dev.length ||
      typeof caseSourceIdentity?.ino !== 'string' || !caseSourceIdentity.ino.length) {
      throw createInvalidRollbackJournalError();
    }
    if (typeof caseReservationToken !== 'string' || caseReservationToken.length !== 36 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(caseReservationToken) ||
      seenCaseReservationTokens.has(caseReservationToken)) {
      throw createInvalidRollbackJournalError();
    }
    seenCaseReservationTokens.add(caseReservationToken);
  };
  let lastStepIndex = 0;
  let plannedStepCount = null;
  let hasCompletedIntegration = false;
  let hasRolledBack = false;
  let isRollingBack = false;
  let lastRollbackStepIndex = Infinity;
  let pendingRollbackStepIndex = null;
  // Đọc đúng thứ tự dòng vì mỗi mốc hoàn tất hoặc còn dở quyết định cách khôi phục sau khi tiến trình bị ngắt.
  for (const [recordIndex, journalRecord] of journalRecords.entries()) {
    const { type, stepIndex, path: relativePath } = journalRecord ?? {};
    if (hasRolledBack) throw createInvalidRollbackJournalError();
    if (type === 'RUN_STARTED') {
      if (recordIndex !== 0 || !Number.isSafeInteger(journalRecord.plannedSteps) || journalRecord.plannedSteps < 0) {
        throw createInvalidRollbackJournalError();
      }
      if (journalRecord.fileMutationProtocol !== undefined &&
        journalRecord.fileMutationProtocol !== 'm4-file-v1') throw createInvalidRollbackJournalError();
      plannedStepCount = journalRecord.plannedSteps;
      continue;
    }
    if (type === 'RUN_COMPLETED') {
      const lastJournalStep = stepsByIndex.get(lastStepIndex);
      if (plannedStepCount === null || hasCompletedIntegration || isRollingBack ||
        lastStepIndex !== plannedStepCount ||
        (lastJournalStep && !lastJournalStep.applied && !lastJournalStep.late)) {
        throw createInvalidRollbackJournalError();
      }
      hasCompletedIntegration = true;
      continue;
    }
    if (type === 'RUN_ROLLED_BACK') {
      if ([...stepsByIndex.values()].some((rollbackStep) => rollbackStep.preparing && !rollbackStep.status)) {
        throw createInvalidRollbackJournalError();
      }
      hasRolledBack = true;
      continue;
    }
    if (!isValidStepIndex(stepIndex)) throw createInvalidRollbackJournalError();
    let rollbackStep = stepsByIndex.get(stepIndex);
    if (type === 'CASE_STAGE1') {
      // CASE_STAGE1 chỉ hợp lệ sau PREPARING và đúng pha apply hoặc rollback của cùng bước.
      if (!rollbackStep?.preparing || rollbackStep.status || Object.keys(journalRecord).length !== 4) {
        throw createInvalidRollbackJournalError();
      }
      if (journalRecord.phase === 'apply') {
        if (hasCompletedIntegration || isRollingBack || stepIndex !== lastStepIndex || rollbackStep.applied ||
          rollbackStep.late || rollbackStep.applyStage1 || rollbackStep.preparing.caseTempPath === null ||
          journalRecord.caseTempPath !== rollbackStep.preparing.caseTempPath) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.applyStage1 = true;
      } else if (journalRecord.phase === 'rollback') {
        if (pendingRollbackStepIndex !== stepIndex || !rollbackStep.rollback || rollbackStep.rollbackStage1 ||
          rollbackStep.rollback.caseTempPath === null ||
          journalRecord.caseTempPath !== rollbackStep.rollback.caseTempPath) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.rollbackStage1 = true;
      } else {
        throw createInvalidRollbackJournalError();
      }
      continue;
    }
    if (!isSafeRelativePath(relativePath)) throw createInvalidRollbackJournalError();
    if (type === 'PREPARING' || (type === 'CONFLICT_LATE_DRIFT' && !rollbackStep)) {
      const previousStep = stepsByIndex.get(lastStepIndex);
      if (hasCompletedIntegration || isRollingBack || rollbackStep || stepIndex <= lastStepIndex ||
        seenRelativePathKeys.has(pathKey(relativePath)) ||
        (previousStep && !previousStep.applied && !previousStep.late) ||
        (plannedStepCount !== null && (stepIndex !== lastStepIndex + 1 || stepIndex > plannedStepCount))) {
        throw createInvalidRollbackJournalError();
      }
      rollbackStep = { directories: [], path: relativePath };
      stepsByIndex.set(stepIndex, rollbackStep);
      seenRelativePathKeys.add(pathKey(relativePath));
      lastStepIndex = stepIndex;
    }
    if (!rollbackStep || rollbackStep.path !== relativePath) {
      if (type !== 'DIR_CREATED' || !rollbackStep) throw createInvalidRollbackJournalError();
    }
    if (type === 'ROLLBACK_TEMP_CREATED') {
      // Mốc này ghi danh tính file tạm do rollback tạo, để crash sau đó không xóa nhầm tệp Owner.
      if (pendingRollbackStepIndex !== stepIndex || !rollbackStep.rollback || rollbackStep.status ||
        rollbackStep.rollbackTemp || Object.keys(journalRecord).length !== 6 ||
        rollbackStep.rollback.writeTempPath === null ||
        journalRecord.writeTempPath !== rollbackStep.rollback.writeTempPath ||
        !['dev', 'ino'].every((identityFieldName) =>
          typeof journalRecord[identityFieldName] === 'string' &&
          /^(?:0|[1-9][0-9]*)$/.test(journalRecord[identityFieldName]))) {
        throw createInvalidRollbackJournalError();
      }
      rollbackStep.rollbackTemp = journalRecord;
      continue;
    }
    if (type === 'GUARDED_ROLLBACK_PREPARING') {
      // Chỉ mở một kế hoạch guarded cho bước cuối đã có đủ mutation apply để biết chính xác tệp nguồn.
      if (fileMutationProtocol !== 'm4-file-v1' || !rollbackStep || !rollbackStep.preparing || rollbackStep.status ||
        rollbackStep.guardedRollback || rollbackStep.rollback ||
        !isGuardedApplyMutationSetComplete(rollbackStep) ||
        pendingRollbackStepIndex !== null || stepIndex >= lastRollbackStepIndex) {
        throw createInvalidRollbackJournalError();
      }
      validateGuardedRollbackPreparing(journalRecord, rollbackStep);
      rollbackStep.guardedRollback = {
        preparing: journalRecord,
        stageCreated: null,
        stageReady: null,
        mutations: [],
        cleanups: [],
      };
      isRollingBack = true;
      pendingRollbackStepIndex = stepIndex;
      continue;
    }
    if (type === 'GUARDED_ROLLBACK_STAGE_CREATED' || type === 'GUARDED_ROLLBACK_STAGE_READY') {
      const guardedRollback = rollbackStep.guardedRollback;
      const isStageReadyRecord = type === 'GUARDED_ROLLBACK_STAGE_READY';
      const expectedFieldCount = isStageReadyRecord ? 8 : 7;
      const expectedIdentity = {
        dev: journalRecord.dev,
        ino: journalRecord.ino,
        sha256: isStageReadyRecord ? journalRecord.sha256 : null,
      };
      if (fileMutationProtocol !== 'm4-file-v1' || pendingRollbackStepIndex !== stepIndex ||
        !guardedRollback || guardedRollback.preparing.guardedFileMutation.stagePath === null ||
        Object.keys(journalRecord).length !== expectedFieldCount || journalRecord.version !== 1 ||
        journalRecord.path !== relativePath ||
        journalRecord.stagePath !== guardedRollback.preparing.guardedFileMutation.stagePath ||
        !isValidFileIdentity(expectedIdentity,
          isStageReadyRecord ? guardedRollback.preparing.guardedFileMutation.preimageSha256 : null) ||
        guardedRollback.mutations.length > 0 || guardedRollback.cleanups.length > 0 ||
        (isStageReadyRecord
          ? !guardedRollback.stageCreated || guardedRollback.stageReady ||
            journalRecord.dev !== guardedRollback.stageCreated.dev ||
            journalRecord.ino !== guardedRollback.stageCreated.ino
          : guardedRollback.stageCreated)) {
        throw createInvalidRollbackJournalError();
      }
      if (isStageReadyRecord) guardedRollback.stageReady = journalRecord;
      else guardedRollback.stageCreated = journalRecord;
      continue;
    }
    if (type === 'GUARDED_ROLLBACK_MUTATION_INTENT') {
      const guardedRollback = rollbackStep.guardedRollback;
      const pendingMutation = guardedRollback?.mutations.find(({ completed }) => !completed);
      const expectedMutation = guardedRollback ? getNextGuardedRollbackMutation(guardedRollback) : null;
      if (fileMutationProtocol !== 'm4-file-v1' || pendingRollbackStepIndex !== stepIndex ||
        !guardedRollback || pendingMutation || !expectedMutation ||
        (guardedRollback.preparing.guardedFileMutation.stagePath !== null && !guardedRollback.stageReady) ||
        Object.keys(journalRecord).length !== 10 || journalRecord.version !== 1 ||
        journalRecord.path !== relativePath || !isSafeRelativePath(journalRecord.sourcePath) ||
        !isSafeRelativePath(journalRecord.destinationPath) ||
        !isValidFileIdentity({ dev: journalRecord.dev, ino: journalRecord.ino, sha256: journalRecord.sha256 },
          expectedMutation.expectedFile?.sha256) ||
        !isExpectedGuardedRollbackMutation(journalRecord, guardedRollback)) {
        throw createInvalidRollbackJournalError();
      }
      guardedRollback.mutations.push({ intent: journalRecord, completed: false });
      continue;
    }
    if (type === 'GUARDED_ROLLBACK_MUTATION_COMPLETED') {
      const guardedRollback = rollbackStep.guardedRollback;
      const pendingMutation = guardedRollback?.mutations.find(({ completed }) => !completed);
      if (fileMutationProtocol !== 'm4-file-v1' || pendingRollbackStepIndex !== stepIndex ||
        !guardedRollback || !pendingMutation || Object.keys(journalRecord).length !== 10 ||
        !isDeepStrictEqual(journalRecord, {
          ...pendingMutation.intent,
          type: 'GUARDED_ROLLBACK_MUTATION_COMPLETED',
        })) {
        throw createInvalidRollbackJournalError();
      }
      pendingMutation.completed = true;
      continue;
    }
    if (type === 'GUARDED_ROLLBACK_CLEANUP_INTENT' || type === 'GUARDED_ROLLBACK_CLEANUP_COMPLETED') {
      const guardedRollback = rollbackStep.guardedRollback;
      const isCleanupCompleted = type === 'GUARDED_ROLLBACK_CLEANUP_COMPLETED';
      const pendingCleanup = guardedRollback?.cleanups.find(({ completed }) => !completed);
      const sourceIdentity = guardedRollback?.preparing.guardedFileMutation.currentIdentity;
      if (fileMutationProtocol !== 'm4-file-v1' || pendingRollbackStepIndex !== stepIndex ||
        !guardedRollback || guardedRollback.preparing.guardedFileMutation.retiredPath === null ||
        guardedRollback.mutations.some(({ completed }) => !completed) ||
        getNextGuardedRollbackMutation(guardedRollback) !== null ||
        Object.keys(journalRecord).length !== 8 || journalRecord.version !== 1 ||
        journalRecord.path !== relativePath ||
        journalRecord.cleanupPath !== guardedRollback.preparing.guardedFileMutation.retiredPath ||
        !sourceIdentity || journalRecord.dev !== sourceIdentity.dev || journalRecord.ino !== sourceIdentity.ino ||
        journalRecord.sha256 !== sourceIdentity.sha256 ||
        (isCleanupCompleted
          ? !pendingCleanup || !isDeepStrictEqual(journalRecord, {
            ...pendingCleanup.intent,
            type: 'GUARDED_ROLLBACK_CLEANUP_COMPLETED',
          })
          : pendingCleanup || guardedRollback.cleanups.length > 0)) {
        throw createInvalidRollbackJournalError();
      }
      if (isCleanupCompleted) pendingCleanup.completed = true;
      else guardedRollback.cleanups.push({ intent: journalRecord, completed: false });
      continue;
    }
    if (type === 'GUARDED_STAGE_CREATED' || type === 'GUARDED_STAGE_READY') {
      const isStageReadyRecord = type === 'GUARDED_STAGE_READY';
      const expectedRecordFieldCount = isStageReadyRecord ? 8 : 7;
      const expectedIdentity = {
        dev: journalRecord.dev,
        ino: journalRecord.ino,
        sha256: isStageReadyRecord ? journalRecord.sha256 : null,
      };
      if (fileMutationProtocol !== 'm4-file-v1' || !rollbackStep.preparing?.guardedFileMutation ||
        hasCompletedIntegration || isRollingBack || stepIndex !== lastStepIndex || rollbackStep.applied ||
        rollbackStep.late || Object.keys(journalRecord).length !== expectedRecordFieldCount ||
        journalRecord.version !== 1 || !isSafeRelativePath(journalRecord.stagePath) ||
        journalRecord.stagePath !== rollbackStep.preparing.guardedFileMutation.stagePath ||
        journalRecord.path !== relativePath || !isValidFileIdentity(expectedIdentity,
          isStageReadyRecord ? rollbackStep.preparing.intended.rawSha256 : null) ||
        (isStageReadyRecord
          ? !rollbackStep.guardedStageCreated || rollbackStep.guardedStageReady ||
            journalRecord.dev !== rollbackStep.guardedStageCreated.dev ||
            journalRecord.ino !== rollbackStep.guardedStageCreated.ino
          : rollbackStep.guardedStageCreated)) {
        throw createInvalidRollbackJournalError();
      }
      if (isStageReadyRecord) rollbackStep.guardedStageReady = journalRecord;
      else rollbackStep.guardedStageCreated = journalRecord;
      continue;
    }
    if (type === 'GUARDED_MUTATION_COMPLETED') {
      const guardedPlan = rollbackStep.preparing?.guardedFileMutation;
      if (fileMutationProtocol !== 'm4-file-v1' || !guardedPlan || hasCompletedIntegration || isRollingBack ||
        stepIndex !== lastStepIndex || rollbackStep.applied || rollbackStep.late ||
        Object.keys(journalRecord).length !== 10 || journalRecord.version !== 1 ||
        journalRecord.path !== relativePath || !isSafeRelativePath(journalRecord.sourcePath) ||
        !isSafeRelativePath(journalRecord.destinationPath) ||
        !isValidFileIdentity({ dev: journalRecord.dev, ino: journalRecord.ino, sha256: journalRecord.sha256 },
          journalRecord.operation === 'retire' ? rollbackStep.preparing.before.rawSha256 :
            rollbackStep.preparing.intended.rawSha256)) {
        throw createInvalidRollbackJournalError();
      }
      rollbackStep.guardedMutations ??= [];
      if (journalRecord.operation === 'retire') {
        if (!rollbackStep.preparing.existed || rollbackStep.guardedMutations.some(({ operation }) => operation === 'retire') ||
          rollbackStep.guardedMutations.some(({ operation }) => operation === 'publish') ||
          journalRecord.sourcePath !== rollbackStep.preparing.before.path ||
          journalRecord.destinationPath !== guardedPlan.retiredPath ||
          journalRecord.dev !== guardedPlan.beforeIdentity.dev ||
          journalRecord.ino !== guardedPlan.beforeIdentity.ino) {
          throw createInvalidRollbackJournalError();
        }
      } else if (journalRecord.operation === 'publish') {
        const isCandidateSource = guardedPlan.stagePath !== null &&
          journalRecord.sourcePath === guardedPlan.stagePath && rollbackStep.guardedStageReady &&
          journalRecord.dev === rollbackStep.guardedStageReady.dev &&
          journalRecord.ino === rollbackStep.guardedStageReady.ino;
        const isRetiredCaseRenameSource = rollbackStep.preparing.action === 'APPLY_CASE_RENAME' &&
          guardedPlan.stagePath === null && journalRecord.sourcePath === guardedPlan.retiredPath &&
          journalRecord.dev === guardedPlan.beforeIdentity.dev && journalRecord.ino === guardedPlan.beforeIdentity.ino;
        if (rollbackStep.guardedMutations.some(({ operation }) => operation === 'publish') ||
          (rollbackStep.preparing.existed && !rollbackStep.guardedMutations.some(({ operation }) => operation === 'retire')) ||
          journalRecord.destinationPath !== rollbackStep.preparing.path ||
          !(isCandidateSource || isRetiredCaseRenameSource)) {
          throw createInvalidRollbackJournalError();
        }
      } else {
        throw createInvalidRollbackJournalError();
      }
      rollbackStep.guardedMutations.push(journalRecord);
      continue;
    }
    if (type === 'ROLLBACK_PREPARING' || type === 'ROLLBACK_RESULT') {
      // Rollback đi lùi theo stepIndex; chỉ một bước được phép đang chờ khôi phục cùng lúc.
      isRollingBack = true;
      if (!rollbackStep.preparing || rollbackStep.status ||
        (pendingRollbackStepIndex !== null && pendingRollbackStepIndex !== stepIndex) ||
        (pendingRollbackStepIndex === null && stepIndex >= lastRollbackStepIndex)) {
        throw createInvalidRollbackJournalError();
      }
      if (type === 'ROLLBACK_PREPARING') {
        // Protocol m4-file-v1 phải dùng kế hoạch riêng để không rơi về luồng ghi file Node.js cũ.
        if (fileMutationProtocol === 'm4-file-v1') throw createInvalidRollbackJournalError();
        validateRollbackPreparing(journalRecord, rollbackStep);
        if (rollbackStep.rollbackTemp && pathKey(journalRecord.writeTempPath) !==
          pathKey(rollbackStep.rollback.writeTempPath) &&
          isDeepStrictEqual(journalRecord, {
            ...rollbackStep.rollback, writeTempPath: journalRecord.writeTempPath,
          })) {
          rollbackStep.rollback = journalRecord;
          rollbackStep.rollbackTemp = null;
          continue;
        }
        validateCaseReservation(journalRecord);
        if (rollbackStep.rollback && (!rollbackStep.rollbackStage1 ||
          !sameState(journalRecord.from, rollbackStep.rollback.from) ||
          journalRecord.caseTempPath === rollbackStep.rollback.caseTempPath)) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.rollback = journalRecord;
        rollbackStep.rollbackTemp = null;
        rollbackStep.rollbackStage1 = false;
        pendingRollbackStepIndex = stepIndex;
      } else {
        if (!TERMINAL_ROLLBACK_STATUSES.has(journalRecord.status) ||
          (journalRecord.status === 'ROLLED_BACK' && !rollbackStep.rollback && !rollbackStep.guardedRollback) ||
          (journalRecord.status === 'NOT_APPLIED' &&
            (rollbackStep.applied || rollbackStep.rollback || rollbackStep.guardedRollback)) ||
          (journalRecord.status === 'ROLLED_BACK' && rollbackStep.guardedRollback &&
            (rollbackStep.guardedRollback.mutations.some(({ completed }) => !completed) ||
              getNextGuardedRollbackMutation(rollbackStep.guardedRollback) !== null ||
              (rollbackStep.guardedRollback.preparing.guardedFileMutation.retiredPath !== null &&
                !rollbackStep.guardedRollback.cleanups.some(({ completed }) => completed))))) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.status = journalRecord.status;
        pendingRollbackStepIndex = null;
        lastRollbackStepIndex = stepIndex;
      }
      continue;
    }
    if (hasCompletedIntegration || isRollingBack || stepIndex !== lastStepIndex ||
      rollbackStep.applied || rollbackStep.late) {
      throw createInvalidRollbackJournalError();
    }
    switch (type) {
      case 'PREPARING':
        validatePreparing(journalRecord, fileMutationProtocol);
        validateCaseReservation(journalRecord);
        rollbackStep.preparing = journalRecord;
        break;
      case 'APPLIED':
        if (!rollbackStep.preparing ||
          rollbackStep.preparing.intended.rawSha256 !== journalRecord.postimageSha256 ||
          (rollbackStep.preparing.caseTempPath !== null && !rollbackStep.applyStage1) ||
          (fileMutationProtocol === 'm4-file-v1' &&
            (rollbackStep.preparing.action === 'APPLY_DELETE'
              ? !rollbackStep.guardedMutations?.some(({ operation }) => operation === 'retire')
              : !rollbackStep.guardedMutations?.some(({ operation }) => operation === 'publish') ||
                (rollbackStep.preparing.existed &&
                  !rollbackStep.guardedMutations?.some(({ operation }) => operation === 'retire')) ||
                (rollbackStep.preparing.guardedFileMutation.stagePath !== null && !rollbackStep.guardedStageReady)))) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.applied = journalRecord;
        break;
      case 'CONFLICT_LATE_DRIFT': {
        // Artifact phải ở đúng thư mục conflicts của lượt này và mang số thứ tự sáu chữ số.
        const expectedConflictParent = filePath.join(
          runLocation.data, 'projects', projectHash, 'conflicts', runId);
        if (typeof journalRecord.artifactDir !== 'string' ||
          filePath.dirname(journalRecord.artifactDir) !== expectedConflictParent ||
          !/^\d{6}$/.test(getRelativeBaseName(journalRecord.artifactDir.replaceAll('\\', '/'))) ||
          (journalRecord.caseState !== undefined &&
            (!rollbackStep.applyStage1 || !isValidFileState(journalRecord.caseState) ||
              !rollbackStep.preparing?.intermediate.some((fileState) =>
                sameState(fileState, journalRecord.caseState))))) {
          throw createInvalidRollbackJournalError();
        }
        rollbackStep.late = journalRecord;
        break;
      }
      case 'DIR_CREATED':
        // Chỉ ghi nhận thư mục cha do APPLY_WRITE tạo để lần rollback có thể xóa nếu vẫn rỗng và cùng dev/ino.
        if (rollbackStep.preparing?.action !== 'APPLY_WRITE' || rollbackStep.preparing.existed ||
          !rollbackStep.path.startsWith(relativePath + '/') ||
          seenCreatedDirectoryPathKeys.has(pathKey(relativePath)) ||
          typeof journalRecord.dev !== 'string' || !/^\d+$/.test(journalRecord.dev) ||
          typeof journalRecord.ino !== 'string' || !/^\d+$/.test(journalRecord.ino)) {
          throw createInvalidRollbackJournalError();
        }
        seenCreatedDirectoryPathKeys.add(pathKey(relativePath));
        rollbackStep.directories.push(journalRecord);
        break;
      default:
        throw createInvalidRollbackJournalError();
    }
  }
  const hasUnresolvedCaseRename = [...stepsByIndex.values()]
    .some((rollbackStep) => !rollbackStep.status && rollbackStep.late?.caseState);
  return {
    steps: stepsByIndex,
    fileMutationProtocol,
    rolledBack: hasRolledBack,
    pending: !hasRolledBack && (!hasCompletedIntegration || isRollingBack || hasUnresolvedCaseRename),
  };
}

/** Kiểm tra header `BEGIN` rồi xác thực các bản ghi phía sau header. */
function parseJournal(runLocation, options, journalBytes) {
  const parsedJournal = parseLines(journalBytes);
  const [journalHeader, ...journalRecords] = parsedJournal.records;
  const { projectHash, runId } = options;
  if (journalHeader?.type !== 'BEGIN' || journalHeader.version !== 1 ||
    journalHeader.projectHash !== projectHash || journalHeader.runId !== runId ||
    typeof journalHeader.mainDir !== 'string' || !filePath.isAbsolute(journalHeader.mainDir)) {
    throw createInvalidRollbackJournalError();
  }
  if (journalHeader.mainDir !== runLocation.main) {
    throw createFileSystemError('ERR_ROLLBACK_TARGET_MISMATCH');
  }
  const validated = validateSteps(journalRecords, runLocation, options);
  // WAL guarded cũ có thể chưa có thứ tự; nếu đã ghi thì chỉ chấp nhận order M4 hợp lệ.
  if (journalHeader.guardedRunOrder !== undefined &&
    (!Number.isSafeInteger(journalHeader.guardedRunOrder) || journalHeader.guardedRunOrder < 1 ||
      validated.fileMutationProtocol !== 'm4-file-v1')) {
    throw createInvalidRollbackJournalError();
  }
  return { ...parsedJournal, ...validated,
    ...(journalHeader.guardedRunOrder === undefined ? {} : { guardedRunOrder: journalHeader.guardedRunOrder }) };
}

/** Đọc WAL đã lưu, xác thực toàn bộ dòng hoàn chỉnh và băm tiền tố áp dụng ổn định.
 * @param options Gồm dataDir, projectHash, runId và mainDir theo hợp đồng WAL hiện có.
 * @returns Bản ghi WAL đã parse, null nếu lượt chưa tạo thư mục, cùng digest tiền tố RUN_COMPLETED.
 * @throws ERR_ROLLBACK_TARGET_MISMATCH hoặc ERR_ROLLBACK_JOURNAL_INVALID nếu đường dẫn/WAL không hợp lệ.
 */
export function readIntegrationJournal(options) {
  const runLocation = resolveIntegrationRunLocation(options, 'ERR_ROLLBACK_TARGET_MISMATCH');
  if (!readFileStatusOrNullWhenMissing(runLocation.directory)) return null;
  if (requirePhysicalDirectory(runLocation.directory) !== runLocation.directory) {
    throw createInvalidRollbackJournalError();
  }
  const journalFile = readTreeFile(runLocation.data, runLocation.relative + '/journal.jsonl');
  if (journalFile.ref.kind !== 'file') throw createInvalidRollbackJournalError();
  const parsedJournal = parseJournal(runLocation, options, journalFile.bytes);
  const completedIndex = parsedJournal.records.findIndex((record) => record.type === 'RUN_COMPLETED');
  let applyPrefix = null;
  if (completedIndex >= 0) {
    let prefixByteLength = 0;
    // Giữ byte chính xác tới newline RUN_COMPLETED, bỏ qua các mốc rollback được nối về sau.
    for (let recordIndex = 0; recordIndex <= completedIndex; recordIndex++) {
      const newlineIndex = journalFile.bytes.indexOf(10, prefixByteLength);
      if (newlineIndex < 0) throw createInvalidRollbackJournalError();
      prefixByteLength = newlineIndex + 1;
    }
    applyPrefix = {
      byteLength: prefixByteLength,
      sha256: sha256(journalFile.bytes.subarray(0, prefixByteLength)),
    };
  }
  return {
    runId: options.runId,
    journalPath: runLocation.journalPath,
    fileMutationProtocol: parsedJournal.fileMutationProtocol,
    ...(parsedJournal.guardedRunOrder === undefined ? {} : { guardedRunOrder: parsedJournal.guardedRunOrder }),
    pending: parsedJournal.pending,
    rolledBack: parsedJournal.rolledBack,
    records: parsedJournal.records,
    journalByteLength: journalFile.bytes.length,
    validByteLength: parsedJournal.end,
    hasIncompleteTail: journalFile.bytes.length !== parsedJournal.end,
    applyPrefix,
  };
}

/**
 * Chặn tích hợp mới khi ID đã dùng hoặc còn một lượt cần khôi phục.
 * @param options Gồm thư mục dữ liệu, cây chính, mã dự án và ID lượt mới.
 * @returns Thứ tự guarded cao nhất của các WAL hợp lệ cùng project, hoặc 0 khi chưa có.
 * @throws ERR_INTEGRATION_RUN_EXISTS nếu ID lượt mới đã có nhật ký.
 * @throws ERR_INTEGRATION_INTERRUPTED nếu một lượt cũ còn mốc hoặc tệp giữ chỗ chưa được dọn.
 */
export function assertNoPendingIntegration(options) {
  const runLocation = resolveIntegrationRunLocation(options, 'ERR_INTEGRATION_PLAN_INVALID');
  const runParentDirectory = filePath.dirname(runLocation.directory);
  if (!readFileStatusOrNullWhenMissing(runParentDirectory)) return 0;
  requirePhysicalDirectory(runParentDirectory);
  let maximumGuardedRunOrder = 0;
  // Kiểm từng thư mục lượt để ngăn chạy mới khi WAL trước đó chưa hoàn tất hoặc chưa hoàn tác.
  for (const runDirectoryEntry of fileSystem.readdirSync(runParentDirectory, { withFileTypes: true })) {
    if (!isSafeId(runDirectoryEntry.name)) continue;
    if (runDirectoryEntry.name === options.runId) {
      throw createFileSystemError('ERR_INTEGRATION_RUN_EXISTS', {
        runId: options.runId, journalPath: runLocation.journalPath,
      });
    }
    const journalFile = readTreeFile(runParentDirectory, runDirectoryEntry.name + '/journal.jsonl');
    if (journalFile.ref.kind === 'absent') continue;
    if (journalFile.ref.kind !== 'file') throw createInvalidRollbackJournalError();
    const existingRunOptions = { ...options, runId: runDirectoryEntry.name };
    const parsedJournal = parseJournal(runLocation, existingRunOptions, journalFile.bytes);
    // Bản ghi BEGIN có order là nguồn thứ tự; không suy luận từ mtime của Main hay thư mục.
    if (Number.isSafeInteger(parsedJournal.guardedRunOrder)) {
      maximumGuardedRunOrder = Math.max(maximumGuardedRunOrder, parsedJournal.guardedRunOrder);
    }
    // Nếu Owner đã sửa tệp sau lượt xong, giữ chỗ đổi chữ hoa/thường có thể còn lại và cần chặn lượt mới.
    const hasCaseTemporaryFile = !parsedJournal.pending && !parsedJournal.rolledBack &&
      [...parsedJournal.steps.values()].some(({ status, preparing }) =>
        !status && preparing?.caseTempPath &&
        inspectTreePath(runLocation.main, preparing.caseTempPath).kind !== 'absent');
    if (parsedJournal.pending || hasCaseTemporaryFile) {
      throw createFileSystemError('ERR_INTEGRATION_INTERRUPTED', {
        runId: runDirectoryEntry.name,
        journalPath: filePath.join(runParentDirectory, runDirectoryEntry.name, 'journal.jsonl'),
      });
    }
  }
  // Caller M4 tăng giá trị này dưới khóa project writer trước khi mở WAL guarded mới.
  return maximumGuardedRunOrder;
}

/** Tìm trạng thái tệp hiện tại trong đường dẫn đích và các đường dẫn tạm đã ghi vào WAL. */
function findCurrentFileState(treeRootDirectory, preparingRecord, expectedFileStates, caseReservationRecords) {
  const caseReservationsByPath = new Map(
    caseReservationRecords.map((journalRecord) => [journalRecord.caseTempPath, journalRecord]),
  );
  const candidateRelativePaths = [preparingRecord.path, ...caseReservationsByPath.keys()];
  const observedFileStates = [];
  // Kiểm đích trước rồi kiểm các tên giữ chỗ theo thứ tự WAL để phát hiện tệp trùng hoặc bị thay.
  for (const relativePath of candidateRelativePaths) {
    const reservationRecord = caseReservationsByPath.get(relativePath);
    const { ref: fileVersion } = reservationRecord
      ? readCaseFile(treeRootDirectory, relativePath)
      : readTreeFile(treeRootDirectory, relativePath);
    if (fileVersion.kind === 'absent') continue;
    if (reservationRecord && (fileVersion.path !== relativePath ||
      !matchesCaseSource(fileVersion, reservationRecord.caseSourceIdentity))) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: relativePath });
    }
    if (fileVersion.kind !== 'file') return null;
    observedFileStates.push(stateOf(fileVersion));
  }
  if (observedFileStates.length > 1) return null;
  const currentFileState = observedFileStates[0] ?? EMPTY_FILE_STATE;
  return expectedFileStates.find((expectedFileState) =>
    sameState(currentFileState, expectedFileState)) ?? null;
}

/** Xóa tệp tạm chỉ khi đường dẫn và SHA-256 vẫn khớp nội dung Harness đã ghi. */
function removeOwnedTemporaryFile(treeRootDirectory, temporaryRelativePath, expectedSha256) {
  if (temporaryRelativePath === null) return;
  runFileSystemMutationWithSafetyCheck(null, () => {
    const { ref: fileVersion } = readTreeFile(treeRootDirectory, temporaryRelativePath);
    if (fileVersion.kind === 'file' && fileVersion.path === temporaryRelativePath &&
      fileVersion.rawSha256 === expectedSha256) {
      fileSystem.unlinkSync(filePath.join(treeRootDirectory, temporaryRelativePath));
    }
  });
}

/** Xóa tệp ghi tạm còn lại sau crash nếu danh tính tệp và byte đều thuộc lần ghi của Harness. */
function removeInterruptedTemporaryFile(
  treeRootDirectory,
  temporaryRelativePath,
  expectedFileIdentity,
  expectedPreimageBytes,
) {
  if (temporaryRelativePath === null) return;
  const temporaryFilePath = filePath.join(treeRootDirectory, temporaryRelativePath);
  // Tạo lỗi đường dẫn kèm đúng tên tệp tạm đang được kiểm tra.
  const createUnsafePathError = () => createFileSystemError('ERR_FS_UNSAFE_PATH', { path: temporaryRelativePath });
  /**
   * Xác nhận tệp tạm vẫn là tệp Harness đã tạo, hoặc trả null nếu tệp đã mất.
   * @returns Trạng thái tệp đã xác minh hoặc null nếu đường dẫn không còn.
   * @throws ERR_FS_UNSAFE_PATH nếu loại tệp, tên hoặc danh tính đã đổi.
   */
  const verifyTemporaryFile = () => {
    const fileVersion = inspectTreePath(treeRootDirectory, temporaryRelativePath);
    if (fileVersion.kind === 'absent') return null;
    const fileStatus = readFileStatusOrNullWhenMissing(temporaryFilePath, { bigint: true });
    // dev và ino là số nhận dạng Node.js đọc từ hệ điều hành; cả hai phải khớp với lần tạo tệp tạm đã ghi.
    if (fileVersion.kind !== 'file' || fileVersion.path !== temporaryRelativePath || !fileStatus?.isFile() ||
      !expectedFileIdentity || String(fileStatus.dev) !== expectedFileIdentity.dev ||
      String(fileStatus.ino) !== expectedFileIdentity.ino ||
      fileStatus.dev !== fileVersion.stat.dev || fileStatus.ino !== fileVersion.stat.ino) {
      throw createUnsafePathError();
    }
    return fileStatus;
  };
  const wasRemoved = runFileSystemMutationWithSafetyCheck(null, () => {
    const fileStatus = verifyTemporaryFile();
    if (!fileStatus) return false;
    // Nếu Harness bị dừng giữa lần ghi, tệp tạm chỉ được chứa phần đầu của preimage.
    const temporaryFileBytes = readRegularFile(temporaryFilePath, fileStatus, verifyTemporaryFile);
    if (!hasExpectedBytePrefix(temporaryFileBytes, expectedPreimageBytes)) throw createUnsafePathError();
    if (!verifyTemporaryFile()) return false;
    fileSystem.unlinkSync(temporaryFilePath);
    return true;
  });
  if (wasRemoved) syncDirectory(filePath.dirname(temporaryFilePath));
}

/** Xác định tên giữ chỗ đang rỗng, chứa marker của Harness hay chứa tệp trung gian cần giữ để tiếp tục. */
function reconcileCaseTemporaryFile(
  treeRootDirectory,
  journalRecord,
  hasRecordedFirstStage,
  mainRelativePath,
  expectedIntermediateState,
  beforeRemoveReservation,
) {
  const caseTemporaryRelativePath = journalRecord.caseTempPath;
  if (caseTemporaryRelativePath === null) return false;
  const caseTemporaryFilePath = filePath.join(treeRootDirectory, caseTemporaryRelativePath);
  const expectedReservationBytes = createCaseReservationBytes(journalRecord.caseReserveToken);
  let reservationDisposition;
  runFileSystemMutationWithSafetyCheck(() => {
    const { ref: fileVersion, bytes: fileBytes } =
      readCaseFile(treeRootDirectory, caseTemporaryRelativePath);
    reservationDisposition = fileVersion.kind;
    if (fileVersion.kind === 'absent') return;
    if (fileVersion.kind !== 'file' || fileVersion.path !== caseTemporaryRelativePath) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: caseTemporaryRelativePath });
    }
    if (!fileBytes.equals(expectedReservationBytes)) {
      if (!hasRecordedFirstStage || inspectTreePath(treeRootDirectory, mainRelativePath).kind !== 'absent' ||
        fileVersion.rawSha256 !== expectedIntermediateState?.rawSha256 ||
        !matchesCaseSource(fileVersion, journalRecord.caseSourceIdentity)) {
        throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: caseTemporaryRelativePath });
      }
      reservationDisposition = 'intermediate';
      return;
    }
    beforeRemoveReservation?.();
    reservationDisposition = 'remove';
  }, () => {
    if (reservationDisposition === 'remove') fileSystem.unlinkSync(caseTemporaryFilePath);
  });
  if (reservationDisposition === 'remove') syncDirectory(filePath.dirname(caseTemporaryFilePath));
  return reservationDisposition === 'intermediate';
}

/** Tạo đúng bản ghi ROLLBACK_PREPARING trước khi khôi phục trạng thái đã lưu. */
function createRollbackPreparingRecord(treeRootDirectory, integrationPreparingRecord, sourceFileState) {
  const originalFileState = integrationPreparingRecord.before;
  const needsCaseRename = sourceFileState.path && originalFileState.path &&
    sourceFileState.path !== originalFileState.path &&
    pathKey(sourceFileState.path) === pathKey(originalFileState.path);
  const caseTempPath = needsCaseRename
    ? getSiblingRelativePath(sourceFileState.path,
      makeCaseTemp(getRelativeBaseName(sourceFileState.path)))
    : null;
  const writeTempPath = originalFileState.path && sourceFileState.rawSha256 !== originalFileState.rawSha256
    ? getSiblingRelativePath(originalFileState.path, makeWriteTemp())
    : null;
  return {
    type: 'ROLLBACK_PREPARING',
    stepIndex: integrationPreparingRecord.stepIndex,
    path: integrationPreparingRecord.path,
    from: sourceFileState,
    writeTempPath,
    caseTempPath,
    intermediate: getCaseRenameIntermediateStates(sourceFileState, originalFileState, caseTempPath),
    ...(caseTempPath === null ? {} : {
      caseReserveToken: randomUUID(),
      caseSourceIdentity: readCaseSourceIdentity(treeRootDirectory, sourceFileState),
    }),
  };
}

/** Phục hồi preimage và tên ban đầu, kiểm tra trước mỗi lần đổi tên hoặc thay byte. */
function restoreFile(
  treeRootDirectory,
  rollbackStep,
  currentFileState,
  rollbackIntent,
  beforeFirstCaseRenameStage,
  appendJournalRecord,
) {
  const { preparing: integrationPreparingRecord, preimage: preimageBytes } = rollbackStep;
  const originalFileState = integrationPreparingRecord.before;
  const caseReservationRecords = [integrationPreparingRecord, rollbackIntent]
    .filter((journalRecord) => journalRecord.caseTempPath !== null);
  let expectedCurrentFileState = currentFileState;
  /** Kiểm tra đích và mọi tên tạm vẫn trùng với trạng thái đang được phục hồi. */
  const verifyCurrentState = (records = caseReservationRecords) => {
    if (!findCurrentFileState(treeRootDirectory, integrationPreparingRecord,
      [expectedCurrentFileState], records)) {
      throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN');
    }
  };
  if (originalFileState.path === null) {
    // Nếu trước tích hợp tệp chưa tồn tại, hoàn tác bằng cách xóa đúng tệp mà lần tích hợp vừa tạo.
    runFileSystemMutationWithSafetyCheck(verifyCurrentState,
      () => fileSystem.unlinkSync(filePath.join(treeRootDirectory, currentFileState.path)));
    syncDirectory(filePath.dirname(filePath.join(treeRootDirectory, currentFileState.path)));
    return;
  }
  if (currentFileState.path !== null && currentFileState.path !== originalFileState.path) {
    const sourceFilePath = filePath.join(treeRootDirectory, currentFileState.path);
    const targetFilePath = filePath.join(treeRootDirectory, originalFileState.path);
    const renameOptions = {
      tempPath: rollbackIntent.caseTempPath === null
        ? undefined
        : filePath.join(treeRootDirectory, rollbackIntent.caseTempPath),
      reservationBytes: rollbackIntent.caseTempPath === null
        ? null
        : createCaseReservationBytes(rollbackIntent.caseReserveToken),
      /**
       * Kiểm lại nguồn và trạng thái trước mỗi lần đổi tên, kể cả bước giữ chỗ.
       * @param sourcePath Đường dẫn nguồn của lần đổi tên.
       * @param destinationPath Đích của lần đổi tên.
       * @throws Lỗi Harness nếu tệp nguồn hoặc trạng thái dự án đã đổi.
       */
      beforeRename(sourcePath, destinationPath) {
        const sourceRelativePath = filePath.relative(treeRootDirectory, sourcePath)
          .split(filePath.sep).join('/');
        expectedCurrentFileState = { path: sourceRelativePath, rawSha256: currentFileState.rawSha256 };
        if (destinationPath === renameOptions.tempPath) {
          verifyCurrentState(caseReservationRecords.filter((record) => record !== rollbackIntent));
          verifyCaseSourceIdentity(treeRootDirectory, sourceRelativePath, rollbackIntent.caseSourceIdentity);
          beforeFirstCaseRenameStage();
          verifyCaseSourceIdentity(treeRootDirectory, sourceRelativePath, rollbackIntent.caseSourceIdentity);
        } else {
          verifyCurrentState();
        }
      },
    };
    renameCaseAware(sourceFilePath, targetFilePath, renameOptions);
    syncDirectory(filePath.dirname(targetFilePath));
    expectedCurrentFileState = { path: originalFileState.path, rawSha256: currentFileState.rawSha256 };
  }
  if (currentFileState.rawSha256 !== originalFileState.rawSha256) {
    const rollbackTemporaryFilePath = filePath.join(treeRootDirectory, rollbackIntent.writeTempPath);
    try {
      writeFileAtomicallyOnSameVolume(filePath.join(treeRootDirectory, originalFileState.path), preimageBytes, {
        tempPath: rollbackTemporaryFilePath,
        mode: integrationPreparingRecord.preimageMode,
        beforeCommit: verifyCurrentState,
        /** Ghi danh tính tệp tạm vào WAL ngay sau khi tạo để lần sau nhận đúng tệp. */
        onTempCreated({ stat: temporaryFileStatus }) {
          appendJournalRecord({
            type: 'ROLLBACK_TEMP_CREATED', stepIndex: rollbackIntent.stepIndex, path: rollbackIntent.path,
            writeTempPath: rollbackIntent.writeTempPath,
            dev: String(temporaryFileStatus.dev), ino: String(temporaryFileStatus.ino),
          });
        },
      });
    } catch (cause) {
      // EEXIST do Node.js báo tên tệp tạm đã tồn tại; không ghi đè vì có thể đó là tệp Owner vừa tạo.
      if (cause.path === rollbackTemporaryFilePath &&
        ['EEXIST', 'ERR_FS_UNSAFE_PATH'].includes(cause.code)) {
        throw createFileSystemError('ERR_FS_UNSAFE_PATH', {
          path: rollbackTemporaryFilePath, rollbackTempConflict: true,
        }, cause);
      }
      throw cause;
    }
    syncDirectory(filePath.dirname(filePath.join(treeRootDirectory, originalFileState.path)));
  }
}

/** Hoàn tác một bước, tiếp tục mốc đang dở hoặc bỏ qua nếu trạng thái hiện tại thuộc về Owner. */
function rollbackIntegrationStep(treeRootDirectory, rollbackStepRecord, appendJournalRecord) {
  if (rollbackStepRecord.status) {
    return rollbackStepRecord.status === 'ROLLED_BACK'
      ? 'ALREADY_ROLLED_BACK'
      : rollbackStepRecord.status;
  }
  const { preparing: integrationPreparingRecord, applied, late, preimage } = rollbackStepRecord;
  let rollbackIntent = rollbackStepRecord.rollback;
  let hasRecordedRollbackFirstStage = rollbackStepRecord.rollbackStage1;
  /** Ghi ý định hoàn tác vào WAL trước khi bắt đầu thao tác khôi phục. */
  const beginRollback = (sourceFileState) => {
    rollbackIntent = createRollbackPreparingRecord(treeRootDirectory, integrationPreparingRecord, sourceFileState);
    appendJournalRecord(rollbackIntent);
    hasRecordedRollbackFirstStage = false;
  };
  const applyIntermediateState = integrationPreparingRecord.intermediate
    .find((fileState) => fileState.path === integrationPreparingRecord.caseTempPath);
  const canResumeApplyRename = !applied &&
    (!late || late.caseState?.path === integrationPreparingRecord.caseTempPath);
  let isRollbackAtCaseTemporaryPath = false;
  if (rollbackIntent) {
    removeInterruptedTemporaryFile(treeRootDirectory, rollbackIntent.writeTempPath,
      rollbackStepRecord.rollbackTemp, preimage);
    isRollbackAtCaseTemporaryPath = reconcileCaseTemporaryFile(
      treeRootDirectory, rollbackIntent, hasRecordedRollbackFirstStage,
      integrationPreparingRecord.path, rollbackIntent.intermediate[0]);
  }
  const isApplyAtCaseTemporaryPath = reconcileCaseTemporaryFile(
    treeRootDirectory, integrationPreparingRecord, rollbackStepRecord.applyStage1,
    integrationPreparingRecord.path,
    canResumeApplyRename ? applyIntermediateState : undefined,
    () => {
      if (!applied && !late && !rollbackIntent &&
        findCurrentFileState(treeRootDirectory, integrationPreparingRecord,
          [integrationPreparingRecord.before], [])) {
        beginRollback(integrationPreparingRecord.before);
      }
    },
  );
  // Các mốc WAL cho biết trạng thái nào Harness có thể đã tạo trước khi tiến trình dừng.
  let expectedFileStates;
  if (rollbackIntent) {
    expectedFileStates = [integrationPreparingRecord.before, rollbackIntent.from, ...rollbackIntent.intermediate];
  } else if (late) {
    expectedFileStates = [integrationPreparingRecord.before];
    if (late.caseState) expectedFileStates.push(late.caseState);
  } else if (applied) {
    expectedFileStates = [integrationPreparingRecord.intended];
  } else {
    expectedFileStates = [integrationPreparingRecord.before,
      integrationPreparingRecord.intended, ...integrationPreparingRecord.intermediate];
  }
  const caseReservationRecords = [integrationPreparingRecord, rollbackIntent]
    .filter((journalRecord) => journalRecord?.caseTempPath != null);
  const currentFileState = findCurrentFileState(
    treeRootDirectory, integrationPreparingRecord, expectedFileStates, caseReservationRecords);
  if (!currentFileState) {
    if (isApplyAtCaseTemporaryPath || isRollbackAtCaseTemporaryPath) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', {
        path: isApplyAtCaseTemporaryPath
          ? integrationPreparingRecord.caseTempPath
          : rollbackIntent.caseTempPath,
      });
    }
    // Không khớp mốc nào do Harness ghi: Owner đã sửa tệp, nên giữ nguyên thay vì ghi đè.
    return 'SKIPPED_OWNER_MODIFIED';
  }
  removeOwnedTemporaryFile(treeRootDirectory, integrationPreparingRecord.writeTempPath,
    integrationPreparingRecord.intended.rawSha256);
  if (sameState(currentFileState, integrationPreparingRecord.before) && (rollbackIntent || !applied)) {
    return rollbackIntent ? 'ROLLED_BACK' : 'NOT_APPLIED';
  }
  if (!rollbackIntent) {
    beginRollback(currentFileState);
  } else if (hasRecordedRollbackFirstStage && sameState(currentFileState, rollbackIntent.from)) {
    // Ghi một ý định mới trước khi đặt marker vào tệp tạm sau lần đổi tên bị ngắt.
    beginRollback(currentFileState);
  } else if (rollbackStepRecord.rollbackTemp &&
    currentFileState.rawSha256 !== integrationPreparingRecord.before.rawSha256) {
    rollbackIntent = {
      ...rollbackIntent,
      writeTempPath: getSiblingRelativePath(integrationPreparingRecord.before.path, makeWriteTemp()),
    };
    appendJournalRecord(rollbackIntent);
  }
  try {
    restoreFile(treeRootDirectory, rollbackStepRecord, currentFileState, rollbackIntent, () => {
      if (hasRecordedRollbackFirstStage) return;
      appendJournalRecord(createCaseStageRecord(rollbackIntent, 'rollback'));
      hasRecordedRollbackFirstStage = true;
    }, appendJournalRecord);
  } catch (error) {
    if (error.rollbackTempConflict) throw error;
    if (['ERR_MAIN_CHANGED_SINCE_PLAN', 'ERR_FS_TARGET_EXISTS', 'ERR_FS_UNSAFE_PATH'].includes(error.code)) {
      const isApplyStillAtTemporaryPath = reconcileCaseTemporaryFile(
        treeRootDirectory, integrationPreparingRecord, rollbackStepRecord.applyStage1,
        integrationPreparingRecord.path,
        canResumeApplyRename ? applyIntermediateState : undefined);
      const isRollbackStillAtTemporaryPath = reconcileCaseTemporaryFile(
        treeRootDirectory, rollbackIntent, hasRecordedRollbackFirstStage,
        integrationPreparingRecord.path, rollbackIntent.intermediate[0]);
      if (isApplyStillAtTemporaryPath || isRollbackStillAtTemporaryPath) {
        throw createFileSystemError('ERR_FS_UNSAFE_PATH', {
          path: isApplyStillAtTemporaryPath
            ? integrationPreparingRecord.caseTempPath
            : rollbackIntent.caseTempPath,
        }, error);
      }
      return 'SKIPPED_OWNER_MODIFIED';
    }
    throw error;
  }
  return 'ROLLED_BACK';
}

/** Xóa thư mục do lượt này tạo nếu tên, dev/ino còn đúng và thư mục vẫn rỗng. */
function cleanupCreatedDirectory(treeRootDirectory, directoryRecord) {
  try {
    runFileSystemMutationWithSafetyCheck(null, () => {
      const currentDirectory = inspectTreePath(treeRootDirectory, directoryRecord.path);
      if (currentDirectory.kind === 'directory' && currentDirectory.path === directoryRecord.path &&
        String(currentDirectory.stat.dev) === directoryRecord.dev &&
        String(currentDirectory.stat.ino) === directoryRecord.ino &&
        fileSystem.readdirSync(currentDirectory.target).length === 0) {
        fileSystem.rmdirSync(currentDirectory.target);
        syncDirectory(filePath.dirname(currentDirectory.target));
      }
    });
  } catch (error) {
    // ENOTEMPTY giữ lại thư mục có nội dung mới; ENOENT/EEXIST là trạng thái đã đổi và không cần dọn tiếp.
    if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(error.code)) throw error;
  }
}

/**
 * Hoàn tác theo thứ tự ngược của WAL và tiếp tục được journal bị ngắt giữa chừng.
 * @param options Gồm thư mục dữ liệu, cây chính, mã dự án và ID lượt cần hoàn tác.
 * @param options.guardedFileMutation Ghi rõ ý định rollback journal đã opt in protocol Win32.
 * @returns Kết quả từng mục theo thứ tự rollback; COMPLETED_WITH_SKIPS báo các tệp Owner được giữ lại.
 * @throws ERR_ROLLBACK_RUN_NOT_FOUND nếu không tìm thấy thư mục lượt.
 * @throws ERR_ROLLBACK_JOURNAL_INVALID nếu WAL hoặc preimage không hợp lệ.
 * @throws ERR_ROLLBACK_INTERRUPTED nếu lỗi xảy ra khi khôi phục hoặc dọn thư mục.
 */
/** Lấy dev/ino của một thư mục vật lý; symlink hoặc tệp thường không được chấp nhận. */
function getGuardedRollbackDirectoryIdentity(absolutePath) {
  const directoryStatus = fileSystem.lstatSync(absolutePath, { bigint: true });
  if (!directoryStatus.isDirectory() || directoryStatus.isSymbolicLink()) {
    throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: absolutePath });
  }
  return { dev: String(directoryStatus.dev), ino: String(directoryStatus.ino) };
}

/** Đọc danh tính của tệp thường, đồng thời giữ riêng trường hợp đường dẫn đang là loại khác. */
function getGuardedRollbackFileSnapshot(treeRootDirectory, relativePath, guardedPlan = null) {
  const verifyPhysicalDirectories = guardedPlan
    ? () => assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan)
    : undefined;
  verifyPhysicalDirectories?.();
  const fileBeforeRead = inspectTreePath(treeRootDirectory, relativePath);
  if (fileBeforeRead.kind === 'absent') return null;
  if (fileBeforeRead.kind !== 'file') return { nonRegularFile: true };

  verifyPhysicalDirectories?.();
  const fileBytes = readRegularFile(
    fileBeforeRead.target,
    fileBeforeRead.stat,
    verifyPhysicalDirectories,
  );
  const fileAfterRead = inspectTreePath(treeRootDirectory, relativePath);
  verifyPhysicalDirectories?.();
  if (fileAfterRead.kind !== 'file' || fileAfterRead.path !== fileBeforeRead.path ||
    fileAfterRead.stat.dev !== fileBeforeRead.stat.dev ||
    fileAfterRead.stat.ino !== fileBeforeRead.stat.ino ||
    fileAfterRead.stat.size !== fileBeforeRead.stat.size ||
    fileAfterRead.stat.mtimeNs !== fileBeforeRead.stat.mtimeNs ||
    fileAfterRead.stat.ctimeNs !== fileBeforeRead.stat.ctimeNs ||
    BigInt(fileBytes.length) !== fileAfterRead.stat.size) {
    throw createFileSystemError('ERR_GUARDED_ROLLBACK_FILE_UNSTABLE', { path: relativePath });
  }
  return {
    dev: String(fileAfterRead.stat.dev),
    ino: String(fileAfterRead.stat.ino),
    sha256: sha256(fileBytes),
  };
}

/** So sánh đủ dev/ino/SHA-256 trước khi cho phép dùng lại một tệp đã ghi trong WAL. */
function isGuardedRollbackFileSnapshot(snapshot, expectedFile) {
  return snapshot !== null && !snapshot?.nonRegularFile &&
    snapshot?.dev === expectedFile?.dev && snapshot?.ino === expectedFile?.ino &&
    snapshot?.sha256 === expectedFile?.sha256;
}

/** Dựng lỗi dừng phục hồi khi WAL và trạng thái trên đĩa chưa khớp một kết quả đã chứng minh. */
function createGuardedRollbackRecoveryRequiredError(
  stepIndex,
  rollbackStep,
  guardedRollback,
  recoveryConstraint,
  cause,
) {
  return createFileSystemError('ERR_GUARDED_ROLLBACK_RECOVERY_REQUIRED', {
    stepIndex,
    path: rollbackStep.path,
    stagePath: guardedRollback.preparing.guardedFileMutation.stagePath,
    recoveryConstraint,
  }, cause);
}

/** Lấy intent chưa hoàn tất; parser chỉ cho phép tối đa một intent đang chờ trong mỗi bước. */
function getPendingGuardedRollbackMutation(guardedRollback) {
  return guardedRollback.mutations.find(({ completed }) => !completed) ?? null;
}

/** Xác nhận gốc vật lý và từng thư mục cha vẫn là đúng danh tính đã ghi trong kế hoạch. */
function assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan) {
  const physicalRoot = requirePhysicalDirectory(treeRootDirectory);
  if (filePath.resolve(physicalRoot) !== filePath.resolve(treeRootDirectory) ||
    !isDeepStrictEqual(getGuardedRollbackDirectoryIdentity(treeRootDirectory), guardedPlan.rootIdentity)) {
    throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { mainDir: treeRootDirectory });
  }
  for (const directoryRecord of guardedPlan.parentDirectories) {
    const absolutePath = filePath.resolve(treeRootDirectory, ...directoryRecord.path.split('/'));
    if (!isDeepStrictEqual(getGuardedRollbackDirectoryIdentity(absolutePath), {
      dev: directoryRecord.dev,
      ino: directoryRecord.ino,
    })) {
      throw createFileSystemError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: directoryRecord.path });
    }
  }
}

/** Kiểm tra tệp đang áp dụng hoặc vị trí phải vắng mặt còn đúng trạng thái sau APPLY. */
function hasExpectedGuardedRollbackTargets(treeRootDirectory, rollbackPreparingRecord) {
  const { from, before, guardedFileMutation: guardedPlan } = rollbackPreparingRecord;
  if (guardedPlan.currentIdentity) {
    if (!from.path || !isGuardedRollbackFileSnapshot(
      getGuardedRollbackFileSnapshot(treeRootDirectory, from.path, guardedPlan), guardedPlan.currentIdentity)) return false;
  } else {
    const absentPath = from.path ?? before.path;
    if (absentPath && getGuardedRollbackFileSnapshot(treeRootDirectory, absentPath, guardedPlan) !== null) return false;
  }
  if (before.path && from.path && pathKey(before.path) !== pathKey(from.path) &&
    getGuardedRollbackFileSnapshot(treeRootDirectory, before.path, guardedPlan) !== null) return false;
  return true;
}

/** Tạo bản PREPARING với các danh tính thư mục và tên tạm cùng thư mục cần thiết cho rollback. */
function createGuardedRollbackPreparingRecord(treeRootDirectory, stepIndex, rollbackStep) {
  const integrationPreparingRecord = rollbackStep.preparing;
  const from = stateOf(integrationPreparingRecord.intended);
  const before = stateOf(integrationPreparingRecord.before);
  const parentAnchorPath = before.path ?? from.path;
  if (!parentAnchorPath) throw createInvalidRollbackJournalError();
  requirePhysicalDirectory(treeRootDirectory);
  const parentDirectories = getGuardedRollbackParentPaths(parentAnchorPath).map((parentPath) => {
    const absolutePath = filePath.resolve(treeRootDirectory, ...parentPath.split('/'));
    return { path: parentPath, ...getGuardedRollbackDirectoryIdentity(absolutePath) };
  });
  const currentIdentity = getGuardedAppliedFileIdentity(rollbackStep);
  const stagePath = before.path === null
    ? null
    : getSiblingRelativePath(before.path, makeWriteTemp());
  const retiredPath = currentIdentity === null
    ? null
    : getSiblingRelativePath(from.path, makeWriteTemp());
  const guardedPlan = {
    version: 1,
    protocol: 'm4-file-v1',
    currentIdentity,
    beforeIdentity: integrationPreparingRecord.guardedFileMutation.beforeIdentity,
    preimagePath: integrationPreparingRecord.preimagePath,
    preimageSha256: integrationPreparingRecord.preimageSha256,
    rootIdentity: getGuardedRollbackDirectoryIdentity(treeRootDirectory),
    parentDirectories,
    stagePath,
    retiredPath,
  };
  for (const temporaryPath of [stagePath, retiredPath].filter((value) => value !== null)) {
    if (getGuardedRollbackFileSnapshot(treeRootDirectory, temporaryPath, guardedPlan) !== null) {
      throw createFileSystemError('ERR_FS_TARGET_EXISTS', { path: temporaryPath });
    }
  }
  return {
    type: 'GUARDED_ROLLBACK_PREPARING',
    stepIndex,
    path: rollbackStep.path,
    version: 1,
    from,
    before,
    preimagePath: integrationPreparingRecord.preimagePath,
    preimageSha256: integrationPreparingRecord.preimageSha256,
    guardedFileMutation: guardedPlan,
  };
}

/** Tạo bản khôi phục bằng tệp độc quyền cùng thư mục và ghi WAL cho hai mốc của tệp tạm. */
function stageGuardedRollbackPreimage(treeRootDirectory, stepIndex, rollbackStep,
  guardedRollback, appendJournalRecord) {
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  if (guardedPlan.stagePath === null) return;
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  const absoluteStagePath = filePath.resolve(treeRootDirectory, ...guardedPlan.stagePath.split('/'));
  const stageDescriptor = fileSystem.openSync(absoluteStagePath, 'wx', 0o600);
  let stageCreatedRecord;
  try {
    fileSystem.fsyncSync(stageDescriptor);
    syncDirectory(filePath.dirname(absoluteStagePath));
    const stageStatus = fileSystem.fstatSync(stageDescriptor, { bigint: true });
    stageCreatedRecord = {
      type: 'GUARDED_ROLLBACK_STAGE_CREATED',
      stepIndex,
      path: rollbackStep.path,
      version: 1,
      stagePath: guardedPlan.stagePath,
      dev: String(stageStatus.dev),
      ino: String(stageStatus.ino),
    };
    appendJournalRecord(stageCreatedRecord);
    guardedRollback.stageCreated = stageCreatedRecord;
    writeAll(stageDescriptor, rollbackStep.preimage);
    fileSystem.fsyncSync(stageDescriptor);
  } finally {
    fileSystem.closeSync(stageDescriptor);
  }
  syncDirectory(filePath.dirname(absoluteStagePath));
  const stageSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    guardedPlan.stagePath,
    guardedPlan,
  );
  if (!stageCreatedRecord || !isGuardedRollbackFileSnapshot(stageSnapshot, {
    dev: stageCreatedRecord.dev,
    ino: stageCreatedRecord.ino,
    sha256: guardedPlan.preimageSha256,
  })) {
    throw createFileSystemError('ERR_GUARDED_ROLLBACK_STAGE_INVALID', { path: guardedPlan.stagePath });
  }
  const stageReadyRecord = {
    type: 'GUARDED_ROLLBACK_STAGE_READY',
    stepIndex,
    path: rollbackStep.path,
    version: 1,
    stagePath: guardedPlan.stagePath,
    dev: stageSnapshot.dev,
    ino: stageSnapshot.ino,
    sha256: stageSnapshot.sha256,
  };
  appendJournalRecord(stageReadyRecord);
  guardedRollback.stageReady = stageReadyRecord;
}

/** Xóa riêng stage còn nguyên danh tính khi Owner đổi đích trước mutation đầu tiên. */
function removeOwnedGuardedRollbackStage(treeRootDirectory, guardedRollback) {
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  if (!guardedPlan.stagePath || !guardedRollback.stageReady || guardedRollback.mutations.length > 0) return;
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  const stageSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    guardedPlan.stagePath,
    guardedPlan,
  );
  if (!isGuardedRollbackFileSnapshot(stageSnapshot, {
    dev: guardedRollback.stageReady.dev,
    ino: guardedRollback.stageReady.ino,
    sha256: guardedRollback.stageReady.sha256,
  })) {
    throw createFileSystemError('ERR_GUARDED_ROLLBACK_STAGE_CONFLICT', { path: guardedPlan.stagePath });
  }
  const absoluteStagePath = filePath.resolve(treeRootDirectory, ...guardedPlan.stagePath.split('/'));
  fileSystem.unlinkSync(absoluteStagePath);
  syncDirectory(filePath.dirname(absoluteStagePath));
  if (getGuardedRollbackFileSnapshot(treeRootDirectory, guardedPlan.stagePath, guardedPlan) !== null) {
    throw createFileSystemError('ERR_GUARDED_ROLLBACK_STAGE_CONFLICT', { path: guardedPlan.stagePath });
  }
}

/** Xác nhận stage đã ghi trong WAL trước khi dùng lại sau khi tiến trình bị ngắt. */
function verifyGuardedRollbackStageForReplay(treeRootDirectory, stepIndex, rollbackStep, guardedRollback) {
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  if (guardedPlan.stagePath === null) {
    if (guardedRollback.stageCreated || guardedRollback.stageReady) {
      throw createGuardedRollbackRecoveryRequiredError(
        stepIndex,
        rollbackStep,
        guardedRollback,
        'WAL ghi nhận stage dù kế hoạch rollback không có đường dẫn stage.',
      );
    }
    return;
  }

  if (guardedRollback.stageCreated && !guardedRollback.stageReady) {
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'WAL mới ghi stage được tạo nhưng chưa có hash hoàn chỉnh; giữ nguyên để kiểm tra.',
    );
  }

  const stageSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    guardedPlan.stagePath,
    guardedPlan,
  );
  if (guardedRollback.stageReady) {
    if (!isGuardedRollbackFileSnapshot(stageSnapshot, guardedRollback.stageReady)) {
      throw createGuardedRollbackRecoveryRequiredError(
        stepIndex,
        rollbackStep,
        guardedRollback,
        'Stage trên đĩa không còn khớp dev, ino và SHA-256 đã ghi trong WAL.',
      );
    }
    return;
  }
  if (stageSnapshot !== null) {
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'Đã có tệp ở đường dẫn stage nhưng WAL chưa ghi danh tính; không dùng lại hay thay thế tệp đó.',
    );
  }
}

/** Đối chiếu intent guarded retire/publish với trạng thái nguồn và đích sau gián đoạn. */
function reconcilePendingGuardedRollbackMutation(treeRootDirectory, stepIndex, rollbackStep,
  guardedRollback, appendJournalRecord, pendingMutation) {
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  const expectedMutation = getNextGuardedRollbackMutation(guardedRollback);
  if (!pendingMutation || !['retire', 'publish'].includes(expectedMutation?.operation) ||
    !isExpectedGuardedRollbackMutation(pendingMutation.intent, guardedRollback)) {
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'WAL chưa khớp intent retire hoặc publish guarded đã ghi.'
    );
  }

  const expectedFile = {
    dev: pendingMutation.intent.dev,
    ino: pendingMutation.intent.ino,
    sha256: pendingMutation.intent.sha256,
  };
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  const sourceSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    pendingMutation.intent.sourcePath,
    guardedPlan,
  );
  const destinationSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    pendingMutation.intent.destinationPath,
    guardedPlan,
  );
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);

  if (isGuardedRollbackFileSnapshot(sourceSnapshot, expectedFile) && destinationSnapshot === null) {
    return runNextGuardedRollbackMutation(
      treeRootDirectory,
      stepIndex,
      rollbackStep,
      guardedRollback,
      appendJournalRecord,
      pendingMutation,
    );
  }

  if (sourceSnapshot === null && isGuardedRollbackFileSnapshot(destinationSnapshot, expectedFile)) {
    const sourceAfterSecondRead = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      pendingMutation.intent.sourcePath,
      guardedPlan,
    );
    const destinationAfterSecondRead = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      pendingMutation.intent.destinationPath,
      guardedPlan,
    );
    assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
    if (sourceAfterSecondRead === null &&
      isGuardedRollbackFileSnapshot(destinationAfterSecondRead, expectedFile)) {
      appendJournalRecord({
        ...pendingMutation.intent,
        type: 'GUARDED_ROLLBACK_MUTATION_COMPLETED',
      });
      pendingMutation.completed = true;
      return true;
    }
  }

  throw createGuardedRollbackRecoveryRequiredError(
    stepIndex,
    rollbackStep,
    guardedRollback,
    'Trạng thái nguồn và đích không khớp danh tính tệp đã ghi trong intent guarded.'
  );
}

/** Chỉ khép intent dọn khi RETIRE đã vắng; tệp còn tồn tại phải chờ kiểm tra thủ công. */
function reconcilePendingGuardedRollbackCleanup(treeRootDirectory, stepIndex, rollbackStep,
  guardedRollback, appendJournalRecord, pendingCleanup) {
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  let cleanupSnapshot = getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    pendingCleanup.intent.cleanupPath,
    guardedPlan,
  );
  if (cleanupSnapshot === null) {
    cleanupSnapshot = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      pendingCleanup.intent.cleanupPath,
      guardedPlan,
    );
    if (cleanupSnapshot === null) {
      assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
      appendJournalRecord({
        ...pendingCleanup.intent,
        type: 'GUARDED_ROLLBACK_CLEANUP_COMPLETED',
      });
      pendingCleanup.completed = true;
      return true;
    }
  }

  const expectedCleanupFile = {
    dev: pendingCleanup.intent.dev,
    ino: pendingCleanup.intent.ino,
    sha256: pendingCleanup.intent.sha256,
  };
  const cleanupConstraint = isGuardedRollbackFileSnapshot(cleanupSnapshot, expectedCleanupFile)
    ? 'Tệp RETIRE đã ghi vẫn còn; tự động dọn dừng để giữ nguyên WAL và tệp.'
    : 'Đường dẫn dọn không còn là tệp đã ghi; để nguyên đường dẫn đó.';
  throw createGuardedRollbackRecoveryRequiredError(
    stepIndex,
    rollbackStep,
    guardedRollback,
    cleanupConstraint,
  );
}

/** Gọi guard Win32 theo intent đã có hoặc ghi intent mới trước lần mutation đầu tiên. */
function runNextGuardedRollbackMutation(treeRootDirectory, stepIndex, rollbackStep,
  guardedRollback, appendJournalRecord, existingPendingMutation = null) {
  const expectedMutation = getNextGuardedRollbackMutation(guardedRollback);
  if (!expectedMutation) return;
  const guardedPlan = guardedRollback.preparing.guardedFileMutation;
  const expectedFile = expectedMutation.expectedFile;
  const pendingMutationInWal = getPendingGuardedRollbackMutation(guardedRollback);
  if ((existingPendingMutation && pendingMutationInWal !== existingPendingMutation) ||
    (!existingPendingMutation && pendingMutationInWal) ||
    (existingPendingMutation && (!['retire', 'publish'].includes(expectedMutation.operation) ||
      !isExpectedGuardedRollbackMutation(existingPendingMutation.intent, guardedRollback)))) {
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'Mutation trong WAL không khớp thao tác guarded đang chờ.'
    );
  }
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  if (existingPendingMutation) {
    const sourceSnapshot = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      existingPendingMutation.intent.sourcePath,
      guardedPlan,
    );
    const destinationSnapshot = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      existingPendingMutation.intent.destinationPath,
      guardedPlan,
    );
    const sourceStillHoldsExpectedFile = isGuardedRollbackFileSnapshot(sourceSnapshot, expectedFile) &&
      destinationSnapshot === null;
    const publishAlreadyMoved = expectedMutation.operation === 'publish' && sourceSnapshot === null &&
      isGuardedRollbackFileSnapshot(destinationSnapshot, expectedFile);
    if (!sourceStillHoldsExpectedFile && !publishAlreadyMoved) {
      throw createGuardedRollbackRecoveryRequiredError(
        stepIndex,
        rollbackStep,
        guardedRollback,
        'Nguồn hoặc đích không khớp danh tính file đã ghi trong intent guarded.'
      );
    }
    if (publishAlreadyMoved) {
      const sourceAfterSecondRead = getGuardedRollbackFileSnapshot(
        treeRootDirectory,
        existingPendingMutation.intent.sourcePath,
        guardedPlan,
      );
      const destinationAfterSecondRead = getGuardedRollbackFileSnapshot(
        treeRootDirectory,
        existingPendingMutation.intent.destinationPath,
        guardedPlan,
      );
      assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
      if (sourceAfterSecondRead !== null || !isGuardedRollbackFileSnapshot(destinationAfterSecondRead, expectedFile)) {
        throw createGuardedRollbackRecoveryRequiredError(
          stepIndex,
          rollbackStep,
          guardedRollback,
          'Tệp publish phải vắng ở stage và khớp danh tính trong đích.',
        );
      }
      appendJournalRecord({ ...existingPendingMutation.intent, type: 'GUARDED_ROLLBACK_MUTATION_COMPLETED' });
      existingPendingMutation.completed = true;
      return true;
    }
  } else if (expectedMutation.operation === 'retire') {
    if (!hasExpectedGuardedRollbackTargets(treeRootDirectory, guardedRollback.preparing)) return false;
    if (getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      expectedMutation.destinationPath,
      guardedPlan,
    ) !== null) {
      throw createFileSystemError('ERR_FS_TARGET_EXISTS', { path: expectedMutation.destinationPath });
    }
  } else {
    if (getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      expectedMutation.destinationPath,
      guardedPlan,
    ) !== null) {
      if (guardedRollback.mutations.every(({ completed }) => !completed)) return false;
      throw createFileSystemError('ERR_GUARDED_ROLLBACK_DESTINATION_CONFLICT', {
        path: expectedMutation.destinationPath,
      });
    }
    if (!isGuardedRollbackFileSnapshot(
      getGuardedRollbackFileSnapshot(treeRootDirectory, expectedMutation.sourcePath, guardedPlan), expectedFile)) {
      throw createFileSystemError('ERR_GUARDED_ROLLBACK_STAGE_CONFLICT', { path: expectedMutation.sourcePath });
    }
  }
  const intentRecord = existingPendingMutation?.intent ?? {
    type: 'GUARDED_ROLLBACK_MUTATION_INTENT',
    stepIndex,
    path: rollbackStep.path,
    version: 1,
    operation: expectedMutation.operation,
    sourcePath: expectedMutation.sourcePath,
    destinationPath: expectedMutation.destinationPath,
    dev: expectedFile.dev,
    ino: expectedFile.ino,
    sha256: expectedFile.sha256,
  };
  const pendingMutation = existingPendingMutation ?? { intent: intentRecord, completed: false };
  if (!existingPendingMutation) {
    appendJournalRecord(intentRecord);
    guardedRollback.mutations.push(pendingMutation);
  }
  const result = runGuardedFileMutation({
    operation: expectedMutation.operation,
    sourcePath: filePath.resolve(treeRootDirectory, ...expectedMutation.sourcePath.split('/')),
    destinationPath: filePath.resolve(treeRootDirectory, ...expectedMutation.destinationPath.split('/')),
    expectedFile,
  });
  if (!result.ok || result.operation !== expectedMutation.operation ||
    !isDeepStrictEqual(result.sourceIdentity, { dev: expectedFile.dev, ino: expectedFile.ino }) ||
    result.sourceSha256 !== expectedFile.sha256) {
    throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_FAILED', {
      operation: expectedMutation.operation,
      sourcePath: expectedMutation.sourcePath,
      destinationPath: expectedMutation.destinationPath,
      guardStatus: result.status,
      recoveryPath: result.recoveryPath,
    });
  }
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
  if (getGuardedRollbackFileSnapshot(
    treeRootDirectory,
    expectedMutation.sourcePath,
    guardedPlan,
  ) !== null ||
    !isGuardedRollbackFileSnapshot(
      getGuardedRollbackFileSnapshot(treeRootDirectory, expectedMutation.destinationPath, guardedPlan), expectedFile)) {
    throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_RESULT_INVALID', {
      operation: expectedMutation.operation,
      sourcePath: expectedMutation.sourcePath,
      destinationPath: expectedMutation.destinationPath,
    });
  }
  appendJournalRecord({ ...intentRecord, type: 'GUARDED_ROLLBACK_MUTATION_COMPLETED' });
  pendingMutation.completed = true;
  return true;
}

/** Dùng lại kế hoạch WAL đã lưu để tiếp tục rollback guarded sau khi tiến trình bị ngắt. */
function rollbackGuardedIntegrationStep(treeRootDirectory, stepIndex, rollbackStep, appendJournalRecord) {
  if (rollbackStep.status) {
    return rollbackStep.status === 'ROLLED_BACK' ? 'ALREADY_ROLLED_BACK' : rollbackStep.status;
  }
  if (rollbackStep.late && !rollbackStep.applied && !rollbackStep.guardedMutations?.length &&
      !rollbackStep.late.caseState) {
    return 'SKIPPED_OWNER_MODIFIED';
  }
  const isReplay = Boolean(rollbackStep.guardedRollback);
  let guardedRollback = rollbackStep.guardedRollback;
  if (!guardedRollback) {
    const preparingRecord = createGuardedRollbackPreparingRecord(treeRootDirectory, stepIndex, rollbackStep);
    guardedRollback = {
      preparing: preparingRecord,
      stageCreated: null,
      stageReady: null,
      mutations: [],
      cleanups: [],
    };
    appendJournalRecord(preparingRecord);
  }

  const preparingRecord = guardedRollback.preparing;
  const guardedPlan = preparingRecord.guardedFileMutation;
  assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);

  const pendingCleanup = guardedRollback.cleanups.find(({ completed }) => !completed);
  if (pendingCleanup) {
    reconcilePendingGuardedRollbackCleanup(treeRootDirectory, stepIndex, rollbackStep,
      guardedRollback, appendJournalRecord, pendingCleanup);
    return 'ROLLED_BACK';
  }

  const pendingMutation = getPendingGuardedRollbackMutation(guardedRollback);
  const hasCompletedPublish = guardedRollback.mutations.some(({ completed, intent }) =>
    completed && intent.operation === 'publish');
  const isPendingPublish = pendingMutation?.intent.operation === 'publish';
  if (isReplay && guardedPlan.stagePath !== null && !hasCompletedPublish && !isPendingPublish) {
    verifyGuardedRollbackStageForReplay(treeRootDirectory, stepIndex, rollbackStep, guardedRollback);
  }

  const hasCompletedRetire = guardedRollback.mutations.some(({ completed, intent }) =>
    completed && intent.operation === 'retire');
  if (isReplay && guardedPlan.retiredPath !== null && !hasCompletedRetire && !pendingMutation &&
    getGuardedRollbackFileSnapshot(treeRootDirectory, guardedPlan.retiredPath, guardedPlan) !== null) {
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'Đã có tệp tại đích RETIRE dành trước nhưng WAL chưa ghi intent tương ứng.',
    );
  }

  if (isReplay && guardedRollback.mutations.length === 0 &&
    !hasExpectedGuardedRollbackTargets(treeRootDirectory, preparingRecord)) {
    if (!guardedRollback.stageCreated && !guardedRollback.stageReady) {
      return 'SKIPPED_OWNER_MODIFIED';
    }
    throw createGuardedRollbackRecoveryRequiredError(
      stepIndex,
      rollbackStep,
      guardedRollback,
      'Tệp nguồn đã đổi sau khi WAL ghi stage nhưng trước khi có intent mutation guarded.',
    );
  }

  if (!isReplay && !hasExpectedGuardedRollbackTargets(treeRootDirectory, preparingRecord)) {
    return 'SKIPPED_OWNER_MODIFIED';
  }

  if (guardedPlan.stagePath !== null && !guardedRollback.stageReady) {
    stageGuardedRollbackPreimage(treeRootDirectory, stepIndex, rollbackStep,
      guardedRollback, appendJournalRecord);
  }

  if (guardedRollback.mutations.length === 0 &&
    !hasExpectedGuardedRollbackTargets(treeRootDirectory, preparingRecord)) {
    if (isReplay && (guardedRollback.stageCreated || guardedRollback.stageReady)) {
      throw createGuardedRollbackRecoveryRequiredError(
        stepIndex,
        rollbackStep,
        guardedRollback,
        'Tệp nguồn đã đổi sau khi WAL ghi stage; giữ stage đã xác minh và WAL để kiểm tra.',
      );
    }
    removeOwnedGuardedRollbackStage(treeRootDirectory, guardedRollback);
    return 'SKIPPED_OWNER_MODIFIED';
  }

  if (pendingMutation) {
    reconcilePendingGuardedRollbackMutation(treeRootDirectory, stepIndex, rollbackStep,
      guardedRollback, appendJournalRecord, pendingMutation);
  }
  while (getNextGuardedRollbackMutation(guardedRollback)) {
    const mutationApplied = runNextGuardedRollbackMutation(treeRootDirectory, stepIndex,
      rollbackStep, guardedRollback, appendJournalRecord);
    if (mutationApplied === false && guardedRollback.mutations.length === 0) {
      removeOwnedGuardedRollbackStage(treeRootDirectory, guardedRollback);
      return 'SKIPPED_OWNER_MODIFIED';
    }
    if (mutationApplied === false) {
      throw createFileSystemError('ERR_GUARDED_ROLLBACK_DESTINATION_CONFLICT', { path: rollbackStep.path });
    }
  }
  const hasCompletedCleanup = guardedRollback.cleanups.some(({ completed }) => completed);
  if (guardedPlan.retiredPath !== null && !hasCompletedCleanup) {
    assertGuardedRollbackPhysicalDirectories(treeRootDirectory, guardedPlan);
    const retiredSnapshot = getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      guardedPlan.retiredPath,
      guardedPlan,
    );
    if (!isGuardedRollbackFileSnapshot(retiredSnapshot, guardedPlan.currentIdentity)) {
      throw createFileSystemError('ERR_GUARDED_ROLLBACK_RETIRED_FILE_CONFLICT', {
        path: guardedPlan.retiredPath,
      });
    }
    const cleanupIntent = {
      type: 'GUARDED_ROLLBACK_CLEANUP_INTENT',
      stepIndex,
      path: rollbackStep.path,
      version: 1,
      cleanupPath: guardedPlan.retiredPath,
      dev: retiredSnapshot.dev,
      ino: retiredSnapshot.ino,
      sha256: retiredSnapshot.sha256,
    };
    appendJournalRecord(cleanupIntent);
    const absoluteRetiredPath = filePath.resolve(treeRootDirectory, ...guardedPlan.retiredPath.split('/'));
    fileSystem.unlinkSync(absoluteRetiredPath);
    syncDirectory(filePath.dirname(absoluteRetiredPath));
    if (getGuardedRollbackFileSnapshot(
      treeRootDirectory,
      guardedPlan.retiredPath,
      guardedPlan,
    ) !== null) {
      throw createFileSystemError('ERR_GUARDED_ROLLBACK_RETIRED_FILE_CONFLICT', {
        path: guardedPlan.retiredPath,
      });
    }
    appendJournalRecord({ ...cleanupIntent, type: 'GUARDED_ROLLBACK_CLEANUP_COMPLETED' });
    guardedRollback.cleanups.push({ intent: cleanupIntent, completed: true });
  }
  return 'ROLLED_BACK';
}

export function rollbackIntegrationRun(options) {
  const { runId } = options;
  if (options.guardedFileMutation !== undefined && typeof options.guardedFileMutation !== 'boolean') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { option: 'guardedFileMutation' });
  }
  const runLocation = resolveIntegrationRunLocation(options, 'ERR_ROLLBACK_TARGET_MISMATCH');
  const { data, relative, journalPath, main } = runLocation;
  if (!readFileStatusOrNullWhenMissing(runLocation.directory)) {
    throw createFileSystemError('ERR_ROLLBACK_RUN_NOT_FOUND', { runId, journalPath });
  }
  let parsedJournal;
  let journalByteLength;
  try {
    const journalFile = readTreeFile(data, relative + '/journal.jsonl');
    if (journalFile.ref.kind !== 'file') throw createInvalidRollbackJournalError();
    journalByteLength = journalFile.bytes.length;
    parsedJournal = parseJournal(runLocation, options, journalFile.bytes);
    // Nạp lại preimage của mọi bước chưa kết thúc trước khi mở WAL để hoàn tác.
    for (const rollbackStep of parsedJournal.steps.values()) {
      const preparingRecord = rollbackStep.preparing;
      if (!preparingRecord?.existed || rollbackStep.status) continue;
      const preimageFile = readTreeFile(data, relative + '/' + preparingRecord.preimagePath);
      if (preimageFile.ref.kind !== 'file' ||
        preimageFile.ref.rawSha256 !== preparingRecord.preimageSha256) {
        throw createInvalidRollbackJournalError();
      }
      rollbackStep.preimage = preimageFile.bytes;
    }
  } catch (cause) {
    if (['ERR_ROLLBACK_TARGET_MISMATCH', 'ERR_ROLLBACK_JOURNAL_INVALID'].includes(cause.code)) throw cause;
    throw createFileSystemError('ERR_ROLLBACK_JOURNAL_INVALID', { runId, journalPath }, cause);
  }

  if (parsedJournal.fileMutationProtocol === 'm4-file-v1') {
    if (options.guardedFileMutation !== true) {
      throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_OPT_IN_REQUIRED', { runId, journalPath });
    }
  }
  if (options.guardedFileMutation === true && parsedJournal.fileMutationProtocol !== 'm4-file-v1') {
    throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_JOURNAL_MISMATCH', { runId, journalPath });
  }
  if (parsedJournal.fileMutationProtocol === 'm4-file-v1') {
    for (const [stepIndex, rollbackStep] of parsedJournal.steps) {
      const guardedRollback = rollbackStep.guardedRollback;
      if (guardedRollback && !rollbackStep.status) {
        const stageWasLeftIncomplete = guardedRollback.stageCreated && !guardedRollback.stageReady;
        if (stageWasLeftIncomplete) {
          throw createFileSystemError('ERR_GUARDED_ROLLBACK_RECOVERY_REQUIRED', {
            runId,
            journalPath,
            stepIndex,
            path: rollbackStep.path,
            stagePath: guardedRollback.preparing.guardedFileMutation.stagePath,
            recoveryConstraint: 'Không tự dùng lại stage khi WAL chưa ghi hash hoàn chỉnh.',
          });
        }
      }
      const isSkippedLateDriftWithoutMutation = Boolean(
        rollbackStep.late && !rollbackStep.applied && !rollbackStep.guardedMutations?.length &&
        !rollbackStep.late.caseState,
      );
      if (!rollbackStep.status && !isSkippedLateDriftWithoutMutation && !isGuardedApplyMutationSetComplete(rollbackStep)) {
        throw createFileSystemError('ERR_GUARDED_ROLLBACK_RECOVERY_REQUIRED', {
          runId, journalPath, stepIndex, path: rollbackStep.path,
          recoveryConstraint: 'This rollback path is limited to a completed guarded apply.',
        });
      }
    }
  }

  const results = [];
  let rollbackContext = {};
  let journalFileDescriptor;
  try {
    if (journalByteLength !== parsedJournal.end) {
      // Cắt bỏ dòng WAL chưa hoàn chỉnh rồi đồng bộ file trước khi ghi các mốc rollback tiếp theo.
      const repairFileDescriptor = fileSystem.openSync(journalPath, 'r+');
      try {
        fileSystem.ftruncateSync(repairFileDescriptor, parsedJournal.end);
        fileSystem.fsyncSync(repairFileDescriptor);
      } finally {
        fileSystem.closeSync(repairFileDescriptor);
      }
    }
    journalFileDescriptor = fileSystem.openSync(journalPath, 'a');
    // Ghi các mốc rollback tiếp theo vào cùng tệp WAL đang mở.
    const appendJournalRecordToOpenFile = (journalRecord) =>
      appendJournalRecord(journalFileDescriptor, journalRecord);
    // Đi ngược từ bước mới nhất về bước đầu để phụ thuộc giữa các lần sửa được khôi phục đúng thứ tự.
    for (const [stepIndex, rollbackStep] of [...parsedJournal.steps].reverse()) {
      if (!rollbackStep.preparing) continue;
      rollbackContext = { stepIndex, path: rollbackStep.path };
      const rollbackStatus = parsedJournal.fileMutationProtocol === 'm4-file-v1'
        ? rollbackGuardedIntegrationStep(main, stepIndex, rollbackStep, appendJournalRecordToOpenFile)
        : rollbackIntegrationStep(main, rollbackStep, appendJournalRecordToOpenFile);
      if (!rollbackStep.status) {
        if (parsedJournal.fileMutationProtocol !== 'm4-file-v1' || rollbackStatus !== 'SKIPPED_OWNER_MODIFIED') {
          // Chỉ xóa thư mục rỗng do bước này tạo, theo thứ tự ngược từ thư mục con lên cha.
          for (const directoryRecord of [...rollbackStep.directories].reverse()) {
            cleanupCreatedDirectory(main, directoryRecord);
          }
        }
        appendJournalRecordToOpenFile({ type: 'ROLLBACK_RESULT', ...rollbackContext, status: rollbackStatus });
      }
      results.push({ ...rollbackContext, status: rollbackStatus });
    }
    if (!parsedJournal.rolledBack) appendJournalRecordToOpenFile({ type: 'RUN_ROLLED_BACK' });
  } catch (cause) {
    if (cause.code === 'ERR_GUARDED_ROLLBACK_RECOVERY_REQUIRED') {
      throw Object.assign(cause, { runId, journalPath, ...rollbackContext });
    }
    throw createFileSystemError('ERR_ROLLBACK_INTERRUPTED', {
      runId, journalPath, ...rollbackContext,
    }, cause);
  } finally {
    if (journalFileDescriptor !== undefined) fileSystem.closeSync(journalFileDescriptor);
  }
  return {
    runId,
    journalPath,
    status: results.some((result) => result.status === 'SKIPPED_OWNER_MODIFIED')
      ? 'COMPLETED_WITH_SKIPS'
      : 'COMPLETED',
    results,
  };
}
