/** Giúp launcher báo tiến độ thật của Codex cho watchdog trong lúc vẫn thu đầu ra để đối soát. */
import { spawn } from 'node:child_process';

const MAXIMUM_TURN_OUTPUT_BYTES = 32 * 1024 * 1024;
const PROGRESS_INTERVAL_MILLISECONDS = 5_000;

/**
 * Chạy CLI bất đồng bộ để mỗi lần CLI ghi thêm dữ liệu, launcher có thể báo cho watchdog.
 * @param executable Đường dẫn tuyệt đối tới chương trình Codex đã được launcher kiểm tra.
 * @param argumentsForProcess Các đối số đã được grant cho phép.
 * @param options Các tùy chọn bộ chạy. input là prompt, timeout là thời hạn tính bằng mili giây.
 * @param [progressIntervalMilliseconds] Số mili giây tối thiểu giữa hai thông báo tiến độ.
 * @returns Kết quả CLI gồm stdout, stderr, mã thoát hoặc lỗi khởi chạy.
 */
export function startCodexTurnProcess(executable, argumentsForProcess, { cwd, env, input, timeout },
  progressIntervalMilliseconds = PROGRESS_INTERVAL_MILLISECONDS) {
  return new Promise((resolve) => {
    const child = spawn(executable, argumentsForProcess, {
      cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const standardOutputChunks = [];
    const standardErrorOutputChunks = [];
    let lastProgressAt = Number.NEGATIVE_INFINITY;
    let outputBytes = 0;
    let failure;

    /** Ghi lý do dừng đầu tiên rồi gửi tín hiệu cho đúng tiến trình mà launcher đã mở. */
    function stopProcess(error) {
      if (failure) return;
      failure = error;
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }

    /**
     * Giữ dữ liệu trong bộ nhớ để kiểm phiên. Watchdog chỉ nhận một dòng báo có dữ liệu mới.
     * @param destination Danh sách khối dữ liệu của stdout hoặc stderr.
     * @param chunk Dữ liệu vừa nhận từ CLI.
     */
    function captureChunk(destination, chunk) {
      if (failure) return;
      outputBytes += chunk.length;
      if (outputBytes > MAXIMUM_TURN_OUTPUT_BYTES) {
        stopProcess(new Error('Codex output limit exceeded.'));
        return;
      }
      destination.push(chunk);
      const receivedAt = Date.now();
      if (receivedAt - lastProgressAt >= progressIntervalMilliseconds) {
        lastProgressAt = receivedAt;
        process.stdout.write('[codex] CLI emitted new output.\n');
      }
    }

    const commandDeadline = setTimeout(() => stopProcess(new Error('Codex command deadline exceeded.')), timeout);
    child.stdout.on('data', (chunk) => captureChunk(standardOutputChunks, chunk));
    child.stderr.on('data', (chunk) => captureChunk(standardErrorOutputChunks, chunk));
    child.once('error', (error) => { failure ??= error; });
    // Nếu CLI thoát trước khi đọc stdin, đợi sự kiện close để lấy mã thoát và thông báo lỗi gốc.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('close', (status, signal) => {
      clearTimeout(commandDeadline);
      resolve({ status, signal, error: failure,
        stdout: Buffer.concat(standardOutputChunks).toString('utf8'),
        stderr: Buffer.concat(standardErrorOutputChunks).toString('utf8') });
    });
  });
}