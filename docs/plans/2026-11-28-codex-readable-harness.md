# Code và comment dễ đọc cho toàn bộ Harness

**TRẠNG THÁI: READY_FOR_REVIEW — Đã tích hợp Pha 2 theo OL-2026-11-28-X04.** Orchestrator trực tiếp viết luật và hướng dẫn áp dụng. Các agent Codex thực hiện phần mã, kiểm thử và duyệt. Giữ lịch R5–R9 sau M4.1.

## Gate 0 — Phạm vi yêu cầu và căn cứ

Owner giao Codex điều phối theo `OL-2026-11-28-X03`. Mục tiêu là để người mới theo được thứ tự xử lý, hiểu tham số và kết quả, tìm được file sở hữu hành vi. Cấu trúc ba gốc MVC đã chốt tại `OL-2026-11-28-A02`. R0–R4 đã tích hợp vào cây đang sửa, còn UAT riêng. Trật tự cũ để di chuyển R5–R9 sau M4.1. Phương án khuyến nghị làm sạch cách viết ngay tại vị trí hiện hành, giữ lịch di chuyển đó. Đợt nào cần đổi lịch phải thể hiện trong quyết định của Owner.

### Evidence basis

| Nguồn | Điều đối chiếu | Ảnh hưởng |
|---|---|---|
| JSCC-03/05/11, VCS-02/04, skill vietnamese-code-comments | Quy định JSDoc 1–3 dòng trong nhiều chỗ và đánh giá độ gắn kết qua tín hiệu độ dài | Sửa đồng bộ cả luật lẫn hướng dẫn thực hành |
| core/fs_safe.mjs, core/three_way_sync.mjs, core/rollback_journal.mjs | Hàm đọc tệp có nhiều loại kết quả. Có nơi truyền bộ lọc, có nơi đọc nhật ký trực tiếp | Viết ví dụ một câu cho hàm đơn giản và một ví dụ đầy đủ cho hàm đọc tệp |
| models/harness_engine.mjs, controllers/http.mjs, scripts/package_windows.mjs | Module engine 2.761 dòng, tài nguyên web đi qua bảng URL, bộ phát hành có điểm vào riêng | Chọn ranh giới theo trách nhiệm và kiểm cả gói phân phối |
| company-workflow.md §Hai pha và model-policy.json | Preset all-codex sẵn có. Quy trình cho tự khảo sát và yêu cầu duyệt plan, phân công trước khi sửa sản phẩm | Dùng các phiên Codex độc lập. Giữ preset mặc định của sản phẩm |
| assignment_grant.mjs, run_research.mjs | Nhánh RESEARCHER của CLI cũ chỉ chấp nhận Gemini | Rà Pha 1 qua phiên Codex chỉ đọc. Ghi kênh và loại bằng chứng thật. Các slot viết/QA/CTO dùng grant và nhánh ảo theo revision |

Kiểm kê gồm file Git theo dõi và file mới chưa ignore. Dữ liệu chạy, bản đóng gói sinh ra, bản sao nhánh ảo, thư mục .git và lịch sử báo cáo nằm ngoài thao tác refactor. File thuộc gói skill bên ngoài giữ giấy phép và ghi nguồn. Các mã script do dự án sở hữu, test, HTML và CSS đều nằm trong diện rà.

## Gate 1 — Thứ tự và phân công Pha 2

Mỗi hàng dưới đây là nhóm công việc. Một nhóm có thể gồm nhiều lane, mỗi lane theo [module và chức năng](../../.agents/rules/company-workflow.md#chia-lane-theo-module-và-chức-năng) theo `OL-2026-11-30-X46`. Executor nhận danh sách đường dẫn cụ thể của lát đang làm. Chỉ chạy song song các lát có tập file ghi tách rời. Tất cả dùng Codex. Lead Sol xhigh, Executor Sol high, Tester Sol high ở phiên riêng, CTO Astra medium độc lập. Orchestrator điều phối thứ tự theo file có người sở hữu, cập nhật handoff sau mỗi nhóm. Tác giả và cả dòng kế thừa tác giả bị loại khỏi QA/CTO của diff.

| Thứ tự | Phạm vi sở hữu | Kết quả và kiểm chứng |
|---|---|---|
| 1. Luật và skill | coding-convention.md, vietnamese-comment-standard.md, vietnamese-code-comments/SKILL.md; mục tương ứng ở rule bảo mật, secure-coding-self-check và team-workflow | Một điều kiện mỗi bước nếu gộp gây khó đọc. Ví dụ JSDoc tiếng Việt cho tham số dễ nhầm, kết quả, lỗi và tác dụng phụ. Tách quyền đọc, log và công bố Git. Tiêu đề commit nêu hành vi. Kiểm mâu thuẫn giữa các tài liệu; không thay quyền push hay chuyển .agents sang riêng tư |
| 2. Mẫu fs_safe | core/fs_safe.mjs và Foundation khi cần | Viết lại luồng readTreeFile theo câu hỏi của người đọc. Làm rõ retry và ghi tệp tạm. Kiểm các nơi gọi, các giá trị trả về, thứ tự callback, cleanup, Windows/POSIX. Dùng chính diff mẫu làm chuẩn cho các lát tiếp |
| 3. Nền và dữ liệu | Các module core còn lại, models, db và server | Tách biểu thức khó đọc, giữ thứ tự thao tác và dữ liệu cũ. Mỗi lát phụ trách một nhóm như đồng bộ/hoàn tác, worker, account/quota, DB, engine. Định danh nơi sở hữu từng quy tắc. Tách helper nội bộ khi gọi tên được trách nhiệm. Ghi nhận các lần di chuyển module thuộc R5–R9 để thi hành đúng mốc |
| 4. HTTP và giao diện | controllers, views, public, điểm vào server khi có thay đổi liên quan | Đơn giản hóa nhánh trạng thái, đặt tên rõ cho DOM/HTTP/SSE. Nếu tách file cùng tầng để phục vụ một tính năng, cập nhật import, bảng tài nguyên và test URL. Kiểm nhấn đổi dự án, sự kiện cũ và quyền remote |
| 5. Công cụ và test | Hai script đóng gói, ba script AIControlPlane, bảy bộ test, tám script điều phối/khảo sát trong .agents; rà nguồn gốc script Python đi kèm humanizer | Sửa từng đoạn có vấn đề, bảo toàn dòng lệnh, mã thoát, cấu trúc JSON, định dạng bằng chứng và ý nghĩa các assertion. Đọc cả chuỗi mã sinh launcher/fixture. Thẩm định gói bên ngoài theo nguồn và giấy phép |
| 6. Tổng kiểm | Mục lục phạm vi từng tệp, QA, package trong thư mục tạm và clean-room | Mỗi tệp có kết quả đã sửa / đã đọc, đạt / hoãn di chuyển kèm lý do và đường dẫn. Mỗi lane có diff, test liên quan, QA và CTO đúng revision |

## Gate 2–3 — Hành vi và ranh giới chia file

Đọc đầy đủ tệp sẽ sửa cùng caller/callee liên quan trước khi viết. Ghi đường dẫn và độ sâu đọc vào bàn giao từng lane. Các số liệu toàn repo ở đây là kiểm kê, chưa chứng nhận đã đọc kỹ 59/59. Đối chiếu hash cây đang làm ngay trước khi tích hợp. Lấy baseline cả file chưa track để tránh làm mất công việc của người khác.

Ví dụ phân công: helper tên tệp tạm và quy trình hai bước đổi tên cùng sở hữu một vòng đời. Việc cắt qua trạng thái chung sẽ tăng rủi ro. Trong engine, phần chuyển hàng SQLite sang đối tượng và phần quản lý tiến trình có lý do thay đổi riêng. Các module chạy trong trình duyệt chỉ nhập module trình duyệt. Giữ đường dẫn import cũ qua một triển khai duy nhất khi tới mốc di chuyển. Kiểm các đường dẫn phụ thuộc import.meta.url, cách tìm repo root và thư mục Portable A khi mở dự án B. Dùng alias rõ tên hoặc if/else cho điều kiện người mới dễ đọc nhầm. Không buộc mọi hàm thành nhiều file hoặc chép cú pháp thành văn xuôi.

## Gate 4 — Hợp đồng và ca biên

| Trường hợp | Kết quả cần bảo toàn |
|---|---|
| File thiếu, đường dẫn tương đối sai, tệp bị lọc, tệp đọc được | Lần lượt ref.kind=absent, lỗi tham số, ref.kind=unsafe, ref cùng bytes và mode; mode null trên Windows. Luôn xét allowFile trước đọc byte |
| Retry thao tác FS | 5 lần gọi tối đa theo mặc định, chỉ lỗi tạm được thử lại. Guard lỗi dừng ngay. Trước từng lần rename phải kiểm lại identity và điều kiện ghi |
| Log/secret | Phạm vi đường dẫn, quyền của tiến trình và giá trị xuất log được đánh giá riêng. Test bằng fixture, chẩn đoán không in token hoặc nội dung thật |
| Giao dịch SQLite; đổi dự án; frontend | Duy trì commit/rollback đồng bộ, schema 24, dữ liệu cũ đọc được, kết nối SSE cũ không cập nhật dự án mới. Bảo toàn dữ liệu API, HTTP status và URL public |
| Các tác nhân được phân công | S4 và S5 độc lập với tác giả. Test provider bằng fixture tách khỏi bằng chứng quota/CLI thật. Ticket này chỉ cho Codex chạy |

TIER_C tại quyền truy cập, định danh, remote, secrets, write/rollback và giao dịch. TIER_A tại trình bày và văn phong. Cross-module thay đổi đường dẫn/API dùng Track 2 có hợp đồng entry point, exports, fields và kiểm ở phía sử dụng; lát cục bộ dùng Track 1.

## Gate 5 — Kiểm chứng

Trước/sau mỗi lane, dùng cùng fixture và môi trường trên baseline của lane. Bắt đầu bằng `node --check` cho các file JS đang sửa, `node Tools/AIControlPlane/scan_javascript_rules.mjs`, `node --test Tools/AgentHarness/test/test_javascript_rules_scanner.mjs` và `node Tools/AIControlPlane/scan_secrets.mjs`. Kiểm tên export, mã lỗi, giá trị trả về và số lần gọi ở API bị tác động. Với thuần refactor, cùng test phải qua ở cả hai phía. Chỉ thêm test khi hành vi cụ thể đang thiếu phép kiểm. Những thay đổi thuần comment so sánh token code hoặc diff nguồn phù hợp với ngôn ngữ.

S4 chạy riêng Foundation, M3.2, Stacks, UX API, CDP loopback, E2E và clean-room theo phạm vi đã cách ly CLI. Rà cả lúc khởi động server và subprocess trước khi chạy. E2E Ca 11 gọi agy.exe thật. Tạo môi trường test với danh sách PATH chỉ gồm công cụ được phép, dùng fixture có ghi nhận lời gọi khi kiểm logic provider. Tách ca yêu cầu Gemini thật và ca phụ thuộc quota thật ra khỏi kết quả offline; ghi tên, lý do và số lượng chạy/hoãn. Tránh lệnh npm test:all trên môi trường thừa kế CLI thật. Chạy clean-room và đóng gói ở thư mục tạm tách khỏi cây làm việc.

Tiêu chí hoàn thành: 100% file trong danh mục có kết luận, từng thay đổi có người kiểm độc lập, không hồi quy các ca chạy được so với baseline, scanner không có blocker mới, mọi ngoại lệ được gắn test cụ thể. Giữ lỗi/quota có sẵn riêng với kết quả mới. Owner đọc được mẫu fs_safe và lần theo vị trí kiểm quyền, vị trí đọc, giá trị khi thiếu file.

## Gate 6 — Đối chiếu lịch cũ

Rà và sửa code/comment ở vị trí hiện hữu ngay sau khi duyệt. Việc chuyển đường dẫn engine/workspace thuộc R5–R9 theo lịch hậu M4.1. Muốn chuyển các phần đó ngay trong ticket, chọn phương án đẩy lịch khi duyệt. Không gộp quyết định UAT R0–R4 hay phát hành GitHub vào việc duyệt plan này.

### Điều kiện giao việc và chạy hồi quy đã đối chiếu

- Kiểm kê lại bằng PowerShell: `git ls-files -co --exclude-standard -- Tools .agents | Sort-Object -Unique | Where-Object { (Test-Path -LiteralPath $_ -PathType Leaf) -and $_ -match '\.(mjs|js|cjs|ts|html|css|py|sh|ps1|bat|cmd)$' }`. Mốc đầu có 38 file src (gồm các đường dẫn tương thích core/db/public), 7 test, 2 script đóng gói/smoke, 3 AIControlPlane, 8 script JS của skill và 1 validator Python đi cùng humanizer. Đọc hai package.json như hợp đồng điểm vào. Phạm vi từng file sẽ được chốt trên revision trước khi cấp lane.
- Xét `fs_safe` theo bốn kết quả readTreeFile, guard dừng trước mutation và retry tính cả lần đầu. Orchestrator đã chạy sáu ca trên fixture tạm Windows trước khi sửa. `node --check` đã đạt cho 54 tệp JS/ESM ở mốc này.
- S4 dùng phiên mới và actor riêng ở mỗi revision. Lưu hash source và test cùng lệnh, exit code, kết quả trước/sau và giới hạn môi trường vào bằng chứng thực thi. CTO dùng actor thứ ba. Khai báo slot Pha 2 cho Executor, Tester và CTO bằng Codex, comment JS thuộc Executor. Cổng CLI cũ ghim riêng hai role RESEARCHER và COMMENTER vào Gemini nên Pha 1 dùng agent Codex native, ghi đúng kênh và kết quả. Orchestrator cấp grant chỉ sau quyết định duyệt, tạo nhánh bằng company-init, lấy company-revision, đợi QA ký, chạy company-pre-cto-check, đợi CTO ký rồi company-integrate. Grant của phiên và grant danh sách tệp nhánh ảo là hai hồ sơ riêng.
- Baseline và candidate dùng chung môi trường cô lập với thư mục công cụ cho phép, profile thử rỗng, thư mục làm việc chỉ chứa fixture, và kiểm đường dẫn tuyệt đối của mọi executable có thể được gọi. Chỉ chạy bộ tích hợp khi đã xác nhận executable Gemini/Claude thật không thể chạy cả trực tiếp lẫn từ tiến trình con. Nếu môi trường hiện tại không đạt, vẫn chạy được test thuần và tách các ca phụ thuộc CLI; không sửa assertion để ép suite xanh. Với fixture cần kiểm luồng CLI, khai báo rõ executable là Node chạy fixture, đối chiếu số lần gọi. Dùng profile tạm cho Codex khi không kiểm quota thật.
- E2E: 6 có các assertion usage live, 11 kiểm hai CLI thật, 13 đo quota thật, 15 yêu cầu cầu nối remote-control. Ở môi trường offline, ghi riêng các phần thật này; kiểm URL tĩnh và UI ở ca 6 độc lập. Rà route /api/live/agy-models, /api/usage, startup doctor (chạy CLI --version), CDP khi tải trang, remote status và đường mở CLI trong subprocess. Clean-room có request /api/usage. Chỉ dùng số thực thi từ mode đã chạy. Giữ kết quả E2E thật của R0–R4 như lịch sử.
- Danh sách tách hoặc di chuyển theo R5–R9 và việc dọn shim theo R10 lấy từ [plan MVC, mục hậu M4.1](2026-11-28-plan-harness-mvc-refactor-r0-r4.md). Giữ đủ project_context, task_lanes, review_timeline, remote_operations, account_usage, các module orchestration/workspace. Trước mốc đó, phạm vi làm sạch tại chỗ bao gồm cả engine, core và các caller. Tách file mới ngay ở các phần không trùng mốc cũ khi có trách nhiệm độc lập. Bản Portable kiểm từng endpoint browser được phân phối và giữ cả hai export công khai.
- Checkout độc lập hiện thiếu Tools/AIControlPlane/validate-control-plane.mjs mà skill kế thừa có nhắc. Dùng kiểm link, banner, chỉ mục, trạng thái khóa và bộ scanner/test thật trong repo. Ghi rõ thiếu validator khi bàn giao.
- Một nhánh company-init chỉ chứa các file được giao. Để chạy QA, chụp bên ngoài repo toàn bộ file dự án được Git liệt kê (kể cả untracked không bị ignore), từ cây hiện tại trước lane, dùng SHA-256 đối chiếu từng file. Không sao chép profile, khóa, dữ liệu runtime, .git hay agents/branches. Sao bản nền sang cây test tạm khác và phủ đúng file của candidate theo manifest revision, đối chiếu hash sau phủ. Chạy test từ cwd bản phủ, xác nhận module đang import thuộc bản phủ và ghi hash source/test. Sau tích hợp kiểm lại file chính khớp ứng viên. Bản nền chỉ đọc cũng là nguồn để đối chiếu thay đổi chưa commit của Owner.
- Trên Windows, môi trường QA offline cấp APPDATA và LOCALAPPDATA tạm do engine có thể tìm Codex qua APPDATA ngoài PATH. Với E2E đã cô lập, lệnh chọn phần còn lại là `node --test --test-skip-pattern "^Ca (6|11|13|15) ·" Tools/AgentHarness/test/test-harness-e2e.mjs`. Kiểm các assertion offline hữu ích trong ca hỗn hợp bằng fixture riêng. Báo rõ kết quả từng nhóm.

## Gate 7 — Rà độc lập

[Gate 7 đã xử lý ba finding](../research/2026-11-28-codex-readable-harness/gate7.md). Bản ACTIVE đổi trạng thái và người viết luật theo X04.

## Plan fix X14 — Áp dụng chuẩn X13 vào mã đang có

**Owner mandate:** `OL-2026-11-28-X14`, đính chính `OL-2026-11-28-X15`. Executor Codex dùng `gpt-6-luna` Max, Fast 1.5x. Các vai cấp trên, gồm rà Gate 7, QA độc lập và CTO, dùng `gpt-6.2-sol` High cho đợt refactor. [Chuẩn X13](../../.agents/rules/coding-convention.md) và [skill](../../.agents/skills/vietnamese-code-comments/SKILL.md) là chuẩn nghiệm thu. Phạm vi là refactor, giữ hành vi đang có. Model của [M4.1/M4.2](2026-11-27-plan-harness-m4-wave2-wave3.md) có bảng riêng.

### Gate 0–3 — Baseline, lát làm trước và hợp đồng

Baseline là cây làm việc hiện tại ở `dc129aa`, bao gồm mã đang sửa từ X04 và MVC. Lát 1 thuộc lớp quản lý mã nguồn. Chỉ ghi `Tools/AgentHarness/src/core/vcs_adapter.mjs` và tên đầy đủ `Tools/AgentHarness/src/core/version_control_adapter.mjs` nếu tách phần tương thích. Core giữ nguyên thư mục. Truy vết từ `models/harness_engine.mjs`, `core/data_dir_resolver.mjs` và `test/test-m3-1-foundation.mjs` đến hai export cũ. Lát 1 giữ các trường, mã lỗi và tên export mà caller đang dùng. `fs_safe.mjs` là phụ thuộc hiện tại. Danh sách tệp chính xác cho các lát sau được chốt khi đã rà caller và chồng lấn.

Thứ tự áp dụng sau lát 1 là nhóm hệ thống tệp và hoàn tác, nhóm điều phối và tiến trình, lớp máy chủ, lớp trình duyệt, rồi script/test do repo sở hữu. Chốt mỗi lát theo chức năng của module, phụ thuộc và hành vi có test. Những lần dời thư mục theo R5–R9 vẫn thuộc lịch MVC.

**Kiểm tên import theo `OL-2026-11-28-X16`.** Khi nghiệm thu từng làn, đối chiếu tên import và các tham chiếu trong những tệp thuộc làn. Dùng `fileSystem` cho import mặc định từ `node:fs` hoặc `node:fs/promises` và `filePath` cho import mặc định từ `node:path`, theo mẫu X13. Giữ nguyên chuỗi chỉ định module của Node.js. Rà cả code trong script và test thuộc phạm vi. Xem riêng fixture cố ý chứa tên cũ để kiểm hành vi scanner. Kết quả scanner JS không thay cho phép rà tên này.

### Gate 4–5 — Bảng nghiệm thu lát 1

| Hợp đồng | Bằng chứng trước và sau |
|---|---|
| Marker gần nhất, `.git` dạng tệp/thư mục, Plastic ưu tiên nếu cùng thư mục, không có marker | Foundation Ca 20a.1 |
| Đối số có dấu, `shell: false`, lỗi khởi chạy, mã thoát, timeout và chuỗi UTF-8 | Foundation Ca 20a.2–20a.3 |
| Đăng ký sự kiện sau khi có timer, gỡ handler và chốt một lần khi hết hạn và nhận close cùng lúc | Đối chiếu fixture tiến trình, timer và thứ tự gọi trước/sau |
| Chú thích, tên và thứ tự khai báo | Rà X13 thủ công, `node --check`, scanner JS và scanner secret |

Lát 1 dùng Track 1, nâng yêu cầu kiểm bảo toàn biên tiến trình vì gọi công cụ hệ thống. Không chạy CLI của provider trong các fixture. Chạy `node --test --test-name-pattern="Ca 20a" Tools/AgentHarness/test/test-m3-1-foundation.mjs` trên mốc nền và cây phủ ứng viên. QA/CTO xác nhận độc lập đúng revision trước khi tích hợp.

### Plan fix consistency

Phạm vi được chốt theo từng lát và lấy hash cây chính trước khi clone. X14 cập nhật chuẩn nghiệm thu và model áp dụng, các bằng chứng X04 vẫn là ảnh chụp lịch sử. Cổng tích hợp, hợp đồng API hiện có, mốc M4 và lịch di chuyển MVC giữ phạm vi đã chốt.

### Gate 7 — Rà độc lập cho lát 1

**PASS cho thiết kế lát 1** theo [lượt rà chỉ đọc X15](../research/2026-11-28-codex-readable-harness/x15-gate7-version-control.md). Brief giữ tên export, tùy chọn, trường kết quả và literal lỗi hiện có. Có thêm caller startup `src/server.mjs`. Kiểm Foundation bằng `Ca 20a|Ca 23.1` và fixture timer với `close` đến muộn hoặc phát ngay trong `kill`.

### Phạm vi làn 2–4 sau rà phạm vi X15

| Làn | Tệp cho phép ghi, tính từ `Tools/AgentHarness/src/core/` | Hợp đồng và kiểm thử |
|---|---|---|
| 2 · Thao tác tệp an toàn | `fs_safe.mjs`, `safe_file_system_operation.mjs` mới nếu dùng alias tương thích | Giữ `readTreeFile`, callback trước đọc byte, thứ tự thử lại và ghi, định danh tệp/đường dẫn và chỉ một nơi giữ `caseReservations`. Foundation `^Ca (24\.2\|24\.4\|24\.5\|24\.7)`, M3.2 `RK-030`. |
| 3 · Thư mục dữ liệu, môi trường làm việc và stack | `data_dir_resolver.mjs`, `workspace_isolation_a31.mjs`, `stack_adapter.mjs`; nếu đổi basename, thêm `data_directory_resolver.mjs` và `workspace_isolation.mjs` với đường dẫn cũ tương thích | Giữ quyền đọc, lexical/physical guard, cấu trúc thư mục, manifest v1, project hash, stack bên ngoài và caller startup. Foundation `^Ca (23\.[1-4]\|24\.[12])`; Stacks chọn phát hiện marker, nhóm Unity/Python/Native và mở dự án. |
| 4 · Đồng bộ và hoàn tác | `three_way_sync.mjs`, `rollback_journal.mjs`, `three_way_synchronization.mjs` mới nếu dùng alias tương thích | Giữ định dạng WAL v1, đường dẫn, dữ liệu và thứ tự ghi, xử lý sự cố và tệp Owner sửa. Giữ importer cũ của fixture. Foundation `^Ca 24\.[3-9]`; M3.2 `RK-030\|Merkle`; kiểm journal không hoàn tất tạo bằng baseline và đọc/hoàn tác bằng ứng viên. |

[Rà Gate 7 chỉ đọc bằng 6.2 Sol High](../research/2026-11-28-codex-readable-harness/x15-gate7-core-cohort.md) cho phép triển khai từng làn. Các điểm nối giữa làn dùng API cũ, sau khi mỗi ứng viên đạt kiểm thử riêng, kiểm thêm bản phủ kết hợp làn 2 → 3 → 4. Tách bằng chứng fixture/API khỏi bằng chứng thực thi sản phẩm. Làn có đổi đường dẫn tương thích áp dụng Track 2.

## Plan fix X17 — Dùng tên tệp chuẩn và thu hồi đường dẫn cũ

`OL-2026-11-28-X17` mở rộng phạm vi tới toàn bộ mã đang có và thay yêu cầu giữ tệp chuyển tiếp ở các làn trước. Chuyển bên gọi sang đường dẫn chuẩn rồi xóa tệp cũ trong cùng revision. Giữ vị trí thư mục của tệp chỉ cần đổi tên theo X07. Các tệp chuyển tiếp đã có đích MVC dùng thẳng đích đó. Giữ URL công khai, tùy chọn lệnh đã công bố, dữ liệu SQLite và định dạng journal, mã theo chuẩn Node.js và nội dung của biên nhận lịch sử.

- **Làn mã chạy và điểm nối.** Soát mọi tệp sản phẩm, tài nguyên trình duyệt, test, đóng gói và bộ quét. Chuyển các import tương đối, specifier tạo động, cấu hình tải tệp và phép kiểm đường dẫn. Thay test so sánh hai đường dẫn cũ/mới bằng phép kiểm hành vi tại nguồn chuẩn cùng phép kiểm tệp cũ đã vắng mặt. Cập nhật các thư mục đóng gói bằng một thư mục xuất mới.
- **Làn công cụ điều phối.** Rà các script của kỹ năng điều phối, nghiên cứu và AIControlPlane. Đối chiếu tên, chú thích và thứ tự khai báo, đồng thời kiểm lệnh gọi nội bộ, hợp đồng cấp quyền, revision và biên nhận. Lệnh kiểm và ghi sổ được gọi theo AGENTS trong phiên này.
- **Làn đặt tên test và rà toàn cây.** Chia theo module mà từng bộ test kiểm tra, cập nhật hai package manifest và dẫn chiếu đang dùng. Rà các tên viết tắt còn lại và chú thích quanh phần khai báo khó hiểu, vòng lặp, điều kiện nghiệp vụ theo X13. Mã mẫu cố ý chứa tên cũ chỉ giữ ở chỗ cần kiểm quy tắc hoặc dữ liệu lịch sử.
- **Cổng tích hợp.** Rà độc lập bằng 6.2 Sol High. Dùng cây ứng viên đầy đủ đã bỏ tệp cũ để kiểm việc khởi động, API, các tài nguyên trình duyệt và danh mục Portable. Manifest duyệt phải ghi cả tệp bị xóa và SHA-256 bản nền. Công cụ Company hiện tại chưa hỗ trợ xóa. Kiểm cơ chế tích hợp có đối chiếu drift, bản sao khôi phục và kiểm sự vắng mặt trước khi áp dụng trên Main. Không dùng kết quả overlay để chứng minh đã thu hồi tệp.

Executor giữ 6 Luna Max, Fast 1.5x theo X15. QA và CTO dùng 6.2 Sol High. Tách kết quả fixture và kết quả tùy thuộc profile hoặc quota thật. X17 giữ nguyên lịch và phân vai của M4.1/M4.2.

Sau khi tích hợp phần đổi tên, dùng các lệnh hiện hành dưới đây. Các lệnh ở các phần trước ghi lại cách kiểm tại revision cũ.

```powershell
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
node --test Tools/AgentHarness/test/test_javascript_rules_scanner.mjs
npm run test:ux
npm run test:m32
npm run test:stacks
npm run test:cdp
npm run test:clean-room
```

## Plan fix X18 — Rà chú thích đầu hàm

`OL-2026-11-28-X18` yêu cầu kiểm xem ngoài supervisor còn tệp nào thiếu chú thích đầu hàm và xác định vì sao phần đó lọt qua X17. [Danh mục X18](../reviews/2026-11-28-x18-function-comment-audit.md) ghi mốc trước khi sửa. Sáu chú thích X17 bổ sung vào supervisor nằm ở sáu vòng lặp.

Lượt sửa đầu hàm của supervisor chỉ đổi chú thích. Kiểm bằng so sánh token thực thi và cây cú pháp, kiểm hợp đồng đầu hàm và chạy lại các bài điều phối dùng fixture. Dùng [VCS-07](../../.agents/rules/vietnamese-comment-standard.md#vcs-07--phạm-vi-áp-dụng) để tách bằng chứng đầu hàm, vòng lặp, khai báo và nhánh nghiệp vụ. Báo cáo mức đạt theo phạm vi mỗi lượt.

## Plan fix X20 — Rút gọn và bổ sung chú thích đầu hàm toàn cây

`OL-2026-11-28-X20` yêu cầu rút ngắn phần mở đầu của supervisor và bổ sung các hàm còn thiếu ngoài tệp đã nêu. Phạm vi là 51 tệp JavaScript do dự án sở hữu trong [danh mục X18](../reviews/2026-11-28-x18-function-comment-audit.md), gồm mã chạy, công cụ, đóng gói và kiểm thử.

- Chỉ sửa chú thích. Giữ nội dung chuỗi, mã thực thi, thứ tự chạy, chỉ thị công cụ, giấy phép và tên đã dùng. Đối chiếu token thực thi và cây cú pháp của từng tệp trên đúng revision.
- Mô tả việc hàm thực hiện và điều kiện ảnh hưởng cách dùng. Viết gọn cho hàm đơn giản. Giữ ví dụ hoặc đoạn giải thích ở bước có nhiều điều kiện. Khi các phương thức đã có chú thích riêng, phần trả về của hàm tạo bộ điều phối chỉ cần nêu nhóm công việc.
- Chia việc giữa mã điều phối tài khoản, lõi hỗ trợ, engine, runtime, controller, view, công cụ và test. Dùng 6 Luna Max Fast cho các lượt soạn và 6.2 Sol High cho kiểm độc lập theo X15. `profile_broker.mjs` được kiểm cả ba luồng lấy, gia hạn và nhả quyền dùng thư mục đăng nhập.
- Lập bảng từng tệp theo VCS-07. Quét cú pháp và chạy hồi quy ngoại tuyến trên cây ứng viên và kiểm lại các điểm vào sau tích hợp. Ghi riêng phạm vi đã ký duyệt và phần còn đang xử lý.
