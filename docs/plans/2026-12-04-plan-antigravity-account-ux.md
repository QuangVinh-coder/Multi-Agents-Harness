# Plan cải tiến trải nghiệm quản lý tài khoản Antigravity

| Thuộc tính | Giá trị |
|---|---|
| Ticket / Task ID | `antigravity-account-ux` |
| Trạng thái | `INTEGRATED · READY_FOR_OWNER_UAT` |
| Ngày | 2026-12-04 |
| Track | `Track 2` |
| Threat Tier | `TIER_C` |
| Owner Approval OL-ID | `OL-2026-12-04-A10` |
| Lane | `lane1-antigravity-ux` |
| Nền đối chiếu | `f4f848365d797839d1e7c197e267f29fb5423b8a` |
| Business Graph SHA-256 | `0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9` |
| Chính sách tài nguyên | `CODEX-FIRST` |

Owner mở **Thêm tài khoản → Antigravity** để biết mỗi không gian đang dùng Gmail và gói nào, đặt tên gợi nhớ, dùng lại ô trống hoặc tạo tài khoản mới trong một luồng. Màn hình **Tài khoản và hạn mức** phản ánh cùng thông tin sau khi liên kết. Linux cá nhân nằm trong mục riêng và được bảo vệ ở API xóa. [Quyết định A10](../owner-log/2026-12.md#ol-2026-12-04-a10--cai-tien-ux-lien-ket-tai-khoan-antigravity--dong-bo-gmail--goi-ultraprofree)

## Gate 0 - Evidence basis, Read depth & Ambiguity

### Evidence basis

| Kind | File read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| Research | `docs/research/2026-12-04-antigravity-account-ux-research.md`, R-01–R-04 | Xác định cache RAM, đường ghi Gmail qua nhãn, test cần đổi và phạm vi 14 tệp. | Thiết kế và lập hồi quy | Kết quả khảo sát áp dụng cho `f4f8483`. |
| Owner | `docs/owner-log/2026-12.md`, A10 và các mục gần nhất, đối chiếu A04/A05/A07 ngày 03-12 | A10 chốt tự quét, tái dùng, hiển thị Gmail/gói và tách Linux cá nhân. A07 yêu cầu giữ khả năng liên kết lại. | Chốt nghiệp vụ | Hành vi tự điền Gmail vào nhãn là cách triển khai cũ. Yêu cầu nhận diện và hiển thị Gmail vẫn có hiệu lực. |
| Context | `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md` §19, `docs/handoff/2026-12-03-harness-engineering-governance-and-dynamic-models.md` và `docs/plans/README.md` | Đợt cải tổ trước đã có mốc bàn giao Owner UAT. Chặng 3.2 có bằng chứng riêng về vòng đời WSL2 và `POL-02`/`POL-03`. | Khóa mốc | Ticket mới dùng baseline hiện hành và giữ các ca hồi quy liên quan. |
| Architecture | `docs/architecture/BUSINESS_SPECIFICATION.md`, `docs/architecture/business-graph.json`, `Tools/AIControlPlane/build_architecture_graph.mjs` | Context Manifest trên cả 15 đường dẫn trả 29 REQ `ACTIVE + CURRENT_PHASE`. `--check` hiện trả `exit 0`. | Khóa bao phủ và scope | `REQ-WSL-LIFE` là nghiệp vụ thay đổi. 28 REQ còn lại có baseline và lệnh hồi quy riêng. |
| Governance | `.agents/skills/agent-plan/SKILL.md`, `.agents/rules/codex-execution-contract.md`, `.agents/config/model-policy.json`, Plan cải tổ ngày 03-12 | Schema sử dụng `requirements[]`. `coveredReqIds` và `preservedReqIds` do verifier tính. CE-09 quy định môi trường bằng chứng theo AC. | Thiết kế cổng | Verifier hiện hành đã xác nhận khối dữ liệu bao phủ trong bộ nhớ, với `verified: true`, 29 covered, 28 preserved và 0 lỗi. |
| Risk | `docs/RISK_REGISTER.md`, `.agents/rules/error-ledger.md`, Chặng 3.2 và A07 | Các ca từng lọt gồm đọc credential trước chốt, probe ngắn, relink SQLite/JSON và trình duyệt mở trong sandbox. | Chốt kiểm thử | Giữ ca `read_calls=0`, A07(a/b/c), cập nhật bằng chứng và kiểm trên host đúng quyền. |

Nguồn khảo sát và baseline quản trị. [Báo cáo Researcher](../research/2026-12-04-antigravity-account-ux-research.md) · [Plan Chặng 3.2](2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md) · [Plan cải tổ](2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md)

### Files read in full (C80)

Đã đọc trọn 100% toàn bộ các tệp nguồn dưới 1000 dòng và 100% các hàm/caller/callee/hợp đồng mục tiêu của các tệp monolith trên baseline `f4f8483` (kèm soát soát độc lập bởi Researcher `01a23fe6` & Gate 7 `01a23ff3` / `01a23ff7`):
- Đọc trọn 100% tệp: `docs/research/2026-12-04-antigravity-account-ux-research.md`, `.agents/skills/agent-plan/SKILL.md`, `docs/owner-log/2026-12.md` (`OL-2026-12-04-A10`), `Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx` (534 dòng), `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx` (482 dòng), `Tools/AgentHarness/frontend/src/contracts/account_usage.ts`, `Tools/AgentHarness/frontend/src/styles/desktop.css`, `Tools/AgentHarness/scripts/wsl/harness_wsl_inspect_account.py` (147 dòng), `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` (890 dòng), `Tools/AgentHarness/src/core/safe_file_system_operation.mjs`, `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs`, `Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs`, `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs`.
- Đọc trọn 100% phân hệ mục tiêu & toàn bộ caller/callee liên quan (tệp monolith >1000 dòng, tránh context amplification theo `OL-2026-12-01-X33` / `TW-04`): `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` (toàn bộ vùng quản lý hồ sơ, journal, WSL2 lifecycle, Standby auth, routes dispatch), `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs` (toàn bộ formatter, list, update, delete), `Tools/AgentHarness/src/models/harness_engine.mjs` (`discoverLocalCliAccounts`, `openHarnessDatabase` bootstrap), `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs` (toàn bộ ca A1, UAT 3.2, A07 relink, POL-02/03).
- Tệp mới sẽ tạo: `Tools/AgentHarness/src/core/antigravity_windows_subsystem_ui_cache.mjs`.
- Executor bắt buộc đọc trọn vùng mục tiêu + caller/callee trước khi sửa từng tệp theo `CE-03` / `IDE-05`.

### Owner questions

A10 trả lời các câu hỏi về cách gọi không gian tài khoản, tự quét, đặt tên, thêm tài khoản và tách Linux cá nhân. Chỉ thị ticket chốt thêm bảo vệ API xóa, quyền riêng tư và phân công. Hai hành vi cũ cần đổi theo các chốt này là ghi Gmail vào nhãn và đặt form liên kết kỹ thuật trên mặt chính. Hai hành vi đó có ca hồi quy riêng, cùng đối chứng cho nhãn tùy chọn hợp lệ của API cũ.

Chưa kiểm kê dữ liệu cũ trên máy Owner. Khi kiểm thử nâng cấp, nếu tìm thấy Gmail cũ trong artefact thuộc quyền quản lý của Harness mà phạm vi đã cấp chưa xử lý được, Orchestrator báo đường dẫn đã khử thông tin nhận dạng, ảnh hưởng và phương án trước khi mở rộng phạm vi. Kiểm kê và xử lý mặc định diễn ra trên fixture hoặc bản sao được phép.

## Gate 1 - Context & Milestone boundary

**`Track 2 · TIER_C`.** Một module xuyên suốt React/TypeScript, HTTP Node 24 ESM, runtime/pool, cache bền vững, helper Python WSL và kiểm thử. OAuth Google, dữ liệu Gmail Owner-only và xóa không gian WSL2 quyết định mức `TIER_C`. Quyền truy cập, tính đúng tài khoản và bảo toàn dữ liệu được ưu tiên khi có xung đột với thao tác một chạm.

| Mốc | Đầu ra và điều kiện chuyển |
|---|---|
| M0 · Chốt hợp đồng | Hoàn tất C80, lưu Plan và Context Manifest, kiểm `--verify-plan` trên tệp đã lưu, Gate 7 độc lập đúng SHA của Plan. Lead frontend/backend đối chiếu bảng hợp đồng và Truth Table. Orchestrator ghi STATUS, chỉ mục Plan và handoff, sau đó cấp grant cho lane đúng Allowlist. |
| M1 · Ứng viên thống nhất | Executor chứng minh RED trên nền đã ghim và GREEN trên candidate. Orchestrator xác minh trên host, lưu log định danh revision. Mốc tự kiểm tra trong lane gồm backend/cache trước, sau đó UI và hồi quy xuyên luồng. |
| M2 · Nghiệm thu kỹ thuật | Maintainer đồng bộ đồ thị và hoàn tất Pre-CTO Sync Gate. QA S4 kiểm độc lập và ký `QA_PASS` trên đúng revision sẽ đưa CTO. CTO S5 dùng một lượt cuối để chấm G1–G10. Orchestrator tích hợp theo cơ chế Company trên đúng revision đã ký. |
| M3 · Owner UAT | Owner thực hiện OAuth thật và xác nhận UI với tài khoản chính chủ. STATUS và handoff ghi kết quả kỹ thuật và trạng thái từng mục Owner UAT. Hoàn tất mốc A10 trước khi mở công việc Đồ án 4. |

Context Manifest được chạy với `--impact` trên toàn bộ `plannedFiles`. Các ràng buộc tương lai gồm `REQ-HIST-MVC-R5R9`, `REQ-MP-33`, `REQ-MP-34` và `REQ-MP-UNITY-LIVE`. Giữ ranh giới MVC, hợp đồng vai theo `profileId`, 0 vi phạm BR-026 mới và trung lập VCS. Các mục đã thay thế `REQ-HIST-RATIO-70-30`, `REQ-HIST-X28-ROLES`, `REQ-M4-16` giữ trạng thái hiện hành. Khi kiểm `actualDiff`, dùng lại bộ sinh manifest để phát hiện đường thực thi anh em hoặc thay đổi REQ trước khi ký.

## Gate 2 - Current-code evidence

Đường dẫn trong bảng tính từ `Tools/AgentHarness/`. Các mốc dòng thuộc baseline của Plan.

| File:line | Symbol / caller | Current behaviour | Quy tắc code của stack |
|---|---|---|---|
| `frontend/src/panels/antigravity_wsl_environments.tsx:36`, `:123`, `:353`, `:381` | `buildInspectedEnvironmentLabel`, inspect, submit bind, danh sách | Gmail/gói được dựng thành nhãn, sau đó đưa vào body bind. Màn hình chính dùng tên kỹ thuật và form. Poll OAuth khi `COMPLETED` quét và refresh, chưa tự bind. | React dùng lifecycle abort, một action theo trạng thái và DTO có kiểm tra. |
| `frontend/src/panels/accounts_and_usage.tsx:125`, `:205`, `:324`, `:453` | Discovery generation, ghép hồ sơ và modal | Dùng `profile.accountEmail ?? discovery?.accountEmail`; giá trị `null` có chủ ý có thể nhường chỗ cho discovery cũ. Tiêu đề lấy nhãn trước. Khối native dùng tên kỹ thuật. | Giữ trạng thái thiếu trường khác với `null`, ghép theo `profileId`. |
| `frontend/src/contracts/account_usage.ts:76`, `:110`, `:277` | DTO và type guard | Hồ sơ có `accountEmail`. DTO môi trường có tier, badge và lý do, chưa có dấu thời gian quét, nickname và trạng thái CLI ba giá trị. | Mở rộng tương thích ngược, kiểm enum và kiểu tại biên nhận dữ liệu. |
| `src/controllers/hypertext_transfer_protocol_controller.mjs:270`, `:398`, `:707` | Bảng route, header JSON và discovery | `/create` yêu cầu cả hai tên, chưa có route nickname. Hai đường đọc hồ sơ dùng biên Owner hiện hành. JSON dùng `Cache-Control: no-store`. | Giữ allowlist trường, phân quyền trước khi thực hiện, mã lỗi ổn định. |
| `src/models/harness_engine.mjs:3582`, `:3669` | `discoverLocalCliAccounts` | Đọc hồ sơ đăng ký qua runtime. Có nguồn email cho native Windows và bước ghép riêng trong discovery. | Chỉ bổ sung metadata WSL qua phép chiếu sau xác thực Owner. |
| `src/models/orchestration/orchestration_runtime.mjs:5428`, `:5471`, `:5491`, `:5522`, `:5551` | Journal binding, hàng đợi, cache, list và inspect | Cache là `Map` RAM. List ghép binding và cache. Inspect lưu kết quả sau khi helper trả về. Journal hiện xét `auth_state` để phục hồi binding. | Commit nhất quán, tái xác thực trước commit và có mốc phân biệt commit khi chỉ đổi nhãn. |
| `src/models/orchestration/orchestration_runtime.mjs:5568`, `:5741`, `:5775`, `:5875`, `:6197` | Bind, create, sign-in, delete và ghi hồ sơ | Bind xác minh identity rồi ghi nhãn vào cấu hình và SQLite. Create chọn hai tên do caller cấp. Delete kiểm tên chính xác và tháo binding trước unregister. | Giữ `POL-02`/`POL-03`, chốt xác nhận và kiểm ràng buộc trước tác dụng phụ. |
| `src/models/orchestration/global_account_pool_service.mjs:568`, `:659`, `:705` | Formatter và update profile | Trả `displayLabel` từ hồ sơ SQLite. Route cập nhật chung có thể ghi `display_label`. | Dùng chung chốt nhãn cho các đường ghi WSL, giữ hành vi provider khác. |
| `src/core/safe_file_system_operation.mjs:668` | Mở tệp tạm của atomic write | Mở độc quyền với `0o666`, sau khi ghi mới `fchmod` nếu caller yêu cầu mode. | Áp mode yêu cầu ngay khi tạo và giữ quy trình fsync/rename, dọn tệp tạm khi lỗi. |
| `src/core/antigravity_windows_subsystem_transport.mjs:117`, `:173`, `:417` | List, create, inspect | List chạy verbose và có fallback quiet khi không phân tích được dòng nào. Create đã có tar loại credential. Inspect đọc metadata helper và chuẩn hóa tier. | GET chọn chế độ verbose-only. Luồng vòng đời giữ argv có cấu trúc, timeout và `shell: false`. |
| `scripts/wsl/harness_wsl_inspect_account.py:22`, `:45`, `:142` | Dò binary và đọc `statusLine` | Có `AGY_NOT_FOUND`. Fallback `NO_ACCOUNT_OR_SIGN_IN_REQUIRED` hiện có thể xuất hiện khi hết thời gian chờ. | Chỉ kết luận vắng CLI hoặc tài khoản khi có chứng cứ tương ứng. Giữ ba chốt `/mnt/*`, `.exe`, `MZ`. |
| `test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs:1513`, `:1554`, `:1598`, `:1601`, `:1667` | A1 và UAT 3.2 | Có assertion một lệnh list, Gmail trong nhãn, tar sạch và OAuth/xóa qua fixture. | Giữ assertion list và hành vi vòng đời. Thay assertion tự lưu Gmail bằng kiểm hai GET Owner và kiểm 0 Gmail trên bề mặt lưu chung. |
| `test/test_phase3_mobile_and_approval_banner_playwright.mjs:316`, `:376`; `frontend/src/styles/desktop.css:36`, `:51`, `:55` | Hành trình hai binding và CSS dùng chung | Test thao tác form cũ. CSS đã có flex-wrap, `.tag`, `.tag.accent` và ngắt dòng thẻ. | Tái dùng CSS hiện có. Chỉ bổ sung kiểu cục bộ cho huy hiệu gói và bố cục thẻ nếu kiểm hai theme/viewport cần. |

## Gate 3 - Reachability & Convention fit

### Đường thực thi

1. **Mở và quét.** Từ **Tài khoản và hạn mức → Thêm tài khoản → Antigravity**, `GET /api/account-profiles/antigravity/wsl-environments` ghép runtime state với cache. Khi GET xong, React tuần tự `POST /inspect` cho WSL2 thiếu `inspectedAtUtc`, hiện “Đang nhận diện Gmail & gói…”. Mỗi lượt mở dùng một `AbortController`. Đóng hộp thoại hủy fetch, dừng xếp hàng và bỏ mọi phản hồi đến muộn. Server nhận biết response đã đóng để bỏ commit của lượt quét bị hủy. Helper đang chạy được dọn qua cơ chế hủy hoặc timeout hiện hữu. `Quét lại tất cả` dùng cùng bộ điều phối và `Quét lại gói` dùng cùng đường inspect cho một ô. Ô chưa bind chỉ cập nhật hộp thoại, với 0 lượt `onDiscover(true)` vì inspect đó.
2. **Thêm tài khoản mới.** Nút **+ Thêm tài khoản Antigravity mới** đi qua phân loại ô, tái dùng ô đủ điều kiện hoặc `/create`, rồi `/sign-in`, nhập mã, xác nhận `COMPLETED`, inspect và gọi `/api/account-profiles/antigravity/wsl-bindings`. Trước khi tạo, chờ phân loại các ô có thể tái dùng còn đang được quét. Không gian tái dùng phải chưa bind, có CLI đã xác nhận và có kết quả xác nhận chưa đăng nhập. Server kiểm lại khi bắt đầu sign-in. Dùng `replaceExisting: false` cho ô trống hoặc mới. Mở Google bằng đường OAuth hiện có và giữ link dự phòng khi popup bị chặn. `Đăng nhập Google` trên ô trống dùng cùng đường từ bước sign-in.
3. **Xử lý kết quả OAuth.** Mỗi `loginId` chỉ khởi động tối đa một lượt auto-bind trong UI. Chỉ tiếp tục trên đúng `loginId`, không gian, user và phiên hiện hành. Khi đã `COMPLETED`, quét tài khoản rồi gọi bind qua identity probe hiện hữu. Nếu xác minh tài khoản hoặc bind thất bại, giữ không gian để Owner quét lại hoặc bấm **Dùng tài khoản này**. Khi chỉ thiếu Linux user, mở **Chi tiết kỹ thuật**, giữ bước cần hoàn thành và báo cách điền. Đổi tài khoản dùng `replaceExisting: true`; khi đã xóa phiên cũ và người dùng hủy Google, giữ trạng thái đã gỡ/đã đăng xuất theo kết quả thực.
4. **Liên kết, đổi tên và gỡ.** **Dùng tài khoản này** dùng `detectedLinuxUser` với một thao tác, ưu tiên kiểu bind đã có. **Gỡ khỏi Harness** chỉ tháo binding, để lại phiên Google và metadata hợp lệ để liên kết lại. **Đổi tên gợi nhớ** gọi `/nickname`, cập nhật cache và đồng bộ nhãn khi đã bind. Sau khi commit, lấy dữ liệu Owner mới và cập nhật thẻ ngoài, Sidebar, Composer qua luồng làm mới hiện hữu.
5. **Đăng xuất và xóa.** Hai thao tác qua vòng đời backend hiện hữu, có chốt phiên Owner, tính hợp lệ của không gian, bảo vệ thao tác đang dùng và vô hiệu hóa metadata trước tác dụng phụ WSL. Chỉ xóa toàn bộ entry sau khi unregister thành công. Gỡ/thay/xóa giữ hồi quy A07(a/b/c), nhận dạng đúng user và khả năng phục hồi cấu hình.

### Các quyết định triển khai

**D1. Cache chỉ phục vụ giao diện Owner.** Tạo `antigravity-wsl-ui-cache.json` trong `physicalDataDirectory`. Dùng `schemaVersion: 1` và `entries` là ánh xạ khóa tên distro viết thường theo tên canonical Windows. Mỗi entry có `distributionName`, `detectedLinuxUser`, `accountEmail`, `planTier`, `planBadge`, `hasAntigravityCli`, `inspectReason`, `inspectedAtUtc`, `updatedAtUtc` và `nickname` tùy chọn. Giới hạn bản ghi 512 entry, tệp 1 MiB, email 254 ký tự, Linux user theo validator hiện hữu và `planTier` theo độ dài hữu hạn. Chấp nhận UTC ISO hợp lệ, enum badge và các mã lý do được cho phép. `updatedAtUtc` ghi thời điểm sửa entry. `inspectedAtUtc` ghi thời điểm hoàn thành lượt kiểm tra hợp lệ và giữ nguyên khi chỉ đổi nickname. Đọc cache lỗi cấu trúc hoặc khóa/tên sai như chưa nhận diện. Xác minh tên hiện hữu trước khi dùng entry. Khi đã có binding thì chỉ trả metadata nhạy cảm nếu khớp distro và user Linux của binding hiện hành. Gói không nhận diện được dùng `UNKNOWN` và ẩn huy hiệu tier. Thông tin cache không cấp quyền binding, entitlement hoặc quota.

**D2. Bảo vệ tệp và chống ghi muộn.** Dùng atomic write đồng volume, tệp tạm độc quyền, mode `0o600` ngay trong `openSync` hoặc phương thức tạo tương đương trước byte đầu, fsync và rename. Khóa đường dẫn vật lý, kiểm symlink/reparse point và ACL của thư mục, tệp đích và tệp tạm trên Windows. Nếu không chứng minh được quyền Windows cho nơi lưu, fail-closed trước khi ghi Gmail và báo lỗi đã lọc. Các caller atomic write không truyền mode giữ hành vi mặc định hiện hữu.

Mỗi inspect chụp generation của distro, user và phiên trước khi chạy helper. Sau khi helper trả về, commit dưới hàng đợi vòng đời rồi kiểm lại generation, phiên Owner, user và sự tồn tại của distro. Cùng nền tên nhưng đã xóa hoặc tạo lại là generation mới. `sign-out`, `sign-in` với `replaceExisting: true` và `delete-distribution` nâng generation, xóa Gmail/tier bằng commit bền vững, rồi mới gọi tác dụng phụ liên quan tài khoản. API biểu diễn cache đã xóa bằng `accountEmail: null`, `planTier: null`, `planBadge: 'UNKNOWN'`. Giữ nickname khi distro còn tồn tại. Nếu ghi vô hiệu hóa thất bại, dừng trước tác dụng phụ. Nếu WSL thất bại sau commit, giữ trạng thái Gmail/gói đã xóa, báo lỗi có thể thử lại và yêu cầu inspect mới để xác nhận trạng thái thực. Inspect cập nhật phần metadata trên entry mới nhất để kết quả quét không ghi đè nickname đổi trong lúc probe.

**D3. Phép chiếu Owner và hàng rào lưu trữ.** Hai GET hồ sơ dùng cùng phép chiếu tại biên Owner, theo `profileId` và binding xác thực đang hiệu lực. Chỉ `GET /api/account-profiles` và `registeredProfiles` của `GET /api/accounts/discovered` nhận `accountEmail`, `planTier`, `planBadge`, `nickname` của hồ sơ WSL. Endpoint vòng đời Owner trả metadata cần để dựng hộp thoại. Giữ `no-store`, cùng quyền kiểm project và xét lại phiên sau các bước bất đồng bộ. Loader React xem trường `null` từ dữ liệu mới là giá trị xóa, dùng generation/request order để bỏ discovery và refresh cũ. Chỉ dùng fallback khi trường thực sự vắng và phản hồi còn hiện hành.

UI gửi nickname hợp lệ hoặc để runtime đặt nhãn trung tính. Backend kiểm cả bind, đăng ký từ `bindingId`, cập nhật `displayLabel` và các lần ghi lại binding WSL. Nhãn explicit sạch của caller cũ vẫn hợp lệ. Chủ động từ chối chuỗi chứa email và ký tự điều khiển trên đường ghi nhãn WSL. Không đưa metadata cache vào SQLite, WAL, audit, snapshot, backup, export, trace, log hay SSE `profile-registered`. Formatter chung giữ payload công khai theo hợp đồng hiện có. Giữ logic email Codex hiện hành. Native `antigravity-windows-local` tiếp tục lấy email từ nguồn native đã có và dùng tier `UNKNOWN` khi thiếu dữ liệu đã xác minh.

**D4. Dữ liệu nâng cấp.** Không nâng SQLite `user_version` (giữ nguyên `v30` để không phát sinh `backups/*.bak.db` mới trên DB hiện hành). Xử lý nhãn WSL do phiên bản cũ đã lưu Gmail, kể cả hàng `UNBOUND`, cấu hình binding và journal khôi phục. Nhận dạng các hàng bằng quan hệ WSL/profile directory và dấu vết `physical_dir_key` cũ, giữ ID, digest, lịch sử, FK và tùy chọn điều phối. Đặt nhãn trung tính; lượt inspect có thẩm quyền mới được điền Gmail vào cache hiển thị. Chạy bước làm sạch có thể thử lại trước khi phục vụ view và trước lần ghi snapshot tiếp theo. Với fixture có dữ liệu thật trên byte DB/WAL (và fixture DB phiên bản cũ trước migration), chứng minh bước làm sạch chạy nhất quán trước mọi đường backup/migration dưới quyền giữ DB, với `integrity_check` và kiểm sau restart. Kiểm audit, snapshot và config/journal đã biết theo các cột và trường liên quan, bảo toàn các trường nghiệp vụ.

**D5. Nickname đồng bộ qua lỗi và restart.** Chấp nhận chuỗi đã trim từ 1 đến 80 ký tự Unicode hiển thị được, có thể dùng dấu tiếng Việt và dấu câu thông thường, loại ký tự điều khiển, U+2028/U+2029, ký tự điều hướng ẩn và mẫu email. Chuỗi rỗng sau trim xóa nickname. Khi bind hoặc xóa nickname, dùng nhãn trung tính `Antigravity (Ô #N)` hoặc nhãn trung tính ổn định theo binding. Tính số ô từ hậu tố slot do Harness cấp hoặc thứ tự canonical ổn định cho các ô cũ. Khi chưa bind chỉ ghi cache. Khi đã bind, cập nhật cả `account_profiles.display_label` và `antigravity-wsl-profiles.json.label` trong cùng giao dịch nghiệp vụ — áp dụng thống nhất cho CẢ `POST /wsl-environments/nickname` lẫn `POST /api/account-profiles/update` trên hồ sơ WSL (cùng chốt từ chối email và đồng bộ cả 3 kho!). Tái dùng cơ chế journal/phục hồi đang có với dấu mốc commit phân biệt được kể cả khi `auth_state` giữ nguyên. Nhật ký sửa nickname chỉ chứa phần nhãn đã kiểm tra và định danh cần phục hồi. Khi cấp điện lại, hoàn tất hoặc hoàn tác trước khi GET Owner đọc ba nguồn. Giữ tương thích khi phục hồi journal binding cũ.

**D6. Nguồn mẫu, tên mới và bảo vệ Linux cá nhân.** Xác định `false` từ `AGY_NOT_FOUND` có căn cứ. Helper Python (`harness_wsl_inspect_account.py`) và transport (`antigravity_windows_subsystem_transport.mjs`) BẮT BUỘC phân biệt rõ:
- `NOT_SIGNED_IN`: đã tìm thấy binary `agy` hợp lệ và xác nhận không có phiên đăng nhập hiện hữu (không tìm thấy `antigravity-oauth-token` / `account_metadata.json` / phiên active và `statusLine` không trả email) → đủ điều kiện làm ứng viên ô trống tái dùng (`hasAntigravityCli: true`).
- `INSPECT_TIMEOUT` / `INSPECT_PARSE_FAILED` / `LINUX_USER_NOT_FOUND`: chưa đủ căn cứ kết luận trống → `accountEmail: null`, KHÔNG được tái dùng làm ô trống.
Trong chế độ auto create, chọn WSL2 có `hasAntigravityCli === true` và metadata khớp hoặc qua kiểm tra tối thiểu về binary Linux hợp lệ. Bỏ distro đã được phân loại `false` khỏi tập nguồn tự chọn. Tên tự cấp `Harness-AGY-Slot-<N>` dùng số nguyên dương nhỏ nhất còn trống, so tên không phân biệt hoa thường với toàn bộ distro Windows, kể cả WSL1 và mục bị lọc khỏi UI. Kiểm tên và cấp trong hàng đợi tạo; nếu một tiến trình ngoài Harness vừa chiếm tên, xử lý lỗi trùng và đọc lại danh sách trước khi thử với tên mới. Giữ đường `/bin/tar --one-file-system --exclude` loại credential của mọi user trước `wsl --import` và dọn archive khi kết thúc hoặc lỗi.

**D7. Hoạt động thông suốt ở Standby Mode (`0` dự án mở).** Toàn bộ các endpoint vòng đời và quản lý tài khoản WSL (`GET E`, `POST E/inspect`, `POST E/nickname`, `POST E/create`, `POST E/sign-in`, `GET E/sign-in`, `POST E/sign-in/submit-code`, `POST E/sign-in/cancel`, `POST E/sign-out`, `POST E/delete-distribution`, `POST /api/account-profiles/antigravity/wsl-bindings`, `DELETE /api/account-profiles/antigravity/wsl-bindings/:id`) đều dùng `requireWindowsSubsystemLifecycleOwner(token, input.projectId)` (gắn mặc định `GLOBAL_ACCOUNT_POOL_PROJECT_ID` khi `projectId` vắng ở Standby), bảo đảm không bao giờ trả `ERR_PROJECT_MISMATCH` khi Owner quản lý tài khoản ở màn hình Standby chưa mở dự án.

### API/Data Contract

Tiền tố `E` trong bảng là `/api/account-profiles/antigravity/wsl-environments`. Giữ cơ chế xác thực và mã lỗi phiên/dự án hiện hành. Các đường GET và inspect mở từ UI phải hoạt động qua client thực ở ngữ cảnh Owner mà màn hình hiện hỗ trợ.

| Entry point | Input | Kết quả và điều kiện |
|---|---|---|
| `GET E` | `projectId` tùy ngữ cảnh hiện hành | `200 { environments }`; đúng `[['--list', '--verbose']]`, kể cả danh sách rỗng; ghép metadata cache và state; 0 login, probe, `--exec` hay đánh thức `Stopped` do GET. Các đường khác còn cần fallback quiet tiếp tục dùng lựa chọn hiện hữu. |
| `POST E/inspect` | `distributionName`, `linuxUser?`, `projectId?` | `200 { environment, environments }` theo shape hiện hữu và metadata mới. `hasAntigravityCli` nhận `true`, `false`, `null`; `inspectedAtUtc` nhận ISO UTC hoặc `null`. Khi kết quả thuộc phiên/generation cũ, bỏ commit và trả lỗi xung đột nếu kết nối còn mở. |
| `POST E/nickname` | `distributionName`, `nickname`, `projectId?` | `200 { environment, environments }` sau khi lưu; `400` với nickname sai kiểu, dài quá giới hạn, có ký tự cấm hoặc có email. Chuỗi rỗng xóa nickname. |
| `POST E/create` | `auto?: boolean`, `sourceDistributionName?`, `newDistributionName?`, `projectId?` | Hai tên tường minh giữ đường hiện hữu, status và response cho API/test cũ. Khi thiếu ít nhất một tên hoặc dùng `auto: true` chỉ với một phần payload, server tự điền phần thiếu và kiểm phần đã cung cấp. Hai tên đầy đủ ưu tiên nhánh tường minh. Sai kiểu trả `400`. Auto thiếu nguồn trả `400 ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_NO_TEMPLATE_AVAILABLE`, hướng dẫn “Chưa tìm thấy không gian đã cài Antigravity để tạo ô mới. Hãy cài Antigravity trong một không gian riêng rồi quét lại.” |
| `POST E/sign-in`, `GET E/sign-in`, `POST E/sign-in/submit-code`, `POST E/sign-in/cancel`, `POST E/sign-out` | Giữ hợp đồng hiện hành | OAuth chính chủ qua `agy` CLI, mã chỉ truyền trong phiên tiến trình và request hiện hành. Mỗi distro tối đa một phiên OAuth sống. Các bước thay/đăng xuất đồng bộ generation và cache trước khi đổi tài khoản. |
| `POST E/delete-distribution` | `distributionName`, `confirmDistributionName`, `projectId?` | Với tên trùng canonical, nếu phân loại `false` trả `400 ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED`, trước tháo binding, xóa cache hoặc unregister. Nếu chưa xác minh, yêu cầu quét để có bằng chứng phù hợp trước khi xóa. Chỉ gọi unregister cho WSL2 Antigravity hợp lệ, với chốt xung đột đang dùng hiện hành. |
| `POST /api/account-profiles/antigravity/wsl-bindings` | `distributionName`, `linuxUser`, tùy chọn hiện hành | Giữ `201` khi liên kết thành công và đường gỡ hiện hành. Luồng chính tự dùng user phát hiện được. Probe hiện hữu quyết định danh tính và eligibility. |
| `GET /api/account-profiles`, `GET /api/accounts/discovered` | Query hiện hành | Giữ cấu trúc, thứ tự và quota/model. Bổ sung metadata Owner theo D3. Với profiles WSL đã vô hiệu hóa metadata, trả giá trị xóa tường minh. |

Áp dụng JSCC và VCS cho Node ESM, kiểu rõ ràng và type guard cho TSX, dùng helper Python hiện hữu. Kiểm đường đóng gói production trên Windows Portable, với `0 node_modules` và `0` bước build lúc chạy.

## Gate 4 - Edge cases & UX Parity Matrix

### Edge cases — Data Edge-Case Truth Table

| Case | Input / State | Expression / Rule | Expected |
|---|---|---|---|
| R03-01 | GET có distro `Stopped`, cache hợp lệ | Chỉ list verbose, ghép theo tên canonical | `200`, đúng một argv `[['--list', '--verbose']]`, trả Gmail/gói đã nhớ. |
| R03-02 | GET rỗng hoặc verbose không có dòng hợp lệ | Chế độ verbose-only của GET | Danh sách rỗng theo hợp đồng; 0 quiet/inspect. |
| R03-03 | Cache hỏng, sai version, quá cỡ, sai key/user hoặc không đọc an toàn được | Bỏ phần dữ liệu lỗi, từ chối ghi khi không bảo đảm quyền | Metadata chưa nhận diện; giữ danh sách từ runtime; 0 interop hoặc credential read phát sinh từ GET. |
| R03-04 | WSL2 chưa quét, WSL1, WSL2 đã có `inspectedAtUtc` | Hàng đợi tự quét lọc theo WSL2 chưa quét | Một request đang chạy mỗi lần; không quét WSL1 hoặc mục đã có dữ liệu hợp lệ. Đóng hộp thoại dừng lượt kế và bỏ response cũ. |
| R03-05 | `AGY_NOT_FOUND` đã xác nhận / timeout / thiếu Linux user | Ánh xạ `false` / chưa kết luận / `LINUX_USER_NOT_FOUND` | `false` vào mục Linux khác; lỗi tạm có đường thử lại; thiếu user tự bung kỹ thuật. |
| R03-06 | Có ô chưa bind, CLI thật, đã xác nhận chưa đăng nhập | Chọn tái dùng trước, kiểm lại ở sign-in | 0 import, `replaceExisting: false`; ô đã có phiên hoặc chưa xác minh bị loại khỏi tập tái dùng. |
| R03-07 | Hết ô trống, có mẫu hợp lệ; Windows có tên trùng khác hoa thường | Tạo qua hàng đợi, so với toàn bộ tên Windows | Mỗi yêu cầu tạo thành công nhận tên `Harness-AGY-Slot-<N>` duy nhất, tar sạch trước import. |
| R03-08 | Mọi nguồn auto thuộc WSL1, Linux cá nhân hoặc chưa xác minh | Thiếu nguồn đủ điều kiện | `400` mã `NO_TEMPLATE_AVAILABLE`, 0 tar/import. Hai tên tường minh hợp lệ vẫn chạy đường cũ. |
| R03-09 | Google `COMPLETED` lặp, popup bị chặn hoặc bind lỗi | Theo `loginId` và generation, giữ link Google | Tối đa một auto-bind. Popup bị chặn vẫn có link. Lỗi bind để lại ô phục hồi được. |
| R03-10 | Inspect đang chờ, sau đó sign-out / replace / delete | Đổi generation và commit xóa metadata trước tác dụng phụ | Phản hồi cũ không ghi cache hay cập nhật UI. Sign-out/replace giữ nickname. Delete thành công xóa entry. |
| R03-11 | Xóa lỗi sau khi cache đã xóa danh tính | Giữ entry chưa nhận diện và nickname; kiểm runtime | Hiện lỗi tiếng Việt và kết quả thực. Thử lại chỉ tác động đúng distro còn tồn tại. |
| R03-12 | Linux cá nhân gọi API xóa với tên xác nhận đúng | `hasAntigravityCli === false` | `400` đúng mã bảo vệ, 0 unregister và 0 tháo binding. UI không có nút xóa. |
| R03-13 | Xác nhận UI sai hoặc gọi API bằng `XOA` thay tên canonical | UI so `XOA`/tên hợp lệ; API luôn cần xác nhận canonical | Nút bị khóa khi UI nhập sai. API trực tiếp từ chối token UI; đúng tên canonical và đủ quyền mới được xóa. |
| R03-14 | Nickname có chữ Việt / `""` / có điều khiển hoặc email | Validate trước giao dịch | Lưu tên / xóa tên và dùng nhãn trung tính / `400` và giữ dữ liệu cũ. |
| R03-15 | Đổi nickname bound gặp lỗi ở từng bước ghi hoặc bị kill rồi restart | Quyết định hoàn tất/hoàn tác bằng dấu mốc commit | Cả cache, JSON binding và SQLite về cùng phiên bản; không ghi Gmail qua journal. |
| R03-16 | Hai GET trả trễ khác thứ tự; dữ liệu mới chứa `null` | Ghép theo phiên hiện hành và quyền ưu tiên của `null` | Gmail/gói cũ không xuất hiện trở lại. SSE và non-Owner có 0 Gmail WSL. |
| R03-17 | Dữ liệu phiên bản cũ có `Gmail (gói)` hoặc hàng `UNBOUND` | Làm sạch có thể chạy lại trước khi xuất dữ liệu | Bảo toàn binding hợp lệ, ID, lịch sử và FK; 0 chuỗi email mẫu trong DB/WAL/audit/snapshot do bản nâng cấp quản lý. |

### UX Parity Matrix

Kiểm ở desktop `1440×900` và mobile `390×844`, cả Dark và Light. Kiểm bằng chữ nhìn thấy, cây truy cập, số nút hành động chính, trạng thái nút, payload API và tác dụng cuối.

| Bề mặt / trạng thái | Nội dung nhìn thấy | Hành động và bằng chứng |
|---|---|---|
| Đầu hộp thoại | **+ Thêm tài khoản Antigravity mới**. “Harness dùng lại ô trống nếu có. Nếu cần, Harness tạo không gian riêng trong khoảng một phút, mở Google để bạn đăng nhập, rồi nhận diện Gmail, gói và liên kết tài khoản.” | Mở **Tùy chọn kỹ thuật** để chọn bản mẫu và đặt tên kỹ thuật. Form kỹ thuật giữ kiểm tra tên và đường tạo tường minh. |
| Tiêu đề danh sách | `Quét lại tất cả`; trạng thái nền “Đang nhận diện Gmail & gói…” | Khi quét đang chạy, gộp lượt quét và tránh gửi trùng. Hiện tiến độ theo ô. |
| Đã liên kết | **Tiêu đề chính luôn là Gmail** (`accountEmail`) kèm **huy hiệu gói nổi bật** (`ULTRA` / `PRO` / `FREE`); nếu có `nickname` thì hiện nhãn gợi nhớ gọn ngay bên cạnh/bên dưới (đúng Quyết định 3 của A10); trạng thái `Đang dùng trong Harness` | Một nút chính **Gỡ khỏi Harness**. Hoàn tất cập nhật danh sách ngoài. |
| Đã đăng nhập, chưa liên kết | Cùng quy tắc tiêu đề (**Gmail + huy hiệu gói**, `nickname` bổ sung kèm); trạng thái `Sẵn sàng liên kết` | Một nút chính **Dùng tài khoản này**. Một chạm nếu có user. Thiếu user thì hướng dẫn trong kỹ thuật. |
| Ô trống đã xác nhận | **Tiêu đề chính luôn là `Ô trống #N — Chưa đăng nhập`**; nếu có `nickname` thì hiện bổ sung ngay dưới; trạng thái `Chưa đăng nhập` | Một nút chính **Đăng nhập Google**. |
| Đang nhận diện hoặc chưa xác minh | Nhãn trung tính nếu thiếu tên/email, `Đang nhận diện…` khi chạy và lý do ngắn nếu chưa xác minh được | Hiện nút theo hành động hợp lệ của trạng thái. Khóa thao tác khi bận hoặc chưa đủ căn cứ để thực hiện; để **Quét lại gói** hoặc cấu hình user trong mục mở rộng. |
| Tùy chọn thẻ | `<details>` **Tùy chọn khác** gồm `Quét lại gói`, `Đổi tên gợi nhớ` với form inline, `Đổi tài khoản Google`, `Đăng xuất`, `Xóa không gian` khi đủ điều kiện | Các thao tác phụ nằm trong mục thu gọn, áp dụng theo trạng thái. **Chi tiết kỹ thuật** lồng bên trong chứa tên nội bộ, ví dụ `Harness-Antigravity-Test-A`, `WSL 2 · Stopped` và `User Linux`. Tự mở mục cha và mục con khi `LINUX_USER_NOT_FOUND`. |
| Linux cá nhân | Mục thu gọn cuối hộp thoại **Môi trường Linux khác trên máy (không cài Antigravity)** | 0 nút xóa, liên kết hoặc đổi tài khoản Google cho mục đã phân loại `false`. |
| Hộp xác nhận xóa | Gmail hoặc `Ô trống #N`, tên gợi nhớ nếu có, cảnh báo “Thao tác này sẽ xóa toàn bộ dữ liệu trong không gian này.” | Nhập `XOA`, tên hiển thị hoặc tên kỹ thuật khớp mục đã chọn. UI gửi `confirmDistributionName` chính xác theo tên canonical, với xác nhận gắn vào đúng thẻ. |
| Tài khoản và hạn mức | **Tiêu đề chính ưu tiên Gmail** kèm **huy hiệu gói nổi bật (`ULTRA` / `PRO` / `FREE`)** (và hiển thị thêm tên gợi nhớ nếu Owner đã đặt; khi chưa có Gmail mới fallback sang nhãn trung tính); Gmail hiện đúng một lần không lặp | Kiểm cập nhật sau bind, đổi tên, quét lại, gỡ, F5 và restart. Giữ quota, model và tùy chọn thao tác theo `profileId`. |
| Khối native | **Antigravity mặc định trên Windows**, giải thích ngắn dùng tài khoản đã đăng nhập trên máy | Giữ luồng liên kết/account native và cách phản hồi khi chưa đăng nhập. Ẩn thông tin binary ở mặt chính. |

Mặt chính có 0 chuỗi `WSL 2`, `distro`, `Distro mẫu`, `Tên distro mới`, `User Linux`, kể cả nhãn truy cập và lỗi được hiển thị. Huy hiệu tier có chữ nhìn thấy và đủ tương phản ở cả hai theme. Tên/email dài xuống dòng trong thẻ, nút bấm còn truy cập bằng bàn phím và không tràn ngang.

## Gate 5 - Old tests & New tests

Các AC kỹ thuật đều bắt buộc. Dòng có nhiều `requiredVerifierKinds` dùng `requireAllVerifierKinds: true`. Kiểm fixture làm RED/GREEN cho nhánh tất định và lỗi hiếm. Với AC `REAL_RUNTIME`, nộp thêm evidence đúng loại trên server, browser, DB hoặc WSL thật theo từng dòng.

| AC | `requiredEnvironment` | `requiredVerifierKinds` | `evidenceClass` | Điều kiện đạt và bằng chứng |
|---|---|---|---|---|
| `AC-AGY-UX-01` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `VISUAL_PARITY` | `RUNTIME_SYSTEM_VERIFICATION` | Đạt toàn bộ mục kiểm UI áp dụng trong UX Parity Matrix tại hai viewport và hai theme. Bao gồm 3 badge có chữ, một nút chính trong mỗi trạng thái hành động, 0 thuật ngữ kỹ thuật ở mặt chính, mục kỹ thuật bung đúng và tiêu đề native mới. Lưu DOM/assertion và ảnh đã che Gmail thật. |
| `AC-AGY-UX-02` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION`, `CLI_PROCESS_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | GET chỉ một argv list verbose, `Stopped` vẫn `Stopped` sau GET. Mở modal quét tuần tự ô chưa biết, mức đồng thời tối đa 1. Đóng khi đang quét không phát sinh lượt tiếp theo. Sau quét thành công, F5 và restart server trả metadata cũ từ đĩa, 0 inspect nền lặp cho ô đã có kết quả. Nộp trace argv, DB/server lifecycle và DOM. |
| `AC-AGY-UX-03` | `REAL_RUNTIME` | `BACKEND_INTEGRATION`, `WEB_REAL_SERVER_SMOKE` | `RUNTIME_SYSTEM_VERIFICATION` | Hai GET Owner trả metadata đồng nhất và `no-store`. Non-Owner không lấy được, SSE 0 Gmail WSL. Kiểm nâng cấp và cài sạch bằng email canary, tìm 0 lần trong nhãn dùng chung, DB/WAL, audit, snapshot và artefact lưu chung ở D3/D4. Xác minh mode trước byte đầu trên POSIX, ACL Windows, tệp lỗi và ba ca inspect đến muộn sau sign-out/replace/delete. Kiểm `integrity_check` và kiểm lại sau restart. |
| `AC-AGY-UX-04` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION` | `RUNTIME_SYSTEM_VERIFICATION` | Đổi và xóa nickname từ UI cho một ô chưa bind và một ô đã bind. Trước và sau khi đặt/xóa nickname, Gmail luôn là tiêu đề chính kèm huy hiệu gói; nickname hiện bổ sung khi có và biến mất khi xóa (`""`) với nhãn bền vững trung tính. Sau refresh/restart, hai GET và UI khớp; tên bound khớp cả ba kho (qua cả `/nickname` lẫn `/api/account-profiles/update`). SQLite/JSON không đổi khi nickname sai. Kiểm crash tại các biên commit và đọc lại đúng kết quả. |
| `AC-AGY-UX-05` | `REAL_RUNTIME` | `BACKEND_INTEGRATION`, `CLI_PROCESS_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Ô trống phù hợp tạo 0 import. Khi hết ô, auto create tạo một không gian tên hợp lệ với tar loại credential trước import. Fixtures kiểm tên trùng khác hoa thường, hai yêu cầu đồng thời, thiếu nguồn trả đúng lỗi và 0 import, rollback/cleanup khi lỗi, đường hai tên cũ giữ kết quả. Kiểm một lượt tar/import và đọc runtime state trên host với không gian thử biệt lập được phép. |
| `AC-AGY-UX-06` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION`, `DESKTOP_OS_INTERACTION` | `RUNTIME_SYSTEM_VERIFICATION` | UI tách Linux cá nhân và có 0 nút xóa ở mục này. POST trực tiếp với tên đúng trả `400` và 0 unregister. Trên không gian Antigravity thử được phép xóa, xác nhận sai khóa nút; `XOA` hợp lệ gửi tên canonical, unregister đúng một mục, cache mất đúng entry sau restart. Kiểm tên gần giống và lỗi khi không gian đang được sử dụng. |
| `AC-AGY-UX-07` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION`, `CLI_PROCESS_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Dùng hai không gian thử đã đăng nhập hợp lệ để bấm **Dùng tài khoản này** với một lần bấm mỗi thẻ, kiểm `201`, Gmail/gói đồng bộ và Accounts/Sidebar/Composer qua F5 và restart. Gỡ rồi gắn lại đạt A07(a/b/c), giữ cấu hình khi trả lỗi. Các nhánh OAuth `COMPLETED` lặp, timeout, hủy, popup bị chặn, thiếu user và bind lỗi có fixture hồi quy riêng. |
| `AC-AGY-UX-08` | `REAL_RUNTIME` | `WEB_BROWSER_E2E`, `DESKTOP_OS_INTERACTION`, `CLI_PROCESS_E2E` | `OWNER_UAT_PENDING` | Owner dùng tài khoản chính chủ chạy **+ Thêm tài khoản Antigravity mới** hoặc **Đăng nhập Google** trên ô thử, hoàn tất Google và thấy tự nhận diện Gmail/gói rồi tự liên kết. Thử **Đổi tài khoản Google** trên ô thử của Owner và xác nhận Gmail cũ biến mất, Gmail mới khớp phiên sau restart. Ghi xác nhận của Owner và revision đã dùng, với Gmail/mã OAuth đã che. Trạng thái chờ là `UAT_PENDING`; ký kỹ thuật không thay cho xác nhận Owner. |

### RED → GREEN và kiểm hồi quy

| Bộ test | RED cần xác lập trên `f4f8483` | GREEN và đối chứng trên candidate |
|---|---|---|
| `test_phase3_stage32_multi_account_watchdog_and_hardening.mjs` | Cache mất sau restart, đường bind tự lưu Gmail, thiếu nickname và auto create, Linux cá nhân chưa được bảo vệ ở API. | Phủ R03-01–17 ở backend theo phạm vi. Giữ A1, `POL-02`/`POL-03`, A07(a/b/c), quota/Watchdog, F-24, Remote v29 và RK-032. |
| `test_phase3_mobile_and_approval_banner_playwright.mjs` | Fixture ở cùng hành trình xác nhận còn form kỹ thuật cũ, thiếu hành động một chạm và thiếu đồng bộ tiêu đề. | Cập nhật thao tác qua UI mới, giữ hai binding, F5, sidebar/composer, gỡ, Mobile và Global Approval Banner. Phủ đóng modal khi quét, lỗi thông dụng, form inline và xác nhận xóa. |
| `test_phase3_desktop_contracts.mjs` | Hợp đồng thiếu enum/nullable và các điểm nối mới. | Guard DTO, cột dữ liệu và wiring, gồm `null` xóa metadata, lý do hợp lệ và tier không xác minh. |

Chạy RED trên bản sao hoặc checkout rời đúng base, với harness test và fixture tương ứng. Ghi hash nguồn, log assertion kỳ vọng và chứng minh lỗi đến từ hành vi cũ. GREEN chạy cùng điều kiện với candidate. Kiểm trên host bằng headless Edge được phép qua loopback, thư mục dữ liệu cô lập và `HARNESS_OPEN_BROWSER=0`. Trước kiểm WSL thật, xác nhận Windows, WSL2, Python 3, `agy` Linux hợp lệ, đủ dung lượng và không gian thử được cấp quyền. Kiểm cặp vắng CLI và có CLI, case xóa chỉ dùng không gian thử đã xác định quyền. Duy trì kiểm `POL-02` `read_calls=0` và `POL-03` chặn binary Windows. Các bước dùng OAuth thật hoặc tài khoản Owner đi theo AC-08.

Chạy từ gốc kho mã trên candidate.

```powershell
npm run typecheck:frontend
npm run build:frontend
node --test Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs
node --test Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs
node --test Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs
node --test Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs
node --test Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs
node --test Tools/AgentHarness/test/test_phase2_compliance_and_providers.mjs
node --test Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs
$env:HARNESS_TEST_OFFLINE = '1'
node --test Tools/AgentHarness/test/test_harness_end_to_end.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
node Tools/AIControlPlane/build_architecture_graph.mjs --check
```

Thực thi các `regressionCommand` còn lại trong `plan-coverage`, gộp lệnh trùng và gắn log với từng REQ. Dùng Windows Portable đã build cho Clean-Room và kiểm Edge trên cùng package SHA-256. Smoke đi qua khởi động, xác thực, trang tài khoản, hồ sơ native, model, Chat/Sidebar/Composer và Remote/Mobile trong phạm vi các suite hiện hành. Mỗi AC áp kết quả đúng môi trường, test skip hoặc thiếu môi trường được ghi theo trạng thái thực.

Khóa Plan SHA, `candidateRevision`, package SHA và log SHA-256 trong gói bằng chứng. Chạy cổng hiện hành với đường dẫn gói tiêu chí, gói kết quả và revision thực.

```text
node Tools/AIControlPlane/acceptance_evidence_gate.mjs --criteria <criteria.json> --evidence <evidence.json> --revision <candidateRevision>
```

Cổng kỹ thuật đòi `PASS` cho AC-01–07. AC-08 giữ `UAT_PENDING` cho đến khi Owner xác nhận. Bằng chứng lấy từ server/host thật phải nhận dạng được phiên bản build đang phục vụ. Nếu phải lùi ứng viên, rollback mã và đồng bộ lại ba kho từ trạng thái sạch đã xác minh. Giữ các không gian đã tạo để Owner quyết định tiếp; không dùng unregister làm rollback tự động.

## Gate 6 - Plan fix consistency

Đây là Plan đầu tiên. Mỗi `## Plan fix N` sau này phải có `### Plan fix consistency` rà Decisions D1–D6, API/Data Contract, Truth Table, UX Parity Matrix, 8 AC, `plannedFiles`, quyền Owner và mọi ca giữ nghiệp vụ. Khi sửa contract hoặc phạm vi đã được rà, cập nhật Context Manifest và chuyển lại Gate 7 cho phần ảnh hưởng trước khi cấp lượt tương ứng. Bảng sửa lỗi lưu finding ID, chiến lược đã thử, kết quả RED/GREEN và revision. Sau hai lần QA trượt liên tiếp hoặc khi có `TRADEOFF_CONFLICT`, Orchestrator dừng vòng thường và chuyển phân xử theo luật Company. Giới hạn một lượt CTO cuối của A10 không tự gia hạn; nếu cần phân xử hoặc lượt bổ sung, Orchestrator trình Owner trước khi dùng thêm quota Gemini.

## Allowed Files

Grant sản phẩm của `lane1-antigravity-ux` khóa tối đa **15 tệp mã nguồn** sau. `desktop.css` nằm trong manifest để bao phủ tác động và chỉ dùng cho điều chỉnh nhỏ của badge và bố cục Antigravity khi cần. Các lớp `.tag`, `.tag.accent`, `.action-row` và `.desktop-card` hiện có đủ nền cho việc tái sử dụng.

**Đầu ra build tĩnh `Tools/AgentHarness/frontend/dist/` (tracked trong Git & đóng gói vào Portable):** Vì Vite tự động xóa/sinh lại tên tệp asset đổi hash (`index.html`, `.vite/manifest.json`, `assets/index-*.js`, `assets/index-*.css`), đầu ra `Tools/AgentHarness/frontend/dist/` KHÔNG sửa tay trong nhánh ảo mà được build tất định bởi `npm run build:frontend` trên host (trên đúng revision sau tích hợp/overlay kiểm thử), khóa chung vào `candidateRevision` trước khi đóng gói Clean-Room Portable, chạy Playwright Edge và bàn giao QA S4 / CTO S5 (không cần sửa `package_windows.mjs`). Tách công việc Maintainer (`docs/architecture/*.json`) và hồ sơ Orchestrator khỏi grant sản phẩm.

| # | Đường dẫn | Mục đích |
|---|---|---|
| 1 | `Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx` | Modal, hàng đợi quét, luồng thêm tài khoản, hành động theo trạng thái. |
| 2 | `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx` | Ghép metadata Owner, thẻ ngoài và câu chữ native. |
| 3 | `Tools/AgentHarness/frontend/src/contracts/account_usage.ts` | DTO, enum và guard tương thích. |
| 4 | `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs` | Route, request schema, ánh xạ lỗi và quyền ở biên HTTP. |
| 5 | `Tools/AgentHarness/src/models/harness_engine.mjs` | Discovery Owner và nối phép chiếu chung. |
| 6 | `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` | Vòng đời, fencing, nhãn, giao dịch và phép chiếu Owner. |
| 7 | `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs` | Ràng buộc nhãn WSL và cập nhật hồ sơ. |
| 8 | `Tools/AgentHarness/src/core/antigravity_windows_subsystem_ui_cache.mjs` | Tệp mới cho cache, schema và lưu bền vững. |
| 9 | `Tools/AgentHarness/src/core/safe_file_system_operation.mjs` | Tạo tệp tạm với mode yêu cầu trước khi ghi. |
| 10 | `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` | List chỉ đọc, phân loại CLI và tái dùng đường create an toàn. |
| 11 | `Tools/AgentHarness/scripts/wsl/harness_wsl_inspect_account.py` | Metadata CLI, phân biệt vắng binary với kết quả chưa đủ căn cứ. |
| 12 | `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs` | RED/GREEN backend, privacy, khôi phục và vòng đời. |
| 13 | `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs` | Hành trình UI và hồi quy Desktop/Mobile. |
| 14 | `Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs` | Kiểm DTO và hợp đồng frontend/backend. |
| 15 | `Tools/AgentHarness/frontend/src/styles/desktop.css` | Kiểu cục bộ tối thiểu nếu kiểm UI yêu cầu. |

## Bảng phân công Pha 2 — Recommended model/effort per milestone (Delegation Briefs)

| Vai / mốc | Cấu hình `CODEX-FIRST` | Đầu ra và quyền |
|---|---|---|
| Orchestrator / M0–M3 | Phiên điều phối đang giữ khóa | Quản lý Plan, grant, STATUS, handoff và bằng chứng host. Kiểm hạn mức theo CPG-02 trước mỗi lượt; giữ phạm vi đã giao. |
| Tech Lead frontend/backend / M0 | Xác nhận hợp đồng theo phân công của Orchestrator | Ký các entry point, shape/null, quyền, thứ tự commit và expected results trước khi mở lane. |
| Executor / M1 | `codex:gpt-6.2-sol-high`, Fast **ON** | Một lane `lane1-antigravity-ux`, độ khó cao, chỉ ghi các tệp trong Allowlist trên nhánh ảo. Bàn giao ứng viên, diff, RED/GREEN và ca khôi phục. |
| Maintainer / M2 | `codex:gpt-6.2-sol-high` hoặc Orchestrator/Maintainer chạy script tất định | Đồng bộ artefact `docs/architecture/` trên ứng viên; `node Tools/AIControlPlane/build_architecture_graph.mjs --check` phải `exit 0` trước Pre-CTO Sync Gate. Nếu đồ thị nghiệp vụ đổi SHA, cập nhật chứng cứ và mở lại cổng Plan áp dụng trước khi ký. |
| QA độc lập S4 / M2 | `codex:gpt-6.2-astra-high`, phiên sạch, khác model với Executor | Kiểm ứng viên đúng revision, ưu tiên `TIER_C`, ghi phát hiện theo AC, đối chiếu preserved REQ và ký `QA_PASS` khi đủ. |
| CTO độc lập S5 / M2 | `gemini:gemini-4-neon-xhigh`, phiên sạch, khác hãng với Executor và QA | Dùng đúng **một lượt review cuối**, sau `QA_PASS`, G8/Pre-CTO Sync Gate và kiểm bản kê hash. Chấm G1–G10 trên đúng revision. |
| Owner / M3 | Tài khoản thật do Owner thao tác | Xác nhận AC-08 và nghiệp vụ A10. |

Orchestrator xác nhận khóa, phiên sạch, đúng model, ngân sách và quyền host trước khi mở phiên. Hết quota Codex thì lưu checkpoint và thực hiện theo quyết định Owner. Quota Gemini Ultra dành cho lượt CTO cuối và Đồ án 4.

## Gate 7 - Independent Plan Scan

Orchestrator lưu Plan vào `docs/plans/2026-12-04-plan-antigravity-account-ux.md`, giữ nguyên baseline của lượt kiểm và cấp lượt Researcher độc lập Pha 1 sau khi C80 hoàn tất. Researcher đối chiếu SHA của bản Plan, 15 đường dẫn, danh sách REQ, quyền Owner, recovery nâng cấp và khả năng đo từng AC. Chứng cứ Gate 7 gắn đúng nội dung Plan dùng để mở grant.

Đã xác minh khối bao phủ với `verifyPlanCompleteness` trên nội dung cung cấp trong bộ nhớ, cả lần gọi thường lẫn lần truyền `plannedFiles` như lúc cấp grant. Kết quả `verified: true`, `needsSemanticGate7Audit: false`, `coveredReqIds` có 29 mục và `preservedReqIds` có 28 mục. Sau khi lưu bản Markdown, chạy CLI dưới đây để xác nhận đầu ra trên đúng tệp và lấy `planSha256` thực. Bash/PowerShell chỉ cần chạy từ gốc repo.

```text
node Tools/AIControlPlane/build_architecture_graph.mjs --verify-plan docs/plans/2026-12-04-plan-antigravity-account-ux.md
```

Kỳ vọng `exit 0`, SHA đồ thị đúng A10, 29 covered, 28 preserved. Tập `coveredReqIds` là toàn bộ `reqId` trong JSON; `preservedReqIds` là các mục có disposition `PRESERVED_UNCHANGED`.

```json plan-coverage
{
  "businessGraphSha256": "0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9",
  "plannedFiles": [
    "Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx",
    "Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx",
    "Tools/AgentHarness/frontend/src/contracts/account_usage.ts",
    "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs",
    "Tools/AgentHarness/src/models/harness_engine.mjs",
    "Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs",
    "Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs",
    "Tools/AgentHarness/src/core/antigravity_windows_subsystem_ui_cache.mjs",
    "Tools/AgentHarness/src/core/safe_file_system_operation.mjs",
    "Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs",
    "Tools/AgentHarness/scripts/wsl/harness_wsl_inspect_account.py",
    "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs",
    "Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs",
    "Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs",
    "Tools/AgentHarness/frontend/src/styles/desktop.css"
  ],
  "requirements": [
    { "reqId": "REQ-ARCH-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node Tools/AIControlPlane/build_architecture_graph.mjs --check" },
    { "reqId": "REQ-CORE-CHAT", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs" },
    { "reqId": "REQ-GOV-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-02", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-GOV-03", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs" },
    { "reqId": "REQ-GOV-04", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_architecture_graph.mjs" },
    { "reqId": "REQ-GOV-05", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs" },
    { "reqId": "REQ-GOV-06", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-07", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-08", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs" },
    { "reqId": "REQ-GOV-09", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs" },
    { "reqId": "REQ-GOV-10", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-HIST-JSCC-BR026", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node Tools/AIControlPlane/scan_javascript_rules.mjs" },
    { "reqId": "REQ-HIST-M2", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs" },
    { "reqId": "REQ-HIST-M3-FOUNDATION", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_foundation.mjs" },
    { "reqId": "REQ-HIST-M3-UX", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_user_experience_endpoints.mjs" },
    { "reqId": "REQ-HIST-MERGE-RULES", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-HIST-MVC-R0R4", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_browser_interface.mjs" },
    { "reqId": "REQ-HIST-X29A", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-LEARN-PROACTIVE", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_architecture_graph.mjs" },
    { "reqId": "REQ-M4-12", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs" },
    { "reqId": "REQ-M4-14", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs" },
    { "reqId": "REQ-M4-18", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs" },
    { "reqId": "REQ-QA-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-QA-02", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-REL-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs" },
    { "reqId": "REQ-REMOTE-V29", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs" },
    { "reqId": "REQ-UNITY-READY", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:f4f848365d797839d1e7c197e267f29fb5423b8a", "regressionCommand": "node --test Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs" },
    { "reqId": "REQ-WSL-LIFE", "disposition": "MODIFY", "acIds": ["AC-AGY-UX-01", "AC-AGY-UX-02", "AC-AGY-UX-03", "AC-AGY-UX-04", "AC-AGY-UX-05", "AC-AGY-UX-06", "AC-AGY-UX-07", "AC-AGY-UX-08"], "ownerOlId": "OL-2026-12-04-A10" }
  ]
}
```