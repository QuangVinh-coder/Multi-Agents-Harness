---
name: vietnamese-code-comments
description: "Tạo, refactor và rà tệp hoặc hàm JavaScript của Multi-Agents-Harness theo chuẩn tên đầy đủ, thứ tự khai báo và chú thích tiếng Việt cho người mới."
---

# Vietnamese Code Comments — Multi-Agents-Harness (Node.js / Browser JS)

## Mục tiêu và nguồn quy tắc

Viết comment như một kỹ sư Việt Nam giải thích thẳng cho Owner và đồng nghiệp: **đúng với code thật, ngắn khi đơn giản, sâu ở chỗ bẫy/ràng buộc, không văn phong AI**.

Khi làm việc trong repo `D:\Multi-Agents-Harness`, áp dụng theo thứ tự:
1. `.agents/rules/vietnamese-comment-standard.md` (**VCS-01..10** — nguồn chuẩn nội dung và văn phong).
2. `.agents/rules/coding-convention.md` (**JSCC-01..12** — tên đầy đủ, nhóm tệp, thứ tự khai báo và ranh giới Passive MVC).
3. Skill [`humanizer`](../humanizer/SKILL.md) dùng hai lần theo VCS-10, trên bản tiếng Anh và bản tiếng Việt.
4. Phạm vi được duyệt & tách vai `TW-10`: khi làm task **chỉ chuẩn hóa comment**, tuyệt đối **không sửa logic chạy**.

## Khi nào sử dụng

- Tạo hoặc refactor tệp, hàm và chú thích trong mã Harness, công cụ và test thuộc phạm vi được giao.
- Rà soát code có comment quá ít (thiếu hợp đồng/ràng buộc), comment cũ bị lệch code, hoặc comment mang văn phong AI máy móc.
- Giải thích các khu vực rủi ro cao: SQLite đồng bộ, khóa tiến trình, thao tác file Windows (`dev`/`ino`, retry `EBUSY`, `reparsePoints`, đổi tên hoa/thường), bảo mật HTTP/Remote/Allowlist, `orchestratorGeneration` fencing, SSE `AbortController`.

## Quy trình 6 bước bắt buộc

### 1. Đọc luồng và xác định phạm vi
- Khi tạo mới, tìm tệp đang sở hữu chức năng tương tự và đọc [mẫu đầy đủ](references/version-control-adapter-example.md). Chọn tên theo trách nhiệm và đặt tệp vào nhóm có sẵn nếu phù hợp.
- Khi refactor, đọc trọn tệp và nơi gọi quan trọng. Kiểm đường dẫn nhập, tên xuất, dữ liệu đã lưu, mã lỗi và test đang dựa vào tên cũ trước khi sửa.
- Không suy diễn cơ chế từ tên hàm: muốn ghi "ghi nguyên tử", "chống chạy trùng", hay "tự thử lại" phải thấy bằng chứng thật trong thân hàm.
- Giữ nguyên chỉ thị công cụ, license, và không thay đổi bất kỳ câu lệnh thực thi nào nếu đang ở chế độ `comment-only`.

### 2. Kiểm tên và chú thích từ đầu tệp đến thân hàm

- **Tên:** Mở rộng mọi từ viết tắt do Harness đặt trong phạm vi được giao. Ví dụ `fileSystem`, `RETRYABLE_FILE_SYSTEM_ERROR_CODES`, `ERROR_INVALID_ARGUMENT_VALUE`. Giữ chính xác tên bên ngoài như `node:fs` và `EBUSY`. Giải thích ngay tại chỗ dùng `EBUSY` là tài nguyên đang bận và vì sao Harness chọn thử lại.
- **Nhóm tệp:** Chỉ dùng tiền tố chung khi nhóm đã có tên, như `harness_engine.mjs` và `harness_database.mjs`. Với `three_way_synchronization.mjs` và `rollback_journal.mjs`, dùng tên theo trách nhiệm riêng. Khi chỉ đổi tên, giữ tệp trong thư mục hiện tại.
- **Thứ tự khai báo:** Dùng JSCC-12. Đặt biến trước chỗ đọc đầu tiên. Với sự kiện, để người đọc thấy hàm nhận sự kiện trước hàm chốt kết quả. Nếu hai hàm tham chiếu nhau, ghi rõ hàm nào gọi và hàm nào gỡ đăng ký. Kiểm trình tự thật của bộ hẹn giờ, hàm nghe và phần dọn tài nguyên.
- **Đầu tệp:** Nêu tệp thuộc tầng nào và phụ trách bước nào trong Harness.
- **Khai báo khó hiểu:** Chú thích ngay phía trên, giải thích giá trị đại diện cho điều gì, đơn vị nếu có và quyết định nào dùng đến nó.
- **Đầu mỗi hàm công khai và nội bộ:** Đọc nơi gọi. Mô tả hàm phục vụ việc gì, xử lý theo điều kiện nào, trả về gì và có tác dụng phụ nào. Kiểm từng `@param`, trường tùy chọn có ảnh hưởng, `@returns` và `@throws` theo VCS-02. Với hàm được truyền vào, xác nhận khi nào nó được gọi và có thể gọi lại hay không.
- **Trong hàm:** Viết chú thích ngay trước mỗi vòng lặp, kể cả vòng lặp lồng nhau. Cho thấy vòng lặp bắt đầu với dữ liệu nào, đi tiếp khi nào và dừng ra sao. Chú thích tại chỗ các bước kiểm đầu vào, trả về sớm, phân loại lỗi, dựng kết quả và dọn tài nguyên. Các trường cùng lý do có thể giải thích trong một chú thích.

Đối chiếu [mẫu đầy đủ](references/version-control-adapter-example.md) khi sắp tệp và [mẫu thử lại thao tác tệp](references/comment-examples.md#1-tên-đầy-đủ-hằng-số-hàm-và-vòng-lặp) khi gặp mã Node.js, hằng số hoặc vòng lặp.

### 3. Soạn chú thích tiếng Anh từ hành vi đã đọc

- Nêu việc đang xảy ra trong Harness, dữ liệu đang xét và điều kiện quyết định bước tiếp theo. Viết cho người mới mở file lần đầu.
- Gắn ví dụ với khái niệm khó hình dung. Với việc tìm thư mục chứa kho mã, mô tả đường đi từ `D:/Shop/src` đến `D:/Shop` và cặp giá trị trả về nếu ở đó có `.git`.
- Dùng tên chức năng chung khi mô tả mục đích, như *source control tool*. Chỉ ghi tên công cụ cụ thể khi cần giải thích dấu hiệu, lệnh hoặc nhánh mà mã hỗ trợ.
- Với từ như *quá hạn*, *báo đóng* hoặc *nhánh đến sau*, viết rõ lệnh nào đang chạy, điều kiện nào xảy ra, ai phát sự kiện và hàm nào nhận sự kiện. Cho ví dụ tại chỗ nếu người mới chưa đủ dữ liệu để hình dung.

### 4. Biên tập tiếng Anh, dịch, rồi biên tập tiếng Việt

1. Chạy `humanizer` trên bản tiếng Anh. Bỏ cụm rỗng, câu lặp và diễn giải cú pháp. Giữ đúng điều kiện, tên và kết quả.
2. Dịch bản đã biên tập sang tiếng Việt. Khi nhắc tới thuật ngữ khó lần đầu, giải nghĩa ngay cạnh tên hoặc gắn tình huống cụ thể.
3. Chạy `humanizer` lần nữa trên bản tiếng Việt. Đọc từ đầu đến cuối như một thực tập sinh lần theo mã. Xuống dòng sau hết câu hoặc hết ý, giữ cụm bổ nghĩa cạnh từ hoặc số mà nó bổ nghĩa. Ví dụ giữ `10 giây (thời hạn mặc định)` trên cùng dòng. Đối chiếu từng ví dụ, đơn vị, điều kiện và kết quả với mã rồi đưa bản cuối vào tệp.

### 5. Kiểm tra theo loại thay đổi
- Chạy `node Tools/AIControlPlane/scan_javascript_rules.mjs` (đảm bảo `0` blocker cú pháp và không tạo cảnh báo mới).
- Chạy `node Tools/AIControlPlane/scan_secrets.mjs` (`0/0`).
- Với tệp hoặc hàm mới, chạy test liên quan qua điểm vào của chức năng. Với refactor, đối chiếu hành vi trước và sau, kể cả thứ tự bắt đầu và dọn tài nguyên khi có sự kiện hoặc bộ hẹn giờ. Với sửa thuần comment, đối chiếu phần mã thực thi và chạy test liên quan.

### 6. Tự hỏi câu kiểm tra cuối cùng
Rà từ đầu tệp xuống từng hàm. Người đọc cần lần ra ý nghĩa của giá trị khó hiểu, thao tác mà hàm thực hiện, mục đích từng vòng lặp và quy tắc quyết định kết quả. Đối chiếu từng điều với thân hàm, nơi gọi và test liên quan.

Khi được giao chuẩn hóa cả tệp hoặc toàn cây, lập bảng từng tệp trước khi bàn giao. Ghi số hàm đã rà, vị trí còn thiếu hoặc sai, và kết quả riêng cho đầu hàm, vòng lặp, khai báo khó hiểu và nhánh nghiệp vụ. Rà cả hàm lồng, hàm gán cho biến và phương thức. Đọc callback ngay tại nơi đăng ký nếu nó xử lý sự kiện, đổi trạng thái hoặc dọn tài nguyên. Đưa cả tệp trong phạm vi mà lượt này chưa chạm tới vào bảng. Reviewer kiểm bảng và nội dung trên đúng revision theo [VCS-07](../../rules/vietnamese-comment-standard.md#vcs-07--phạm-vi-áp-dụng).

Khi rà chất lượng chú thích, dùng [tiêu chí review](references/review-rubric.md).
