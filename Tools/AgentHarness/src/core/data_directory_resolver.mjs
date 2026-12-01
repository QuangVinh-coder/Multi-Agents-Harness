/**
 * Bộ Core này chọn thư mục Harness lưu cơ sở dữ liệu và dữ liệu chạy.
 * Nó kiểm tra cả đường dẫn người dùng nhập lẫn vị trí thật sau khi đi qua junction hoặc liên kết thư mục.
 */
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { randomUUID } from 'node:crypto';
import { detectProjectVersionControl } from './version_control_adapter.mjs';
import { createFileSystemError, readFileStatusOrNullWhenMissing, resolveRealPathFromNearestExistingPath } from './safe_file_system_operation.mjs';

// Giữ mức sàn hiện tại là 12 GiB để dữ liệu Harness không lấp đầy ổ hệ thống Windows.
const DEFAULT_MINIMUM_DATA_DIRECTORY_FREE_BYTES = 12 * 1024 ** 3;

// Nhận diện thư mục đồng bộ phổ biến theo tên từng cấp của đường dẫn.
const CLOUD_SYNCHRONIZATION_DIRECTORY_NAME_PATTERN =
  /^(?:onedrive(?: - .+|commercial|consumer)?|dropbox(?: \(.+\))?|google ?drive|icloud(?: ?drive)?)$/i;

/**
 * Tạo hàm đọc biến môi trường; Windows tra tên không phân biệt chữ hoa hay chữ thường.
 * @param environmentVariables Bản sao hoặc tập biến môi trường do bên gọi cung cấp.
 * @param operatingSystemPlatform Giá trị platform của Node.js, ví dụ win32 trên Windows.
 * @returns Hàm nhận tên biến và trả giá trị tương ứng hoặc undefined.
 */
function createEnvironmentVariableReader(environmentVariables, operatingSystemPlatform) {
  // Node.js dùng tên biến có phân biệt hoa thường trên các hệ thống ngoài Windows.
  if (operatingSystemPlatform !== 'win32') {
    return (environmentVariableName) => environmentVariables[environmentVariableName];
  }

  // Windows không phân biệt cách viết hoa của cùng một tên biến môi trường.
  const environmentVariablesByLowercaseName = new Map(
    Object.entries(environmentVariables).map(([name, value]) => [name.toLowerCase(), value]),
  );

  return (environmentVariableName) => environmentVariablesByLowercaseName.get(environmentVariableName.toLowerCase());
}

/**
 * Chuẩn hóa biến SystemDrive thành gốc ổ đĩa như C:\ để so với đường dẫn đích.
 * @param readEnvironmentVariable Hàm đọc một biến môi trường theo tên.
 * @returns Gốc ổ đĩa Windows hợp lệ hoặc null nếu SystemDrive không có dạng ổ đĩa.
 */
function resolveSystemDriveRoot(readEnvironmentVariable) {
  const systemDriveValue = readEnvironmentVariable('SystemDrive');

  // Node.js báo platform là win32 trên Windows; chỉ chấp nhận tên ổ như C: hoặc C:\.
  if (typeof systemDriveValue === 'string' && /^[a-z]:[\\/]?$/i.test(systemDriveValue)) {
    return systemDriveValue.slice(0, 2).toUpperCase() + '\\';
  }

  return null;
}

/**
 * Cho biết chuỗi có phải đường dẫn tuyệt đối mà Node.js nhận trên hệ điều hành hiện tại.
 * @param directoryPath Giá trị cần kiểm tra.
 * @returns true khi giá trị là chuỗi và đường dẫn đã có gốc.
 */
function isAbsolutePath(directoryPath) {
  return typeof directoryPath === 'string' && filePath.isAbsolute(directoryPath);
}

/**
 * Chặn chế độ ngoài hợp đồng trước khi chọn hoặc kiểm tra thư mục dữ liệu.
 * @param mode Chế độ production hoặc test đã được bên gọi chọn.
 * @throws Lỗi Harness ERR_INVALID_ARG_VALUE nếu nhận chế độ khác.
 */
function validateDataDirectoryMode(mode) {
  if (mode !== 'test' && mode !== 'production') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
}

/**
 * Tìm thư mục gần nhất đang tồn tại, bắt đầu từ đường dẫn đích rồi đi lên cha.
 * @param targetDirectory Đường dẫn có thể chưa tồn tại.
 * @returns Đường dẫn đầu tiên mà Node.js xác nhận là thư mục.
 * @throws ENOTDIR nếu đường dẫn hiện có là tệp; ENOENT nếu không tìm được thư mục tới tận gốc.
 */
function findNearestExistingDirectory(targetDirectory) {
  let currentDirectory = targetDirectory;

  // Khi đích chưa tồn tại, đi lên từng cấp để biết hệ thống tệp của thư mục cha hiện có.
  while (true) {
    const fileStatus = readFileStatusOrNullWhenMissing(currentDirectory);
    if (fileStatus) {
      if (!fileStatus.isDirectory()) {
        // ENOTDIR là mã Node.js cho biết một thành phần trên đường dẫn không phải thư mục.
        throw createFileSystemError('ENOTDIR', { path: currentDirectory });
      }
      return currentDirectory;
    }

    const parentDirectory = filePath.dirname(currentDirectory);
    if (currentDirectory === parentDirectory) {
      // ENOENT cho biết không có thư mục nào tại đường dẫn đã kiểm đến gốc.
      throw createFileSystemError('ENOENT', { path: currentDirectory });
    }
    currentDirectory = parentDirectory;
  }
}

/**
 * Kiểm mức dung lượng trống trên ổ hệ thống Windows trước khi Harness dùng thư mục dữ liệu.
 * @param targetDirectory Đường dẫn tuyệt đối sẽ dùng làm dataDir.
 * @param options.minFreeBytes Mức dung lượng trống tối thiểu tính bằng byte.
 * @param options.env Biến môi trường dùng để tìm SystemDrive.
 * @param options.platform Giá trị platform của Node.js; win32 nghĩa là Windows.
 * @param options.statfsSyncImpl Hàm tương thích với fs.statfsSync để đọc dung lượng ổ.
 * @returns Kết quả gồm ok, applies, freeBytes và minFreeBytes; applies=false khi không áp dụng.
 * @throws Lỗi Harness khi đầu vào sai, không đọc được ổ hệ thống hoặc dung lượng thấp hơn mức sàn.
 */
export function checkSystemDriveSafetyFloor(targetDirectory, {
  minFreeBytes: minimumFreeBytes = DEFAULT_MINIMUM_DATA_DIRECTORY_FREE_BYTES,
  env: environmentVariables = process.env,
  platform: operatingSystemPlatform = process.platform,
  statfsSyncImpl: readFileSystemStatistics = fileSystem.statfsSync,
} = {}) {
  // Giữ các tên tùy chọn hiện có để caller tiếp tục truyền minFreeBytes và statfsSyncImpl.
  if (!isAbsolutePath(targetDirectory)
    || !Number.isSafeInteger(minimumFreeBytes)
    || minimumFreeBytes < 0
    || typeof readFileSystemStatistics !== 'function') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }

  // Kết quả luôn giữ nguyên các trường đang dùng ở startup và khi tạo workspace.
  const buildSafetyResult = (applies, availableFreeBytes = null) => ({
    ok: true,
    applies,
    freeBytes: availableFreeBytes,
    minFreeBytes: minimumFreeBytes,
  });

  // Chỉ Windows kiểm tra ổ hệ thống; các platform khác nhận kết quả applies=false.
  if (operatingSystemPlatform !== 'win32') {
    return buildSafetyResult(false);
  }

  const errorDetails = { targetDir: targetDirectory, minFreeBytes: minimumFreeBytes };
  const readEnvironmentVariable = createEnvironmentVariableReader(environmentVariables, operatingSystemPlatform);
  const systemDriveRoot = resolveSystemDriveRoot(readEnvironmentVariable);
  if (systemDriveRoot === null) {
    throw createFileSystemError('ERR_SYSTEM_DRIVE_UNKNOWN', errorDetails);
  }

  let availableFreeBytes;
  try {
    // Tìm đường dẫn thật trước để junction không làm Harness kiểm nhầm ổ đĩa.
    const physicalTargetPath = resolveRealPathFromNearestExistingPath(targetDirectory);
    const existingDirectory = findNearestExistingDirectory(physicalTargetPath);
    const targetDriveRoot = filePath.win32.parse(existingDirectory).root;
    if (!targetDriveRoot) {
      throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    }

    // Nếu dataDir nằm trên ổ khác SystemDrive, mức sàn của ổ hệ thống không áp dụng.
    if (targetDriveRoot.toUpperCase() !== systemDriveRoot) {
      return buildSafetyResult(false);
    }

    // fs.statfsSync trả bavail là số block còn dùng được và bsize là số byte mỗi block.
    const fileSystemStatistics = readFileSystemStatistics(existingDirectory);
    // Nhận bộ đếm dạng bigint hoặc số nguyên an toàn từ fs.statfsSync.
    const isValidFileSystemCounter = (counterValue) =>
      typeof counterValue === 'bigint'
      || (typeof counterValue === 'number' && Number.isSafeInteger(counterValue));

    // Từ chối số âm, block size bằng 0 hoặc giá trị không phải số nguyên an toàn.
    if (!isValidFileSystemCounter(fileSystemStatistics.bavail)
      || !isValidFileSystemCounter(fileSystemStatistics.bsize)
      || fileSystemStatistics.bavail < 0
      || fileSystemStatistics.bsize <= 0) {
      throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    }

    availableFreeBytes =
      Number(fileSystemStatistics.bavail) * Number(fileSystemStatistics.bsize);
    if (!Number.isFinite(availableFreeBytes)) {
      throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    }
  } catch (cause) {
    throw createFileSystemError('ERR_SYSTEM_DRIVE_STATFS_FAILED', errorDetails, cause);
  }

  if (availableFreeBytes < minimumFreeBytes) {
    throw createFileSystemError('ERR_SYSTEM_DRIVE_LOW_SPACE', {
      ...errorDetails,
      freeBytes: availableFreeBytes,
    });
  }

  return buildSafetyResult(true, availableFreeBytes);
}

/**
 * Thử tạo rồi xóa tệp nhỏ để xác nhận tài khoản đang chạy có thể ghi vào thư mục.
 * @param targetDirectory Thư mục dữ liệu cần thử ghi.
 * @returns true khi tệp thử được tạo, ghi, đóng và xóa thành công.
 * @throws Lỗi thao tác tệp nếu không thể tạo thư mục hoặc tệp thử.
 */
function probeDataDirectoryWriteAccess(targetDirectory) {
  const missingDirectories = [];
  let currentDirectory = targetDirectory;

  // Lưu các thư mục chưa có để tạo từ cha xuống con sau khi đã tìm được thư mục hiện hữu.
  while (!readFileStatusOrNullWhenMissing(currentDirectory)) {
    missingDirectories.push(currentDirectory);
    currentDirectory = filePath.dirname(currentDirectory);
  }

  const directoriesCreatedByProbe = [];
  const probeFilePath = filePath.join(targetDirectory, '.ah-write-probe-' + randomUUID());

  try {
    // Tạo từng thư mục theo thứ tự từ cha xuống con để mkdir không gặp thiếu thư mục cha.
    for (const directoryPath of missingDirectories.reverse()) {
      try {
        fileSystem.mkdirSync(directoryPath);
        directoriesCreatedByProbe.push(directoryPath);
      } catch (error) {
        // EEXIST là Node.js báo thư mục vừa được tạo bởi lượt khác; chỉ dùng tiếp nếu đó là thư mục thật.
        if (error.code !== 'EEXIST' || !fileSystem.lstatSync(directoryPath).isDirectory()) {
          throw error;
        }
      }
    }

    // Cờ wx yêu cầu tạo tệp mới độc quyền để phép thử không ghi đè lên tệp đang có.
    const fileDescriptor = fileSystem.openSync(probeFilePath, 'wx');
    try {
      fileSystem.writeFileSync(fileDescriptor, Buffer.from([0]));
    } finally {
      // Đóng handle trước khi xóa tệp; Windows không cho xóa tệp đang mở.
      try {
        fileSystem.closeSync(fileDescriptor);
      } finally {
        fileSystem.unlinkSync(probeFilePath);
      }
    }
    return true;
  } finally {
    // Xóa theo thứ tự con lên cha và giữ lại thư mục nếu trong lúc thử có thêm dữ liệu khác.
    for (const directoryPath of directoriesCreatedByProbe.reverse()) {
      try {
        fileSystem.rmdirSync(directoryPath);
      } catch (error) {
        // ENOENT là thư mục đã biến mất; ENOTEMPTY hoặc EEXIST nghĩa là thư mục không còn trống.
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) {
          throw error;
        }
      }
    }
  }
}

/**
 * Tạo mã cảnh báo đường dẫn mà giao diện hiện có thể hiển thị cho người dùng.
 * @param dataDirectoryPath Đường dẫn đã được chọn.
 * @returns Danh sách mã cảnh báo kèm nguyên đường dẫn.
 */
function createDataDirectoryWarnings(dataDirectoryPath) {
  const warningCodes = [];

  // Giữ các ngưỡng và mã đã công bố để giao diện không đổi cách hiển thị cảnh báo.
  if (dataDirectoryPath.length > 60) {
    warningCodes.push('WARN_DATA_DIR_PATH_TOO_LONG');
  }
  if (/\s/.test(dataDirectoryPath)) {
    warningCodes.push('WARN_DATA_DIR_PATH_WHITESPACE');
  }
  if (/[^\x00-\x7f]/.test(dataDirectoryPath)) {
    warningCodes.push('WARN_DATA_DIR_PATH_NON_ASCII');
  }

  return warningCodes.map((warningCode) => ({ code: warningCode, path: dataDirectoryPath }));
}

/**
 * Kiểm các ranh giới lexical và physical trước khi chấp nhận một ứng viên dataDir.
 * @param candidateDirectory Đường dẫn tuyệt đối đang được cân nhắc.
 * @param options.mode Chế độ test hoặc production.
 * @param options.environmentVariables Biến môi trường dùng để tìm các vùng bị cấm.
 * @param options.readEnvironmentVariable Hàm tra biến theo quy tắc của hệ điều hành.
 * @param options.operatingSystemPlatform Giá trị platform của Node.js.
 * @param options.projectPath Đường dẫn dự án hoặc null nếu chưa chọn dự án.
 * @returns Đường dẫn vật lý sau khi vượt qua các kiểm tra.
 * @throws Lỗi Harness nếu đường dẫn tương đối, không phân giải được hoặc nằm trong vùng cấm.
 */
function validateDataDirectoryCandidate(candidateDirectory, {
  mode,
  environmentVariables,
  readEnvironmentVariable,
  operatingSystemPlatform,
  projectPath,
}) {
  if (!isAbsolutePath(candidateDirectory)) {
    // Production từ chối đường dẫn tương đối; test giữ mã lỗi đầu vào lịch sử.
    const errorCode = mode === 'production' ? 'ERR_DATA_DIR_FORBIDDEN' : 'ERR_INVALID_ARG_VALUE';
    throw createFileSystemError(errorCode, {
      path: candidateDirectory,
      ...(mode === 'production' ? { reason: 'RELATIVE_PATH' } : {}),
    });
  }

  // Giữ lại đường dẫn chuẩn hóa mà bên gọi nhập để kiểm tra cả nhánh lexical.
  const absoluteCandidatePath = filePath.resolve(candidateDirectory);

  /**
   * Giải đường dẫn qua thư mục cha gần nhất đang tồn tại.
   * @param directoryPath Đường dẫn cần phân giải.
   * @returns Đường dẫn vật lý, gồm phần cha thật nếu đoạn cuối chưa được tạo.
   * @throws Lỗi Harness ERR_DATA_DIR_PATH_UNRESOLVED nếu không đọc được đường dẫn cha.
   */
  const resolvePhysicalPath = (directoryPath) => {
    try {
      return resolveRealPathFromNearestExistingPath(directoryPath);
    } catch (cause) {
      throw createFileSystemError('ERR_DATA_DIR_PATH_UNRESOLVED', { path: directoryPath }, cause);
    }
  };

  const physicalCandidatePath = resolvePhysicalPath(absoluteCandidatePath);

  // Test bỏ lọc vị trí để tạo fixture tùy ý nhưng vẫn trả đường dẫn vật lý như production.
  if (mode === 'test') {
    return physicalCandidatePath;
  }

  const isWindowsPlatform = operatingSystemPlatform === 'win32';

  /**
   * Chuẩn hóa khóa so sánh để Windows không coi khác hoa thường là hai đường dẫn khác nhau.
   * @param directoryPath Đường dẫn cần dùng làm khóa.
   * @returns Chữ thường trên Windows, nguyên đường dẫn trên các platform khác.
   */
  const createPathComparisonKey = (directoryPath) =>
    isWindowsPlatform ? directoryPath.toLowerCase() : directoryPath;

  /**
   * Xác định candidate có nằm trong root hay trùng chính root hay không.
   * @param rootDirectory Thư mục gốc đang bị chặn.
   * @param candidatePath Đường dẫn lexical hoặc physical cần kiểm tra.
   * @returns true nếu candidate không thoát ra khỏi root.
   */
  const isDirectoryInsideRoot = (rootDirectory, candidatePath) => {
    const relativePath = filePath.relative(
      createPathComparisonKey(rootDirectory),
      createPathComparisonKey(candidatePath),
    );
    return !filePath.isAbsolute(relativePath)
      && relativePath !== '..'
      && !relativePath.startsWith('..' + filePath.sep);
  };

  /**
   * Đọc các biến đường dẫn trong nhóm và chỉ giữ đường dẫn tuyệt đối.
   * @param environmentVariableNames Tên biến môi trường cần đọc.
   * @returns Các giá trị có thể dùng làm thư mục gốc.
   */
  const readAbsoluteEnvironmentPaths = (...environmentVariableNames) =>
    environmentVariableNames.map(readEnvironmentVariable).filter(isAbsolutePath);

  const systemDrivePath = resolveSystemDriveRoot(readEnvironmentVariable);
  const programFilesDirectories =
    readAbsoluteEnvironmentPaths('ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432');

  // Bổ sung hai thư mục chuẩn trên ổ hệ thống nếu biến môi trường không liệt kê chúng.
  if (isWindowsPlatform && systemDrivePath && isAbsolutePath(systemDrivePath)) {
    // Kiểm lần lượt hai tên thư mục Program Files dùng trên Windows.
    for (const programFilesDirectoryName of ['Program Files', 'Program Files (x86)']) {
      programFilesDirectories.push(filePath.join(systemDrivePath, programFilesDirectoryName));
    }
  }

  const configuredTemporaryDirectories =
    readAbsoluteEnvironmentPaths('TEMP', 'TMP', 'TMPDIR');
  const operatingSystemTemporaryDirectory = operatingSystem.tmpdir();
  configuredTemporaryDirectories.push(operatingSystemTemporaryDirectory);

  // Giữ thứ tự nhóm cũ để mã reason trong lỗi tiếp tục chỉ vùng đầu tiên bị phát hiện.
  const forbiddenDirectoryGroups = [
    ['TEMP', configuredTemporaryDirectories],
    ['PROGRAM_FILES', programFilesDirectories],
    ['CLOUD_SYNC', readAbsoluteEnvironmentPaths(
      'OneDrive',
      'OneDriveCommercial',
      'OneDriveConsumer',
      'Dropbox',
      'GoogleDrive',
      'iCloudDrive',
    )],
    ['INSIDE_REPO', projectPath === null ? [] : [projectPath]],
  ];

  const candidatePaths = [absoluteCandidatePath, physicalCandidatePath];

  // Xét từng nhóm theo thứ tự để giữ nguyên reason được trả về khi có nhiều vùng cùng khớp.
  for (const [reasonCode, rootDirectories] of forbiddenDirectoryGroups) {
    /**
     * Báo dataDir bị cấm cùng mã nhóm đã khớp.
     * @returns Không trả về; luôn ném lỗi ERR_DATA_DIR_FORBIDDEN.
     */
    const rejectCandidate = () => {
      throw createFileSystemError('ERR_DATA_DIR_FORBIDDEN', {
        path: absoluteCandidatePath,
        reason: reasonCode,
      });
    };

    // Chặn khi đường dẫn người dùng nhập hoặc đường dẫn thật nằm dưới một root lexical.
    const isInsideLexicalRoot = rootDirectories.some((rootDirectory) =>
      candidatePaths.some((candidatePath) =>
        isDirectoryInsideRoot(filePath.resolve(rootDirectory), candidatePath)));
    if (isInsideLexicalRoot) {
      rejectCandidate();
    }

    // Chặn cả junction khi chính root bị cấm trỏ sang vị trí khác trên đĩa.
    const isInsidePhysicalRoot = rootDirectories.some((rootDirectory) => {
      const physicalRootPath = resolvePhysicalPath(rootDirectory);
      return candidatePaths.some((candidatePath) =>
        isDirectoryInsideRoot(physicalRootPath, candidatePath));
    });
    if (isInsidePhysicalRoot) {
      rejectCandidate();
    }

    // Tên cấp thư mục đồng bộ vẫn bị chặn kể cả khi người dùng nhập một alias khác tới cùng cây.
    const isInsideCloudSyncDirectory = reasonCode === 'CLOUD_SYNC'
      && candidatePaths.some((candidatePath) =>
        candidatePath.split(filePath.sep).some((directoryName) =>
          CLOUD_SYNCHRONIZATION_DIRECTORY_NAME_PATTERN.test(directoryName)));
    if (isInsideCloudSyncDirectory) {
      rejectCandidate();
    }

    // Không đặt dataDir trong kho mã nguồn; bộ dò nhận cả .git dạng tệp hoặc thư mục và .plastic.
    if (reasonCode === 'INSIDE_REPO') {
      try {
        const nearestExistingDirectory = findNearestExistingDirectory(physicalCandidatePath);
        if (detectProjectVersionControl(nearestExistingDirectory).vcsType !== 'none') {
          rejectCandidate();
        }
      } catch (cause) {
        if (cause.code === 'ERR_DATA_DIR_FORBIDDEN') {
          throw cause;
        }
        throw createFileSystemError('ERR_DATA_DIR_PATH_UNRESOLVED', { path: absoluteCandidatePath }, cause);
      }
    }
  }

  return physicalCandidatePath;
}

/**
 * Chạy kiểm tra quyền ghi sau khi ứng viên đã qua các ranh giới đường dẫn.
 * @param candidateDirectory Ứng viên dataDir tuyệt đối.
 * @param options Các chế độ và hàm kiểm tra đã chuẩn bị ở resolveHarnessDataDirectory.
 * @returns Đường dẫn vật lý đã ghi thử thành công.
 * @throws ERR_DATA_DIR_NOT_WRITABLE nếu phép thử ghi thất bại hoặc trả false.
 */
function probeDataDirectoryCandidate(candidateDirectory, options) {
  const dataDirectoryPath = validateDataDirectoryCandidate(candidateDirectory, options);

  try {
    if (options.writeProbeImpl(dataDirectoryPath) !== true) {
      throw createFileSystemError('ERR_DATA_DIR_NOT_WRITABLE', { path: dataDirectoryPath });
    }
  } catch (cause) {
    if (cause.code === 'ERR_DATA_DIR_NOT_WRITABLE') {
      throw cause;
    }
    throw createFileSystemError('ERR_DATA_DIR_NOT_WRITABLE', { path: dataDirectoryPath }, cause);
  }

  return dataDirectoryPath;
}

/**
 * Trả thông tin dung lượng để startup có thể hiển thị chẩn đoán mà không chặn ứng dụng.
 * @param dataDirectoryPath Thư mục Harness sẽ dùng.
 * @param options Tham số môi trường và bộ đọc thống kê ổ đĩa.
 * @returns Kết quả kiểm tra hoặc trạng thái chẩn đoán cho mã lỗi ổ hệ thống.
 * @throws Lỗi không thuộc nhóm ERR_SYSTEM_DRIVE_ để caller xử lý như trước.
 */
function readSystemDriveSafetyDiagnostic(dataDirectoryPath, options) {
  try {
    return checkSystemDriveSafetyFloor(dataDirectoryPath, options);
  } catch (error) {
    if (!error.code?.startsWith('ERR_SYSTEM_DRIVE_')) {
      throw error;
    }

    return {
      ok: false,
      applies: error.code !== 'ERR_SYSTEM_DRIVE_UNKNOWN',
      freeBytes: error.freeBytes ?? null,
      minFreeBytes: error.minFreeBytes,
      errorCode: error.code,
    };
  }
}

/**
 * Chọn thư mục dữ liệu theo thứ tự biến HARNESS_DATA_DIR, bản Portable rồi thư mục chuẩn của hệ điều hành.
 * @param options.env Bảng biến môi trường; mặc định dùng process.env của Node.js.
 * @param options.platform Platform của Node.js; các giá trị quen thuộc gồm win32 và darwin.
 * @param options.appDir Thư mục ứng dụng để tìm tệp marker .portable.
 * @param options.projectPath Đường dẫn dự án đang mở; dataDir không được nằm trong kho của dự án.
 * @param options.mode Chỉ nhận production hoặc test; mặc định là production.
 * @param options.statfsSyncImpl Hàm tương thích fs.statfsSync để kiểm dung lượng ổ.
 * @param options.writeProbeImpl Hàm thử quyền ghi; mặc định tạo và xóa tệp nhỏ.
 * @returns Đối tượng giữ dataDir, source, warnings và systemDriveSafety như hợp đồng hiện có.
 * @throws Lỗi Harness nếu đường dẫn cấu hình tường minh không an toàn hoặc không ghi được.
 */
export function resolveHarnessDataDirectory({
  env: environmentVariables = process.env,
  platform: operatingSystemPlatform = process.platform,
  appDir: applicationDirectory,
  projectPath: projectDirectory = null,
  mode = 'production',
  statfsSyncImpl: readFileSystemStatistics = fileSystem.statfsSync,
  writeProbeImpl: writeProbe = probeDataDirectoryWriteAccess,
} = {}) {
  validateDataDirectoryMode(mode);

  // Giữ tên các khóa tùy chọn hiện tại để server và test tiếp tục truyền cùng đối tượng.
  if ((applicationDirectory != null && !isAbsolutePath(applicationDirectory))
    || (projectDirectory !== null && !isAbsolutePath(projectDirectory))
    || typeof writeProbe !== 'function') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }

  const readEnvironmentVariable =
    createEnvironmentVariableReader(environmentVariables, operatingSystemPlatform);
  const candidateOptions = {
    mode,
    environmentVariables,
    readEnvironmentVariable,
    operatingSystemPlatform,
    projectPath: projectDirectory,
    writeProbeImpl: writeProbe,
  };

  /**
   * Dựng kết quả công khai sau khi thư mục đã qua guard và phép thử ghi.
   * @param dataDirectoryPath Đường dẫn vật lý được chọn.
   * @param sourceCode Giá trị source đang được startup và giao diện dùng.
   * @returns Đối tượng có cùng trường và giá trị source như phiên bản trước.
   */
  const buildDataDirectoryResult = (dataDirectoryPath, sourceCode) => ({
    dataDir: dataDirectoryPath,
    source: sourceCode,
    warnings: createDataDirectoryWarnings(dataDirectoryPath),
    systemDriveSafety: readSystemDriveSafetyDiagnostic(dataDirectoryPath, {
      env: environmentVariables,
      platform: operatingSystemPlatform,
      statfsSyncImpl: readFileSystemStatistics,
    }),
  });

  const configuredDataDirectory = readEnvironmentVariable('HARNESS_DATA_DIR');
  if (configuredDataDirectory != null && configuredDataDirectory !== '') {
    return buildDataDirectoryResult(
      probeDataDirectoryCandidate(configuredDataDirectory, candidateOptions),
      'ENV',
    );
  }

  let portableDataDirectory;
  if (applicationDirectory) {
    try {
      const portableMarker = readFileStatusOrNullWhenMissing(filePath.join(applicationDirectory, '.portable'));

      // Chỉ tệp .portable bật cách lưu dữ liệu cạnh bản Portable; một thư mục cùng tên không bật chế độ này.
      if (portableMarker?.isFile()) {
        portableDataDirectory = probeDataDirectoryCandidate(
          filePath.join(applicationDirectory, 'data'),
          candidateOptions,
        );
      }
    } catch {
      // Nếu đọc marker hoặc thử ghi cạnh bản Portable thất bại, tiếp tục tìm thư mục chuẩn của hệ điều hành.
      portableDataDirectory = undefined;
    }
  }

  if (portableDataDirectory) {
    return buildDataDirectoryResult(portableDataDirectory, 'PORTABLE');
  }

  // HOME có thể thiếu hoặc không tuyệt đối; khi đó lấy thư mục nhà mà Node.js suy ra cho tài khoản hiện tại.
  const configuredHomeDirectory = readEnvironmentVariable('HOME');
  const userHomeDirectory = isAbsolutePath(configuredHomeDirectory)
    ? configuredHomeDirectory
    : operatingSystem.homedir();
  const configuredXdgDataDirectory = readEnvironmentVariable('XDG_DATA_HOME');

  let operatingSystemDataBaseDirectory;
  // process.platform trả win32 trên Windows và darwin trên macOS; giữ nguyên các mã nền tảng của Node.js.
  if (operatingSystemPlatform === 'win32') {
    operatingSystemDataBaseDirectory = readEnvironmentVariable('LOCALAPPDATA');
  } else if (operatingSystemPlatform === 'darwin') {
    operatingSystemDataBaseDirectory = isAbsolutePath(userHomeDirectory)
      ? filePath.join(userHomeDirectory, 'Library', 'Application Support')
      : null;
  } else if (isAbsolutePath(configuredXdgDataDirectory)) {
    operatingSystemDataBaseDirectory = configuredXdgDataDirectory;
  } else {
    operatingSystemDataBaseDirectory = isAbsolutePath(userHomeDirectory)
      ? filePath.join(userHomeDirectory, '.local', 'share')
      : null;
  }

  if (!isAbsolutePath(operatingSystemDataBaseDirectory)) {
    throw createFileSystemError('ERR_DATA_DIR_OS_BASE_UNAVAILABLE');
  }

  // Giữ AH trên Windows/macOS và ah trên Linux cùng các hệ thống còn lại để không đổi vị trí dữ liệu cũ.
  const applicationDataDirectoryName =
    operatingSystemPlatform === 'win32' || operatingSystemPlatform === 'darwin' ? 'AH' : 'ah';

  return buildDataDirectoryResult(
    probeDataDirectoryCandidate(
      filePath.join(operatingSystemDataBaseDirectory, applicationDataDirectoryName),
      candidateOptions,
    ),
    'OS_STANDARD',
  );
}

/**
 * Gợi ý thư mục AH cùng ổ với dự án Windows khi dự án nằm ngoài ổ hệ thống.
 * @param options.projectPath Đường dẫn tuyệt đối tới dự án đang mở.
 * @param options.env Biến môi trường dùng để xác định ổ hệ thống.
 * @param options.platform Platform của Node.js; chỉ win32 dùng gợi ý này.
 * @param options.mode Chế độ production hoặc test giữ nguyên quy tắc hiện có.
 * @param options.writeProbeImpl Hàm thử ghi có thể thay bằng fixture.
 * @returns Gợi ý cùng các cảnh báo, hoặc null nếu không có ổ phù hợp hay không thể ghi.
 */
export function suggestSameVolumeWorkspaceRoot({
  projectPath: projectDirectory,
  env: environmentVariables = process.env,
  platform: operatingSystemPlatform = process.platform,
  mode = 'production',
  writeProbeImpl: writeProbe = probeDataDirectoryWriteAccess,
} = {}) {
  validateDataDirectoryMode(mode);

  // Chỉ Windows có gốc ổ đĩa dạng C:\; platform khác hoặc đường dẫn sai nhận null.
  if (operatingSystemPlatform !== 'win32' || !isAbsolutePath(projectDirectory)) {
    return null;
  }

  const readEnvironmentVariable =
    createEnvironmentVariableReader(environmentVariables, operatingSystemPlatform);
  const systemDriveRoot = resolveSystemDriveRoot(readEnvironmentVariable);

  if (!systemDriveRoot) {
    return null;
  }

  try {
    // realpathSync.native lấy vị trí thật của dự án trước khi chọn ổ; native là API Node.js giữ nguyên tên.
    const physicalProjectRoot = fileSystem.realpathSync.native(projectDirectory);
    const projectDriveRoot = filePath.win32.parse(physicalProjectRoot).root;

    // Không gợi ý nếu dự án ở ổ hệ thống, hoặc Node.js không trả về gốc ổ Windows hợp lệ.
    if (!/^[A-Z]:\\$/i.test(projectDriveRoot)
      || projectDriveRoot.toUpperCase() === systemDriveRoot) {
      return null;
    }

    const dataDirectoryPath = probeDataDirectoryCandidate(
      filePath.join(projectDriveRoot, 'AH'),
      {
        mode,
        environmentVariables,
        readEnvironmentVariable,
        operatingSystemPlatform,
        projectPath: projectDirectory,
        writeProbeImpl: writeProbe,
      },
    );

    return {
      dataDir: dataDirectoryPath,
      source: 'SAME_VOLUME_SUGGESTION',
      warnings: createDataDirectoryWarnings(dataDirectoryPath),
    };
  } catch {
    // Gợi ý là tùy chọn; lỗi đường dẫn hoặc quyền ghi khiến hàm trả null để caller tiếp tục cách chọn khác.
    return null;
  }
}
