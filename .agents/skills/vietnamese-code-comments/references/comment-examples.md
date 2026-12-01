# Ví dụ thực hành: Comment tiếng Việt tự nhiên cho Multi-Agents-Harness

Tài liệu đối chiếu nhanh mẫu **Không nên** (văn phong AI / kể lại code / hứa quá mức) và **Nên** (cụ thể, đúng hành vi thật của Harness).

## 1. Tên đầy đủ, hằng số, hàm và vòng lặp

Ví dụ theo thao tác thử lại trong `core/safe_file_system_operation.mjs`. Khi cần nhập mô-đun Node.js, dùng `import fileSystem from 'node:fs'`.

```js
// Các mã Node.js mà Harness cho thử lại, ví dụ khi đổi tên hoặc ghi tệp trên Windows.
// EBUSY báo tài nguyên đang bận. EPERM báo hệ điều hành không cho thực hiện thao tác.
// EACCES báo truy cập bị từ chối. Nếu lỗi vẫn còn khi hết lượt, chuyển lỗi cho bên gọi.
const RETRYABLE_FILE_SYSTEM_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

// Tính cả lần chạy đầu để một tệp đang bị khóa không giữ luồng tích hợp mãi.
const DEFAULT_MAXIMUM_OPERATION_ATTEMPTS = 5;

// Chờ 50 mili giây sau lần lỗi đầu. Các lần sau tăng dần để nhường tài nguyên.
const DEFAULT_INITIAL_RETRY_DELAY_MILLISECONDS = 50;

// Chặn thời gian chờ giữa hai lần thử ở 400 mili giây để giới hạn thời gian chặn luồng.
const DEFAULT_MAXIMUM_RETRY_DELAY_MILLISECONDS = 400;

// Một ô số nguyên trong bộ nhớ chia sẻ cho Atomics.wait tạm dừng luồng giữa hai lần thử.
const synchronousRetryWaitCell = new Int32Array(
  new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
);

/**
 * Thử lại thao tác tệp đồng bộ để lượt tích hợp có thể tiếp tục khi tài nguyên vừa được nhả.
 * @param operation Thao tác có thể gọi lại, ví dụ đổi tên tệp tạm đã ghi xong.
 * @param [options] Cấu hình số lần thử và thời gian chờ.
 * @param [options.maximumOperationAttempts=5] Tổng số lần gọi operation, gồm lần đầu.
 * @param [options.initialRetryDelayMilliseconds=50] Thời gian chờ sau lỗi đầu, tính bằng mili giây.
 * @param [options.maximumRetryDelayMilliseconds=400] Thời gian chờ tối đa mỗi lần, tính bằng mili giây.
 * @returns Kết quả của operation ở lần thành công.
 * @throws ERROR_INVALID_ARGUMENT_VALUE nếu cấu hình sai. Ném lại lỗi thao tác
 *   khi hết lượt hoặc mã lỗi nằm ngoài RETRYABLE_FILE_SYSTEM_ERROR_CODES.
 */
export function retryOnTransientFileSystemError(operation, {
  maximumOperationAttempts = DEFAULT_MAXIMUM_OPERATION_ATTEMPTS,
  initialRetryDelayMilliseconds = DEFAULT_INITIAL_RETRY_DELAY_MILLISECONDS,
  maximumRetryDelayMilliseconds = DEFAULT_MAXIMUM_RETRY_DELAY_MILLISECONDS,
} = {}) {
  const hasValidRetryDelays = Number.isFinite(initialRetryDelayMilliseconds)
    && initialRetryDelayMilliseconds >= 0
    && Number.isFinite(maximumRetryDelayMilliseconds)
    && maximumRetryDelayMilliseconds >= 0;
  if (typeof operation !== 'function'
    || !Number.isSafeInteger(maximumOperationAttempts)
    || maximumOperationAttempts < 1
    || !hasValidRetryDelays) {
    throw Object.assign(new Error('Thao tác hoặc cấu hình thử lại không hợp lệ.'), {
      code: 'ERROR_INVALID_ARGUMENT_VALUE',
    });
  }

  let attemptNumber = 1;
  // Thử đến khi ghi hoặc đổi tên thành công. Dừng khi lỗi không thể thử lại
  // hoặc đã dùng hết số lần cho phép của lượt tích hợp.
  while (true) {
    try {
      return operation();
    } catch (error) {
      if (!RETRYABLE_FILE_SYSTEM_ERROR_CODES.has(error?.code)
        || attemptNumber === maximumOperationAttempts) {
        throw error;
      }

      // Tăng thời gian chờ sau mỗi lỗi để nhường tệp cho tiến trình đang giữ nó.
      const retryDelayMilliseconds = Math.min(
        initialRetryDelayMilliseconds * 2 ** (attemptNumber - 1),
        maximumRetryDelayMilliseconds,
      );
      if (retryDelayMilliseconds > 0) {
        Atomics.wait(synchronousRetryWaitCell, 0, 0, retryDelayMilliseconds);
      }
      attemptNumber++;
    }
  }
}
```

## 2. Đầu file — Bản đồ nhanh cho Owner

**Không nên:**
```js
/** File này chứa các hàm tiện ích phục vụ việc quản lý hệ thống một cách nhất quán. */
```
**Nên:**
```js
/**
 * Cổng khởi chạy CLI của Agent Harness (Composition Root).
 * Khóa 1 phiên duy nhất theo dataDir, nạp cấu hình model-policy rồi dựng HTTP Controller.
 */
```

## 3. Ghi tệp an toàn trên Windows

**Không nên:**
```js
// Đảm bảo tính nhất quán dữ liệu bằng cơ chế ghi tệp nguyên tử.
```
**Nên:**
```js
// Ghi toàn bộ nội dung ra file tạm cùng ổ đĩa rồi mới đổi tên thay file đích,
// tránh để lại file hỏng dở dang nếu tiến trình dừng đột ngột giữa chừng.
```

## 4. Giao dịch SQLite đồng bộ (`harness_database.mjs`)

**Không nên:**
```js
// Thực thi callback trong ngữ cảnh giao dịch đồng bộ để bảo toàn tính toàn vẹn.
```
**Nên:**
```js
/**
 * Chạy callback trong giao dịch SQLite `BEGIN IMMEDIATE`.
 * Callback phải hoàn tất đồng bộ; nếu trả Promise hoặc await, khóa ghi sẽ nhả sai thời điểm.
 */
```

## 5. Bảo mật HTTP & Allowlist (`http.mjs`)

**Không nên:**
```js
// Không chỉ phục vụ file tĩnh mà còn đảm bảo an toàn truy cập hệ thống.
```
**Nên:**
```js
// Chỉ phục vụ đúng 10 URL cố định trong danh sách này; mọi đường dẫn khác tới src/controllers/*.mjs
// hay file hệ thống đều bị chặn 404/401.
```

## 6. Giao diện trình duyệt & SSE (`workspace_controller.js`)

**Không nên:**
```js
// Hủy controller để tối ưu quản lý vòng đời sự kiện bất đồng bộ.
```
**Nên:**
```js
// Hủy kết nối SSE và các yêu cầu đang chờ của dự án cũ ngay khi đổi dự án,
// tránh phản hồi đến muộn ghi đè lên màn hình dự án mới.
```

## 7. Khi người mới chưa biết gốc kho mã là gì

Phần đầu tệp dùng tên chức năng chung. Trong hàm, dùng đường dẫn thật dạng ví dụ để người đọc hiểu giá trị trả về và lý do phải đi từ thư mục dự án lên thư mục cha.

```js
/**
 * Tìm công cụ quản lý mã nguồn của dự án bằng cách kiểm tra thư mục đang mở rồi lùi lên từng thư mục cha.
 * @param projectRoot Thư mục người dùng mở trong Harness, ví dụ D:/Shop/src.
 * @returns versionControlType là tên công cụ. repositoryRoot là thư mục nơi tìm thấy dấu của công cụ đó.
 *   Trên Windows, nếu thấy D:/Shop/.git, hàm trả { versionControlType: 'git', repositoryRoot: 'D:\\Shop' }.
 *   Nếu tìm hết các thư mục cha mà không thấy dấu nào, hàm trả { versionControlType: 'none', repositoryRoot: null }.
 * @throws ERROR_INVALID_ARGUMENT_VALUE nếu projectRoot trỏ tới một tệp.
 *   Lỗi của Node.js khi đọc đường dẫn được chuyển cho người gọi.
 */
```

Ngay trước vòng lặp, chỉ rõ thư mục đầu tiên, điều kiện đi tiếp và điểm dừng.

```js
// Nếu người dùng mở D:/Shop/src, bắt đầu tìm ở src. Tại mỗi thư mục, tìm .plastic hoặc .git.
// Nếu src không có cả hai, lùi lên D:/Shop. Thấy D:/Shop/.git thì trả D:/Shop và dừng.
// Chỉ tìm tiếp lên D:/ khi cả src và Shop đều không có dấu.
```

Với phần kiểm đầu vào, giải thích quy tắc cạnh nhóm biến thực hiện quy tắc đó.

```js
// Mỗi phần tử phải là chuỗi. Ví dụ, giữ nguyên 'src/main screen.js' trong một phần tử để công cụ nhận đúng tên tệp.
const hasValidCommandArguments = Array.isArray(commandArguments)
  && commandArguments.every(isTextCommandArgument);
// Chỉ nhận số nguyên theo mili giây, từ 1 đến giới hạn bộ hẹn giờ của Node.js.
const hasValidTimeout = Number.isInteger(timeoutMilliseconds)
  && timeoutMilliseconds >= 1
  && timeoutMilliseconds <= MAXIMUM_TIMER_DELAY_MILLISECONDS;
```

Đọc tiếp [mẫu tệp đầy đủ](version-control-adapter-example.md#đọc-mẫu-theo-luồng) để xem thứ tự các hàm nhận sự kiện và cách chú thích trong `finishCommand`.
