# Task Plan — Multi-Agents-Harness (Nhánh `Vinh_dev`)

- **Repo & Nhánh:** `D:\Multi-Agents-Harness` (`Vinh_dev`, base upstream `3bb5062fc20b`)
- **Nhật ký tiến độ chi tiết:** [progress.md](progress.md) · **Các finding P1 đã xử lý:** [findings.md](findings.md)
- **Bảo toàn phạm vi:** Giữ quản lý tài khoản Antigravity tắt mặc định theo `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); mọi thay đổi chỉ `git commit` / `git push` khi có duyệt rõ ràng từ Owner.

---

## 1. Các mốc đã hoàn thành (`done`)

1. **Mốc 1 — Assignment Grant & Role Routing cơ bản (`done`):**
   - Kế hoạch: [docs/plans/2026-12-08-plan-harness-on-orchestrator.md](docs/plans/2026-12-08-plan-harness-on-orchestrator.md) · UAT: [docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-1.md](docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-1.md).
   - Bảng `harness_session_grants`, cổng duyệt `PHASE_2`, chặn `409 HARNESS_GRANT_REQUIRED`, UI Board/Inspector, tắt `ProviderAgy` mặc định (`POL-02`), launcher `scripts/dev-harness.ps1`.
2. **Mốc 2 Lát cắt 1 (`M2-Slice-1`) — Vòng tự kiểm, QA chỉ đọc, Revision Fencing & SSE CDC (`done`):**
   - Kế hoạch: [docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md](docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md) · UAT: [docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md](docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md).
   - `worktree_diff.go` (`AllowedFiles` M/A/D/R), `lintCmd`/`testCmd`/`realAppTestCmd` cấp dự án, khóa đơn-lượt `active_run_id`, fence `QARoundID`, token QA `Grant.Harness`, `STALE` watcher + SSE `change_log` replay, startup pre-API snapshot `CaptureStartupRuns`.
3. **Full Auto (`M2-Full-Auto`), CTO Arbitration tự động, Agy Read-Only QA & Ổn định UI (`done`):**
   - Kế hoạch: [docs/plans/2026-12-09-plan-full-auto.md](docs/plans/2026-12-09-plan-full-auto.md).
   - Công tắc `Full Auto` ON/OFF, khóa hàng theo `worktree_path`, tự gom nhánh & tự gỡ conflict trong integration worktree riêng, `Settings → Phân vai` 4 vai trò 3 tầng, CTO Arbitration chỉ đọc tự động (`CTO_RUNNING`, `CTOStagnationStats`), Agy read-only QA (`acp --sandbox --mode plan`), Liveness Watchdog (`watchdog.go`), timeout `qa-submit` 6 phút, nút về **Board** trên thanh chat worker, và tối ưu chống treo UI Electron.
4. **Dọn dẹp & Đồng bộ Tài liệu Markdown / Rules / Skills (`done`, `2026-12-17`):**
   - Đã xóa 187 file Markdown thừa từ upstream (Nhóm 2 + Nhóm 3), dọn `agents/` và `Tools/`, đưa `/ao-spike.exe` và `/Latest_Task/` vào `.gitignore`.
   - Đã đồng bộ `AGENTS.md`, `README.md`, 3 Harness rules, 4 Harness skills, `task_plan.md` và bổ sung `backend/internal/skillassets/using-ao/commands/harness-review.md`.
5. **Chặng B — Vá lỗi P1 va chạm song song `real_app_test_cmd` cùng dự án (`done`, commit `a9f7ff3`):**
   - Bối cảnh: [progress.md](progress.md#L479) (khi `Full Auto` chạy song song 2 worktree cùng `projectID` dễ tranh chấp port cố định và thư mục persist dùng chung).
   - Đã thêm mutex khóa tuần tự theo `projectID` trong `buildHarnessVerifyQARealAppFn` (`backend/internal/daemon/daemon.go`), báo lỗi tường minh theo trạng thái `TimedOut` / bị kill / exit code, và hỗ trợ dự án non-web khi khai báo rõ `real_app_test_cmd`.

---

## 2. Hạng mục tiếp theo (Active Backlog)

### Chặng A — Dọn & tùy biến CodeBase (`in_progress`)
- **Mục tiêu:** Rà soát và tinh gọn các file thừa từ upstream, cắt các đường kết nối/telemetry upstream không mong muốn và đồng bộ kiến trúc/quy tắc đúng phạm vi sản phẩm `Multi-Agents-Harness`.
- **Đã hoàn thành:**
  - **Commit `f3c578e`:** Xóa 205 file thừa từ upstream (`frontend/src/docs/`, `docs/{screenshots,pr-evidence,assets,research/assets,performance}`, `integrations/grok-bot/`, `context7.json`, `deploy-docs.yml`, `.claude/`, 10 ảnh promo) và sửa 10 liên kết hỏng.
  - **Commit `a9f7ff3`:** Xóa 2,016 file mobile/legacy từ upstream (`packages/mobile/`, `packages/ao*`, `experiments/`, workflow/script mobile) trong khi giữ lại `product-ui`/`shared`/`cloud-client`, đồng thời đồng bộ UI Phân vai / MCP và danh mục LAN/access.
  - **Commit `7bab09a` (Batch 2 / `B+`):** Đồng bộ `session_manager/prompt.go` (mô hình Harness 4 vai trò + 3 công cụ MCP chỉ đọc + gỡ prompt `Orchestrator Cloud`), chuẩn hóa license `frontend/package.json` sang `Apache-2.0`, xóa trắng 4 Sentry DSN của upstream, và tắt fallback auto-update mặc định về upstream (`Untrivial-ai/agent-orchestrator`) trừ khi đặt tường minh `AO_RELEASE_REPO`. (Ghi chú: hạng mục UI/API mở khóa `escalationLocked` được hoãn do Owner dự kiến thiết kế lại luồng này.)
  - **Commit `a2618e3` (Đợt 3.1):** Dọn sạch toàn bộ AO Cloud (`contracts/cloud/`, `packages/cloud-client/`, submodule `private/ao-cloud`, backend Cloud/Move routes/CLI/services, `@workos-inc/node`, 581 file / ~208,000 dòng xóa, giữ nguyên SQLite migrations & Connect Mobile).
  - **Đợt 3.2 (hoàn thành, chờ commit):** Thu gọn toàn hệ thống còn đúng **3 AI (`claude-code`, `codex`, `agy`)** (xóa 41 AI adapter thừa, ~1,018 file backend + 90 file frontend), xóa **GitLab** và **giả lập điện thoại iOS/Android (`device/local`)**, giữ nguyên **Cua (`cuadriver`)**, **GitHub**, **Connect Mobile** và **Harness**; gỡ hoàn toàn **PostHog (`posthog-js`)** và dọn sạch dấu vết hãng gốc (nút Star, email `prasad@untrivial.ai`, link `OrchestratorInc`/`Untrivial-ai`, đổi nhãn `Orchestrator.inc` → `Multi-Agents-Harness`).
- **Phạm vi tùy chọn còn lại:** Bổ sung quy tắc nghiệp vụ tùy biến (`CheckRoleIndependence`, UI `fallbacks[]` cho QA, chuyển nóng model cho Orchestrator).

### Chặng C — `M2-Slice-2`: Xoay tài khoản tự động khi quota ≤ 5% (`pending`)
- **Mục tiêu:** Theo dõi hạn mức mỗi 5 phút và xoay tài khoản Codex ở ngưỡng `≤ 5%` theo thứ tự ưu tiên; giữ `ProviderAgy` tắt mặc định theo `POL-02` cho tới khi xác minh đường CLI chính thức không chạm token file.

### Chặng D — Cải tiến UI tùy chọn (`pending`)
- **Mục tiêu:** Cho phép bấm vào dòng lệnh nền đang chạy trong chat để xem tiến trình con / 20–30 dòng cuối log của task `agy`.
