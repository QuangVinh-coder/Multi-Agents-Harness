---
trigger: model_decision
description: "Cổng trước khi báo done, vòng tự học cải thiện tự động sau mỗi sai lầm và sổ lỗi đã gặp. Đọc trước khi báo một thay đổi là xong, và ngay khi phát sinh sai sót, QA/CTO fail hoặc phản hồi sửa sai của Owner."
---
# Cổng trước khi báo done và sổ lỗi dùng chung

Luật dùng chung cho mọi agent. Canonical: `.agents/rules/error-ledger.md`.
Part 1 là cổng phải qua trước khi báo một thay đổi là xong (bao gồm vòng tự học tự động khi có sai sót). Part 2 là sổ lỗi đã gặp: agent sửa một lỗi có bằng chứng phải thêm dòng ngay trong task đó (`team-workflow.md` TW-08, `OL-2026-12-02-A06`). Các luật chuyên đề (`evidence-and-claims.md`, `codex-execution-contract.md` CE-07) vẫn áp dụng.

## Part 1 — Cổng trước khi báo "done"

### Thay đổi mã, tài sản hoặc cấu hình

1. Chạy kiểm cú pháp hoặc build và bộ test liên quan theo Plan.
2. Kiểm điểm vào bình thường nếu thay đổi hành vi. Khi cần môi trường bên ngoài hoặc thao tác Owner, ghi mã ca, kết quả mong đợi và trạng thái chờ xác minh.
3. Đối chiếu phạm vi tệp, cập nhật tài liệu liên quan và lưu log trước khi báo xong.
4. Nếu trong lượt việc có phát sinh lỗi đã chứng minh, finding QA/CTO hoặc phản hồi sửa sai của Owner, bắt buộc hoàn tất [Vòng tự học & cải thiện tự động sau mỗi sai lầm](#vòng-tự-học--cải-thiện-tự-động-sau-mỗi-sai-lầm-ol-2026-12-02-a06) trước khi báo xong.

### Thay đổi control-plane / tài liệu

1. Chạy phép kiểm có trong checkout theo phạm vi. Đối chiếu thủ công Gates và metadata khi chưa có validator.
2. Mọi đường dẫn và tham chiếu mới trỏ tới file có thật.
3. Tự kiểm 4 trục (`team-workflow.md` TW-07) và nêu kết quả ra thành lời.

## Vòng tự học & cải thiện tự động sau mỗi sai lầm (`OL-2026-12-02-A06`)

Quy định bắt buộc cho **mọi agent** (Orchestrator, Executor, Maintainer, QA, CTO) — **tự động thực hiện ngay trong cùng lượt xử lý, KHÔNG chờ Owner nhắc lại hay gọi `/learn`**.

### Điều kiện tự kích hoạt
Kích hoạt ngay khi xảy ra bất kỳ sự kiện nào sau đây:
- Phát hiện lỗi sản phẩm, lỗi giao diện hoặc hồi quy có bằng chứng.
- Nhận `QA_FAIL`, `CTO_REJECT` hoặc finding hợp lệ trong vòng kiểm định.
- Nhận phản hồi sửa sai / báo lỗi thực tế từ Owner (`CORRECTION` / `RUNTIME_FEEDBACK`).
- Lệnh, đường dẫn hoặc kịch bản trong tài liệu hướng dẫn UAT / handoff chạy sai so với hệ thống thực.

### 5 bước bắt buộc trước khi báo xong
1. **Xác định nguyên nhân gốc đã chứng minh:** Chỉ rõ điểm hỏng trong mã/tài liệu và lý do lớp kiểm thử trước đó bỏ lọt (cấm phỏng đoán như fact).
2. **Khóa hồi quy bằng phép kiểm thực chứng (`RED -> GREEN`):** Bổ sung test tự động, validator hoặc bước smoke test thực tế tái hiện đúng triệu chứng vừa gặp (ví dụ kiểm `option.textContent` thật, bấm chuột thật, chạy thật lệnh HTTP/CLI của hướng dẫn UAT) để cùng lỗi không thể tái diễn âm thầm.
3. **Ghi ngay vào Sổ lỗi dùng chung ([Part 2](#part-2--sổ-lỗi-đã-gặp)):** Thêm dòng mới ở cuối bảng (không sửa dòng cũ) với đủ 5 cột; cột `Cách kiểm` phải là lệnh hoặc quan sát đo được, cấm ghi chung chung kiểu "cẩn thận hơn".
4. **Đồng bộ bài học & quy trình liên quan (khi lỗi có tính hệ thống):** Ghi ngắn vào mục bài học của `docs/CONTEXT_CONTINUITY.md` (nếu thuộc chặng/phiên bàn giao) và cập nhật hướng dẫn/skill theo [luật bảo trì](documentation-cleanup.md) nếu chốt phòng lỗi còn thiếu. Nếu cách phòng đòi hỏi đổi nghiệp vụ, thẩm quyền hoặc phạm vi, trình Owner quyết trước.
5. **Nêu rõ kết quả tự học trong báo cáo bàn giao:** Ghi ngắn 1–2 dòng đã rút ra nguyên nhân gốc nào, đã khóa bằng phép kiểm nào và đã cập nhật mục nào trong sổ lỗi — không để Owner phải hỏi kiểm tra lại.

*Ràng buộc gọn nhẹ:* Chỉ ghi lỗi **đã chứng minh** và chốt phòng **kiểm chứng được**; không tạo thêm file nhật ký hay subsystem mới ngoài `error-ledger.md` và `docs/CONTEXT_CONTINUITY.md`.

## Part 2 — Sổ lỗi đã gặp

[Các ghi nhận trước khi tách Harness](../../docs/history/2026-11-pre-standalone-error-ledger.md).

Định dạng dòng: `Ngày / agent | Triệu chứng | Nguyên nhân đã chứng minh | Cách phòng | Cách kiểm`. Chỉ ghi nguyên nhân **đã chứng minh**; nguyên nhân chỉ dựa trên ghi nhận của một phiên thì ghi rõ nguồn và nhãn bằng chứng. Không ghi phỏng đoán như fact.

| Ngày / agent | Triệu chứng | Nguyên nhân đã chứng minh | Cách phòng | Cách kiểm |
| --- | --- | --- | --- | --- |
| 2026-11-26 / nhóm M1 | Helper integrate cũ có thể ghi cả file ngoài brief hoặc ghi đè đích đã đổi. Research wrapper có thể tính fallback local là phản hồi provider | Đường Company khóa scope, baseline, QA và CTO theo hash. Runner yêu cầu lượt thật thành công | Giữ các ca từ chối và recovery trong bộ hồi quy | `node --test Tools/AIControlPlane/test-*.mjs`, biên nhận M1-CAPACITY và báo cáo research-02 |
| 2026-11-30 / Codex (X44) | Lượt Researcher trên kho Git bị chặn khi lấy baseline | Script gọi một công cụ trạng thái cố định cho mọi loại dự án | Dò VCS và đối chiếu chỉ mục, trạng thái, nội dung tệp thay đổi hoặc danh mục thư mục thường | Ca Researcher fingerprints trong `test_orchestration.mjs` và thử chụp trên gốc Main |
| 2026-11-30 / Codex (X51) | Luật và skill gán việc tìm nguồn cho Orchestrator | Lấy giới hạn truy cập web của một script làm quy định phân vai | Chốt quyền và trách nhiệm theo luồng Company, ghi giới hạn công cụ trong phần chạy script | So hai lượt với X51, rà lại dẫn chiếu phân vai và kiểm điều kiện khóa web trong `run_research.mjs` |
| 2026-11-30 / Codex (OL-2026-11-30-X53) | Agent có thể xin duyệt Pha 1 dù Company cho tự giao các lượt chỉ đọc | Team Workflow và hai skill giữ điều kiện cũ trái luật Company | Dẫn quyền giao việc về một mục trong luật Company | Rà câu bắt duyệt Pha 1 trong luật và skill, đối chiếu cổng duyệt Pha 2 |
| 2026-11-30 / Codex (OL-2026-11-30-X53) | TW-08 yêu cầu đi qua tệp quản trị skill vắng mặt | Dẫn chiếu bằng tên tệp chưa có đích trong checkout | Dẫn trực tiếp đến luật bảo trì và kiểm được cả tệp lẫn tiêu đề | Mở đích liên kết từ TW-08, rà lại tên tệp và nhãn cũ trong hướng dẫn |
| 2026-12-01 / Codex (X11) | Bấm nút chọn thư mục và không thấy hộp thoại trên laptop | Tiến trình picker đã tạo cửa sổ Browse For Folder nhưng hộp thoại không ở tiền cảnh, web không báo đang đợi | Cho hộp thoại có cửa sổ chủ hiển thị ưu tiên và báo chờ trong giao diện | Bấm nút trên Windows, thấy hộp thoại trước trình duyệt, chọn thư mục và đối chiếu ô đường dẫn. Kiểm Hủy và mở lại |

| 2026-12-01 / Codex (X31) | Quy trình cũ có thể tiếp tục gọi worker khi nguồn hạn mức chung với Orchestrator đã sát sàn, hoặc tự đổi hồ sơ sau lỗi quota | Luật chỉ nêu sàn 20% mà chưa đưa vào bước quyết định mở từng lượt. Skill vẫn hướng dẫn tự đổi hồ sơ, trái quyết định gác cơ chế xoay tài khoản | Áp dụng [chốt hạn mức](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) trước khi mở, nối hoặc thử lại | Đối chiếu lượt mở mới và nối phiên với các ca cùng nguồn, 5 giờ và 7 ngày lệch nhau, thiếu số đo, và 429 trước hoặc sau mốc hồi. Kiểm kết quả gọi hay chờ trong hồ sơ điều phối |
| 2026-12-02 / Antigravity (`OL-2026-12-02-A05`) | Dropdown `Orchestrator Model` hiển thị toàn `"undefined"` dù bộ test Playwright đã PASS | `workspace_view.js` (`modelChoices`) đọc `model.label` trong khi `provider_capability_discovery.mjs` trả `displayName`; test Playwright chỉ kiểm `option.value`, không kiểm `option.textContent` hiển thị cho người dùng | Đồng bộ hợp đồng trường hiển thị (`label` + `displayName` + fallback `id`) và bắt buộc mọi test Playwright cho `<select>` kiểm cả `value` lẫn `textContent` (khác rỗng, không chứa `undefined`/`null`/`NaN`/`[object Object]`) | Chạy `node --test Tools/AgentHarness/test/test_phase2_global_pool_and_playwright_ui.mjs` kiểm `renderedModelLabels` trên DOM thật |
| 2026-12-02 / Antigravity (`OL-2026-12-02-A05`) | Bấm nút `↑ / ↓` đổi thứ tự ưu tiên tài khoản nhưng trên giao diện không thấy thay đổi khi mỗi hãng chỉ có 1 thẻ | Panel gom thẻ theo nhóm hãng cố định trong khi nút `↑ / ↓` đổi thứ tự toàn cục (`allProfiles`), thẻ chưa hiển thị số thứ hạng (`Ưu tiên #N`), và Playwright chưa bấm thật nút `↑ / ↓` | Mọi thao tác đổi thứ tự phải có chỉ báo trực quan ngay trên thẻ (badge `Ưu tiên #N`), bấm chuột thật trong Playwright và có `>= 2` mục cùng nhóm trong kịch bản UAT | Chạy `node --test Tools/AgentHarness/test/test_phase2_global_pool_and_playwright_ui.mjs` bấm `profile-move-down-*` và xác nhận `profile-priority-rank-*` đổi `Ưu tiên #1 <-> #2` |
| 2026-12-02 / Antigravity (`OL-2026-12-02-A05`) | Lệnh PowerShell trong Hướng dẫn UAT Phase 2 trả `404` (`/api/approvals/cross-provider/request`), `400` (`/api/remediation/ledger` thiếu `taskId`) và khóa `PROHIBITED` đè lên chính hồ sơ đang kiểm UI (`uat-codex-biz`) | Viết lệnh hướng dẫn UAT theo trí nhớ mà không chạy kiểm chứng trực tiếp trên `createHarnessServer`, và dùng chung `profileId` giữa ca kiểm UI bình thường với ca phá hủy (`PROHIBITED`) | Bắt buộc chạy smoke test trực tiếp 100% lệnh HTTP/CLI trong mọi tệp `docs/owner_review/*-huong-dan-nghiem-thu-*.md` trên server cục bộ tạm trước khi bàn giao, và tách riêng dữ liệu/hồ sơ cho ca phá hủy | Chạy script gọi đúng các route/payload trong hướng dẫn UAT trên `createHarnessServer` cổng `0` và đối chiếu khớp 100% mã HTTP (`201`/`403`/`400`/`200`) với tiêu chí PASS ghi trong tài liệu |
| 2026-12-02 / Antigravity (`OL-2026-12-02-A07`) | Lệnh kiểm SQLite trong Hướng dẫn UAT Phase 2 (`B.1 #1`) in `SQLite user_version = 0` và tạo thêm tệp rỗng `harness.db` | Ghi nhầm tên tệp `harness.db` thay vì `harness_state.db` và mở `DatabaseSync` không có `{ readOnly: true }`; lượt smoke test trước chỉ chạy các lệnh HTTP mà bỏ qua đoạn lệnh `node -e` đọc DB | Mọi lệnh đọc kiểm tra SQLite trong tài liệu UAT/handoff bắt buộc dùng `{ readOnly: true }` (fail-fast `SQLITE_CANTOPEN` nếu sai tên tệp, không âm thầm tạo tệp rỗng `user_version = 0`), và smoke test trước bàn giao phải chạy cả các đoạn lệnh đọc DB/CLI chứ không chỉ route HTTP | Chạy `node -e "import('node:sqlite').then(({DatabaseSync})=>{const d=new DatabaseSync(dbPath,{readOnly:true}); ...})"` xác nhận đúng `user_version` thực trên `harness_state.db` |

## Part 3 — Cập nhật sổ

- Thêm dòng mới ở cuối bảng, không sửa dòng cũ. Dòng hóa ra sai thì thêm dòng mới ghi `SUPERSEDED: <dòng nào>, lý do`.
- Cột "Cách kiểm" phải là thứ chạy hoặc quan sát được (lệnh, check validator, bước kiểm runtime), không phải "cẩn thận hơn".
- MAINTAINER chuẩn hóa câu chữ khi review, không đổi nghĩa.
