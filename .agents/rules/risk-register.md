---
trigger: model_decision
description: "RK-01..05: sổ rủi ro sống docs/RISK_REGISTER.md — khi nào thêm dòng, ai được đổi trạng thái, cách đóng. Đọc khi phát hiện hoặc nhắc tới một rủi ro, lỗ hổng, việc hoãn có hệ quả an toàn."
---
# Sổ rủi ro sống (RK-01..05)

Luật dùng chung cho mọi agent. Canonical: `.agents/rules/risk-register.md`. Owner cho tạo ở `OL-2026-11-13-C07`, từ yêu cầu "không bỏ sót rủi ro đã được đề cập" (`OL-2026-11-13-C05`).

## RK-01 — Một sổ duy nhất

`docs/RISK_REGISTER.md` là nơi duy nhất liệt kê rủi ro kỹ thuật còn sống của dự án (bảo mật, gian lận, vận hành, tải, dữ liệu, tiền). Tài liệu khác được mô tả chi tiết rủi ro, nhưng phải có một dòng trong sổ trỏ tới.

## RK-02 — Khi nào phải thêm hoặc cập nhật dòng

Trong cùng task, trước khi báo done, khi agent:

- ghi một `REPORT ONLY` có hệ quả an toàn, tiền, dữ liệu hoặc khả năng chạy;
- hoãn một việc bảo vệ sang phase sau (vd "sửa khi ra mạng ngoài");
- nhận một rủi ro mới từ owner, từ review, từ audit bên ngoài;
- thay đổi làm một rủi ro đã ghi hết đúng, hoặc tạo biện pháp mới cho nó.

Sổ rủi ro theo khóa ghi như mọi file khác (`team-workflow.md` TW-02); không có ngoại lệ miễn khóa (owner chốt ở `OL-2026-11-13-C10`):

- Agent đang giữ khóa khai `docs/RISK_REGISTER.md` trong phạm vi handoff của mình rồi mới ghi, kể cả khi chỉ thêm dòng mới.
- Agent không giữ khóa (reviewer, tư vấn) viết dòng đề xuất vào handoff hoặc báo cáo của mình, **không đặt mã**; agent giữ khóa kế tiếp hoặc MAINTAINER chép vào sổ.
- Mã `RK-nnn` lấy số kế tiếp **lúc ghi vào sổ**, sau khi đọc dòng cuối, để hai agent không đặt trùng mã.

## RK-03 — Trường của một dòng

`Mã` (`RK-nnn`, không dùng lại) · `Rủi ro` (kẻ tấn công/sự cố làm gì, hậu quả gì) · `Nguồn` (file:dòng hoặc mã `OL-`) · `Biện pháp` (luật/thiết kế/code đang chặn, hoặc "chưa có") · `Trạng thái` · `Bằng chứng` · `Mở lại khi`.

Trạng thái hợp lệ: `MỞ` (chưa có biện pháp) · `CÓ THIẾT KẾ` (biện pháp mới trên giấy) · `ĐÃ CODE` (có code, chưa chạy ca lạm dụng) · `ĐÃ KIỂM` (ca lạm dụng đã chạy, có bằng chứng theo `evidence-and-claims.md`) · `CHẤP NHẬN` (owner chấp nhận sống chung, kèm mã `OL-`) · `HẾT HIỆU LỰC` (không còn đúng, kèm lý do).

## RK-04 — Ai được đổi trạng thái

- Lên `ĐÃ KIỂM`: chỉ khi có bằng chứng chạy thật; đọc code không đủ.
- Sang `CHẤP NHẬN`: chỉ owner, ghi mã `OL-`.
- Không xóa dòng. Dòng sai thì chuyển `HẾT HIỆU LỰC` kèm lý do.

## RK-05 — Dùng sổ khi lập plan và review

Planner đọc các dòng `MỞ`/`CÓ THIẾT KẾ` liên quan tới vùng code của task và nêu trong plan dòng nào task này đóng, dòng nào không. Reviewer kiểm báo cáo có cập nhật sổ theo RK-02 không; thiếu là finding `Advisory`, hoặc `Required` khi rủi ro bị bỏ quên chạm tiền/xác thực.

## Rủi ro hậu H1 và advisory khi QA đã đạt

Ghi `TIER_A` không phá hủy còn lại dưới dạng `ADVISORY` khi các AC bắt buộc đã đạt trên đúng revision. Gắn tác động, revision, bằng chứng, người theo dõi và điều kiện kiểm lại. Rủi ro phá hủy, bảo mật, lỗi luồng chính và sai revision tiếp tục theo cổng bắt buộc.

Theo dõi dấu H1, hash đồ thị nghiệp vụ và receipt/state hậu H1 khi đánh giá rủi ro drift. Từ H1, bootstrap đã niêm phong vĩnh viễn. Báo `ERR_BOOTSTRAP_PERMANENTLY_SEALED` khi yêu cầu đi qua đường bootstrap, hoặc `ERR_BOOTSTRAP_SEAL_CORRUPTED` khi dấu niêm phong lỗi. Xử lý bằng phục hồi nguồn và đối chiếu thẩm quyền theo mốc đã khóa.
