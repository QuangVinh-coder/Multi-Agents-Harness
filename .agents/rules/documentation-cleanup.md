---
trigger: model_decision
description: Quyền bảo trì luật, skill và tài liệu trong Harness, cách phòng lỗi tái diễn và dọn hướng dẫn hết hiệu lực.
---

# Bảo trì luật, skill và tài liệu Harness

## Maintainer trong Company Mode

Theo quyết định OL-2026-11-30-X53, Orchestrator giao phạm vi bảo trì và điều phối việc ghi vào cây chính theo [TW-02](team-workflow.md#tw-02--khóa-ghi-trên-cây-chính-docsstatusmd). Maintainer chịu trách nhiệm rà, sửa và xác minh các tài liệu trong phạm vi đã giao.

- **Sửa và đồng bộ theo căn cứ hiện hành.** Maintainer xử lý lỗi dẫn chiếu, thuật ngữ, hướng dẫn đã cũ và tài liệu chưa đồng bộ khi có nguồn có thẩm quyền xác định được nội dung đúng. Ghi bằng chứng, rà mọi nơi dẫn lại và dùng [skill bảo trì tài liệu](../skills/agent-documentation-cleanup/SKILL.md).
- **Trình Owner khi phải đổi quy định.** Nếu phát hiện cần thay đổi nghiệp vụ, thẩm quyền, phạm vi hoặc bước duyệt, ghi nội dung hiện hành, chỗ xung đột, bằng chứng, mức độ ảnh hưởng và phương án. Orchestrator trình Owner quyết định trước khi sửa phần xung đột.
- **Ngăn lỗi đã xác minh tái diễn.** Nhận bằng chứng và bản sửa từ vai phát hiện. Đối chiếu [sổ lỗi](error-ledger.md#part-2--sổ-lỗi-đã-gặp), luật và skill hiện có. Bổ sung bước phòng lỗi có thể kiểm chứng vào hướng dẫn phù hợp trong phạm vi đã giao. Nếu cần tạo rule hoặc skill mới để dùng lại cho nhiều công việc, trình lý do, phạm vi và cách kiểm cho Owner duyệt. Sau khi duyệt, cập nhật mục lục, nơi gọi và kiểm đường nạp thực tế nếu thay đổi có liên quan.

## Dọn nội dung đã được thay thế

Theo `OL-2026-11-30-X48`, khi cập nhật, đổi tên hoặc bỏ một luật, skill hay tài liệu dự án, agent phải dọn các chỗ chịu ảnh hưởng trong cùng lượt thay đổi. Dùng [skill dọn tài liệu](../skills/agent-documentation-cleanup/SKILL.md).

1. **Một nguồn cho nội dung đang áp dụng.** Sửa trực tiếp nguồn có thẩm quyền theo [mục lục luật](INDEX.md). Xóa đoạn hết hiệu lực khỏi phần hướng dẫn đang dùng, kể cả bản diễn đạt lại, ví dụ và bước kiểm dựa trên quy định cũ. Những nơi cần nhắc lại dùng liên kết tới nguồn hiện hành.
2. **Đồng bộ mọi chỗ dẫn chiếu.** Rà tên tệp, tiêu đề, liên kết đến mục, lệnh, mục lục, metadata, mẫu, hướng dẫn của skill, Plan và handoff đang dùng. Cập nhật các bảng đăng ký hoặc danh mục mà Harness thực sự đọc nếu chúng dẫn đến mục đã đổi. Với mục bị bỏ, gỡ đường dẫn cũ và sửa quy trình gọi nó theo quyết định đã duyệt.
3. **Giữ hồ sơ theo mốc.** Giữ nguyên lời Owner, bằng chứng QA/CTO, biên nhận và lịch sử nghiệm thu. Khi một mục trạng thái chung chứa cả tiến độ hiện tại và mốc cũ, cập nhật phần đang dùng bằng thông tin mới và đặt mốc cũ dưới mục lịch sử có ngày hoặc revision. Nếu phát hiện lời hướng dẫn khác hành vi đang chạy hoặc quyết định còn hiệu lực, xử lý theo [luật rà xung đột](../../AGENTS.md#rà-xung-đột-khi-owner-đổi-yêu-cầu).

Trước khi báo xong, chạy lại tìm kiếm theo tên, đường dẫn và cách diễn đạt cũ. Mỗi kết quả còn lại phải có lý do cụ thể, chẳng hạn là bằng chứng của revision cũ hay được mã hiện hành dùng để đọc dữ liệu đã lưu. Kiểm tra các liên kết và lệnh đã sửa đến đúng đích, rồi ghi phần đã dọn và điểm còn vướng nếu có.
