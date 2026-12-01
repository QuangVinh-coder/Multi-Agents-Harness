---
trigger: model_decision
description: "VCS-01..10: chuẩn comment tiếng Việt tự nhiên cho Node.js 24 ESM và JavaScript trình duyệt của Multi-Agents-Harness; kết hợp kỷ luật khử văn phong AI (humanizer); nói hành vi Harness trước, kỹ thuật sau."
---

# Chuẩn comment tiếng Việt cho Multi-Agents-Harness (VCS-01..10)

**Mục tiêu:** Thực tập sinh mới vào dự án đọc được đầu vào, từng bước xử lý, kết quả và tình huống lỗi ngay trong tệp. Khi nhiều dòng cùng thực thi một quy tắc, dùng một chú thích để giải thích quy tắc đó.

**Quan hệ với các tài liệu khác:**
- `.agents/rules/coding-convention.md` đặt quy ước tên, thứ tự khai báo và Passive MVC (`JSCC-01..12`).
- File này là chuẩn nội dung và văn phong comment (`VCS-01..10`).
- Skill `.agents/skills/vietnamese-code-comments/SKILL.md` là quy trình AI vận dụng bộ chuẩn này (kết hợp nguyên tắc khử văn phong AI từ `humanizer`).

**Từ khóa:** **MUST** = bắt buộc; **SHOULD** = mặc định nên làm trừ khi có lý do; **MAY** = tùy chọn.

---

## VCS-01 — Tiếng Việt dễ hiểu cho người mới, giải thích ngay thuật ngữ lạ

- **MUST:** Mọi comment giải thích (`/** ... */`, `//`) viết bằng **tiếng Việt có dấu**, tự nhiên, không dịch sát chữ từ tiếng Anh.
- **MUST:** Khi nhắc đến biến, hàm hoặc mã lỗi cụ thể, dùng đúng tên trong đoạn code đang giải thích. Giải nghĩa thuật ngữ khó bằng tiếng Việt ở lần đầu nhắc trong tệp, ví dụ *thư mục lối tắt ảo (`junction`)*, *bảng tra cứu (`Map`)* hoặc *quyền dùng tạm thời (`lease`)*.
- **MUST:** Khi tên tham số, trạng thái trả về hoặc tình huống xử lý khó hình dung, cho ví dụ cụ thể ngay cạnh đoạn giải thích. Chọn dữ liệu mẫu ngắn và kiểm kết quả bằng cách đọc mã hoặc chạy fixture.
- **MUST:** Giữ nguyên bản quyền, giấy phép, chú thích chỉ thị công cụ (`eslint-disable`, `@ts-...`) nếu có.

---

## VCS-02 — Chú thích hàm, khai báo khó hiểu và từng vòng lặp

Theo `OL-2026-11-28-X05`, chú thích phải giúp người đọc hiểu **giá trị dùng để làm gì, hàm thực thi quy tắc nghiệp vụ nào và mỗi vòng lặp đóng góp gì vào kết quả**.

| Đối tượng | Quy tắc |
|---|---|
| Đầu file / module | **SHOULD** có 1 khối JSDoc ngắn 1–2 câu nêu rõ vai trò của file trong kiến trúc MVC/Core và điểm nối chính (ai gọi vào / gọi đi đâu) để người mở file nắm ngay bản đồ. |
| Hàm công khai và hàm nội bộ | **MUST** có chú thích ngay trên khai báo. Nêu nghiệp vụ hoặc nhiệm vụ hàm phục vụ, điều kiện quyết định hành vi và kết quả. Ghi `@param` cho từng tham số, gồm ý nghĩa, đơn vị, giá trị mặc định và trường tùy chọn có ảnh hưởng khi áp dụng. Ghi `@returns` cho từng kết quả có ý nghĩa, `@throws` cho lỗi người gọi cần xử lý và mô tả tác dụng phụ nếu có. Hàm ngắn có thể dùng một câu nếu câu đó giải thích đầy đủ hành vi. |
| Biến, hằng số và giá trị khó hiểu | **MUST** có chú thích ngay trên khai báo hoặc nhóm khai báo có chung mục đích. Nêu giá trị đại diện cho điều gì, nó được dùng ở bước nào và quy tắc nào phụ thuộc vào nó. Với con số, nêu đơn vị và ý nghĩa của số chính xác nếu đã xác minh được. |
| Mỗi vòng lặp | **MUST** có chú thích ngay trước vòng lặp `for`, `for…of`, `for…in`, `while`, `do…while` hoặc `for await…of`. Vòng lặp lồng nhau có chú thích riêng. Nêu tập phần tử đang xử lý để đạt kết quả gì và vì sao phải giữ thứ tự hoặc điều kiện dừng, khi điều đó ảnh hưởng đến nghiệp vụ. |
| Nhánh hoặc bước thực thi quy tắc nghiệp vụ | **MUST** giải thích ngay trước khối nếu tên và điều kiện chưa nói rõ lý do, hậu quả, trường hợp biên hoặc thứ tự bắt buộc. Với phép duyệt bằng `map`, `filter` hoặc `reduce`, giải thích mục đích ngay trước biểu thức khi nó thực hiện một quy tắc nghiệp vụ. |

Theo `OL-2026-11-28-X08` và `OL-2026-11-28-X09`, chú thích đầu hàm và chú thích trong thân hàm bổ sung cho nhau. Chú thích ngay tại từng bước người mới cần hiểu, gồm các nhóm kiểm đầu vào, điều kiện trả về sớm, nhánh phân loại lỗi, dữ liệu kết quả và phần dọn tài nguyên. Với các trường có cùng lý do, giải thích theo nhóm. Ví dụ khi công cụ chưa chạy, `exitCode` và `signal` là `null`, còn hai luồng đầu ra là chuỗi rỗng vì chưa có tiến trình nào gửi dữ liệu.

**Nhóm rủi ro cao trong Agent Harness MUST được giải thích rõ tại chỗ:**
- **SQLite & Giao dịch đồng bộ:** `withImmediateTransaction`, `user_version = 24`, `WAL`, `EBUSY`/`SQLITE_BUSY`, lý do callback không được `async`.
- **Chống xung đột & Cách ly (`Windows`/FS):** khóa 1 phiên duy nhất (`SingleInstanceLock`), ghi nguyên tử (`atomicWriteFileSameVolume`), `dev`/`ino` nhận diện tệp, `EBUSY`/`EPERM` retry, đổi tên hoa/thường (`renameCaseAware`), kiểm tra `Symlink`/`Junction` (`reparsePoints`), `SKIPPED_OWNER_MODIFIED`.
- **Bảo mật & Điều khiển tiến trình:** `shell: false`, thứ tự kiểm tra `Host` → Remote PIN/Session → Bearer token, `staticFiles` allowlist cố định, giới hạn kích thước body, chặn thoát thư mục dự án (`Path Traversal`).
- **Điều phối đa Agent & Giao diện:** `orchestratorGeneration` fencing, `idempotency` theo `requestId`, `Profile Broker` lease/quota, `SSE` backpressure và hủy bằng `AbortController` khi đổi dự án, `Passive MVC` (View không tự gọi `fetch` hay dùng `innerHTML`).

**Cấm đoán mò:** Không khẳng định một hàm có `rollback`, `atomic`, `idempotent` hay `thread-safe` nếu chưa đọc kỹ thân hàm và caller để xác nhận cơ chế thật.

---

## VCS-03 — Comment không được chấp nhận (kết hợp `humanizer`)

- **Kể lại code:** `// kiểm tra null`, `// tăng biến đếm`, `// lặp qua danh sách`, `// trả về kết quả`.
- **Dạy cú pháp JS cơ bản:** `// dùng async vì có await`, `// export để file khác import`.
- **Văn phong AI máy móc (quy tắc `humanizer`):**
  - Cấm câu tương phản giả *"Không phải X, mà là Y"* / *"Không chỉ X mà còn Y"*.
  - Cấm câu chốt sáo rỗng, câu nhấn mạnh kịch tính hoặc nhãn mẫu lặp cứng *"Mục đích / Lý do / Ví dụ"* ở mọi nơi.
  - Cấm từ hành chính trừu tượng thay cho tình huống thật: *"đảm bảo tính nhất quán"*, *"trong ngữ cảnh đồng bộ"*, *"tối ưu hóa luồng xử lý"*, *"xử lý vi phạm thứ tự"*.
- **Hứa quá code:** Ghi "tự động rollback toàn bộ" khi code chỉ ném lỗi dừng giữa chừng.
- **Comment rác:** Code cũ bị comment-out, nhật ký cá nhân, `TODO` không có điều kiện xử lý.

---

## VCS-04 — Chi tiết cần ghi theo từng vị trí

- **Khai báo:** Với thời gian chờ thử lại, nêu nó được dùng giữa những lần thử nào, tính theo đơn vị gì và giới hạn nào ngăn thao tác chờ quá lâu.
- **Đầu hàm:** Đủ chi tiết để người mới gọi và sử dụng kết quả đúng. Ví dụ, khi đọc tệp, mô tả riêng kết quả tìm được tệp, tệp bị từ chối và tệp bị thiếu. Hàm bất đồng bộ cần nói rõ kết quả sau khi chờ.
- **Trong hàm:** Chú thích ngay trước mỗi vòng lặp và trước các quyết định nghiệp vụ khó nhận ra. Nêu điều kiện dừng, trạng thái cần bảo toàn và hậu quả nếu đổi thứ tự ở nơi chúng có ý nghĩa.

---

## VCS-05 — Checklist review (chấm theo chất lượng, không đếm %)

1. Comment khớp 100% với implementation và caller thật (không hứa quá code).
2. Có chú thích đầu từng hàm, ngay trước từng vòng lặp và tại các khai báo khó hiểu thuộc phạm vi VCS-02.
3. Chú thích mô tả mục đích nghiệp vụ và hành vi cần bảo toàn. Tỷ lệ dòng comment không đo được hai yếu tố này.
4. Đọc như người mới. Kiểm chủ thể, tên hàm, điều kiện, ví dụ và cách ngắt dòng theo VCS-06/10.
5. Không làm thay đổi logic chạy khi thực hiện task chỉ chuẩn hóa comment (`TW-10`).

---

## VCS-06 — Mô tả tình huống cụ thể và ngắt dòng theo ý

- Theo `OL-2026-11-28-X10`, khi giải thích một nhánh hoặc sự kiện, nêu Harness đang làm gì, điều gì kích hoạt nhánh và hàm nào xử lý. Với bước chống xử lý hai lần, gọi tên cả hai nơi có thể đi vào hàm và giải thích cờ được đặt lúc nào. Ví dụ `handleCommandTimeout` yêu cầu dừng `git status`, Node.js có thể phát `close` khi tiến trình và các luồng đã đóng, rồi `handleProcessClose` có thể gọi lại `finishCommand`.
- Theo `OL-2026-11-28-X11`, ưu tiên xuống dòng sau hết câu hoặc hết ý. Giữ chủ thể, điều kiện, số và cụm bổ nghĩa cùng nhau. Ví dụ dùng `sau 10 giây (thời hạn mặc định)`; khi cần rút dòng, tách thành câu riêng như `Mặc định, Harness chờ lệnh này tối đa 10 giây.`
- Khi ví dụ và quy tắc nằm liền nhau, cho câu ví dụ đứng riêng. Đọc lại mỗi dòng cùng dòng trước để xác nhận người mới biết cụm từ đó đang bổ nghĩa cho điều gì. Khi một câu quá dài, tách tại ranh giới ý rồi nhắc lại chủ thể nếu cần.

[Ví dụ trong thân `finishCommand`](../skills/vietnamese-code-comments/references/version-control-adapter-example.md#đọc-mẫu-theo-luồng) cho thấy cách nối lệnh, thời hạn, sự kiện và kết quả.

---

## VCS-07 — Phạm vi áp dụng

- Trong task phát triển tính năng bình thường: áp dụng cho code mới và đoạn sửa trực tiếp.
- Với nhiệm vụ chỉ sửa comment, giữ nguyên câu lệnh thực thi. Với nhiệm vụ refactor cả code và comment, người viết mã JS sửa cả hai và chạy hồi quy theo hành vi tại nơi gọi. Áp dụng cùng nguyên tắc cho công cụ dự án và test. Giữ giấy phép và ghi công của mã bên ngoài.
- Với yêu cầu chuẩn hóa cả tệp hoặc toàn cây, danh mục nghiệm thu bao gồm code có sẵn trong phạm vi Owner giao, kể cả tệp không có diff. Một làn có thể chỉ phụ trách vòng lặp, tên hoặc mục cụ thể. Nghiệm thu của làn áp dụng cho đúng phần đó.

### Bằng chứng nghiệm thu cho yêu cầu chuẩn hóa chú thích

1. Executor kê từng tệp trong phạm vi, gồm tổng số hàm và phương thức, số đã rà, các vị trí còn thiếu hoặc sai và trạng thái từng tệp. Bao gồm hàm xuất, hàm nội bộ, hàm lồng, hàm gán cho biến, phương thức lớp và phương thức đối tượng. Với callback viết tại chỗ, đọc nơi truyền callback và rà chú thích ở đó nếu callback quyết định nghiệp vụ, xử lý sự kiện, đổi trạng thái hoặc dọn tài nguyên.
2. Reviewer đối chiếu trên đúng revision. Rà tách riêng chú thích đầu hàm, chú thích vòng lặp, khai báo khó hiểu và các nhánh nghiệp vụ. Với đầu hàm, xác nhận ý nghĩa của tham số và tùy chọn, điều kiện, kết quả, lỗi hoặc tác dụng phụ theo mục áp dụng của VCS-02. Ghi đường dẫn, vị trí và lý do nếu còn thiếu. Số đếm vị trí là danh mục để rà nội dung.
3. Khi Owner giao chuẩn hóa cả tệp hoặc toàn cây, thiếu danh mục hoặc còn thiếu mục bắt buộc trong phần đã giao thì phần đó chưa đạt. Trạng thái đạt của task chỉ áp dụng sau khi các làn bao phủ hết phạm vi đã giao. Kết quả scanner, số vòng lặp có chú thích và test hồi quy là các bằng chứng riêng.

---

## VCS-08 — Comment là một phần của tính đúng đắn

- Khi sửa điều kiện, thứ tự hoặc hành vi, **MUST** cập nhật hoặc xóa comment cũ đi kèm nếu nó đã lệch.
- Khi thiếu ngữ cảnh lịch sử để chắc chắn lý do nghiệp vụ, đọc thêm `test/`, `docs/owner-log/`, `docs/RISK_REGISTER.md`; **không tự bịa lý do**.

---

## VCS-09 — Văn phong tự nhiên (So sánh Nên / Không nên)

| Không nên (Văn phong AI / Hành chính) | Nên (Cụ thể, tự nhiên theo Harness) |
|---|---|
| `// Đảm bảo tính nhất quán dữ liệu khi ghi tệp.` | `// Ghi ra file tạm cùng ổ đĩa rồi mới đổi tên thay file thật để tránh hỏng file nếu sập giữa chừng.` |
| `// Không chỉ kiểm tra đường dẫn, mà còn bảo vệ an toàn hệ thống.` | `// Chặn symlink và junction trên Windows để ngăn AI đọc/ghi thoát ra ngoài thư mục dự án.` |
| `// Xử lý sự kiện SSE trong ngữ cảnh bất đồng bộ.` | `// Hủy kết nối SSE của dự án cũ ngay khi đổi dự án để dữ liệu đến muộn không đè lên màn hình mới.` |
| `// Kiểm tra nếu port không hợp lệ thì ném lỗi.` | *(Không cần comment — code `if (port > 65535) throw ...` đã tự nói rõ.)* |

---

## VCS-10 — Viết để người mới lần theo luồng Harness

- **MUST:** Nêu người dùng hoặc phần nào của Harness đang làm gì, rồi giải thích điều kiện, cách xử lý và kết quả tại đoạn mã liên quan.
- **SHOULD:** Dùng danh từ cụ thể của hệ thống (*Owner, Worker, Orchestrator, DB SQLite, phiên chạy, nhánh ảo, trình duyệt, bản Portable*) thay vì danh từ mơ hồ (*đối tượng, thực thể, ngữ cảnh*).
- **SHOULD:** Viết câu khẳng định trực tiếp, nhắc đúng tên biến hoặc hàm mà người đọc cần đối chiếu và nói rõ vai trò của chúng trong nghiệp vụ.
- **MUST:** Viết để thực tập sinh mới vào dự án có thể lần theo luồng. Khi lần đầu nhắc một khái niệm như *gốc kho mã*, giải nghĩa bằng thao tác và giá trị thật. Ví dụ với `D:/Shop/src`, nếu tìm thấy `D:/Shop/.git` thì `versionControlType` là `'git'` và `repositoryRoot` là `D:/Shop`.
- **MUST:** Dùng tên chức năng chung để nói mục đích của đoạn mã, ví dụ *công cụ quản lý mã nguồn*. Nhắc tên cụ thể như Git hoặc Plastic khi nó giải thích một nhánh, dấu nhận biết, lệnh hoặc giá trị thật trong mã.

### Quy trình viết và biên tập

Theo `OL-2026-11-28-X08`, soạn chú thích kỹ thuật bằng tiếng Anh dựa trên thân hàm, nơi gọi và test. Dùng skill `humanizer` trên bản tiếng Anh, dịch bản đã biên tập sang tiếng Việt, rồi dùng `humanizer` lần nữa để câu tiếng Việt đọc tự nhiên. Sau lượt cuối, đối chiếu tên, số, ví dụ, điều kiện và kết quả với mã. Bản tiếng Việt đã kiểm là bản đưa vào mã nguồn.
