# Multi-Agents-Harness

**Multi-Agents-Harness** là hệ thống điều phối nhiều coding agent chạy cục bộ (mỗi task một Git worktree và nhánh riêng), xây dựng trên kiến trúc **Go daemon (`ao`) + SQLite CDC/SSE + Electron/React Kanban Board**, kế thừa và mở rộng từ `OrchestratorInc/agent-orchestrator` (commit base `3bb5062fc20b`, giấy phép [Apache-2.0](LICENSE) — xem [NOTICE](NOTICE)).

## Tính năng cốt lõi của Harness

- **Gọn nhẹ, tập trung đúng lõi:** Hỗ trợ đúng **3 AI coding agent** (`Claude Code`, `Codex`, `Antigravity (agy)`), **GitHub**, **Connect Mobile** và **Cua**; đã gỡ bỏ hoàn toàn AO Cloud, GitLab, giả lập điện thoại iOS/Android, PostHog, Sentry, auto-update về repo gốc và 41 adapter AI không dùng.
- **Phân vai 4 vai trò 3 tầng (`Settings → Phân vai`):** Cấu hình `Provider → Model → Effort` và chuỗi fallback cho `ORCHESTRATOR`, `EXECUTOR`, `QA` (lọc adapter đảm bảo chỉ đọc) và `CTO`, kế thừa theo thứ tự `App → Project → Session/Grant`, kèm 3 công cụ MCP chỉ đọc (`harness_role_configs_list`, `harness_grant_get`, `harness_review_get`).
- **Assignment Grant 2 pha (`PHASE_1 → PHASE_2`):** Khóa chặt phạm vi tệp (`AllowedFiles`), `base_revision`, mã phê duyệt (`ownerOlId`) và cấu hình 4 vai khi duyệt. Hỗ trợ cả phiên kiểm tra chỉ đọc (`READ_ONLY` audit grant — tự động kẹp quyền về `default` thay vì kế thừa `Full Access` và hiện nhãn không cho sửa **`Read-only`** trên thanh chat).
- **Vòng tự kiểm & QA độc lập (`LINT_TEST → QA_REVIEW → EXECUTOR_FIX`):**
  - Kiểm tra diff vượt phạm vi `AllowedFiles` (staged, unstaged, untracked, deleted và cả 2 đường dẫn rename) trước `lint/test` và trước `QA`.
  - Chạy `lintCmd` / `testCmd` / `realAppTestCmd` do Owner cấu hình ở cấp dự án (khóa tuần tự `realAppTestCmd` theo `projectID` để tránh đụng port/dữ liệu khi chạy song song).
  - Mở phiên QA sạch **chỉ đọc** (ép sandbox read-only fail-closed trên 3 adapter được hỗ trợ: `codex --sandbox read-only`, `agy acp --sandbox --mode plan`, `claude-code`; prompt phân nhánh theo adapter — `agy`/`claude-code` chỉ dùng công cụ đọc tích hợp và không gọi shell, `codex` chỉ dùng lệnh đọc trong `--sandbox read-only`), trả verdict JSON để daemon xác minh revision thật và chốt trạng thái.
  - Theo dõi worktree real-time sau `QA_PASS`: tự hạ thẻ `Ready → Needs you (Cần kiểm lại / STALE)` qua SSE `/api/v1/events` khi tệp đổi ngoài lượt; đẩy finding cũ vào `History`.
- **Phân xử CTO tự động (`Escalation Cap = 2`):** Sau 2 lần `QA_FAIL` liên tiếp, mở phiên CTO chỉ đọc (`CTO_RUNNING`) có theo dõi lặp lỗi (`CTOStagnationStats`, `HarnessMaxCTORetries = 3`) để quyết định `RETRY_FIX`, `CTO_APPROVE` hoặc `ESCALATE_OWNER`.
- **Chế độ Full Auto (`M2-Full-Auto`):** Công tắc `Full Auto` ON/OFF trên thanh Board (hỗ trợ chế độ chạy đến khi xong, hẹn giờ, hoặc chọn lọc task), chạy song song nhiều worktree, khóa hàng tuần tự theo `worktree_path`, tự gom nhánh + tự gỡ xung đột merge trong integration worktree (không bao giờ sửa repo chính của Owner), kèm Liveness Watchdog và phục hồi an toàn sau restart daemon.
- **Bảo vệ `POL-02`:** Quản lý/poll tài khoản Antigravity (`ProviderAgy`) tắt mặc định (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), không đọc tệp OAuth token trên đĩa.

## Khởi chạy cục bộ (Windows PowerShell)

### Yêu cầu môi trường
- Go toolchain (`GOTOOLCHAIN=auto` tự tải phiên bản theo `backend/go.mod`)
- Node.js 24+ và npm
- Git và ít nhất một trong 3 coding agent CLI được hỗ trợ đã đăng nhập (`claude-code`, `codex`, `agy`)

### Chạy bằng 1 lệnh (`scripts/dev-harness.ps1`)

Script tự đặt `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), `GOTOOLCHAIN=auto` và dùng thư mục dữ liệu cô lập `%LOCALAPPDATA%\Multi-Agents-Harness-Dev` (có thể ghi đè bằng `-DataDir`):

```powershell
# Chạy ứng dụng Desktop Electron
.\scripts\dev-harness.ps1

# Chạy chế độ Web (Go daemon ao-spike.exe serve + Vite UI tại http://127.0.0.1:5173; đặt VITE_AO_API_BASE_URL để nối daemon thật thay vì dữ liệu mock)
.\scripts\dev-harness.ps1 -Web
```

## Build & Kiểm chứng

### Backend Go (từ `backend/`, với `$env:GOTOOLCHAIN = "auto"`)

```powershell
go build ./...
go build -o ..\ao-spike.exe ./cmd/ao
go test -count=1 ./internal/storage/sqlite/store -run TestHarness
go test -count=1 ./internal/harnessloop/...
go test -count=1 ./internal/httpd/controllers -run TestHarness
go test -count=1 ./internal/daemon/... -run TestHarness
go test -count=1 ./internal/httpd -run TestEvents
go test -count=1 ./internal/skillassets/...
```

### Frontend React / Electron (từ `frontend/`)

```powershell
npm run typecheck
npm test
npx vite build --config vite.renderer.config.ts
```

### Đồng bộ hợp đồng API & SQLite (từ thư mục gốc)

```powershell
npm run sqlc    # sinh lại backend/internal/storage/sqlite/gen từ migrations/queries
npm run api     # sinh lại backend/internal/httpd/apispec/openapi.yaml và frontend/src/api/schema.ts
```

## Cấu trúc thư mục chính

| Thư mục / Tệp | Vai trò |
| --- | --- |
| `backend/internal/harnessloop/` | Bộ điều phối lõi (`Coordinator`, `FullAutoManager`, `runner`, `worktree_diff`, `watchdog`) |
| `backend/internal/daemon/` | Khởi chạy daemon, nối Harness/QA/CTO/merge/restart recovery và rào `POL-02` |
| `backend/internal/review/` | Launcher & prompt chỉ đọc cho QA (`HarnessQASpec`) và CTO (`HarnessCTOSpec`) |
| `backend/internal/session_manager/` | Prompt hệ thống Orchestrator/Worker, vòng đời phiên & `skill_bridge` |
| `backend/internal/storage/sqlite/` | Migrations (`goose`), queries (`sqlc`), stores (`harness_*_store.go`) và CDC `change_log` |
| `backend/internal/httpd/` | REST API `/api/v1`, SSE `/api/v1/events`, `access_gate` và OpenAPI spec |
| `backend/internal/cli/` | Cobra CLI mỏng `ao` (gồm `ao harness-review`, `ao spawn --read-only`, `ao report`) |
| `backend/internal/skillassets/` | Bộ hướng dẫn CLI `using-ao` & `bug-triage` nhúng sẵn vào binary daemon |
| `frontend/src/renderer/` | UI Kanban Board, `HarnessGrantPanel`, `HarnessFullAutoButton`, `HarnessRoleRoutingSection` |
| `.agents/` | Bộ rules (`.agents/rules/`) và skills (`.agents/skills/`) cho coding agent phát triển repo |

## Tài liệu tham khảo

| Tài liệu | Nội dung |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Quy ước phát triển, lệnh build/test, hard rules và danh mục Harness rules/skills |
| [task_plan.md](task_plan.md) | Kế hoạch hiện hành và danh sách hạng mục tiếp theo |
| [findings.md](findings.md) | Tổng hợp các khoảng trống/lỗi P1 đã xác minh & xử lý |
| [progress.md](progress.md) | Nhật ký tiến độ, kiểm thử cô lập và bằng chứng `REAL_RUNTIME` |
| [docs/architecture.md](docs/architecture.md) | Kiến trúc nền Go daemon, lifecycle, SQLite CDC và suy diễn trạng thái |
| [docs/backend-code-structure.md](docs/backend-code-structure.md) | Quy tắc phân chia package trong `backend/` |
| [docs/cli/README.md](docs/cli/README.md) | Thiết kế CLI `ao` và ánh xạ route daemon |
| [docs/development.md](docs/development.md) | Hướng dẫn thiết lập môi trường và phát triển cục bộ |
| [docs/daemon-environment.md](docs/daemon-environment.md) | Biến môi trường cấu hình daemon |
| [docs/stack.md](docs/stack.md) | Tổng quan công nghệ nền |
| [DESIGN.md](DESIGN.md) & [ICONS.md](ICONS.md) | Quy chuẩn giao diện và bộ icon editorial |
| [docs/telemetry.md](docs/telemetry.md) | Danh mục sự kiện UI nội bộ (PostHog đã gỡ bỏ; file giữ cho test registry) |

## Giấy phép & Ghi nhận nguồn gốc

Dự án phát hành theo giấy phép [Apache License 2.0](LICENSE). Xem [NOTICE](NOTICE) để biết chi tiết nguồn gốc kế thừa từ `OrchestratorInc/agent-orchestrator` và các thay đổi của `Multi-Agents-Harness`.
