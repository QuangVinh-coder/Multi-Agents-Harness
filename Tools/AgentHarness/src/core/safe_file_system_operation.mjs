
/**
 * Cung cấp các phép kiểm tra và thao tác tệp mà workspace, đồng bộ và hoàn tác cùng dùng.
 * Trạng thái đặt chỗ khi đổi tên chỉ khác chữ hoa hoặc chữ thường nằm trong mô-đun này.
 */
// node:fs cung cấp các thao tác tệp đồng bộ; node:path xử lý dấu phân cách theo đúng hệ điều hành.
import fileSystem from 'node:fs';
import filePath from 'node:path';
// createHash tính mã băm nội dung, randomUUID tạo tên tạm khó trùng theo chuẩn Node.js.
import { createHash, randomUUID } from 'node:crypto';
// isUtf8 xác nhận byte có phải văn bản UTF-8 hợp lệ trước khi lưu định dạng văn bản.
import { isUtf8 } from 'node:buffer';
// spawnSync chạy PowerShell để nhận biết reparse point, dấu chuyển hướng đường dẫn Windows mà node:fs không báo đủ.
// Symlink trỏ tới mục khác; Junction là lối tắt thư mục do Windows tạo.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Windows so sánh tên đường dẫn không phân biệt chữ hoa và chữ thường; hệ điều hành khác thì phân biệt.
const isWindows = process.platform === 'win32';
// Gói Portable đặt helper cùng thư mục scripts; thiếu helper thì dừng thay vì đổi sang thao tác Node không có guard.
const WINDOWS_M4_GUARD_EXECUTABLE_PATH =
  fileURLToPath(new URL('../../scripts/windows_m4_guard.exe', import.meta.url));
// Giới hạn một lệnh file để tiến trình treo không giữ khóa Harness vô thời hạn.
const WINDOWS_GUARDED_FILE_MUTATION_TIMEOUT_MILLISECONDS = 120_000;
const WINDOWS_GUARDED_FILE_MUTATION_PROTOCOL = 'm4-file-v1';

// Các mẫu giữ nguyên dạng tên trên đĩa để bộ đồng bộ và nhật ký hoàn tác vẫn nhận ra tệp tạm cũ.
const FILE_NAME_UUID_PATTERN = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const WRITE_TEMPORARY_FILE_NAME_PATTERN = new RegExp('^\\.ah_tmp__' + FILE_NAME_UUID_PATTERN + '$');
// Mẫu kiểm tra phần đuôi; hàm đổi tên còn đối chiếu tiền tố với tên tệp nguồn.
const CASE_RENAME_TEMPORARY_FILE_NAME_PATTERN =
  new RegExp('\\.__ah_case_tmp__' + FILE_NAME_UUID_PATTERN + '$');

// Đây là các mã lỗi Node.js mà thao tác ghi hoặc đổi tên được phép thử lại khi hệ điều hành đang giữ tệp.
const RETRYABLE_FILE_SYSTEM_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
// Tính cả lần đầu; nếu vẫn lỗi sau lần thứ năm, chuyển lỗi cuối cho bên gọi.
const DEFAULT_MAXIMUM_OPERATION_ATTEMPTS = 5;
// Chờ 50 mili giây sau lần lỗi đầu và tăng gấp đôi ở các lần kế tiếp.
const DEFAULT_INITIAL_RETRY_DELAY_MILLISECONDS = 50;
// Mỗi lần chờ không vượt quá 400 mili giây để luồng không bị chặn quá lâu.
const DEFAULT_MAXIMUM_RETRY_DELAY_MILLISECONDS = 400;
// PowerShell kiểm tra đường dẫn Windows tối đa 10 giây trước khi trả quyền lại cho Harness.
const REPARSE_POINT_CHECK_TIMEOUT_MILLISECONDS = 10_000;
// Giữ vùng đệm đủ chỗ cho tối thiểu 64 KiB đầu ra của PowerShell.
const MINIMUM_REPARSE_POINT_CHECK_OUTPUT_BYTES = 64 * 1024;
// Atomics.wait cần một ô số nguyên dùng chung để chờ đồng bộ giữa các lần thử lại.
const SYNCHRONOUS_RETRY_DELAY_SHARED_CELL = new Int32Array(new SharedArrayBuffer(4));

// readTreeFile trả cùng một đối tượng đóng băng khi đường dẫn tương đối không có tệp.
const ABSENT_FILE_REFERENCE = Object.freeze({ kind: 'absent', path: null, rawSha256: null });

/**
 * Chuẩn hóa khóa so sánh để D:/App và d:/app được xem là cùng đường dẫn trên Windows.
 * @param pathValue Đường dẫn hoặc khóa cần so sánh.
 * @returns Chữ thường trên Windows; giữ nguyên giá trị ở hệ điều hành khác hoặc khi đầu vào không phải chuỗi.
 */
function normalizePathForComparison(pathValue) {
  return isWindows && typeof pathValue === 'string' ? pathValue.toLowerCase() : pathValue;
}

/**
 * Tính mã băm SHA-256 dạng 64 ký tự hex để bên gọi so sánh nội dung tệp.
 * @param byteBuffer Byte hoặc chuỗi cần băm.
 * @returns Mã băm hex viết thường.
 */
function calculateSha256Hash(byteBuffer) {
  return createHash('sha256').update(byteBuffer).digest('hex');
}

/** Kiểm tra cặp dev/ino và SHA-256 mà journal đã ghi trước khi giao cho helper Win32. */
function validateGuardedFileExpectation(expectedFile) {
  const deviceNumber = String(expectedFile?.dev ?? '');
  const fileIndex = String(expectedFile?.ino ?? '');
  const expectedSha256 = expectedFile?.sha256;
  let hasValidUnsignedIdentity = /^(?:0|[1-9][0-9]*)$/.test(deviceNumber) &&
    /^(?:0|[1-9][0-9]*)$/.test(fileIndex);
  if (hasValidUnsignedIdentity) {
    const maximumDeviceNumber = 0xffffffffn;
    const maximumFileIndex = 0xffffffffffffffffn;
    hasValidUnsignedIdentity = BigInt(deviceNumber) <= maximumDeviceNumber &&
      BigInt(fileIndex) <= maximumFileIndex;
  }
  if (!hasValidUnsignedIdentity || !isValidSha256Hash(expectedSha256)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { expectedFile });
  }
  return { deviceNumber, fileIndex, expectedSha256 };
}

/** Valida o cặp đường dẫn tuyệt đối để protocol chỉ nhận đích đã được caller tin cậy chọn. */
function validateGuardedFileMutationPaths(sourcePath, destinationPath) {
  if (typeof sourcePath !== 'string' || typeof destinationPath !== 'string' ||
    !filePath.isAbsolute(sourcePath) || !filePath.isAbsolute(destinationPath) ||
    sourcePath.includes('\0') || destinationPath.includes('\0') ||
    normalizePathForComparison(filePath.resolve(sourcePath)) ===
      normalizePathForComparison(filePath.resolve(destinationPath))) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { sourcePath, destinationPath });
  }
  return {
    absoluteSourcePath: filePath.resolve(sourcePath),
    absoluteDestinationPath: filePath.resolve(destinationPath),
  };
}

/** Kiểm tra JSON và exit code mà helper trả về trước khi chuyển trạng thái cho journal. */
function parseGuardedFileMutationResult(processResult, operation, expectedFile) {
  const outcomeUnknown = Number.isInteger(processResult.status) ||
    Boolean(processResult.signal) ||
    ['ETIMEDOUT', 'ENOBUFS'].includes(processResult.error?.code);
  if (processResult.error) {
    throw createFileSystemError(
      'ERR_WINDOWS_GUARD_PROCESS_FAILED',
      { operation, outcomeUnknown },
      processResult.error,
    );
  }
  const outputLines = processResult.stdout.trim().split(/\r?\n/);
  if (outputLines.length !== 1) {
    throw createFileSystemError('ERR_WINDOWS_GUARD_PROTOCOL_INVALID', { operation, outcomeUnknown });
  }

  let helperResult;
  try {
    helperResult = JSON.parse(outputLines[0]);
  } catch (error) {
    throw createFileSystemError(
      'ERR_WINDOWS_GUARD_PROTOCOL_INVALID',
      { operation, outcomeUnknown },
      error,
    );
  }
  const isAfterMutationPhase = helperResult?.phase === (operation === 'retire' ? 'retired' : 'published');
  const hasAppliedState = helperResult?.status === 'applied' && isAfterMutationPhase &&
    helperResult.win32Error === 0 && helperResult.sourceRetained === false;
  const hasUnchangedState = ['conflict', 'invalid'].includes(helperResult?.status) &&
    helperResult.phase === 'before-mutation' && helperResult.sourceRetained === true &&
    helperResult.win32Error !== 0;
  const hasErrorState = helperResult?.status === 'error' && (
    helperResult.win32Error !== 0 && (
      (helperResult.phase === 'before-mutation' && helperResult.sourceRetained === true) ||
      (isAfterMutationPhase && helperResult.sourceRetained === false)
    )
  );
  const statusExitCode = {
    applied: 0,
    conflict: 2,
    invalid: 64,
    error: 125,
  }[helperResult?.status];
  const hasValidResult = helperResult?.protocol === WINDOWS_GUARDED_FILE_MUTATION_PROTOCOL &&
    helperResult.operation === operation &&
    Number.isInteger(helperResult.win32Error) && helperResult.win32Error >= 0 &&
    helperResult.win32Error <= 0xffffffff &&
    typeof helperResult.reason === 'string' &&
    typeof helperResult.phase === 'string' &&
    typeof helperResult.sourceRetained === 'boolean' &&
    helperResult.sourceDev === expectedFile.deviceNumber &&
    helperResult.sourceIno === expectedFile.fileIndex &&
    helperResult.sourceSha256 === expectedFile.expectedSha256 &&
    (hasAppliedState || hasUnchangedState || hasErrorState) &&
    statusExitCode !== undefined && processResult.status === statusExitCode;
  if (!hasValidResult) {
    throw createFileSystemError('ERR_WINDOWS_GUARD_PROTOCOL_INVALID', { operation, outcomeUnknown });
  }
  return { ...helperResult, outcomeUnknown: helperResult.status === 'error' && isAfterMutationPhase };
}

/** Chạy một bước retire hoặc publish bằng helper Win32 và trả lỗi hệ điều hành nguyên giá trị. */
function runGuardedFileMutation({
  operation,
  sourcePath,
  destinationPath,
  expectedFile,
} = {}) {
  if (!isWindows) {
    throw createFileSystemError('ERR_GUARDED_FILE_MUTATION_UNSUPPORTED');
  }
  if (!['retire', 'publish'].includes(operation)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { operation });
  }
  const normalizedExpectedFile = validateGuardedFileExpectation(expectedFile);
  const { absoluteSourcePath, absoluteDestinationPath } =
    validateGuardedFileMutationPaths(sourcePath, destinationPath);
  if (!fileSystem.existsSync(WINDOWS_M4_GUARD_EXECUTABLE_PATH)) {
    throw createFileSystemError('ERR_WINDOWS_GUARD_UNAVAILABLE');
  }

  const processResult = spawnSync(
    WINDOWS_M4_GUARD_EXECUTABLE_PATH,
    [
      '--m4-file-v1',
      operation,
      absoluteSourcePath,
      absoluteDestinationPath,
      normalizedExpectedFile.deviceNumber,
      normalizedExpectedFile.fileIndex,
      normalizedExpectedFile.expectedSha256,
    ],
    {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: WINDOWS_GUARDED_FILE_MUTATION_TIMEOUT_MILLISECONDS,
      maxBuffer: 64 * 1024,
    },
  );
  const helperResult = parseGuardedFileMutationResult(
    processResult,
    operation,
    normalizedExpectedFile,
  );
  const isAmbiguousAfterMutation = helperResult.outcomeUnknown;
  const recoveryPath = helperResult.sourceRetained
    ? absoluteSourcePath
    : isAmbiguousAfterMutation || (operation === 'retire' && helperResult.status === 'applied')
      ? absoluteDestinationPath
      : null;
  return {
    ok: helperResult.status === 'applied',
    status: isAmbiguousAfterMutation ? 'ambiguous' : helperResult.status,
    helperStatus: helperResult.status,
    outcomeUnknown: isAmbiguousAfterMutation,
    operation,
    reason: helperResult.reason,
    phase: helperResult.phase,
    code: helperResult.win32Error,
    nativeErrorDomain: 'WIN32',
    nativeErrorCode: helperResult.win32Error,
    sourceRetained: helperResult.sourceRetained,
    sourcePath: absoluteSourcePath,
    destinationPath: absoluteDestinationPath,
    recoveryPath,
    sourceIdentity: {
      dev: helperResult.sourceDev,
      ino: helperResult.sourceIno,
    },
    sourceSha256: helperResult.sourceSha256,
  };
}

/**
 * Xác nhận giá trị là mã băm SHA-256 gồm đúng 64 ký tự hex viết thường.
 * @param hashValue Giá trị cần kiểm tra.
 * @returns true khi hashValue khớp định dạng; false với loại dữ liệu hoặc chữ hoa khác.
 */
function isValidSha256Hash(hashValue) {
  return typeof hashValue === 'string' && /^[a-f0-9]{64}$/.test(hashValue);
}

/**
 * Kiểm tra mã nhận diện do Harness tạo trước khi dùng trong tên thư mục hoặc bản ghi.
 * @param identifier Giá trị nhận diện cần kiểm tra.
 * @returns true nếu bắt đầu bằng chữ hoặc số ASCII và dài từ 1 đến 80 ký tự.
 */
function isSafeIdentifier(identifier) {
  return typeof identifier === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(identifier);
}

/**
 * Tạo lỗi có mã để bên gọi phân loại, chẳng hạn lỗi đường dẫn không an toàn.
 * Các trường trong details được gắn lên lỗi; cause giữ lỗi gốc nếu được truyền vào.
 * @param errorCode Mã lỗi hiện có mà bên gọi đang chờ.
 * @param [details={}] Các trường bổ sung như đường dẫn gây lỗi.
 * @param [cause] Lỗi gốc cần giữ lại để bên gọi lần theo nguyên nhân.
 * @returns Lỗi có code, các trường trong details và cause khi có.
 */
function createFileSystemError(errorCode, details = {}, cause) {
  // Node.js nhận thông điệp ở tham số đầu; Harness gắn code và trường bổ sung để bên gọi phân loại lỗi.
  return Object.assign(
    new Error(errorCode, cause === undefined ? undefined : { cause }),
    { code: errorCode, ...details },
  );
}

/**
 * Tạo ref (đối tượng mô tả trạng thái đường dẫn) để bên so sánh không nhầm mục bị từ chối với tệp đã đọc.
 * @param relativePath Đường dẫn mà kiểm tra an toàn không chấp nhận.
 * @returns ref có kind:'unsafe', path giữ nguyên và rawSha256 bằng null.
 */
function createUnsafeFileReference(relativePath) {
  return { kind: 'unsafe', path: relativePath, rawSha256: null };
}

/**
 * Kiểm tra tên có đúng mẫu tệp tạm khi ghi hay không.
 * @param temporaryFileName Tên cuối cùng của tệp tạm.
 * @returns true nếu tên bắt đầu bằng .ah_tmp__ và kết thúc bằng UUID đúng mẫu.
 */
function isWriteTemporaryFileName(temporaryFileName) {
  return WRITE_TEMPORARY_FILE_NAME_PATTERN.test(temporaryFileName);
}

/**
 * Kiểm tra tên có đuôi UUID dành cho tệp đệm đổi hoa/thường hay không.
 * @param temporaryFileName Tên cuối cùng của tệp đệm.
 * @returns true nếu đuôi tên khớp mẫu UUID của Harness.
 */
function isCaseRenameTemporaryFileName(temporaryFileName) {
  return CASE_RENAME_TEMPORARY_FILE_NAME_PATTERN.test(temporaryFileName);
}

/**
 * Tạo tên tệp tạm mới theo tiền tố .ah_tmp__ mà các module hiện tại đang nhận biết.
 * @returns Tên mới gồm tiền tố cũ và UUID ngẫu nhiên.
 */
function createWriteTemporaryFileName() {
  return '.ah_tmp__' + randomUUID();
}

/**
 * Tạo tên đệm giữ tên tệp nguồn để lần đổi hoa/thường trên Windows nhận ra.
 * @param originalFileName Tên nguồn, ví dụ App.js.
 * @returns Tên có dạng App.js.__ah_case_tmp__<UUID>.
 */
function createCaseRenameTemporaryFileName(originalFileName) {
  return originalFileName + '.__ah_case_tmp__' + randomUUID();
}

/**
 * Kiểm tra một đoạn tên đường dẫn tương đối trước khi ghép với thư mục gốc.
 * Windows dành các tên như CON và NUL cho thiết bị hệ thống thay vì tệp thường.
 * @param pathSegment Một tên tệp hoặc thư mục giữa hai dấu gạch chéo.
 * @returns true nếu tên không rỗng, không có ký tự cấm và không kết thúc bằng dấu chấm hoặc khoảng trắng.
 */
function isSafeRelativePathSegment(pathSegment) {
  return pathSegment !== '' && !/[\\<>:"|?*\x00-\x1f]|[. ]$/.test(pathSegment) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(pathSegment);
}

/**
 * Chặn đường dẫn tương đối có đoạn tên Windows dành cho thiết bị hoặc ký tự không hợp lệ.
 * @param relativePath Đường dẫn dùng dấu gạch chéo, ví dụ src/main.mjs.
 * @returns true nếu mọi đoạn tên đều được phép.
 */
function isSafeWorkspaceRelativePath(relativePath) {
  // Kiểm tra từng đoạn giữa các dấu /; đường dẫn rỗng và hai dấu / liền nhau đều bị từ chối.
  return typeof relativePath === 'string' &&
    relativePath.split('/').every(isSafeRelativePathSegment);
}

/**
 * Tách đường dẫn hợp lệ thành từng tên thư mục và tệp để bên gọi kiểm tra lần lượt.
 * @param relativePath Đường dẫn tương đối cần tách.
 * @returns Các đoạn tên theo thứ tự từ thư mục gốc đến tệp.
 * @throws ERR_INVALID_ARG_VALUE nếu một đoạn tên không an toàn.
 */
function splitValidatedRelativePath(relativePath) {
  // Giữ mã lỗi đã dùng khi đường dẫn đầu vào tuyệt đối, rỗng hoặc chứa đoạn không an toàn.
  if (!isSafeWorkspaceRelativePath(relativePath)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { path: relativePath });
  }
  return relativePath.split('/');
}

/**
 * Đọc loại mục tại đường dẫn; chỉ đổi lỗi Node.js ENOENT thành null khi mục chưa tồn tại.
 * @param targetPath Đường dẫn cần kiểm tra.
 * @param [options] Tùy chọn được chuyển nguyên vẹn cho fileSystem.lstatSync.
 * @returns Thông tin mục hoặc null nếu đường dẫn chưa tồn tại.
 * @throws Lỗi Node.js khác ngoài ENOENT được chuyển cho bên gọi.
 */
function readFileStatusOrNullWhenMissing(targetPath, options) {
  // Chỉ ENOENT được đổi thành null ở catch; lỗi quyền hoặc lỗi đọc khác vẫn tới bên gọi.
  try {
    return fileSystem.lstatSync(targetPath, options);
  } catch (error) {
    // ENOENT chỉ có nghĩa là chưa có mục ở đường dẫn này; lỗi truy cập vẫn phải tới bên gọi.
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Lấy đường dẫn thật gần nhất rồi nối lại các thư mục cuối chưa được tạo.
 * Ví dụ D:/Shop/new/sub trả về đường dẫn thật của Shop rồi nối thêm new/sub nếu chúng chưa có.
 * @param targetPath Đường dẫn có thể chứa các thư mục cuối chưa tồn tại.
 * @returns Đường dẫn đã chuẩn hóa từ thư mục thật gần nhất.
 * @throws ENOTDIR nếu mục gần nhất tồn tại nhưng là tệp; lỗi Node.js khác được chuyển cho bên gọi.
 */
function resolveRealPathFromNearestExistingPath(targetPath) {
  let currentPath = filePath.resolve(targetPath);
  const missingPathSegments = [];
  // Nếu phần cuối chưa có trên đĩa, lùi lên cha cho tới mục tồn tại rồi ghép lại các đoạn còn thiếu.
  while (true) {
    const fileInformation = readFileStatusOrNullWhenMissing(currentPath);
    // Khi mục hiện tại tồn tại, lấy đường dẫn vật lý rồi nối các đoạn còn thiếu nếu cần.
    if (fileInformation) {
      const realPath = fileSystem.realpathSync.native(currentPath);
      // Chỉ nối các đoạn còn thiếu vào thư mục; một tệp không thể làm cha của đường dẫn mới.
      if (missingPathSegments.length && !fileSystem.statSync(realPath).isDirectory()) {
        throw createFileSystemError('ENOTDIR', { path: realPath });
      }
      return filePath.join(realPath, ...missingPathSegments.reverse());
    }
    const parentDirectory = filePath.dirname(currentPath);
    // Nếu đã tới gốc ổ đĩa mà mục vẫn thiếu, để realpathSync.native báo lỗi như trước.
    if (parentDirectory === currentPath) return fileSystem.realpathSync.native(currentPath);
    missingPathSegments.push(filePath.basename(currentPath));
    currentPath = parentDirectory;
  }
}

/**
 * Kiểm tra đường dẫn có nằm trong thư mục được phép hay thoát ra bằng ../.
 * @param parentDirectory Thư mục gốc được phép.
 * @param candidatePath Đường dẫn cần kiểm tra.
 * @returns true nếu đường dẫn ở trong thư mục gốc hoặc chính là thư mục đó.
 */
function isPathWithinDirectory(parentDirectory, candidatePath) {
  // Chuyển hai đường dẫn về dạng tương đối; dấu .. ở đầu cho biết candidatePath đã ra ngoài thư mục gốc.
  const relativePath = filePath.relative(
    normalizePathForComparison(parentDirectory),
    normalizePathForComparison(candidatePath),
  );
  return !filePath.isAbsolute(relativePath) && relativePath !== '..' &&
    !relativePath.startsWith('..' + filePath.sep);
}

/**
 * Kiểm tra thời gian chờ của một lần thử lại.
 * @param delayMilliseconds Thời gian chờ tính bằng mili giây.
 * @returns true nếu thời gian chờ là số hữu hạn và không âm.
 */
function isValidRetryDelayMilliseconds(delayMilliseconds) {
  return Number.isFinite(delayMilliseconds) && delayMilliseconds >= 0;
}

/**
 * Thử lại khi Node.js báo EBUSY (tệp bận), EPERM (bị từ chối) hoặc EACCES (thiếu quyền).
 * Giữa các lượt, Harness chờ ngắn để tiến trình khác có thể nhả tệp.
 * @param operationToRetry Hàm đồng bộ như đổi tên tệp tạm; hàm có thể được gọi lại nhiều lần.
 * @param [options] Giới hạn số lượt và thời gian chờ giữa các lượt.
 * @param [options.maxAttempts=5] Tổng lượt gọi, tính cả lần đầu.
 * @param [options.baseDelayMs=50] Thời gian chờ đầu tiên tính bằng mili giây; các lượt sau tăng gấp đôi.
 * @param [options.maxDelayMs=400] Trần thời gian chờ của mỗi lượt tính bằng mili giây.
 * @returns Giá trị của lần gọi thành công.
 * @throws ERR_INVALID_ARG_VALUE nếu tham số sai; lỗi thao tác cuối hoặc lỗi không được thử lại được chuyển cho bên gọi.
 */
function retryFileSystemOperationOnTransientError(operationToRetry, {
  maxAttempts: maximumOperationAttempts = DEFAULT_MAXIMUM_OPERATION_ATTEMPTS,
  baseDelayMs: initialRetryDelayMilliseconds = DEFAULT_INITIAL_RETRY_DELAY_MILLISECONDS,
  maxDelayMs: maximumRetryDelayMilliseconds = DEFAULT_MAXIMUM_RETRY_DELAY_MILLISECONDS,
} = {}) {
  // Các trường maxAttempts, baseDelayMs và maxDelayMs là tên tùy chọn cũ mà bên gọi đang truyền.
  // Từ chối trước khi gọi thao tác nếu hàm, số lượt hoặc kiểu số lượt không hợp lệ.
  if (typeof operationToRetry !== 'function' ||
    !Number.isSafeInteger(maximumOperationAttempts) || maximumOperationAttempts < 1) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }

  // Cả thời gian chờ đầu và trần thời gian đều phải hợp lệ trước khi gọi thao tác.
  const hasValidRetryDelays = [
    initialRetryDelayMilliseconds,
    maximumRetryDelayMilliseconds,
  ].every(isValidRetryDelayMilliseconds);
  // Từ chối cấu hình sai trước lần gọi đầu để không chạy một phần thao tác với giới hạn không rõ.
  if (!hasValidRetryDelays) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }

  let operationAttemptNumber = 1;
  // Gọi lại cho tới khi thành công, gặp lỗi khác nhóm tạm thời hoặc dùng hết số lượt.
  while (true) {
    // Bọc riêng lần gọi để chỉ phân loại lỗi do thao tác thử lại phát sinh.
    try {
      return operationToRetry();
    } catch (error) {
      // Chỉ ba mã lỗi Windows đã xác nhận được thử lại; lỗi khác phải tới bên gọi ngay.
      if (!RETRYABLE_FILE_SYSTEM_ERROR_CODES.has(error?.code) ||
        operationAttemptNumber === maximumOperationAttempts) {
        throw error;
      }
      const retryDelayMilliseconds = Math.min(
        initialRetryDelayMilliseconds * 2 ** (operationAttemptNumber - 1),
        maximumRetryDelayMilliseconds,
      );
      // Atomics.wait chặn luồng hiện tại trong khoảng ngắn trước lượt kế tiếp.
      if (retryDelayMilliseconds > 0) {
        Atomics.wait(SYNCHRONOUS_RETRY_DELAY_SHARED_CELL, 0, 0, retryDelayMilliseconds);
      }
      operationAttemptNumber++;
    }
  }
}

/**
 * Kiểm tra điều kiện an toàn trước mỗi lần sửa rồi chỉ thử lại lỗi phát sinh từ thao tác sửa.
 * @param safetyCheckBeforeMutation Hàm do bên gọi truyền vào để kiểm tra trước khi sửa.
 *   Truyền null nếu thao tác tự kiểm tra.
 * @param fileSystemMutationToRun Thao tác sửa đồng bộ, chẳng hạn xóa tệp cần hoàn tác.
 * @returns Giá trị của lần sửa thành công.
 * @throws Lỗi từ safetyCheckBeforeMutation dừng ngay; lỗi thao tác sửa theo quy tắc thử lại ở trên.
 */
function runFileSystemMutationWithSafetyCheck(safetyCheckBeforeMutation, fileSystemMutationToRun) {
  // Dấu riêng giúp phân biệt lỗi kiểm tra với lỗi thao tác sửa có cùng mã EBUSY.
  const safetyCheckFailureMarker = Symbol('safety check failed');
  // Giữ nguyên lỗi kiểm tra để ném lại sau khi bộ thử lại nhận ra dấu riêng phía trên.
  let safetyCheckFailure;

  /**
   * Chạy một lượt kiểm tra và sửa; dấu riêng giúp phân biệt lỗi kiểm tra với lỗi sửa cùng mã.
   * @returns Giá trị do thao tác sửa trả về.
   */
  function runOneGuardedMutationAttempt() {
    // Lỗi kiểm tra được đánh dấu riêng để bộ thử lại không nhầm nó với lỗi từ thao tác sửa.
    try {
      // Kiểm tra lại danh tính và quyền ngay trước mỗi lần sửa, kể cả sau thời gian chờ thử lại.
      safetyCheckBeforeMutation?.();
    } catch (error) {
      // Nếu bước kiểm tra cũng ném EBUSY, không để bộ thử lại hiểu nhầm đó là lỗi từ thao tác sửa.
      safetyCheckFailure = error;
      throw safetyCheckFailureMarker;
    }
    return fileSystemMutationToRun();
  }

  try {
    return retryFileSystemOperationOnTransientError(runOneGuardedMutationAttempt);
  } catch (error) {
    // Khôi phục lỗi gốc của bước kiểm tra; chỉ lỗi từ thao tác sửa mới được thử lại.
    if (error === safetyCheckFailureMarker) throw safetyCheckFailure;
    throw error;
  }
}

/**
 * Yêu cầu hệ điều hành lưu thay đổi tên trong thư mục khi nền tảng hỗ trợ thao tác này.
 * Windows được bỏ qua; EINVAL, ENOTSUP và EOPNOTSUPP nghĩa là hệ thống tệp không hỗ trợ fsync thư mục.
 * @param directoryPath Thư mục vừa có thay đổi tên hoặc nội dung mục con.
 * @returns Không có giá trị.
 * @throws Lỗi mở, đồng bộ hoặc đóng thư mục ngoài ba mã không hỗ trợ đã nêu.
 */
function syncDirectoryChanges(directoryPath) {
  // Windows không cho mở thư mục để gọi fsync theo cách này; các nền tảng khác tiếp tục đồng bộ thư mục.
  if (isWindows) return;
  const directoryFileDescriptor = fileSystem.openSync(directoryPath, 'r');
  // Dù fsync thành công hay lỗi, finally vẫn đóng thư mục đã mở.
  try {
    fileSystem.fsyncSync(directoryFileDescriptor);
  } catch (error) {
    // EINVAL, ENOTSUP và EOPNOTSUPP báo hệ thống tệp không hỗ trợ fsync thư mục; lỗi khác vẫn được chuyển lên.
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
  } finally {
    fileSystem.closeSync(directoryFileDescriptor);
  }
}

/**
 * So sánh danh tính hai mục trên đĩa bằng thiết bị và số nhận diện tệp.
 * dev cho biết thiết bị chứa tệp; ino nhận diện tệp trên thiết bị đó.
 * @param firstFileInformation Thông tin ban đầu của tệp.
 * @param secondFileInformation Thông tin tệp đọc lại từ đường dẫn hiện tại.
 * @returns true nếu cả hai thông tin tồn tại và có cùng dev cùng ino.
 */
function hasSameFileSystemObjectIdentity(firstFileInformation, secondFileInformation) {
  return firstFileInformation && secondFileInformation &&
    firstFileInformation.dev === secondFileInformation.dev &&
    firstFileInformation.ino === secondFileInformation.ino;
}

/**
 * Xác nhận tệp tạm nằm trong đúng thư mục và có tên đúng mẫu trước khi mở.
 * @param expectedDirectory Thư mục chứa tệp tạm.
 * @param requestedTemporaryPath Đường dẫn tạm do bên gọi truyền hoặc Harness vừa sinh.
 * @param acceptsTemporaryName Hàm kiểm tra tên tệp tạm.
 * @returns Đường dẫn tuyệt đối đã được kiểm tra.
 * @throws ERR_INVALID_ARG_VALUE nếu tệp tạm ở thư mục khác hoặc sai mẫu tên.
 */
function resolveTemporaryPathInDirectory(expectedDirectory, requestedTemporaryPath, acceptsTemporaryName) {
  const absoluteTemporaryPath = filePath.resolve(requestedTemporaryPath);
  // Tệp tạm phải ở cùng thư mục và có tên được nhận diện để thao tác không ghi ra đường dẫn khác.
  if (normalizePathForComparison(filePath.dirname(absoluteTemporaryPath)) !==
    normalizePathForComparison(expectedDirectory) ||
    !acceptsTemporaryName(filePath.basename(absoluteTemporaryPath))) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { path: requestedTemporaryPath });
  }
  return absoluteTemporaryPath;
}

/**
 * Ghi hết byte xuống số hiệu tệp đang mở, tiếp tục nếu Node.js mới ghi được một phần.
 * @param fileDescriptor Số hiệu Node.js dùng để thao tác với tệp đang mở.
 * @param byteBuffer Nội dung cần ghi.
 * @returns Không có giá trị.
 * @throws EIO nếu hệ điều hành không ghi thêm byte nào.
 */
function writeAllBytesToFileDescriptor(fileDescriptor, byteBuffer) {
  let byteOffset = 0;
  // Tiếp tục từ byte kế tiếp cho tới khi toàn bộ nội dung đã được Node.js ghi xuống tệp.
  for (; byteOffset < byteBuffer.length;) {
    const writtenByteCount = fileSystem.writeSync(
      fileDescriptor,
      byteBuffer,
      byteOffset,
      byteBuffer.length - byteOffset,
    );
    // EIO báo thao tác ghi không tiến thêm byte nào; nếu tiếp tục lặp, luồng sẽ không bao giờ kết thúc.
    if (writtenByteCount < 1) throw createFileSystemError('EIO');
    byteOffset += writtenByteCount;
  }
}

/**
 * Ghi đủ dữ liệu vào tệp tạm cùng thư mục rồi đổi tên thay tệp đích.
 * @param targetPath Đường dẫn tệp cần tạo hoặc thay nội dung.
 * @param content Chuỗi hoặc Buffer cần ghi.
 * @param [options] Tên tệp tạm, quyền tệp và callback trong lúc ghi.
 * @param [options.tempPath] Tệp tạm .ah_tmp__... trong cùng thư mục; mặc định sinh tên mới.
 * @param [options.mode] Quyền tệp trên hệ điều hành ngoài Windows.
 * @param [options.onTempCreated] Nhận đường dẫn và `stat` sau khi tạo tệp tạm, trước khi ghi byte.
 * @param [options.beforeCommit] Kiểm tra trước mỗi lần đổi tên; lỗi từ callback dừng thao tác.
 * @throws ERR_INVALID_ARG_VALUE nếu dữ liệu hoặc đường dẫn tạm sai; lỗi ghi và đổi tên tới bên gọi.
 */
function writeFileAtomicallyOnSameVolume(targetPath, content, {
  tempPath: requestedTemporaryPath,
  mode: requestedFileMode,
  beforeCommit: verifyBeforeCommit,
  onTempCreated: notifyTemporaryFileCreated,
} = {}) {
  // Chỉ nhận Buffer hoặc chuỗi để Buffer.from giữ nguyên kiểu dữ liệu được hỗ trợ.
  if (!Buffer.isBuffer(content) && typeof content !== 'string') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const absoluteTargetPath = filePath.resolve(targetPath);
  const targetDirectory = filePath.dirname(absoluteTargetPath);
  const temporaryFilePath = resolveTemporaryPathInDirectory(
    targetDirectory,
    requestedTemporaryPath ?? filePath.join(targetDirectory, createWriteTemporaryFileName()),
    isWriteTemporaryFileName,
  );
  // Tệp tạm phải có tên riêng; nếu trùng đích, thao tác có thể xóa chính tệp cần giữ.
  if (normalizePathForComparison(temporaryFilePath) ===
    normalizePathForComparison(absoluteTargetPath)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { path: temporaryFilePath });
  }

  // Giữ dev/ino từ lúc mở để kiểm tra và dọn dẹp chỉ tác động đúng tệp Harness vừa tạo.
  let originalTemporaryFileInformation;

  /**
   * Xác nhận tệp tạm vẫn là tệp đã tạo trước khi thay tệp đích.
   * Harness gọi lại sau mỗi lần chờ; callback beforeCommit cũng chạy ở từng lượt thử.
   * @returns Không có giá trị nếu tệp còn đúng danh tính.
   * @throws ERR_FS_UNSAFE_PATH nếu tệp tạm đã bị thay; lỗi của beforeCommit được chuyển nguyên vẹn.
   */
  function verifyTemporaryFileBeforeCommit() {
    const currentTemporaryFileInformation =
      readFileStatusOrNullWhenMissing(temporaryFilePath, { bigint: true });
    // Từ chối nếu một tiến trình đã thay tệp tạm sau khi Harness tạo nó.
    if (!hasSameFileSystemObjectIdentity(
      originalTemporaryFileInformation,
      currentTemporaryFileInformation,
    )) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: temporaryFilePath });
    }
    verifyBeforeCommit?.();
  }

  /**
   * Đổi tên tệp tạm để thay tệp đích sau khi các kiểm tra trước commit đã qua.
   * @returns Giá trị do fileSystem.renameSync trả về, hiện là undefined.
   */
  function renameTemporaryFileToTarget() {
    return fileSystem.renameSync(temporaryFilePath, absoluteTargetPath);
  }

  try {
    // Cờ wx chỉ tạo tệp mới; nếu một tệp đã chiếm tên tạm thì thao tác dừng và không ghi đè nó.
    const temporaryFileDescriptor = fileSystem.openSync(temporaryFilePath, 'wx', 0o666);
    // Đóng tệp trước khi đổi tên, kể cả khi callback hoặc thao tác ghi ném lỗi.
    try {
      originalTemporaryFileInformation =
        fileSystem.fstatSync(temporaryFileDescriptor, { bigint: true });
      notifyTemporaryFileCreated?.({
        tempPath: temporaryFilePath,
        stat: originalTemporaryFileInformation,
      });
      writeAllBytesToFileDescriptor(temporaryFileDescriptor, Buffer.from(content));
      // Đặt mode chỉ trên hệ điều hành khác Windows; Windows giữ quyền mặc định như trước.
      if (!isWindows && requestedFileMode != null) {
        fileSystem.fchmodSync(temporaryFileDescriptor, requestedFileMode);
      }
      fileSystem.fsyncSync(temporaryFileDescriptor);
    } finally {
      // Đóng số hiệu tệp đang mở sau fsyncSync và trước khi đổi tên tệp tạm.
      fileSystem.closeSync(temporaryFileDescriptor);
    }

    runFileSystemMutationWithSafetyCheck(
      verifyTemporaryFileBeforeCommit,
      renameTemporaryFileToTarget,
    );
  } catch (error) {
    // Chỉ có thể nhận diện tệp tạm để dọn nếu fstatSync đã lưu danh tính của nó.
    if (originalTemporaryFileInformation) {
      // Đọc lại danh tính trước khi dọn để không xóa mục khác nếu đường dẫn tạm đã bị thay.
      try {
        // Chỉ xóa tệp tạm nếu dev/ino còn khớp; đường dẫn có thể đã bị tiến trình khác thay thế.
        const currentTemporaryFileInformation =
          readFileStatusOrNullWhenMissing(temporaryFilePath, { bigint: true });
        // Chỉ xóa khi đường dẫn vẫn thuộc đúng tệp tạm Harness vừa tạo.
        if (hasSameFileSystemObjectIdentity(
          originalTemporaryFileInformation,
          currentTemporaryFileInformation,
        )) {
          fileSystem.unlinkSync(temporaryFilePath);
        }
      } catch (cleanupError) {
        // ENOENT nghĩa là tệp tạm đã được đổi tên hoặc xóa; lỗi dọn khác để lại tempPath cho bên gọi xem xét.
        // Chỉ gắn tempPath khi lỗi gốc là object để giữ nguyên cách báo lỗi hiện tại.
        if (cleanupError.code !== 'ENOENT' && error && typeof error === 'object') {
          error.tempPath = temporaryFilePath;
        }
      }
    }
    throw error;
  }
}

/**
 * Đọc danh tính tại đường dẫn và từ chối thư mục, liên kết tượng trưng hoặc mục đặc biệt.
 * @param filePathToCheck Đường dẫn tệp cần xác nhận.
 * @returns Thông tin tệp với số dev và ino dạng bigint.
 * @throws ERR_FS_UNSAFE_PATH nếu mục không phải tệp thường.
 */
function requireRegularFileAtPath(filePathToCheck) {
  const fileInformation = fileSystem.lstatSync(filePathToCheck, { bigint: true });
  // Tệp phải là mục thường; Symlink có thể dẫn ra ngoài workspace và mục đặc biệt không phải nội dung tệp.
  if (!fileInformation.isFile() || fileInformation.isSymbolicLink()) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: filePathToCheck });
  }
  return fileInformation;
}

/**
 * Tìm tên thật đang khớp với một đường dẫn, kể cả khác hoa/thường trên Windows.
 * @param filePathToMatch Đường dẫn cần dò trong thư mục cha.
 * @returns Tên khớp trên đĩa; trả mảng rỗng nếu mục chưa có.
 */
function findMatchingFileNames(filePathToMatch) {
  const requestedFileName = filePath.basename(filePathToMatch);
  // Hệ điều hành phân biệt hoa/thường chỉ cần kiểm tra đúng đường dẫn được yêu cầu.
  if (!isWindows) {
    return readFileStatusOrNullWhenMissing(filePathToMatch) ? [requestedFileName] : [];
  }

  const matchingFileNames = [];
  // Windows có thể cho thư mục bất thường chứa hai tên chỉ khác hoa/thường.
  // Thu thập mọi tên khớp để phát hiện xung đột trước khi đổi tên.
  for (const directoryEntryName of fileSystem.readdirSync(filePath.dirname(filePathToMatch))) {
    // Giữ lại từng tên trên đĩa có cùng cách viết không phân biệt hoa/thường.
    if (normalizePathForComparison(directoryEntryName) ===
      normalizePathForComparison(requestedFileName)) {
      matchingFileNames.push(directoryEntryName);
    }
  }
  return matchingFileNames;
}

// caseReservations là bảng tra cứu (Map) duy nhất giữ byte và callback theo đường dẫn tạm giữa hai lần đổi tên.
const caseReservations = new Map();

/**
 * Gắn byte và callback khôi phục vào tên tệp đệm trước khi bắt đầu đổi hoa/thường trên Windows.
 * @param temporaryPath Đường dẫn tệp đệm mà renameCaseAware sẽ tạo.
 * @param reservationBytes Byte cần ghi vào tệp đệm để nhật ký có thể nhận ra trạng thái giữa hai bước.
 * @param beforeFirstRename Callback ghi dấu chuẩn bị trước lần đổi tên nguồn đầu tiên.
 *   Lượt thử lại có thể gọi callback này thêm lần nữa.
 * @returns Hàm gỡ đúng mục giữ chỗ này; bên gọi gọi khi hoàn tất hoặc khi dừng giao dịch.
 * @throws ERR_FS_TARGET_EXISTS nếu một giao dịch khác đã giữ cùng đường dẫn tạm.
 */
function registerWindowsCaseRenameReservation(temporaryPath, reservationBytes, beforeFirstRename) {
  const normalizedReservationPath =
    normalizePathForComparison(filePath.resolve(temporaryPath));
  // Cùng một tên tạm không thể thuộc hai lần khôi phục đang diễn ra.
  if (caseReservations.has(normalizedReservationPath)) {
    throw createFileSystemError('ERR_FS_TARGET_EXISTS', { path: temporaryPath });
  }
  caseReservations.set(normalizedReservationPath, {
    bytes: reservationBytes,
    beforeFirstRename,
  });

  /**
   * Gỡ đúng mục giữ chỗ đã đăng ký để giao dịch sau có thể dùng lại đường dẫn này.
   * @returns true nếu mục đã được gỡ; false nếu bên gọi đã gỡ trước đó.
   */
  function unregisterWindowsCaseRenameReservation() {
    return caseReservations.delete(normalizedReservationPath);
  }

  return unregisterWindowsCaseRenameReservation;
}

/**
 * Đổi tên tệp; trên Windows, đổi hoa/thường đi qua tên đệm để hệ thống không xem là cùng tên.
 * @param fromPath Đường dẫn nguồn hiện có.
 * @param toPath Đường dẫn đích.
 * @param [options] Tên tệp đệm và callback trước hoặc sau từng lần đổi tên.
 * @param [options.tempPath] Tên tạm giúp nhật ký nhận biết bước đổi tên, chẳng hạn App.js thành app.js.
 * @param [options.beforeRename] Nhận nguồn và đích trước mỗi lần thử; lỗi từ callback dừng thao tác.
 * @param [options.afterRename] Nhận nguồn và đích sau mỗi lần đổi tên thành công.
 * @param [options.reservationBytes] Byte ghi vào tệp đệm để nhật ký nhận diện trạng thái giữa hai bước.
 * @throws ERR_FS_TARGET_EXISTS nếu tên đích đã có mục; ERR_FS_CASE_RENAME_INCOMPLETE nếu không thể khôi phục tên nguồn.
 */
function renamePathWithWindowsCaseHandling(fromPath, toPath, {
  tempPath: requestedTemporaryPath,
  beforeRename: verifyBeforeRename,
  afterRename: notifyAfterRename,
  reservationBytes: recoveryReservationBytes = null,
} = {}) {
  // Buffer chứa dấu phục hồi có thể nằm trên đĩa giữa hai lần rename nên phải giữ đúng kiểu byte.
  if (recoveryReservationBytes !== null &&
    !(recoveryReservationBytes instanceof Uint8Array)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const sourcePath = filePath.resolve(fromPath);
  const destinationPath = filePath.resolve(toPath);
  const sourceDirectory = filePath.dirname(sourcePath);
  const originalSourceFileInformation = requireRegularFileAtPath(sourcePath);
  // Bên gọi có thể yêu cầu giữ nguyên đường dẫn; vẫn xác nhận nguồn như trước.
  if (sourcePath === destinationPath) return;

  // Windows không thể tin rằng đổi hoa/thường trực tiếp tạo ra tên mới; cần qua một tên đệm duy nhất.
  const isCaseOnlyRename = isWindows &&
    normalizePathForComparison(sourcePath) === normalizePathForComparison(destinationPath) &&
    normalizePathForComparison(sourceDirectory) ===
      normalizePathForComparison(filePath.dirname(destinationPath));

  /**
   * Xác nhận đường dẫn vẫn trỏ đúng tệp đã được kiểm tra ban đầu.
   * @param checkedSourcePath Đường dẫn đang được dùng làm nguồn cho bước rename.
   * @param expectedFileInformation Danh tính dev/ino cần giữ nguyên.
   * @returns Không có giá trị.
   * @throws ERR_FS_UNSAFE_PATH nếu tên thật hoặc danh tính tệp đã đổi.
   */
  function verifySourceFileIdentity(checkedSourcePath, expectedFileInformation) {
    const expectedFileName = filePath.basename(checkedSourcePath);
    // Cả tên trên đĩa lẫn dev/ino phải khớp để không đổi nhầm tệp đã bị thay.
    if (!findMatchingFileNames(checkedSourcePath).includes(expectedFileName) ||
      !hasSameFileSystemObjectIdentity(
        requireRegularFileAtPath(checkedSourcePath),
        expectedFileInformation,
      )) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: checkedSourcePath });
    }
  }

  // Nếu callback trước rename tự dừng, không tự ý đổi ngược một quyết định của bên gọi.
  let hasRenameCallbackFailed = false;

  /**
   * Chạy một bước đổi tên với kiểm tra trước từng retry và callback sau khi thành công.
   * @param checkedSourcePath Đường dẫn nguồn của bước này.
   * @param checkedDestinationPath Đường dẫn đích của bước này.
   * @param verifyRenameConditions Kiểm tra danh tính và chỗ trống trước mỗi lần thử.
   * @returns Không có giá trị.
   * @throws Lỗi kiểm tra, callback hoặc rename được chuyển cho bên gọi.
   */
  function renamePathWithCallbacks(
    checkedSourcePath,
    checkedDestinationPath,
    verifyRenameConditions,
  ) {
    /**
     * Kiểm tra trạng thái rồi gọi callback trước mỗi lần thử đổi tên.
     * Callback chạy lại sau lỗi tạm thời để bên gọi có thể kiểm tra trạng thái mới.
     */
    function verifyBeforeThisRenameAttempt() {
      verifyRenameConditions();
      // beforeRename chạy sau kiểm tra danh tính ở từng lượt; lỗi của bên gọi dừng toàn bộ lần đổi tên.
      try {
        verifyBeforeRename?.(checkedSourcePath, checkedDestinationPath);
      } catch (error) {
        // Ghi nhận lỗi callback để nhánh xử lý bước hai không tự hoàn nguyên theo ý mình.
        hasRenameCallbackFailed = true;
        throw error;
      }
    }

    /**
     * Yêu cầu Node.js đổi tên sau khi kiểm tra và callback trước rename đã qua.
     * @returns Giá trị do fileSystem.renameSync trả về, hiện là undefined.
     */
    function performRename() {
      return fileSystem.renameSync(checkedSourcePath, checkedDestinationPath);
    }

    runFileSystemMutationWithSafetyCheck(verifyBeforeThisRenameAttempt, performRename);
    notifyAfterRename?.(checkedSourcePath, checkedDestinationPath);
  }

  /**
   * Từ chối nếu tên đích đã có mục; chỉ bỏ qua tên nguồn trong lần đổi hoa/thường.
   * @param destinationPathToCheck Đường dẫn đích đang chuẩn bị dùng.
   * @param [ignoredFileName] Tên nguồn được phép còn thấy trong lần đổi hoa/thường.
   * @returns Không có giá trị nếu đích còn trống.
   * @throws ERR_FS_TARGET_EXISTS nếu phát hiện tên khác đang chiếm đích.
   */
  function requireEmptyDestination(destinationPathToCheck, ignoredFileName) {
    // Duyệt các tên khớp để phát hiện cả xung đột hoa/thường trên Windows.
    for (const matchingFileName of findMatchingFileNames(destinationPathToCheck)) {
      // Chỉ bỏ qua tên nguồn đã cho phép trong đổi tên khác chữ hoa/thường.
      if (matchingFileName !== ignoredFileName) {
        throw createFileSystemError('ERR_FS_TARGET_EXISTS', {
          path: destinationPathToCheck,
        });
      }
    }
  }

  if (!isCaseOnlyRename) {
    // Tên khác nhau hoặc hệ điều hành không phải Windows có thể đổi trực tiếp sau khi kiểm tra nguồn và đích.
    /**
     * Kiểm tra nguồn còn nguyên và đích chưa bị chiếm trước khi đổi tên trực tiếp.
     * @returns Không có giá trị nếu hai đường dẫn còn hợp lệ.
     */
    function verifyDirectRenameConditions() {
      verifySourceFileIdentity(sourcePath, originalSourceFileInformation);
      requireEmptyDestination(destinationPath);
    }

    renamePathWithCallbacks(sourcePath, destinationPath, verifyDirectRenameConditions);
    return;
  }

  // Đổi hoa/thường chỉ được thực hiện trong chính thư mục nguồn, không chuyển tệp sang thư mục khác.
  if (sourceDirectory !== filePath.dirname(destinationPath)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const originalSourceFileName = filePath.basename(sourcePath);
  requireEmptyDestination(destinationPath, originalSourceFileName);

  /**
   * Xác nhận tên đệm có đúng phần đuôi và vẫn bắt đầu bằng tên tệp nguồn.
   * @param temporaryFileName Tên cuối của tệp đệm do bên gọi truyền hoặc Harness tạo.
   * @returns true nếu tên dành riêng này thuộc đúng tệp nguồn đang đổi hoa/thường.
   */
  function isExpectedCaseRenameTemporaryFileName(temporaryFileName) {
    const hasValidTemporarySuffix = isCaseRenameTemporaryFileName(temporaryFileName);
    const hasOriginalSourcePrefix = temporaryFileName.startsWith(
      originalSourceFileName + '.__ah_case_tmp__',
    );
    return hasValidTemporarySuffix && hasOriginalSourcePrefix;
  }

  const temporaryCaseFilePath = resolveTemporaryPathInDirectory(
    sourceDirectory,
    requestedTemporaryPath ??
      filePath.join(sourceDirectory, createCaseRenameTemporaryFileName(originalSourceFileName)),
    isExpectedCaseRenameTemporaryFileName,
  );
  // Khôi phục có thể truyền sẵn byte; giao dịch đang chạy ưu tiên dữ liệu đã đăng ký trước đó.
  const registeredReservation = caseReservations.get(
    normalizePathForComparison(temporaryCaseFilePath),
  );
  const caseRenameReservationBytes =
    registeredReservation?.bytes ?? recoveryReservationBytes;
  // wx chỉ tạo tên đệm mới; nếu tên đã bị chiếm thì Node.js dừng thay vì ghi đè mục khác.
  const temporaryCaseFileDescriptor = fileSystem.openSync(temporaryCaseFilePath, 'wx');
  let temporaryCaseFileInformation;
  // Ghi dấu khôi phục vào tệp đệm nếu có; finally luôn đóng tệp trước khi đổi tên.
  try {
    temporaryCaseFileInformation =
      fileSystem.fstatSync(temporaryCaseFileDescriptor, { bigint: true });
  // Chỉ ghi byte phục hồi nếu giao dịch đã đăng ký chúng cho tên đệm.
    if (caseRenameReservationBytes?.length) {
      let byteOffset = 0;
      // Ghi hết dấu nhận diện vào tệp đệm; mỗi lần ghi chỉ tiến qua số byte đã được hệ điều hành nhận.
      while (byteOffset < caseRenameReservationBytes.length) {
        const remainingBytes = caseRenameReservationBytes.length - byteOffset;
        const writtenByteCount = fileSystem.writeSync(
          temporaryCaseFileDescriptor,
          caseRenameReservationBytes,
          byteOffset,
          remainingBytes,
          byteOffset,
        );
        // EIO báo không ghi thêm được byte; dừng để không lặp vô hạn với dấu phục hồi chưa đầy đủ.
        if (writtenByteCount < 1) throw createFileSystemError('EIO');
        byteOffset += writtenByteCount;
      }
      fileSystem.fsyncSync(temporaryCaseFileDescriptor);
    }
  } finally {
    // Đóng tệp đệm trước khi yêu cầu lưu thư mục hoặc bắt đầu đổi tên.
    fileSystem.closeSync(temporaryCaseFileDescriptor);
  }
  // Chỉ cần đồng bộ thư mục khi có byte phục hồi cần tồn tại qua sự cố giữa hai lần rename.
  if (caseRenameReservationBytes?.length) syncDirectoryChanges(sourceDirectory);

  // Thực hiện bước đầu; nếu lỗi, khối catch giữ hoặc dọn tên đệm theo dấu khôi phục.
  try {
    /**
     * Kiểm tra nguồn, tệp đệm, đích và dấu phục hồi trước lần đổi tên đầu tiên.
     * @returns Không có giá trị nếu nhật ký và các đường dẫn vẫn khớp.
     */
    function verifyFirstCaseRenameConditions() {
      verifySourceFileIdentity(sourcePath, originalSourceFileInformation);
      verifySourceFileIdentity(temporaryCaseFilePath, temporaryCaseFileInformation);
      requireEmptyDestination(destinationPath, originalSourceFileName);
      // Đọc lại dấu phục hồi để bảo đảm tiến trình khác chưa đổi byte sau lúc tạo tên đệm.
      if (caseRenameReservationBytes?.length &&
        !readRegularFile(temporaryCaseFilePath, temporaryCaseFileInformation)
          .equals(caseRenameReservationBytes)) {
        throw createFileSystemError('ERR_FS_UNSAFE_PATH', {
          path: temporaryCaseFilePath,
        });
      }
      // Nhật ký ghi trạng thái chuẩn bị sau các kiểm tra byte và trước khi nguồn rời tên ban đầu.
      registeredReservation?.beforeFirstRename();
    }

    renamePathWithCallbacks(
      sourcePath,
      temporaryCaseFilePath,
      verifyFirstCaseRenameConditions,
    );
  } catch (error) {
    // Giữ tệp có dấu phục hồi để nhật ký phân loại được trạng thái nếu tiến trình dừng giữa hai lần rename.
    if (!caseRenameReservationBytes?.length &&
      hasSameFileSystemObjectIdentity(
        temporaryCaseFileInformation,
        readFileStatusOrNullWhenMissing(temporaryCaseFilePath, { bigint: true }),
      )) {
      fileSystem.unlinkSync(temporaryCaseFilePath);
    }
    throw error;
  }

  try {
    /**
     * Kiểm tra lại tệp ở tên đệm và xác nhận tên đích còn trống trước bước hai.
     * @returns Không có giá trị nếu danh tính và tên đích còn hợp lệ.
     */
    function verifySecondCaseRenameConditions() {
      verifySourceFileIdentity(temporaryCaseFilePath, originalSourceFileInformation);
      requireEmptyDestination(destinationPath);
    }

    renamePathWithCallbacks(
      temporaryCaseFilePath,
      destinationPath,
      verifySecondCaseRenameConditions,
    );
  } catch (error) {
    // Lỗi từ beforeRename là quyết định của bên gọi; Harness giữ trạng thái thay vì tự đổi ngược tên.
    // Không hoàn nguyên nếu callback đã yêu cầu dừng tại một trong các lượt thử.
    if (hasRenameCallbackFailed) throw error;
    // Thử đưa tệp từ tên đệm về nguồn; nếu không được, báo lỗi kèm tempPath để khôi phục sau.
    try {
      /**
       * Kiểm tra điều kiện rồi hoàn nguyên tên đệm về nguồn nếu bước hai không hoàn tất.
       * @returns Không có giá trị nếu nguồn còn trống và tệp đệm còn đúng danh tính.
       */
      function verifyCaseRenameRollbackConditions() {
        verifySourceFileIdentity(temporaryCaseFilePath, originalSourceFileInformation);
        requireEmptyDestination(sourcePath);
      }

      /**
       * Đưa tệp từ tên đệm về lại tên nguồn sau khi kiểm tra đã qua.
       * @returns Giá trị do fileSystem.renameSync trả về, hiện là undefined.
       */
      function returnTemporaryFileToOriginalPath() {
        return fileSystem.renameSync(temporaryCaseFilePath, sourcePath);
      }

      runFileSystemMutationWithSafetyCheck(
        verifyCaseRenameRollbackConditions,
        returnTemporaryFileToOriginalPath,
      );
    } catch {
      // Nếu hoàn nguyên cũng thất bại, giữ tên đệm trên đĩa và gắn nó vào lỗi để nhật ký có thể xử lý tiếp.
      throw createFileSystemError(
        'ERR_FS_CASE_RENAME_INCOMPLETE',
        { tempPath: temporaryCaseFilePath },
        error,
      );
    }
    throw error;
  }
}

/**
 * Kiểm tra nội dung có byte `0x00`, dấu thường gặp trong ảnh và tệp thực thi.
 * @param byteBuffer Byte cần kiểm tra.
 * @returns true nếu có ít nhất một byte `0x00`.
 */
function containsNullByte(byteBuffer) {
  return byteBuffer.includes(0x00);
}

/**
 * Phân loại nội dung nhị phân để bên gọi không cố giải mã nó thành văn bản.
 * @param byteBuffer Byte vừa đọc từ tệp.
 * @returns true nếu có byte `0x00` hoặc không phải UTF-8 hợp lệ.
 */
function isBinaryOrInvalidUtf8(byteBuffer) {
  return containsNullByte(byteBuffer) || !isUtf8(byteBuffer);
}

/**
 * Đọc dấu BOM UTF-8 và kiểu xuống dòng để khi Harness ghi lại tệp vẫn giữ định dạng của Owner.
 * @param byteBuffer Byte vừa đọc từ tệp.
 * @returns hasBom cho biết có dấu BOM; eol là CRLF hoặc LF theo lần xuống dòng đầu tiên.
 * @throws ERR_INVALID_ARG_VALUE nếu đầu vào không phải Buffer; ERR_FS_INVALID_TEXT nếu byte không phải văn bản UTF-8.
 */
function detectTextFileFormat(byteBuffer) {
  // Hàm này chỉ nhận Buffer vì các vị trí byte dùng để nhận BOM và xuống dòng.
  if (!Buffer.isBuffer(byteBuffer)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  // Tệp nhị phân hoặc UTF-8 lỗi không có định dạng văn bản hợp lệ để giữ lại.
  if (isBinaryOrInvalidUtf8(byteBuffer)) {
    throw createFileSystemError('ERR_FS_INVALID_TEXT');
  }

  const hasByteOrderMark = byteBuffer[0] === 0xef &&
    byteBuffer[1] === 0xbb &&
    byteBuffer[2] === 0xbf;
  const firstLineFeedIndex = byteBuffer.indexOf(10);
  // Chỉ nhận CRLF khi byte trước lần xuống dòng đầu tiên là carriage return; trường hợp khác dùng LF.
  const lineEndingStyle = firstLineFeedIndex > 0 &&
    byteBuffer[firstLineFeedIndex - 1] === 13
    ? 'CRLF'
    : 'LF';
  return { hasBom: hasByteOrderMark, eol: lineEndingStyle };
}

/**
 * Chuẩn hóa văn bản về LF và bỏ BOM đầu tệp để hai bản không khác nhau chỉ vì định dạng xuống dòng.
 * @param textContent Nội dung UTF-8 đã được đổi thành chuỗi.
 * @returns Chuỗi không có BOM đầu và dùng LF thay cho CRLF.
 */
function normalizeTextLineEndingsWithoutBom(textContent) {
  return textContent.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
}

/**
 * Đưa BOM và kiểu xuống dòng ban đầu trở lại trước khi ghi văn bản xuống đĩa.
 * @param lineFeedText Nội dung đã chuẩn hóa sang LF.
 * @param textFormat Thông tin định dạng do detectTextFormat trả về.
 * @param textFormat.hasBom Cho biết đầu tệp gốc có BOM UTF-8 hay không.
 * @param textFormat.eol Kiểu xuống dòng gốc: LF hoặc CRLF.
 * @returns Văn bản có BOM và kiểu xuống dòng đã chọn.
 * @throws ERR_INVALID_ARG_VALUE nếu BOM không phải boolean hoặc kiểu xuống dòng không được hỗ trợ.
 */
function applyOriginalTextFileFormat(lineFeedText, {
  hasBom: hasByteOrderMark,
  eol: lineEndingStyle,
}) {
  // Từ chối định dạng thiếu hoặc không thuộc hai kiểu xuống dòng mà Harness hỗ trợ.
  if (typeof hasByteOrderMark !== 'boolean' ||
    !['LF', 'CRLF'].includes(lineEndingStyle)) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  // Chuyển LF về CRLF chỉ khi tệp gốc dùng cặp ký tự đó.
  const textWithOriginalLineEndings = lineEndingStyle === 'CRLF'
    ? lineFeedText.replaceAll('\n', '\r\n')
    : lineFeedText;
  return (hasByteOrderMark ? '\uFEFF' : '') + textWithOriginalLineEndings;
}

/**
 * Mô tả tệp để so sánh nội dung và định dạng giữa hai ảnh chụp workspace.
 * @param relativeFilePath Đường dẫn tương đối dùng trong ảnh chụp.
 * @param fileBytes Byte gốc vừa đọc từ đĩa.
 * @returns kind, path, mã băm gốc, kích thước, loại nội dung và định dạng văn bản nếu đọc được.
 */
function describeFileContent(relativeFilePath, fileBytes) {
  const rawSha256 = calculateSha256Hash(fileBytes);
  const isBinary = isBinaryOrInvalidUtf8(fileBytes);
  // Chỉ tệp văn bản có BOM hoặc kiểu xuống dòng; tệp nhị phân nhận giá trị trung tính.
  const originalTextFormat = isBinary
    ? { hasBom: false, eol: null }
    : detectTextFileFormat(fileBytes);
  // Hash chuẩn hóa chỉ hữu ích cho văn bản; tệp nhị phân chỉ giữ mã băm byte gốc.
  const normalizedSha256 = isBinary
    ? null
    : calculateSha256Hash(normalizeTextLineEndingsWithoutBom(fileBytes.toString('utf8')));
  return {
    kind: 'file',
    path: relativeFilePath,
    rawSha256,
    isBinary,
    ...originalTextFormat,
    size: fileBytes.length,
    normalizedSha256,
  };
}

const windowsReparsePointCheckScript = String.raw`
$ErrorActionPreference = 'Stop'
# Nếu lệnh PowerShell lỗi, catch trả mã khác 0 để Node.js từ chối kết quả.
try {
  [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
  $pathsToCheck = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  # Gửi một dòng cho mỗi đường dẫn để Node.js ghép kết quả đúng thứ tự đầu vào.
  foreach ($pathToCheck in @($pathsToCheck)) {
    # ReparsePoint đánh dấu Symlink hoặc Junction đã được giải nghĩa ở đầu module.
    if ([IO.File]::GetAttributes([string]$pathToCheck) -band [IO.FileAttributes]::ReparsePoint) {
      [Console]::WriteLine('1')
    } else {
      # Giá trị 0 cho biết Windows không xem đường dẫn này là reparse point.
      [Console]::WriteLine('0')
    }
  }
} catch {
  # Báo thất bại để Node.js từ chối kết quả thiếu hoặc không đầy đủ.
  exit 1
}
`;

/**
 * Tìm đường dẫn Windows chuyển hướng qua Symlink hoặc Junction.
 * Symlink trỏ tới một mục khác; Junction là lối tắt thư mục do Windows tạo.
 * @param pathsToInspect Các đường dẫn đã kiểm tra bằng node:fs.
 * @returns Set chứa những đường dẫn PowerShell xác nhận là reparse point.
 * @throws ERR_WORKSPACE_REPARSE_CHECK_FAILED nếu PowerShell lỗi hoặc trả số dòng không khớp đầu vào.
 */
function findWindowsReparsePoints(pathsToInspect) {
  // Hệ điều hành khác không có reparse point; danh sách rỗng cũng không cần mở PowerShell.
  if (!isWindows || pathsToInspect.length === 0) return new Set();

  const systemDriveRoot = filePath.parse(process.execPath).root;
  const windowsSystemDirectory = process.env.SystemRoot ||
    filePath.join(systemDriveRoot, 'Windows');
  const powerShellExecutablePath = filePath.join(
    windowsSystemDirectory,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  // SystemRoot và đường dẫn WindowsPowerShell là vị trí do Windows quy định; shell:false giữ nguyên từng đối số.
  const powerShellResult = spawnSync(
    powerShellExecutablePath,
    ['-NoProfile', '-NonInteractive', '-Command', windowsReparsePointCheckScript],
    {
      // Workspace vật lý dài 269 ký tự: File.GetAttributes(path thường) ném DirectoryNotFoundException, còn namespace trả Archive.
      input: JSON.stringify(pathsToInspect.map((absolutePath) => filePath.toNamespacedPath(absolutePath))),
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: REPARSE_POINT_CHECK_TIMEOUT_MILLISECONDS,
      maxBuffer: Math.max(
        MINIMUM_REPARSE_POINT_CHECK_OUTPUT_BYTES,
        pathsToInspect.length * 4,
      ),
    },
  );
  // PowerShell in một dòng 1/0 cho từng mục; đầu ra khác số dòng hoặc ký tự báo kiểm tra không tin cậy.
  const reparsePointCheckResults = powerShellResult.stdout?.trim().split(/\r?\n/) ?? [];
  // Chỉ nhận kết quả 0/1; một dòng lỗi hoặc thiếu dòng có thể khiến đường dẫn Windows bị lọt qua.
  const hasValidReparsePointCheckResults = !powerShellResult.error &&
    powerShellResult.status === 0 &&
    reparsePointCheckResults.length === pathsToInspect.length &&
    reparsePointCheckResults.every((checkResult) => /^[01]$/.test(checkResult));
  // Từ chối toàn bộ kết quả nếu PowerShell lỗi, thiếu dòng hoặc trả giá trị ngoài 0/1.
  if (!hasValidReparsePointCheckResults) {
    throw createFileSystemError(
      'ERR_WORKSPACE_REPARSE_CHECK_FAILED',
      {},
      powerShellResult.error,
    );
  }

  const pathsWithReparsePoints = new Set();
  // Ghép từng dòng kết quả với đúng đường dẫn cùng vị trí trong đầu vào, rồi chỉ giữ các mục Windows chuyển hướng.
  for (let pathIndex = 0; pathIndex < pathsToInspect.length; pathIndex++) {
    // Chỉ dòng 1 cho biết Windows tìm thấy Symlink hoặc Junction tại vị trí này.
    if (reparsePointCheckResults[pathIndex] === '1') {
      pathsWithReparsePoints.add(pathsToInspect[pathIndex]);
    }
  }
  return pathsWithReparsePoints;
}

/**
 * Xác nhận thư mục gốc không phải Symlink rồi trả đường dẫn chuẩn trên đĩa.
 * @param rootDirectory Đường dẫn gốc mà bên gọi muốn dùng làm workspace.
 * @returns Đường dẫn vật lý của thư mục.
 * @throws ERR_FS_UNSAFE_PATH nếu đường dẫn đi qua Symlink hoặc không phải thư mục.
 *   Lỗi Node.js khác từ đường dẫn được chuyển nguyên vẹn.
 */
function requirePhysicalDirectory(rootDirectory) {
  const absoluteRootDirectory = filePath.resolve(rootDirectory);
  const physicalRootDirectory = fileSystem.realpathSync.native(absoluteRootDirectory);
  const rootFileInformation = fileSystem.lstatSync(physicalRootDirectory);
  const hasPhysicalRootChanged = normalizePathForComparison(absoluteRootDirectory) !==
    normalizePathForComparison(physicalRootDirectory);
  // realpathSync.native có thể trả thư mục khác nếu gốc đi qua Symlink; thư mục workspace phải giữ nguyên đường dẫn.
  if (hasPhysicalRootChanged ||
    !rootFileInformation.isDirectory() ||
    rootFileInformation.isSymbolicLink()) {
    throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: rootDirectory });
  }
  return physicalRootDirectory;
}

/**
 * Đi từng cấp từ thư mục gốc tới tệp và dừng ở mục thiếu, không an toàn hoặc trùng tên trên Windows.
 * @param rootDirectory Thư mục vật lý chứa workspace hoặc dữ liệu Harness.
 * @param relativePath Đường dẫn tương đối gồm các tên cách nhau bằng dấu gạch chéo.
 * @returns Thông tin kind, path, target và stat; mục thiếu trả path:null, còn xung đột trả collision:true.
 * @throws ERR_INVALID_ARG_VALUE nếu một đoạn trong relativePath không an toàn; lỗi đọc thư mục được chuyển cho bên gọi.
 */
function inspectTreePath(rootDirectory, relativePath) {
  const relativePathSegments = splitValidatedRelativePath(relativePath);
  const rootFileInformation = readFileStatusOrNullWhenMissing(rootDirectory);
  const rootIsPhysicalDirectory = rootFileInformation?.isDirectory() &&
    !rootFileInformation.isSymbolicLink() &&
    normalizePathForComparison(fileSystem.realpathSync.native(rootDirectory)) ===
      normalizePathForComparison(rootDirectory);
  // Gốc thiếu, không phải thư mục thường hoặc đã chuyển hướng đều bị từ chối trước khi duyệt con.
  if (!rootIsPhysicalDirectory) {
    return { kind: 'unsafe', path: relativePath };
  }

  const verifiedPathSegments = [];
  const resolvedPathSegments = [];
  let currentTargetPath = rootDirectory;
  let currentFileInformation;
  let inspectedPathKind;

  // Xét từ thư mục gốc xuống từng tên; dừng ngay ở mục thiếu, trùng hoa/thường hoặc loại tệp không hợp lệ.
  for (const [segmentIndex, requestedPathSegment] of relativePathSegments.entries()) {
    let resolvedPathSegment = requestedPathSegment;
    // Windows không phân biệt hoa/thường nên phải tìm tên thật trên đĩa trước khi ghép đường dẫn.
    if (isWindows) {
      const matchingDirectoryEntryNames = fileSystem.readdirSync(currentTargetPath)
        .filter((directoryEntryName) => normalizePathForComparison(directoryEntryName) ===
          normalizePathForComparison(requestedPathSegment));
      // Hai mục cùng khớp một tên yêu cầu là xung đột; không chọn tùy tiện một mục.
      if (matchingDirectoryEntryNames.length > 1) {
        return { kind: 'unsafe', path: relativePath, collision: true };
      }
      // Chưa có tên khớp ở cấp này, nên trả kết quả thiếu thay vì tìm các cấp sâu hơn.
      if (matchingDirectoryEntryNames.length === 0) {
        inspectedPathKind = 'absent';
        break;
      }
      [resolvedPathSegment] = matchingDirectoryEntryNames;
    }

    resolvedPathSegments.push(resolvedPathSegment);
    currentTargetPath = filePath.join(currentTargetPath, resolvedPathSegment);
    currentFileInformation = readFileStatusOrNullWhenMissing(
      currentTargetPath,
      { bigint: true },
    );
    // Đường dẫn chưa có ở cấp này; dừng trước khi cố đọc thư mục con không tồn tại.
    if (!currentFileInformation) {
      inspectedPathKind = 'absent';
      break;
    }
    const isSymbolicLink = currentFileInformation.isSymbolicLink();
    const isRegularFileOrDirectory = currentFileInformation.isDirectory() ||
      currentFileInformation.isFile();
    const isFileBlockingAnIntermediateDirectory = segmentIndex <
      relativePathSegments.length - 1 && !currentFileInformation.isDirectory();
    // Chặn Symlink, mục đặc biệt và tệp nằm giữa đường dẫn vì chúng không thể làm thư mục cha an toàn.
    if (isSymbolicLink ||
      !isRegularFileOrDirectory ||
      isFileBlockingAnIntermediateDirectory) {
      return { kind: 'unsafe', path: relativePath };
    }

    verifiedPathSegments.push(currentTargetPath);
    inspectedPathKind = currentFileInformation.isDirectory() ? 'directory' : 'file';
  }

  // Windows có thể ẩn Symlink/Junction phía dưới thư mục gốc; hỏi PowerShell để rà toàn bộ đường dẫn đã đi qua.
  if (findWindowsReparsePoints(verifiedPathSegments).size > 0) {
    return { kind: 'unsafe', path: relativePath };
  }
  // Dùng path:null cho mọi đường dẫn thiếu để giữ đúng ref mà các bên gọi đang so sánh.
  if (inspectedPathKind === 'absent') {
    return { kind: 'absent', path: null };
  }
  return {
    kind: inspectedPathKind,
    path: resolvedPathSegments.join('/'),
    target: currentTargetPath,
    stat: currentFileInformation,
  };
}

/**
 * Đọc tệp thường trong workspace sau khi kiểm đường dẫn và quyền đọc.
 * @param rootDirectory Thư mục vật lý chứa workspace hoặc dữ liệu Harness.
 * @param relativePath Đường dẫn tính từ rootDirectory, ví dụ src/app.js.
 * @param [options] Tùy chọn đọc tệp.
 * @param [options.allowFile] Nhận tên tệp sau kiểm tra; false hoặc rỗng từ chối đọc trước khi mở byte. Chỉ gọi một lần.
 * @returns `ref.kind` là absent, unsafe hoặc file; file có bytes và mode (null trên Windows), tên trùng có `collision`.
 * @throws ERR_INVALID_ARG_VALUE nếu relativePath sai; lỗi callback hoặc lỗi đọc được chuyển cho bên gọi.
 */
function readTreeFile(rootDirectory, relativePath, options = {}) {
  const allowFileCallback = options.allowFile;
  const inspectedFileInformation = inspectTreePath(rootDirectory, relativePath);
  // Mục thiếu không gọi allowFile và không đọc byte; bên gọi nhận ref absent dùng chung.
  if (inspectedFileInformation.kind === 'absent') {
    return { ref: ABSENT_FILE_REFERENCE };
  }
  // Chỉ tệp thường được đọc; thư mục, đường dẫn unsafe và xung đột tên trả ref bị từ chối.
  if (inspectedFileInformation.kind !== 'file') {
    return {
      ref: createUnsafeFileReference(inspectedFileInformation.path),
      collision: inspectedFileInformation.collision,
    };
  }

  // Gọi quyền đọc duy nhất sau khi đã xác định đây là tệp thường, nhưng trước khi mở hoặc đọc byte.
  if (allowFileCallback) {
    const isFileAllowed = allowFileCallback(inspectedFileInformation.path);
    // false hoặc giá trị rỗng từ bên gọi từ chối đọc; callback không được gọi lần thứ hai.
    if (!isFileAllowed) {
      return {
        ref: createUnsafeFileReference(inspectedFileInformation.path),
        collision: inspectedFileInformation.collision,
      };
    }
  }

  const fileBytes = readRegularFile(
    inspectedFileInformation.target,
    inspectedFileInformation.stat,
  );
  const fileReference = describeFileContent(
    inspectedFileInformation.path,
    fileBytes,
  );
  // Windows giữ mode:null theo hợp đồng cũ; hệ điều hành khác trả các bit quyền bên dưới.
  if (isWindows) {
    return { ref: fileReference, bytes: fileBytes, mode: null };
  }

  // 0o7777n giữ các bit quyền; chữ n giữ cùng kiểu bigint với stat.mode khi thực hiện phép AND.
  const permissionBits = inspectedFileInformation.stat.mode & 0o7777n;
  return { ref: fileReference, bytes: fileBytes, mode: Number(permissionBits) };
}

/**
 * Đọc nội dung tệp thường và gọi lại kiểm tra thư mục cha ở ba mốc của thao tác.
 * @param filePathToRead Đường dẫn tệp sẽ mở.
 * @param [expectedFileInformation] Danh tính dev/ino đã thấy trước đó; tệp mở phải khớp nếu truyền vào.
 * @param [verifyParentDirectories] Callback kiểm tra cha trước khi mở, trước khi đọc byte và sau khi đóng.
 * @returns Buffer chứa byte của tệp.
 * @throws ERR_FS_UNSAFE_PATH nếu tệp mở không còn là tệp thường hoặc danh tính đã đổi; lỗi callback/đọc được ném lại.
 */
function readRegularFile(
  filePathToRead,
  expectedFileInformation,
  verifyParentDirectories,
) {
  // Kiểm tra lần một trước khi mở đường dẫn để bên gọi có thể từ chối thư mục cha vừa đổi.
  verifyParentDirectories?.();
  // O_NOFOLLOW chặn Symlink nếu hệ điều hành hỗ trợ; O_NONBLOCK tránh treo nếu đường dẫn bị đổi thành FIFO.
  const fileDescriptor = fileSystem.openSync(
    filePathToRead,
    fileSystem.constants.O_RDONLY |
      (fileSystem.constants.O_NOFOLLOW ?? 0) |
      (fileSystem.constants.O_NONBLOCK ?? 0),
  );
  let fileBytes;
  // Giữ file descriptor mở trong lúc kiểm tra và đọc; finally đóng trước lần kiểm tra cha cuối.
  try {
    const openedFileInformation = fileSystem.fstatSync(fileDescriptor, { bigint: true });
    // Tệp phải còn là tệp thường và phải giữ cùng dev/ino nếu bên gọi đã cung cấp danh tính mong đợi.
    if (!openedFileInformation.isFile() ||
      (expectedFileInformation &&
        !hasSameFileSystemObjectIdentity(openedFileInformation, expectedFileInformation))) {
      throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: filePathToRead });
    }

    // Kiểm tra lần hai ngay trước khi đọc để phát hiện cha bị thay sau khi mở file descriptor.
    verifyParentDirectories?.();
    fileBytes = fileSystem.readFileSync(fileDescriptor);
  } finally {
    // Luôn đóng file descriptor kể cả khi đọc hoặc callback ném lỗi; byte đã được đọc qua descriptor này.
    fileSystem.closeSync(fileDescriptor);
  }

  // Kiểm tra lần ba sau khi đã đóng tệp để bên gọi xác nhận chuỗi thư mục vẫn còn an toàn.
  verifyParentDirectories?.();
  return fileBytes;
}

/**
 * Tạo các thư mục trung gian sau khi mỗi cấp đã được kiểm tra trong workspace.
 * @param rootDirectory Thư mục vật lý gốc.
 * @param relativePath Đường dẫn tương đối tới thư mục cần bảo đảm có mặt.
 * @param [onDirectoryCreated] Callback nhận tên tương đối và stat sau khi tạo từng cấp.
 * @returns Đường dẫn ghép từ rootDirectory và relativePath.
 * @throws ERR_FS_UNSAFE_PATH nếu cấp đã có mục không phải thư mục an toàn; lỗi khác được chuyển cho bên gọi.
 */
function ensureTreeDirectory(rootDirectory, relativePath, onDirectoryCreated) {
  const relativePathSegments = splitValidatedRelativePath(relativePath);
  let createdRelativeDirectoryPath = '';

  // Tạo lần lượt từ ngoài vào trong để mỗi thư mục cha đã tồn tại trước khi tạo thư mục con.
  for (const relativePathSegment of relativePathSegments) {
    createdRelativeDirectoryPath = createdRelativeDirectoryPath
      ? createdRelativeDirectoryPath + '/' + relativePathSegment
      : relativePathSegment;
    const existingPathInformation = inspectTreePath(
      rootDirectory,
      createdRelativeDirectoryPath,
    );
    // Nếu cấp này đã là đúng thư mục, giữ nguyên và chuyển sang cấp con tiếp theo.
    if (existingPathInformation.kind === 'directory' &&
      existingPathInformation.path === createdRelativeDirectoryPath) {
      continue;
    }
    // Chỉ mục absent mới được tạo; file, Symlink, Junction hoặc xung đột tên đều bị từ chối.
    if (existingPathInformation.kind !== 'absent') {
      throw createFileSystemError(
        'ERR_FS_UNSAFE_PATH',
        { path: createdRelativeDirectoryPath },
      );
    }

    const newDirectoryPath = filePath.join(rootDirectory, createdRelativeDirectoryPath);
    // Thư mục có thể xuất hiện sau inspectTreePath; catch từ chối cuộc đua đó nếu mkdir báo EEXIST.
    try {
      fileSystem.mkdirSync(newDirectoryPath);
    } catch (fileSystemError) {
      // EEXIST nghĩa là mục đã xuất hiện sau lần kiểm tra; không tiếp tục theo đường dẫn mới đó.
      if (fileSystemError.code === 'EEXIST') {
        throw createFileSystemError(
          'ERR_FS_UNSAFE_PATH',
          { path: createdRelativeDirectoryPath },
          fileSystemError,
        );
      }
      throw fileSystemError;
    }

    const createdDirectoryInformation = fileSystem.lstatSync(
      newDirectoryPath,
      { bigint: true },
    );
    onDirectoryCreated?.(createdRelativeDirectoryPath, createdDirectoryInformation);
    syncDirectoryChanges(filePath.dirname(newDirectoryPath));
  }
  return filePath.join(rootDirectory, relativePath);
}

// Danh sách thao tác tệp dùng chung cho các mô-đun đọc, đồng bộ và khôi phục dữ liệu.
export {
  isWindows as windows,
  normalizePathForComparison as pathKey,
  calculateSha256Hash as sha256,
  isValidSha256Hash as isSha256,
  isSafeIdentifier as isSafeId,
  createFileSystemError,
  ABSENT_FILE_REFERENCE as absent,
  createUnsafeFileReference as unsafe,
  isWriteTemporaryFileName as isWriteTemp,
  isCaseRenameTemporaryFileName as isCaseTemp,
  createWriteTemporaryFileName as makeWriteTemp,
  createCaseRenameTemporaryFileName as makeCaseTemp,
  isSafeWorkspaceRelativePath as isSafeRelativePath,
  splitValidatedRelativePath as relativeParts,
  readFileStatusOrNullWhenMissing,
  resolveRealPathFromNearestExistingPath,
  isPathWithinDirectory as isPathWithin,
  retryFileSystemOperationOnTransientError,
  runFileSystemMutationWithSafetyCheck,
  syncDirectoryChanges as syncDirectory,
  writeAllBytesToFileDescriptor as writeAll,
  runGuardedFileMutation,
  writeFileAtomicallyOnSameVolume,
  registerWindowsCaseRenameReservation as registerCaseReservation,
  renamePathWithWindowsCaseHandling as renameCaseAware,
  containsNullByte as isBinaryBuffer,
  isBinaryOrInvalidUtf8 as isBinaryContent,
  detectTextFileFormat as detectTextFormat,
  normalizeTextLineEndingsWithoutBom as normalizeLfNoBom,
  applyOriginalTextFileFormat as applyTextFormat,
  describeFileContent as describeFile,
  findWindowsReparsePoints as reparsePoints,
  requirePhysicalDirectory,
  inspectTreePath,
  readTreeFile,
  readRegularFile,
  ensureTreeDirectory,
};
