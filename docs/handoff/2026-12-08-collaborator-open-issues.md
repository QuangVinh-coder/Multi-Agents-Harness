# Bàn giao nhánh cộng tác (`collab/harness-wip-2026-12-08`) & Danh sách vấn đề còn tồn đọng

> **Ngày tạo:** 2026-12-08 · **Căn cứ:** `OL-2026-12-08-A01`
> **Nhánh cộng tác độc lập:** `collab/harness-wip-2026-12-08` *(tách từ nền cục bộ `eb4da0a`, giữ nguyên `main` cục bộ và `origin/main` ở `a742448` không thay đổi)*
> **Trạng thái mã nguồn tại thời điểm bàn giao:** Đã hoàn tất 4 lane của gói `chat-ux-streaming-viewer-and-provider-rotation` + bản vá runtime `OL-2026-12-05-A02..A03` + đóng `F-04`/`F-05` (`tsc --noEmit` 0 lỗi, `vite build` 177ms, `134/134` suite UI/Playwright/Contracts/Backend PASS, Zero-mock `REAL_RUNTIME` Source + Same-Hash Portable `0` lỗi, `build_architecture_graph.mjs --check` `0` drift, `scan_javascript_rules.mjs` `0` blocker / `0` BR-026 mới, `scan_secrets.mjs` `0/0`).

---

## 1. Khởi chạy nhanh cho cộng tác viên mới

### Yêu cầu môi trường
- **Windows 10/11**, **Node.js 24 ESM** (`node:sqlite`, `node:test`), **Git**, **Microsoft Edge** (cho Playwright), và **Codex CLI** (`codex.exe`) / **Antigravity CLI** (`agy.exe`, tùy chọn WSL2 cho đa tài khoản Antigravity).

### Cài đặt & chạy cục bộ
```powershell
git checkout collab/harness-wip-2026-12-08
npm ci
npm run typecheck:frontend
npm run build:frontend

# Chạy máy chủ Agent Harness từ mã nguồn (dùng thư mục dữ liệu riêng)
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Collab-Dev"
$env:HARNESS_PORT = "4795"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```
- Lấy mật khẩu đăng nhập cục bộ tại `"$env:LOCALAPPDATA\AH-Collab-Dev\owner_local_secret.key"`, sau đó mở `http://127.0.0.1:4795`.
- **Cổng kiểm tĩnh bắt buộc trước mỗi lần commit:**
  ```powershell
  npm run typecheck:frontend
  node Tools/AIControlPlane/build_architecture_graph.mjs --check
  node Tools/AIControlPlane/scan_javascript_rules.mjs
  node Tools/AIControlPlane/scan_secrets.mjs
  ```

---

## 2. Các vấn đề còn đang tồn đọng (xếp theo mức ưu tiên)

### Nhóm P0 — Nghiệp vụ cốt lõi `Auto-Orchestrate` chưa khớp kỳ vọng Owner (`OL-2026-12-05-A04..A05`)

1. **`Auto-Orchestrate` + `Toàn quyền` vẫn bị chặn ghi tệp (`write_file(*)`)**
   - **Hiện trạng:** Trong [`Tools/AgentHarness/frontend/src/chat/chat_session.tsx`](../../Tools/AgentHarness/frontend/src/chat/chat_session.tsx#L382), [`Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs`](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs#L3246) và [`Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs`](../../Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs#L78-L88), cờ `writeWorkspace` chỉ bật khi `mode === 'workspace_write'`. Do đó `auto_orchestrate` dù chọn **`Toàn quyền`** vẫn chạy `ANTIGRAVITY_READ_ONLY_FULL_ACCESS_SETTINGS` (`deny: ['write_file(*)']`) và Codex `sandboxMode = 'read-only'`, bị từ chối khi tạo/sửa/xóa tệp.
   - **Hướng đã được Owner chốt (`OL-2026-12-05-A05`):** Cho `Auto-Orchestrate` tự tạo ngầm làn cách ly + mở quyền tạo/sửa/xóa tệp + hiện `Xem Diff` duyệt hợp nhất giống `Workspace Write`; giữ cứng **`Plan Only`** luôn chỉ đọc (kể cả khi `Toàn quyền`).

2. **`Auto-Orchestrate` chưa có cầu nối điều phối / phân việc đa-Agent từ khung chat**
   - **Hiện trạng:** Backend Harness **đã có sẵn** hạ tầng điều phối (`/api/orchestration/start`, `/api/workers/dispatch`, `/api/lanes/dispatch`, `/api/lanes/integrate`, `worker_supervisor.mjs`, `steering`, cột phải Control Center). Tuy nhiên, khi Owner chat ở chế độ `Auto-Orchestrate` mà chưa mở sẵn phiên Company (`!companyBusy`, [`orchestration_runtime.mjs:4297-4302`](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs#L4297-L4302)), Harness chỉ gọi **1 tiến trình CLI đơn lẻ** (`agy` hoặc `codex`) với 1 dòng hướng dẫn Markdown ở `buildChatStandardInput:2863` — tiến trình đó không có công cụ/cầu nối nào để tự phân việc cho các worker Codex/Antigravity (`Researcher / Planner / Executor / QA / CTO`).
   - **Việc cần làm:** Thiết kế và dựng **Orchestrator Tool Bridge** (MCP server cục bộ hoặc CLI helper gắn token phạm vi phiên + ngữ cảnh vai trò Orchestrator và danh sách tài khoản đang có) để Orchestrator trong khung chat vừa sửa được tệp trong làn cách ly, vừa tự gọi worker đa-Agent qua `worker_supervisor.mjs`, cập nhật tiến độ & Diff trực tiếp trên cột phải Control Center và tổng hợp lại cho Owner.

---

### Nhóm P1 — Hoàn thiện nghiệm thu & các điểm nhỏ của gói `chat-ux-streaming-viewer-and-provider-rotation`

3. **Chạy lại `test_foundation.mjs` (`Ca 23.6–23.7` — `ADV-CTO-BE-03`) khi trống cổng `4795`**
   - **Hiện trạng:** Trong đợt hồi quy 26 REQ, `Ca 23.6–23.7` gặp `ERR_INSTANCE_NO_FREE_PORT [4795]` do server UAT của Owner đang chạy trên `127.0.0.1:4795`.
   - **Việc cần làm:** Chạy `node --test Tools/AgentHarness/test/test_foundation.mjs` khi dải cổng `4790–4799` trống để xác nhận trọn `326/326` PASS.

4. **Nghiệm thu thực tế của Owner (`AC-UXR-09` · `UAT_PENDING · OWNER-ONLY`) & quan sát xoay tài khoản tự nhiên**
   - **Hiện trạng:** `AC-UXR-01..08` đã qua kiểm chứng tự động + `REAL_RUNTIME` không mock (`mockedComponents: []`, `acceptance_evidence_gate.mjs --verify-artifacts` `verified: true`). Còn `AC-UXR-09` chờ Owner trực tiếp trải nghiệm trên **Đồ án 3 / Đồ án 4** theo [`docs/owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md`](../owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md) và quan sát ca xoay tự nhiên khi acc `#1` tụt `<= 10%` (không cố đốt quota theo `Q6`).

5. **Đồng bộ lọc `resumableProfiles` cho Antigravity WSL2 (`ADV-CTO-BE-01`)**
   - **Hiện trạng:** [`orchestration_runtime.mjs:3114-3118`](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs#L3114-L3118) khi truy vấn `resumableProfiles` cho nối checkpoint `PAUSED_QUOTA` chưa có nhánh `OR (provider = 'antigravity' AND profile_id LIKE 'antigravity-wsl-%')` đồng bộ với `selectChatProfileForQuota:2915` (hiện fail-closed an toàn).
   - **Việc cần làm:** Đồng bộ điều kiện lọc và thêm test hồi quy.

6. **Chữ ký Gate 7 (`G1` trong Codex CTO S5 R2)**
   - **Hiện trạng:** [`gate7-r2.md`](../research/chat-ux-streaming-viewer-and-provider-rotation/gate7-r2.md) rà bản nháp `d9bfba5b…` trước 2 chỉnh sửa nhỏ tạo bản niêm phong `ec172950…` (đã qua `--verify-plan` `verified: true`). Các Plan mới về sau cần đảm bảo Researcher ký đúng SHA cuối cùng trước khi mở M0.

---

### Nhóm P2 — Lộ trình Phase 3 còn lại & Nợ kỹ thuật đã ghi trong `docs/RISK_REGISTER.md`

7. **Chặng 3.3 — 3 Adaptive Tracks, Custom Roles (Form + JSON) & Continuous Learning**
   - Chưa triển khai; bám theo 9 quyết định `/grill-me` (`OL-2026-12-02-A10` Q8).

8. **Chặng 3.4 — Dọn sạch `608` nợ viết tắt cũ `BR-026` → `0` & tách module dài (`JSCC-FILE-LENGTH`)**
   - Hiện tại `scan_javascript_rules.mjs` có `0` blocker và `0` vi phạm mới, nhưng còn **`608` nợ cũ `BR-026`** (khóa trong `Tools/AIControlPlane/br026_legacy_baseline.json`) và **`19` advisory `JSCC-FILE-LENGTH`** (đặc biệt `orchestration_runtime.mjs` `7,954` dòng và `harness_engine.mjs` `3,746` dòng).
   - Khi refactor phải giữ nguyên các khóa hợp đồng ngoài (`resetAtUtc`, `remainingPct`, `authDir`, `db`, `m32`, `node:*`).

9. **Các mục `ADVISORY` / `RESIDUAL_RISK` nhỏ khác trong [`docs/RISK_REGISTER.md`](../RISK_REGISTER.md)**
   - `ADV-REF-04`: Cho `scopeSummary.uatPendingItems` của `acceptance_evidence_gate.mjs` phản ánh trực tiếp các mục `OWNER_UAT_PENDING` tùy chọn.
   - `RSK-09`: Thử nghiệm mô hình 1 distro WSL2 nhiều Linux user (`systemd`) nếu muốn giảm dung lượng VHDX (~7–10 GB/distro).
   - `RSK-06`: Dọn 3 liên kết `DEVELOPMENT_HISTORY.md` cũ trong `.agents/rules/team-workflow.md`.
   - **Pilot Unity mẫu → Pilot Unity thực tế (Đồ án 4):** Thực hiện sau khi hoàn tất Chặng 3.3–3.4.

---

## 3. Quy tắc bắt buộc khi đóng góp trên nhánh này

- Đọc [`AGENTS.md`](../../AGENTS.md), [`docs/STATUS.md`](../STATUS.md) và [`docs/CONTEXT_CONTINUITY.md`](../CONTEXT_CONTINUITY.md) trước khi sửa mã.
- **Không bao giờ** commit secret, `owner_local_secret.key`, `*.db`, `.env*`, `agents/branches/**`, `__pycache__`/`.pyc`, hay `Tools/AgentHarness/node_modules`.
- **Giữ bản Windows Portable production ở `0 node_modules` và `0` bước build runtime** (`Tools/AgentHarness/frontend/dist/` được build sẵn trên máy phát triển).
- **Không sửa** 4 tệp bất biến đã niêm phong (`Tools/AIControlPlane/br026_legacy_baseline.json`, `docs/owner_review/2026-12-02-phase3-hybrid-ux-prototype.html`, và 2 tệp hồ sơ `X29-A` trong `agents/branches/`).
- Không dùng `python -m py_compile` trực tiếp lên `Tools/AgentHarness/scripts/wsl/*.py` (dùng `python -B` + `ast.parse` để tránh sinh `__pycache__`).
