---
name: agent-documentation-cleanup
description: Bảo trì luật, skill và tài liệu Harness theo nguồn đã duyệt. Rà lỗi tái diễn, nội dung lỗi thời và dẫn chiếu khi cập nhật, đổi tên hoặc bỏ hướng dẫn.
---

# Bảo trì luật, skill và tài liệu Harness

Áp dụng [phạm vi Maintainer](../../rules/documentation-cleanup.md#maintainer-trong-company-mode) và [luật dọn nội dung đã thay thế](../../rules/documentation-cleanup.md#dọn-nội-dung-đã-được-thay-thế).

Khi nhận một lỗi có bằng chứng, xác định quy định liên quan và bước kiểm có thể bắt lỗi tái diễn. Nếu nguồn hiện hành đủ để sửa, cập nhật hướng dẫn trong phạm vi được giao. Nếu phải thay đổi nghiệp vụ, quyền, phạm vi hay bước duyệt, gửi Orchestrator nội dung xung đột, bằng chứng, tác động và phương án để trình Owner. Khi cần tạo rule hoặc skill mới, trình lý do tái sử dụng và cách kiểm theo luật bảo trì trước khi tạo.

## Đồng bộ tài liệu sau khi sửa

1. Đọc diff, quyết định và nguồn có thẩm quyền. Ghi ra cụm từ cũ và mới, tên skill, tên tệp, đường dẫn, tiêu đề, mã luật, lệnh hoặc ví dụ bị ảnh hưởng. Với yêu cầu rà nội dung còn sót, lấy mốc thay thế từ quyết định Owner hoặc hồ sơ hiện hành.
2. Dùng `rg --hidden -n -F` từ gốc repo để tìm các dấu vết cũ, rồi tìm thêm cách gọi khác và đọc ngữ cảnh quanh kết quả. Bắt đầu ở `AGENTS.md`, `CLAUDE.md`, `.agents/rules`, `.agents/skills` và các tài liệu đang dẫn tới mục đó. Khi xóa hoặc đổi tên tệp, tìm cả tên tệp riêng, đường dẫn tương đối và liên kết đến tiêu đề. Mở cấu hình, mã tạo danh mục hoặc đóng gói khi chúng tham chiếu đến mục đã đổi.
3. Sửa hoặc gỡ từng dẫn chiếu ở chỗ đang dùng. Cập nhật mô tả lúc nạp skill, mục lục và phần `Current state` nếu bị ảnh hưởng. Nếu hồ sơ đang mở trộn tiến độ với bằng chứng cũ, đưa bằng chứng về phần lịch sử của hồ sơ hoặc hồ sơ lưu trữ hiện có. Chỉ thay nội dung nằm trong quyết định và phạm vi đang xử lý.
4. Chạy lại cùng lượt tìm kiếm và đọc từng kết quả còn lại để xác nhận lý do giữ. Kiểm tra đích của liên kết, tiêu đề và đường dẫn hoặc tùy chọn trong lệnh đã thay đổi. Nếu mục được nạp qua danh mục hoặc gói bàn giao trong phạm vi task, kiểm bằng đường nạp đó. Đọc lại diff để phát hiện chỗ bỏ sót hoặc xóa nhầm, rồi báo kết quả kiểm cùng các điểm cần quyết định nếu còn.

## Đồng bộ đồ thị kiến trúc (`docs/architecture/`, bắt buộc cuối mỗi chặng — `OL-2026-12-03-A05`)

1. Sau khi mã nguồn backend/frontend, helper WSL, luật, skill hoặc cấu hình đã ổn định (trước `Pre-CTO Sync Gate` và trước khi băm `candidate_revision` chốt chặng), kiểm tra `Tools/AIControlPlane/build_architecture_graph.mjs` xem `domainGraph` đã bao phủ đủ các miền nghiệp vụ hiện hành hay chưa.
2. Chạy `node Tools/AIControlPlane/build_architecture_graph.mjs` để tái sinh 3 tệp `docs/architecture/{code-graph,domain-graph,source-catalog}.json`.
3. Chạy xác minh bắt buộc:
   - `node Tools/AIControlPlane/build_architecture_graph.mjs --check` (phải trả `exit 0`, `driftedArtifacts: []`).
   - `node --test Tools/AgentHarness/test/test_phase2_architecture_graph.mjs` (phải PASS `0` lệch).
4. Ghi rõ số nút (`nodes`), số cạnh (`edges`) và kết quả `--check` vào báo cáo bàn giao Maintainer để CTO chấm `G8`.

## Hiện vật kiến trúc hậu H1

Từ H1, lượt đồng bộ ở mục trên bao gồm bốn tệp `code-graph.json`, `domain-graph.json`, `source-catalog.json` và `business-graph.json`. Kiểm nguồn `BUSINESS_SPECIFICATION.md`, chạy bộ sinh và `--check` trên cây thuộc quyền Maintainer. Ghi `driftedArtifacts`, `semanticErrors`, số nút nghiệp vụ và `businessGraphSha256` trong bằng chứng G8. Áp dụng tại mốc đồng bộ đã giao, ví dụ H2 sau khi các lane Wave 2 tích hợp.
