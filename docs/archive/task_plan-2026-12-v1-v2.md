> **[LƯU TRỮ LỊCH SỬ — V1/V2 (08/12–21/12/2026)]** Tài liệu này đã được thay thế bởi [todo.md](../../todo.md) làm bản đồ công việc chính duy nhất.

# Task Plan — Multi-Agents-Harness (Nhánh `Vinh_dev`)

- **Repo & Nhánh:** `D:\Multi-Agents-Harness` (`Vinh_dev`, base upstream `3bb5062fc20b`)
- **Nhật ký tiến độ chi tiết:** [progress.md](progress-2026-12-v1-v2.md) · **Các finding P1 đã xử lý:** [findings.md](../../findings.md)
- **Bảo toàn phạm vi:** Giữ quản lý tài khoản Antigravity tắt mặc định theo `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); mọi thay đổi chỉ `git commit` / `git push` khi có duyệt rõ ràng từ Owner.

---

## 1. Các mốc đã hoàn thành (`done`)

1. **Mốc 1 — Assignment Grant & Role Routing cơ bản (`done`):**
   - Kế hoạch: [docs/plans/2026-12-08-plan-harness-on-orchestrator.md](../plans/2026-12-08-plan-harness-on-orchestrator.md) · UAT: [docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-1.md](../owner_review/2026-12-08-huong-dan-nghiem-thu-moc-1.md).
   - Bảng `harness_session_grants`, cổng duyệt `PHASE_2`, chặn `409 HARNESS_GRANT_REQUIRED`, UI Board/Inspector, tắt `ProviderAgy` mặc định (`POL-02`), launcher `scripts/dev-harness.ps1`.
2. **Mốc 2 Lát cắt 1 (`M2-Slice-1`) — Vòng tự kiểm, QA chỉ đọc, Revision Fencing & SSE CDC (`done`):**
   - Kế hoạch: [docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md](../plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md) · UAT: [docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md](../owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md).
   - `worktree_diff.go` (`AllowedFiles` M/A/D/R), `lintCmd`/`testCmd`/`realAppTestCmd` cấp dự án, khóa đơn-lượt `active_run_id`, fence `QARoundID`, token QA `Grant.Harness`, `STALE` watcher + SSE `change_log` replay, startup pre-API snapshot `CaptureStartupRuns`.
3. **Full Auto (`M2-Full-Auto`), CTO Arbitration tự động, Agy Read-Only QA & Ổn định UI (`done`):**
   - Kế hoạch: [docs/plans/2026-12-09-plan-full-auto.md](../plans/2026-12-09-plan-full-auto.md).
   - Công tắc `Full Auto` ON/OFF, khóa hàng theo `worktree_path`, tự gom nhánh & tự gỡ conflict trong integration worktree riêng, `Settings → Phân vai` 4 vai trò 3 tầng, CTO Arbitration chỉ đọc tự động (`CTO_RUNNING`, `CTOStagnationStats`), Agy read-only QA (`acp --sandbox --mode plan`), Liveness Watchdog (`watchdog.go`), timeout `qa-submit` 6 phút, nút về **Board** trên thanh chat worker, và tối ưu chống treo UI Electron.
4. **Dọn dẹp & Đồng bộ Tài liệu Markdown / Rules / Skills (`done`, `2026-12-17`):**
   - Đã xóa 187 file Markdown thừa từ upstream (Nhóm 2 + Nhóm 3), dọn `agents/` và `Tools/`, đưa `/ao-spike.exe` và `/Latest_Task/` vào `.gitignore`.
   - Đã đồng bộ `AGENTS.md`, `README.md`, 3 Harness rules, 4 Harness skills, `task_plan.md` và bổ sung `backend/internal/skillassets/using-ao/commands/harness-review.md`.
5. **Chặng B — Vá lỗi P1 va chạm song song `real_app_test_cmd` cùng dự án (`done`, commit `a9f7ff3`):**
   - Bối cảnh: [progress.md](progress-2026-12-v1-v2.md#L481) (khi `Full Auto` chạy song song 2 worktree cùng `projectID` dễ tranh chấp port cố định và thư mục persist dùng chung).
   - Đã thêm mutex khóa tuần tự theo `projectID` trong `buildHarnessVerifyQARealAppFn` (`backend/internal/daemon/daemon.go`), báo lỗi tường minh theo trạng thái `TimedOut` / bị kill / exit code, và hỗ trợ dự án non-web khi khai báo rõ `real_app_test_cmd`.
6. **Chặng A — Dọn & tinh gọn CodeBase + Đồng bộ tài liệu hậu-CodeBase (`done`, `2026-12-17..18`):**
   - **Commit `f3c578e`:** Xóa 205 file thừa từ upstream (`frontend/src/docs/`, `docs/{screenshots,pr-evidence,assets,research/assets,performance}`, `integrations/grok-bot/`, `context7.json`, `deploy-docs.yml`, `.claude/`, 10 ảnh promo) và sửa 10 liên kết hỏng.
   - **Commit `a9f7ff3`:** Xóa 2,016 file mobile/legacy từ upstream (`packages/mobile/`, `packages/ao*`, `experiments/`, workflow/script mobile), đồng bộ UI Phân vai / MCP và danh mục LAN/access.
   - **Commit `7bab09a` (Batch 2 / `B+`):** Đồng bộ `session_manager/prompt.go` (mô hình Harness 4 vai trò + 3 công cụ MCP chỉ đọc + gỡ prompt `Orchestrator Cloud`), chuẩn hóa license `frontend/package.json` sang `Apache-2.0`, xóa trắng 4 Sentry DSN của upstream, và tắt fallback auto-update mặc định về upstream trừ khi đặt tường minh `AO_RELEASE_REPO`.
   - **Commit `a2618e3` (Đợt 3.1):** Dọn sạch toàn bộ AO Cloud (`contracts/cloud/`, `packages/cloud-client/`, submodule `private/ao-cloud`, backend Cloud/Move routes/CLI/services, `@workos-inc/node`, 581 file / ~208,000 dòng xóa, giữ nguyên SQLite migrations & Connect Mobile).
   - **Commit `72acb89` (Đợt 3.2):** Thu gọn toàn hệ thống còn đúng **3 AI (`claude-code`, `codex`, `agy`)** (xóa 41 AI adapter thừa), xóa **GitLab** và **giả lập điện thoại iOS/Android (`device/local`)**, giữ nguyên **Cua (`cuadriver`)**, **GitHub**, **Connect Mobile** và **Harness**; gỡ hoàn toàn **PostHog (`posthog-js`)** và dọn sạch dấu vết hãng gốc (`Orchestrator.inc` → `Multi-Agents-Harness`).
   - **Đồng bộ tài liệu hậu-CodeBase (`2026-12-18`, commit `49d6971`):** Cập nhật `AGENTS.md`, `README.md`, `harness-company-workflow.md`, `agent-qa-tester/SKILL.md`, `skillassets/using-ao/` (`spawn.md`, `harness-review.md`, `SKILL.md`, `references.md`, `bug-triage/SKILL.md`), và vá sạch 7 liên kết gãy trong `DESIGN.md` & `docs/`.
7. **Kiểm định thực tế GUI E2E toàn diện (13/13) & Vá 8 lỗi thực tế (`done`, `2026-12-18`, chờ Owner duyệt commit):**
   - Chạy kiểm định live GUI + Backend + CLI thật (`codex` / `agy`, `POL-02` `HARNESS_ENABLE_AGY_ACCOUNTS=0`, không F5 trong các luồng SSE) đạt **13/13 kịch bản PASS**, gồm: khởi động Electron desktop cô lập (`window.ao` preload bridge + daemon handshake), cài đặt `Full Access` / `Phân vai` 4 vai / 3 lệnh dự án, Orchestrator chat tạo worker live qua SSE + nút `Board`, Manual Grant → `Chạy Harness` → `QA_FAIL` → `EXECUTOR_FIX` → `QA_PASS` + `realAppTestCmd` → `Ready` + `History`, `STALE` sau `QA_PASS`, vi phạm `AllowedFiles` & phục hồi `Ready`, Full Auto song song nhiều worktree + khóa tuần tự `realAppTestCmd` (port `18792`, zero collision) + gom nhánh integration worktree, công tắc `Full Auto` 1 chạm & hẹn giờ 8h, phân xử CTO chỉ đọc tự động (`Escalation Cap = 2`), và phiên kiểm tra `READ_ONLY` audit dưới cấu hình `Full Access`.
   - Đã vá dứt điểm **8 lỗi thực tế** phát hiện trong quá trình kiểm định và xác minh lại toàn bộ trên `ao-spike.exe` mới:
     1. **`Full Access` không giữ trạng thái sau reload** (`frontend/src/renderer/hooks/useSettings.ts`, `GeneralSettingsSection.tsx`, `useSettings.test.tsx`).
     2. **Prompt QA/CTO chỉ đọc chặn shell trên Codex khiến mọi lượt Codex QA trả `QA_BLOCKED`** (`backend/internal/review/prompt.go`, `prompt_test.go`).
     3. **Bỏ qua phân xử CTO tự động sau `/qa-submit` từ bên ngoài** (`backend/internal/harnessloop/coordinator.go`, `coordinator_test.go`).
     4. **Mất danh sách `violating_files` khi Executor báo blocked trong lúc tự dọn vi phạm `AllowedFiles`** (`backend/internal/harnessloop/coordinator.go`, `backend/internal/daemon/daemon.go`, `coordinator_test.go`).
     5. **Công tắc `Full Auto` 1 chạm giữ danh sách chọn task cũ gây lỗi `412` im lặng** (`frontend/src/renderer/components/HarnessFullAutoButton.tsx`, `harness-grant-api.ts`, `HarnessFullAutoButton.test.tsx`).
     6. **Phiên `READ_ONLY` audit kế thừa metadata `bypass-permissions` và hiện sai nhãn `Bypass permissions`** (`backend/internal/session_manager/manager.go`, `chat_spawn.go`, `manager_test.go`, `SessionChatSurface.tsx`, `ChatWorkspace.tsx`, `TurnSettingsBar.tsx`, `harness-grant-api.ts`).
     7. **Tương phản thấp ở khung cảnh báo Inspector trên giao diện Light** (`frontend/src/renderer/components/HarnessGrantPanel.tsx`).
     8. **Chế độ Web dev (`-Web`) vẫn dùng dữ liệu mock dù đã trỏ `VITE_AO_API_BASE_URL` vào daemon thật** (`frontend/src/renderer/lib/preview-mode.ts`, `bridge.test.ts`).
8. **Kiến trúc Multi-Agents-Harness V2 — Unified DAG, Declarative Domain Packs, 5 Bản lề chống lách luật & Batch Trace/Replay (`done`, `2026-12-21`, đã qua Verifier độc lập 100% PASS, chờ Owner duyệt commit):**
   - **Động cơ DAG hợp nhất (`preset`: `quick` | `standard` | `full-studio` × `runMode`: `step` | `unattended`):** Thay thế hoàn toàn `backend/internal/harnessloop/full_auto.go` (đã xóa) và 2 cụm điều khiển song song trên Board bằng 1 thanh chạy hợp nhất `HarnessUnifiedRunBar` + `HarnessUnifiedRunPopover` (giữ alias tương thích `/api/v1/projects/{projectId}/harness-full-auto/*` trỏ sang `preset=quick, runMode=unattended`).
   - **Declarative Domain Packs (YAML):** Hệ thống `backend/internal/packs/` (`unity-3d-studio`, `go-daemon`, `generic` + override `.agents/packs/*.yaml`) không cần sửa code Go khi thêm ngành mới (chưa tạo `web-fullstack.yaml` theo Quyết định #2 của Owner) + lazy-load prompt theo Pack + Guild.
   - **5 Bản lề chống lách luật tận gốc & Quyết định bảo mật #6:** Khóa chết 100% `ProtectedVerificationGlobs` ở cấp phòng ban (bỏ hẳn cờ mở cố định trong SQLite & YAML, AST-reject nếu `.agents/packs/*.yaml` chèn `allowProtectedVerificationWrite`); ngoại lệ duy nhất là `allow_protected_verification_write` trên từng session Grant do Owner duyệt tay qua loopback (mặc định `false`, ép `0` khi Auto-Approve/Zero-Touch, cấm mở `.agents/packs/**` & `.harness/policy/**`); Holdout Suite ngoài `projectRoot`; `producer` bằng chứng đóng dấu phía server (`executor` | `harness_runner` | `independent_qa`) + cổng Lớp 2 chặn `executor`-only; lối thoát danh dự `BLOCKED_WITH_EVIDENCE` (`0` phạt); và giới hạn lát cắt `SliceLimits`.
   - **Append-Only Batch Trace + Replay + Tách Monolith (`<= 500` dòng):** Bảng `harness_batch_traces`, live SSE (`harness_unified_run_updated`, `harness_trace_appended`), `HarnessBatchTracePanel` với nút `Replay` từ đúng nút/pha lỗi, và tách gọn `coordinator.go`, `daemon.go` (toàn bộ Harness wiring), `harness-grant-api.ts`, `harness_review.go`, `harness_studio_evidence.go` (85/85 file mới/tách `<= 499` dòng).

---

## 2. Hạng mục tiếp theo (Active Backlog)

### Chặng A-opt — Quy tắc nghiệp vụ tùy biến bổ sung (`pending`, tùy chọn)
- **Mục tiêu:** Bổ sung quy tắc nghiệp vụ tùy biến khi cần (`CheckRoleIndependence`, UI `fallbacks[]` cho QA, chuyển nóng model cho Orchestrator, và thiết kế lại luồng mở khóa `escalationLocked`).

### Chặng C — `M2-Slice-2`: Xoay tài khoản tự động khi quota ≤ 5% (`pending`)
- **Mục tiêu:** Theo dõi hạn mức mỗi 5 phút và xoay tài khoản Codex ở ngưỡng `≤ 5%` theo thứ tự ưu tiên; giữ `ProviderAgy` tắt mặc định theo `POL-02` cho tới khi xác minh đường CLI chính thức không chạm token file.

### Chặng D — Cải tiến UI tùy chọn (`pending`)
- **Mục tiêu:** Cho phép bấm vào dòng lệnh nền đang chạy trong chat để xem tiến trình con / 20–30 dòng cuối log của task `agy`.
