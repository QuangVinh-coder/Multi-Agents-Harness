# Rà cơ chế agent còn theo luật cũ theo X28

Ngày 01/12/2026. Orchestrator tổng hợp lượt chỉ đọc của `/root/conflict_research`, `/root/rule_review` và `/root/first_slice_planner` trên cây làm việc tại `dc129aaf8f2b2fcf7949c20c7241eee0bb635c76`. [Yêu cầu X28](../../owner-log/2026-12.md#ol-2026-12-01-x28--mở-rộng-việc-thay-thế-các-cơ-chế-agent-lỗi-thời-trên-toàn-harness)

## Đối chiếu hành vi đang chạy

| Phần | Cơ chế cũ còn dùng | Nguồn và quyết định |
|---|---|---|
| Phân bổ và cấp grant | Luật 70/30 còn ở veto HTTP, gợi ý slot, nháp giọng nói, dữ liệu Usage/State và assertion. Duyệt grant từ xa chép slot đề xuất qua một đường riêng, bỏ qua bộ kiểm của API cũ. | X47 và CPG-02. `harness_engine.mjs:34–147,241–255,645,1540–1578,2675–2688,2905,3011`, controller HTTP `:140,347–357`. |
| Preset, vai và launcher | `all-codex` khai Researcher Codex nhưng trình cấp grant cũ từ chối. Maintainer có trong luật mà thiếu ở danh mục vai thực thi. Một số điều kiện giữ phiên và quyền review chỉ được kiểm cho M4-X23. | X45, X51–X53, X23. `assignment_grant.mjs:23–36,151–221,332–389,517,617,702`, `codex_turn.mjs:335–546,570–598`, `model_policy.mjs:149–154`. |
| Policy xuyên UI và máy chủ | Panel đổi preset và lưu cấu hình workspace. Đường chat và điều phối có chỗ kiểm theo preset mặc định. Khi lỗi tải policy, UI dựng danh mục thay thế. Portable có policy nhúng và bản lưu tạo một lần. | CPG-02, X02, X23. `views/panels.js:585–615`, `chat_controller.js:1035–1043`, `workspace_controller.js:41–65,314`, `orchestration_runtime.mjs:2459,3091,4850`, `server.mjs:49–66`, `model_policy.mjs:11`. |
| Pha 1 và quyền thực thi | Luật đã phân vai và hai lượt nghiên cứu. Issuer CLI kiểm hình thức mã Owner và nhận phase từ input. Launcher có điểm vào grant tùy chọn. Lượt nghiên cứu niêm phong và reconcile không tự chứng minh hai lượt tra cứu và đúng hash Plan tại Gate 7. | X51–X53, X23. `assignment_grant.mjs:429–488`, `codex_turn.mjs:280–322,416–452`, `run_research.mjs:305–380`, `manage_virtual_branch.mjs:411–455`. |
| Cổng nghiệm thu dùng chung | CLI kiểm chữ ký và revision, còn tệp evidence tự do. Bridge vật lý là điểm nhận biên nhận riêng. HTTP M2 cho ghi verdict và trạng thái tích hợp vào DB của lane chưa dispatch vật lý. Đường vật lý đã có chốt bridge, cần giữ. | X19, X23–X25. `company_merge.mjs:457,521,1127`, `integration_receipt_bridge.mjs:312,473,629`, `harness_engine.mjs:1912–1983`. |
| Vòng sửa và xung đột | Verdict QA lưu theo lane. Cấp lượt đọc cờ của grant theo task. Chưa thấy caller nối verdict sang hàm ghi trạng thái grant. Đếm verdict có nguy cơ tính hai lần khi gửi lại cùng vòng. SCOPE_CONFLICT hiện xử lý phạm vi worker sau dispatch. | X45, X51, X02–X03. `company_merge.mjs:457–469,550–564`, `assignment_grant.mjs:475–477,527–531,629–638`, `steering_router.mjs:113–126`, `worker_supervisor.mjs:138,322`. |
| Hồ sơ đang dùng và bài kiểm | Hướng dẫn trình bảng phân công có một chỗ đặt sau ACTIVE dù Owner duyệt trước ACTIVE. Ca chẩn đoán Windows dùng Sol Researcher làm điều kiện mặc định phải trượt. Ca QA 2B chưa chứng minh Add Account toàn luồng. | X19, X23, X47–X48. `agent-orchestrate/SKILL.md:26`, `harness_engine.mjs:2941–2984`, `test_harness_end_to_end.mjs` ca 2/3/13, `clean_room_smoke_test.mjs:288–290`, [QA 2B](../../reviews/2026-11-30-m4-1-2b-x39-qa-r2.md). |

## Điểm đã xác minh và ranh giới

- Phép kiểm hàm thuần `verifySlotInvariants` dùng cấu hình `all-codex` tại chỗ trả `ERR_INVARIANT_RESEARCHER` cho Researcher và lỗi vai trò với Maintainer. Phép kiểm không khởi tạo grant hay gọi model.
- Chưa thấy chốt số tệp trong validator lane. Giữ danh sách tệp được duyệt, căn cứ chọn Track theo ảnh hưởng và chia lane theo chức năng. Tiếp tục đối chiếu đường đóng gói và cả luồng khởi chạy thực.
- `package_windows.mjs:192–202` đóng `src` và `scripts` mà không đóng `.agents` của repo đích. Cần kiểm nguồn CLI và ứng dụng ở cả repo lẫn Portable. Bản chuyển đổi một lần dùng cổng ứng viên có mã băm đã kiểm. Sau chuyển đổi, đường chạy chuẩn nạp cổng chung cho các lane mới. Hồ sơ đã ký cũ giữ để đọc và đối soát.
- Trần hai QA trượt liên tiếp chi phối lượt thường. Năm hướng khác nhau chi phối từng finding. Năm hướng kiểm M4 sau tích hợp thuộc Plan M4. Mã còn điều kiện ba QA trượt tổng để mở phân xử. Chưa tìm căn cứ quyết định rõ cho điều kiện này hoặc quyền tự cấp nhiều lượt sau khi khóa.
- Nghiệm thu tổng thể theo X24. Đổi tài khoản và điều kiện tích hợp Antigravity theo gói Google cá nhân đang gác theo X23. Khoảng hở xác thực đường cấp grant vẫn trong phạm vi kiểm, kể cả ở điểm vào Remote dùng cho grant thông thường.

## Nguồn GitHub và Internet đã đối chiếu

- Kiểm quy tắc trên đúng revision và gắn chứng thực với đúng hiện vật. [GitHub Required Status Checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#required-check-needs-to-succeed-against-the-latest-commit-sha) · [in-toto Statement](https://github.com/in-toto/attestation/blob/v1.0.1/spec/v1/statement.md) · [SLSA v1.2](https://slsa.dev/spec/v1.2/verifying-artifacts)

## Dự rà bản nháp mở rộng

Reviewer độc lập `/root/rule_review` rà bản SHA-256 `5C0D18811C2BC794B89E8568531699534D75D096489B23A894E66997FC7B709F`. Lượt rà yêu cầu làm rõ thứ tự chuyển cổng Company dùng chung, ca Live Usage và X02, quyền theo điểm vào và đoạn sau khi khóa cấp lượt QA. Planner đã trả bổ sung, Orchestrator đã lưu vào Plan. Các tệp sửa, mức đọc và hợp đồng từng làn vẫn phải chốt trước Gate 7. [Tài liệu Rulesets trên GitHub](https://github.com/github/docs/blob/main/content/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets.md) · [OPA Decision Logs](https://www.openpolicyagent.org/docs/management-decision-logs)

Đây là kết quả khảo sát Pha 1. Còn đối chiếu đầy đủ tệp được ghi và phụ thuộc trong phạm vi từng lane. Chưa chạy bộ test sản phẩm, chưa sửa mô-đun và chưa có Gate 7 cho phạm vi X28.
