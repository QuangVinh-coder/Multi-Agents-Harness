# Plan Chặng 3.1 — Hybrid Desktop và Delta SSE

**Tệp đích:** `docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md`  
**Điểm xuất phát:** `STAGE_3.0_ACCEPTED`, trên cây làm việc có các thay đổi đã duyệt sau `7865331`.  
**Căn cứ:** `OL-2026-12-02-A13` đến `A17`, `AGENTS.md` §2, `docs/CONTEXT_CONTINUITY.md` §7 và prototype ngày 02/12.  
**Bàn giao:** Codex Executor `gpt-6.2-sol high`, tài khoản và Fast Mode theo bảng đã duyệt. QA độc lập `gpt-6.2-astra medium`, CTO độc lập `gpt-6.2-astra high`.  
**Trạng thái:** Bản Plan để Orchestrator lưu và giao việc. Lượt Planner chỉ đọc mã và test. Gate 7, kết quả thực thi, Edge, Clean-Room và chữ ký QA/CTO trên revision ứng viên chưa có.

## 1. Kết quả cần giao và thứ tự thực thi

Khi mở `/` trên server nguồn hoặc Windows Portable, Owner dùng được giao diện React ba vùng. Một câu trả lời đang chạy phải hiện dần, giữ nguyên sau F5, và cho phép thu gọn ngay trên chính câu trả lời. Khi độ dài đầu ra tăng gấp đôi, lượng dữ liệu truyền và ghi cho luồng chat phải tăng gần gấp đôi.

| Thứ tự | Module và điểm bàn giao | Điều kiện chuyển bước |
|---|---|---|
| 1 | Scanner TypeScript và typecheck. Cổng tiên quyết 1 đã đạt ở `AGENTS.md` §2. | Cổng 2 xanh trên cây ứng viên và nhánh ảo. Chưa tạo tệp `.tsx` sản phẩm trước mốc này. |
| 2 | Hợp đồng delta, migration v28, ghi SQLite, lịch sử, replay, lượt chat cuối và kiểm chứng byte. | Ca migration, phục hồi và đo `N/2N` xanh qua điểm vào thật của Harness. |
| 3 | React Desktop, static manifest, đóng gói và nghiệm thu hai môi trường. | Đạt đủ `S31-AC-01` đến `S31-AC-12` trên cùng revision. |

Ưu tiên một lượt Executor theo đúng thứ tự. Nếu cần hai lượt, chốt sau Bước 2, bàn giao hash ứng viên, schema, mẫu frame và đầu ra kiểm thử cho lượt giao diện. Orchestrator giữ khóa cây chính, ghi mốc cổng 2 và mốc chuyển QA vào STATUS/handoff. Dùng **Track đầy đủ** vì thay đổi qua cả lưu trữ, hợp đồng mạng, bề mặt Remote và giao diện production. Migration, cách ly phiên và quyền Remote thuộc `TIER_C`. Chat, khôi phục, Desktop và Portable thuộc `TIER_B`.

## 2. Căn cứ từ mã hiện hành

| Vị trí | Hành vi đã đối chiếu | Hệ quả cho Executor |
|---|---|---|
| `Tools/AIControlPlane/scan_javascript_rules.mjs:7`, `:62`, `:507`, `:737` | Scanner nhận `.mjs/.js`, hợp nhất cây nền và ứng viên, đếm nợ theo đường dẫn + định danh + số lần. Có kiểm riêng bảng `staticFiles`. | Bổ sung frontend vào phép hợp nhất. Giữ bộ kiểm JavaScript, baseline và kiểm allowlist cũ. |
| `package.json:23`, `node_modules/typescript/package.json` | Root khóa `typescript` **5.9.3** (đã đổi từ `7.0.2` sau khi kiểm chứng `7.0.2` gọi compiler ngoài qua named pipe bị sandbox Windows từ chối `EPERM`). Hỗ trợ `ts.createSourceFile(...)` trực tiếp in-process không cần tiến trình con và `tsc --noEmit` ổn định với Vite/React. | Dùng trực tiếp `import typescript from 'typescript'` (`typescript.createSourceFile` + `forEachChild`) in-process trong `scan_typescript_declarations.mjs`, chạy nhanh và hoạt động cả trong sandbox Windows. |
| `src/models/orchestration/chat_stream_runner.mjs:176`, `:197`, `:305` | `appendAssistantOutput` nối `execution.partialText`, upsert toàn bộ `body_text`, phát toàn văn qua `chat-message` mỗi chunk. `finishRun` hiện phát `chat-run`. | Phải thay cả đường ghi, đường phát và xử lý kết thúc. Chỉ đổi tên sự kiện sẽ giữ nguyên chi phí bậc hai. |
| `src/models/orchestration/orchestration_runtime.mjs:2969`, `:3290`, `:3855`, `:4600`, `:4736` | Stdout đi vào `input.onOutput`. Resume/handoff có nơi đọc trực tiếp `body_text`. History trộn dữ liệu cũ, attachment, retirement, revision và `snapshotWatermark`. | Dùng cùng cách dựng văn bản cho mọi đường đọc cần bản đang chạy. Bảo toàn thứ tự lịch sử cũ và điều kiện ẩn tin sau rewind. |
| `src/models/orchestration/event_stream.mjs:79`, `:111`, `:161` | SSE có cursor `epoch:sequence`, ring 2 MiB, giới hạn client/frame 512 KiB, lọc live/replay theo `projectId` và **`data.taskId`**, có `resync-required`. | Frame mới phải có `taskId`. `sequence` theo tin nhắn và cursor SSE có hai nhiệm vụ riêng. |
| `src/models/harness_database.mjs:10`, `:38`, `:787` | `SCHEMA_VERSION = 27`. `chat_messages` có `message_id`, `project_id`, `task_id`, `session_id`, `run_id`, `sequence_number`, `role`, `body_text`, `created_at`. Migration có `VACUUM INTO`, hash và kiểm toàn vẹn. | Thêm journal ở **v28** và giữ nguyên đường nâng cấp qua v27. Hai đường dẫn nêu trong yêu cầu cần hiệu chỉnh theo checkout là `src/models/harness_database.mjs` và `src/models/orchestration/event_stream.mjs`. |
| `src/controllers/browser/chat_controller.js:605`, `:672`, `:702` | Client lấy history, mở stream có Bearer và cursor. Với `chat-message`, `chat-run`, `chat-handoff`, `chat-rewind` hoặc `resync-required`, nó đọc lại history. | React phải áp delta tại chỗ. GET history cho từng delta sẽ chuyển chi phí bậc hai từ SSE sang HTTP. |
| `src/controllers/hypertext_transfer_protocol_controller.mjs:250`, `:704`, `:718`, `:755` | Static dùng bảng URL cố định. Quyền public Remote phụ thuộc cả phương thức, Host/peer, trạng thái Remote và đường dẫn thô khớp pathname. | Cùng một bảng đã xác minh phải quyết định cả quyền public lẫn tệp được đọc. |
| `src/views/harness_application.js:14`, `scripts/package_windows.mjs:191`, `scripts/clean_room_smoke_test.mjs:41` | Entry cũ có hai export tương thích. Packager hiện chép `src`, `scripts`, tạo guard/launcher và hash từng tệp. Smoke đã tính lại manifest và kiểm vòng đời dữ liệu. | Giữ export/module cũ cho người gọi, đưa `/` sang React, mở rộng đúng packager và smoke đang dùng. |

Các đường `src/`, `scripts/`, `test/`, `frontend/` dưới đây tính từ `Tools/AgentHarness/`.

## 3. Bước 1 — Cổng tiên quyết 2

1. **Tập tệp.** Mở rộng scanner cho `frontend/src/**/*.{ts,tsx,js,mjs}` và tệp cấu hình frontend do dự án tự viết. Bỏ `dist/`, `node_modules/` ngay lúc duyệt. Khi có `BRANCH_MANIFEST.json`, dùng cùng khóa đường dẫn tương đối cho nền và ứng viên, ưu tiên ứng viên, kể cả tệp mới chỉ có trên nhánh. `--root` phải hoạt động từ thư mục khác. Scanner trên main không quét lẫn các nhánh độc lập.
2. **AST.** Cô lập adapter TypeScript trong `Tools/AIControlPlane/scan_typescript_declarations.mjs` dùng `typescript@5.9.3` in-process (`typescript.createSourceFile(filePath, sourceText, typescript.ScriptTarget.Latest, true, scriptKind)` + `typescript.forEachChild`, kết hợp `parseDiagnostics` từ sourceFile để bắt lỗi cú pháp `.ts`/`.tsx` mà không cần spawn tiến trình con). Thiếu parser hoặc lỗi cú pháp phải làm scanner báo blocker. Dùng `typescript.SyntaxKind` của AST để phân biệt chính xác khai báo, truy cập thuộc tính, chuỗi, comment và JSX.
3. **BR-026.** Tái dùng `findForbiddenAbbreviationSegment`. Kiểm tên tệp bỏ phần mở rộng, biến, hàm, lớp, tham số, type alias, interface, thành viên do dự án định nghĩa, thuộc tính component, custom hook, callback, catch binding, import alias và từng binding trong object/array destructuring lồng nhau. Tách theo camel/Pascal/snake/kebab. Ví dụ `ChatComposerProperties` đạt, `ChatComposerProps`, `useMsgState`, `const [msg, setMsg]` trượt theo danh mục hiện hành. Tên thư mục quy ước `src`, phần mở rộng `.ts/.tsx` và tên cố định của công cụ không phải binding.
4. **Trường ngoài.** Cho phép đọc khóa nguyên bản do DOM, React, provider hoặc API cũ quy định. Chẳng hạn `{ used_pct: usedPercentage }` cho phép tên khóa ngoài và kiểm `usedPercentage`; `{ used_pct }` tạo binding cục bộ phải kiểm. Với schema chuyển đổi, cho phép **đúng trường của đúng hợp đồng** qua mapping hẹp có fixture chứng minh. Prop tự đặt, interface nội bộ và khóa object do frontend sở hữu vẫn bị kiểm. Không miễn toàn bộ `contracts/`, `.d.ts`, JSX hoặc mọi property sau dấu chấm rồi bỏ lọt khai báo.
5. **Kiểu và an toàn trình duyệt.** `strict`, `noEmit`, `jsx: react-jsx`, module resolution phù hợp Vite. `JSCC-NO-EXPLICIT-ANY` chặn `AnyKeyword`, kể cả `as any`, generic, union, function type và mảng. Chặn đường tắt `as unknown as T` tại biên dữ liệu. HTTP, SSE, storage đi từ `unknown` qua bộ kiểm runtime. Giữ kiểm import phía server, HTML thô và code nguy hiểm hiện hành, bổ sung đường JSX `dangerouslySetInnerHTML`. Trả diagnostic dạng tệp, dòng, mã luật.
6. **Chạy cổng trước TSX sản phẩm.** Thêm `npm run typecheck:frontend` chạy `tsc --noEmit -p Tools/AgentHarness/frontend/tsconfig.json`. Dùng tệp `.ts` đầu tiên là hợp đồng delta thực sẽ dùng ở Bước 3 để typecheck có đầu vào. Fixture `.tsx` đạt/trượt được tạo **tạm trong test scanner** rồi dọn. Bổ sung test cho mọi nhóm khai báo trên, tên tệp, trường ngoài, explicit `any`, TSX hỏng, loại trừ build/dependencies và overlay nền tốt → ứng viên xấu, nền xấu → ứng viên tốt. Kiểm JS cũ trên cùng lượt.
7. **Khóa nợ.** Không chạy `--write-baseline`. Tệp mới có 0 vi phạm. Tệp cũ đã sửa phải có 0 khai báo vi phạm mới so với nền cùng đường dẫn. Đối chiếu cả diff khai báo để bắt trường hợp xóa một tên cũ rồi thêm cùng tên ở vị trí mới mà tổng đếm vẫn bằng nhau. Ghi số nợ thực đo và hash baseline vào biên bản. `610` là mốc nợ lịch sử chuyển sang 3.4.

## 4. Bước 2 — SQLite v28 và Delta SSE

### 4.1. Migration, ghi và kết thúc lượt

- Đặt `SCHEMA_VERSION = 28`. Tách điều kiện `version < 27` cho `migrateToVersion27`; thêm `version < 28` cho migration mới. Ghi `PRAGMA user_version = 28` sau khi các bước schema thành công, trong giao dịch hiện hành. DB hiện hữu 1–27 đi qua cơ chế backup trước migration. Backup lỗi phải dừng trước khi sửa schema. DB mới tạo thẳng schema cuối. DB tương lai v29 bị từ chối trước thao tác ghi.
- Thêm bảng **mới** `chat_message_deltas` với `message_id`, `project_id`, `task_id`, `sequence`, `text_offset`, `delta_text`, `timestamp_utc`. Khóa chính `(message_id, sequence)`, khóa ngoại `(message_id, project_id, task_id)` tới khóa hiện có của `chat_messages`, `ON DELETE CASCADE`. Ràng buộc `sequence >= 1`, `text_offset >= 0`. Lấy `run_id` và `session_id` qua bản ghi cha. `sequence_number` hiện hữu tiếp tục biểu diễn thứ tự **tin trong hội thoại**.
- Chunk đầu hợp lệ tạo một bản ghi cha ASSISTANT với `body_text = ''`, đúng `assistantMessageId` và `assistantSequenceNumber` đã cấp. Trong cùng transaction, kiểm run đúng phạm vi và trạng thái `RUNNING`/`STOPPING`, chèn đúng phần văn bản mới. Chunk sau chỉ chèn journal. Chỉ tăng bộ đếm trong bộ nhớ và publish sau commit thành công. Một writer cho mỗi run; khóa chính từ chối hai bản ghi cùng sequence. Chunk rỗng không sinh hàng hoặc frame.
- Duy trì bộ đếm offset và các phần text cần cho việc đối chiếu kết quả provider. Giữ đường Codex JSONL phân biệt `item.updated`, `item.completed`, `item.agent_message.delta`; đối chiếu kết quả cuối với phần đã nhận để tránh nối hai lần. Bảo toàn native stop confirmation, quota pause, checkpoint, request idempotency và các điều kiện chấp nhận output muộn của runner.
- Khi chốt lượt, ghép journal đúng thứ tự **một lần**, ghi `chat_messages.body_text` cùng trạng thái cuối trong một transaction. Giữ journal và watermark cuối để xử lý replay; dữ liệu nội dung lưu nhiều nhất một bản journal và một bản vật hóa. Tin cũ v27 không có journal tiếp tục đọc nguyên `body_text`. Run cũ v27 đang dở phải giữ phần văn bản đã ghi khi startup recovery phân xử. Recovery v28 sau crash phải đọc được mọi delta đã commit, kể cả crash giữa commit và publish. Nhánh `STOP_UNVERIFIED` giữ đúng ý nghĩa hiện có.
- Rà cả `finishRun`, close/timeout, startup recovery, resume/handoff và direct SQL đọc văn bản ở `orchestration_runtime.mjs:3290–3328`. Dùng một hàm đọc nội dung hiệu lực cho history, compact và các caller cần partial. Không cộng `body_text` cuối với journal của cùng tin. Rewind vẫn lọc theo retirement, xóa task vẫn dọn journal qua cha.

### 4.2. Hợp đồng mạng và thuật toán khôi phục

Giữ `POST /api/chat/stream`, `GET /api/chat/history`, `GET /api/chat/events`, `POST /api/chat/stop` và các route resume/rewind/compact hiện hành. Thêm loại sự kiện trên stream đã xác thực:

```text
id: <epoch>:<eventSequence>
event: chat-delta
data: {"taskId":"task-1","sessionId":"task-1","runId":"run-1","messageId":"message-1","sequence":1,"offset":0,"deltaText":"Chào 👋","timestampUtc":"2026-12-02T07:00:00.000Z"}
```

- `sessionId` là phiên hội thoại đang được lưu bằng `taskId`, không dùng ID phiên đăng nhập. `projectId` vẫn truyền vào `events.publish` để lọc. `sequence` bắt đầu ở 1 theo từng tin. `offset` đếm **UTF-16 code unit** của văn bản đứng trước delta để khớp JavaScript `String.length`. SQLite lưu offset do writer tính. Số byte UTF-8 chỉ dùng để giới hạn frame và đo I/O. Tách chunk lớn ở biên Unicode an toàn; giữ surrogate đang chờ nếu callback cắt giữa một cặp. Giữ nguyên CRLF, dấu kết hợp, khoảng trắng đầu/cuối.
- Bổ sung cho từng message đang stream trong history các trường `runId`, `lastDeltaSequence`, `nextOffset` và phần text nguyên văn đã commit. Tin legacy có watermark mặc định 0. Lấy nội dung, metadata, retirement và `snapshotWatermark` trong cùng snapshot mà `getChatHistory` đang dùng. API cũ vẫn nhận `messages`, `runs`, `revision` và `snapshotWatermark` như trước.
- Client lấy history một lần rồi mở `/api/chat/events` với Bearer và `Last-Event-ID` từ snapshot. Chỉ áp delta đúng phiên, run và message. Nếu `sequence = last + 1` và offset khớp thì append; `sequence <= last` là replay đã nhận. Nếu nhảy sequence, sai offset, payload không hợp lệ hoặc nhận `resync-required`, hủy reader, lấy snapshot mới rồi nối từ watermark mới. Đổi project/task/logout phải abort reader cũ và bỏ callback đến trễ. `401/403` kết thúc retry theo cách xử lý mất quyền hiện hành.
- Lúc hoàn tất, phát đúng một `chat-message` ASSISTANT tương thích, giữ `taskId`, `runId`, `messageId`, `sequenceNumber`, `role`, `status`, `text` với tin vừa giới hạn frame; frontend **thay thế theo `messageId`**. Với toàn văn vượt giới hạn 512 KiB kể cả framing, phát `chat-message` gọn chứa cùng định danh, trạng thái và cờ mới `requiresHistory: true`; client lấy history một lần. Client cũ vốn tải history theo tên sự kiện nên vẫn khôi phục được. Giữ `chat-run` cuối, `chat-message` USER, `chat-handoff`, `chat-rewind`, giới hạn backpressure và thu hồi stream khi logout. Không tăng giới hạn frame để chứa câu trả lời dài.

### 4.3. Phép đo bắt buộc

Dùng provider fixture có kiểm soát đi qua runner, SQLite thật, HTTP history và SSE thật. Chạy hai DB sạch cùng cấu hình, lần lượt **256 và 512 chunk**, mỗi chunk đúng **256 byte UTF-8**, có ca riêng cho Unicode và tin vượt 512 KiB. Cùng chiều dài ID, cùng loại metadata, một subscriber đọc kịp. Đo từ trước chunk đầu đến sau sự kiện cuối.

| Đại lượng | Cách đo | Ngưỡng |
|---|---|---|
| Byte SSE | Cộng byte frame thật trên đường truyền, gồm `id/event/data`, `chat-message` và `chat-run` cuối. Tách heartbeat/khởi tạo theo cùng quy ước cho hai lần. Đếm thêm GET history khi stream bình thường. | `B(512) / B(256) ≤ 2,3`. Mỗi chunk nhỏ cho một delta. Không có GET history theo chunk. |
| Byte logic ghi SQLite | Tại biên thực thi câu SQL, ghi số lần và kích thước UTF-8 tham số nội dung của **mọi** INSERT/UPDATE chat liên quan. Kiểm chéo `SUM(length(CAST(delta_text AS BLOB)))`, số hàng, độ dài `body_text` trước/sau chốt. | Tỷ lệ `≤ 2,3`. Journal đúng 65.536/131.072 byte. Tối đa một lần ghi toàn văn ASSISTANT lúc kết thúc; không có UPDATE toàn văn trung gian. |
| Byte trang SQLite | DB fixture dùng WAL, cố định `page_size`, tắt autocheckpoint trong phép đo, giữ kết nối mở, checkpoint/truncate trước mỗi lần đo. Lấy số frame WAL nhân kích thước frame hoặc đo byte WAL tăng đến trước khi đóng. Ghi riêng chi phí thiết lập. | Tỷ lệ `≤ 2,5` trên cùng cấu hình. Lưu cả số gốc và cấu hình. Kích thước tệp DB sau checkpoint riêng lẻ không đủ chứng minh tổng byte đã ghi. |
| Phục hồi | Cắt ngay trước/sau commit, trước publish, giữa hai frame; replay trùng, mất một sequence, F5, ring hết hạn, restart đổi epoch, rồi nhận final. | So sánh `Buffer.from(actual, 'utf8')` với văn bản chuẩn, đồng thời so sánh chuỗi nguyên văn. Không thiếu/lặp ký tự, không thêm tin ASSISTANT, không lẫn task/project. |

## 5. Bước 3 — React Desktop production

### 5.1. Cấu trúc và quyền sở hữu UI

| Đường dẫn đề xuất dưới `frontend/` | Trách nhiệm |
|---|---|
| `index.html`, `vite.config.ts`, `tsconfig.json`, `src/main.tsx` | Một React root ở `#app`; build tương đối với cấu hình rõ đường asset, `build.manifest: true`, đầu ra `frontend/dist/`. |
| `src/contracts/chat_events.ts`, `workspace_state.ts`, `account_usage.ts` | Hợp đồng runtime cho history/delta/final, trạng thái workspace, account và usage. Kiểm shape, số nguyên an toàn, `null`, timestamp và quyền chọn. |
| `src/services/harness_client.ts`, `chat_event_stream.ts`, `desktop_preferences.ts` | Bearer và lỗi API, SSE qua `fetch` có header/cursor/abort, storage có version và giới hạn giá trị. |
| `src/application/desktop_workspace.tsx`, `project_sidebar.tsx`, `control_center.tsx`, `login_screen.tsx` | Shell ba vùng, đăng nhập, project/session và điều hướng. |
| `src/chat/chat_session.tsx`, `chat_composer.tsx`, `orchestrator_response.tsx`, `execution_timeline.tsx`, `chat_reducer.ts` | State theo message/run, soạn/gửi, delta, timeline, thu gọn và xử lý F5. |
| `src/panels/accounts_and_usage.tsx`, `role_routing_matrix.tsx`, `remote_access.tsx`, `approvals_panel.tsx`, `workspace_tools.tsx` | Luồng quản trị đang hoạt động và công cụ phụ của workspace. |
| `src/styles/theme.css`, `desktop.css` | Token của prototype, grid, focus, resize, overflow, vùng thu gọn và typography. |

Mỗi module mới dưới **800 dòng**, tên đủ nghĩa. Các test và module đề xuất cũng chịu BR-026. Có thể bọc hàm/controller thuần hiện hữu bằng adapter; mỗi vùng DOM có một bên sở hữu. `/` phải mount React Desktop thật. Không mount đồng thời `harness_application.js` vào cùng root, nhúng prototype hoặc dùng dữ liệu mẫu của prototype làm trạng thái production.

### 5.2. Hành vi Desktop phải giữ

| Khu vực | Hành vi và điểm kiểm |
|---|---|
| **Màu và bố cục** | Chép đúng hai khối token trong prototype dòng 13–58. Dark dùng canvas `#141C27`, chat `#171F2B`, sidebar/control `#1B2634`, card `#222F40`, composer `#1E2B3A`, input `#151E2A`, viền `#304052`, heading/text/muted `#E3EAF2/#CDD7E3/#9EADC0`, accent `#53C7B7`, chữ trên accent `#142A2A`, chọn `#203B40`, focus `#739CC6`, trạng thái `#86C8A6/#D9B878/#E09393`. Light lấy đầy đủ token và fallback từ prototype. Ba vùng sidebar–chat–control; sidebar 180–400 px, control 238–488 px. Kéo và dùng bàn phím trên `role="separator"`, cập nhật `aria-valuenow`. Giữ `theme-toggle`, `toggle-sidebar`, `toggle-control`, `resize-sidebar`, `resize-control`, `fullscreen-chat`, `fullscreen-control`. Khôi phục theme, kích thước, collapse và focus mode qua F5; clamp nếu viewport đổi hoặc storage hỏng. |
| **Composer** | `Enter` gửi đúng một request; `Shift+Enter` và `Ctrl+Enter` chèn newline tại selection, giữ con trỏ. Tôn trọng IME `isComposing`, khóa gửi khi đang gửi, ngăn double-submit. Giữ ảnh đính kèm, gợi ý tệp, voice draft, resize composer, mode, profile/model/effort/Fast và lane `workspace_write`. Với selector trùng ý nghĩa, giữ test ID cũ trên **control thật** (`composer-model`, `composer-effort`, `composer-lane`, `btn-send-chat`, `#composer-prompt`) và dùng nhãn ARIA/prototype cho truy cập mới. |
| **Đang chạy và lượt kế tiếp** | `running-model` lấy cấu hình đã xác nhận của run, `next-model` lấy lựa chọn composer cho lượt sau. Đổi model/effort giữa lúc stream chỉ đổi lượt kế tiếp. Nếu history chưa có đủ thông tin khôi phục, bổ sung metadata run dạng additive từ dữ liệu thật khi reserve; run lịch sử thiếu dữ liệu hiển thị “Chưa có số liệu”. `context-usage` hiển thị số và nguồn khi provider báo đáng tin cậy, còn thiếu hiển thị “Chưa có số liệu tin cậy”. Không lấy phần trăm quota tài khoản thay cho context. |
| **Timeline và A16** | Timeline có các bước đóng/mở độc lập, trạng thái từ sự kiện thực. **Trên từng khối phản hồi Orchestrator** đặt một `<button>` có nhãn “Thu gọn phản hồi”/“Mở rộng phản hồi”, `aria-expanded`, `aria-controls` tới vùng `stream-response`, test ID mới `toggle-orchestrator-response-<messageId>`. Thu gọn chỉ ẩn phần văn bản của tin đó. Delta vẫn được reducer nhận. Mở giữa lượt hoặc sau final phải hiện chính xác toàn bộ nội dung. Giữ focus tại nút. Timeline, các phản hồi khác, composer và nút Cancel vẫn thao tác được. |
| **Accounts & Usage** | `% còn lại` căn phải trên cùng dòng cửa sổ quota, progress có accessible name. `0%` hiển thị số 0; thiếu số liệu hiển thị chưa biết. `acc09-<identifier>` là button có `aria-expanded`/`aria-controls`; hover hoặc focus không tự bung, click và kích hoạt nút bằng bàn phím mới đổi trạng thái. Hỗ trợ đổi thứ tự bằng kéo và bằng nút lên/xuống. Gọi `POST /api/account-profiles/reorder` với `{ orderedProfileIds }`, tải lại thứ tự server; lỗi ghi phải phục hồi thứ tự đã xác nhận. Sau F5, `#1/#2` và cơ chế chọn account phải cùng lấy thứ tự bền vững. Giữ phát hiện/enroll account, cập nhật/xóa/bật tắt, refresh usage, Fast và model theo capability. |
| **Project và lịch sử** | Login/Logout, open project, Windows Browse qua `/api/system/pick-folder`, chọn/hủy dialog theo RK-036, recent/standby, đổi project, tạo/tìm/chọn/xóa session. Giữ phân vùng project/task, trạng thái chờ, hủy stream và thu hồi token. Lỗi project hoặc file phải hiện hành động phục hồi bằng tiếng Việt. |
| **Chat và công cụ** | Giữ Edit/Rewind có preview/confirm và lựa chọn xử lý tệp, Compact, Stop/Cancel có xác nhận server, resume/handoff quota, ảnh lịch sử sau F5, markdown/code an toàn, Xem Diff theo lane sau F5, phân trang diff và rollback theo điều kiện hiện hành. Giữ Role Routing Matrix đầy đủ vai/capability, rules/skills, audit, steering, Remote Access và điều khiển đã có, Approvals gồm pending/decide, voice confirm/discard và cross-provider. Mỗi thao tác đi tới API hiện hành rồi đọc lại kết quả; giữ các mã lỗi, điều kiện Owner, revision và idempotency. |

### 5.3. Serve static, tương thích và đóng gói

1. **Một bộ phân giải dist cho cả hai listener.** Tính app root từ module server, không dùng project đang mở hoặc `process.cwd()`. Source mode đọc `frontend/dist/`. Portable nhận diện `.portable` ở app root và đọc `<portable>/dist/`. Trên máy phát triển chạy `npm run build:frontend` rồi start server Harness; đây là đích Edge kiểm cho source mode. Có thể dùng Vite khi phát triển component, nhưng kiểm nghiệm `/` phải qua HTTP controller production thật.
2. **Allowlist từ manifest.** Khi khởi động, đọc `dist/index.html` và `dist/.vite/manifest.json`. Xác minh entry HTML, JS, CSS, imports, dynamic imports và asset được tham chiếu đều tồn tại trong đúng dist. Dựng map bất biến URL → đường thật + MIME. Chỉ nhận đường tương đối chuẩn, kiểm containment kể cả symlink/junction, từ chối trùng URL hoặc xung đột với `/api/` và alias cũ. `GET /` và `/index.html` trả cùng HTML. JS `text/javascript; charset=utf-8`, CSS `text/css; charset=utf-8`, HTML `text/html; charset=utf-8`; định kiểu riêng cho asset khác được dùng. Giữ `nosniff`, `no-store` tương thích. Manifest nội bộ, source map, source TS, backend, tệp ngoài bảng không public.
3. **Remote.** Tính `isStatic` từ map đã xác minh trước bước `isPublicRemoteRoute`; giữ kiểm raw pathname, Host/peer, method, Remote enabled và logic Owner hiện tại. Tệp lạ ở namespace asset trả 404 khi caller có quyền đi tới bước tra tệp; request Remote chưa xác thực giữ thứ tự từ chối hiện hành. Không fallback trả HTML cho `/api/...`, asset thiếu hay đường mã hóa bất thường. Thiếu hoặc hỏng build phải báo lỗi khởi động có đường dẫn và hướng xử lý.
4. **Alias cũ.** Giữ `/app.js` và `/views/app.js` cùng trả module cũ có `buildWorkspaceViewModel`, `buildUiActionPayload`; giữ `/styles.css` và `/views/styles.css` cùng nội dung, cùng các URL module browser/view trong `staticFiles`. React entry dùng URL hash từ Vite. `test_harness_end_to_end.mjs:418` vẫn thấy `<div id="app">`; phép kiểm export và secret tiếp tục chạy. Trong `test_user_experience_endpoints.mjs:384–385`, thay hai regex bắt buộc HTML tải `/views/...` bằng kiểm entry/CSS thật đối chiếu manifest **và tải thành công trên cả hai listener**. Giữ các assertion alias bằng nhau, MIME, header và các đường bị từ chối.
5. **Fixture nhánh ảo.** `test_browser_interface.mjs:48` tự dựng `portable-source` trước khi import server và đóng gói. Bổ sung `frontend/dist` **của cùng ứng viên** vào fixture đó. Build một lần từ cây nền + overlay theo grant, dùng root devDependencies đã khóa. Thiếu dist của ứng viên phải thất bại; không mượn build cũ trên main. Giữ selector cũ trên control hoạt động, kể cả `open-lane-diff`, `lane-diff-dialog`, `rewind-file-list`, `.chat-message-image` và selector account/approval của Phase 2.
6. **`packageWindowsPortable`.** Kiểm build và đồ thị manifest **trước khi ghi gói**. Mở rộng kiểm chống chồng lấn source/output sang `frontend/dist`; dùng output sạch, từ chối thư mục chứa gói cũ có asset thừa. Chép `frontend/dist/` thành `<out>/dist/`, gồm `.vite/manifest.json`. Giữ guard C/EXE, launcher, `.portable`, `src/`, `scripts/` và quy tắc loại dữ liệu hiện hành. `packageFiles(output)` đưa **từng** tệp dist vào `RELEASE_MANIFEST.json` với SHA-256 và `packageSha256` theo công thức hiện có. Không đóng gói root `node_modules`, mã TSX hoặc Vite dev server.
7. **Clean-Room.** Mở rộng `verifyManifest` để kiểm tập tệp và hash hai chiều, `dist/index.html`, Vite manifest và toàn bộ dependency graph; sửa một byte, xóa chunk hoặc thêm tệp dư đều phải trượt. Chạy gói ở thư mục tạm độc lập, cwd khác source, không có `node_modules` ở gói/đường phân giải cha, không cần npm/Vite/build. HTTP GET entry, CSS, JS qua server của gói. Giữ các ca guard, login, task/grant, QA/CTO, restart WAL và logout trong smoke. Edge ngoài sandbox phải thao tác chính gói có `packageSha256` đã ghi.

## 6. Allowed Files

Phạm vi sau dành cho nhánh Executor. Các tệp mới được liệt kê theo chức năng để grant có thể khóa đúng đường dẫn.

| Module | Được sửa/tạo |
|---|---|
| Scanner | `Tools/AIControlPlane/scan_javascript_rules.mjs`, mới `Tools/AIControlPlane/scan_typescript_declarations.mjs`, `test/test_javascript_rules_scanner.mjs`, root `package.json` chỉ thêm scripts. Dùng lockfile và dependency hiện có. |
| Delta và SQLite | `src/models/harness_database.mjs`, `src/models/orchestration/chat_stream_runner.mjs`, `src/models/orchestration/orchestration_runtime.mjs`, mới `src/models/orchestration/chat_message_deltas.mjs`. `src/models/orchestration/event_stream.mjs` chỉ cho thay đổi liên quan trực tiếp đến đóng frame/giới hạn nếu cần. |
| React | Các tệp cụ thể trong bảng §5.1. `frontend/dist/**` là **đầu ra build** phục vụ fixture/packager, không sửa tay. |
| HTTP và Portable | `src/controllers/hypertext_transfer_protocol_controller.mjs`, `src/server.mjs`, mới `src/controllers/frontend_distribution.mjs`, `scripts/package_windows.mjs`, `scripts/clean_room_smoke_test.mjs`. |
| Tương thích browser | `src/controllers/browser/chat_controller.js`, `src/controllers/browser/workspace_controller.js`, `src/views/workspace_view.js`, `src/views/panels.js`, `src/views/harness_application.js` chỉ cho adapter dùng lại hành vi, xử lý delta hoặc duy trì contract cũ. |
| Test hiện có | `test/test_javascript_rules_scanner.mjs`, `test/test_orchestration.mjs`, `test/test_live_chat_and_file_difference_endpoints.mjs`, `test/test_phase1b_sqlite_performance_portable.mjs`, `test/test_user_experience_endpoints.mjs`, `test/test_browser_interface.mjs`. Các bộ khác là hồi quy nguyên trạng. |
| Test mới | `test/test_phase3_chat_message_deltas.mjs`, `test/test_phase3_frontend_distribution.mjs`, `test/test_phase3_desktop_contracts.mjs`, `test/test_phase3_desktop_playwright.mjs`. |

Orchestrator sở hữu tệp Plan, chỉ mục, STATUS, handoff, hồ sơ Gate 7 và biên bản nghiệm thu. Bảo toàn các thay đổi đang có, prototype Owner, baseline BR-026 và nhánh X29-A. Lượt này không cấp commit/push.

## 7. Nghiệm thu `S31-AC-01` đến `S31-AC-12`

**E** là Executor trên môi trường phát triển cho phép ghi nhánh/fixture, không mở GUI. **O** là Orchestrator chạy ngoài sandbox Windows. **QA/CTO** đối chiếu bằng chứng trên đúng revision được giao.

| Mã | Phép kiểm và điều kiện đạt | Nơi chạy |
|---|---|---|
| **S31-AC-01** | Trước TSX sản phẩm đầu tiên, scanner fixtures `.ts/.tsx` đạt/trượt đúng rule, file, dòng; overlay hai chiều, file mới, external field, props/hook/destructuring, tên tệp, explicit `any`, syntax, `dist/node_modules` đều có assertion. Toàn bộ scanner test cũ xanh. Ghi hash mốc cổng. | E |
| **S31-AC-02** | `npm run typecheck:frontend`, `npm run build:frontend`, scanner main/overlay và secret scan đạt. 0 lỗi kiểu, 0 BR-026 mới trong bốn phần mở rộng, 0/0 secret, baseline nguyên hash, mỗi module frontend mới <800 dòng. Chạy typecheck cả trước TSX đầu tiên và sau khi hoàn tất frontend. | E |
| **S31-AC-03** | DB mới, DB cũ có dữ liệu và DB v27 có chat/attachment/retirement đều lên v28, mở lại lần hai cùng dữ liệu. Backup v27 hợp lệ, hash khớp, `integrity_check` đạt; lỗi backup không sửa schema; v29 bị từ chối và nguyên byte. | E |
| **S31-AC-04** | HTTP stream qua runner thật với provider fixture đạt cả ba phép đo byte ở §4.3. Ghi bảng giá trị `N`, `2N`, tỷ lệ, số SQL write và số GET history. Kiểm thêm final vượt giới hạn frame. | E |
| **S31-AC-05** | Snapshot/catch-up, replay trùng, gap, hết ring, đổi epoch, mất quyền, cancel, pause/resume, crash sau commit và Unicode khôi phục nguyên văn; hai task cùng project và hai project không lẫn dữ liệu. F5 giữa run thật của fixture hiển thị đúng một phản hồi. | E cho protocol/SQLite; O cho F5 |
| **S31-AC-06** | Source và Portable trả cùng React entry của build, mọi JS/CSS hash tải đúng MIME, alias cũ còn hoạt động, hai listener giữ header và Remote/Auth. Asset lạ, đường escape, manifest nội bộ, source/backend không public. | E qua HTTP; O kiểm trang đã mount |
| **S31-AC-07** | Edge trên cả hai đích: kiểm token màu bằng computed style, đổi theme, kéo và dùng bàn phím resize hai panel, collapse/restore, fullscreen/thoát, F5. Giá trị khôi phục đúng trong giới hạn viewport, focus vẫn đến được control. | O |
| **S31-AC-08** | Edge gửi `Enter` đúng một POST; `Shift+Enter` và `Ctrl+Enter` giữ newline không gửi. Đổi effort/model giữa run không đổi badge đang chạy. Context không có số liệu hiển thị đúng trạng thái thiếu. Timeline mở/đóng độc lập. A16 thu/mở trên hai phản hồi khác nhau, một phản hồi đang stream; text sau khi mở khớp history. | E cho reducer/contract; O cho UI trên hai đích |
| **S31-AC-09** | Hai account có usage xác định, `0%` và missing có biểu diễn riêng. So tọa độ mép phải nhãn trong từng hàng quota; hover/focus không mở ACC-09, click và keyboard mở/đóng đúng ARIA. Đổi #1/#2, xác nhận response API, F5 và đăng nhập lại thấy đúng thứ tự. | O trên hai đích |
| **S31-AC-10** | Ma trận thao tác production đạt §5.2: login/logout, project, Browse chọn/hủy, session, lane, ảnh, Edit/Rewind/Compact/Cancel, diff sau F5, Role Matrix, account, rules/audit, Remote và Approvals. Đối chiếu mỗi thao tác với request, kết quả server và UI. Native dialog RK-036 có bằng chứng Windows ngoài sandbox; fixture/mock chỉ ký phần adapter. | O trên hai đích; thao tác native theo quyền IDE |
| **S31-AC-11** | Build thiếu hoặc hỏng làm đóng gói thất bại. Gói sạch có đủ hash từng tệp dist, 0 `node_modules`, 0 build runtime. Smoke nguyên luồng đạt sau restart, rồi Playwright Microsoft Edge đăng nhập và dùng Desktop từ đúng gói đã ghi `packageSha256`. | E cho test package/HTTP không GUI nếu đủ toolchain; O cho Clean-Room Windows và Edge |
| **S31-AC-12** | Có bảng từng suite/ca baseline 242+, ứng viên, pass/fail/skip và môi trường. Không mất ca cũ, không tăng skip để che lỗi, không đánh đồng ca chưa chạy với PASS. QA ký đúng candidate; CTO đối chiếu AC, revision và bằng chứng hai môi trường. | E + O, QA/CTO độc lập |

### Lệnh và phân tuyến kiểm thử

**Executor**, từ root của cây ứng viên đầy đủ hoặc cây hiệu lực đã ghép đúng revision:

```powershell
node --test Tools/AgentHarness/test/test_javascript_rules_scanner.mjs
npm run typecheck:frontend
node Tools/AIControlPlane/scan_javascript_rules.mjs --root <thu-muc-nhanh-ao>
node --test Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs
npm run build:frontend
node --test Tools/AgentHarness/test/test_phase3_frontend_distribution.mjs Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

Thêm các ca backend/HTTP/SQLite hiện hữu sau khi xác định fixture không tự mở trình duyệt hoặc WSL. Dùng danh mục **ca an toàn đã kiểm** cho suite hỗn hợp hoặc chuyển nguyên suite sang O. Đặc biệt, `node --test`, `npm run test:all` và `npm run test:phase1a` không tự bảo đảm IDE-08; `test:all` còn không liệt kê hết Phase 1B/2. Executor không khởi chạy browser, Playwright hoặc WSL, kể cả gián tiếp qua test helper.

**Orchestrator ngoài sandbox:** dùng Windows có Node 24, Edge và toolchain Windows guard; build đúng ứng viên, chạy `npm run test:clean-room`, các suite browser/CDP/Playwright hiện hữu và `test_phase3_desktop_playwright.mjs` bằng Playwright Microsoft Edge (`channel: 'msedge'`). Chạy ma trận Desktop lần lượt trên **server nguồn phục vụ dist** và **server của gói Clean-Room** bằng data dir, profile trình duyệt và cổng cô lập. Dùng F5 thật, thao tác chuột/phím thật. Với RK-036, ghi riêng bằng chứng dialog xuất hiện ở foreground và chọn/hủy trên Windows. Ghi hash ứng viên, hash build/gói, kết quả, trace hoặc ảnh gắn với từng AC; che token và mật khẩu.

## 8. Rủi ro và sổ tương thích ngược

| Rủi ro đã xác định | Cách khóa hồi quy |
|---|---|
| Cập nhật v28 làm mất phép kiểm “schema tương lai”. | Sửa kỳ vọng schema hiện hành tại `test_orchestration.mjs:689,2254`, `test_live_chat_and_file_difference_endpoints.mjs:89,104`, `test_phase1b_sqlite_performance_portable.mjs:31,58`, `test_user_experience_endpoints.mjs:1004`. Chuyển fixture **tương lai** từ 28 sang **29** tại `test_orchestration.mjs:697` và `test_live_chat_and_file_difference_endpoints.mjs:150`. Giữ phép so byte trước/sau, thêm fixture v27 thật có dữ liệu. |
| Streaming chạy được nhưng F5, resume hoặc compact đọc chuỗi rỗng. | Kiểm riêng các caller đọc `body_text`, lượt quota pause có partial, startup recovery và history trộn tin legacy. So văn bản ở **DB, HTTP history và DOM**. |
| Frontend yêu cầu lại toàn history hoặc project stream làm refresh UI mỗi delta. | Đo cả số GET history/state ở hai subscriber chat/project. Project listener bỏ qua `chat-delta` khi không cần. Chỉ reducer của đúng tin nhận phần text mới. |
| Test markup cũ xanh vì `/` vẫn tải UI cũ. | Giữ alias cũ ở URL riêng, đổi hai assertion entry tại §5.3, kiểm bundle hash xuất hiện trong network và React Desktop thật có A16 thao tác được. Không dùng DOM giả hoặc nút ẩn để thỏa selector. |
| Fixture nhánh thưa hoặc Portable lấy nhầm asset từ main. | Build từ overlay đã xác nhận, ghi hash trước copy, so `frontend/dist` với manifest của gói. Kiểm đặc biệt `test_browser_interface.mjs`, `test_phase1a_playwright_and_cleanroom.mjs`, `test_phase1b_sqlite_performance_portable.mjs`. |
| Mất tính năng Phase 1B/2 dù giao diện chính vẫn gửi chat. | Giữ nguyên ca hành vi ở `test_phase1b_rewind_compact_ui.mjs` và `test_phase2_global_pool_and_playwright_ui.mjs`, cùng các suite `test_phase1a_*`, `test_phase1b_*`, `test_phase2_*`, Phase 0 security, orchestration, live chat/diff, UX endpoints, project stacks, E2E và CDP. Đối chiếu theo **tên ca**, không chỉ so tổng số. |
| Test có thể ghi nhầm dữ liệu Owner hoặc gọi provider thật. | Dùng DB, project, profile, cổng và output tạm. Provider fixture cho phép đo xác định. Ghi rõ bằng chứng fixture, Edge, native dialog và Owner UAT ở từng dòng tương ứng. |

**Ranh giới bàn giao.** Chặng **3.2** nhận Mobile Bottom Nav đủ 4 tab, Global Approval Banner mobile, Remote Hardening token hash/TTL/TLS, `RK-032`, `ADV-P2-01/02`. Chặng **3.3** nhận 3 Adaptive Tracks, Custom Roles Form/JSON và Continuous Learning. Chặng **3.4** xử lý nợ BR-026 lịch sử. Desktop 3.1 vẫn phải vận hành các quyền Remote, Approvals và luồng Phase 0–2 đã có.

**Gate 7 và đóng mốc.** Orchestrator lưu bản Plan, ghi hash và chuyển Researcher rà độc lập theo quy trình Company. Trọng tâm rà là API AST của bản khóa, ranh giới transaction–publish, khách hàng đọc `body_text`, quyền public của manifest và fixture Portable trên nhánh thưa. Khi giao Executor, đính kèm hash Plan, grant đúng Allowed Files và thứ tự ba bước. Đóng Chặng 3.1 khi QA/CTO đã ký đúng revision với đủ bằng chứng trong bảng AC.