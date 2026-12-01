---
trigger: model_decision
description: "Chuẩn đặt tên, sắp xếp khai báo, viết hàm và tổ chức module Node.js 24 ESM và JavaScript trình duyệt của Agent Harness."
---

# Chuẩn viết mã JavaScript của Agent Harness

Áp dụng cho Node.js 24 ESM và Vanilla JS chạy trên trình duyệt, dùng API có sẵn và không thêm `node_modules`. Theo quyết định tách dự án `OL-2026-11-27-A30`, bộ luật này chỉ mô tả công nghệ của Harness.

## JSCC-01 — Thứ tự ưu tiên

Đúng đắn → dễ đọc → nhất quán → dễ bảo trì → hiệu năng có số đo → ngắn gọn. Chỉ tối ưu khi có số đo cho luồng cần cải thiện.

## JSCC-02 — Viết đầy đủ tên và giá trị do Harness đặt

Theo `OL-2026-11-28-X05`, viết đầy đủ từ tiếng Anh trong tên tệp, biến, tham số, hàm, lớp, đối tượng nhập, hằng số, trường dữ liệu và giá trị có tên do Harness định nghĩa. Quy tắc này áp dụng cả cho mã lỗi, trạng thái và giá trị liệt kê dạng chuỗi. Chọn từ mô tả vai trò thực tế của đối tượng.

| Đối tượng | Cách đặt tên |
|---|---|
| Tệp mã | Các từ thường cách nhau bằng dấu gạch dưới. Đặt tên theo trách nhiệm của tệp, như `version_control_adapter.mjs`. |
| Biến, tham số và trường dữ liệu | Dùng `lowerCamelCase`. Nêu dữ liệu đang giữ và vai trò của nó, như `workingDirectory`, `repositoryRoot` và `commandDeadlineTimer`. |
| Biến đúng/sai | Đặt tên để đọc được điều kiện, như `hasFinished`, `hasValidTimeout` hoặc `isGit`. |
| Hàm và lớp | Hàm dùng động từ và đối tượng mà nó xử lý, như `detectProjectVersionControl` hoặc `finishCommand`. Lớp dùng tên thực thể theo `UpperCamelCase`. |
| Hằng số và mã lỗi | Dùng `UPPER_SNAKE_CASE`. Ghi rõ đối tượng, giới hạn và đơn vị khi có, như `DEFAULT_VERSION_CONTROL_COMMAND_TIMEOUT_MILLISECONDS`. |

| Tên cũ hoặc viết tắt | Tên theo chuẩn |
|---|---|
| `fs_safe.mjs` | `safe_file_system_operation.mjs` |
| `import fs from 'node:fs'` | `import fileSystem from 'node:fs'` |
| `fsError` | `createFileSystemError` nếu hàm tạo đối tượng lỗi |
| `ERR_INVALID_ARG_VALUE` do Harness tạo | `ERROR_INVALID_ARGUMENT_VALUE` |
| `TRANSIENT_FS_CODES` | `RETRYABLE_FILE_SYSTEM_ERROR_CODES` |
| `DEFAULT_MAX_ATTEMPTS` | `DEFAULT_MAXIMUM_OPERATION_ATTEMPTS` |
| `DEFAULT_BASE_DELAY_MS` | `DEFAULT_INITIAL_RETRY_DELAY_MILLISECONDS` |
| `DEFAULT_MAX_DELAY_MS` | `DEFAULT_MAXIMUM_RETRY_DELAY_MILLISECONDS` |
| `REPARSE_CHECK_TIMEOUT_MS` | `REPARSE_POINT_CHECK_TIMEOUT_MILLISECONDS` |
| `MIN_REPARSE_OUTPUT_BYTES` | `MINIMUM_REPARSE_POINT_CHECK_OUTPUT_BYTES` |

Theo `OL-2026-11-28-X06`, giữ nguyên tên do Node.js quy định, ví dụ đường dẫn nhập `node:fs` và các mã lỗi `EBUSY`, `EPERM`, `EACCES`. Chú thích tiếng Việt ngay tại nơi dùng để giải thích ý nghĩa từng mã và cách Harness xử lý. Áp dụng cùng nguyên tắc khi một giao thức, hệ điều hành hoặc thư viện bên ngoài yêu cầu giá trị chính xác.

Khi refactor, kiểm tên ở nơi khai báo, nơi gọi, import, export, test và dữ liệu đã lưu. Đổi tên trong phạm vi được giao. Nếu tên thuộc hợp đồng đã phát hành, xác định đường tương thích và kiểm với bên sử dụng trước khi đổi giá trị trong giao thức hoặc dữ liệu.

## JSCC-03 — Trách nhiệm của hàm và module

Gom các thao tác cùng trách nhiệm. Dùng guard clause và early return để làm rõ đường thoát. Mốc 35 dòng lệnh, 3 tầng lồng và 4 tham số là tín hiệu xem lại độ gắn kết. Giữ một hàm liền mạch nếu việc chia nhỏ chỉ tạo chuỗi hàm chuyển tiếp. Có thể dùng arrow function hoặc callback ngắn và dùng options object khi các tham số có quan hệ rõ ràng.

Trước khi tạo file, tìm nơi đang sở hữu hành vi và các nơi gọi nó. Đặt phần mới cùng tính năng nếu chúng thay đổi vì cùng một lý do. Tách file khi có thể gọi tên một trách nhiệm riêng, chỉ ra dữ liệu nó nhận và người dùng nó. Giữ các bước cùng quản lý một giao dịch, một khóa hay một kết nối trong cùng vòng đời. Khi di chuyển, kiểm lại đường dẫn import, URL công khai, gói Portable và test đang dùng đường dẫn cũ.

Theo `OL-2026-11-28-X07`, dùng cùng tiền tố cho các tệp thuộc nhóm đã có tên chung. Với các tệp có trách nhiệm khác nhau, đặt tên đầy đủ theo trách nhiệm của từng tệp, kể cả khi chúng cùng phục vụ một luồng. Khi chỉ chuẩn hóa tên, giữ vị trí thư mục hiện tại. Việc chuyển thư mục theo kế hoạch kiến trúc có phạm vi riêng.

| Quan hệ giữa các tệp | Ví dụ ở thư mục hiện tại |
|---|---|
| Cùng nhóm đã có tên `harness_` | `models/harness_engine.mjs` và `models/harness_database.mjs` |
| Cùng luồng tích hợp nhưng trách nhiệm riêng | `core/three_way_synchronization.mjs` và `core/rollback_journal.mjs` |
| Viết đầy đủ tên thao tác hệ thống tệp | `core/fs_safe.mjs` → `core/safe_file_system_operation.mjs` |

## JSCC-04 — Hằng số và literal

Dùng tên `UPPER_SNAKE_CASE` cho giới hạn thời gian, thời gian hết hạn, dung lượng, số lần thử lại và phiên bản lược đồ dữ liệu. Viết đầy đủ đơn vị trong tên, ví dụ `MILLISECONDS` hoặc `BYTES`. Chú thích giá trị chưa rõ theo [VCS-02](vietnamese-comment-standard.md#vcs-02--chú-thích-hàm-khai-báo-khó-hiểu-và-từng-vòng-lặp). Có thể dùng trực tiếp literal rõ nghĩa như `0`/`1`, HTTP `200`/`403`/`404`, SQL `SELECT 1` và tọa độ SVG.

## JSCC-05 — Passive MVC và chiều phụ thuộc

- `src/server.mjs` là điểm khởi động. `src/models/` chứa nghiệp vụ và hạ tầng dữ liệu, chia theo `orchestration/` và `workspace/`. `src/views/` trình bày dữ liệu và dựng DOM.
- `src/controllers/hypertext_transfer_protocol_controller.mjs` và `src/controllers/remote_access.mjs` nhận đầu vào phía server. `src/controllers/browser/` quản lý tương tác, gọi HTTP và nhận SSE. Controller phía server chuyển sự kiện từ model đến trình duyệt qua SSE. Browser controller cấp dữ liệu cho view.
- Mã trình duyệt trong `views/`, `controllers/browser/` và `public/` cấm import `node:*`, `models/`, `core/`, `db/`, `server.mjs` và hai controller phía server. `models/` cấm import `views/`, `controllers/` và `public/`.

## JSCC-06 — Danh mục mẫu thiết kế

Dùng Passive MVC với SSE qua Controller, Facade cho điểm truy cập nghiệp vụ, Adapter cho biên tích hợp, Policy cho quy tắc quyết định, Pub-Sub SSE cho phân phối sự kiện và WAL Recovery Journal cho khôi phục. Hoãn Repository đến khi có nhóm truy vấn dùng chung và xác định rõ nơi sở hữu giao dịch.

## JSCC-07 — Bất biến an toàn và vòng đời

- Dựng DOM bằng API tạo nút và gán văn bản. Cấm `innerHTML`, `outerHTML` và `insertAdjacentHTML` trong mã trình duyệt.
- Tạo tiến trình con với `shell: false`. Giữ `withImmediateTransaction` đồng bộ từ lúc mở đến khi commit hoặc rollback.
- Thiết kế `close()` để gọi lặp an toàn. Mỗi mô-đun có một nơi triển khai. Khi thu hồi tên tệp nội bộ, chuyển toàn bộ nơi gọi sang tên chuẩn trong cùng revision và xóa tệp cũ. Giữ đường dẫn tương thích khi đó là hợp đồng bên ngoài đã được xác nhận.
- Khai báo `staticFiles` bằng bảng URL và đích tệp cố định. Khai báo đủ tài nguyên view và browser controller. Chặn đích phía server và đường dẫn có đoạn `..`.

## JSCC-08 — Luồng lỗi

Trả lỗi nghiệp vụ tại biên phù hợp hoặc để caller xử lý. Cấm `catch {}` câm trong luồng nghiệp vụ. Chỉ dùng catch rỗng khi dọn tài nguyên mà lỗi có thể bỏ qua an toàn và ghi rõ lý do.

## JSCC-09 — Chú thích

Khi tạo hoặc refactor tệp và hàm, dùng [chuẩn chú thích](vietnamese-comment-standard.md) và [skill thực hành](../skills/vietnamese-code-comments/SKILL.md). Kiểm chú thích đầu từng hàm, trước từng vòng lặp, tại khai báo khó hiểu và từng bước nghiệp vụ trong thân hàm theo VCS-02.

## JSCC-10 — Cổng máy và tiêu chí review

- **Machine-Enforced Blockers.** Chạy `node Tools/AIControlPlane/scan_javascript_rules.mjs` để kiểm cú pháp, import tương đối bị gãy, chiều phụ thuộc MVC, API chèn HTML thô, `shell: true` và bảng `staticFiles`.
- **Kiểm thủ công.** Reviewer đối chiếu tên, nhóm tệp, thứ tự khai báo và chú thích với JSCC-02, JSCC-03, JSCC-12 và VCS-02/06/10. Khi chuẩn hóa chú thích cả tệp hoặc toàn cây, đối chiếu bảng từng tệp và revision theo VCS-07. Các mốc kích thước ở JSCC-03 là tín hiệu xem xét độ gắn kết. Kết quả scanner chỉ xác nhận các kiểm tra do máy thực hiện.

## JSCC-11 — Cú pháp theo thứ tự xử lý

Sắp xếp code theo những câu hỏi người đọc sẽ hỏi. Ví dụ khi đọc file trong dự án, lần lượt xét file có tồn tại, đường dẫn có chỉ tới tệp thường và bên gọi có cho phép đọc hay không. Chỉ mở file sau các bước đó. Dùng tên biến mô tả dữ liệu như `fileInformation` hoặc `remainingBytes`. Khi một biểu thức vừa gọi hàm vừa chọn nhánh và dựng kết quả, tách nó thành các bước có tên. Giữ đúng thứ tự gọi và số lần gọi callback, kể cả khi callback ném lỗi.

- Dùng `while (true)` thay cho `for (;;)`.
- Dùng `if` / `else` hoặc `switch` rõ ràng cho nhánh phức tạp; không lồng toán tử ba ngôi (`a ? b : c ? d : e`) quá 1 tầng hoặc nén nhiều phép gán vào một biểu thức.
- Không mặc định người đọc biết thuật ngữ ngầm (như `stat.dev`, `stat.ino`); phải có comment tiếng Việt giải thích ngắn tại chỗ.

## JSCC-12 — Thứ tự khai báo và thứ tự đọc

Áp dụng các quyết định `OL-2026-11-28-X09` và `OL-2026-11-28-X12` khi tạo hoặc sắp lại tệp, hàm.

1. **Đầu tệp.** Nêu trách nhiệm của tệp rồi đến các import và hằng số dùng chung. Gom các hàm theo thao tác mà chúng thực hiện để người đọc lần theo một luồng tại chỗ.
2. **Trong hàm.** Đặt khai báo biến gần chỗ dùng đầu tiên. Khai báo và khởi tạo biến trước chỗ đọc nó trong mã. Đặt dữ liệu dùng chung trước nhóm hàm cần dữ liệu đó. Với ví dụ quản lý mã nguồn, đặt `commandDeadlineTimer` sau khai báo `handleCommandTimeout` và trước `finishCommand` nơi gọi `clearTimeout`.
3. **Hàm gọi nhau.** Với luồng sự kiện, trình bày theo thứ tự người đọc lần theo từ sự kiện đến kết quả. Trong mẫu, `handleProcessClose` xử lý sự kiện `close` rồi gọi `finishCommand`. `finishCommand` cần chính `handleProcessClose` để gỡ hàm đã đăng ký. Khi hai hàm cần nhau như vậy, giữ chúng gần nhau, dùng khai báo `function` cùng phạm vi và giải thích vì sao chúng tham chiếu nhau. JavaScript cung cấp các khai báo `function` cùng phạm vi trước khi chạy các câu lệnh ở đó. Điều này không áp dụng cho biến `const` hoặc `let` chưa khởi tạo.
4. **Thứ tự chạy.** Xác định câu lệnh nào đăng ký sự kiện, bắt đầu bộ hẹn giờ, đổi trạng thái hay dọn tài nguyên. Khi refactor, giữ thứ tự thực thi và kiểm lại các luồng thành công, lỗi và quá hạn. Trong mẫu, tạo bộ hẹn giờ trước khi đăng ký các hàm nghe để chúng có thể hủy nó khi trả kết quả.

[Mẫu đầy đủ theo luồng quản lý mã nguồn](../skills/vietnamese-code-comments/references/version-control-adapter-example.md) minh họa cả thứ tự khai báo lẫn thứ tự chạy.
