<!-- model: Gemini 4 Neon (High); conversation: 7b66112b-d808-4766-8189-5a0d87ac2f5a; read_only_verified: true -->
# Báo cáo Gate 7 Independent Plan Scan (`R0–R4` MVC Refactor & đồng bộ `M4.1`/`M4.2`)

- **Vai trò:** `RESEARCHER` độc lập chỉ đọc (`Gemini 4 Neon (High)`, sandbox chỉ đọc `100%`, đối chiếu `git status --short` trước/sau lượt chạy `0` thay đổi).
- **Đối tượng rà:** `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md` và `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`.
- **Tổng hợp mức độ:** **3 `BLOCKER`** (`R-01`, `R-02`, `R-03`) · **4 `RISK`** (`R-04`, `R-05`, `R-06`, `R-07`) · **1 `INFO`** (`R-08`).

---

### R-01 — Self-Hosting (Portable A mở dự án B): 4 module M3.2 đọc thẳng `sessions.orchestrator_project_id` và `startup_doctor` khóa cứng `repoRoot`

- **Claim:** Chỉ sửa `runtime.mjs` / `harness_engine.mjs` trong `R1` chưa đủ để Portable A thực thi orchestration trên dự án B nếu thiếu hợp đồng rebind an toàn cho cột `sessions.orchestrator_project_id` và đường dẫn động cho `orchestrationRequest('doctor')`. Ngược lại, bảo toàn `30/30` test M3.2 hoàn toàn khả thi vì test M3.2 chỉ kiểm `ERR_PROJECT_MISMATCH` với `projectId=other` khi chưa gọi `openProject`.
- **Evidence:** `Tools/AgentHarness/src/core/harness_engine.mjs:2614,2740-2741,2923-2934`; `harness_supervisor.mjs:109-110,138-305`; `worker_supervisor.mjs:78,81,151`; `steering_router.mjs:34,63,107,140,151`; `integration_receipt_bridge.mjs:68`; `server.mjs:667-679`; `test/test-m3-2-orchestration.mjs:472,491,493`.
- **Severity:** `BLOCKER`
- **Suggested Plan Change:** `runtime.mjs` lấy `activeProject()` động từ `projects (is_active = 1)` (fallback `repoRoot`), và chỉ rebind `sessions.orchestrator_project_id = activeProjectId` (đồng thời ngắt SSE cũ của session) khi `supervisor_state === 'IDLE'` và không có `worker_runs` sống ở dự án cũ; nếu đang có supervisor `ACTIVE`/`HIBERNATED_WAITING_RESET` hoặc worker sống thì từ chối rebind (`409`/`403`) để bảo vệ lease và fencing.

### R-02 — Xung đột hợp đồng Self-Hosting trên UI (`app.js`) và 3 assertion `Standby` / `projectId` cứng trong `test-m3-3-ui-cdp.mjs`

- **Claim:** `app.js:566` chỉ gọi `GET /api/model-policy` 1 lần khi login và `app.js:1056-1063` bỏ qua SSE nếu `projectId !== policy.projectId`. Nếu UI tự rebind sang dự án B, 3 assertion hiện hữu tại `test-m3-3-ui-cdp.mjs:532,873,1048` cần được đối chiếu rõ hợp đồng mới.
- **Evidence:** `Tools/AgentHarness/src/public/app.js:566,1056-1063,1192-1263,1348-1355,1692`; `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:525-532,821,870-873,1043-1048`.
- **Severity:** `BLOCKER`
- **Suggested Plan Change:** Làm mới `policy.projectId` / `orchestrationProjectId` sau `openProject`; giữ `Standby` chỉ khi server từ chối rebind do dự án cũ đang có supervisor/worker chạy (nên dòng `873` sau `start` ở `821` tự nhiên giữ đúng `Standby`), và cập nhật rõ trong Gate 5 các assertion `532` và `1048` cho đúng hợp đồng self-hosting mới.

### R-03 — Bẫy Dual-URL ES Module giữa `src/views/*` và `src/controllers/browser/*`, và thiếu `buildUiActionPayload` ở Plan `R3`

- **Claim:** Nếu `index.html` nạp `/app.js` thay vì `/views/app.js`, đường dẫn tương đối `./workspace_view.js` (từ `/app.js`) và `../../views/workspace_view.js` (từ `/controllers/browser/*.js`) sẽ resolve thành 2 URL khác nhau (`/workspace_view.js` vs `/views/workspace_view.js`) gây `404` hoặc tải trùng 2 instance module. Ngoài ra `test-harness-e2e.mjs:770` import trực tiếp `buildUiActionPayload`.
- **Evidence:** `Tools/AgentHarness/src/public/index.html:12,16`; `src/server.mjs:36-41,354-356,371-376`; `test/test-m3-3-ux-api.mjs:241-246`; `test/test-harness-e2e.mjs:10,374-381,770`.
- **Severity:** `BLOCKER`
- **Suggested Plan Change:** `views/index.html` nạp `/views/styles.css` và `/views/app.js` làm URL chuẩn để mọi import tương đối giữa Browser và Node đều trùng 100%; giữ `/`, `/index.html`, `/styles.css`, `/app.js` làm alias tương thích trong `staticFiles`; giữ cả `export function buildWorkspaceViewModel` lẫn `export function buildUiActionPayload` tại `src/views/app.js` và `src/public/app.js`.

### R-04 — Bẫy trong `fixtureSourceRoot` (`test-m3-3-ui-cdp.mjs:36-47`) trên nhánh ảo `agents/branches/`

- **Claim:** `fixtureSourceRoot` hiện chỉ copy `src/public` của nhánh phủ lên `main`, dễ thiếu `src/{models,views,controllers}`, ném `ENOENT` nếu nhánh không chạm `src/public`, hoặc trả nhầm `branchRoot` thiếu file nền nếu nhánh sửa `scripts/package_windows.mjs`.
- **Evidence:** `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:36-47`; `.agents/skills/agent-orchestrate/scripts/company_merge.mjs:234-238`; `Tools/AgentHarness/scripts/package_windows.mjs:77-82`.
- **Severity:** `RISK`
- **Suggested Plan Change:** Chỉ trả thẳng `branchRoot` khi `path.resolve(branchRoot) === path.resolve(mainRoot)`; ngược lại copy đủ `['package.json', 'README.md', 'src', 'scripts']` từ `mainRoot` rồi phủ đệ quy từng mục có thật (`existsSync`) của `branchRoot`.

### R-05 — Điểm mù bootstrap & dynamic import của `scan-js-rules.mjs` trong `R0`

- **Claim:** Hiện 25 tệp `src/**` có `0` lỗi `innerHTML`/`shell: true`, nhưng có dynamic import tại `harness_engine.mjs:418` và chuỗi PowerShell/SVG dễ gây false-positive nếu regex thô; đồng thời ở `R0` thì `controllers/http.mjs` chưa tồn tại.
- **Evidence:** `Tools/AgentHarness/src/core/harness_engine.mjs:418`; `src/server.mjs:20-34`; `test/test-m3-3-ui-cdp.mjs:23`.
- **Severity:** `RISK`
- **Suggested Plan Change:** Scanner hỗ trợ `import ... from '...'`, `export ... from '...'`, `import('...')` string literal; bỏ qua comment/string/regex; kiểm static allowlist trên `controllers/http.mjs` nếu có, fallback `server.mjs` ở `R0–R1`.

### R-06 — Sai lệch đồng bộ giữa Plan `R0–R4` và Plan `M4.1`/`M4.2` (`2026-11-27-plan-harness-m4-wave2-wave3.md`)

- **Claim:** Bảng Delegation Briefs của M4 còn ghi đường dẫn cũ (`server.mjs`, `app.js`, `power_ops_service.mjs`), số lượng file sửa chưa cộng `test-m3-2-orchestration.mjs:423-431` & `test-m3-3-ux-api.mjs:693`, phần Context còn ghi Đợt 1 "đang chạy", và `AC-M4-08` dẫn tới script `validate-control-plane` không tồn tại trong `Tools/AIControlPlane/`.
- **Evidence:** `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md:3,13,27,51-85,140,156-165`; `test/test-m3-3-ux-api.mjs:693`; `Tools/AIControlPlane/` chỉ có `log-owner.mjs` và `scan-secrets.mjs`.
- **Severity:** `RISK`
- **Suggested Plan Change:** Đồng bộ lại toàn bộ bảng Delegation Briefs, số file sửa, trạng thái Đợt 1 đã nghiệm thu, số dòng thật (`697`/`1,763`) và đổi `validate-control-plane` ở `AC-M4-08` thành `scan-js-rules.mjs` + `scan-secrets.mjs`.

### R-07 — Độ đầy đủ Gates 0–6 & `CE-03` trong Plan `R0–R4`

- **Claim:** Plan `R0–R4` tuân tốt Lane Size Cap (`4, 4, 2, 4, 3 <= 6`) nhưng còn thiếu mục Phản biện 5 giai đoạn (`CE-03`), dòng `Gate 6 — N/A`, và cần bổ sung các file vừa xác minh vào `Gate 0`.
- **Evidence:** `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md:38,60-212`.
- **Severity:** `RISK`
- **Suggested Plan Change:** Bổ sung mục Phản biện 5 giai đoạn (`CE-03`), `Gate 6 — N/A (Plan lần 1)` và cập nhật danh sách file đã kiểm chứng tại `Gate 0`.

### R-08 — Bảo toàn key preset `do-an-3-default` trong `BUNDLED_DEFAULT_POLICY`

- **Claim:** `server.mjs:504-508` chứa key `do-an-3-default` bị khóa cứng bởi `model_policy.mjs:7,105`.
- **Evidence:** `Tools/AgentHarness/src/server.mjs:504-508`; `Tools/AgentHarness/src/core/model_policy.mjs:7,105-106`.
- **Severity:** `INFO`
- **Suggested Plan Change:** Giữ nguyên key `do-an-3-default` khi chuyển `BUNDLED_DEFAULT_POLICY` về `model_policy.mjs` ở `R2`; giữ regex `/doan3|m15/i` của `Ca 6` chỉ quét đồ thị JS trình duyệt.

---

## Planner/reviewer kiểm chứng

- **`R-01` — `XÁC NHẬN`:** Đã đọc trực tiếp `harness_supervisor.mjs:107-118`, `harness_engine.mjs:2737-2745,2923-2960` — đúng là 4 module M3.2 đọc `sessions.orchestrator_project_id`. Đã đưa hợp đồng rebind an toàn (chỉ rebind khi `IDLE` + `0` worker sống, giữ nguyên `Standby` nếu đang `ACTIVE`) và `doctor` động vào `R1` & `Gate 4`.
- **`R-02` — `XÁC NHẬN`:** Đã đọc trực tiếp `app.js:1056-1063` và `test-m3-3-ui-cdp.mjs:525-535,821,870-874,1043-1049`. Chính xác tuyệt đối: dòng `873` sau `start` (`821`) sẽ tự giữ `Standby`, còn dòng `532` và `1048` cần cập nhật theo hợp đồng self-hosting mới trong `R4` & `Gate 5`.
- **`R-03` — `XÁC NHẬN`:** Đã đọc trực tiếp `test-harness-e2e.mjs:374-382` và kiểm tra quy tắc resolve ES Module. Đã chốt URL chuẩn `/views/app.js` + `/views/styles.css` + giữ alias `/app.js`, `/styles.css` + giữ cả `buildWorkspaceViewModel` lẫn `buildUiActionPayload` vào `R3`/`R4`.
- **`R-04` — `XÁC NHẬN`:** Đã đọc `test-m3-3-ui-cdp.mjs:36-47` và `company_merge.mjs:234-238`. Đã cập nhật thuật toán `fixtureSourceRoot` vào `R0`.
- **`R-05` — `XÁC NHẬN`:** Đã bổ sung đặc tả token hóa & fallback `controllers/http.mjs` → `server.mjs` vào `R0`.
- **`R-06` — `XÁC NHẬN`:** Đã kiểm `test-m3-3-ux-api.mjs:693` (`PRAGMA user_version == 24`) và thư mục `Tools/AIControlPlane/`. Đã đồng bộ toàn bộ `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`.
- **`R-07` — `XÁC NHẬN`:** Đã bổ sung Phản biện 5 giai đoạn (`CE-03`), `Gate 6 — N/A`, và cập nhật `Gate 0` / `Gate 7` vào `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md`.
- **`R-08` — `XÁC NHẬN`:** Đã bổ sung lưu ý giữ key `do-an-3-default` ở `R2` và phạm vi quét `Ca 6` chỉ ở đồ thị JS trình duyệt.
