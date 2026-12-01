**Tôi đề xuất duyệt kiến trúc ba gốc `models/`, `views/`, `controllers/`, giữ `src/server.mjs` làm điểm khởi động Portable, và chia refactor thành các lát có thể kiểm thử độc lập.** Câu hỏi của Owner là hợp lý. Cây tám thư mục của Orchestrator cho biết tác giả dùng những kỹ thuật nào, nhưng Owner vẫn phải đoán xem “bấm gửi chat”, “duyệt lane” hay “hoàn tác file” đi qua đâu. Đây chính là vấn đề A31 yêu cầu giải quyết. [Yêu cầu A31 và A01](D:/Multi-Agents-Harness/docs/owner-log/2026-11.md:705)

**Tôi chưa khuyến nghị duyệt R0–R4 nguyên bản.** Có ba điểm đủ quan trọng để sửa plan trước khi giao Executor:

1. **`company-integrate` hiện không biểu diễn được việc xóa một file baseline.** Lời hứa “dọn sạch `src/core/` ở lát cuối” thiếu cơ chế thực thi.
2. **`83/83` là kết quả nghiệm thu lịch sử của năm bộ test.** Bộ M3.1 kiểm tra filesystem, crash và rollback nằm ngoài phép cộng này. Đúng phần rủi ro nhất của refactor lại có thể bị bỏ sót.
3. **CDP trên nhánh ảo có thể chạy frontend ứng viên cùng backend từ main.** Khi cả HTTP và vị trí module browser đổi, một kết quả xanh như vậy chưa chứng minh revision sắp đóng gói hoạt động. [Company merge](D:/Multi-Agents-Harness/.agents/skills/agent-orchestrate/scripts/company_merge.mjs:266) · [STATUS](D:/Multi-Agents-Harness/docs/STATUS.md:11) · [Fixture CDP](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:36)

Tôi rà checkout `main@dc129aa`, đọc được hai bộ chuẩn gốc của Do an 3 và chạy `node --check` bằng Node `v24.14.0` trên cả **31 file JS/ESM** trong `src`, `scripts`, `test`. Cả 31 qua kiểm tra cú pháp. Tôi không chạy suite, CLI provider, CDP hay đóng gói vì các bước đó tạo dữ liệu hoặc khởi chạy tiến trình. `83/83` và Clean-Room `100%` dưới đây là bằng chứng đã ghi trong repo. Không có file nào được sửa trong lượt review này. [Trạng thái nghiệm thu](D:/Multi-Agents-Harness/docs/CONTEXT_CONTINUITY.md:9)

## 1. Điều Orchestrator chẩn đoán đúng và điều cần sửa

| Nhận định | Kết quả rà trên đĩa |
|---|---|
| `src` có 25 file, `core/` có 20 file nằm phẳng | **Đúng.** Vấn đề là các file có lý do thay đổi rất khác nhau lại nằm cạnh nhau. Chẳng hạn `instance_lock` quản lý một bản ứng dụng đang chạy, `worker_supervisor` quản lý tiến trình worker, còn `rollback_journal` quản lý phục hồi thay đổi trên đĩa. [Instance lock](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/instance_lock.mjs:89) · [Worker](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/worker_supervisor.mjs:21) · [Journal](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:653) |
| 11.415 dòng code, 17 dòng comment, 19 file không comment | **Cách đếm sai.** Đếm dòng vật lý bằng `splitlines()` cho **11.390 dòng**, gồm cả dòng trắng, HTML, CSS và SQL. Ba file lớn là **3.212 / 1.763 / 697** dòng. Chênh lệch đúng một dòng mỗi file phù hợp với việc tính thêm phần rỗng sau newline cuối. Có **16 dòng bắt đầu bằng `//` trong 4 file**, nên **21/25** file không có loại comment này. Nếu coi mọi dòng bắt đầu bằng `*` là comment sẽ đếm nhầm CSS `* { box-sizing: border-box; }`. [CSS dòng 21](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/styles.css:21) · [Dòng cuối engine](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:3212) · [Dòng cuối app](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1763) · [Dòng cuối server](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:697) |
| Ba “God Files” | **Engine và app nên được tách. `server.mjs` cần tách có chọn lọc.** Engine gom session, project, task, grant, timeline, remote, quota và vòng đời orchestration. `mount()` của app sở hữu cả state, mạng, render và các panel. Với server, khoảng 138 dòng từ 429 đến trước 567 là policy khai báo. Chỗ đáng ưu tiên hơn số dòng là thứ tự kiểm quyền và hai HTTP listener dùng chung engine. [Engine API](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2722) · [Browser mount](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:506) · [Server policy](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:429) · [HTTP dispatch](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:339) |
| Hệ thống cần design pattern | **Đã có pattern đang phục vụ hành vi thật.** Engine trả về một Facade. VCS có Adapter. SSE có publish/subscribe, replay và backpressure. Model policy đã quyết định slot/Fast. Journal có preimage, xác minh và phục hồi sau crash. Nên gọi tên và giải thích các cơ chế ấy. Gọi WAL là “Command” không giúp Owner tìm được ai giữ `runId`, ai được rollback, hoặc trường hợp nào phải giữ file Owner vừa sửa. [Facade](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2722) · [VCS](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/vcs_adapter.mjs:21) · [SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/event_stream.mjs:45) · [Policy](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/model_policy.mjs:163) · [Rollback](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:653) |
| Tạo trước nhiều Service, năm Repository, thêm `policies/`, `config/`, `infrastructure/` | **Quá sớm.** `integrateLane()` kiểm revision, đọc QA/CTO, ghi lane, ghi task và audit trong cùng một giao dịch. Chia thành nhiều repository tự quản transaction sẽ làm hành vi này khó kiểm chứng hơn. Repository chỉ đáng thêm khi có một nhóm truy vấn dùng chung và caller vẫn kiểm soát được toàn bộ giao dịch. Đây cũng là tinh thần UCC-17, UCC-22, UCC-25. [Giao dịch tích hợp](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:1679) · [UCC-17](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:164>) · [UCC-22](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:246>) · [UCC-25](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:268>) |

Một điểm nên giữ từ đề xuất cũ là **bảo toàn các module có hợp đồng tốt**. `rollback_journal.mjs` dài 710 dòng, nhưng có một trách nhiệm rõ và có ca crash thực. `startup_doctor.mjs` chỉ dài 27 dòng, nhưng cũng có đầu vào, kết quả và caller riêng. Áp một ngưỡng LOC chung để quyết định tách hai file này sẽ dẫn tới hai quyết định kém. [Ca crash và phục hồi](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-1-foundation.mjs:1326) · [Startup Doctor](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/startup_doctor.mjs:7)

## 2. Ba thư mục MVC nên hoạt động thế nào

**Vì sao Owner không nhìn thấy MVC trong cây cũ?** “Model” đã bị trải ra `services`, `repositories`, `policies`, `adapters`, `infrastructure`. “View” mang tên `public`. “Controller” nằm dưới `presentation` ở server và lại xuất hiện trong `public/js` ở browser. Người thiết kế đã chọn hai tiêu chí phân loại khác nhau cho cùng một cây. Người đọc phải biết trước thiết kế mới tìm được file.

| Phương án | Khi Owner lần theo một thao tác | Đánh đổi |
|---|---|---|
| MVC thuần, ba thư mục phẳng | Dễ tìm giao diện ở `views` và điểm nhận yêu cầu ở `controllers` | `models` sẽ chứa từ câu SQL đến khóa Windows, CLI, journal và luật QA. Sau một thời gian nó trở thành `core/` hiện tại với tên mới. |
| Tám gốc của Orchestrator | Người quen kiến trúc backend có thể tìm theo kỹ thuật | Một thao tác qua nhiều thư mục. `services/orchestration`, `adapters`, `policies` và `infrastructure` đều là vị trí có vẻ hợp lý cho worker hoặc CLI. |
| **Ba gốc MVC, chia nhánh theo công việc bên trong Model** | Mở `controllers` để tìm đầu vào, `models` để tìm quyết định và thay đổi trạng thái, `views` để tìm thứ người dùng nhìn thấy | Phải phân biệt controller Node và browser, đồng thời khai báo chính xác module nào browser được tải. Đây là chi phí có thể kiểm bằng test. |

**Luồng đọc trong 10 giây:** Owner bấm **Gửi** → `controllers/browser/chat_controller.js` thu nội dung và session hiện tại → `controllers/http.mjs` xác thực và chọn thao tác → Model ghi task/message hoặc chạy CLI → kết quả về qua HTTP/SSE → `views/workspace_view.js` vẽ. Khi điều tra **“vì sao không được tích hợp lane?”**, mở `models/task_lanes.mjs`; khi điều tra **“vì sao giữ file Owner sửa?”**, mở `models/workspace/rollback_journal.mjs`. Hai câu hỏi khác nhau dẫn tới hai nơi rõ ràng. Luồng chat hiện tại gửi qua mailbox, còn streaming CLI thuộc M4.1. [Chat hiện tại](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:924) · [Điểm vào lane](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:283) · [Chat M4.1 trong draft](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:52)

### Cây đích đề xuất

Đây là cây **sau khi hoàn tất refactor và thu hồi đường dẫn cũ**, chưa tính file tính năng M4. Có **36 file sản phẩm**, tăng ròng 11 so với hiện tại, ba thư mục gốc và ba thư mục con. `server.mjs` ở gốc vì launcher, npm, smoke và CDP đều có hợp đồng với đường dẫn này. [Launcher](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:10) · [npm start](D:/Multi-Agents-Harness/Tools/AgentHarness/package.json:7) · [Clean-room](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:39)

```text
Tools/AgentHarness/src/
├── server.mjs
├── models/
│   ├── harness_engine.mjs
│   ├── harness_db.mjs
│   ├── project_context.mjs
│   ├── task_lanes.mjs
│   ├── review_timeline.mjs
│   ├── account_usage.mjs
│   ├── remote_operations.mjs
│   ├── orchestration/
│   │   ├── runtime.mjs
│   │   ├── model_policy.mjs
│   │   ├── profile_broker.mjs
│   │   ├── usage_probes.mjs
│   │   ├── worker_supervisor.mjs
│   │   ├── harness_supervisor.mjs
│   │   ├── steering_router.mjs
│   │   ├── integration_receipt_bridge.mjs
│   │   ├── event_stream.mjs
│   │   ├── storage_janitor.mjs
│   │   └── startup_doctor.mjs
│   └── workspace/
│       ├── fs_safe.mjs
│       ├── data_dir_resolver.mjs
│       ├── instance_lock.mjs
│       ├── vcs_adapter.mjs
│       ├── stack_adapter.mjs
│       ├── workspace_isolation_a31.mjs
│       ├── three_way_sync.mjs
│       └── rollback_journal.mjs
├── views/
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── workspace_view.js
│   └── panels.js
└── controllers/
    ├── http.mjs
    ├── remote_access.mjs
    └── browser/
        ├── workspace_controller.js
        └── chat_controller.js
```

Trong cây này, `server.mjs` lắp ghép tài nguyên, chọn data dir, lấy khóa, khởi động và đóng ứng dụng. `models` sở hữu hành vi và dữ liệu có thẩm quyền. `controllers/http.mjs` sở hữu hợp đồng HTTP. Hai controller browser sở hữu thao tác và vòng đời request. `views` dựng DOM từ dữ liệu và callback được truyền vào. **Thư mục được đặt tên theo vai trò; quyền được phục vụ qua HTTP vẫn phải khai báo theo từng asset.** Có file browser trong `controllers/browser/` không đồng nghĩa toàn bộ `controllers/` là public. [Ranh giới static hiện tại](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:354)

### Ánh xạ đủ 25 file hiện tại

Các đường dẫn trong bảng tính từ `Tools/AgentHarness/src/`. Tách file ở đây có nghĩa là chuyển cả trách nhiệm, các biến trạng thái liên quan và caller của nó.

| File hiện tại | Đích và trách nhiệm |
|---|---|
| `server.mjs` | Giữ `server.mjs` cho bootstrap, CLI, khóa và export `createHarnessServer`. `controllers/http.mjs` nhận route, body, auth, MIME và lỗi. `controllers/remote_access.mjs` giữ listener companion, Host, QR và vòng đời Remote. Policy mặc định đóng gói đi cùng `models/orchestration/model_policy.mjs`. [Bootstrap](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:628) |
| `db/harness_db.mjs` | `models/harness_db.mjs`. Giữ một nơi cho phiên bản schema, migration, seed, transaction, fencing và checkpoint. |
| `core/harness_engine.mjs` | `models/harness_engine.mjs` giữ facade, session/auth, khởi tạo và đóng. `project_context` nhận scan, inheritance và phục hồi context. `task_lanes` nhận task, voice draft, grant, mailbox, verdict, integrate. `review_timeline` nhận timeline/archive và shadow diff. `account_usage` nhận quota, probe và failover. `remote_operations` nhận daemon, KeepAwake và approval. `orchestration/runtime` nhận factory `createOrchestration`. [Biên factory có sẵn](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2737) |
| `core/harness_ux_helpers.mjs` | Catalog và `mergeRulesAndSkills` vào `models/project_context.mjs`. QR, Host và phát hiện địa chỉ mạng vào `controllers/remote_access.mjs`. Hai nhóm có caller và lý do thay đổi riêng. [Merge](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_ux_helpers.mjs:72) · [Host](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_ux_helpers.mjs:212) |
| `core/data_dir_resolver.mjs` | `models/workspace/data_dir_resolver.mjs` |
| `core/fs_safe.mjs` | `models/workspace/fs_safe.mjs` |
| `core/instance_lock.mjs` | `models/workspace/instance_lock.mjs` |
| `core/vcs_adapter.mjs` | `models/workspace/vcs_adapter.mjs` |
| `core/stack_adapter.mjs` | `models/workspace/stack_adapter.mjs` |
| `core/workspace_isolation_a31.mjs` | `models/workspace/workspace_isolation_a31.mjs`. Giữ tên để thay đổi vị trí và thay đổi thuật ngữ không lẫn trong một lần review. |
| `core/three_way_sync.mjs` | `models/workspace/three_way_sync.mjs` |
| `core/rollback_journal.mjs` | `models/workspace/rollback_journal.mjs` |
| `core/model_policy.mjs` | `models/orchestration/model_policy.mjs`. Giữ validation/Fast và nguồn fallback Portable có thể đối chiếu với policy repo. |
| `core/profile_broker.mjs` | `models/orchestration/profile_broker.mjs` |
| `core/usage_probes.mjs` | `models/orchestration/usage_probes.mjs` |
| `core/worker_supervisor.mjs` | `models/orchestration/worker_supervisor.mjs` |
| `core/harness_supervisor.mjs` | `models/orchestration/harness_supervisor.mjs` |
| `core/steering_router.mjs` | `models/orchestration/steering_router.mjs` |
| `core/integration_receipt_bridge.mjs` | `models/orchestration/integration_receipt_bridge.mjs` |
| `core/event_stream.mjs` | `models/orchestration/event_stream.mjs`. Runtime giữ một instance và vòng đời của nó. Lớp HTTP chuyển stream cho response. |
| `core/storage_janitor.mjs` | `models/orchestration/storage_janitor.mjs` |
| `core/startup_doctor.mjs` | `models/orchestration/startup_doctor.mjs`. Việc chẩn đoán vẫn phải chạy được khi chưa cấu hình M3.2. [Ngoại lệ `doctor`](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2613) |
| `public/index.html` | `views/index.html`. Giữ URL `/` và `/index.html`. |
| `public/styles.css` | `views/styles.css`. Giữ URL `/styles.css`. |
| `public/app.js` | `views/app.js` là entry tương thích. `workspace_view.js` nhận view model và DOM chính. `panels.js` dựng nội dung panel. `controllers/browser/workspace_controller.js` giữ login, project hiện tại, kết nối SSE, hủy request và vòng đời panel. `chat_controller.js` giữ gửi, phục hồi và chuyển phiên hội thoại. [State hiện tại](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:498) · [Vòng đời panel](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1300) |

**Vị trí cho M4 đã đủ rõ mà chưa phải tạo file trống.** M4.1 đặt `chat_stream_runner.mjs` ở `models/orchestration/`, `diff_rollback_service.mjs` ở `models/workspace/`; history, Stop và diff đi qua HTTP controller hiện có. M4.2 đặt `worker_log_streamer.mjs` cạnh worker, pending changes cạnh VCS, phần trình bày ở `views/panels.js`. Tôi sẽ sửa draft trước khi duyệt tên `power_ops_service.mjs`: compact, MCP, phê duyệt lệnh và thống kê usage có quyền và dữ liệu khác nhau. Có thể mở rộng module đang sở hữu từng hành vi để giữ trần lane. [Lane 2A](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:51) · [Lane 3A](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:72)

## 3. Các bẫy phải giải quyết trong plan

### Engine, SQLite và worker

| Mức | Điều dễ hỏng | Điều phải giữ hoặc chứng minh |
|---|---|---|
| **Cao** | **Một engine có nhiều loại state với vòng đời khác nhau.** `LIVE_PROBE_CACHE` ở cấp module còn được circuit breaker đọc. `agyProbeInFlight` thuộc một engine. `probePromises` thuộc một orchestration. `usage_probes` có cache riêng theo provider và thư mục xác thực vật lý. | Mỗi state có đúng một chủ sở hữu. Wrapper cũ và đường dẫn mới cùng trỏ về một implementation. Kiểm hai yêu cầu đồng thời, refresh thất bại rồi thử lại, và close khi probe còn chạy. Sao chép module để “tương thích” có thể nhân đôi cache và số lần gọi CLI. [Cache dùng chung](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:349) · [Circuit breaker đọc cache](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:1355) · [Probe theo engine](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2631) · [Cache vật lý](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/usage_probes.mjs:294) |
| **Cao** | **Tách SQL sai có thể commit nửa thao tác.** `withImmediateTransaction()` gọi `fn()` rồi `COMMIT` đồng bộ. Nếu refactor callback thành `async`, promise được trả trước khi phần sau `await` hoàn thành. `projectInheritance` còn có bước trả lại Map khi transaction cập nhật context/audit lỗi. | Giữ callback transaction đồng bộ. Giao dịch thuộc toàn bộ thao tác nghiệp vụ. Bảo toàn `clientRequestId` và các hash cũ khi mở lại dự án khác, cùng quy tắc xóa task còn worker, receipt hoặc archive. [Transaction](D:/Multi-Agents-Harness/Tools/AgentHarness/src/db/harness_db.mjs:302) · [Khôi phục Map](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:773) · [Idempotency cũ](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:1087) · [Xóa task](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:1139) |
| **Cao** | **Đóng app có thứ tự.** Server bắt đầu đóng engine, dừng nhận kết nối, chờ thay đổi Remote đang chạy. Orchestration đóng SSE, chờ worker, supervisor, janitor và probe, sau đó đóng broker. Engine đóng DB ở `finally`. Janitor còn có kết nối DB riêng. | Giữ `close()` gọi lặp được; kiểm đóng khi đang stream và khi bật/tắt Remote. Tách theo factory và truyền phụ thuộc cụ thể. Một `context` toàn cục chứa mọi thứ chỉ chuyển God File thành God Object. [Server close](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:404) · [Engine close](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2596) · [Runtime drain](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:3196) · [Janitor DB](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/storage_janitor.mjs:20) |
| **Cao** | **Đổi thư mục không cần đổi schema.** DB hiện từ chối version `>24`, kiểm lại version trong transaction, thực hiện migration cũ rồi mới seed. Test hiện dùng **25 làm phiên bản tương lai bị từ chối** và so cả hash DB sau lỗi. | Mọi revision refactor giữ v24. M4.1 mới nâng v25, chuyển ca “quá mới” lên v26 và thêm fixture v24 có dữ liệu mở lại hai lần. M4.2 làm tương tự cho v26. Bản M3.3 từ chối DB v25, nên rollback chương trình sau migration cần bản sao DB tương ứng. [Mở và nâng DB](D:/Multi-Agents-Harness/Tools/AgentHarness/src/db/harness_db.mjs:332) · [Test version và hash](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-2-orchestration.mjs:419) |
| **Cao với M4** | **Dự án đang mở trên UI và dự án của runtime là hai định danh cần đối chiếu.** Orchestration băm `realpath(repoRoot)` lúc khởi tạo và từ chối `requestedId` khác. Browser băm đường dẫn project đang chọn, có xử lý chữ hoa/thường Windows và SHA-256 dùng được trên LAN HTTP. | Thêm ca khởi động ở A, mở B, gửi chat hoặc yêu cầu diff cho B. Plan phải chỉ ra runtime nào phục vụ B, hoặc trả trạng thái nào khi B chưa có runtime. Tuyệt đối tránh lấy workspace A để xử lý yêu cầu B. [Runtime project ID](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2737) · [Kiểm project](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:2923) · [Browser project ID](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1056) |

Có hai điểm M4 cần ghi thành tiêu chí nghiệm thu ngay khi sửa draft:

- **Diff/rollback cần chứng minh quan hệ `laneId → projectHash → integration runId → journal`.** `integrateLane()` của luồng cũ tạo receipt trong SQLite và từ chối lane vật lý. Luồng vật lý xác minh Merkle/Company receipt. `rollbackIntegrationRun()` lại cần đúng `dataDir`, `projectHash`, `runId`, `mainDir` và journal. Trong `src`, tôi thấy các định nghĩa three-way/rollback nhưng không thấy route hiện hành nối chúng thành hành vi “rollback lane”. Cần kiểm lane cũ, lane chưa có run, revision cũ và trường hợp `COMPLETED_WITH_SKIPS`; UI phải báo file nào được giữ vì Owner đã sửa. `RK-032` vẫn mở. [Tích hợp legacy](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/harness_engine.mjs:1684) · [Receipt vật lý](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/integration_receipt_bridge.mjs:167) · [Định vị journal](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:80) · [Kết quả có skip](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:709) · [RK-032](D:/Multi-Agents-Harness/docs/RISK_REGISTER.md:9)
- **Live chat và live log cần đường dữ liệu mới.** Worker hiện chạy `detached: true`, `stdin` là pipe nhưng bỏ `stdout/stderr`. SSE phát theo `projectId`, còn session dùng để thu hồi kết nối. Khi cursor hết hạn, browser hiện chỉ tải lại profile và trạng thái orchestration. M4 cần phân phát chunk đúng task/run, nạp bù từ history sau `resync-required`, chống hiển thị trùng sau reconnect, và chứng minh Stop thu hồi đúng tiến trình. Giữ giới hạn ring 2 MiB, client 512 KiB và che secret trước lần ghi/phát đầu tiên. [Worker spawn](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/worker_supervisor.mjs:255) · [Phạm vi phát SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/event_stream.mjs:45) · [Cursor hết hạn](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/event_stream.mjs:94) · [Browser resync](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1115)

### HTTP, browser và Portable

**1. Tách `app.js` có thể làm mất màn hình đăng nhập trên điện thoại ngay từ module thứ hai.** HTML đã dùng `type="module"`, nhưng server chỉ phục vụ `/`, `/index.html`, `/app.js`, `/styles.css`. Trên Remote, browser cần tải toàn bộ module khởi động trước khi có Bearer. Public route còn so đường dẫn gốc với pathname đã chuẩn hóa. File mới chỉ chạy được khi **URL import, MIME, public allowlist và đường dẫn vật lý** cùng đúng. [HTML entry](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/index.html:16) · [Static map](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:35) · [Remote guard và MIME](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:339)

Tôi chọn **bảng URL → file cố định** cho số module browser nhỏ trong cây đích. Giữ `/app.js` là URL chính; khai báo rõ từng module con và một URL chuẩn cho mỗi module. Giữ Host/peer/companion guard trước static, `nosniff` và MIME JS. Với URL asset ổn định giữa hai lần nâng Portable, thêm chính sách revalidate hoặc `no-store` để tránh ghép JS cũ và mới. Hiện static chỉ đặt `Content-Type` và `nosniff`; `no-store` đã có ở JSON/SSE và tôi không thấy CSP trên HTML/static. Nếu thêm CSP, kiểm bằng CDP trên login, SSE, QR và composer resize. Đây là thay đổi hành vi có tiêu chí riêng. Đồng thời kiểm đường dẫn ngoài bảng, đường dẫn chuẩn hóa và liên kết/junction Windows nếu cho phép đọc asset từ cây có thể bị thay đổi. [Static headers](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:371) · [JSON headers](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:83) · [Remote asset tests](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ux-api.mjs:239)

**2. Ca 6 kiểm cả mã nguồn được trả về và hành vi import.** M2 import `buildWorkspaceViewModel` trực tiếp từ đường dẫn vật lý. HTTP `/app.js` phải chứa literal `export function buildWorkspaceViewModel` và không khớp `/doan3|m15/i`. Test khác import `buildUiActionPayload`; guard `typeof document` giúp Node import app mà không mount DOM. Một dòng `export { buildWorkspaceViewModel } from ...` có thể đúng ESM nhưng vẫn làm Ca 6 đỏ. Trong chuyển tiếp, giữ wrapper có khai báo hàm thật ở entry phục vụ qua HTTP, chuyển test import vật lý đúng lúc, và mở rộng kiểm credential cho **toàn bộ graph JS public**. Giữ regex chỉ trên wrapper sẽ tạo một kết quả xanh vô nghĩa. [Import vật lý](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:9) · [Ca 6](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:374) · [Export thứ hai](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:770) · [DOM guard](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1759)

**3. Controller browser phải sở hữu một vòng đời kết nối cho mỗi workspace.** UI đang giữ session, draft, worker, conflict và network riêng. Khi đổi project, nó hủy kết nối cũ, kiểm đối tượng đích sau `await`, gửi `Last-Event-ID` và hủy reader. Tách `drawChat()` dễ hơn tách `mount()`. Lát đầu nên di chuyển hàm dựng DOM; lát tiếp mới di chuyển state và listener cùng nhau. Ca nghiệm thu là đổi A → B khi A còn phản hồi, logout/login lại, mở/đóng panel rồi reconnect. Việc reload thấy HTML và nút Gửi chưa kiểm được các lỗi này. [Workspace state](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:498) · [Hủy kết nối](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1051) · [Replay và hủy reader](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:1120)

**4. HTTP có nhiều hợp đồng ngoài route.** Có route cần session, route cần Owner, kiểm riêng cho orchestration, `doctor` được chạy khi thiếu M3.2 và SSE trả `null` sau khi đã nhận response. Server còn xếp hàng thao tác bật/tắt Remote và xử lý riêng trường hợp yêu cầu tắt đến từ chính socket companion. Giữ toàn bộ trật tự đó trong HTTP controller. Ngoài ra, `readBody` hiện đọc JSON với trần **1 MiB**, trong khi draft cho phép ảnh dán tới **5 MiB**. M4.1 cần hợp đồng body riêng cho attachment, giới hạn theo byte thật và test cả hai ngưỡng. Nâng trần chung sẽ đổi mọi API. [Router và SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:315) · [Tắt companion](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:141) · [Giới hạn body](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:93) · [Attachment M4.1](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:55)

**5. Portable có ba hợp đồng riêng: đường dẫn khởi động, nội dung gói và hành vi chạy ngoài repo.** Launcher gọi Node từ `PATH` tại `%~dp0src\server.mjs`. Packager copy đệ quy `src` và `scripts`; manifest tính hash cả *tên đường dẫn lẫn nội dung*. Vì vậy di chuyển file trong `src` thường không cần sửa bộ copy, nhưng bắt buộc tạo manifest mới. Packager không làm sạch `outDir` có sẵn: file cũ còn sót cũng có thể được đưa vào manifest hợp lệ. Gói ứng viên phải được tạo vào thư mục trống và kiểm thêm **danh sách file mong đợi**. Khi chạy ngoài repo còn phải kiểm fallback policy vì gói không mang `.agents/config`. [Packager](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:77) · [Hash manifest](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:85) · [Fallback policy](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:567)

Clean-room kiểm hash, restart và state SQLite rất đáng giữ. Tuy nhiên smoke mặc định assert `2.0.0`, `CANDIDATE_PRE_CTO`, ticket M2, revision `HEAD`, rồi import `createHarnessServer` từ gói. CDP Ca 20b.5 mới spawn CLI Portable. Hai bằng chứng trả lời hai câu hỏi khác nhau; smoke mặc định không tự chứng minh artifact `FINAL_RELEASE` mang đúng revision và chữ ký. [Metadata smoke](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:30) · [Restart SQLite](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:160) · [CLI từ gói](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:693)

### Sáu bộ test phải xuất hiện trong bảng nghiệm thu

| Bộ test | Ràng buộc cần giữ khi đổi cây |
|---|---|
| `test-harness-e2e.mjs` | Import vật lý app/engine, regex trên HTTP, clean-room và CLI thật. Một số ca dùng `process.cwd()` để tìm `.agents` và script cấp grant. Chạy từ gốc repo. `npm test` hiện chỉ chọn bộ này. [Ca LOCAL_CLI](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:422) · [Phụ thuộc cwd](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:745) · [npm script](D:/Multi-Agents-Harness/Tools/AgentHarness/package.json:8) |
| `test-m3-1-foundation.mjs` | Dựng URL động `../src/core/<name>.mjs` và kiểm tên export; có ca kiểm launcher, crash, file Owner sửa và WAL dở. Tìm-thay các dòng `import ... from` sẽ bỏ sót. [Loader động](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-1-foundation.mjs:33) · [Launcher](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-1-foundation.mjs:408) · [Crash](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-1-foundation.mjs:1326) |
| `test-m3-2-orchestration.mjs` | Import trực tiếp server, DB và 13 module `core` ở đầu file. Kiểm fencing, schema-too-new, SSE theo byte/project và close stream. [Imports](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-2-orchestration.mjs:16) · [SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-2-orchestration.mjs:815) |
| `test-m3-3-stacks.mjs` | Có cả import tĩnh và động cho stack, engine, workspace, three-way. Giữ hỗ trợ Unity `.meta`, Python và Native trong adapter đa dự án. [Imports](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-stacks.mjs:7) · [Stack markers](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-stacks.mjs:65) |
| `test-m3-3-ux-api.mjs` | Cố định bốn asset Remote, Host và hành vi đăng nhập; còn kiểm inheritance sau restart, xóa session và giữ verdict không liên quan. Bổ sung danh sách module public và giữ các ca từ chối. [Remote](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ux-api.mjs:239) · [Inheritance sau restart](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ux-api.mjs:585) · [Verdict](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ux-api.mjs:736) |
| `test-m3-3-ui-cdp.mjs` | Khi nhánh thiếu packager, fixture copy `src`/`scripts` của main và chỉ phủ `src/public` của nhánh. Phải dựng fixture từ **đúng baseline cộng toàn bộ diff ứng viên**, xác nhận các file đã di chuyển thực sự đến từ revision đang chấm. Thiếu browser sẽ `skip`; báo riêng PASS và SKIP. [Ghép fixture](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:36) · [Browser skip](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:347) |

## 4. Chuẩn code, comment và scanner

### Những luật JSCC đáng ban hành

| Giữ từ chuẩn Owner | Điều chỉnh cho Node.js và browser |
|---|---|
| Ưu tiên đúng đắn → rõ ràng → nhất quán → bảo trì. Tên tiếng Anh nói đúng vai trò. | Giữ thuật ngữ giao thức quen thuộc như `HTTP`, `URL`, `CLI`, `SSE`, `DB`, `id`. Dùng tên rõ ở ranh giới như `projectId`, `candidateRevision`, `authDirectory`; đừng đổi tên field trên wire, SQL hay SSE chỉ để qua scanner. [UCC-01/02](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:15>) |
| Một module có trách nhiệm rõ và phụ thuộc có hướng. | Browser dùng HTTP/SSE; Model không import View. Cho phép module lắp ghép truyền `publish`, `clock`, `resolveLaunchSpec` hoặc tài nguyên cần dùng. Giữ SQL cạnh nghiệp vụ khi điều đó giúp đọc và kiểm toàn bộ giao dịch. [UCC-31](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:346>) · [Worker factory hiện tại](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/worker_supervisor.mjs:21) |
| Đặt tên cho giới hạn có ý nghĩa vận hành. | Nên đặt tên cho TTL, timeout, giới hạn byte, retry và version schema. Cho phép literal chuẩn như HTTP `403`, SQL `SELECT 1`, tọa độ SVG và dữ liệu fixture tại nơi dễ đọc. Chuyển hết sang `harness_constants.mjs` sẽ buộc người review nhảy file để hiểu một route. [SSE limits](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/event_stream.mjs:5) |
| Hàm quá dài, nhiều tầng hoặc nhiều tham số là tín hiệu review. | Dùng `35 dòng / 3 tầng / 4 tham số` để hỏi “có hai trách nhiệm khác nhau không?”. SQL schema, bảng route và cleanup cần nhìn đủ thứ tự. Cho phép callback/arrow ngắn và options object có nghĩa. Cấm lambda trong JS sẽ làm bảng route và event listener khó đọc hơn. [UCC-35/36](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:392>) · [Bảng route](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:249) |
| Có danh mục pattern để các agent dùng chung thuật ngữ. | Duyệt Facade, Adapter, Policy và publish/subscribe vì code đã có đối tượng sử dụng. Mô tả WAL bằng hợp đồng phục hồi của nó. Đưa Repository vào khi chỉ ra được nhóm truy vấn và transaction owner cụ thể. Không cần class, base class hoặc interface giả lập chỉ để có tên pattern. [UCC-37](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/coding-convention.md:420>) |

**`scan-js-rules.mjs` nên có phần chặn nhỏ và đáng tin.** Tôi sẽ đặt ở `Tools/AIControlPlane/`, chạy bằng Node thuần, in `file:line`, mã luật và lý do. Chặn lỗi cú pháp, import tĩnh tương đối không resolve, cạnh phụ thuộc chắc chắn sai như browser import `node:` hoặc Model import View, và module browser cần tải nhưng thiếu trong bảng asset. Với `innerHTML`/`outerHTML`/`insertAdjacentHTML` và `shell: true`, chỉ chặn khi xác định được vị trí sử dụng thực sự; nếu mới có regex thô thì báo để review. Test nhỏ cho chính scanner phải phân biệt code với comment, chuỗi, regex và fixture chứa mẫu cấm. Giữ `scan-secrets` chuyên trách. Không dùng kết quả scanner để kết luận “không thể XSS”, “an toàn đường dẫn” hay “rollback đúng”. [DOM builder](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:267) · [Spawn có argv riêng](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/vcs_adapter.mjs:36) · [Phạm vi bằng chứng của secret scanner](D:/Multi-Agents-Harness/Tools/AIControlPlane/scan-secrets.mjs:14)

**Để advisory cho reviewer:** độ dài, nesting, số tham số, viết tắt, mức độ dễ đọc, chọn pattern và chất lượng tiếng Việt. Không dùng tỷ lệ comment làm cổng QA. Bộ chuẩn VCS gốc đã bỏ yêu cầu comment dày đặc, còn quy tắc Company quy định cách xử lý phát hiện `TIER_A` sau `QA_PASS` và khi đủ `TIER_C`. [VCS-05](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/vietnamese-comment-standard.md:82>) · [Ba chốt của Owner](D:/Multi-Agents-Harness/AGENTS.md:23)

### Comment tiếng Việt nên giúp Owner đọc quyết định nào?

| Mức | Dùng ở đâu | Ví dụ phù hợp với code hiện tại |
|---|---|---|
| **0 — tên đã đủ nghĩa** | Getter, gán field, thêm CSS class, guard hiển nhiên | Không cần diễn giải `if (!token)` hoặc `return rows`. |
| **1 — caller dễ dùng sai** | Contract đồng bộ/async, kết quả đặc biệt, ownership, điều kiện retry | Trên `withImmediateTransaction`: *“Hàm gọi lại phải hoàn tất đồng bộ. Giao dịch được commit ngay khi hàm trả về.”* [Transaction](D:/Multi-Agents-Harness/Tools/AgentHarness/src/db/harness_db.mjs:302) |
| **2 — thuật toán hoặc thứ tự bảo vệ dữ liệu** | Phục hồi WAL, fencing, chuẩn hóa đường dẫn Windows, chuyển project đang có SSE | Ở rollback: *“Nếu file hiện tại đã khác bản Harness vừa ghi, giữ nội dung trên đĩa và ghi nhận `SKIPPED_OWNER_MODIFIED`.”* Ở browser: *“Tính ID dự án ngay trên máy khách để kết nối SSE vẫn dùng đúng dự án khi mở Harness qua HTTP trên LAN.”* [Rollback](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:600) · [Project hash trên LAN](D:/Multi-Agents-Harness/Tools/AgentHarness/src/public/app.js:362) |

Áp VCS-01..10 vào **đoạn đang thay đổi**, đối chiếu câu comment với caller, ca lỗi và test. Dùng JSDoc khi caller cần biết kiểu, side effect hoặc điều kiện gọi. Những câu có giá trị nhất trong repo này giải thích vì sao một bước phải xảy ra **trước** bước kế tiếp, hoặc vì sao hệ thống chủ động giữ dữ liệu ở một tình huống dễ bị hiểu là lỗi. [Ba mức VCS](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/vietnamese-comment-standard.md:59>) · [Phạm vi code cũ](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/vietnamese-comment-standard.md:139>) · [Rủi ro có thật theo VCS-10](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/vietnamese-comment-standard.md:178>)

## 5. Lộ trình tôi khuyến nghị

**Tách các điểm M4 sử dụng trước, hoàn thiện những phần còn lại sau nghiệm thu M4.1.** Mỗi revision chỉ có một mục đích: di chuyển giữ hành vi, hoặc thêm tính năng. Viết luật ở ticket refactor riêng vì draft M4 đang loại `.agents/rules/**` khỏi phạm vi. Sửa các đường dẫn, số file và tiêu chí test trong **draft** trước khi kích hoạt. Ví dụ Lane 2B đang ghi “0 file mới” nhưng lại cho phép tạo `test-m4-1-ui-cdp.mjs`. Quyết định mở rộng suite cũ hay tạo suite mới phải phản ánh đúng vào ngân sách lane. [Phạm vi bị loại](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:93) · [Lane 2B](D:/Multi-Agents-Harness/docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:64)

| Thời điểm | Lane đề xuất | Số đường dẫn mới dự kiến |
|---|---|---:|
| Trước M4.1 | **R0 — Chốt chuẩn và baseline.** Hai rule Harness, scanner tối thiểu, fixture scanner nếu cần. Sửa fixture CDP hiện có để kiểm đúng ứng viên; ghi kết quả riêng sáu suite, cwd và điều kiện provider/browser. | 3–4 |
| Trước Lane 2A | **R1 — Runtime.** Đưa facade, DB, `orchestration/runtime` và `event_stream` tới đích. Giữ schema v24, API cũ, một DB chính và một SSE stream. Các nhóm nghiệp vụ còn lại có thể tạm nằm trong facade. | 4 |
| Trước Lane 2A | **R2 — HTTP.** Tách `http.mjs`, `remote_access.mjs`; giữ entry `server.mjs`. Chứng minh login, Remote on/off, stream close, startup và fallback Portable. | 2 |
| Trước Lane 2B | **R3 — View.** Đưa HTML, CSS, entry JS và `workspace_view.js` tới đích. Bổ sung static map, guard toàn bộ graph, kiểm tải module ở local và remote. | 4 |
| Trước Lane 2B, revision riêng | **R4 — Controller browser.** Di chuyển workspace lifecycle, chat lifecycle và panel render. Kiểm đổi project, logout, reconnect và handler cũ được hủy. | 3 |
| M4.1 | Chạy 2A và 2B theo các vị trí đã chốt. 2A có thể bắt đầu sau R2; R3/R4 cần hoàn tất trước khi tích hợp 2B. Giữ cổng Owner dùng thử Portable ở cuối đợt. | Theo draft đã sửa |
| Sau nghiệm thu M4.1 | **R5–R9 — Hoàn tất cây theo năm nhóm.** R5: project, task/lane, review/timeline, remote operations. R6: account usage, policy, broker, probes. R7: hai supervisor, steering, receipt, janitor, doctor. R8: FS, isolation, three-way, journal. R9: data dir, lock, stack, VCS. Có thể đưa R8 lên trước nếu lane diff cần review tập trung về filesystem. | **4 / 4 / 6 / 4 / 4** |
| Khi mọi consumer đã chuyển | **Thu hồi đường dẫn cũ.** Tìm cả import động, fixture overlay, launcher, tài liệu vận hành và danh mục file Portable. Chỉ ký hoàn tất cây sạch khi bằng chứng tích hợp bao gồm chính các file bị xóa. | 0 file sản phẩm mới nếu đã có cơ chế xóa |

Tôi tính **mỗi đường dẫn đích mới là một file mới**, kể cả khi phần lớn nội dung là di chuyển. Đây là giả định lập ngân sách thận trọng. R7 đã chạm sáu; nếu cần thêm file test thì mở rộng suite hiện có hoặc chuyển một module sang lane kế cận. Số dòng sửa vẫn phải dễ review: lane bốn file mới nhưng đồng thời viết lại SQL, auth và UI vẫn là lane quá lớn. [Trần lane](D:/Multi-Agents-Harness/AGENTS.md:23)

**Dùng re-export chuyển tiếp, với một giới hạn thực tế.** Mỗi module cũ có consumer còn sống được phép re-export trực tiếp cùng implementation. Không giữ hai bản `fs_safe`: nó có `caseReservations` ở cấp module, journal đăng ký reservation và thao tác rename phải đọc lại đúng Map đó. Với `app.js`, dùng wrapper có khai báo hàm theo Ca 6. Khi đã chuyển hết caller, Company merge hiện vẫn yêu cầu file baseline có mặt và chỉ đưa các file có bytes mới vào manifest. Nếu Owner muốn cây sạch hoàn toàn, cần chọn một **thay đổi control-plane có kiểm thử thao tác xóa và phục hồi**, hoặc một **đợt thu hồi file do Owner cho phép, có danh sách/hash và bằng chứng riêng**. Trong thời gian đó, trạng thái chính xác là “đã chuyển implementation, còn đường dẫn tương thích”. [Reservation trong FS](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/fs_safe.mjs:184) · [Journal đăng ký reservation](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/rollback_journal.mjs:150) · [Manifest Company](D:/Multi-Agents-Harness/.agents/skills/agent-orchestrate/scripts/company_merge.mjs:243) · [Cách Company cài file đích](D:/Multi-Agents-Harness/.agents/skills/agent-orchestrate/scripts/company_merge.mjs:656)

**Chi phí test và quota.** Executor chạy kiểm cú pháp và suite nhắm đúng phần vừa đổi để phản hồi nhanh. Ở mỗi **revision chuẩn bị tích hợp**, Tester độc lập đối chiếu năm nhóm tạo mốc `83/83` và chạy thêm M3.1; ghi số pass, fail, skip theo suite. Ghi rõ ca nào dùng CLI thật hoặc cần Windows/browser. Không lặp probe live cho từng lần sửa comment. Với thay đổi static, startup, đóng ứng dụng hoặc package, kiểm thêm clean-room và CDP từ đúng cây ứng viên. Nếu baseline host thiếu provider hay browser, ghi đúng điều kiện thiếu; đừng sửa sản phẩm để che lỗi môi trường. Giữ khóa CTO và `Escalation Cap = 2` của Owner. [Ca CLI thật](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-harness-e2e.mjs:1091) · [CDP skip](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:347) · [Độc lập QA/CTO](D:/Multi-Agents-Harness/AGENTS.md:24)

## 6. Bảng chốt cho Owner

| Điểm cần quyết | Khuyến nghị |
|---|---|
| Cây tám gốc hay ba gốc? | **Chọn ba gốc MVC**, bên trong Model chỉ chia `orchestration` và `workspace`; bên trong Controller tách rõ browser. |
| Áp design pattern đến đâu? | Giữ các cơ chế đã phục vụ hành vi thật. Hoãn Repository đến khi có nhóm truy vấn dùng chung và xác định được chủ giao dịch. |
| Làm trước hay sau M4.1? | **Làm trước những phần M4 phải đi qua**: runtime, HTTP, View và controller browser. Hoàn tất phần còn lại sau khi Owner dùng thử M4.1. |
| Chuẩn code/comment chặt đến đâu? | Chặn vi phạm xác định được bằng máy. Reviewer dùng UCC/VCS để đánh giá trách nhiệm, cách đặt tên, giao dịch và lý do của comment. |
| Bằng chứng đủ để tích hợp? | Đúng revision, đủ sáu suite, phân biệt PASS/SKIP, CDP và Portable theo phần bị ảnh hưởng. Mốc `83/83` tiếp tục được theo dõi riêng. |
| Khi nào được nói “đã dọn sạch `core/`”? | Khi mọi consumer đã chuyển **và** việc xóa file cũ đã đi qua một cơ chế tích hợp được Owner duyệt, có thể đối chiếu bằng manifest. |

**Quyết định tôi khuyên Owner duyệt lúc này là cây đích ba gốc và lộ trình theo lát.** Trước khi cấp lane đầu tiên, Orchestrator cần đưa ba điều vào plan: **fixture kiểm đúng revision, đường đi từ lane tới journal cho M4.1, và cơ chế thu hồi file cũ**. Ba điều này quyết định việc Owner có thể tin bản refactor sau khi mở thư mục, chạy Portable và bấm Hoàn tác.