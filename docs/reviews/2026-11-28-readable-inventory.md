# Phạm vi rà mã nguồn và comment

Ticket `TASK-2026-1128-HARNESS-READABILITY` theo `OL-2026-11-28-X04`. Bản đóng băng `f56cc12101db58f841105e69a989aadba6053ee6993b2246fd7884ef66c3ad5f`. SHA-256 danh mục source và test của cây QA là `8017618b29ef849f697fb417e3d41cec6bf124664be0c1d9a44a6c3251bbd434`. Orchestrator ghi nhận kết luận từng tệp do các Executor bàn giao. Kết quả thực thi và quyết định tích hợp nằm trong [handoff](../handoff/2026-11-28-codex-readable-harness.md).

| Đường dẫn trong repo | Kết quả | Nội dung |
|---|---|---|
| `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs` | Sửa | Đặt tên mốc thử lại và làm rõ cấp quyền. |
| `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` | Sửa | Làm rõ trạng thái của CLI và phân loại đối số. |
| `.agents/skills/agent-orchestrate/scripts/company_merge.mjs` | Sửa | Làm rõ kiểm liên kết, loại tệp và tên quyết định cũ. |
| `.agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs` | Sửa | Làm rõ thứ tự chọn trạng thái Company và kết quả nhóm nhánh. |
| `.agents/skills/agent-orchestrate/scripts/new_codex_thread.mjs` | Sửa | Giải thích điểm vào mở phiên. |
| `.agents/skills/agent-orchestrate/scripts/resume_codex_thread.mjs` | Sửa | Giải thích kiểm định danh phiên khi tiếp tục trên nhánh. |
| `.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs` | Sửa | Làm rõ mã thoát và cách chạy tiến trình. |
| `.agents/skills/agent-research/scripts/run_research.mjs` | Sửa | Tách kiểm bản ghi mở phiên và chuỗi sự kiện. |
| `.agents/skills/humanizer/scripts/validate-package.py` | Đã rà | Validator đi kèm Humanizer, giữ byte theo gói có giấy phép MIT. |
| `Tools/AIControlPlane/log-owner.mjs` | Sửa | Đặt tên thời gian chờ và làm rõ chọn số thứ tự ghi sổ. |
| `Tools/AIControlPlane/scan-js-rules.mjs` | Sửa | Tách các nhánh đọc dấu câu của scanner. |
| `Tools/AIControlPlane/scan-secrets.mjs` | Sửa | Làm rõ phạm vi quét và điều kiện chọn tệp. |
| `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` | Sửa | Làm rõ thứ tự sắp xếp manifest và nguồn module chạy. |
| `Tools/AgentHarness/scripts/package_windows.mjs` | Sửa | Dùng chung điều kiện kiểm hai thư mục chồng lấn. |
| `Tools/AgentHarness/src/controllers/browser/chat_controller.js` | Sửa | Dùng module định dạng chung, làm rõ các nhánh gửi tin. |
| `Tools/AgentHarness/src/controllers/browser/workspace_controller.js` | Sửa | Diễn đạt từng bước đọc thông báo sự kiện và lý do chờ khi nối lại. |
| `Tools/AgentHarness/src/controllers/http.mjs` | Sửa | Đăng ký file view mới và làm rõ lựa chọn route. |
| `Tools/AgentHarness/src/controllers/remote_access.mjs` | Sửa | Làm rõ tạo và mở socket, địa chỉ IPv4 và QR. |
| `Tools/AgentHarness/src/core/data_dir_resolver.mjs` | Sửa | Làm rõ thứ tự chọn thư mục dữ liệu và đường lui của Portable. |
| `Tools/AgentHarness/src/core/event_stream.mjs` | Đã rà | Giữ module chuyển tiếp để các đường dẫn import cũ tiếp tục dùng cùng triển khai. |
| `Tools/AgentHarness/src/core/fs_safe.mjs` | Sửa | Tách bước tìm, lọc và đọc tệp. Mô tả kết quả, giới hạn retry và điều kiện đổi tên. |
| `Tools/AgentHarness/src/core/harness_engine.mjs` | Đã rà | Giữ module chuyển tiếp để các đường dẫn import cũ tiếp tục dùng cùng triển khai. |
| `Tools/AgentHarness/src/core/harness_supervisor.mjs` | Sửa | Phân bước chọn tài khoản và kiểm lại quyền sau khi chờ quota. |
| `Tools/AgentHarness/src/core/harness_ux_helpers.mjs` | Sửa | Làm rõ cách tra và ghép kỹ năng theo nguồn. |
| `Tools/AgentHarness/src/core/instance_lock.mjs` | Sửa | Tách bước xin lượt, tìm phiên đang mở và chọn cổng. |
| `Tools/AgentHarness/src/core/integration_receipt_bridge.mjs` | Sửa | Làm rõ thứ tự kiểm đường dẫn, mã băm và bản ghi SQLite. |
| `Tools/AgentHarness/src/core/model_policy.mjs` | Sửa | Tách điều kiện kiểm CLI, mô tả tham số phân vai. |
| `Tools/AgentHarness/src/core/profile_broker.mjs` | Sửa | Làm rõ thời hạn giữ quyền, gia hạn và thu hồi. |
| `Tools/AgentHarness/src/core/rollback_journal.mjs` | Sửa | Phân loại các mốc phục hồi và nhận diện tệp tạm. |
| `Tools/AgentHarness/src/core/stack_adapter.mjs` | Sửa | Tách điều kiện lọc đường dẫn của dự án Unity và kiểm file .meta. |
| `Tools/AgentHarness/src/core/startup_doctor.mjs` | Sửa | Phân loại kết quả kiểm phiên bản và đặt tên cho giới hạn. |
| `Tools/AgentHarness/src/core/steering_router.mjs` | Sửa | Làm rõ điều kiện chuyển chỉ đạo và thời điểm dừng worker. |
| `Tools/AgentHarness/src/core/storage_janitor.mjs` | Sửa | Phân biệt ghi kho lưu trữ và đối chiếu trước khi xóa hàng dữ liệu. |
| `Tools/AgentHarness/src/core/three_way_sync.mjs` | Sửa | Làm rõ từng trường hợp xung đột đường dẫn và thứ tự ghi nhật ký. |
| `Tools/AgentHarness/src/core/usage_probes.mjs` | Sửa | Làm rõ khi nào các yêu cầu dùng chung kết quả đo. |
| `Tools/AgentHarness/src/core/vcs_adapter.mjs` | Sửa | Làm rõ lỗi CLI, thời gian chờ và vòng lặp tìm gốc dự án. |
| `Tools/AgentHarness/src/core/worker_supervisor.mjs` | Sửa | Giải thích thứ tự đặt chỗ, mở tiến trình và gửi lệnh dừng. |
| `Tools/AgentHarness/src/core/workspace_isolation_a31.mjs` | Sửa | Làm rõ việc lọc file, kiểm thư mục cha và công bố bản sao. |
| `Tools/AgentHarness/src/db/harness_db.mjs` | Đã rà | Giữ module chuyển tiếp để các đường dẫn import cũ tiếp tục dùng cùng triển khai. |
| `Tools/AgentHarness/src/models/harness_db.mjs` | Sửa | Đặt tên hằng schema, thời gian chờ và điều kiện nâng cấp. |
| `Tools/AgentHarness/src/models/harness_engine.mjs` | Sửa | Làm rõ chuyển hàng SQLite, quota, đăng nhập dự phòng và thứ tự hội thoại. |
| `Tools/AgentHarness/src/models/orchestration/event_stream.mjs` | Sửa | Làm rõ thời hạn kết nối và số byte chờ phát. |
| `Tools/AgentHarness/src/models/orchestration/runtime.mjs` | Sửa | Làm rõ lựa chọn CLI và các bước kiểm quyền dự án. |
| `Tools/AgentHarness/src/public/app.js` | Sửa | Giữ điểm vào và hai hàm giao diện được công bố, làm rõ vai trò trong trang. |
| `Tools/AgentHarness/src/public/index.html` | Đã rà | Tài nguyên giao diện và đường dẫn tải trang vẫn đáp ứng luồng hiện tại. |
| `Tools/AgentHarness/src/public/styles.css` | Đã rà | Tài nguyên giao diện và đường dẫn tải trang vẫn đáp ứng luồng hiện tại. |
| `Tools/AgentHarness/src/server.mjs` | Sửa | Làm rõ chọn thư mục dự án khi khởi chạy Portable và vòng đời CLI. |
| `Tools/AgentHarness/src/views/app.js` | Sửa | Giữ điểm vào và hai hàm giao diện được công bố, làm rõ vai trò trong trang. |
| `Tools/AgentHarness/src/views/format_display.js` | Thêm | Tách nhãn VCS/stack, thời gian, quota và phần cấu hình trong tin nhắn. |
| `Tools/AgentHarness/src/views/index.html` | Đã rà | Tài nguyên giao diện và đường dẫn tải trang vẫn đáp ứng luồng hiện tại. |
| `Tools/AgentHarness/src/views/panels.js` | Sửa | Tách bước dựng nhóm luật, kỹ năng và hiển thị Fast. |
| `Tools/AgentHarness/src/views/styles.css` | Đã rà | Tài nguyên giao diện và đường dẫn tải trang vẫn đáp ứng luồng hiện tại. |
| `Tools/AgentHarness/src/views/workspace_view.js` | Sửa | Đặt tên đầu vào DOM, giữ export outgoingChatMessage cho nơi gọi cũ. |
| `Tools/AgentHarness/test/test-harness-e2e.mjs` | Sửa | Làm rõ HTTP request và bổ sung URL mới vào ca phục vụ tài nguyên. |
| `Tools/AgentHarness/test/test-js-rules-scanner.mjs` | Sửa | Đặt tên hai danh sách vị trí vi phạm trước phép so sánh. |
| `Tools/AgentHarness/test/test-m3-1-foundation.mjs` | Sửa | Tách bước chụp danh sách đường dẫn và mã băm. |
| `Tools/AgentHarness/test/test-m3-2-orchestration.mjs` | Sửa | Làm rõ thiết lập đăng nhập và ba kết quả khi tra PID. |
| `Tools/AgentHarness/test/test-m3-3-stacks.mjs` | Sửa | Tách bước lập kế hoạch và tích hợp trong fixture. |
| `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` | Sửa | Giải thích cách phủ ứng viên lên Portable và đọc phản hồi HTTP. |
| `Tools/AgentHarness/test/test-m3-3-ux-api.mjs` | Sửa | Kiểm URL mới trong luồng Local và Remote. |
