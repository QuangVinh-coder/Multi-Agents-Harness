# Plan cập nhật phân vai và quy trình xử lý xung đột

> **TRẠNG THÁI: ACTIVE** — X30 mở riêng làn nền X29-A. Các làn X28 khác tiếp tục chuẩn bị. Đợt nghiệm thu tổng thể theo X24 — cập nhật 2026-12-01

## Mục tiêu và phạm vi

Phần triển khai trình duyệt theo X25 chỉ gồm hai làn sửa Harness. Các mục phân vai, báo xung đột và bảo trì còn lại là bối cảnh cho phần việc này. X23 đã chuẩn hóa luật và skill tương ứng. Áp dụng cho ticket mới. Cách áp dụng cho ticket đang mở theo phương án tương thích ở Gate 4. Plan này dùng trực tiếp mã, luật, hồ sơ và quyết định hiện hành, có thể chạy trước đồ thị kiến trúc. Theo [X24](../owner-log/2026-12.md#ol-2026-12-01-x24--đưa-quy-trình-phân-vai-vào-luồng-chạy-và-kiểm-nghiệm-thu-ở-đợt-riêng), triển khai thay đổi trong luồng thật. Đợt nghiệm thu tổng thể trên đúng gói thực hiện theo [Plan kiểm lại](2026-12-01-plan-harness-acceptance-retest.md).

### Gate 0 — Căn cứ

| Nguồn | Hiện trạng cần đối chiếu |
|---|---|
| [AGENTS.md](../../AGENTS.md), [Company workflow](../../.agents/rules/company-workflow.md) | Đã có điều khoản rà xung đột và hai lượt Researcher. Cần đối chiếu luật, skill, cấu hình và điểm cấp quyền thực thi, kể cả yêu cầu còn lặp hoặc dẫn sai. |
| [Luật và skill bảo trì](../../.agents/rules/documentation-cleanup.md) | Đã có vai Maintainer. Cần chốt đầu vào, quyền ghi theo từng loại hồ sơ, đường trình Owner và bước kiểm nội dung sót. |
| [Quản trị Control Plane](../../.agents/rules/control-plane-governance.md), [cấu hình model](../../.agents/config/model-policy.json), [bộ máy cấp grant](../../Tools/AgentHarness/src/models/harness_engine.mjs) | Luật dùng Live Usage trong nhóm đủ điều kiện. Đường cấp grant cũ còn có nhánh từ chối theo tỷ lệ 70/30. X23 đã chuyển hướng dẫn chọn model sang cấu hình hiện hành và quyền đã cấp cho ticket. |
| [Sổ Owner tháng 11](../owner-log/2026-11.md), [sổ Owner tháng 12](../owner-log/2026-12.md) | Đối chiếu X32, X45, X48, X51, X53 ngày 30/11 và X02, X03, X15 ngày 01/12 về vai trò, xung đột, Track, vòng sửa và phạm vi công việc. |

[Khảo sát X24](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x24-current-state.md) ghi hai lỗi và đây là bản chốt phạm vi theo X25. [Căn cứ C51](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x25-source-scope.md#evidence-basis-c51) đối chiếu mã, kiến trúc, trạng thái, sổ lỗi, rủi ro và quyết định Owner. [Yêu cầu X25](../owner-log/2026-12.md#ol-2026-12-01-x25--hoàn-tất-gate-7-và-trình-duyệt-hai-lát-sửa-harness) chốt thứ tự rà, trình duyệt, rồi mới sửa mã.

### Files read in full (C80)

Danh sách [25 tệp đọc trọn và SHA-256](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x25-source-scope.md#files-read-in-full-c80) gồm nguồn được sửa, điểm vào, thành phần dùng chung, dữ liệu và ca hồi quy trực tiếp của hai làn.

#### Bằng chứng nguồn cho lát grant cũ

Dùng quyết định [X47 về bỏ tỷ lệ 70/30](../owner-log/2026-11.md#ol-2026-11-30-x47--rút-gọn-đoạn-phân-vai-và-làm-rõ-researcher-pha-1-gate-7) và CPG-02. Luồng vào từ `server.mjs` qua controller HTTP rồi đến `approveGrant`. Khi các slot hợp lệ, API hiện còn chặn trước ghi DB. Khi sửa, giữ xác minh slot trong giao dịch, log audit, kết quả trả về và dữ liệu đọc lại từ `/api/state`.

| Tệp dự kiến sửa đã đọc trọn | SHA-256 của cây làm việc trước sửa |
|---|---|
| `Tools/AgentHarness/src/models/harness_engine.mjs` | `9de5eb10ec300a1d81f32c393621449a6fa90c2a0426e62b6f776872b97f3d1b` |
| `Tools/AgentHarness/test/test_harness_end_to_end.mjs` | `4af3026867f2d7afda42c34385225845276e1715879505e362d18841dd2dcf7f` |

Đã đọc thêm controller, DB, phụ thuộc khởi tạo fixture và các consumer dùng grant mới nhất theo task. Giữ định dạng audit, phản hồi và cách chọn hàng mới nhất đã có. Hai tệp dự kiến sửa đang nằm trong cây làm việc, chưa có trong HEAD. Lấy bản đối chiếu RED từ byte thực tế trong cây này và lưu mã băm cả phụ thuộc cần chạy.

### Gate 1–3 — Phân vai và luồng xử lý

| Vai | Công việc và hồ sơ chịu trách nhiệm |
|---|---|
| **Owner** | Quyết nghiệp vụ, kiến trúc, đánh đổi, quyền thực thi theo cổng hiện hành và nghiệm thu. Khi có xung đột, chốt phần nào áp dụng và phạm vi thay đổi. |
| **Orchestrator** | Tiếp nhận, giao việc, chuyển bằng chứng và câu hỏi giữa các vai, báo Owner, theo dõi quyền ghi và cập nhật STATUS/handoff. Giữ phần xung đột ở trạng thái chờ. |
| **Researcher** | Lượt đầu rà toàn bộ mã và luồng nghiệp vụ của Harness, gồm logic, phụ thuộc, dữ liệu, giao diện, luật, skill, tài liệu và Plan đang soạn, đang chạy hoặc đã nghiệm thu. Sau khi đọc nguồn dự án, luôn tra GitHub và Internet. Lượt hai đọc bản Plan do Planner soạn, luôn tra lại GitHub và Internet, rồi báo kết quả độc lập về Orchestrator. |
| **Planner** | Nhận kết quả khảo sát đã được chuyển giao sau khi xử lý câu hỏi mở, viết Plan và tiêu chí. Xác minh phát hiện Gate 7 và cập nhật Plan trước khi trình duyệt. |
| **Maintainer** | Bảo trì luật, skill, danh mục và tài liệu `docs/` trong phần được giao. Đồng bộ kiến trúc và ba tệp đồ thị nếu chúng đã được triển khai. Sửa dẫn chiếu và nội dung lỗi thời khi có nguồn hiện hành rõ, rà mọi chỗ dẫn lại và kiểm trên đường nạp thật. Khi có thay đổi nghiệp vụ, quyền hoặc bước duyệt, gửi Orchestrator trình Owner. |
| **Executor, QA và CTO** | Executor chịu trách nhiệm mã, test và tài liệu tính năng trong phạm vi giao. QA ghi đúng bằng chứng và tiêu chí đạt hoặc thiếu. CTO chấm đúng revision và ký trong thẩm quyền. Người đã tham gia viết bản sửa chuyển giao phần ký của bản đó cho người độc lập. |

1. **Khảo sát.** Orchestrator giao yêu cầu và bối cảnh kiến trúc. Researcher kiểm luồng từ UI hoặc CLI đến dữ liệu, lock, quyền, dịch vụ và phụ thuộc. Đối chiếu các tài liệu và Plan liên quan, kể cả mốc đã nghiệm thu còn mô tả hành vi đang dùng. Ghi phạm vi và điểm chưa xác minh.
2. **Báo xung đột.** Mỗi mục ghi nội dung cũ, yêu cầu mới, loại xung đột, nguyên nhân, bằng chứng tái hiện hoặc dẫn nguồn, phần bị ảnh hưởng, mức độ nghiêm trọng và phương án kèm đánh đổi. Nêu rõ tác động là sai tài liệu, cản luồng chính, đổi quyền hay đe dọa dữ liệu. Ví dụ, bộ chọn cho dùng model nhưng máy chủ từ chối vì quy tắc cũ là xung đột giữa giao diện, máy chủ và nghiệp vụ phân vai.
3. **Chờ và áp dụng quyết định.** Orchestrator trình Owner, tạm giữ phần mâu thuẫn và tiếp tục phần độc lập đã có quyền. Sau khi Owner chốt, Planner sửa Plan/tiêu chí, Maintainer đồng bộ luật/skill/tài liệu, Executor sửa luồng chạy theo quyền đã cấp, QA kiểm cả ca cũ bị ảnh hưởng và điều kiện mới.
4. **Bảo trì sau lỗi.** Khi có lỗi đã tái hiện và đã sửa, Maintainer xác định quy tắc có thể dùng lại và ca kiểm ngăn tái diễn. Cập nhật luật và skill hiện có nếu cùng phạm vi. Nếu cần cặp rule/skill mới cho một trách nhiệm riêng, nêu lý do, phạm vi, nguồn và cách kiểm trước khi tạo. Lỗi dẫn chiếu được xử lý cùng lượt với rà chỗ trùng, tên cũ và hướng dẫn không còn hiệu lực.

**Phân vai theo công việc.** Xác định năng lực theo loại việc trước, rồi xét Live Usage trong nhóm đủ điều kiện. Việc đổi tài khoản cùng hãng phụ thuộc quyền và điều kiện hãng. Nhánh xoay tài khoản đã gác theo X23 và chưa nằm trong phần mở sửa theo X24. Vai cao hơn dùng model mạnh hơn, hoặc cùng model với effort cao hơn 1–2 nấc, dựa trên thang năng lực và effort thực sự được provider hỗ trợ. Nếu chưa có căn cứ so hai model hoặc không còn hồ sơ đủ điều kiện, giữ rõ trạng thái chờ và trình lựa chọn theo quyền hiện hành. Xác nhận chuyển hãng nằm ở luồng sản phẩm có cổng duyệt, gồm thao tác từ điện thoại theo Plan đang áp dụng. Bản nháp chưa xác định bảng xếp hạng chéo hãng.

**Vòng sửa sau QA.** Theo X03, theo dõi tối đa năm hướng thực sự khác nhau theo từng finding, từ lúc QA báo lỗi trên bản Executor bàn giao. Company vẫn khóa cấp lượt thường sau hai `QA_FAIL` liên tiếp. Lệnh phân xử còn có nhánh ba `QA_FAIL` tổng. Quy trình năm hướng thử của M4 sau tích hợp đếm riêng. Giữ ngưỡng và quyền hiện hành trong các lát cấp grant và cổng AC. Khảo sát cách lưu finding và mở lượt sau phân xử trước khi đề nghị đổi quyền hoặc ngưỡng.

### Gate 4 — Phạm vi ghi dự kiến và tình huống biên

Track 2 vì chạm quyền và nhiều điểm vào. Bao phủ quyền, grant và độc lập QA/CTO ở `TIER_C`, luồng bàn giao và xung đột ở `TIER_B`.

- **Luật và skill.** Dùng các cập nhật X23 làm căn cứ. Các tệp luật và skill nằm ngoài quyền ghi của hai làn X25.
- **Làn cấp grant cũ.** Chỉ đề xuất ghi `Tools/AgentHarness/src/models/harness_engine.mjs` và `Tools/AgentHarness/test/test_harness_end_to_end.mjs`. Gỡ nhánh từ chối 70/30 tại `/api/grants/approve` sau bước kiểm từng slot. Giữ kiểm quyền, hãng, model và định dạng API. Các trường thống kê tỷ lệ cũ còn được trả để caller hiện hành đọc được.
- **Làn cổng AC Company.** Phạm vi ghi gồm đúng năm tệp dưới đây. Cổng CLI và bridge dùng chung phần kiểm dữ liệu để cả hai bên đọc cùng hợp đồng.
  - `.agents/skills/agent-orchestrate/scripts/company_merge.mjs`
  - `Tools/AgentHarness/src/core/company_acceptance_contract.mjs` (mới)
  - `Tools/AgentHarness/src/core/integration_receipt_bridge.mjs`
  - `Tools/AgentHarness/test/test_company_acceptance.mjs` (mới)
  - `Tools/AgentHarness/test/test_browser_interface.mjs` (cập nhật fixture Diff Portable và Hoàn tác trong Ca 21b)
- **Đường định tuyến hiện hành.** `manage_virtual_branch.mjs` đã chuyển lệnh Company qua cùng khóa ghi. `assignment_grant.mjs` giữ cấu trúc cấp lượt. Hai tệp này là nguồn đọc. API verdict và integrate của M2 trả `ERR_PHYSICAL_LANE_REQUIRES_BRIDGE` cho lane đã dispatch vật lý. Ca hồi quy giữ chốt đó. Đường M2 dùng lane mô phỏng nằm ngoài thay đổi của làn Company.
- **Công việc điều phối theo luật hiện hành.** Dùng `SCOPE_CONFLICT` cho phạm vi worker đã khai báo. Researcher báo Orchestrator để trình Owner trong Pha 1. Phân xử sau QA, chuyển hãng và cấp lượt theo finding thuộc phạm vi theo dõi riêng.
- **Làn tài liệu và bàn giao.** Đồng bộ chỉ dẫn hiện hành, danh mục, hồ sơ bàn giao và kiến trúc theo quyền. Giữ nguyên lời Owner và bằng chứng đã ký. Phạm vi ghi kết thúc ở đích cần thay đổi của Plan này.

| Tình huống | Kết quả mong đợi |
|---|---|
| Luật trỏ tới tệp đã đổi tên, căn cứ đích rõ | Maintainer sửa toàn bộ dẫn chiếu đang dùng và kiểm lại đường nạp. |
| Luật cũ và yêu cầu mới làm thay đổi quyền hoặc nghiệp vụ | Có báo cáo xung đột; phần bị ảnh hưởng chờ quyết định Owner. |
| QA chuyển sang tham gia sửa bằng tài khoản cùng hãng | Cho phép xoay vai. Một người đủ điều kiện ngoài danh sách tác giả kiểm lại đúng ứng viên mới. |
| Hai tài khoản hợp lệ khác nhau về usage, cùng đáp ứng điều kiện vai | Áp dụng lựa chọn theo cấu hình và usage đã xác minh. Thiếu số đo không tự coi là còn hoặc hết quota. |
| Finding đạt ở lần 2 hoặc vẫn lỗi sau lần 5 | Đóng ở lần đạt. Nếu cả năm thất bại, không cấp lần 6 và báo Owner đủ bằng chứng. |

#### Hợp đồng dữ liệu của cổng Company

- **Nguồn phê duyệt.** Company grant có thêm `acceptanceContract` v1 và mã duyệt. Dữ liệu bất biến gồm hash gốc dự án vật lý, task, nhánh, ID Assignment Grant, `tableSha256` đã cấp cho Pha 2 và bản chiếu slot ổn định gồm slot ID, vai, hãng, model, effort và trần lượt, cùng hash bản Plan, mốc, chế độ `BOUND` hoặc `CLI_LEGACY`, phạm vi tệp, vai ký và danh sách AC bắt buộc kèm các loại bằng chứng cần có. Chốt đường dẫn và mã theo danh tính hiện có. Chuẩn hóa khoá và thứ tự tập hợp trước khi tính SHA-256 trên JSON UTF-8. Từ chối trường thừa, mã trùng, hợp đồng rỗng và trường sai kiểu. Dùng trình đọc đầu vào an toàn của Company.
- **Xác minh grant.** `company-init` đọc Assignment Grant theo task từ thư mục điều phối cố định của dự án. Đối chiếu phase, task, grant ID, `tableSha256` và mã Owner duyệt. So khớp bản chiếu slot ổn định với tệp grant đang nạp và nối từng tác giả, QA, CTO theo miền với slot đúng vai trong hợp đồng. Bộ đếm lượt đã dùng được phép đổi. Thay bảng hoặc thay quyền làm lệch đối chiếu, kể cả khi tái dùng grant ID. Trước khi trình duyệt cho một lane, chuẩn bị `grantId` tường minh và bảng slot đã chuẩn hóa với bộ đếm ban đầu 0 để tính `tableSha256` theo đúng định dạng issuer, cùng digest hợp đồng. Sau khi có mã Owner duyệt, Orchestrator cấp grant và đối chiếu hai giá trị đã duyệt trước khi init. Mã Owner duyệt nằm ngoài nội dung băm hợp đồng và được kiểm riêng để tránh phụ thuộc vòng. Đọc đúng mục Owner loại `APPROVAL` trong sổ tại gốc điều phối tin cậy. Mục phê duyệt tích cực phải có metadata do Orchestrator ghi ở dòng `Đã ghi vào`, với phạm vi đầy đủ dạng `COMPANY_AC_APPROVED_V1 <task> <branch> <plan-sha256> <contract-sha256>`. Orchestrator chỉ ghi metadata này khi lời Owner duyệt đúng hợp đồng. Tách mục theo tiêu đề chính xác, phân biệt lời trích và metadata. Kiểm dữ liệu đã băm khớp vai ký và phạm vi thực tế. Các mã X24–X25 là yêu cầu, chưa cấp quyền này.
- **Báo cáo đạt.** Các lời gọi ký đạt dùng tệp JSON v1 qua tham số evidence hiện có. Nội dung gồm mốc, hash hợp đồng, Company revision, revision vật lý khi có binding, và các dòng AC tương ứng. Mỗi dòng `PASS` chứa loại bằng chứng theo hợp đồng, định danh người quan sát, thao tác, kết quả cuối, tên tệp bằng chứng và SHA-256. Tên tệp là một basename nằm cạnh báo cáo do Orchestrator giữ ngoài vùng worker. Đọc qua đường đọc độc lập hiện hành, đối chiếu byte với SHA-256, chụp vào thư mục evidence của Company theo SHA và lưu tham chiếu trong verdict. Khi tích hợp, đọc lại đúng bản chụp để đối chiếu. Bằng chứng trên gói dùng đúng hash gói đã khóa. Phân biệt ca giả lập, headless loopback, giao diện chạy với hãng hoặc hệ điều hành thật và Owner quan sát. Khi hợp đồng yêu cầu Owner thao tác, cần `ownerObservationOlId` trỏ tới mục `RUNTIME_FEEDBACK` tại sổ tin cậy, với metadata `COMPANY_AC_OWNER_OBSERVED_V1 <AC> <mốc> <SHA-revision-hoặc-gói> <SHA-bằng-chứng>` do Orchestrator ghi khi Owner xác nhận thao tác và kết quả. Chỉ tên Owner hoặc nhãn tự khai thì không đủ. Cổng xác minh danh tính và byte, còn reviewer độc lập xác nhận điều đã thực sự quan sát. Giữ báo cáo chữ hiện có cho FAIL, REJECT và các đường phân xử không kết luận đạt.
- **Điểm chặn.** Kiểm ở `company-qa PASS`, `company-cto APPROVE`, `company-arbitrate ARBITRATED_PASS` và kiểm lại từ verdict snapshot trước ghi Main. Chặn thiếu hợp đồng, thiếu dòng, trùng AC, AC bắt buộc `FAIL` hoặc `CHƯA KIỂM`, sai người, revision, mốc, loại bằng chứng hoặc hash. Trả nguyên nhân `ERR_COMPANY_ACCEPTANCE_PENDING` hoặc lỗi dữ liệu tương ứng và các mã chưa đủ. Dữ liệu đã kiểm gồm đúng nhóm vai ký. Với báo cáo JSON dùng trong phân xử, chạy phép dò lỗi chặn trên nội dung báo cáo đã giải mã, giữ điều kiện cấm waiver TIER_C. `company-pre-cto-check` báo phần này riêng để CTO vẫn nhận hồ sơ FAIL. Giữ thẩm quyền phân xử hiện hành. Biên nhận bridge vẫn yêu cầu QA PASS.
- **Ghi Main và bridge.** Làn `BOUND` chỉ được ký đạt và tích hợp khi binding đã khớp, gồm Company revision và revision vật lý. Thiếu binding giữ chờ. Làn `CLI_LEGACY` dùng đường Company legacy đã duyệt. Mode do Owner chốt theo điểm vào, nằm trong digest và giữ trong registry. Chặn bridge gắn lane `CLI_LEGACY` vào luồng vật lý. Chặn mọi cố hạ `BOUND` bằng đổi grant, bỏ binding hoặc đưa lane vào API mô phỏng. Hai đường lưu digest bằng chứng hợp lệ cùng intent và biên nhận theo đúng revision, dưới khóa hiện hành. Khi nhận biên nhận vật lý mới qua binding production version 1, bridge kiểm cùng hợp đồng và digest tại nguồn tin cậy trước đổi DB. Giữ đường kiểm tương thích của bộ test dùng `persistCompanyBinding: false`, binding version 0 và hàm đọc biên nhận được fixture truyền trực tiếp trong Node. HTTP không nhận cờ hoặc hàm để mở đường đó. Replay biên nhận đã ghi vẫn dùng kiểm hash, byte và journal hiện hành. Mỗi lần triển khai dùng CLI và bridge từ cùng bản đóng gói.

#### Trạng thái làn cũ và tiêu chí theo mốc

| Trạng thái hoặc mốc | Quyết định áp dụng |
|---|---|
| Hồ sơ đã có biên nhận | Giữ nguyên lịch sử. Replay đúng revision trả kết quả cũ. Biên nhận `OWNER_DIRECT_OVERRIDE` phản ánh việc can thiệp Main, kết quả nghiệm thu AC dùng bằng chứng riêng. |
| Biên nhận cũ chỉ có ở CLI, bridge chưa ghi DB | Giữ byte Main và biên nhận CLI. Yêu cầu đối soát với Owner để xác nhận lịch sử, giữ chờ thay vì ghi một quyết định đạt mới vào DB. Khi DB đã ghi biên nhận cũ thì replay tiếp tục đối chiếu hash, byte và journal như trước. |
| Làn v1 mở, chưa có intent | Có thể ghi FAIL và đọc trạng thái. Dùng lệnh `company-bind-acceptance <branch> <grant.json>` dưới khóa ghi để gắn hợp đồng đã duyệt đúng một lần. Giữ vai, phạm vi và lịch sử tác giả. Ký đạt mới phải dùng báo cáo theo hợp đồng trên revision hiện tại. |
| Intent cũ chưa hoàn tất và chưa có bằng chứng AC đã khóa | Dừng tự ghi tiếp. Giữ nguyên journal, vùng stage và bản dự phòng. Đưa vào đối soát do Owner điều phối. WAL guarded apply còn dở hiện có thể chặn cả đường Hoàn tác, nên chỉ báo trạng thái và bảo toàn dữ liệu ở lượt này. Gắn hợp đồng khi hồ sơ đã trở về trạng thái không còn intent và có căn cứ cho phép. Ca hồi quy xác nhận lệnh thường giữ nguyên byte Main và hồ sơ. |
| Intent mới đã bắt đầu với digest AC hợp lệ | Retry đối chiếu cùng digest, revision và manifest. Bound intent chưa có WAL chỉ chạy lại cùng run ID khi baseline còn nguyên. WAL đã hoàn tất chỉ được xác nhận sau khi manifest và byte đã áp dụng khớp. WAL còn dở hoặc bằng chứng sai giữ nguyên dữ liệu để đối soát. Replay đúng biên nhận đã hoàn tất dùng kết quả cũ. |
| Tích hợp hai làn của X25 | Làn grant bắt buộc `ROLE-03A`. Làn cổng Company bắt buộc `ROLE-06`. Bằng chứng kỹ thuật chạy ở đúng ứng viên và dữ liệu thử. |
| Mốc của M4 và nghiệm thu trên gói | `AC-M4-17` giữ phạm vi 2A+2B, gồm luồng đăng nhập hãng và nhận đúng hồ sơ. `AC-M4-08` giữ mốc `FINAL_RELEASE`. Dùng tình huống 2B làm mẫu ca thiếu bằng chứng. Việc nghiệm thu gói thực tế và các AC khác của M4 theo Plan kiểm lại, giữ đúng mốc do Owner đã duyệt. |

Khảo sát X25 đếm 29 hồ sơ Company đã có biên nhận, chưa thấy làn cũ mở hoặc intent dở cần áp dụng ngay trong checkout đang kiểm. Làn cũ và phục hồi dùng dữ liệu thử để kiểm hồi quy.

### Gate 5 — Tiêu chí nghiệm thu

Hai làn X25 dùng `ROLE-03A` và `ROLE-06` làm điều kiện tích hợp kỹ thuật. Các mục còn lại ghi tiêu chí của Plan phân vai rộng hơn, nằm ngoài phạm vi mở sửa mã X25.

| Mã | Điều kiện đạt |
|---|---|
| `ROLE-01` | Một ca minh họa đủ hai lượt Researcher với bằng chứng nguồn nội bộ, GitHub và Internet, Plan do Planner soạn, Orchestrator điều phối đúng vai và có báo cáo Gate 7. |
| `ROLE-02` | Thử một yêu cầu xung đột đã biết. Báo cáo đủ trường, chỉ phần xung đột giữ chờ và không có lượt sửa được cấp trên phần đó trước quyết định Owner. |
| `ROLE-03` | Kiểm độc lập cấu hình theo chính sách hiện hành. Ca vai cao hơn, cùng model khác effort và đổi người ký theo lineage có bằng chứng. |
| `ROLE-03A` | Lát grant cũ đạt độc lập khi cùng một payload hợp lệ qua `/api/grants/approve` đổi từ lỗi 70/30 thành thành công. Đọc lại đúng grant và từng slot. Giữ các ca chặn sai hãng hoặc model, idempotency và miền CTO. Payload bị từ chối cũng phải được kiểm để xác nhận không tạo grant. |
| `ROLE-04` | Kiểm hai ví dụ Maintainer gồm dẫn chiếu hỏng và thay đổi có tác động nghiệp vụ. Luật, skill, danh mục, tài liệu và điểm nạp cùng phản ánh quyết định. |
| `ROLE-05` | Hồ sơ và ca kiểm phân biệt số vòng QA trượt, số hướng sửa của từng finding và số hướng kiểm lại sau tích hợp của M4. Kiểm quyền dừng, phân xử và cấp lại lượt theo đúng phạm vi. Ca chuyển hãng có bằng chứng điện thoại thuộc mốc và quyền tương ứng khi mở lại nhánh đã gác. |
| `ROLE-06` | Cổng từ chối ký đạt và giữ mốc chờ khi chữ ký đúng nhưng một AC bắt buộc thiếu bằng chứng kiểu 2B. Kiểm cả trước lần ghi Main đầu tiên, qua hai đường tích hợp. Kiểm ma trận đủ AC và đúng revision đi qua, chứng cứ sai hoặc cũ bị chặn, retry giữ biên nhận đã hoàn tất và đường ghi FAIL còn dùng được. Ca đầy đủ trên gói phát hành chuyển sang `RETEST-04`. |

**Kiểm kỹ thuật dự kiến cho cổng Company.** Dùng thư mục dự án, grant, sổ Owner, registry, DB và dữ liệu thử tách biệt. Ca RED dùng CLI trước sửa và cùng kịch bản 2B giả lập với đúng revision, người ký độc lập, chữ ký hợp lệ và một AC bắt buộc thiếu bằng chứng. Ca GREEN giữ byte Main không đổi cho cả `BOUND` lẫn `CLI_LEGACY` và giữ trạng thái chờ. Ca đủ bằng chứng đúng loại đi qua được. Fixture đạt của `ROLE-06` dùng hợp đồng cho phép `FIXTURE` và byte tệp kiểm có thật trong dự án thử. Ca kiểu 2B yêu cầu `PROVIDER_UI_REAL`, dùng dạng thiếu bằng chứng hoặc chỉ có `FIXTURE` để chứng minh cả hai đều bị giữ chờ. Ca Owner-only dùng mục phản hồi giả lập và kiểm thiếu hoặc sai phạm vi của mục đó. Kiểm sai quyền, trùng hoặc thiếu AC, giả lập thay cho bằng chứng thật, sai revision hoặc gói, binding thiếu, báo cáo bị đổi sau ký, phân xử, hồ sơ v1, intent dở, biên nhận chỉ có ở CLI và replay khi cả hai bên đã ghi. Với lane vật lý, kiểm bridge từ chối biên nhận mới không đạt hợp đồng. Giữ đường ghi lỗi, kiểm hash, journal, lineage và chốt không ghi chồng của bản trước.

Bộ ca mới chạy bằng `node --test Tools/AgentHarness/test/test_company_acceptance.mjs`. Cập nhật ca `Ca 21b · Diff Portable và Hoàn tác giữ tệp Owner vừa sửa` để bản CLI được chép từ đúng nguồn ứng viên dùng đóng Portable. Đối chiếu hash CLI, bridge và nguồn fixture trước khi tính kết quả. Giữ ca Merkle dependency injection version 0 theo hành vi cũ. Ca fixture CLI và bridge từ nguồn đóng gói phải chứng minh biên nhận bound mới thiếu bằng chứng bị từ chối. Chạy ca cha `^Ca 20b · Kiểm DOM thật của Agent Harness qua CDP native` trong `test_browser_interface.mjs` bằng headless qua loopback. Chạy các ca Công ty có prefix `^Company writer lock`, `^Merkle · trusted Company evidence`, `^F-09 · Owner HTTP verdict labels` và `^M4.1 R-04 · guarded integration journals` trong `test_orchestration.mjs`. Ca kiểm UI, hãng và Windows thật của gói phát hành là một đợt riêng. Chưa chạy test ở Pha 1.

### Gate 6 — Bảng phân công trình duyệt

Dùng preset `all-codex` làm cấu hình đề xuất cho hai làn. Tra đường nạp, tài khoản đủ điều kiện, quota và Fast theo CPG-02 khi giao chính thức. TESTER và CTO dùng slot độc lập với tác giả, giữ đúng `authorLineage` cả khi đổi phiên. Bảng này xin duyệt vai, phạm vi và model, quyền theo hồ sơ được cấp sau quyết định Owner.

| Phân công | Trách nhiệm | Provider · model · effort |
|---|---|---|
| Orchestrator | Giữ khóa ghi, đối chiếu grant, nhận QA/CTO và cập nhật hồ sơ | Codex · `gpt-6.2-astra` · medium |
| Lead Company và Lead Harness | Đồng ký hợp đồng AC, bridge và API grant trước khi Executor mở sửa | Codex · `gpt-6.2-sol` · xhigh |
| Executor cổng Company | Năm tệp của cổng và ca hồi quy, phạm vi `ROLE-06` | Codex · `gpt-6.2-sol` · high |
| Executor grant cũ | Hai tệp API và ca cấp grant cũ, phạm vi `ROLE-03A` | Codex · `gpt-6.2-sol` · high |
| TESTER độc lập theo làn | Kiểm đúng ứng viên, xác nhận bằng chứng và báo điều còn mở | Codex · `gpt-6.2-sol` · high |
| CTO độc lập theo mảng | Chốt đúng revision và quyền tích hợp theo từng mốc | Codex · `gpt-6.2-astra` · medium |

Các Lead xác nhận hợp đồng đã rà trước khi giao thực thi. Sau Gate 7, Owner duyệt đúng bản Plan và bảng trên. Chỉ mở code với Plan `ACTIVE`, grant phù hợp và khóa `IN_PROGRESS`. Lưu đúng bản Plan đã được duyệt với hash dùng cấp quyền trước khi đổi nhãn trạng thái. Bản đề xuất giữ quyền phân xử, ngưỡng vòng sửa và việc xoay tài khoản đang gác.

### Gate 7 — Independent Plan Scan

[Báo cáo rà độc lập X25](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x25-gate7.md) ghi SHA-256 của đúng tệp Plan đã rà, kết luận và nguồn tra lại. Phạm vi trình duyệt là hai làn X25 và bảng phân công trong tệp này.

**Kiểm kỹ thuật dự kiến cho lát grant.** Lưu manifest đường dẫn và SHA-256 của nguồn thực chạy RED, gồm thay đổi cục bộ đã có. Tạo snapshot ngoại tuyến ngoài Main, chỉ chép mã và tài nguyên chạy cần thiết. Loại dữ liệu, SQLite, thông tin đăng nhập, symlink và junction của dự án. Dùng dữ liệu thử và cổng riêng. Xác nhận module test, server, controller, engine và DB nạp từ snapshot trên cả RED lẫn GREEN. Lỗi khởi động hoặc nguồn nạp nhầm không tính là RED. Chạy cùng đầu vào hợp lệ trước và sau sửa. Ca trước trả `403 ERR_ALLOCATION_70_30_VIOLATION`. Ca sau trả `200`, đọc lại theo đúng grantId, đủ cả hai slot và trạng thái `GRANT_APPROVED`. Nhóm hồi quy ngoại tuyến dùng bộ lọc `^Ca (?:2|3|7|16) ·` trong `Tools/AgentHarness/test/test_harness_end_to_end.mjs`. Ca 13 và 15 gọi CLI thật, giữ cho đợt kiểm có quyền thực hiện. Pha 1 chỉ khảo sát và soạn. Bằng chứng kỹ thuật theo từng lane phục vụ duyệt tích hợp. Đợt nghiệm thu tổng thể của các Plan có sai sót theo [Plan kiểm lại](2026-12-01-plan-harness-acceptance-retest.md), dùng đúng gói và môi trường của từng AC.

## Plan fix X28 — Đồng bộ cơ chế agent với luật hiện hành

**Trạng thái DRAFT.** X28 mở rộng phạm vi so với X25–X27. Các Gates và bảng phân công phía trên lưu phạm vi hai làn đã được rà trước đây. Bản Gate 7 X25 giữ nguyên trong hồ sơ đã khóa mã băm. Phạm vi mới dùng các nhóm bên dưới và cần rà độc lập lại trước khi mở phần mã mở rộng.

### Gate 0 — Căn cứ và danh mục đối chiếu

Dùng [khảo sát X28](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x28-current-state.md) để đối chiếu quyết định, điểm vào, hành vi đang chạy, chỗ ghi dữ liệu, bên đọc và ca kiểm. Nguồn gồm X45–X48, X51–X53 tháng 11 và X02, X03, X19, X23–X28 tháng 12. Hồ sơ X25 có 25 tệp đã đọc trọn cho hai lát. Bổ sung danh mục C80 theo ứng viên thực tế của từng làn mở rộng. Lấy mã băm từ cây làm việc và phụ thuộc đang chạy.

### Gates 1–3 — Phạm vi theo chức năng và đường chạy

| Làn dự kiến | Thay đổi cần làm | Điểm vào và nguồn phải đọc |
|---|---|---|
| Cấp quyền và bỏ 70/30 xuyên luồng | Bỏ tỷ lệ cũ trong quyết định cấp quyền, gợi ý vai và nháp mới. Đưa API grant trực tiếp, grant động và duyệt grant từ xa qua kiểm quyền nhất quán theo cùng hợp đồng. Rà bên đọc trước khi đổi trường trả về. | `harness_engine.mjs`, controller HTTP, `harness_database.mjs`, `orchestration_runtime.mjs`, `workspace_view.js`, luồng Voice, State/Usage, Windows Grant Check và test E2E. |
| Policy, model và launcher | Dùng policy thực sự đã duyệt cho các vai, thay ghim cứng sai trong trình cấp grant và launcher. Nối preset chọn trên UI với phép kiểm của backend và lệnh chạy worker. Chuyển kiểm tra quyền chung khỏi tên M4-X23, giữ checkpoint và quyền của hồ sơ M4 đang mở. Xác định bản mặc định của Portable và cách nâng cấp an toàn. Khi áp dụng Live Usage, lọc vai, model, effort, grant và fan-out trước khi xếp theo hạn mức đã đo. Giữ ngưỡng 20% của Orchestrator theo CPG-02. X02 áp dụng tăng effort 1–2 nấc khi cùng model, đã chốt quan hệ cấp bậc và hãng hỗ trợ. Nếu chưa có căn cứ so model khác hãng, giữ ca chờ lựa chọn có thẩm quyền. | Model policy repo và Portable, `model_policy.mjs`, `server.mjs`, `package_windows.mjs`, controller/panel chọn vai, `assignment_grant.mjs`, `codex_turn.mjs`, `run_research.mjs` và đường gọi worker. |
| Handoff và quyền Pha 1/Pha 2 | Gắn hai lượt Researcher với cùng ticket và đúng bản Plan, xác nhận nguồn GitHub và Internet ở mỗi lượt. Planner sửa Plan, Orchestrator giao việc và trình Owner. Kiểm quyền thực thi dựa trên Plan, Gate 7, grant và khóa ghi. Tiếp nhận xung đột trước khi có lane qua hồ sơ Pha 1. | CLI grant/launcher/reconcile, nơi lưu kết quả Researcher, runtime chat/dispatch, steering router và worker supervisor. Giữ đường Direct có quyền riêng đã duyệt. |
| Cổng Company dùng chung | Dùng một hợp đồng AC cho QA, CTO, phân xử và mọi điểm tích hợp Company. Rà cả đường CLI, bridge vật lý và API M2 ghi verdict/trạng thái cho lane chưa chạy vật lý. Giữ rào phân tách vật lý và mô phỏng. | Hợp đồng ROLE-06 đã rà, `company_merge.mjs`, bridge, các caller/consumer biên nhận, `harness_engine.mjs` đường verdict/integrate và fixture CLI, HTTP, Portable. |
| Vòng sửa theo finding | Nối verdict QA có thẩm quyền với quyền cấp lượt. Theo dõi hướng sửa thật sự khác nhau theo finding, retry và revision. Phân biệt dừng lượt thường, quyền phân xử và quyền cấp lại. | `company_merge.mjs`, `assignment_grant.mjs`, các caller kiểm/tiêu lượt, nơi lưu finding và test tương ứng. |
| Luật, skill và hồ sơ đang nạp | Maintainer rà và thay đoạn cũ đang hướng dẫn hành vi, gồm quy trình trình bảng phân công, tên lệnh, danh mục và gói đang nạp. Bảo toàn sổ Owner, biên nhận và báo cáo đã ký. | AGENTS, luật Company/Control Plane/Team/CE/RS, skill theo vai, chỉ mục Plan, STATUS, handoff, scanner và nội dung đóng gói đang dùng. |

Hai chỉ dẫn đã xác minh sai trong skill Orchestrator đã được đồng bộ theo luật hiện hành. Trình Owner sau Gate 7 và trước khi chuyển ACTIVE. Hai launcher Codex dùng cặp `--grant-task` và `--grant-slot`. [Skill điều phối](../../.agents/skills/agent-orchestrate/SKILL.md)

Làn cổng Company bắt đầu từ năm tệp đã khảo sát ở X25. Phạm vi dự kiến bổ sung `Tools/AgentHarness/src/models/harness_engine.mjs`, `Tools/AgentHarness/test/test_harness_end_to_end.mjs` và `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` để bao phủ các điểm ghi M2. Hiện API M2 chỉ nhận nhãn verdict và revision. Cần chốt theo hợp đồng: lấy bằng chứng từ hồ sơ Company có thẩm quyền hoặc giữ chờ cho đến khi có đường nộp đủ bằng chứng. Giữ ca chặn HTTP tự ghi verdict cho lane vật lý và dùng ca mới để kiểm M2. Rà controller HTTP nếu cần ánh xạ lý do chờ sang lỗi 409 và rà hàng đợi CTO để nhãn QA cũ ngoài hợp đồng không thành quyền ký. Kiểm đường mở lại, đọc trạng thái và lưu giữ biên nhận. C80 phải xác minh phụ thuộc và dữ liệu trước khi chốt.

Các làn là phạm vi dự kiến, chưa phải `Allowed Files`. Hai làn chạm cùng module được thực hiện tuần tự hoặc chốt lại ranh giới qua hợp đồng liên mảng. Sau khi tích hợp một thay đổi, khóa baseline mới trước khi bàn giao làn kế tiếp. Track 2 do tác động quyền, dữ liệu và nhiều điểm vào. `TIER_C` áp dụng cho cấp quyền, chữ ký và ghi Main/DB.

**Thứ tự áp dụng.** Khóa chính sách chọn vai, nguồn xác minh quyền Owner và hợp đồng AC tối thiểu. Sau đó đưa cổng Company dùng chung vào các điểm CLI, bridge, API Company và Portable. Xác minh đúng gói và đúng cổng đang được nạp trên từng đường ghi. Từ làn tiếp theo, cả CLI lẫn ứng dụng dùng đường chuẩn có cổng mới. Các làn độc lập có thể chuẩn bị đồng thời, còn lượt tích hợp theo thứ tự phụ thuộc.

### Gate 4 — Chuyển đổi và các trường hợp biên

| Điểm vào | Quyền và hành vi cần giữ |
|---|---|
| `plan_only` | Chỉ đọc theo đề bài đã giao. Lưu kết quả có đúng task và vai. |
| `auto_orchestrate` | Khi mới khảo sát, xử lý theo Pha 1. Khi xin thực thi, đối chiếu hai lượt Researcher, Plan của Planner và đúng hash Gate 7. Giữ đường chuyển tiếp vào Company đã chạy đúng quyền. |
| `workspace_write`, HTTP worker và CLI Company | Xác minh mode, pha, quyền thực thi, phạm vi tệp và workspace trước khi khởi chạy và trước khi ghi. Request tự khai phase hoặc bỏ grant phải bị từ chối. |
| Direct Mode | Dùng quyền riêng có căn cứ nhận diện và hợp đồng Direct. Một lời gọi bỏ grant không đủ để được coi là Direct. |

- Làn mới dùng đúng policy và hợp đồng hiện hành. Làn cũ còn mở được rà quyền và đưa sang cùng cơ chế trước khi ký tiếp. Biên nhận đã hoàn tất lưu nguyên để đọc và đối soát. Trạng thái đang tích hợp dở giữ byte và journal để xác nhận trước bước ghi tiếp. Phân biệt biên nhận có cả CLI và DB với biên nhận chỉ có ở CLI. Giữ định danh giao thức `m4-file-v1` khi đọc journal và phục hồi đúng phiên bản. Kiểm journal đã hoàn tất, đang ghi dở và lần retry.
- Chuẩn nhận định AC lấy từ quyết định Owner, đúng mốc và revision hoặc mã băm gói. Loại bằng chứng cần khớp thao tác đã duyệt. Dữ liệu fixture chứng minh phần thực sự chạy, không thể thay bằng chứng người dùng đăng nhập hãng hoặc thao tác hộp thoại thật. Giữ rào an toàn và độc lập `authorLineage` trên mọi đường mới.
- Cổng thay thế đi vào đường chạy chuẩn cho mọi lane thuộc Company. Ở lần đưa cổng mới vào cây chính, chuẩn bị phương án dùng bộ kiểm từ cùng ứng viên đã khóa mã băm, qua khóa ghi và có người kiểm độc lập. Sau khi chuyển xong, cả CLI và ứng dụng dùng hợp đồng mới. Rà phương án lần đầu ở Gate 7 trên phạm vi mới rồi trình Owner. Hồ sơ X27 dùng làm căn cứ khảo sát.
- Cập nhật bản policy mặc định do hệ thống sinh khi có căn cứ nhận diện rõ. Giữ bản cấu hình Owner tự đặt. Rà thật các consumer của trường 70/30 và dữ liệu đã lưu. Nếu cần duy trì trường cũ cho consumer, ghi thời hạn và cách di chuyển trong hợp đồng rồi kiểm không dùng trường đó để quyết định cấp quyền.
- Giữ giới hạn hai QA trượt liên tiếp và dừng ngay khi gặp tradeoff theo luật Company. Ghi tối đa năm hướng khác nhau của từng finding theo X03. Các hướng kiểm M4 sau tích hợp thuộc Plan M4. Sau khi khóa lượt thường, chuyển phân xử. Mở lượt sửa tiếp theo quyền đã ghi. Tiêu chí thiếu bằng chứng giữ chờ và không tăng bộ đếm trượt. Rà riêng nhánh phân xử ba QA trượt tổng và thẩm quyền mở thêm lượt sau khi khóa. Phần thay đổi quyền phải có quyết định rõ. Các làn đã có căn cứ có thể chuẩn bị độc lập.

### Gate 5 — Tiêu chí của phạm vi X28

| Mã | Ca cần đạt trên đúng phiên bản |
|---|---|
| X28-01 | Cùng phân công hợp lệ đi qua HTTP, cấp grant động và đường Owner duyệt từ xa theo quyền áp dụng. Giữ chặn slot sai, thiếu quyền, task nháp hoặc bị thu hồi, đồng thời kiểm idempotency và lưu đúng từng slot. Voice, State/Usage và UI mới không phát lại chính sách đã bỏ. |
| X28-02 | Chọn preset từ UI rồi chạy tới thao tác thực thi đã duyệt. Máy chủ và launcher dùng đúng vai, provider, model và effort của cùng cấu hình. Có ca `all-codex` Researcher và Maintainer trong phạm vi được giao. Thiếu cấu hình hợp lệ báo rõ. Kiểm số đo dưới, bằng và trên ngưỡng, quota đã đo bằng 0 và quota chưa biết. Kiểm cả fan-out và điều kiện effort theo X02. Kiểm Portable mới, Portable đang có chính sách mặc định cũ và bản có override Owner. |
| X28-03 | Đúng hai lượt Researcher có nguồn, Planner chịu trách nhiệm Plan và Gate 7 dùng đúng hash. Thay phạm vi phải rà lại. Thiếu quyền hoặc sai pha bị chặn trước ghi và trước launch. Direct dùng quyền riêng đã duyệt. Xung đột Pha 1 trình Owner mà phần độc lập trong quyền vẫn tiếp tục. |
| X28-04 | Tái hiện lỗi kiểu 2B trên bản gốc. Sau sửa, khi thiếu một AC bắt buộc, chữ ký đúng vẫn không thể chốt trạng thái đạt, ghi Main hay DB tích hợp qua đường Company. Ma trận đúng, đủ bằng chứng và đúng revision đi qua. Kiểm cả dữ liệu cũ, revision thay đổi, biên nhận và phục hồi giữa CLI/DB. Làn đầu sau khi chuyển đổi dùng đường chạy mặc định phải bị chặn khi thiếu bằng chứng. CLI hoặc Portable thuộc bộ được hỗ trợ phải nhận cổng mới hoặc dừng trước phiên ghi. |
| X28-05 | Hai lần QA trượt ở hai vòng thật khóa cấp lượt thường. Lượt thứ ba thiếu quyền bị từ chối. Kiểm mở lại bằng đúng quyết định và retry không tăng lần đếm. AC thiếu bằng chứng không tăng QA_FAIL. Hai finding có lịch sử độc lập. PASS đóng đúng finding. Khi đã có quyền cho các lượt tiếp, hướng thứ năm vẫn lỗi thì dừng để trình Owner và không cấp hướng thứ sáu. |
| X28-06 | Bộ luật và skill thực sự được nạp khớp cấu hình, lệnh và hành vi. Giữ bằng chứng lịch sử. Kiểm lại cả điểm vào từ UI đến kết quả theo X19, phân biệt ghi nhận kỹ thuật và nghiệm thu đúng gói. |

Chạy RED → GREEN trên nguồn đã chụp theo byte. Phân loại lỗi setup riêng. Mỗi ca quyền kiểm cả trạng thái và dữ liệu sau từ chối. Đợt nghiệm thu tổng thể của các Plan có sai sót tiếp tục theo X24. Đổi tài khoản và tích hợp hãng giữ nhánh nghiên cứu X23. Hai nhánh đó không thay cho ca kỹ thuật bắt buộc của X28.

### Gates 6–7 — Điều kiện mở từng làn

Planner bổ sung C80, giao diện dữ liệu, tiêu chí theo đúng mốc, danh sách tệp được phép ghi và bảng phân công cho từng làn. Orchestrator giao Researcher độc lập đối chiếu bản đã khóa và tra lại GitHub, Internet. Trình đúng phần đủ điều kiện cùng các lựa chọn cần Owner chốt. Chỉ mở thực thi khi có Gate 7 đúng phạm vi, quyền đã cấp và khóa ghi. X26 duyệt `all-codex` cho phạm vi trước, dùng làm căn cứ đề xuất cấu hình đợt này. Gate 7 X25 không cấp quyền thực thi cho phần mở rộng X28.

### Làn X29-A — Policy và quyền chỉ đọc của Researcher Codex

**ACTIVE theo X30.** Owner đã duyệt đúng bản Gate 7. Bản Plan nguyên byte lưu tại `agents/branches/.control/x29-a/plan-approved.md`. Làn đầu của nền cấp quyền chỉ xử lý điểm vào CLI cho Researcher Company Pha 1 dùng preset tường minh đã được giao. X28 còn các làn và điểm vào nối tiếp. [X29](../owner-log/2026-12.md#ol-2026-12-01-x29--yêu-cầu-thực-thi-các-sửa-đổi-x28)

#### Gate 0 — Evidence basis và C80

- [Khảo sát X28](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x28-current-state.md) đã tái hiện hàm cấp quyền cũ từ chối Researcher đúng `all-codex`. Mã `assignment_grant.mjs:332–338,429–488` áp ghim cứng khi chưa có ngoại lệ ticket. `model_policy.mjs:391–432` đã hiểu bộ vai và preset hiện hành. Quyền giao lượt chỉ đọc theo X53, chính sách model theo CPG-02, phạm vi triển khai theo X28–X29.
- Nguồn hiện tại là cây làm việc tại `dc129aaf8f2b2fcf7949c20c7241eee0bb635c76`. RED dùng byte thực ở cây này, gồm thay đổi chưa commit. [Căn cứ và bản ghi nguồn của X25](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x25-source-scope.md)

##### Files read in full (C80)

Các lượt Researcher X29 đọc trọn tệp sửa và đường gọi được xét ở làn CLI. Chính sách JSON được đối chiếu cấu hình chính thức. Tệp hồi quy mới chưa có trong baseline.

| Tệp | SHA-256 |
|---|---|
| `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs` | `1459286B1D75515A2D54324B7079C91CF25F8C21E3E4F9D5F67E6CA9FE6C2975` |
| `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` | `F56CF303659DC9B32894E3B4CBEC17F1FA4BC79EF18A0F0ADF3A2864013DEDBE` |
| `Tools/AgentHarness/src/core/model_policy.mjs` | `8D89E789E21384E8CC5E8B7A0AB751DA0C856CA58EF5EFFD0CC3076CA487150C` |
| `.agents/config/model-policy.json` | `14F212B0952E15DD9DB7055F3B5D0E6A09FFFC51664900D81E0EE35E909DA7C4` |
| `.agents/skills/agent-orchestrate/scripts/codex_turn_process.mjs` | `490ADD732F9BE2FAFF173121F8614E98ECAF9E5FBBFCC6083DA4923762C01999` |
| `.agents/skills/agent-orchestrate/scripts/new_codex_thread.mjs` | `255AE6699EE89837332D97913B692AE21D276C3791AB79549DF9DEF8B3AD2C59` |
| `.agents/skills/agent-orchestrate/scripts/resume_codex_thread.mjs` | `58D44424EF7FB739E1A6C4B7BD978D996D3E92B2D69D640930B113744983F5EF` |
| `.agents/skills/agent-research/scripts/run_research.mjs` | `A28892B36B3F82BB98E280432D223CB917A24988879B95642F00AC465E875E87` |
| `Tools/AgentHarness/src/core/safe_file_system_operation.mjs` | `3FCE3CAA6206D2EE45FC79EE78223879025ADD40B95D78A17FDDA73DB5636193` |

#### Gates 1–3 — Thay đổi, điểm vào và khả năng tương thích

- Track 2 theo tác động vào cấp quyền và thực thi CLI. `TIER_C` cho sai quyền, vượt sandbox hoặc tiêu lượt trái phép. `TIER_B` cho mở mới và nối đúng lượt khảo sát.
- **Allowed Files đề xuất.** Chỉ `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs`, `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` và `Tools/AgentHarness/test/test_company_researcher_policy.mjs` (mới). Trình đủ hợp đồng trước khi giao Executor ghi 3 tệp.
- Dùng cùng `loadModelPolicy` và `validateSlotWithPolicy` ở core hiện hành, tra từ đường dẫn policy cố định của Harness. Kiểm thêm khớp chính xác tuple của Researcher trong preset đã giao. Core hiện cho model theo khả năng chung, vì vậy không dùng kết quả kiểm khả năng để tự mở thêm quyền. Fixture dương dùng Codex `gpt-6.2-astra/medium` trong `all-codex`.
- Điểm vào thật gồm `assignment_grant` cấp, kiểm và tiêu lượt, cùng `new_codex_thread.mjs` và `resume_codex_thread.mjs` qua `codex_turn`. Đối chiếu launcher đang dùng profile/Codex native nhưng ca hồi quy chỉ chạy executable fixture. M4-X23 và grant cũ không có preset giữ cách đọc và kiểm hiện hành. Điểm cấp quyền app, Portable policy migration và việc thêm quyền Maintainer nằm ở các làn X28 tiếp theo.

#### Gate 4 — Hợp đồng nguồn quyền, sử dụng grant và phiên

Orchestrator giữ khóa ghi ủy quyền chỉ đọc tại `agents/branches/.control/research-mandates/<taskId>.json`, căn cứ nhiệm vụ cha và X53. Quy tắc dựa vào loại task `research-preset-<slug>` dùng chung. `assignment_grant` đọc theo task từ gốc dự án vật lý, từ chối đường không chính tắc hoặc qua liên kết. Mỗi task con có một quyền nghiên cứu giới hạn. Phân công theo scope đã có, không yêu cầu Owner duyệt lại từng lượt.

Schema v1 gồm định danh gốc dự án, task cha/con, mã Owner giao nhiệm vụ, mục đích khảo sát hoặc Gate 7, phase `PHASE_1_DISCOVERY`, SHA-256 của policy đang nạp, `grantId` tường minh, một slot `RESEARCHER`, preset, provider/model/effort, trần lượt, fan-out một và sandbox `read-only`. Gate 7 lưu thêm SHA của bản Plan cần đọc. Kiểm scope nguồn, kiểu và tuple rồi tính hash JSON UTF-8 theo projection ổn định. Tách bộ đếm và mã lần chạy khỏi hash. Spec gửi vào issuer chỉ yêu cầu một quyền đã tồn tại. Đối chiếu bản quyền và policy tại `issue`, `check`, `consume`. Khi thực thi, truyền cả grant ID và digest đã xác minh ở preflight sang consume. Dưới khóa grant, đọc lại và đối chiếu trước khi tăng lượt hoặc chấp nhận retry. Khi `issue` lặp cùng task, grant ID và digest, trả bản đã lưu dưới khóa, kể cả khi hết lượt. Giữ nguyên bộ đếm và lịch sử `attemptId`. Trường hợp ID hoặc digest xung đột phải từ chối và giữ nguyên bản ghi. Policy thay revision giữ grant chờ xác nhận lại trước khi cấp thêm lượt. Task nghiên cứu thiếu bản quyền, preset hoặc proof giữ chờ. Kiểm loại theo task và bản quyền tin cậy để xóa dấu trong grant không làm rơi về legacy.

Launcher cho mode mới chạy từ gốc dự án ở `read-only`, từ chối `--branch`, biến `BRANCH_PATH` hoặc đối số đường tệp `out` trước khi tiêu lượt. Trả báo cáo qua stdout để Orchestrator lưu. Checkpoint trong thư mục `.control` cố định gắn UUID với project/task/grant/slot/digest/tuple/sandbox. Với mọi `resume`, tra UUID ở checkpoint tin cậy trước khi chọn luồng legacy, kể cả khi người gọi không khai grant. UUID của mode này bắt buộc đủ `--grant-task` và `--grant-slot` đúng binding. Sai hoặc thiếu cờ dừng trước debit và spawn. Chỉ quyền điều phối ghi grant và checkpoint điều khiển. Giữ rào X23, khóa và giới hạn lượt cũ của các grant ngoài phạm vi. Không cấp quyền write-mode bằng schema này.

#### Gate 5 — Ca bắt buộc

| AC | Kết quả cần đo |
|---|---|
| X29-A1 | Cùng payload và scope đã duyệt, bản cũ từ chối ở ghim Researcher, bản sửa thực hiện issue/check/consume và khởi chạy lượt fixture bằng preset đúng. Đối chiếu đúng grant ID, tuple, phase và số lượt. |
| X29-A2 | Mở mới và resume bằng wrapper thật nạp đúng executable fixture. Argv có `read-only`, model/effort chuẩn và UUID đúng khi resume. Một lần chạy tiêu đúng một lượt. Lặp `attemptId` giữ tính idempotent theo grant. Gọi lại `issue` sau một lượt hoặc sau khi hết lượt phải giữ nguyên lịch sử, bộ đếm và chặn lượt vượt trần. |
| X29-A3 | Từ chối không bản quyền hoặc chỉ khai OL/preset, sai task/phase/slot/tuple, digest thay đổi, downgrade, branch/out, UUID lạ, resume khác sandbox, UUID đã khóa nhưng lần lượt thiếu cả hai cờ grant, thiếu một cờ hoặc sai cờ, grant thay sau preflight hoặc hết lượt. Mỗi lỗi giữ nguyên bộ đếm và fixture không nhận lần spawn. |
| X29-A4 | Giữ grant không preset và kiểm tra X23 bằng fixture ngoại tuyến. X23 sai phase/binding vẫn bị chặn. Ca kiểm grant cũ Windows và validator policy chung tiếp tục đúng hành vi. |

Chạy `node --test Tools/AgentHarness/test/test_company_researcher_policy.mjs`. Hồi quy `node --test --test-name-pattern '^(Ca 3 ·|Ca 9 · F-M2-01)' Tools/AgentHarness/test/test_harness_end_to_end.mjs` và `node --test --test-name-pattern '^Ca 19 · policy presets' Tools/AgentHarness/test/test_orchestration.mjs`. Dùng test core không gọi model. Node 24, fixture trong gốc tạm, PATH và APPDATA riêng, executable tên Codex trong thư mục fixture ngoài gốc repo, không chuyển credential. Ghi argv và hash nguồn nạp để tránh chạy nhầm bản. Lỗi khởi động fixture không tính RED. Chạy kiểm cú pháp, scan JavaScript, scan secret và đối chiếu Allowed Files. Nghiệm thu gói X24 thực hiện riêng theo Plan kiểm lại.

#### Gate 6 — Bảng phân công trình duyệt

| Vai | Model và effort | Phạm vi |
|---|---|---|
| Orchestrator | Codex 6.2 Astra · medium | Giữ khóa, giao lượt và đối chiếu quyền. |
| Lead CLI và Lead policy | Codex 6.2 Sol · xhigh | Đồng xác nhận hợp đồng grant, chính sách và lệnh. |
| Executor | Codex 6.2 Sol · high | Sửa đúng 3 tệp và báo RED → GREEN. |
| Tester | Codex 6.2 Sol · high | Kiểm độc lập luồng CLI và tình huống sai quyền. |
| CTO | Codex 6.2 Astra · medium | Đối chiếu đúng revision, tiêu chí và ký qua Company. |

QA và CTO độc lập theo `authorLineage`. Sau Gate 7, trình Owner bản này và bảng phân công để duyệt thực hiện. Sau khi Lead xác nhận hợp đồng, chuyển phần được duyệt sang `ACTIVE`, cấp grant và mở lane cô lập theo khóa ghi. Lượt chuyển tiếp cổng Company dùng chung thuộc phần kế tiếp của X28.

#### Gate 7 — Independent Plan Scan

[Báo cáo Gate 7 làn X29-A](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x29-a-gate7.md) sẽ ghi SHA-256 của bản này, nguồn ngoài và kết luận độc lập cho phạm vi 3 tệp.
