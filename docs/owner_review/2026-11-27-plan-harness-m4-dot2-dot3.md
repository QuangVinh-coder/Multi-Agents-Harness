# Lộ trình Đợt 2 & Đợt 3 cho Agent Harness (Bản dễ đọc cho Owner)

> Tóm tắt từ: `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`, `docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md`
> Ghi lúc: 27/11/2026 10:18 PM (`+07:00`) · Trạng thái: **DRAFT chờ bạn đọc & góp ý** (trong lúc đội agent đang chạy Đợt 1)

---

## 1. Ranh giới an toàn đã chốt

- **Phân vai.** Theo X51 và X52, Researcher khảo sát và tra cứu GitHub, Internet trước khi Planner lập Plan. Researcher tra cứu lại trên đúng bản Plan ở Gate 7. Cả hai lượt đều báo về Điều phối viên để giao đúng vai xử lý. Mô hình và mức suy luận dùng theo bảng phân công đã duyệt của từng phần. [Luồng phân vai trong Plan](../plans/2026-11-27-plan-harness-m4-wave2-wave3.md#xoay-tài-khoản-và-giao-diện-giai-đoạn-cuối-m41)

- **Tài liệu này chỉ để bạn đọc nhanh.** Kế hoạch kỹ thuật chuẩn nằm tại `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`.
- **Chưa viết dòng code nào của Đợt 2 hay Đợt 3.** Chỉ khi bạn duyệt xong (và Đợt 1 chạy xong), đội agent mới mở khóa làm Đợt 2 trước rồi mới tới Đợt 3.
- **Không làm lại từ đầu, không phá lõi đang chạy ổn:** Cả Đợt 2 và Đợt 3 đều **bọc trực tiếp các công cụ CLI có sẵn (`agy.exe`, `codex.exe`, `claude.exe`)** ngay trên lõi Harness v3 (giữ nguyên Plastic SCM, Unity `.meta`, bảo vệ xóa nhầm và `0` thư viện nặng bên ngoài).
- **Tuyệt đối không đụng tới game Unity** (`Assets/**`, `Packages/**`, `ProjectSettings/**`).

---

## 2. Chi tiết 2 đợt nâng cấp sắp tới

### Đợt 2 (`M4.1`) — Dùng thật hằng ngày thay khung chat IDE (2 bước gọn)

Mục tiêu của Đợt 2 là biến giao diện chat của Agent Harness từ chỗ chỉ gửi/nhận lệnh điều phối thành một **khung chat làm việc hoàn chỉnh**, mở ra là dùng được ngay trên PC lẫn điện thoại:

1. **Chat trả lời trực tiếp từng chữ (Live Streaming) + nút Dừng (Stop):**
   - Gọi thẳng CLI (`Antigravity` / `Codex` / `Claude`) theo đúng `Mode`, `Model`, `Effort` và `⚡ Fast 1.5x` bạn chọn.
   - Chữ và khối code hiện dần theo thời gian thực; có nút **Copy** cho từng khối code; bấm **Dừng** sẽ tắt sạch tiến trình ngay lập tức mà vẫn giữ đoạn đã trả lời.
2. **Lưu hội thoại vĩnh viễn vào cơ sở dữ liệu (F5 không mất):**
   - Nâng cấp nhẹ cơ sở dữ liệu (`v24 → v25`, giữ nguyên 100% dữ liệu cũ). Tải lại trang, tắt máy mở lại hay chuyển qua điện thoại đều thấy đầy đủ đoạn chat cũ.
3. **Gửi ảnh `Ctrl+V`, gắn tệp `@file`, gõ lệnh nhanh `/slash`:**
   - Chụp màn hình lỗi hoặc UI game rồi bấm `Ctrl+V` dán thẳng vào ô chat (ảnh lưu riêng trong thư mục dữ liệu của Harness, không làm rác thư mục dự án).
   - Gõ `@` để chọn nhanh tệp trong dự án (tự ẩn thư mục rác `Library/`, `node_modules/` và các tệp chứa mật khẩu).
   - Gõ `/` để gọi nhanh `/plan`, `/review`, `/status`, `/compact`.
4. **Xem thay đổi mã nguồn xanh/đỏ (Diff Viewer) & Hoàn tác (Rollback) 1 chạm:**
   - Bấm vào từng worker/lane để xem rõ dòng nào thêm (xanh), dòng nào xóa (đỏ).
   - Nếu không ưng, bấm **Hoàn tác 1 chạm** để trả các tệp về nguyên trạng; nếu có tệp bạn đã sửa tay sau đó, hệ thống tự chừa tệp đó ra để không làm mất công của bạn.

---

### Đợt 3 (`M4.2`) — Bộ công cụ nâng cao (Power-User & Nhóm 2 đầy đủ, 2 bước gọn)

Mục tiêu của Đợt 3 là lấp đầy toàn bộ các tiện ích chuyên sâu của những Harness lớn trên mạng nhưng vẫn giữ giao diện sạch, gọn dạng ngăn kéo ẩn/hiện:

1. **Ngăn kéo xem nhật ký chạy thật của từng Worker (Live Worker Log Drawer):**
   - Bấm vào một worker đang chạy ở mục `Lanes Realtime` để xem nó đang đọc file gì, chạy test gì theo thời gian thực.
   - Mọi chuỗi nhạy cảm (token, mật khẩu, API key) tự động bị che thành `[REDACTED]` trước khi lưu hoặc hiện lên màn hình.
2. **Cây thư mục & Danh sách tệp đang sửa (chỉ đọc):**
   - Xem nhanh `cm status` (Plastic) hoặc `git status` ngay trong ngăn kéo phải mà không cần mở cửa sổ terminal ngoài. Tuyệt đối chỉ đọc, không tự check-in hay đẩy code.
3. **Thanh đo độ đầy ngữ cảnh (Context Meter) & Nén hội thoại 1 chạm (`/compact`):**
   - Hiện rõ cuộc trò chuyện đã dùng bao nhiêu `%` sức chứa; khi sắp đầy chỉ cần bấm 1 nút để tóm tắt gọn ngữ cảnh (bản gốc vẫn lưu lại để tra cứu).
4. **Cài đặt MCP riêng từng dự án & Thêm Agent CLI tùy chỉnh ngay trên UI:**
   - Bật/tắt máy chủ MCP riêng cho từng dự án (ví dụ: dự án Unity bật Unity MCP, dự án Web tắt đi cho nhẹ).
   - Khai báo thêm CLI AI khác ngay trên giao diện, vẫn đi qua cổng kiểm tra an toàn file `.exe` gốc.
5. **Biểu đồ theo dõi Usage theo thời gian & Hộp thoại duyệt lệnh nguy hiểm (Command Approval):**
   - Vẽ biểu đồ trực quan ngay trong trang `Accounts & Usage` để biết mô hình nào tốn nhiều nhất.
   - Khi agent muốn chạy lệnh có nguy cơ ảnh hưởng hệ thống (xóa file hàng loạt, cài gói lạ), hiện hộp thoại hỏi **Cho phép 1 lần** hoặc **Từ chối** ngay trên PC hoặc điện thoại.

---

## 3. Các quyết định đã chốt

1. Hoàn tất và nghiệm thu M4.1 trước khi bắt đầu M4.2. Owner giao Orchestrator điều phối triển khai và nghiệm thu theo OL-2026-11-28-X23.
2. M4.2 mặc định chỉ tự chạy lệnh đọc đã cho phép. Lệnh khác hỏi trước. Theo OL-2026-11-29-X15, Owner có thể bật **Full permission** cho phiên. **Full access** là quyền truy cập tệp trong hệ thống theo quyền hiện tại của tài khoản chạy Harness. Phần duyệt lệnh vẫn áp dụng rules dự án. Ví dụ, nếu dự án yêu cầu duyệt trước khi hoàn tác bằng Git, Harness vẫn hiện yêu cầu duyệt.

---


## 4. An toàn dữ liệu

- Lập kế hoạch Đợt 2 và Đợt 3 chỉ thêm 2 tệp tài liệu (`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md` và bản dễ đọc này) và cập nhật mục lục README; không chỉnh sửa mã nguồn game, không đổi cơ sở dữ liệu hiện tại, không check-in Plastic SCM.
- Mọi nâng cấp cơ sở dữ liệu dự kiến (`v24 → v25 → v26`) đều là thêm bảng mới, không bao giờ xóa dữ liệu cũ của bản Portable bạn đang dùng.
