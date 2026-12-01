# Kế hoạch Chuẩn hóa Code/Comment & Tổ chức lại Cây 3 Gốc MVC (`R0–R4` trước `M4.1`)

> Tóm tắt từ: `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md`, `docs/research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-00-astra-high-architecture-review.md`, `docs/research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-01-gate7.md`

- **Thời điểm lập / Mục tiêu:** 28/11/2026 lúc 02:30 AM (`+07:00`) · Sắp xếp lại mã nguồn Agent Harness sang đúng **3 thư mục gốc MVC (`models/`, `views/`, `controllers/`)**, ban hành chuẩn viết code và giải thích bằng tiếng Việt học từ `Do an 3` (bản thuần Node.js/JS), và mở khóa khả năng dùng bản Production Portable mở & sửa trực tiếp dự án `D:\Multi-Agents-Harness`.
- **Tình trạng tổng quan:** **Đang chờ bạn duyệt để bắt đầu làm (`DRAFT`)** — đã qua đủ 2 lượt kiểm tra độc lập chỉ đọc (Astra High + Researcher Gate 7) và vá xong toàn bộ 3 điểm chặn kỹ thuật ngay trên giấy trước khi sửa dòng code nào.

---

## 1. Ranh giới an toàn đã chốt

- **Chưa sửa bất kỳ dòng code sản phẩm nào:** Mọi kiểm tra đều chạy ở chế độ chỉ đọc; toàn bộ ứng dụng hiện tại vẫn nguyên vẹn.
- **Không làm hỏng dữ liệu hay tính năng cũ:** Trong suốt 5 bước `R0 → R4`, cơ sở dữ liệu SQLite giữ nguyên phiên bản `v24`, giữ đúng 1 điểm khởi chạy `src/server.mjs` cho bản Windows Portable, và sau mỗi bước đều chạy đủ **cả 6 bộ kiểm tra tự động** (cộng thêm bộ kiểm tra ổ đĩa/hoàn tác `M3.1` mà thống kê `83/83` trước đây chưa cộng vào).
- **Không mang luật Unity vào dự án Harness:** Chuẩn viết code và chú thích tiếng Việt chỉ học phương pháp từ `Do an 3`, viết lại hoàn toàn cho Node.js 24 và trình duyệt thuần (`0` thư viện ngoài).
- **Bảo vệ bản Production khi tự sửa chính mình:** Bản Production đặt ở thư mục Portable riêng (có tệp `.portable` hoặc thư mục dữ liệu `HARNESS_DATA_DIR` riêng) sẽ tách hẳn cơ sở dữ liệu và khóa phiên với bản đang sửa trong repo.

---

## 2. Chi tiết từng bước thực hiện (`R0 → R4`, mỗi bước gọn nhẹ tối đa 4 tệp mới)

### Bước `R0` — Ban hành chuẩn code/comment, máy kiểm tự động và sửa bộ kiểm giao diện
- **Trạng thái:** Chờ bạn duyệt để chạy.
- **Những gì sẽ làm:**
  - Ban hành 2 bộ luật chính thức cho dự án: chuẩn viết code JS (`JSCC`) và chuẩn chú thích tiếng Việt tự nhiên (`VCS-01..10`, giải thích *vì sao* và *rủi ro thật*, không ghi chú thừa từng dòng hiển nhiên).
  - Viết công cụ tự kiểm `scan-js-rules.mjs`: chỉ chặn cứng các lỗi máy bắt chắc chắn (sai cú pháp, đường dẫn import gãy, trình duyệt import nhầm code máy chủ, dùng `innerHTML` hay chạy lệnh shell không an toàn); không lấy độ dài hàm hay số lượng chú thích để chặn oan gây vòng lặp sửa đi sửa lại.
  - Sửa bộ kiểm tra trình duyệt tự động (`test-m3-3-ui-cdp.mjs`) để luôn đóng gói và kiểm thử trên **đúng toàn bộ bản code mới** thay vì trộn giao diện mới với máy chủ cũ.

### Bước `R1` — Dựng khung `models/` cho lõi điều phối và mở khóa chế độ tự sửa chính mình
- **Trạng thái:** Chờ sau `R0`.
- **Những gì sẽ làm:**
  - Chuyển lõi cơ sở dữ liệu, động cơ chính, bộ điều phối và luồng cập nhật trực tiếp SSE sang đúng thư mục `src/models/` (giữ nguyên phiên bản DB `v24`, mỗi tệp cũ chỉ làm cầu nối chuyển tiếp để không làm vỡ các bài kiểm tra cũ).
  - **Mở khóa self-hosting (đã siết chặt sau lượt rà Gate 7):** Khi bản Portable mở ở thư mục A nhưng bạn chọn làm việc trên dự án B (`D:\Multi-Agents-Harness`), hệ thống tự chuyển ngữ cảnh điều phối sang đúng dự án B — **chỉ khi** dự án cũ đang rảnh (không có tiến trình agent nào đang chạy) để tránh làm hỏng công việc đang chạy dở.
  - Thêm chú thích tiếng Việt rõ ràng ở các đoạn dễ gây lỗi (giao dịch SQLite đồng bộ, khóa phiên, thứ tự đóng ứng dụng).

### Bước `R2` — Tách gọn phần máy chủ web sang `controllers/`
- **Trạng thái:** Chờ sau `R1`.
- **Những gì sẽ làm:**
  - Thu gọn `src/server.mjs` (`697` dòng) chỉ còn phần khởi động ứng dụng Windows Portable.
  - Đưa toàn bộ định tuyến API, kiểm tra đăng nhập, bảo vệ mạng nội bộ/Tailscale và tạo mã QR kết nối điện thoại sang 2 tệp rõ ràng trong `src/controllers/` (`http.mjs` và `remote_access.mjs`), kèm chú thích tiếng Việt cho thứ tự kiểm tra bảo mật.

### Bước `R3` & `R4` — Tách tệp giao diện `app.js` (`1,763` dòng) thành 5 tệp MVC dễ đọc
- **Trạng thái:** Chờ sau `R2`.
- **Những gì sẽ làm:**
  - Tách hẳn `app.js` khổng lồ thành 5 tệp gọn theo đúng vai trò:
    - Trong `src/views/`: `index.html`, `styles.css`, `app.js` (cực mỏng để khởi chạy), `workspace_view.js` (vẽ màn hình chính Sidebar/Chat/Composer) và `panels.js` (vẽ các bảng Tài khoản, Remote QR, Luật/Kỹ năng, Lịch sử, Startup Doctor).
    - Trong `src/controllers/browser/`: `workspace_controller.js` (đăng nhập, đổi dự án, kết nối/hủy luồng SSE sạch sẽ không lẫn dữ liệu cũ) và `chat_controller.js` (gửi tin nhắn, kéo giãn ô chat, sẵn sàng cắm Live Chat của Đợt 2 `M4.1`).
  - Khóa cứng danh sách tệp trình duyệt được phép tải (điện thoại qua Tailscale/LAN tải đủ giao diện đăng nhập, nhưng tuyệt đối chặn mọi truy cập trái phép vào mã nguồn máy chủ trong `controllers/http.mjs` hay `models/`).

### Sau khi xong `R0 → R4` (các giai đoạn tiếp nối đã chuẩn bị sẵn)
1. Chạy **Đợt 2 (`M4.1`)** (Live Chat CLI, Lưu lịch sử SQLite `v25`, `Ctrl+V`/`@file`/`/slash`, Diff Viewer & Hoàn tác 1 chạm) ngay trên cây 3 gốc MVC mới → đóng gói bản **Windows Portable Production** để bạn dùng chính nó sửa tiếp dự án.
2. Hoàn tất di chuyển nốt phần còn lại (`R5 → R9`) sang `src/models/` rồi thu hồi gọn các tệp cầu nối cũ trong `src/core/` bằng biên nhận kiểm tra mã toàn vẹn.

---

## 3. Danh sách việc cần bạn làm tiếp theo (Action Checklist)

1. Đọc nhanh 5 bước `R0 → R4` ở trên (nếu muốn xem chi tiết kỹ thuật và bảng phân công model từng bước, mở `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md`).
2. Nhắn xác nhận **"Duyệt Pha 2 `R0–R4`"** (hoặc góp ý thêm nếu bạn muốn chỉnh điểm nào).
3. Ngay khi bạn duyệt, mình sẽ mở khóa ghi trong `docs/STATUS.md` và cho đội agent thực thi lần lượt từng bước gọn nhẹ (`R0 → R1 → R2`, dừng báo cáo/compact, rồi `R3 → R4`), kiểm đủ 6 bộ kiểm tra tự động sau mỗi bước.

---

## 4. An toàn dữ liệu

- Lượt lập kế hoạch và rà soát Gate 7 ngày 28/11/2026 lúc 02:30 AM (`+07:00`) chỉ thêm/cập nhật các tệp tài liệu kế hoạch và báo cáo nghiên cứu trong `docs/`; **không chỉnh sửa mã nguồn, không thay đổi cơ sở dữ liệu SQLite, không tự commit hay push Git**.
