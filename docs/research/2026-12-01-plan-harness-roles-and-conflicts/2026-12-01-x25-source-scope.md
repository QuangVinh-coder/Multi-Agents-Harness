# Căn cứ và phạm vi đọc trước Gate 7 của X25

Ngày 01/12/2026. Hồ sơ do Orchestrator tổng hợp từ các lượt đọc của Planner `/root/rule_maintainer` và người hỗ trợ `/root/conflict_research`. Nguồn là cây làm việc trên `dc129aaf8f2b2fcf7949c20c7241eee0bb635c76`. Mã băm dưới đây được đối chiếu riêng trên cây hiện tại.

## Evidence basis (C51)

- X25 giới hạn lượt trình duyệt ở cổng Company và API cấp grant cũ. X24 giữ nghiệm thu tổng thể trên gói ở đợt kiểm riêng. [Sổ Owner tháng 12](../../owner-log/2026-12.md) · [Plan kiểm lại](../../plans/2026-12-01-plan-harness-acceptance-retest.md)
- X47 bỏ tỷ lệ 70/30 cũ. CPG-02 và cấu hình model đang áp dụng giữ phân vai và Live Usage theo thẩm quyền. Đã đối chiếu README kiến trúc Agent Harness, STATUS, handoff, risk register, error ledger và tài liệu CE-09. [Sổ Owner tháng 11](../../owner-log/2026-11.md) · [Model policy](../../../.agents/config/model-policy.json) · [STATUS](../../STATUS.md) · [Sổ rủi ro](../../RISK_REGISTER.md) · [Sổ lỗi](../../../.agents/rules/error-ledger.md)
- Báo cáo 2B ghi verdict hợp lệ trên đúng revision và giới hạn bằng chứng của AC-M4-17. Cổng CLI và bridge hiện quyết định theo biên nhận, chữ ký và revision. Kiểm 29 hồ sơ Company hiện có, tất cả đã có biên nhận. [QA 2B](../../reviews/2026-11-30-m4-1-2b-x39-qa-r2.md) · [CTO 2B](../../reviews/2026-11-30-m4-1-2b-x40-cto.md) · [Khảo sát X24](2026-12-01-x24-current-state.md)

## Files read in full (C80)

Tệp nguồn hiện hữu được đọc trọn ở hai lượt. Hai tệp sắp tạo cho làn Company được mô tả trong Plan. Phạm vi đọc gồm luồng HTTP và SQLite của grant, luồng CLI và bridge của Company, các giao diện dữ liệu, phục hồi và fixture đi trực tiếp qua đó.

| Phạm vi | Tệp tương đối từ gốc repo | SHA-256 |
|---|---|---|
| Company | `.agents/skills/agent-orchestrate/scripts/company_merge.mjs` | `252a6dc7db148aaff9cac1ab82b9fe945769a2504404d9f8b35a8ebc8b5eb2da` |
| Company | `.agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs` | `ddb78924052955cc61d0075f66e4b6eab19e69a37c226b9aa162c39d6ebdc52a` |
| Company | `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs` | `1459286b1d75515a2d54324b7079c91cf25f8c21e3e4f9d5f67e6ca9fe6c2975` |
| Company | `Tools/AgentHarness/src/core/integration_receipt_bridge.mjs` | `5893fef0d3c8fd1aecf604e77361c4f35caa26433fea76102a5f2440481358ad` |
| Company | `Tools/AgentHarness/test/test_browser_interface.mjs` | `9fc810daa726383b5996c1afd7feba7454db5ae461c327958fc56fcc954482d2` |
| Company | `Tools/AIControlPlane/log_owner_dialogue.mjs` | `c8191c139be1540c60d9ec5789588acd6ce6322ce5fa3b401d928a571c0b91b5` |
| Company | `Tools/AgentHarness/src/core/three_way_synchronization.mjs` | `3d6467416040d2eef14b1bcb73298aeb03871b2d6a4faf018571beb4b3868afe` |
| Company | `Tools/AgentHarness/src/core/rollback_journal.mjs` | `41febe2078feafe69aa8ca439020300639ea7e890bbb2c06eb798ffce36b62ec` |
| Company | `Tools/AgentHarness/test/test_orchestration.mjs` | `a0d0c51aa63474f8d441e20e997d4c9f949e461c4f5383f37267ef04392a4f8c` |
| Company | `Tools/AgentHarness/scripts/package_windows.mjs` | `1f5363c66a8ee1136725b0fa325353cadade868b98b8f703ca0b1be30346fc9d` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/models/harness_engine.mjs` | `9de5eb10ec300a1d81f32c393621449a6fa90c2a0426e62b6f776872b97f3d1b` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/test/test_harness_end_to_end.mjs` | `4af3026867f2d7afda42c34385225845276e1715879505e362d18841dd2dcf7f` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs` | `f3c5a7bfec9a37b226a36d9f4a885a0ef42222e371c0c017171fbf58d4e49819` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/server.mjs` | `53d3728aa763d7879285193bc78fcb14df2287d57a4e775173f87ab8ecd5dd2a` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/models/harness_database.mjs` | `77fd07023349d9ca24208c63e4e3a0751769a882e903b84ea5840939ad8753c0` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/controllers/remote_access.mjs` | `f31b7405d87bc59424e25d02cee813a214e278de6be6c89f0a4cbe5dbbaf9020` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/safe_file_system_operation.mjs` | `3fce3caa6206d2ee45fc79ee78223879025add40b95d78a17fdda73db5636193` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/stack_adapter.mjs` | `8d0006ca2a16d3cf95b7e14471616dde2d1441c5a1b1e1175943c659ed300c8d` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/version_control_adapter.mjs` | `90534f6dbcd95348c9f15e11c9bca6ca72d0901f16a8ce92382de06f769f695a` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/rules_and_skills_catalog.mjs` | `aba4f616760f34fa261f29f2d8cbcd57aa3bff27be75d58c4d43698a38bd8615` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` | `1ee9f305fae906f4309a59bcb27ae12078c37ea67d21853ecc5a7da15005a24d` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/worker_supervisor.mjs` | `38524a5202d1efe63ac93879e4b40ece3d3ac90eafd2c8ebe871fa3de02b8138` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/model_policy.mjs` | `8d89e789e21384e8cc5e8b7a0ab751da0c856ca58ef5effd0cc3076ca487150c` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/src/core/startup_doctor.mjs` | `58ff5c2161ed8622e4510d84b3664cfbb2b15b49ae8b68686d970d4fbd11e2c8` |
| Grant và phụ thuộc chung | `Tools/AgentHarness/package.json` | `b787c599333ee5cc2a2a21eb758908f157e47e3ff956346ea0fa93b70d4a3054` |

`withHarness` không nạp `m32`. `/api/state` đọc cache Usage và không mở probe. Các consumer dùng grant mới nhất theo task giữ nguyên đường đọc và xác minh slot. Các module CLI hãng và UI không nằm trong đường test grant đã chọn. Chụp đủ mã phụ thuộc cần để nạp tiến trình và dùng SQLite tạm khi thực hiện RED/GREEN.

Ở làn Company, giữ trạng thái v1 để ba reader hiện tại dùng cùng registry. Guarded apply chỉ tiếp tục intent có bằng chứng đã khóa với journal và trạng thái byte khớp. WAL dang dở có thể chặn ngay cả Hoàn tác, nên bảo toàn dữ liệu và yêu cầu đối soát. Packager sao chép toàn bộ `src`, vì vậy module kiểm hợp đồng mới đi vào Portable qua đường đóng gói hiện có.

Lượt này chỉ đọc và đối chiếu tệp. Các ca runtime chưa chạy.
