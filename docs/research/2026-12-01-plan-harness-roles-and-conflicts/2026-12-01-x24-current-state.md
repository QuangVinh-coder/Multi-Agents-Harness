# Khảo sát Pha 1 về phân vai, cấp quyền và cổng nghiệm thu

- Ngày 01/12/2026. Researcher Codex, phiên `/root/conflict_research`. Nhận nhiệm vụ từ Orchestrator theo [X24](../../owner-log/2026-12.md#ol-2026-12-01-x24--đưa-quy-trình-phân-vai-vào-luồng-chạy-và-kiểm-nghiệm-thu-ở-đợt-riêng).
- Nguồn là cây làm việc hiện tại trên `dc129aaf8f2b2fcf7949c20c7241eee0bb635c76`. Cây có thay đổi cục bộ. Lượt này chỉ khảo sát, đọc lại bằng chứng cũ và tra nguồn công khai.

## Hai lỗi đã xác định

| Mã | Hiện trạng | Phạm vi đề xuất |
|---|---|---|
| R-01 | Sau khi kiểm chữ ký và revision, cổng Company vẫn cho phép ký một báo cáo tự do. Báo cáo QA và CTO của revision 2B `098ab5af73d0242b7d723a5a45de208eceb72e92710bafafbbf5b27f814339d4` ghi việc đăng nhập Antigravity mới còn thiếu bằng chứng. | Khóa mã AC bắt buộc và mốc phải đạt từ hồ sơ phân công đã duyệt. Kiểm lúc ký đạt, lúc phân xử ra kết quả đạt và trước ghi Main. Giữ đường ghi FAIL và phân xử. Gắn bằng chứng với đúng revision, lane hoặc gói tại mốc của AC. |
| R-02 | API `/api/grants/approve` có nhánh trả `403 ERR_ALLOCATION_70_30_VIOLATION` sau khi các slot đã qua bước xác minh. Ca HTTP cũ vẫn đòi lỗi đó. | Gỡ nhánh từ chối cũ trong API này. Giữ các kiểm tra hãng, model, vai, người ký, dữ liệu cũ và định dạng phản hồi. Ca hồi quy dùng cùng đầu vào hợp lệ trước và sau sửa. |

Nguồn R-01 gồm [QA 2B](../../reviews/2026-11-30-m4-1-2b-x39-qa-r2.md), [CTO 2B](../../reviews/2026-11-30-m4-1-2b-x40-cto.md), [cổng Company](../../../.agents/skills/agent-orchestrate/scripts/company_merge.mjs) và [bridge biên nhận](../../../Tools/AgentHarness/src/core/integration_receipt_bridge.mjs).

Nguồn R-02 gồm [điểm cấp grant](../../../Tools/AgentHarness/src/models/harness_engine.mjs), [ca HTTP](../../../Tools/AgentHarness/test/test_harness_end_to_end.mjs) và [bàn giao ca RED](../../handoff/2026-11-28-codex-readable-harness.md#current-state). Lượt khảo sát chưa chạy lại RED hoặc GREEN.

## Ranh giới ảnh hưởng

- Registry Company đang ở `version: 1` và bridge chỉ đọc version đó. Binding có hai revision riêng cho ứng viên Company và workspace vật lý. Bridge chỉ chấp nhận QA PASS cho biên nhận có binding. CLI có trường hợp chấp nhận `ARBITRATED_PASS`. Bản sửa cần giữ đúng thẩm quyền của mỗi đường và quy định cách xử lý hồ sơ đang mở.
- Mốc tích hợp lane và mốc nghiệm thu gói cần tách rõ. Với AC đi qua nhiều lane, ghi mốc chung đã duyệt và chứng cứ tương ứng. `AC-M4-08` ở mốc `FINAL_RELEASE`. Bước đăng nhập thật của `AC-M4-17` vẫn mở theo hồ sơ M4.
- Giữ ba bộ đếm theo nguồn hiện hành. Company khóa cấp lượt sau hai QA trượt liên tiếp, còn lệnh phân xử có nhánh ba QA trượt tổng. X03 quy định số hướng sửa theo từng finding. M4 đếm riêng các hướng thử khi bản tích hợp chưa đạt. Thay quyền mở lượt hoặc ngưỡng phân xử cần quyết định về đúng phạm vi.
- `SCOPE_CONFLICT` đã có luồng để Owner xử lý phạm vi worker đang chạy. Nghiệp vụ phát hiện và trình xung đột ở Pha 1 cần theo luật hiện hành. Ca grant kiểm qua HTTP. Chưa tìm thấy nút trình duyệt gọi điểm cấp grant cũ.
- Ca HTTP 2, 3, 7 và 16 có thể chọn cho lượt ngoại tuyến. Ca 13 gọi Codex thật và ca 15 gọi `agy`. Nghiệm thu đợt riêng dùng [Plan kiểm lại](../../plans/2026-12-01-plan-harness-acceptance-retest.md) theo X24.

## Nguồn GitHub và Internet đã đọc

- GitHub kiểm status theo SHA ứng viên đang được xét. Harness áp dụng CE-09 cho kết quả của từng AC bắt buộc. [GitHub Docs](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#required-check-needs-to-succeed-against-the-latest-commit-sha)
- in-toto gắn chứng thực với đối tượng và mã băm. SLSA hướng dẫn bên kiểm đối chiếu bằng chứng với đối tượng và điều kiện mong đợi. Hai tài liệu được dùng để đối chiếu thiết kế dữ liệu của Harness. [in-toto v1.2.0 trên GitHub](https://raw.githubusercontent.com/in-toto/attestation/v1.2.0/spec/v1/statement.md) · [SLSA v1.2](https://slsa.dev/spec/v1.2/verifying-artifacts)
