/**
 * Tệp Core này tìm công cụ quản lý mã nguồn của dự án đang mở và chạy lệnh của công cụ đó.
 * Server, Harness Engine và bộ phân giải thư mục dữ liệu gọi các hàm được xuất ở đây.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { spawn as spawnChildProcess } from 'node:child_process';
// Dùng các hàm hỗ trợ hiện có để tạo lỗi Harness và đọc dấu kho mà không dừng khi dấu bị thiếu.
import {
  createFileSystemError,
  readFileStatusOrNullWhenMissing as readFileStatusOrReturnNull,
} from './safe_file_system_operation.mjs';

// Mặc định Harness chờ lệnh của công cụ quản lý mã nguồn tối đa 10 giây nếu bên gọi không truyền timeoutMs.
const DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS = 10_000;

// Node.js chỉ nhận độ trễ bộ hẹn giờ đến 2.147.483.647 mili giây.
// Giá trị lớn hơn bị đổi thành thời hạn rất ngắn, nên runVersionControlCommand từ chối chúng.
const MAXIMUM_TIMER_DELAY_MILLISECONDS = 2 ** 31 - 1;

// Dùng tên nội bộ đầy đủ cho lỗi đối số, nhưng giữ nguyên mã đã được các caller nhận.
const ERROR_INVALID_ARGUMENT_VALUE = 'ERR_INVALID_ARG_VALUE';

/**
 * Tìm dấu kho gần dự án nhất, ưu tiên Plastic trước Git trong cùng thư mục.
 * @param projectRoot Thư mục dự án cần dò.
 * @returns Loại kho và gốc của nó; `root` là null nếu không tìm thấy dấu kho.
 * @throws ERR_INVALID_ARG_VALUE nếu dự án là tệp; lỗi Node.js khi đọc đường dẫn được chuyển lên.
 */
function detectProjectVersionControl(projectRoot) {
  // Đưa đường dẫn lối tắt về nơi dự án thật sự nằm trước khi lần lên các thư mục cha.
  let currentDirectory = fileSystem.realpathSync.native(projectRoot);

  // Harness chỉ dò dấu kho từ một thư mục; nếu projectRoot là tệp thì trả lỗi trước khi tìm kho.
  if (!fileSystem.statSync(currentDirectory).isDirectory()) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE', { path: projectRoot });
  }

  // Với D:\\Shop\\src, kiểm tra src trước rồi đi lên Shop và tiếp tục đến gốc ổ đĩa nếu cần.
  // Dừng ở dấu đầu tiên để chọn kho gần dự án nhất và giữ nguyên thứ tự ưu tiên hiện có.
  while (true) {
    // Plastic được kiểm trước Git, nên .plastic được chọn nếu hai dấu cùng nằm trong một thư mục.
    const plasticMarker = readFileStatusOrReturnNull(filePath.join(currentDirectory, '.plastic'));
    if (plasticMarker?.isDirectory()) {
      return { vcsType: 'plastic', root: currentDirectory };
    }

    // Git dùng .git dạng thư mục ở bản checkout thường và có thể dùng tệp trỏ ở worktree.
    const gitMarker = readFileStatusOrReturnNull(filePath.join(currentDirectory, '.git'));
    if (gitMarker?.isDirectory() || gitMarker?.isFile()) {
      return { vcsType: 'git', root: currentDirectory };
    }

    // dirname trả lại chính nó tại gốc ổ đĩa, nên lúc đó không còn thư mục nào để dò.
    const parentDirectory = filePath.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      return { vcsType: 'none', root: null };
    }

    currentDirectory = parentDirectory;
  }
}

/**
 * Nhận diện một phần tử không phải chuỗi trong danh sách đối số lệnh.
 * @param commandArgument Một phần tử trong mảng commandArguments.
 * @returns true khi phần tử không phải chuỗi và lệnh phải bị từ chối.
 */
function isNonStringCommandArgument(commandArgument) {
  return typeof commandArgument !== 'string';
}

/**
 * Chạy Git hoặc Plastic sau khi kiểm tra loại kho, đối số, thời hạn và thư mục làm việc.
 * @param versionControlType Loại kho đã dò: `plastic`, `git` hoặc `none`.
 * @param commandArguments Mỗi phần tử là một đối số riêng, không ghép thành lệnh shell.
 * @param options Thư mục chạy và tùy chọn mở tiến trình.
 * @param options.cwd Thư mục làm việc phải tồn tại.
 * @param [options.timeoutMs=10000] Thời gian chờ tính bằng mili giây trước khi dừng tiến trình.
 * @param [options.spawnImpl=spawn] Hàm mở tiến trình; bên gọi có thể truyền hàm khác.
 * @returns Kết quả có `ok`, `cliAvailable`, `errorCode`, `exitCode`, `signal`, `stdout` và `stderr`.
 *   Lỗi đối số, thư mục, khởi chạy, lệnh hoặc quá hạn được trả trong `errorCode`.
 */
async function runVersionControlCommand(versionControlType, commandArguments, {
  cwd: workingDirectory,
  timeoutMs: timeoutMilliseconds = DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS,
  spawnImpl: spawnChildProcessImplementation = spawnChildProcess,
} = {}) {
  /**
   * Tạo đúng cấu trúc kết quả dùng khi Harness chưa nhận được kết quả từ tiến trình.
   * @param errorCode Mã lỗi giải thích vì sao yêu cầu chưa chạy hoặc chưa mở được công cụ.
   *   Giá trị có thể là ERR_INVALID_ARG_VALUE hoặc một mã ERR_VCS_*.
   * @returns Kết quả thất bại với cliAvailable false, exitCode và signal null, stdout và stderr rỗng.
   */
  function createCommandFailure(errorCode) {
    return {
      ok: false,
      cliAvailable: false,
      errorCode,
      // Chưa có tiến trình gửi mã thoát, tín hiệu dừng hoặc dữ liệu cho hai luồng đầu ra.
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
    };
  }

  // Giữ nguyên thứ tự kiểm tra: loại công cụ quản lý mã nguồn, mảng đối số, từng chuỗi, thời hạn rồi hàm spawn.
  // Dữ liệu sai nhận ERR_INVALID_ARG_VALUE trước khi Harness kiểm tra cwd hoặc mở tiến trình.
  if (!['plastic', 'git', 'none'].includes(versionControlType)
    || !Array.isArray(commandArguments)
    || commandArguments.some(isNonStringCommandArgument)
    || !Number.isInteger(timeoutMilliseconds)
    || timeoutMilliseconds < 1
    || timeoutMilliseconds > MAXIMUM_TIMER_DELAY_MILLISECONDS
    || typeof spawnChildProcessImplementation !== 'function') {
    return createCommandFailure(ERROR_INVALID_ARGUMENT_VALUE);
  }

  // Giá trị none nghĩa là bước dò dấu kho chưa tìm thấy nơi được hỗ trợ để chạy lệnh.
  if (versionControlType === 'none') {
    return createCommandFailure('ERR_VCS_NOT_DETECTED');
  }

  // Kiểm tra cwd trước khi spawn để thư mục bị xóa hoặc đường dẫn trỏ tới tệp không mở được công cụ.
  try {
    if (!fileSystem.statSync(workingDirectory).isDirectory()) {
      return createCommandFailure('ERR_VCS_INVALID_CWD');
    }
  } catch {
    // statSync có thể ném lỗi khi cwd không tồn tại hoặc không đọc được; bên gọi vẫn nhận mã cũ này.
    return createCommandFailure('ERR_VCS_INVALID_CWD');
  }

  /**
   * Đổi lỗi khởi chạy của Node.js thành mã lỗi mà bên gọi hiện tại đã nhận.
   * @param error Lỗi Node.js do spawn hoặc sự kiện error của tiến trình cung cấp.
   * @returns ERR_VCS_CLI_NOT_FOUND cho ENOENT; các lỗi khởi chạy khác trả ERR_VCS_SPAWN_FAILED.
   */
  function classifyProcessStartError(error) {
    // ENOENT cho biết Node.js không tìm thấy chương trình hoặc một đường dẫn cần để mở nó.
    if (error.code === 'ENOENT') {
      return 'ERR_VCS_CLI_NOT_FOUND';
    }
    return 'ERR_VCS_SPAWN_FAILED';
  }

  // Git cần cờ này để in tên tệp Unicode dễ đọc; Plastic nhận nguyên mảng đối số của caller.
  const isGit = versionControlType === 'git';
  const executableName = isGit ? 'git' : 'cm';
  const executableArguments = isGit
    ? ['-c', 'core.quotepath=false', ...commandArguments]
    : commandArguments;

  // Giữ biến tiến trình trong phạm vi hàm để các hàm nhận sự kiện bên dưới dùng chung.
  let childProcess;

  // Truyền từng đối số riêng cho Node.js với shell false để dấu cách trong tên tệp không bị tách.
  try {
    childProcess = spawnChildProcessImplementation(executableName, executableArguments, {
      cwd: workingDirectory,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    // Nếu spawnImpl ném lỗi ngay, đổi mã Node.js sang mã ERR_VCS_* trước khi trả kết quả.
    return createCommandFailure(classifyProcessStartError(error));
  }

  // Tiến trình đã mở; Promise đăng ký các luồng và sự kiện rồi gửi kết quả về bên gọi.
  return new Promise(waitForCommandResult);

  /**
   * Thu stdout/stderr và nối các sự kiện tiến trình với một kết quả duy nhất.
   * @param resolveCommandResult Hàm của Promise dùng để trả kết quả về runVersionControlCommand.
   */
  function waitForCommandResult(resolveCommandResult) {
    // Giữ từng mảnh dưới dạng byte để chữ UTF-8 bị chia giữa hai sự kiện vẫn ghép lại đúng.
    const standardOutputChunks = [];
    const standardErrorChunks = [];

    // Hai cờ này phân loại lần đóng tiến trình và chặn gửi kết quả lặp.
    let hasFinished = false;
    let hasTimedOut = false;

    /**
     * Lưu một mảnh stdout của tiến trình để ghép thành văn bản khi lệnh kết thúc.
     * @param outputChunk Mảnh byte vừa được Node.js nhận từ stdout.
     */
    function collectStandardOutput(outputChunk) {
      standardOutputChunks.push(Buffer.from(outputChunk));
    }

    /**
     * Lưu một mảnh stderr riêng để cảnh báo không bị trộn với stdout.
     * @param errorChunk Mảnh byte vừa được Node.js nhận từ stderr.
     */
    function collectStandardError(errorChunk) {
      standardErrorChunks.push(Buffer.from(errorChunk));
    }

    /**
     * Xử lý lúc tiến trình đã đóng và cung cấp mã thoát cùng tín hiệu dừng.
     * @param exitCode Mã thoát của tiến trình, thường là 0 khi lệnh thành công.
     * @param processSignal Tín hiệu hệ điều hành đã dùng để dừng tiến trình, hoặc null.
     */
    function handleProcessClose(exitCode, processSignal) {
      // Nếu kill('SIGKILL') phát close đồng bộ, chốt kết quả ngay; handleCommandTimeout vẫn tiếp tục dọn luồng và tiến trình.

      let errorCode = null;

      // Hết thời hạn luôn dùng ERR_VCS_TIMEOUT; nếu chưa hết giờ, mã thoát khác 0 hoặc signal là lỗi lệnh.
      if (hasTimedOut) {
        errorCode = 'ERR_VCS_TIMEOUT';
      } else if (exitCode !== 0 || processSignal != null) {
        errorCode = 'ERR_VCS_COMMAND_FAILED';
      }

      finishCommand(errorCode, true, exitCode, processSignal);
    }

    /**
     * Báo lỗi khi Node.js không mở được chương trình sau khi tiến trình đã được tạo.
     * @param error Lỗi Node.js được gửi qua sự kiện error.
     */
    function handleProcessError(error) {
      // Sau khi timer đã hết, timeout handler sẽ trả ERR_VCS_TIMEOUT thay cho lỗi dừng tiến trình.
      if (!hasTimedOut) {
        finishCommand(classifyProcessStartError(error), false);
      }
    }

    /**
     * Dừng chờ khi lệnh quá hạn, đóng hai luồng, bỏ giữ tiến trình rồi chốt lỗi timeout.
     */
    function handleCommandTimeout() {
      // Đặt cờ trước kill để close phát đồng bộ cũng được phân loại là timeout.
      hasTimedOut = true;

      try {
        // SIGKILL yêu cầu hệ điều hành dừng cưỡng bức tiến trình đã vượt thời hạn.
        childProcess.kill('SIGKILL');
      } catch {
        // Tiến trình có thể vừa thoát trước lệnh kill; thời hạn vẫn đã hết nên bên gọi nhận ERR_VCS_TIMEOUT.
      }

      // Sau kill, đóng từng luồng và gọi unref trước khi finishCommand hủy timer rồi gỡ các listener.
      childProcess.stdout?.destroy?.();
      childProcess.stderr?.destroy?.();
      childProcess.unref?.();

      // Nếu close chưa chốt kết quả đồng bộ trong kill, các đối số mặc định giữ exitCode và signal là null.
      finishCommand('ERR_VCS_TIMEOUT', true);
    }

    // Tạo timer sau khi khai báo callback nhưng trước mọi listener; mặc định thời hạn là 10 giây.
    const commandDeadlineTimer = setTimeout(handleCommandTimeout, timeoutMilliseconds);

    /**
     * Chốt kết quả một lần rồi hủy timer và gỡ các listener còn đăng ký.
     * @param errorCode Mã `ERR_VCS_*`, hoặc null nếu lệnh thành công.
     * @param commandLineToolAvailable true nếu Node.js đã mở được công cụ.
     * @param [exitCode] Mã thoát, hoặc null nếu tiến trình chưa cung cấp.
     * @param [processSignal] Tín hiệu dừng, hoặc null nếu không có.
     */
    function finishCommand(errorCode, commandLineToolAvailable, exitCode = null, processSignal = null) {
      // handleProcessClose có thể chốt trong lúc kill; handleCommandTimeout chốt sau cleanup nếu close chưa chốt.
      // hasFinished được đặt trước khi dọn tài nguyên để lần gọi lặp không gửi thêm một kết quả.
      if (hasFinished) {
        return;
      }
      hasFinished = true;

      // Hủy đếm ngược trước khi bỏ listener để timer không xử lý lại lệnh đã có kết quả.
      clearTimeout(commandDeadlineTimer);

      // Gỡ đúng các hàm đã đăng ký để dữ liệu hoặc sự kiện đến muộn không chốt kết quả lần nữa.
      childProcess.off('close', handleProcessClose);
      childProcess.off('error', handleProcessError);
      childProcess.stdout?.off('data', collectStandardOutput);
      childProcess.stderr?.off('data', collectStandardError);

      // Bên gọi đọc ok và cliAvailable riêng để phân biệt lệnh thất bại với việc thiếu chương trình chạy lệnh.
      resolveCommandResult({
        ok: errorCode === null,
        cliAvailable: commandLineToolAvailable,
        errorCode,
        exitCode,
        signal: processSignal,
        // Ghép byte trước khi giải mã để ký tự tiếng Việt chia qua nhiều mảnh không bị hỏng.
        stdout: Buffer.concat(standardOutputChunks).toString('utf8'),
        stderr: Buffer.concat(standardErrorChunks).toString('utf8'),
      });
    }

    // Đăng ký theo đúng thứ tự hiện tại sau khi timer đã tồn tại để finishCommand luôn hủy được timer.
    childProcess.stdout?.on('data', collectStandardOutput);
    childProcess.stderr?.on('data', collectStandardError);
    childProcess.once('close', handleProcessClose);
    childProcess.on('error', handleProcessError);
  }
}

// Mô-đun khởi động dùng hàm dò kho. Bên cần chạy lệnh gọi adapter qua hàm còn lại.
export {
  detectProjectVersionControl,
  runVersionControlCommand,
};
