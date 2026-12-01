# Mẫu tệp JavaScript theo chuẩn Harness

Mẫu dựa trên `core/version_control_adapter.mjs`. Mẫu đầy đủ bên dưới minh họa cách đặt tên, viết chú thích và đọc luồng từ nơi nhận sự kiện đến nơi trả kết quả.

Mô-đun nhập hàm tạo lỗi và hàm đọc trạng thái tệp từ `./safe_file_system_operation.mjs`.

## Đọc mẫu theo luồng

| Vị trí | Điều cần đối chiếu |
|---|---|
| Đầu tệp và hằng số | Nêu chức năng chung của tệp. `fileSystem`, `workingDirectory` và `DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS` cho biết đúng vai trò hoặc đơn vị. `node:fs` giữ tên do Node.js quy định. |
| `detectProjectVersionControl` | Giải nghĩa `versionControlType` và `repositoryRoot` bằng giá trị trả về. Chú thích trước vòng lặp cho ví dụ mở `D:/Shop/src`, kiểm tra `src` trước rồi tới `Shop`. |
| Đầu `runVersionControlCommand` | Giải thích từng nhóm kiểm đầu vào. Một đường dẫn có dấu cách là một đối số. `ENOENT` giữ nguyên tên và có giải thích ở nơi đọc mã lỗi. |
| `handleProcessClose` → `finishCommand` | Đọc nơi nhận `close` trước, rồi đọc nơi chốt kết quả. `finishCommand` dùng lại tên hàm nhận `close` để gỡ đúng hàm đã đăng ký. `commandDeadlineTimer` nằm trước chỗ gọi `clearTimeout`. |
| Thân `finishCommand` | Câu ví dụ `git status` đứng riêng. Cụm `10 giây (thời hạn mặc định)` nằm trên cùng dòng. Comment gọi tên hai nơi có thể gọi hàm và cho thấy `hasFinished` được đặt trước khi gỡ hàm nghe và trả kết quả. |
| Cuối `waitForCommandResult` | Tạo bộ hẹn giờ trước khi đăng ký sự kiện. Khi refactor, đối chiếu thứ tự này ở ca thành công, lỗi khởi chạy, quá hạn và `close` xuất hiện lúc quá hạn. |

## Mẫu đầy đủ

```js
/**
 * Tìm công cụ quản lý mã nguồn của dự án đang mở.
 * Harness dùng công cụ đó để chạy các lệnh như hỏi tệp nào đã thay đổi.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { spawn as spawnChildProcess } from 'node:child_process';
// Mẫu dùng hai hàm đang có trong phần hệ thống tệp. Tên cục bộ viết đầy đủ theo quy ước.
import {
  createFileSystemError,
  readFileStatusOrNullWhenMissing,
} from './safe_file_system_operation.mjs';

// Nếu người gọi không đặt thời hạn riêng, Harness chờ lệnh quản lý mã nguồn tối đa 10 giây.
const DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS = 10_000;

// Node.js chỉ hẹn giờ đến 2.147.483.647 mili giây.
// Truyền số lớn hơn sẽ làm bộ hẹn giờ báo hết hạn sau khoảng 1 mili giây.
const MAXIMUM_TIMER_DELAY_MILLISECONDS = 2 ** 31 - 1;

/**
 * Tìm công cụ quản lý mã nguồn của dự án bằng cách kiểm tra thư mục đang mở rồi lùi lên từng thư mục cha.
 * @param projectRoot Thư mục người dùng mở trong Harness, ví dụ D:/Shop/src.
 * @returns versionControlType là tên công cụ. repositoryRoot là thư mục nơi tìm thấy dấu của công cụ đó.
 *   Trên Windows, nếu thấy D:/Shop/.git, hàm trả { versionControlType: 'git', repositoryRoot: 'D:\\Shop' }.
 *   Nếu tìm hết các thư mục cha mà không thấy dấu nào, hàm trả { versionControlType: 'none', repositoryRoot: null }.
 * @throws ERROR_INVALID_ARGUMENT_VALUE nếu projectRoot trỏ tới một tệp.
 *   Lỗi của Node.js khi đọc đường dẫn được chuyển cho người gọi.
 */
export function detectProjectVersionControl(projectRoot) {
  // Nếu đường dẫn đang mở trỏ sang một nơi khác trên đĩa, lấy vị trí thật rồi mới tìm thư mục cha.
  let currentDirectory = fileSystem.realpathSync.native(projectRoot);
  if (!fileSystem.statSync(currentDirectory).isDirectory()) {
    throw createFileSystemError('ERROR_INVALID_ARGUMENT_VALUE', { path: projectRoot });
  }

  // Nếu người dùng mở D:/Shop/src, bắt đầu tìm ở src. Tại mỗi thư mục, tìm .plastic hoặc .git.
  // Nếu src không có cả hai, lùi lên D:/Shop. Thấy D:/Shop/.git thì trả D:/Shop và dừng.
  // Chỉ tìm tiếp lên D:/ khi cả src và Shop đều không có dấu.
  while (true) {
    // Thư mục .plastic cho biết Plastic đang quản lý mã nguồn ở đây.
    // Nếu cùng thư mục có cả .plastic và .git, Harness chọn Plastic vì kiểm .plastic trước.
    const plasticMarker = readFileStatusOrNullWhenMissing(filePath.join(currentDirectory, '.plastic'));
    if (plasticMarker?.isDirectory()) {
      return { versionControlType: 'plastic', repositoryRoot: currentDirectory };
    }

    // Git có thể dùng thư mục .git hoặc một tệp .git.
    // Tệp .git chỉ tới nơi Git lưu dữ liệu cho bản làm việc này.
    const gitMarker = readFileStatusOrNullWhenMissing(filePath.join(currentDirectory, '.git'));
    if (gitMarker?.isDirectory() || gitMarker?.isFile()) {
      return { versionControlType: 'git', repositoryRoot: currentDirectory };
    }

    // Khi đã tới D:/, thư mục cha vẫn là D:/.
    // Trả kết quả không tìm thấy để vòng lặp khỏi kiểm tra D:/ lần nữa.
    const parentDirectory = filePath.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      return { versionControlType: 'none', repositoryRoot: null };
    }
    currentDirectory = parentDirectory;
  }
}

/**
 * Chạy một lệnh quản lý mã nguồn ở thư mục đã chọn, chẳng hạn hỏi tệp nào đã thay đổi trong D:/Shop.
 * @param versionControlType Tên công cụ do detectProjectVersionControl tìm được, ví dụ 'git'.
 * @param commandArguments Mỗi chuỗi là một phần của lệnh.
 *   Ví dụ ['status', 'src/main screen.js'] gồm tên lệnh và một đường dẫn có dấu cách.
 * @param [options] Thư mục chạy lệnh, thời hạn chờ và hàm mở tiến trình.
 * @param options.workingDirectory Thư mục chạy lệnh, ví dụ D:/Shop.
 * @param [options.timeoutMilliseconds=10000] Số mili giây Harness chờ lệnh kết thúc.
 * @param [options.startProcess] Hàm mở tiến trình. Mặc định dùng Node.js.
 *   Test có thể truyền hàm giả lập.
 * @returns Kết quả khi lệnh kết thúc, mở thất bại hoặc hết thời hạn.
 *   Lệnh thành công trả succeeded: true, exitCode: 0 và có thể có danh sách tệp trong standardOutput.
 *   Nếu không mở được công cụ, commandLineToolAvailable là false và errorCode cho biết lý do.
 */
export async function runVersionControlCommand(versionControlType, commandArguments, {
  workingDirectory,
  timeoutMilliseconds = DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS,
  startProcess = spawnChildProcess,
} = {}) {
  /**
   * Dựng kết quả khi lệnh chưa được chạy. Người gọi vẫn đọc được errorCode để báo lỗi.
   * @param errorCode Mã Harness xác định khi kiểm đầu vào hoặc khi mở tiến trình thất bại.
   * @returns Kết quả thất bại. Vì chưa có tiến trình chạy lệnh, exitCode và signal là null.
   *   Hai luồng đầu ra là chuỗi rỗng.
   */
  function createCommandFailure(errorCode) {
    return {
      succeeded: false,
      commandLineToolAvailable: false,
      errorCode,
      // Công cụ chưa chạy nên chưa có mã thoát, tín hiệu dừng hay nội dung đầu ra.
      exitCode: null,
      signal: null,
      standardOutput: '',
      standardErrorOutput: '',
    };
  }

  // Mỗi phần tử phải là chuỗi.
  // Ví dụ, giữ nguyên 'src/main screen.js' trong một phần tử để công cụ nhận đúng tên tệp.
  const hasValidCommandArguments = Array.isArray(commandArguments)
    && commandArguments.every(isTextCommandArgument);
  // Chỉ nhận số nguyên theo mili giây, từ 1 đến giới hạn bộ hẹn giờ của Node.js.
  const hasValidTimeout = Number.isInteger(timeoutMilliseconds)
    && timeoutMilliseconds >= 1
    && timeoutMilliseconds <= MAXIMUM_TIMER_DELAY_MILLISECONDS;
  // Trả lỗi đầu vào trước khi mở công cụ.
  // Ví dụ, người gọi nhận lỗi này nếu truyền số 42 làm đối số lệnh.
  if (!['plastic', 'git', 'none'].includes(versionControlType)
    || !hasValidCommandArguments || !hasValidTimeout || typeof startProcess !== 'function') {
    return createCommandFailure('ERROR_INVALID_ARGUMENT_VALUE');
  }
  // 'none' nghĩa là Harness chưa tìm thấy dấu của công cụ được hỗ trợ trong dự án.
  // Lúc này chưa có chương trình để chạy lệnh.
  if (versionControlType === 'none') {
    return createCommandFailure('ERROR_VERSION_CONTROL_NOT_DETECTED');
  }
  // Công cụ sẽ chạy trong workingDirectory.
  // Nếu thư mục vừa bị xóa hoặc đường dẫn trỏ đến tệp, báo lỗi trước khi mở công cụ.
  try {
    if (!fileSystem.statSync(workingDirectory).isDirectory()) {
      return createCommandFailure('ERROR_VERSION_CONTROL_WORKING_DIRECTORY_INVALID');
    }
  } catch {
    return createCommandFailure('ERROR_VERSION_CONTROL_WORKING_DIRECTORY_INVALID');
  }

  /**
   * Đọc lỗi Node.js để biết công cụ bị thiếu hay khởi chạy thất bại vì nguyên nhân khác.
   * @param error Lỗi Node.js báo lúc mở tiến trình.
   * @returns Mã Harness dùng để báo lý do khởi chạy thất bại.
   */
  function classifyProcessStartError(error) {
    // ENOENT là lỗi không tìm thấy tệp hoặc đường dẫn.
    // Khi gặp mã này lúc mở tiến trình, Harness báo không tìm thấy lệnh.
    if (error.code === 'ENOENT') return 'ERROR_VERSION_CONTROL_COMMAND_LINE_TOOL_NOT_FOUND';
    return 'ERROR_VERSION_CONTROL_PROCESS_START_FAILED';
  }

  const isGit = versionControlType === 'git';
  // Tên chương trình trên máy là git cho Git và cm cho Plastic.
  const executableName = isGit ? 'git' : 'cm';
  // Tùy chọn core.quotepath=false giúp Git in tên tệp tiếng Việt dưới dạng dễ đọc.
  // Giữ từng đối số trong mảng để tên tệp có dấu cách đi nguyên vẹn.
  const executableArguments = isGit ? ['-c', 'core.quotepath=false', ...commandArguments] : commandArguments;
  let childProcess;
  // Truyền tên chương trình và mảng đối số trực tiếp cho Node.js.
  // Dùng shell: false để trình thông dịch lệnh không tách hoặc diễn giải lại tên tệp.
  try {
    childProcess = startProcess(executableName, executableArguments, {
      cwd: workingDirectory,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return createCommandFailure(classifyProcessStartError(error));
  }

  return new Promise(waitForCommandResult);

  /**
   * Thu nội dung công cụ in ra. Trả kết quả khi lệnh xong, không mở được hoặc quá hạn.
   * @param resolveCommandResult Hàm gửi kết quả về cho người gọi đang chờ.
   */
  function waitForCommandResult(resolveCommandResult) {
    // Gom byte rồi mới đổi sang chữ.
    // Một chữ tiếng Việt có thể tới thành hai mảnh. Đổi từng mảnh riêng có thể làm chữ bị lỗi.
    const standardOutputChunks = [];
    const standardErrorOutputChunks = [];
    // Đặt thành true ngay khi finishCommand bắt đầu xử lý kết quả, trước khi gỡ các hàm nghe.
    let hasFinished = false;
    // handleCommandTimeout đặt cờ này trước khi yêu cầu dừng công cụ.
    // Nếu Node.js báo close sau đó, handleProcessClose dùng cờ để trả lỗi quá hạn.
    let hasTimedOut = false;

    /**
     * Lưu phần nội dung công cụ vừa in ra, chẳng hạn tên các tệp đã thay đổi.
     * @param outputChunk Mảnh dữ liệu vừa nhận từ đầu ra thông thường.
     */
    function collectStandardOutput(outputChunk) {
      standardOutputChunks.push(Buffer.from(outputChunk));
    }

    /**
     * Lưu phần công cụ gửi qua luồng lỗi. Một lệnh vẫn có thể thành công dù đã in cảnh báo vào luồng này.
     * @param outputChunk Mảnh dữ liệu vừa nhận từ luồng lỗi.
     */
    function collectStandardErrorOutput(outputChunk) {
      standardErrorOutputChunks.push(Buffer.from(outputChunk));
    }

    /**
     * Đọc mã thoát khi công cụ đã đóng và hai luồng đã gửi xong nội dung.
     * @param exitCode Mã công cụ trả về, ví dụ 0 nếu lệnh thành công.
     * @param signal Tín hiệu làm tiến trình dừng, hoặc null nếu hệ điều hành không báo tín hiệu.
     */
    function handleProcessClose(exitCode, signal) {
      let errorCode = null;
      // Nếu bộ hẹn giờ đã yêu cầu dừng lệnh thì báo quá hạn.
      // Với các trường hợp khác, mã thoát khác 0 hoặc tín hiệu dừng cho biết lệnh thất bại.
      if (hasTimedOut) errorCode = 'ERROR_VERSION_CONTROL_COMMAND_TIMEOUT';
      else if (exitCode !== 0 || signal != null) errorCode = 'ERROR_VERSION_CONTROL_COMMAND_FAILED';
      finishCommand(errorCode, true, exitCode, signal);
    }

    /**
     * Báo lỗi khởi chạy nếu lệnh chưa bị đánh dấu quá hạn.
     * @param error Lỗi do Node.js báo khi mở công cụ.
     */
    function handleProcessError(error) {
      if (!hasTimedOut) finishCommand(classifyProcessStartError(error), false);
    }

    /**
     * Dừng chờ sau khi hết giờ, đóng hai luồng và trả lỗi quá hạn cho người gọi.
     */
    function handleCommandTimeout() {
      hasTimedOut = true;
      try {
        // SIGKILL yêu cầu hệ điều hành dừng cưỡng bức tiến trình đã quá hạn.
        childProcess.kill('SIGKILL');
      } catch {
        // Công cụ có thể vừa thoát đúng lúc Harness yêu cầu dừng. Người gọi vẫn nhận kết quả quá hạn.
      }
      childProcess.stdout?.destroy?.();
      childProcess.stderr?.destroy?.();
      childProcess.unref?.();
      finishCommand('ERROR_VERSION_CONTROL_COMMAND_TIMEOUT', true);
    }

    // Bắt đầu tính thời gian chờ lệnh.
    // Nếu lệnh xong trước hạn, finishCommand dùng bộ hẹn giờ này để hủy đếm ngược.
    const commandDeadlineTimer = setTimeout(handleCommandTimeout, timeoutMilliseconds);

    /**
     * Gửi kết quả một lần cho người gọi.
     * Gỡ các hàm nhận sự kiện và hủy bộ hẹn giờ để lệnh đã xong không bị xử lý thêm.
     * @param errorCode Mã lỗi Harness, hoặc null nếu lệnh thành công.
     * @param commandLineToolAvailable Cho biết Harness đã mở được công cụ.
     * @param [exitCode] Mã thoát, ví dụ 0 nếu lệnh thành công. null nghĩa là chưa nhận được mã.
     * @param [signal] Tín hiệu làm tiến trình dừng, hoặc null nếu không có.
     */
    function finishCommand(errorCode, commandLineToolAvailable, exitCode = null, signal = null) {
      // Ví dụ, Harness chạy `git status` để xem tệp nào đã thay đổi.
      // Nếu Git vẫn chạy sau 10 giây (thời hạn mặc định), `handleCommandTimeout` yêu cầu hệ điều hành dừng Git rồi gọi `finishCommand`.
      // Khi Git thoát và hai luồng đầu ra đóng, Node.js có thể phát sự kiện `close`.
      // Nếu `handleProcessClose` nhận sự kiện đó, hàm này cũng gọi `finishCommand`.
      // Lần gọi đầu đặt `hasFinished` trước khi gỡ các hàm nghe và gửi kết quả.
      // Lần gọi sau gặp `hasFinished === true` thì thoát ngay, khỏi xử lý lại cùng một lệnh.
      if (hasFinished) return;
      hasFinished = true;

      // Hủy bộ hẹn giờ khi chốt kết quả.
      // Nếu Git xong trước hạn, bộ hẹn giờ sẽ không gọi `handleCommandTimeout` cho lệnh đã xong.
      clearTimeout(commandDeadlineTimer);

      // Harness ngừng nghe sự kiện đóng, lỗi và dữ liệu của lệnh này vì đã có kết quả để trả.
      childProcess.off('close', handleProcessClose);
      childProcess.off('error', handleProcessError);
      childProcess.stdout?.off('data', collectStandardOutput);
      childProcess.stderr?.off('data', collectStandardErrorOutput);

      // Harness coi lệnh thành công khi không có mã lỗi.
      // Gửi trạng thái và nội dung đã thu về cho bên gọi đang chờ.
      resolveCommandResult({
        succeeded: errorCode === null,
        commandLineToolAvailable,
        errorCode,
        exitCode,
        signal,
        // Ghép byte của mỗi luồng rồi mới đọc thành chữ.
        // Một chữ tiếng Việt có thể nằm ở cuối mảnh này và đầu mảnh kế tiếp.
        standardOutput: Buffer.concat(standardOutputChunks).toString('utf8'),
        standardErrorOutput: Buffer.concat(standardErrorOutputChunks).toString('utf8'),
      });
    }

    // Đăng ký nhận dữ liệu, sự kiện đóng và lỗi khởi chạy sau khi đã đặt bộ hẹn giờ.
    childProcess.stdout?.on('data', collectStandardOutput);
    childProcess.stderr?.on('data', collectStandardErrorOutput);
    childProcess.once('close', handleProcessClose);
    childProcess.on('error', handleProcessError);
  }
}

/**
 * Kiểm tra mỗi đối số trước khi giao cho Node.js.
 * @param commandArgument Một phần tử như 'src/main screen.js'.
 * @returns true nếu phần tử là chuỗi.
 */
function isTextCommandArgument(commandArgument) {
  return typeof commandArgument === 'string';
}
```
