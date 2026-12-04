# Kế hoạch Cải tổ Quản trị Hệ thống Agent & Khả dụng Model Động Ba Tầng: Tóm tắt tiến độ

> Tóm tắt từ: `docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md`

- **Thời gian / Mục tiêu:** Cập nhật lúc `03/12/2026 lúc 08:55 +07:00` sau khi nhận phê duyệt 1 lần `OL-2026-12-03-A12` (`DEC-01..03` + 8 yêu cầu nâng cấp chất lượng `A12-1..A12-8`) để khóa gốc việc AI bỏ sót nghiệp vụ và mở mô hình động 3 tầng theo quyền thực tế của từng tài khoản.
- **Tình trạng tổng quan:** Đã được bạn phê duyệt 1 lần (`OL-2026-12-03-A12`) — đang kiểm chứng nhanh phần cập nhật `A12-1..A12-8` (`Gate 7 R5`) và bước thẳng vào triển khai tự chủ từ **Wave 0 đến hết Wave 3** (khung cơ sở `~225 phút` từ `08:50 đến 12:35 +07:00`, cộng quỹ dự phòng phát sinh `12:35 – 13:30 +07:00`).

---

## 1. Ranh giới an toàn đã chốt
- **Chưa sửa bất kỳ dòng code sản phẩm nào:** Trong suốt Pha 1 (`03/12/2026 từ 07:12 đến 08:25 +07:00`), hệ thống chỉ khảo sát chỉ đọc và lập hồ sơ kế hoạch; các file code đang chạy cùng 4 file bất biến (`br026_legacy_baseline.json`, bản mẫu giao diện HTML Chặng 3.0, và 2 file nhánh `X29-A`) giữ nguyên mã toàn vẹn 100%.
- **Không phát sinh chi phí thử mô hình:** Toàn bộ bước kiểm tra hạn mức và quyền mô hình của 5 tài khoản trên máy bạn đều đọc từ dữ liệu có sẵn của công cụ dòng lệnh (`0` lệnh gọi mô hình AI gây tốn lượt).
- **Bảo vệ hạn mức phiên điều phối & độc lập kiểm định theo mô hình/hãng (`OL-2026-12-03-A14`):** Tài khoản `dquangvinh2005@gmail.com` (`Google AI Ultra`) dùng chung với phiên chat điều phối được giữ sàn dự trữ tối thiểu `20%`; tài khoản `bitopronhatkaka@gmail.com` (`5.35%`) và `bito148pro@gmail.com` WSL2 (`9.83% <= 10%`) được cho nghỉ bảo vệ sàn tuần. Việc chấm độc lập `QA (S4)` và `Domain CTO (S5)` thực hiện bằng **phiên sạch độc lập dùng mô hình khác và hãng khác** trên 2 tài khoản khỏe mạnh sẵn có (`Google AI Ultra` lúc `03/12/2026 18:06 +07:00` còn `5h: 92.43% / 7d: 74.55%` và `Codex Business Ctuet` còn `5h: 100% / 7d: 100%`), không ép phải dùng thêm tài khoản người dùng thứ 3.
- **Không phình to hệ thống:** Tái sử dụng 100% cơ sở dữ liệu SQLite có sẵn (`messages`, `verdicts`, `audit_events`, `timeline_events`, `shadow_diffs`, `remediation_attempt_records`), giữ nguyên bản phát hành Windows Portable `0 node_modules`.

---

## 2. Chi tiết từng giai đoạn (Ngôn ngữ đời thường)

### Pha 1 (Đã xong lúc `03/12/2026 08:21 +07:00`) — Khảo sát 6 trạng thái, tìm nguyên nhân gốc & phản biện chéo
- **Trạng thái:** Đã xong kiểm tra kế hoạch độc lập (`GATE_7_PASS`).
- **Những gì đã làm được:**
  1. **Tìm ra đúng 4 điểm gãy khiến AI hay quên yêu cầu cũ của bạn:**
     - Lúc mở phiên mới hoặc nén hội thoại, quy tắc cũ chỉ đọc 10 mục nhật ký gần nhất và chưa có **Sổ đặc tả nghiệp vụ sống (`BUSINESS_SPECIFICATION.md`)** nên yêu cầu từ `Plan M4` (như gom nhóm mô hình theo hãng, khóa theo từng tài khoản, che xám mô hình không mở kèm lý do) bị tóm tắt cụt đi khi chuyển sang giao diện React.
     - Trước khi giao việc cho AI viết code, hệ thống chưa có chốt tự động kiểm tra xem bản kế hoạch đã gom đủ các yêu cầu cũ còn hiệu lực hay chưa (`--verify-plan`).
     - Khi thêm tính năng cho nhánh WSL2, AI chỉ nối hàm nạp mô hình cho nhánh WSL2 mà bỏ quên các nhánh anh em (liên kết Windows trực tiếp `agy.exe`, đăng nhập Codex OAuth, nút **Làm mới** trên thẻ tài khoản), cộng thêm lỗi gõ tên công cụ `'antigravity'` thay vì `'agy'`.
     - Quy tắc chặn mô hình khai tử (`Argon` dừng từ `30/11/2026`) và mô hình chéo hệ sinh thái (`Claude 5.5` trong Antigravity) chưa được nối chung vào bộ lọc hiển thị giao diện, trong khi bộ kiểm lúc bấm gửi lại chặn nhầm các mô hình mới mà hãng vừa mở.
  2. **Chứng minh bằng số đo thực tế cách lấy mô hình động 3 tầng (không gán cứng gói Free/Pro/Ultra):**
     - Trên tài khoản Free `bito146pro@gmail.com` (`Test-B`), lệnh `agy models` vẫn in đủ 8 mô hình nhưng dữ liệu nhóm hạn mức `agy usage` chỉ trả duy nhất `Gemini 4 Hydrogen` -> các mô hình vắng mặt (`Neon`, `Carbon`) sẽ bị che xám với trạng thái trung thực *"Chưa xác minh được quyền trên nhóm hạn mức"* và chặn gửi mù.
     - Trên tài khoản Pro `bito148pro@gmail.com` (`Test-A`) và Ultra `dquangvinh2005@gmail.com`, dữ liệu nhóm hạn mức đều xác nhận có `Gemini 4 Carbon` và `Gemini 4 Neon` -> hệ thống tự động mở cho phép chọn đúng như chính sách thực tế Google đang mở.
  3. **Báo cáo trung thực giới hạn công cụ Subagent hiện tại & cách khắc phục:**
     - Công cụ gọi phụ tá nội bộ của IDE chỉ nhận nhãn chung (`inherit/flash/pro`), chưa có script `gemini_turn.mjs` cho nhánh ảo, lệnh `agy.exe` cắt đầu vào quá `~118 KB` và cấu hình `model-policy.json` chưa mở vai `EXECUTOR`/`TESTER` cho `gemini-4-neon` hay `CTO` cho `gpt-6.2-sol`. Tất cả được giải quyết dứt điểm ở **Wave 0** trước khi chạy song song.
- **Số liệu & Kết quả truy vết thực thi thật:**
  - **Luồng khảo sát R1 (`Gemini 4 Neon XHigh`):** `conversationId: 41e79570-e81e-4665-9ff9-9a0db7f1e400`, chạy `437 giây` chỉ đọc (kèm phần đối soát toàn vẹn file trực tiếp của Orchestrator).
  - **Luồng khảo sát R2 chạy song song (`Codex GPT-6.2 Sol XHigh` · `Fast 1.5x`):** `threadId: 01a23947-e194-7f50-abce-cec8fe49937c`, chạy `425 giây` chỉ đọc.
  - **Luồng lập kế hoạch (`Gemini 4 Neon High`):** `conversationId: 708f7270-8696-493f-9364-64b3209e8bf1`, chạy `346 giây`.
  - **4 vòng phản biện độc lập Gate 7 (`Codex GPT-6.2 Sol XHigh` · `Fast 1.5x`):** R1 (`01a2395c-30bf-78a3-bc79-e045cc5e3240`, `286s`) -> R2 (`01a23966-7f35-7b21-a4f2-939060f09c2a`, `193s`) -> R3 (`01a23974-774d-7a02-bfd2-355d4eba6c71`, `194s`) -> R4 (`01a2397b-66c8-7c51-9641-1eb1d14ca11b`, `134s`, kết quả **`GATE_7_PASS`**).
  - **Hạn mức còn lại lúc `03/12/2026 08:20 +07:00`:** `Ultra` còn `5h: 84.8% / 7d: 93.4%`; `Codex Ctuet` còn `5h: 63%` (**tự hồi đầy `100%` lúc `03/12/2026 09:10:53 +07:00`**) và `7d: 63%`; `Pro Test-A` còn `5h: 100% / 7d: 14.06%`.
- **Điểm còn vướng / Chưa xong:** Đang chờ bạn gật đầu duyệt 1 lần cho 3 quyết định (`DEC-01`, `DEC-02`, `DEC-03`) bên dưới để bắt đầu viết code.

### Pha 2 dự kiến (`03/12/2026 từ 08:30 đến 12:00 +07:00`) — Lộ trình 4 đợt chạy song song không đụng file nhau
- **Trạng thái:** Đang chờ bạn phê duyệt để khởi chạy tự chủ.
- **Những gì sẽ triển khai:**
  1. **Đợt 0 (`Wave 0`, ~25 phút — `Codex Sol XHigh`):** Khóa bản hợp đồng tích hợp chung, mở quyền vai trong `model-policy` và dựng `gemini_turn.mjs` truyền tài liệu qua file tạm trong nhánh ảo (xóa lỗi cắt `118 KB` và chặn ghi tràn file).
  2. **Đợt 1 (`Wave 1`, ~60 phút — chạy song song thực sự trên 2 nguồn tài khoản, `0` trùng file):**
     - Nguồn **Codex (`Ctuet`)** chạy **Nhánh 1B**: Nâng SQLite `v29 -> v30` (có sao lưu tự động quay về `v29` được), dựng cơ chế chờ phụ thuộc `WAIT_DEPENDENCY`, chống lặp 5 chiến lược có chốt phân tích của CTO sau 2 lần trượt QA, và thống kê độ tin cậy.
     - Nguồn **Gemini (`Ultra`)** chạy nối tiếp **Nhánh 1A -> 1C -> 1D** cùng lúc với Nhánh 1B: Lập `BUSINESS_SPECIFICATION.md` + chốt chặn `--verify-plan` (1A) -> Bộ phát hiện mô hình động 3 tầng cho Antigravity & Codex (1C) -> Cập nhật thẻ Tài khoản, khung chọn mô hình Chat & Bảng phân vai có gom nhóm hãng và lý do che xám rõ ràng (1D) -> Sinh 4 đồ thị kiến trúc tại mốc `H1-MAINT`.
  3. **Đợt 2 (`Wave 2`, ~50 phút — chạy song song ngay sau khi Codex hồi `100%` lúc `09:10:53 +07:00`):**
     - **Nhánh 2A (`Codex Sol XHigh`):** Nối toàn bộ 6 đường làm mới/bổ sung danh sách mô hình tự động và đánh thức nguyên tử các nhánh đang chờ phụ thuộc.
     - **Nhánh 2B (`Gemini Neon XHigh`):** Đồng bộ bộ luật/kỹ năng, viết mới 3 bộ kiểm tra tự động gồm trọn vẹn **40 kịch bản hành vi AI (`BEHAVIOR-01..40`)** và bài kiểm tra chuẩn bị sẵn cho **Đồ án 4 Unity Dedicated Server (`Plastic SCM` + `.meta`)** -> Sinh lại 4 đồ thị tại `H2-MAINT`.
  4. **Đợt 3 (`Wave 3`, ~80 phút — Kiểm tra máy thật ngoài sandbox & Ký duyệt chéo hãng):**
     - Chạy toàn bộ 32 bộ bài kiểm tra tự động, trình duyệt Microsoft Edge Desktop & Mobile (`390x844`) trên máy chủ thật, đóng gói bản Portable sạch `0 node_modules`, chạy lặp `k = 3` lần cho 3 kịch bản rủi ro cao.
     - **Kiểm thử độc lập `QA (S4)`:** Tài khoản `Pro Test-A` (`0` dòng code đã viết) kiểm toàn bộ sản phẩm.
     - **Nghiệm thu `Domain CTO (S5)` chéo hãng:** `Gemini Ultra` chấm phần việc do `Codex` viết, và `Codex Ctuet` chấm phần việc do `Gemini` viết (tách 2 hồ sơ phân miền hợp lệ 100% với chốt độc lập `checkGrant`), sau đó xuất Hướng dẫn nghiệm thu từng bước cho bạn.

---

## 3. Danh sách việc cần làm tiếp theo (Action Checklist cho bạn — Phê duyệt 1 lần)

Bạn chỉ cần phản hồi **1 lần duy nhất** xác nhận đồng ý Kế hoạch cùng **3 quyết định gom gọn** sau (hoặc nêu điểm muốn chỉnh):

1. **`DEC-01` (Quyền cập nhật hẹp luật & kỹ năng):** Cho phép cập nhật bổ sung theo dòng (không xóa các quy tắc tiết kiệm ngữ cảnh `X31–X33`) vào `AGENTS.md`, `.agents/rules/*.md`, `.agents/skills/*/SKILL.md` và nhóm script điều phối để nối bắt buộc `BUSINESS_SPECIFICATION.md`, `--impact`, `--verify-plan` và `gemini_turn.mjs`, đồng thời giữ bất biến tuyệt đối 4 file khóa mã toàn vẹn (`br026_legacy_baseline.json`, HTML prototype Chặng 3.0, và 2 file `X29-A`). *(Đề xuất: Đồng ý).*
2. **`DEC-02` (Mở vai thực thi song song & bộ đánh giá mô hình động):** Cho phép cập nhật `model-policy.json` cấp vai `EXECUTOR`, `LEAD`, `TESTER` cho `gemini-4-neon` và vai `CTO`, `REVIEWER` cho `gpt-6.2-sol`; tách danh mục cấu hình thành mẫu gợi ý/ghi đè để các mô hình mới hãng mở hợp lệ tự động chạy được dưới sự kiểm soát của chính sách an toàn (vẫn chặn cứng `Argon` đã khai tử, `Gemini 3.8 Flash` và `Claude Max`). *(Đề xuất: Đồng ý).*
3. **`DEC-03` (Giữ chặn mô hình Claude lồng bên trong Antigravity):** Giữ nguyên quy tắc ẩn `claude-opus-5-5` và `claude-sonnet-5-5` xuất hiện trong danh mục `agy models` khi chưa dùng luồng Claude chính chủ. *(Đề xuất: Đồng ý).*

> Ngay khi bạn nhắn **"Đồng ý triển khai theo Plan và DEC-01..03"**, hệ thống sẽ tự chủ chạy xuyên suốt từ **Wave 0 đến hết Wave 3** theo đúng thẩm quyền đã cấp, không hỏi lặt vặt giữa chừng và chỉ báo lại khi đã có đủ bằng chứng chạy thật hoặc khi gặp xung đột nghiệp vụ mới thuộc thẩm quyền của bạn.

---

## 4. An toàn dữ liệu
- Dữ liệu gốc, mã nguồn sản phẩm hiện hành từ Chặng 3.2, thư mục dữ liệu người dùng thật của bạn (`%LOCALAPPDATA%\AH-Stage32-UAT`) và 4 file bảo vệ đều **nguyên vẹn 100%**, không bị chỉnh sửa hay mất mát.
