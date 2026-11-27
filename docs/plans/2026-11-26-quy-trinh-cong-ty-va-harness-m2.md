# Quy trình công ty đa-agent phân tầng (M1.5) và ứng dụng Agent Harness Windows (M2 / M2.1 / M2.2)

> **TRẠNG THÁI: COMPLETED** — Đã nghiệm thu toàn bộ Chặng M1.5 (`OL-2026-11-26-A10`) và Chặng M2 / M2.1 / M2.2 (`OL-2026-11-27-A03`, 2026-11-27 00:33:48 +07:00): tích hợp Candidate Revision AI (`03998c51253196514419c1991107a5e05497c8882ff7468fab682de09f92101d`) ra `Tools/AgentHarness/**` (`16/16 PASS` E2E, `100% PASS` Clean-Room Smoke Test, `company-qa PASS`, `company-cto APPROVE` 10/10 G1–G10, Windows Portable `FINAL_RELEASE`); các hạng mục thực chiến tiếp theo chuyển sang `docs/plans/2026-11-26-plan-for-harness.md` (Chặng M3) — cập nhật 2026-11-27

## Context

Kế hoạch này chuẩn hóa toàn bộ quy trình đội ngũ công ty phần mềm đa-agent dùng lâu dài cho mọi dự án (Game Unity, Web/Backend, Desktop App, Công cụ nội bộ, Bảo trì) và lộ trình xây dựng, nâng cấp ứng dụng **Windows Portable Agent Harness** tại `Tools/AgentHarness/**` theo chuỗi quyết định `OL-2026-11-26-A01`..`OL-2026-11-26-A13`:
- **Chặng M1.5 (Đã hoàn tất và được Owner nghiệm thu tại `OL-2026-11-26-A10`)**: Cập nhật bộ luật `.agents/rules/**` và `.agents/skills/**` theo tháp phân tầng Top-Down, mở whitelist `gpt-6.2-sol (xhigh)`, cài đặt `Argon Sunset Watchdog (2026-11-30)`, khóa `Gemini 4 Carbon (OWNER-LOCKED)`, chốt `COMMENTER = Gemini 4 Hydrogen (High)`, xây dựng hạt nhân khóa phân công `assignment_grant.mjs`, hỗ trợ đổi slot `Business <-> Personal` trên cùng tài khoản Codex (`CONTINUATION_BUNDLE.json` + `authorLineage`), tự đối soát đĩa (`reconcile`) sau khi mất chat, và kiểm thử thực chiến qua `TASK-2026-1126-RN-PILOT` (`Tools/HarnessPrototypeRN/`).
- **Chặng M2 Bản Nền (`TASK-2026-1126-HARNESS-M2` Revision B — Đã tích hợp cơ sở tại `Tools/AgentHarness/**` theo `OL-2026-11-26-A10`, `A11`)**: Xây dựng cơ sở dữ liệu bền vững `node:sqlite` (WAL) 8 bảng, 5 không gian chức năng tách biệt `Lanes` & `Usage`, Icon SVG riêng cho `Antigravity` và `Codex`, đóng gói Windows Portable và `clean_room_smoke_test.mjs` chạy trong thư mục tạm hệ thống (`os.tmpdir()`).
- **Nâng cấp M2.1 & M2.2 (`Plan fix 1` theo `OL-2026-11-26-A12` + `Plan fix 2` gộp 5 tính năng mới theo `OL-2026-11-26-A13`)**:
  - Để chống phình scope, bảo toàn 10 file trong `Tools/AgentHarness/**` và giữ bộ test E2E + Clean-Room Smoke Test luôn xanh sạch, lộ trình nâng cấp được tách thành **2 chặng nhỏ có Cổng Nghiệm Thu Owner ở giữa**:
    1. **Chặng M2.1 (`TASK-2026-1126-HARNESS-M2-1` — Hoàn tất `Plan fix 1` + Lõi Dữ Liệu, Kiểm Soát Quota & Phản Biện Đa Luồng `#2, #3, #4`)**:
       - Hoàn tất `Plan fix 1` (Giao diện 3 cột chuẩn **Codex Desktop Dark Shell**, tự động quét & nạp `AGENTS.md` + 29 Rules + 14 Skills thật từ đĩa và truyền xuống tận `lane.projectContext` khi `dispatchLane`, lấy Usage thật từ `codex.exe app-server` & `agy.exe models` với `usedPct: null` trung thực khi CLI chỉ trả danh sách model, tự động migration `ALTER TABLE` cho DB SQLite cũ và loại bỏ mật khẩu literal khỏi chữ ký hàm).
       - **Tính năng `#2` — Replay & Usage Timeline Debugger (Tua lại phiên chạy Agent)**: Đọc log `transcript.jsonl` + biên nhận `company-*` theo từng ticket (`Researcher -> Tech Lead -> Executor -> Tester -> CTO`) để dựng thanh thời gian trực quan (step tokens/turns, thời lượng, tools gọi, điểm `QA_FAIL` / `BLOCKER` / `429 Failover`) và bảng so sánh chi phí/hiệu suất giữa các lần chạy.
       - **Tính năng `#3` — Budget Circuit-Breaker & Auto-Throttle (Cầu chì bảo vệ quota)**: Kiểm tra mức quota còn lại của slot trước khi chạy bước nặng (`high` / `xhigh`). Nếu dưới ngưỡng an toàn cấu hình được (mặc định `<15%` trước giờ reset), chủ động cảnh báo + đề xuất hạ effort (`xhigh -> high` / `high -> medium` cho các vai không bị ghim, đồng thời **bảo vệ tuyệt đối 3 Hard Pins bất biến của M1.5**) hoặc tự động xoay slot `Business <-> Personal` / nick kế tiếp ngay từ đầu bước kèm `CONTINUATION_BUNDLE`.
       - **Tính năng `#4` — A-B Shadow Diff cho cổng phản biện Gate 7 / CTO**: Nạp cùng 1 gói bằng chứng vào 2 luồng phản biện độc lập (`Gemini` vs `Codex`) và tự động tổng hợp **Bảng đối chiếu 2 cột** (Cột 1: Đồng thuận 100%; Cột 2: Mâu thuẫn / Bất đồng kèm trích dẫn `nguồn:dòng`, `severity` và nút chốt quyết định nhanh của Owner trong ~30 giây).
    2. **Cổng Nghiệm Thu Giữa Chặng (`M2.1 -> M2.2`)**: Dừng báo cáo 12 trường `CE-07`, xuất gói Windows Portable M2.1 và chờ Owner nghiệm thu trước khi mở Chặng M2.2.
    3. **Chặng M2.2 (`TASK-2026-1126-HARNESS-M2-2` — Giao Tiếp Điều Khiển Từ Xa & Giọng Nói Tiếng Việt `#1, #5`)**:
       - **Tính năng `#1` — Remote Control Bridge qua `agy remote-control` & `SmartKeepAwake_Worker.ps1`**: Kết nối/hiển thị trạng thái phiên `agy.exe remote-control status` (máy host `desktop-ki1h1jr-quantum-spark`), liên kết cơ chế giữ máy thức nền `SetThreadExecutionState` (đọc trạng thái `keepawake_state.json` của `SmartKeepAwake_Worker.ps1`, tuyệt đối không sửa Power Plan gốc của Windows), và cung cấp hàng đợi chờ duyệt từ xa an toàn (`Assignment Grant`, `Plan`, `CTO Verdict`, `Shadow Diff Adjudication`).
       - **Tính năng `#5` — Voice-to-Ticket tiếng Việt (ghép cặp với luồng từ xa)**: Hỗ trợ nhập giọng nói tiếng Việt (Web Speech API `vi-VN` / upload ghi âm 20–30s / transcript giọng nói offline) -> tự động chuẩn hóa thành **Ticket chuẩn công ty** (`Context`, `Scope`, `Constraints`, `Verification`, `Risk Signals`) và bắt buộc đẩy vào hàng đợi `DRAFT` chờ Owner duyệt (`confirm-draft`) rồi mới cho cấp Grant / chạy Lane.

### Files read in full (C80)

- `AGENTS.md` (1–195)
- `.agents/rules/company-workflow.md` (1–50)
- `.agents/rules/control-plane-governance.md` (1–117)
- `.agents/rules/team-workflow.md` (1–140)
- `.agents/rules/codex-execution-contract.md` (1–127)
- `.agents/rules/executor-ide-safety.md` (1–75)
- `.agents/rules/owner-dialogue-log.md` (1–64)
- `.agents/rules/review-scorecard.md` (1–83)
- `.agents/skills/agent-plan/SKILL.md` (1–57)
- `.agents/skills/agent-orchestrate/SKILL.md` (1–82)
- `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs` (1–328)
- `.agents/skills/agent-orchestrate/scripts/company_merge.mjs` (1–384)
- `.agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs` (1–676)
- `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` (1–354)
- `.agents/skills/agent-research/scripts/run_research.mjs` (1–435)
- `Tools/AgentHarness/package.json` (1–18)
- `Tools/AgentHarness/README.md` (1–34)
- `Tools/AgentHarness/src/db/harness_db.mjs` (1–177 trên cây chính & 1–188 trên nhánh ảo)
- `Tools/AgentHarness/src/core/harness_engine.mjs` (1–737 trên cây chính & 1–980 trên nhánh ảo)
- `Tools/AgentHarness/src/server.mjs` (1–171 trên cây chính & 1–181 trên nhánh ảo)
- `Tools/AgentHarness/src/public/index.html` (1–96 trên cây chính & 1–25 trên nhánh ảo)
- `Tools/AgentHarness/src/public/app.js` (1–464 trên cây chính & 1–834 trên nhánh ảo)
- `Tools/AgentHarness/scripts/package_windows.mjs` (1–113)
- `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` (1–194)
- `Tools/AgentHarness/test/test-harness-e2e.mjs` (1–391 trên cây chính & 1–444 trên nhánh ảo)
- `C:\Users\Vinh\Scripts\SmartKeepAwake_Worker.ps1` (1–158)
- `Tools/AIControlPlane/validate-control-plane.mjs` (1–1205)
- `docs/STATUS.md` (1–134)
- `docs/handoff/2026-11-26-harness-m2.md` (1–63)
- `docs/reviews/2026-11-26-harness-m2-contract-v1.md` (1–48)
- `docs/reviews/2026-11-26-harness-m2-qa.md` (1–14)
- `docs/reviews/2026-11-26-harness-m2-cto.md` (1–22)
- `docs/owner-log/2026-11.md` (420–1046, 2950–3203)
- `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-01.md` (1–83)
- `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-02-m21-m22.md` (1–85)

## Decisions

1. **Ba Đinh Ghim Cố Định (`OL-2026-11-26-A02`, `A04`, `A13`)**:
   - `EXECUTOR` (Coding & Unit Test, kể cả khi mở nhiều sub-agent song song `-w1..-w5` trong 1 lane): **Luôn luôn dùng `Codex gpt-6.2-sol (high)`**.
   - `RESEARCHER` (Khảo sát chỉ đọc & Gate 7): **Luôn luôn dùng `Gemini 4 Neon (High)`**.
   - `COMMENTER` (Chú thích tiếng Việt C# qua `comment-guard.mjs` theo `TW-10`): **Chỉ dùng `Gemini 4 Hydrogen (High)`**.
2. **Tháp Phân Tầng & Quy Tắc Tỷ Lệ Phân Vai 70% Codex / 30% Gemini (`OL-2026-11-26-A04`, `A05`, `A06`, `A11`, `A13`, `A14`)**:
   - **Tỷ lệ 70% Codex / 30% Gemini trong Luật dự án & Cơ chế Engine của Agent Harness (`OL-2026-11-26-A14`)**:
     - **70% công việc thường ngày và độ phức tạp Trung bình – Khó trở xuống (`ROUTINE_TO_MEDIUM_HARD`)** giao cho **Codex** (`gpt-6.2-sol high` cho toàn bộ Coding, Unit Test, Multi-Agent Fan-out `-w1..-w5` & E2E/Smoke Testing; `gpt-6.2-astra medium` hoặc `gpt-6.2-sol xhigh` cho Tech Lead chi tiết hóa hợp đồng, Planner/Architect phụ trợ và CTO từng mảng chấm G1–G10).
     - **30% công việc có độ phức tạp từ Khó trở lên (`HARD_PLUS_CORE_BRAIN`)** giao cho **Gemini** (`Gemini 4 Neon High` cố định cho `RESEARCHER` khảo sát & Gate 7; `Gemini 4 Neon High/XHigh` hoặc `Argon Medium/High` trước `30/11/2026` cho `ORCHESTRATOR` chính, kiến trúc định hướng cực khó và phán quyết đỉnh cao; `Gemini 4 Hydrogen High` cố định cho `COMMENTER` C#).
   - **Tầng 1 (Điều phối & Tư duy định hướng cốt lõi phía Gemini — 30%)**: Antigravity giữ nguyên vai `ORCHESTRATOR` (`Gemini 4 Argon Medium` trước `30/11/2026`, có `Argon Sunset Watchdog` `2026-11-30T00:00:00+07:00` tự chuyển sang `Gemini 4 Neon XHigh`). Model `Gemini 4 Carbon` bị khóa cứng ở chế độ `OWNER-LOCKED`.
   - **Tầng 2 & Tầng 3 (Reasoning kỹ thuật, Tech Lead, Coding, Đa-Agent Fan-Out, Kiểm định & CTO từng mảng phía Codex — 70%)**: Dùng `Codex gpt-6.2-astra (medium)` / `Codex gpt-6.2-sol (xhigh)` cho Tầng 2 + CTO từng mảng, và `Codex gpt-6.2-sol (high)` cố định 100% cho Coding Executor & Tester.
3. **Kiến trúc Ứng dụng Agent Harness M2 + M2.1 + M2.2 (`OL-2026-11-26-A05`..`A13`)**:
   - **Lưu trữ bền vững (`node:sqlite` WAL + Tự động Migration cho DB cũ)**: File `Tools/AgentHarness/src/db/harness_db.mjs` dùng `DatabaseSync` của `node:sqlite` ở chế độ `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`, kèm bộ kiểm tra `PRAGMA table_info(...)` để tự động `ALTER TABLE` nâng cấp không mất dữ liệu cho các DB phiên bản trước (`G9`). Lưu bền vững các bảng: `sessions`, `projects`, `tasks` (có `project_context_json`, `draft_metadata_json`), `assignment_grants`, `lanes` (có `project_context_json`), `messages`, `verdicts`, `account_pool`, `audit_events`, `timeline_events`, `shadow_diffs`, và `remote_approvals`.
   - **Giao diện 3 cột chuẩn Codex Desktop Dark Shell & 5 Không Gian Chức Năng (`OL-2026-11-26-A12`, `A13`)**:
     - Cột 1: `Activity Rail (48px)` chuyển giữa 5 không gian (`COMMAND`, `LANES`, `MAILBOX`, `USAGE`, `AUDIT`), giữ `LANES` và `USAGE` tách biệt tuyệt đối (`0` node DOM trộn lẫn).
     - Cột 2: `Project & Chat Sidebar (260px)` có `+ New chat`, `+ Open Project Path`, cây thư mục `Projects` (`Do an 3`, ...) tự động quét và nạp `AGENTS.md`, `CLAUDE.md`, `.agents/rules/*.md` (29 rules) và `.agents/skills/*/SKILL.md` (14 skills) vào dự án, cuộc chat và lane (`EC-M2-09`), kèm nút **Voice-to-Ticket tiếng Việt (`DRAFT`)** ở M2.2 (`EC-M2-15`).
     - Cột 3: `Main Workspace` hiển thị theo không gian đang chọn:
       1. `COMMAND`: Khung hero `What should we build?`, thanh `This computer / Project / Auto-loaded Rules & Skills`, ô nhập `Do anything...`, cổng duyệt `Assignment Grant`, bảng **A-B Shadow Diff 2 cột (`Gemini` vs `Codex`)** (`EC-M2-13` ở M2.1) và cầu nối **Remote Control Bridge (`agy remote-control` + `SmartKeepAwake`)** (`EC-M2-14` ở M2.2).
       2. `LANES`: Sơ đồ Top-Down Bước 1..9, bảng Lane & Diff, chữ ký `QA_PASS` & `CTO_APPROVE` khóa cứng theo `candidateRevision` (`REVOKED_BY_DIFF` khi trôi diff), và thanh **Replay & Usage Timeline Debugger** (`EC-M2-11` ở M2.1).
       3. `MAILBOX`: Hộp thư trực tiếp có `replyTo`, phiếu lỗi `Finding F-01` bảo toàn số `0` vs `null`, và nút `Quét Đối Soát Đĩa Windows (Reconcile Disk)`.
       4. `USAGE`: Hai cụm thẻ Usage kèm Icon SVG riêng cho `Antigravity` (`icon-antigravity`, đọc `agy.exe models` thật và hiển thị trung thực `usedPct: null` / `"Chưa có số liệu"` khi CLI chỉ trả danh sách model) và `Codex` (`icon-codex`, đọc `codex.exe app-server` thật cửa sổ 5 giờ & 7 ngày), kết hợp **Budget Circuit-Breaker & Auto-Throttle (`<15%`)** (`EC-M2-12` ở M2.1).
       5. `AUDIT`: Hiển thị 3 tầng ngữ cảnh, danh sách 29 file `.agents/rules/*.md` và 14 skill `.agents/skills/*/SKILL.md` đã nạp của dự án đang mở, nhật ký an ninh và nút `Thử Khóa Grant (LOCAL_CLI)`.
   - **Đóng gói Windows Portable & Clean-Room Smoke Test (`AC-15`, `AC-16`, `AC-M2-04`)**:
     - `Tools/AgentHarness/scripts/package_windows.mjs` đóng gói bản Windows Portable ra thư mục đích ngoài `Assets/`, tạo `Start-AgentHarness.cmd`, `Launch-AgentHarness-GUI.vbs` và `RELEASE_MANIFEST.json` (`packageSha256`).
     - `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` đóng gói ứng dụng vào thư mục sạch trong `os.tmpdir()`, khởi chạy server độc lập, kiểm chứng `SHA-256` và chạy trọn luồng E2E cho cả các tính năng mới của M2.1 và M2.2.

## Scope

- **Chặng M1.5 (Đã nghiệm thu)**: `.agents/rules/**`, `.agents/skills/**`, `Tools/AIControlPlane/**`, `Tools/HarnessPrototypeRN/**`.
- **Chặng M2 / M2.1 / M2.2 (`TASK-2026-1126-HARNESS-M2`, `M2.1`, `M2.2` — nằm gọn trong `Tools/AgentHarness/**`, không chạm `Assets/**`, cho phép tách mô-đun con trong `Tools/AgentHarness/src/core/*.mjs` theo `R-08` để giữ code gọn sạch)**:
  - `Tools/AgentHarness/package.json`
  - `Tools/AgentHarness/src/db/harness_db.mjs`
  - `Tools/AgentHarness/src/core/harness_engine.mjs` (và các mô-đun con hỗ trợ trong `Tools/AgentHarness/src/core/*.mjs` nếu vượt ngưỡng dòng)
  - `Tools/AgentHarness/src/server.mjs`
  - `Tools/AgentHarness/src/public/index.html`
  - `Tools/AgentHarness/src/public/app.js`
  - `Tools/AgentHarness/scripts/package_windows.mjs`
  - `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs`
  - `Tools/AgentHarness/test/test-harness-e2e.mjs`
  - `Tools/AgentHarness/README.md`

## Gate 0 — Evidence basis and ambiguity

### Evidence basis

| Kind | File read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| docs | `docs/owner-log/2026-11.md` (`OL-2026-11-26-A05`..`A13`) | Owner yêu cầu sửa giao diện theo bố cục Codex Desktop, tự nạp Rules & Skills thật khi mở dự án, lấy Usage thật (`A12`), đồng thời gộp 5 tính năng mới (Remote Control Bridge, Replay & Usage Timeline Debugger, Budget Circuit-Breaker `<15%`, A-B Shadow Diff 2 cột, Voice-to-Ticket tiếng Việt `DRAFT`) vào Plan và tách làm 2 chặng M2.1 & M2.2 có cổng nghiệm thu ở giữa (`A13`). | Toàn bộ M2.1 & M2.2 | `supports` |
| docs | `docs/reviews/2026-11-26-harness-m2-cto.md:1-22` | CTO (`Codex gpt-6.2-astra medium`) rà Candidate Revision D chỉ ra 3 điểm kỹ thuật cần đóng ở Revision E (M2.1): (1) `G9`: thêm bước `ALTER TABLE` nâng cấp cho DB SQLite cũ; (2) `G5`: `Antigravity` không trả `usedPct` cố định với nhãn `LIVE` khi `agy.exe` chỉ trả danh sách model, và phải truyền `projectContext` xuống tận agent lane khi `dispatchLane`; (3) `G7`: bỏ mật khẩu mặc định literal khỏi chữ ký hàm `createHarnessEngine`. | Bước 1–2 M2.1 | `supports` |
| code | `agents/branches/feature/lane1-agent-harness-m2/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/harness_engine.mjs:208-375` | Đã có `scanProjectRulesAndSkillsSync` (quét đủ `AGENTS.md`, 29 rules, 14 skills), `probeCodexAppServerLive` (đọc JSON-RPC `account/read` & `account/rateLimits/read` từ `codex.exe app-server`) và `probeAgyModelsLive` (đọc 14 model Gemini 4 từ `agy.exe models`). | Bước 1–2 M2.1 | `supports` |
| system | `agy.exe remote-control status` & `C:\Users\Vinh\Scripts\SmartKeepAwake_Worker.ps1:1-158` | `agy.exe remote-control` có 3 subcommand `start`, `status`, `stop` (`Daemon status: not registered / registered`, `Instance name`). `SmartKeepAwake_Worker.ps1` dùng P/Invoke `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` theo dõi tiến trình `agy`, `codex`, `Unity` và ghi trạng thái nguyên tử ra `keepawake_state.json` mà không đụng Power Plan của Windows. | Bước 1–2 M2.2 | `supports` |

### Owner questions

Toàn bộ yêu cầu kiến trúc, danh mục 5 tính năng mới, ranh giới tách 2 chặng **M2.1** (`#2, #3, #4` + hoàn tất `Plan fix 1`) và **M2.2** (`#1, #5`), cũng như yêu cầu dừng ở cuối Pha 1 để trình Plan + Bảng phân công Pha 2 chờ Owner duyệt đã được nêu tường minh tại `OL-2026-11-26-A12` và `OL-2026-11-26-A13`. Không còn câu hỏi mở.

### Gate 1 — Context & Milestone boundary

- **Cổng dừng cuối Pha 1 (hiện tại — `OL-2026-11-26-A13`)**: Sau khi hoàn tất khảo sát mã nguồn thật theo `C80`, cập nhật Plan & Contract mở rộng (`HARNESS-API-CONTRACT-v1.2`) và chạy `RESEARCHER` (`Gemini 4 Neon High`) rà soát Gate 7, Orchestrator **DỪNG LẠI** trình bản Plan mở rộng + Bảng phân công Pha 2 chờ Owner duyệt trước khi viết/tích hợp code.
- **Cổng nghiệm thu giữa chặng (`M2.1 -> M2.2`)**: Sau khi hoàn tất tích hợp Chặng **M2.1** (`Plan fix 1` + `#2 Replay Timeline` + `#3 Budget Circuit-Breaker` + `#4 A-B Shadow Diff`), chạy xanh `test-harness-e2e.mjs` và `clean_room_smoke_test.mjs`, đóng gói Windows Portable M2.1, cập nhật `docs/STATUS.md` + `docs/handoff/2026-11-26-harness-m2.md` + `docs/owner_review/2026-11-26-harness-m2.md`, báo cáo đủ 12 trường `CE-07`, nhắc Owner `/compact` và **chờ Owner nghiệm thu M2.1** rồi mới mở Chặng **M2.2** (`#1 Remote Control Bridge` + `#5 Voice-to-Ticket tiếng Việt`).

### Current-code evidence

| file:line | Symbol / caller | Current behaviour (quoted) | UCC/VCS baseline |
|---|---|---|---|
| `Tools/AgentHarness/src/db/harness_db.mjs:123-176` | `openHarnessDb({ dataDir })` | Chạy `db.exec(SCHEMA)` với `CREATE TABLE IF NOT EXISTS`; cần bổ sung hàm `migrateHarnessSchema(db)` kiểm tra `PRAGMA table_info(tasks)` và `PRAGMA table_info(lanes)` để tự động `ALTER TABLE` thêm cột `project_context_json`, `draft_metadata_json` trên DB cũ (`G9`), đồng thời tạo thêm các bảng `projects`, `timeline_events`, `shadow_diffs`, `remote_approvals`. | Node ESM |
| `Tools/AgentHarness/src/core/harness_engine.mjs:205-208` | `createHarnessEngine(...)` | Tham số mặc định của `createHarnessEngine` còn chứa literal chuỗi mật khẩu (`G7`); cần chuyển sang nhận mã băm SHA-256 tính sẵn (`DEFAULT_OWNER_PASSCODE_SHA256`) để không lưu literal mật khẩu trong chữ ký hàm. | Node ESM |
| `Tools/AgentHarness/src/core/harness_engine.mjs:363-395` | `dispatchLane(token, ...)` | Mới kiểm tra `assignment_grants` và `account_pool` `COOLDOWN_429`; cần bổ sung: (1) gắn `projectContext` (29 rules, 14 skills, `AGENTS.md`) vào bản ghi `lane` (`G5`); (2) kiểm tra **Budget Circuit-Breaker (`<15%` remaining)** trước khi chạy bước `high`/`xhigh` (`EC-M2-12`); (3) chặn dispatch nếu task đang ở trạng thái `DRAFT` từ `Voice-to-Ticket` (`EC-M2-15`). | Node ESM |
| `Tools/AgentHarness/src/core/harness_engine.mjs:619-638` | `getUsageSnapshot(...)` | Trả `ANTIGRAVITY_MODELS` có `usedPct: [34, 28, 12, 0]` cố định khi `sourceStatus` là `'LIVE'` (`G5`); cần sửa thành `sourceStatus: 'LIVE_MODELS_ONLY'`, `usedPct: null` ("Chưa có số liệu % gói — CLI trả danh sách 14 model thật") để trung thực tuyệt đối theo `AC-12`. | Node ESM |
| `C:\Users\Vinh\Scripts\SmartKeepAwake_Worker.ps1:65-118` | `SetThreadExecutionState` & `Write-StateAtomic` | Ghi trạng thái giữ thức nền (`pid`, `mode`, `idleSec`, `remSec`, `busyNames`, `userActive`) vào `keepawake_state.json` và dừng khi có `keepawake_stop.flag`. `harness_engine.mjs` ở M2.2 sẽ đọc file trạng thái này và gọi `agy.exe remote-control status` mà không can thiệp Power Plan hệ thống. | PowerShell / Win32 |

### Reachability & UCC fit

- Toàn bộ mã nguồn `Tools/AgentHarness/**` là Node.js ESM thuần kết hợp kiến trúc Component tương thích React Native trên Windows, giữ nguyên trong đúng 10 file được phép của `Tools/AgentHarness/**`, không chạm `Assets/**` hay C# của Unity.
- Mọi thao tác gọi tiến trình con (`codex.exe app-server`, `agy.exe models`, `agy.exe remote-control status`, `assignment_grant.mjs`, `manage_virtual_branch.mjs`) đều dùng `spawn` / `spawnSync` với `shell: false`, `windowsHide: true`, timeout chặt (`2000ms–10000ms`), tuyệt đối không ghép chuỗi lệnh shell để chống Command Injection (`SC-01`).
- Cơ sở dữ liệu SQLite runtime (`harness_state.db`, `-wal`, `-shm`) luôn mở tại thư mục dữ liệu `dataDir` ngoài vùng Plastic theo dõi (mặc định trong `os.tmpdir()`), và hàm `close()` luôn chạy `PRAGMA wal_checkpoint(TRUNCATE)` trước `db.close()` để giải phóng file lock trên Windows (`R-01`).

### Edge cases

#### Bảng Chân Trị Dữ Liệu Biên Mở Rộng (`Data Edge-Case Truth Table` — Gate 4: `EC-M2-01..EC-M2-15`)

| Mã Ca | Đầu vào / Trạng thái | Quy tắc xử lý trong `harness_engine.mjs` & `harness_db.mjs` | Kết quả đầu ra & HTTP Status |
|---|---|---|---|
| **EC-M2-01 (Idempotent Task Intake — `AC-01`)** | Gửi 2 lần cùng `clientRequestId` + cùng `prompt` vs. cùng `clientRequestId` nhưng khác `prompt`. | Tra bảng `tasks` theo `client_request_id`. Nếu trùng payload $\rightarrow$ trả lại cùng `taskId`; nếu lệch payload $\rightarrow$ từ chối. | Trùng payload: `200 OK` (`deduplicated: true`). Lệch payload: `409 CONFLICT` (`ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`). |
| **EC-M2-02 (Adaptive Team Assembly — `AC-02`)** | Tạo task loại `UI_ONLY` so với `CROSS_DOMAIN_UI_API`. | `UI_ONLY`: chỉ yêu cầu `requiredCtoDomains: ["ui"]`. `CROSS_DOMAIN_UI_API`: yêu cầu `["ui", "backend"]` kèm `LEAD_BACKEND`. | Danh sách `recommendedSlots` và `requiredCtoDomains` khớp đúng loại task. |
| **EC-M2-03 (Pre-Spawn Grant & Model Invariants — `AC-M1.5-01/02`)** | Gọi thực thi lane khi chưa có Grant, hoặc gán `Codex Sol` làm `RESEARCHER`, hoặc gọi `Gemini 4 Carbon` không có mã `OL-`, hoặc gọi `Gemini 4 Argon` sau `2026-11-30T00:00:00+07:00`. | Kiểm tra qua `assignment_grant.mjs` và bảng `assignment_grants` + `audit_events`. | Chặn với `403 FORBIDDEN` (`ERR_GRANT_NOT_APPROVED` / `ERR_INVARIANT_RESEARCHER` / `ERR_CARBON_OWNER_LOCKED` / `ERR_ARGON_SUNSET_EXPIRED`), ghi `REJECTED_PRE_SPAWN`. |
| **EC-M2-04 (Finding F1 trên giá trị `0` vs `null` & Scoped Revision Invalidation — `AC-04`, `AC-05`, `AC-M2-02`)** | Tester gửi Finding `F-01` (`scoreZero: 0`, `scoreUnset: null`); hoặc sau khi CTO ký `APPROVE` trên Revision B lại có 1 byte bị sửa thành Revision C. | Bảo toàn chính xác số `0` khác `null`. Khi `candidate_revision` đổi sang Revision C, chữ ký trên Revision B tự động chuyển thành `REVOKED_BY_DIFF` và chặn `integrate`. | Khi thiếu chữ ký CTO hoặc revision đã trôi: `409 CONFLICT` (`ERR_REVISION_MISMATCH_OR_MISSING_CTO`). Khi đủ chữ ký: `200 OK` + `Release Receipt`. |
| **EC-M2-05 (Same-Email Business <-> Personal 429 Failover & Author Lineage — `AC-07`, `AC-M2-01`)** | Slot `acc1-business` gặp `429`; tự động chuyển sang `acc1-personal` rồi thử dùng `acc1-business` hoặc `acc1-personal` để ký `QA` hoặc `CTO`. | Đưa `acc1-business` vào `COOLDOWN_429`, kích hoạt `acc1-personal`, lưu `CONTINUATION_BUNDLE` và nối cả 2 slot vào `author_lineage_json`. Chặn mọi actor trong `author_lineage_json` tự ký `QA/CTO`. | Failover: `200 OK` (`activeSlotId: "acc1-personal"`). Tự chấm QA/CTO: `403 FORBIDDEN` (`ERR_SELF_APPROVAL_FORBIDDEN`). |
| **EC-M2-06 (Tab Isolation `Lanes` vs `Usage`, Honest Antigravity Usage & Quota Deduplication — `AC-11`, `AC-12`, `G5`)** | Chuyển qua lại giữa tab `Lanes` và tab `Usage`; 2 lane cùng chạy trên `acc1-business`; Antigravity CLI chỉ trả danh sách model chứ không trả `%` quota gói. | `0` node trộn lẫn giữa `Lanes` và `Usage`. `acc1-business` hiển thị 1 thẻ duy nhất (`activeLaneCount: 2`). `antigravity` trả `sourceStatus: "LIVE_MODELS_ONLY"`, `usedPct: null` (không bịa số `%` giả khi `agy.exe` chỉ trả danh sách model). | DOM và `/api/usage` phản ánh chính xác 2 Icon SVG (`icon-antigravity`, `icon-codex`), `deduplicatedByAccountSlot: true`, và `antigravity.models` có `usedPct: null`. |
| **EC-M2-07 (SQLite WAL Restart Persistence, Legacy DB Migration & Clean-Room Portable Package — `AC-10`, `AC-15`, `AC-16`, `G9`)** | Mở một file `harness_state.db` cũ được tạo từ schema bản đầu (chưa có cột `project_context_json` trên `tasks`/`lanes`); hoặc đóng/mở lại server; hoặc chạy `clean_room_smoke_test.mjs` trong `os.tmpdir()`. | `openHarnessDb()` chạy `PRAGMA table_info(...)` và tự động `ALTER TABLE` thêm cột thiếu trong cùng transaction khởi tạo; `close()` chạy `PRAGMA wal_checkpoint(TRUNCATE)`. | Tạo task và dispatch lane trên DB cũ sau migration thành công `100%`; restart giữ nguyên 100% dữ liệu; Clean-Room Smoke Test đạt `100% PASS`. |
| **EC-M2-08 (Persistent Auth Session, No Literal Default Password & Loopback Guard — `R-03`, `G7`)** | Khởi tạo `createHarnessEngine()` không chứa literal mật khẩu trong mã nguồn; gọi API khi chưa login, sau logout, hoặc từ Host khác `127.0.0.1`/`localhost`. | Đối chiếu mật khẩu bằng `timingSafeEqual` với mã băm SHA-256 tính sẵn (`DEFAULT_OWNER_PASSCODE_SHA256`) hoặc biến cấu hình runtime. | Chưa login / đã logout: `401 UNAUTHORIZED`; Host ngoài loopback: `403 LOCAL_HOST_REQUIRED`; `scan-secrets.mjs` và kiểm tra tĩnh `G7` đạt `PASS`. |
| **EC-M2-09 (Auto-Load Rules & Skills on Project Open & Propagate to Dispatched Agent Lane — `OL-2026-11-26-A12`, `G5`)** | Mở dự án `Do an 3` (`POST /api/projects/open`) $\rightarrow$ tạo chat/task mới (`POST /api/tasks`) $\rightarrow$ dispatch lane (`POST /api/lanes/dispatch`). | Tự động quét đĩa nạp `AGENTS.md`, `CLAUDE.md`, 29 file `.agents/rules/*.md` và 14 skill `.agents/skills/*/SKILL.md` vào bảng `projects`, gắn vào `task.projectContext`, và khi `dispatchLane` thì truyền trực tiếp gói `projectContext` (kèm `systemInstructionBrief`) vào bản ghi `lane.projectContext`. | cả `task.projectContext` lẫn `lane.projectContext` đều có `hasAgentsMd: true`, `rulesCount: 29`, `skillsCount: 14` và `systemInstructionBrief` chứa danh mục luật/skill thật. |
| **EC-M2-10 (Live Account Usage Probe từ `codex.exe app-server` & `agy.exe models` — `OL-2026-11-26-A12`)** | Gọi `GET /api/live/codex` và `GET /api/live/agy-models` trên máy Windows của Owner (hoặc trong môi trường test cô lập không có binary ngoài). | `probeCodexAppServerLive()` hỏi JSON-RPC `account/read` & `account/rateLimits/read` lấy `workspaceName`, `planType`, `primaryWindow.usedPct` (5h), `secondaryWindow.usedPct` (7d), `resetsAtIso`. `probeAgyModelsLive()` đọc 14 model Gemini 4 từ `agy.exe models`. | Khi có CLI trên máy: `liveVerified: true`, trả đúng số liệu thật. Khi binary vắng mặt/timeout: trả `503` với `liveVerified: false, reason: "TIMEOUT" | "CLI_UNAVAILABLE"` an toàn, không crash server. |
| **EC-M2-11 (Chặng M2.1 #2 — Replay & Usage Timeline Debugger từ `transcript.jsonl` & `company-*` Receipts — `OL-2026-11-26-A13`, `R-04`)** | Nạp log phiên chạy (`POST /api/timeline/ingest` nhận mảng `steps` hoặc đường dẫn tệp trong vùng được phép) cho một ticket qua nhiều vòng (`Revision A` bị `QA_FAIL` / `429_FAILOVER` $\rightarrow$ `Revision B` đạt `CTO_APPROVE`), nạp lặp 2 lần hoặc có dòng JSONL bị cắt cụt, rồi truy vấn `GET /api/timeline?taskId=...`. | Kiểm tra chống path traversal (`403 ERR_PATH_OUTSIDE_ALLOWED_ROOT`); lưu vào bảng `timeline_events` với khóa chống trùng `UNIQUE(task_id, candidate_revision, step_index)` (`ON CONFLICT DO UPDATE`) để nạp lại idempotent không nhân đôi `tokens_used` hay `duration_ms`; bỏ qua an toàn dòng JSONL hỏng (`skippedMalformedLines`); bảo toàn số `0` khác `null`. | `200 OK` / `201 CREATED` trả về mảng `steps` đúng trình tự `Researcher -> Tech Lead -> Executor -> Tester -> CTO`, đánh dấu chính xác điểm `QA_FAIL` / `BLOCKER` / `429_FAILOVER`, và `runComparison` tính đúng chênh lệch token & thời gian giữa các revision. |
| **EC-M2-12 (Chặng M2.1 #3 — Budget Circuit-Breaker & Auto-Throttle `<15%` Tôn Trọng Hard Pins — `OL-2026-11-26-A13`, `R-01`)** | Trước khi `dispatchLane` bước nặng (`high` hoặc `xhigh`), tính `effectiveRemainingPct = Math.min(remaining5h, remaining7d)` (hoặc `100 - slot.usedPct`). Xét 4 trường hợp: (0) `usedPct === null` (`Antigravity LIVE_MODELS_ONLY` hoặc probe offline); (a) `effectiveRemainingPct < safeRemainingThresholdPct` (`12% < 15%`, threshold `1..95`) với `AUTO_ROTATE` khi slot dự phòng không ở `COOLDOWN_429` và còn `>= 15%`; (b) `THROTTLE_EFFORT` cho vai không bị ghim (`LEAD_UI gpt-6.2-sol xhigh`); (c) `THROTTLE_EFFORT` trên Hard Pin (`EXECUTOR`, `RESEARCHER`, `COMMENTER`) khi không còn slot dự phòng đủ quota. | (0) Khi `usedPct === null` hoặc không xác định được số học, không chặn oan mà trả `circuitBreakerAction: "SKIPPED_UNKNOWN_QUOTA"` kèm ghi audit. (a) Tự động xoay sang slot dự phòng đủ quota (`acc1-business -> acc1-personal`), nối slot mới vào `author_lineage_json`, gắn `CONTINUATION_BUNDLE` sạch và ghi `CIRCUIT_BREAKER_AUTO_ROTATED`. (b) Với vai không bị Hard Pin, hạ 1 bậc effort (`xhigh -> high` hoặc `high -> medium`) và ghi `CIRCUIT_BREAKER_THROTTLED`. (c) Với 3 **Hard Pins bất biến**, **cấm hạ effort** và trả `429 ERR_CIRCUIT_BREAKER_TRIPPED` (`hardPinProtected: true`). | (0) `201 CREATED` (`circuitBreakerAction: "SKIPPED_UNKNOWN_QUOTA"`). (a) `201 CREATED` trên slot mới (`activeSlotId: "acc1-personal"`, `circuitBreakerAction: "AUTO_ROTATED"`). (b) `201 CREATED` với `effort: "high"`, `circuitBreakerAction: "THROTTLED"`. (c) `429 TOO MANY REQUESTS` (`ERR_CIRCUIT_BREAKER_TRIPPED`, `hardPinProtected: true`). |
| **EC-M2-13 (Chặng M2.1 #4 — A-B Shadow Diff 2 Cột `Gemini` vs `Codex` cho Gate 7 / CTO — `OL-2026-11-26-A13`, `R-05`)** | Gửi gói phản biện song song (`POST /api/reviews/shadow-diff`) trên cùng `taskId` và `candidateRevision` gồm Luồng A (`provider: "gemini"`) và Luồng B (`provider: "codex"`), có mục cả 2 bên đồng thuận, mục 2 bên chấm lệch nhau, và mục chỉ 1 bên phát hiện (bất đối xứng). Sau đó Owner chốt (`POST /api/reviews/shadow-diff/adjudicate`), hoặc diff bị sửa (`mutateLaneDiff`). | Từ chối (`400`/`409`) nếu 2 luồng trùng provider/actorId hoặc lệch `candidateRevision`. So khớp **outer-join** theo `gateOrTopic`: mục khớp cả `decision` và `severity` vào **Cột 1 (`consensusItems`)**; mục lệch nhau hoặc chỉ có ở 1 bên (bên kia ghi `OMITTED`) vào **Cột 2 (`conflictItems`)** kèm `file:line` & `severity`. Khi `adjudicate`, kiểm tra `ownerApprovalOlId` (`/^OL-\S+$/`) và chuyển sang `ADJUDICATED_BY_OWNER`; nếu lane đổi `candidateRevision` sau đó thì tự động chuyển sang `STALE_BY_DIFF`. | `201 CREATED` trả về `shadowDiff` tách bạch 2 cột `consensusItems` và `conflictItems` (kể cả mục bất đối xứng `OMITTED`); sau khi Owner chốt trả `200 OK` (`status: "ADJUDICATED_BY_OWNER"`), và khi trôi diff tự động chuyển thành `STALE_BY_DIFF`. |
| **EC-M2-14 (Chặng M2.2 #1 — Remote Control Bridge `agy remote-control` + `SmartKeepAwake` & Duyệt Từ Xa An Toàn — `OL-2026-11-26-A13`, `R-02`)** | HTTP server giữ nguyên Loopback Guard `127.0.0.1` (`EC-M2-08`); gọi `GET /api/remote/status` đọc `agy.exe remote-control status` và `keepAwakeStatePath` (tham số hóa để chạy sạch trong `clean_room_smoke_test.mjs`, mặc định trỏ `keepawake_state.json` của `SmartKeepAwake_Worker.ps1` trên máy Owner); gọi `GET /api/remote/pending-approvals` và `POST /api/remote/approve` (`decision: "APPROVE" \| "REJECT"`, `idempotencyKey`, `ownerApprovalOlId`). | Không bao giờ gọi `powercfg` hay sửa Power Plan gốc (`powerPlanModified: false`); nếu `keepawake_state.json` vắng mặt/PID đã tắt thì báo `keepAwake.status: "STALE_OR_INACTIVE"`. Với `POST /api/remote/approve`: kiểm tra `ownerApprovalOlId` (`/^OL-\S+$/`), trả `200 deduplicated: true` nếu trùng `idempotencyKey` + cùng payload, trả `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` nếu trùng `idempotencyKey` nhưng khác payload, và trả `409` nếu target đang ở `DRAFT` hoặc đã trôi `candidateRevision`. | `GET /api/remote/status`: `200 OK` (`powerPlanModified: false`, `keepAwakeMechanism: "SetThreadExecutionState"`). `POST /api/remote/approve`: `200 OK` (chống replay & kiểm tra lệch payload `409` chính xác `100%`). |
| **EC-M2-15 (Chặng M2.2 #5 — Voice-to-Ticket Tiếng Việt Chuẩn Hóa Thành Hàng Đợi `DRAFT` — `OL-2026-11-26-A13`, `R-03`)** | Gửi transcript giọng nói tiếng Việt có dấu hoặc không dấu (từ Web Speech API `vi-VN` hoặc tệp âm thanh 20–30s kèm transcript) qua `POST /api/tickets/voice-draft`; gửi transcript rỗng hoặc gói âm thanh thiếu transcript khi chưa có STT CLI cục bộ; thử gọi `approveGrant`/`dispatchLane` khi còn `DRAFT`; gọi `POST /api/tickets/confirm-draft` hoặc `POST /api/tickets/discard-draft`. | Nếu gửi gói âm thanh không kèm `transcriptText` và không có STT CLI cục bộ $\rightarrow$ trả `422 ERR_STT_TRANSCRIPT_REQUIRED` (không giả lập chuyển âm); nếu transcript rỗng/nhiễu $\rightarrow$ trả `400 INVALID_VOICE_TRANSCRIPT`. Chuẩn hóa lời nói thành 5 trường (`context`, `scope`, `constraints`, `verification`, `riskSignals`) với `status = 'DRAFT'`. Chặn `approveGrant`/`dispatchLane` khi còn `DRAFT` (`409 ERR_VOICE_TICKET_STILL_DRAFT`). Chặn `confirm-draft` nếu task không ở `DRAFT` (`409 ERR_TASK_NOT_IN_DRAFT`); hỗ trợ hủy nháp `discard-draft` (`status = 'DISCARDED'`). | Tạo bản nháp giọng nói: `201 CREATED` (`task.status === "DRAFT"`). Thiếu STT: `422`. Chạy khi còn `DRAFT`: `409 ERR_VOICE_TICKET_STILL_DRAFT`. Sau `confirm-draft`: `200 OK` (`task.status === "CREATED"`). |

### Tests that must change

- **Test hiện có (`GUARD`)**:
  - `node Tools/AIControlPlane/validate-control-plane.mjs`
  - `node --test Tools/AIControlPlane/test-assignment-grant-and-failover.mjs`
  - `node --test Tools/HarnessPrototypeRN/test/app.test.mjs`
  - `Tools/AgentHarness/test/test-harness-e2e.mjs` (`Ca 1..9` hiện có của M2)
- **Test mới (`RED -> GREEN` theo từng chặng)**:
  - **Ở Chặng M2.1 (`Tools/AgentHarness/test/test-harness-e2e.mjs` mở rộng lên `Ca 10..14` + `clean_room_smoke_test.mjs`)**:
    - `Ca 10 (EC-M2-07 & EC-M2-09 — G5/G9)`: Kiểm thử mở DB SQLite cũ chưa có cột `project_context_json` tự động `ALTER TABLE` thành công; quét 29 rules & 14 skills thật từ đĩa và chứng minh cả `task.projectContext` lẫn `lane.projectContext` (sau `dispatchLane`) đều nhận đủ danh mục luật/skill và `systemInstructionBrief`.
    - `Ca 11 (EC-M2-06 & EC-M2-10 — G5)`: Kiểm thử `probeCodexAppServerLive()` và `probeAgyModelsLive()` trên máy thật, đồng thời xác nhận `getUsageSnapshot()` trả `antigravity.sourceStatus === 'LIVE_MODELS_ONLY'` và `usedPct === null` (không trả số `%` giả).
    - `Ca 12 (EC-M2-11 — Tính năng #2 Replay & Usage Timeline Debugger)`: Nạp dữ liệu `transcript.jsonl` + biên nhận `company-*` qua 2 vòng `Revision A (QA_FAIL & 429_FAILOVER) -> Revision B (CTO_APPROVE)`, kiểm chứng timeline trả đúng thứ tự bước, token, thời lượng, tool calls và `runComparison`.
    - `Ca 13 (EC-M2-12 — Tính năng #3 Budget Circuit-Breaker & Auto-Throttle <15%)`: Kiểm chứng cả 3 nhánh khi quota còn `<15%`: tự động xoay slot `Business -> Personal` ngay từ đầu bước (`AUTO_ROTATED`), hạ effort cho vai không bị ghim (`LEAD_UI xhigh -> high`), và bảo vệ cứng 3 Hard Pins (`EXECUTOR`, `RESEARCHER`, `COMMENTER` trả `429 ERR_CIRCUIT_BREAKER_TRIPPED` khi không còn slot dự phòng).
    - `Ca 14 (EC-M2-13 — Tính năng #4 A-B Shadow Diff Gate 7 / CTO)`: Nạp 2 luồng phản biện độc lập `Gemini` vs `Codex`, kiểm chứng bảng đối chiếu 2 cột tách đúng `consensusItems` (Cột 1) và `conflictItems` kèm `file:line` + `severity` (Cột 2) và luồng Owner chốt quyết định `adjudicate`.
  - **Ở Chặng M2.2 (`Tools/AgentHarness/test/test-harness-e2e.mjs` mở rộng thêm `Ca 15..16` + `clean_room_smoke_test.mjs`)**:
    - `Ca 15 (EC-M2-14 — Tính năng #1 Remote Control Bridge & SmartKeepAwake)`: Kiểm chứng đọc trạng thái `agy.exe remote-control status` (máy host `desktop-ki1h1jr-quantum-spark`), đọc trạng thái `keepawake_state.json` (`SetThreadExecutionState`, `powerPlanModified: false`), liệt kê hàng đợi chờ duyệt và duyệt từ xa an toàn có chống replay `idempotencyKey`.
    - `Ca 16 (EC-M2-15 — Tính năng #5 Voice-to-Ticket Tiếng Việt -> DRAFT -> Confirm)`: Kiểm chứng chuẩn hóa lời nói tiếng Việt thành ticket có đủ 5 mục (`Context`, `Scope`, `Constraints`, `Verification`, `Risk Signals`) ở trạng thái `DRAFT`, chặn `approveGrant`/`dispatchLane` khi còn `DRAFT` (`409 ERR_VOICE_TICKET_STILL_DRAFT`), và cho phép chạy sau khi Owner gọi `confirm-draft`.

### Gate 7 — Independent Plan Scan

Thực hiện bởi `RESEARCHER` (`Gemini 4 Neon High`) qua `run_research.mjs --grant-task TASK-2026-1126-HARNESS-M2 --grant-slot slot-m2-research-gate7`, lưu báo cáo tại `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-01.md` (ràng buộc nền M2) và `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-02-m21-m22.md` (rà soát độc lập Gate 7 cho bản Plan mở rộng gộp `Plan fix 1` + 5 tính năng mới M2.1 & M2.2 theo `OL-2026-11-26-A13`).

## Steps

1. **Pha 1 (Khảo sát + Lập Plan & Contract mở rộng + Rà Gate 7 — thực hiện trong lượt hiện tại theo `OL-2026-11-26-A13`)**:
   - Khảo sát trực tiếp mã nguồn thật `Tools/AgentHarness/**`, `C:\Users\Vinh\Scripts\SmartKeepAwake_Worker.ps1` và CLI `agy.exe remote-control` theo chuẩn `C80`.
   - Cập nhật Plan (`docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md`) và Hợp đồng kỹ thuật mở rộng `HARNESS-API-CONTRACT-v1.2` (`docs/reviews/2026-11-26-harness-m2-contract-v1.md`) gộp `Plan fix 1` và 5 tính năng mới chia thành 2 chặng **M2.1** & **M2.2**.
   - Chạy `RESEARCHER` độc lập (`Gemini 4 Neon High`, `slot-m2-research-gate7`) rà soát Gate 7 cho bản Plan mở rộng, xuất báo cáo `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-02-m21-m22.md` và đối chiếu phản hồi ngay vào Plan.
   - **DỪNG LẠI** cuối Pha 1, trình bản Plan mở rộng + **Bảng phân công Pha 2** chờ Owner duyệt trước khi viết code.
2. **Pha 2 — Chặng M2.1 (`TASK-2026-1126-HARNESS-M2-1`: Hoàn tất `Plan fix 1` + Lõi dữ liệu & kiểm soát `#2, #3, #4` — chỉ chạy sau khi Owner duyệt Bảng phân công Pha 2)**:
   - Cấp phát/gia hạn `Assignment Grant` cho Chặng M2.1.
   - Gọi `CODING EXECUTOR` (`Codex gpt-6.2-sol high`, `slot-m2-exec-harness`) trong nhánh ảo `agents/branches/feature/lane1-agent-harness-m2/codex-gpt-6.2-sol-high` hoàn tất các sửa đổi của `Plan fix 1` (`G5`, `G7`, `G9`) cùng 3 tính năng `#2 Replay & Usage Timeline Debugger`, `#3 Budget Circuit-Breaker & Auto-Throttle (<15%)`, `#4 A-B Shadow Diff 2 cột Gate 7/CTO` và bộ test `RED -> GREEN` (`Ca 1..14`).
   - Chốt mã băm `company-revision`, gọi `TESTER ĐỘC LẬP` (`Codex gpt-6.2-sol high`, `slot-m2-tester-harness`) chạy toàn bộ `test-harness-e2e.mjs` (`14/14 PASS`) và `clean_room_smoke_test.mjs` ở thư mục sạch trong `os.tmpdir()`, ký `company-qa PASS`.
   - Gọi `CTO MẢNG APP` (`Codex gpt-6.2-astra medium`, `slot-m2-cto-app` theo `OL-2026-11-26-A11`) chấm G1–G10 trên đúng revision của M2.1, đợi CTO trả `VERDICT: CTO_APPROVE`, rồi mới chạy `company-cto APPROVE` và `company-integrate` ra `Tools/AgentHarness/**`.
   - **DỪNG TẠI CỔNG NGHIỆM THU GIỮA CHẶNG (`M2.1 -> M2.2`)**: Xuất gói Windows Portable M2.1, cập nhật `docs/owner_review/2026-11-26-harness-m2.md`, báo cáo đủ 12 trường `CE-07` và chờ Owner nghiệm thu M2.1 trước khi sang M2.2.
3. **Pha 2 — Chặng M2.2 (`TASK-2026-1126-HARNESS-M2-2`: Điều khiển từ xa & Giọng nói tiếng Việt `#1, #5` — chỉ chạy sau khi Owner nghiệm thu M2.1)**:
   - Mở nhánh ảo cho Chặng M2.2, gọi `CODING EXECUTOR` (`Codex gpt-6.2-sol high`) triển khai `#1 Remote Control Bridge (agy remote-control + SmartKeepAwake SetThreadExecutionState)` và `#5 Voice-to-Ticket tiếng Việt (DRAFT queue + confirm-draft)` cùng bộ test `RED -> GREEN` (`Ca 15..16`).
   - Gọi `TESTER ĐỘC LẬP` (`Codex gpt-6.2-sol high`) kiểm thử toàn bộ `16/16` ca E2E và `clean_room_smoke_test.mjs`, ký `company-qa PASS`.
   - Gọi `CTO MẢNG APP` (`Codex gpt-6.2-astra medium`) chấm G1–G10, ký `company-cto APPROVE` và tích hợp `company-integrate` ra `Tools/AgentHarness/**`, xuất gói Windows Portable hoàn chỉnh cuối cùng và báo cáo 12 trường `CE-07`.

## Acceptance criteria

| AC | Behaviour | Metric | Threshold | Command | Evidence |
|---|---|---|---|---|---|
| **AC-M2-01** | Toàn bộ lượt gọi `Researcher`, `Tech Lead`, `Coding Executor`, `Independent Tester`, `CTO` đi qua `Assignment Grant` đúng chuẩn tháp phân tầng; hỗ trợ tự đổi `Business <-> Personal` khi gặp `429` và chặn mọi slot trong `authorLineage` tự chấm `QA/CTO`. | File Grant JSON + kết quả test Failover & Self-Approval Block | `100% PASS`; tự chấm QA/CTO bị chặn `HTTP 403 ERR_SELF_APPROVAL_FORBIDDEN`. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Grant JSON & Test log |
| **AC-M2-02** | Cơ sở dữ liệu `node:sqlite` (WAL) tự động migration `ALTER TABLE` cho DB cũ (`G9`), lưu bền vững trạng thái qua các lần đóng/mở lại, không chứa literal mật khẩu mặc định trong chữ ký hàm (`G7`), và thu hồi chữ ký (`REVOKED_BY_DIFF`) khi code bị sửa sau khi CTO duyệt (`AC-05`). | Kết quả test E2E, migration DB cũ & đóng/mở lại DB từ đĩa | `100% PASS`; giữ nguyên 100% trạng thái sau khi restart và tạo task/lane thành công trên DB cũ. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log |
| **AC-M2-03** | Giao diện 3 cột chuẩn Codex Desktop Dark Shell, tách biệt tuyệt đối 2 tab `Lanes` và `Usage` (`0` thành phần trộn lẫn), tự động quét & nạp 29 Rules + 14 Skills + `AGENTS.md` khi mở dự án và truyền xuống tận `lane.projectContext` khi `dispatchLane` (`EC-M2-09`, `G5`), lấy Usage thật từ `codex.exe app-server` & `agy.exe models` và hiển thị `usedPct: null` trung thực khi Antigravity CLI chỉ trả danh sách model (`EC-M2-10`, `G5`). | Kiểm thử DOM/API 5 không gian, Project Auto-Loader & Live Usage Probe | `100% PASS`. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log & UI |
| **AC-M2-04** | Đóng gói bản Windows Portable có launcher mở từ Explorer (`Start-AgentHarness.cmd`, `Launch-AgentHarness-GUI.vbs`) và `RELEASE_MANIFEST.json` (`SHA-256`, truy vết ticket/revision/CTO `AC-15`), vượt qua `clean_room_smoke_test.mjs` ở thư mục sạch trong `os.tmpdir()` (`AC-16`). | Kết quả chạy `clean_room_smoke_test.mjs` | `100% PASS` ở thư mục sạch ngoài repo, `SHA-256` khớp 100%. | `node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` | Smoke test log & Release Manifest |
| **AC-M2-05** | CTO chấm G1–G10, ký `company-cto APPROVE` trên đúng Merkle revision đã `QA_PASS` và chạy `company-integrate` xuất biên nhận mật mã sau khi phiên CTO hoàn tất. | Biên nhận tích hợp `docs/reviews/2026-11-26-harness-m2-receipt.json` | Revision khớp 100%, toàn bộ suite hồi quy control-plane giữ `100% PASS`. | `manage_virtual_branch.mjs company-integrate` | Receipt JSON |
| **AC-M2.1-01** | **Tính năng `#2` (Replay & Usage Timeline Debugger)**: Đọc và dựng chính xác thanh thời gian từ `transcript.jsonl` + biên nhận `company-*` (`Researcher -> Tech Lead -> Executor -> Tester -> CTO`), hiển thị token/turn, thời lượng, tools đã gọi, điểm `QA_FAIL` / `BLOCKER` / `429_FAILOVER` và bảng `runComparison` giữa các lần chạy (`EC-M2-11`). | Kết quả test `Ca 12` trong `test-harness-e2e.mjs` | `100% PASS`; khớp chính xác số bước, mốc lỗi và bảng so sánh chi phí giữa các revision. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log & UI Timeline |
| **AC-M2.1-02** | **Tính năng `#3` (Budget Circuit-Breaker & Auto-Throttle `<15%`)**: Kiểm tra quota còn lại trước bước `high`/`xhigh`; khi `<15%` thì tự động xoay slot `Business <-> Personal` kèm `CONTINUATION_BUNDLE` sạch hoặc hạ 1 bậc effort cho các vai không bị ghim, đồng thời **bảo vệ cứng 100% 3 Hard Pins của M1.5** (`EC-M2-12`). | Kết quả test `Ca 13` trong `test-harness-e2e.mjs` | `100% PASS`; xoay slot hoặc hạ effort đúng quy tắc, chặn hạ effort trái phép trên Hard Pins với `429 ERR_CIRCUIT_BREAKER_TRIPPED`. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log |
| **AC-M2.1-03** | **Tính năng `#4` (A-B Shadow Diff Gate 7 / CTO)**: Tổng hợp 2 luồng phản biện độc lập `Gemini` vs `Codex` trên cùng `candidateRevision` thành bảng 2 cột: Cột 1 (`consensusItems` đồng thuận 100%) và Cột 2 (`conflictItems` mâu thuẫn kèm `file:line`, `severity`) hỗ trợ Owner chốt quyết định (`adjudicate`) (`EC-M2-13`). | Kết quả test `Ca 14` trong `test-harness-e2e.mjs` | `100% PASS`; phân loại chính xác 100% điểm đồng thuận và điểm mâu thuẫn kèm trích dẫn dòng. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log & UI Shadow Diff |
| **AC-M2.2-01** | **Tính năng `#1` (Remote Control Bridge `agy remote-control` + `SmartKeepAwake`)**: Kết nối/đọc trạng thái `agy.exe remote-control status` (máy host `desktop-ki1h1jr-quantum-spark`), đọc trạng thái giữ thức nền `keepawake_state.json` (`SetThreadExecutionState`, không sửa Power Plan gốc), và xử lý duyệt từ xa an toàn có `ownerApprovalOlId` + `idempotencyKey` (`EC-M2-14`). | Kết quả test `Ca 15` trong `test-harness-e2e.mjs` | `100% PASS`; `powerPlanModified === false`, chống replay duyệt từ xa `100%`. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log |
| **AC-M2.2-02** | **Tính năng `#5` (Voice-to-Ticket tiếng Việt -> `DRAFT`)**: Chuyển văn bản giọng nói tiếng Việt thành Ticket chuẩn công ty đủ 5 trường (`Context`, `Scope`, `Constraints`, `Verification`, `Risk Signals`) ở trạng thái `DRAFT`, chặn cứng `approveGrant`/`dispatchLane` khi chưa được Owner `confirm-draft` (`EC-M2-15`). | Kết quả test `Ca 16` trong `test-harness-e2e.mjs` | `100% PASS`; chặn chạy khi còn `DRAFT` (`HTTP 409 ERR_VOICE_TICKET_STILL_DRAFT`) và chạy thông suốt sau `confirm-draft`. | `node --test Tools/AgentHarness/test/test-harness-e2e.mjs` | Test log |

## 5-stage critique

1. **Biên dịch và phụ thuộc:** Ứng dụng `Tools/AgentHarness/` dùng Node.js 24 (`node:sqlite` tích hợp sẵn) và giao diện Web ESM 3 cột không cần bundler hay package ngoài, không chạm C# hay `Packages/manifest.json` của Unity `6000.0.74f1`.
2. **Dữ liệu serialize và wiring:** Cơ sở dữ liệu SQLite WAL luôn mở ở thư mục runtime ngoài cây mã nguồn (`dataDir`), bật `busy_timeout = 5000`, tự động chạy `migrateHarnessSchema(db)` (`PRAGMA table_info` + `ALTER TABLE`) để tương thích ngược 100% với file DB cũ (`G9`), và chạy `wal_checkpoint(TRUNCATE)` trước `db.close()` để không giữ lock file trên Windows.
3. **Vận hành thực tế (Runtime, Quota Protection & Keep-Awake Safety):**
   - Cầu chì quota (`Budget Circuit-Breaker <15%`) ngăn chặn tình trạng chạy bước `high`/`xhigh` khi sắp cạn hạn mức gây đứt gãy giữa chừng, đồng thời không bao giờ làm suy yếu 3 Hard Pins (`EXECUTOR = gpt-6.2-sol high`, `RESEARCHER = Gemini 4 Neon High`, `COMMENTER = Gemini 4 Hydrogen High`).
   - Cầu nối `Remote Control Bridge` chỉ đọc trạng thái `agy.exe remote-control status` và `keepawake_state.json` của `SmartKeepAwake_Worker.ps1` (cơ chế `SetThreadExecutionState` mức tiến trình), tuyệt đối không đụng chạm cấu hình Power Plan của hệ điều hành Windows.
   - Mọi ticket sinh từ `Voice-to-Ticket tiếng Việt` luôn nằm trong vùng đệm an toàn `DRAFT` cho tới khi Owner bấm duyệt.
4. **Authority & Độc lập thẩm định:** `Tech Lead` (`gpt-6.2-sol xhigh`), `Coding Executor` (`gpt-6.2-sol high`), `Independent Tester` (`gpt-6.2-sol high` phiên riêng), `Researcher Gate 7` (`Gemini 4 Neon High`) và `CTO` (`Codex gpt-6.2-astra medium`) tách biệt quyền hạn; tính năng `A-B Shadow Diff` giúp đối chiếu trực tiếp hai hệ tư duy `Gemini` và `Codex` trên cùng một gói bằng chứng mà vẫn giữ quyền phán quyết cuối cùng cho Owner.
5. **Đóng gói Windows Portable & Clean-Room Release Gate:** Giữ nguyên phạm vi 10 file trong `Tools/AgentHarness/**`; chia làm 2 chặng **M2.1** và **M2.2** có cổng nghiệm thu của Owner ở giữa giúp kiểm soát chặt độ phức tạp và đảm bảo `clean_room_smoke_test.mjs` luôn xanh 100% ở mọi mốc bàn giao.

## Document impact

- Cập nhật `docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md`, `docs/plans/README.md`, `docs/reviews/2026-11-26-harness-m2-contract-v1.md`, `docs/STATUS.md`, `docs/handoff/2026-11-26-harness-m2.md`, `docs/owner_review/2026-11-26-harness-m2.md`.
- Tạo mới báo cáo Gate 7 cho lộ trình mở rộng M2.1 & M2.2 tại `docs/research/2026-11-26-quy-trinh-cong-ty-va-harness-m2/research-02-m21-m22.md`.

## Verification

Chạy `node --test Tools/AgentHarness/test/test-harness-e2e.mjs`, `node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs`, `node --test Tools/AIControlPlane/test-assignment-grant-and-failover.mjs`, `node --test Tools/HarnessPrototypeRN/test/app.test.mjs`, `node Tools/AIControlPlane/validate-control-plane.mjs`, và `node Tools/AIControlPlane/scan-secrets.mjs`.

## Plan fix 1 — Giao diện chuẩn Codex Desktop, Tự động nạp Rules & Skills thật khi mở Dự án và Lấy Usage thật từ Tài khoản (`OL-2026-11-26-A12`)

1. **Nguyên nhân cần sửa (`OL-2026-11-26-A12` & Findings `G5, G7, G9` từ CTO trên Revision D)**:
   - Giao diện ở Revision B thiết kế dạng 5 tab biểu mẫu nền sáng, cần chuyển sang bố cục **Codex Desktop 3 cột nền tối** (`Activity Rail 48px`, `Sidebar Projects & New chat 260px`, `Main Workspace + Floating Composer`).
   - Khi mở/chọn một dự án trên máy Windows, Harness phải **tự động quét đĩa thật của thư mục dự án đó** để nạp sẵn `AGENTS.md`, `.agents/rules/*.md` (29 rules) và `.agents/skills/*/SKILL.md` (14 skills) vào `projectContext` của dự án, gắn vào `task.projectContext` khi tạo chat mới và truyền xuống tận `lane.projectContext` khi `dispatchLane` (`G5`).
   - Khi mở file DB SQLite cũ chưa có cột `project_context_json`, `openHarnessDb()` phải tự động kiểm tra `PRAGMA table_info(...)` và chạy `ALTER TABLE` để không làm gãy `createTask()` trên DB cũ (`G9`).
   - Loại bỏ literal mật khẩu mặc định khỏi chữ ký hàm `createHarnessEngine()` (`G7`).
   - Cơ chế Usage đọc dữ liệu thật trực tiếp từ `codex.exe app-server` (`account/read` + `account/rateLimits/read`) và `agy.exe models`; riêng thẻ `Antigravity` trong `getUsageSnapshot()` phải trả `sourceStatus: 'LIVE_MODELS_ONLY'` và `usedPct: null` để phản ánh trung thực việc CLI `agy.exe` chỉ trả danh sách 14 model chứ không trả phần trăm quota gói (`AC-12`, `G5`).

### Plan fix consistency

- **Phạm vi file (`Allowed Files`)**: Giữ nguyên trong đúng 10 file của `Tools/AgentHarness/**`.
- **Tương thích ngược với bộ kiểm thử (`EC-M2-01..10`)**: Giữ nguyên toàn bộ API của `Ca 1..9`, cập nhật `Ca 6` khớp với `antigravity.models[].usedPct === null` (`LIVE_MODELS_ONLY`), mở rộng `Ca 10` kiểm chứng cả `ALTER TABLE` migration trên DB cũ lẫn `lane.projectContext`, và giữ `Ca 11` kiểm chứng `probeCodexAppServerLive()` + `probeAgyModelsLive()`.

## Plan fix 2 — Gộp 5 Tính Năng Nâng Cấp Mới và Tách Lộ Trình 2 Chặng M2.1 & M2.2 Có Cổng Nghiệm Thu Owner Ở Giữa (`OL-2026-11-26-A13`)

1. **Mục tiêu nâng cấp (`OL-2026-11-26-A13`)**:
   - Gộp 5 nhóm tính năng nâng cấp mới của ứng dụng Agent Harness Windows (`#1 Remote Control Bridge qua agy remote-control + SmartKeepAwake`, `#2 Replay & Usage Timeline Debugger`, `#3 Budget Circuit-Breaker & Auto-Throttle <15%`, `#4 A-B Shadow Diff Gate 7 / CTO`, `#5 Voice-to-Ticket tiếng Việt -> DRAFT`) vào cùng lộ trình kế hoạch.
   - Đánh giá rủi ro kỹ thuật và chia thành **2 chặng nhỏ có Cổng Nghiệm Thu Owner ở giữa** để tránh phình scope trong một lượt code và giữ bộ test E2E + Clean-Room Smoke Test luôn xanh:
     - **Chặng M2.1 (`TASK-2026-1126-HARNESS-M2-1`)**: Hoàn tất dứt điểm `Plan fix 1` (Revision E đóng toàn bộ finding `G1, G5, G7, G8, G9` của CTO) + triển khai 3 tính năng lõi dữ liệu & kiểm soát nội bộ:
       - **`#2` Replay & Usage Timeline Debugger (`EC-M2-11`)**: Bảng `timeline_events`, API `/api/timeline/ingest` & `GET /api/timeline`, đọc `transcript.jsonl` + biên nhận `company-*`, dựng thanh thời gian trực quan và bảng `runComparison`.
       - **`#3` Budget Circuit-Breaker & Auto-Throttle (`EC-M2-12`)**: Kiểm tra ngưỡng an toàn `<15%` còn lại trước bước `high`/`xhigh` trong `dispatchLane` (và endpoint `/api/usage/circuit-breaker`), tự động xoay slot `Business <-> Personal` kèm `CONTINUATION_BUNDLE` sạch hoặc đề xuất/hạ effort cho vai không bị ghim, đồng thời bảo vệ bất biến 3 Hard Pins (`EXECUTOR`, `RESEARCHER`, `COMMENTER`).
       - **`#4` A-B Shadow Diff cho Gate 7 / CTO (`EC-M2-13`)**: Bảng `shadow_diffs`, API `POST /api/reviews/shadow-diff`, `GET /api/reviews/shadow-diff`, `POST /api/reviews/shadow-diff/adjudicate`, tổng hợp 2 luồng `Gemini` vs `Codex` thành bảng đối chiếu 2 cột (`consensusItems` & `conflictItems` có `file:line` + `severity`).
     - **Cổng Nghiệm Thu Owner Giữa Chặng (`M2.1 -> M2.2`)**: Sau khi CTO ký `CTO_APPROVE` và tích hợp Chặng M2.1 ra `Tools/AgentHarness/**`, Orchestrator dừng báo cáo 12 trường `CE-07` để Owner nghiệm thu M2.1 trước khi mở Chặng M2.2.
     - **Chặng M2.2 (`TASK-2026-1126-HARNESS-M2-2`)**: Triển khai 2 tính năng giao tiếp ngoại vi từ xa & giọng nói tiếng Việt:
       - **`#1` Remote Control Bridge (`EC-M2-14`)**: Bảng `remote_approvals`, API `GET /api/remote/status`, `GET /api/remote/pending-approvals`, `POST /api/remote/approve`, kết nối `agy.exe remote-control status` (host `desktop-ki1h1jr-quantum-spark`) và đọc trạng thái `keepawake_state.json` của `SmartKeepAwake_Worker.ps1` (`SetThreadExecutionState`, không sửa Power Plan gốc).
       - **`#5` Voice-to-Ticket tiếng Việt (`EC-M2-15`)**: API `POST /api/tickets/voice-draft` và `POST /api/tickets/confirm-draft`, tích hợp Web Speech API `vi-VN` / upload ghi âm / transcript giọng nói trên UI, chuẩn hóa thành Ticket đủ 5 trường (`Context`, `Scope`, `Constraints`, `Verification`, `Risk Signals`) ở trạng thái `DRAFT` chờ Owner duyệt.

### Plan fix consistency

- **Rà soát với Decisions & Scope trước đó**:
  - Giữ nguyên tuyệt đối 3 Hard Pins (`EXECUTOR = Codex gpt-6.2-sol high`, `RESEARCHER = Gemini 4 Neon High`, `COMMENTER = Gemini 4 Hydrogen High`), cơ chế `Argon Sunset Watchdog (2026-11-30)`, khóa `Gemini 4 Carbon (OWNER-LOCKED)` và quyết định san tải `CTO (app)` sang `Codex gpt-6.2-astra (medium)` (`OL-2026-11-26-A11`).
  - Giữ nguyên danh sách **10 file Allowed Files** trong `Tools/AgentHarness/**` (mọi bảng SQLite mới nằm trong `src/db/harness_db.mjs`, logic nghiệp vụ trong `src/core/harness_engine.mjs`, route HTTP trong `src/server.mjs`, giao diện trong `src/public/index.html` & `src/public/app.js`, và các ca kiểm thử `Ca 10..16` trong `test/test-harness-e2e.mjs` + `scripts/clean_room_smoke_test.mjs`). Không chạm `Assets/**` và không làm tăng ngân sách `always-on`.
- **Rà soát với Bảng Tiêu Chí Nghiệm Thu (`Acceptance Criteria`)**:
  - Giữ nguyên `AC-M2-01..AC-M2-05` và bổ sung 5 tiêu chí đo lường tất định `AC-M2.1-01..AC-M2.1-03` (cho Chặng M2.1) cùng `AC-M2.2-01..AC-M2.2-02` (cho Chặng M2.2).

## Recommended model/effort per milestone (Delegation Briefs)

- **Chặng M1.5**: Đã hoàn tất và nghiệm thu (`OL-2026-11-26-A10`).
- **Pha 1 Khảo sát, Lập Plan Mở Rộng & Rà Gate 7 cho M2.1 & M2.2 (Hiện tại — `OL-2026-11-26-A13`)**:
  - `ORCHESTRATOR / PLANNER`: `Gemini 4 Argon (Medium)` (trước 30/11/2026).
  - `RESEARCHER (Gate 7)` (`slot-m2-research-gate7`): Cố định **`Gemini 4 Neon (High)`** (`READ_ONLY`, `maxTurns: 2`).
- **Pha 2 — Chặng M2.1 (`TASK-2026-1126-HARNESS-M2-1`: Hoàn tất `Plan fix 1` + `#2 Replay Timeline`, `#3 Budget Circuit-Breaker`, `#4 A-B Shadow Diff` — Chờ Owner duyệt Bảng phân công Pha 2)**:
  - `ORCHESTRATOR`: `Gemini 4 Argon (Medium)` (giữ khóa `STATUS.md`).
  - `TECH LEAD / CONTRACT DESIGNER (Tầng 2)` (`slot-m2-tech-lead`): **`Codex gpt-6.2-sol (xhigh)`** (hoặc `Codex gpt-6.2-astra medium`, `READ_ONLY`, `maxTurns: 2`).
  - `CODING EXECUTOR (Tầng 3)` (`slot-m2-exec-harness`): Cố định **`Codex gpt-6.2-sol (high)`** (`WRITE_ISOLATED_BRANCH`, `Tools/AgentHarness/**`, `maxTurns: 4`).
  - `TESTER ĐỘC LẬP` (`slot-m2-tester-harness`): **`Codex gpt-6.2-sol (high)`** độc lập với `authorLineage` (`READ_AND_TEST`, `maxTurns: 4`).
  - `CTO MẢNG APP (Tầng 4)` (`slot-m2-cto-app` — san tải cho Gemini theo `OL-2026-11-26-A11`): **`Codex gpt-6.2-astra (medium)`** độc lập với `authorLineage` và `Tester` (`READ_ONLY`, `maxTurns: 2`).
- **Pha 2 — Chặng M2.2 (`TASK-2026-1126-HARNESS-M2-2`: `#1 Remote Control Bridge agy remote-control + SmartKeepAwake` & `#5 Voice-to-Ticket tiếng Việt` — Chỉ mở sau khi Owner nghiệm thu M2.1)**:
  - `ORCHESTRATOR`: `Gemini 4 Argon (Medium)` (hoặc `Gemini 4 Neon XHigh` từ 30/11/2026).
  - `CODING EXECUTOR (Tầng 3)` (`slot-m2-exec-harness`): Cố định **`Codex gpt-6.2-sol (high)`** (`WRITE_ISOLATED_BRANCH`, `Tools/AgentHarness/**`, `maxTurns: 4`).
  - `TESTER ĐỘC LẬP` (`slot-m2-tester-harness`): **`Codex gpt-6.2-sol (high)`** độc lập với `authorLineage` (`READ_AND_TEST`, `maxTurns: 4`).
  - `CTO MẢNG APP (Tầng 4)` (`slot-m2-cto-app`): **`Codex gpt-6.2-astra (medium)`** độc lập với `authorLineage` và `Tester` (`READ_ONLY`, `maxTurns: 2`).
