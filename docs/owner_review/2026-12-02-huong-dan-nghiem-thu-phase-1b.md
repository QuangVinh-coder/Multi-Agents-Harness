# Hướng dẫn Nghiệm thu Phase 1B (`Runtime Reliability`) — Step-by-Step & Tiêu chí Nghiệm thu

- **Mốc áp dụng:** Phase 1B (`Slices 1B-1 → 1B-4`) trên nền commit cục bộ Phase 1A **`07e53f9bd6cb174b2da68dbce50a04d9588c1364`** (đã đạt **`QA_PASS` vòng 2** `229/229` ca kiểm ngoại tuyến + `7/7` ca đối kháng & **`CTO_APPROVE` `G1–G10` 10/10 PASS**).
- **Trạng thái nghiệm thu trung thực:**
  - Toàn bộ kiểm thử tự động & kiểm chứng Windows Portable Clean-Room đã đạt **`FIX_VERIFIED`**.
  - Thao tác bấm tay thực tế của Owner trên màn hình Windows desktop đối với hộp thoại chọn thư mục (**`RK-036` — Bước 2 dưới đây**) đang giữ nguyên nhãn trung thực **`UAT_PENDING`** cho tới khi Owner bấm trực tiếp và xác nhận.
- **Nguyên tắc an toàn:** Chạy trên dữ liệu cô lập `%LOCALAPPDATA%\AH-Phase1B-UAT` (bảo toàn nguyên `%LOCALAPPDATA%\AH` thật) và **0 tiêu hao quota LLM thật** (không bấm đăng nhập tài khoản Codex/Antigravity thật, không gọi CLI LLM thật).
- **Lưu ý cấu hình nâng cấp Portable (`ADV-CTO-1B-01`):** Từ Phase 1B, tệp `default-model-policy.json` tự động nâng cấp theo bản gói mới nếu chưa bị sửa tay; mọi tùy chỉnh policy riêng của Owner đặt trong **`owner-model-policy-override.json`** cùng thư mục dữ liệu để không bị ghi đè khi nâng cấp.

---

## Chuẩn bị · Khởi chạy bản Phase 1B trực tiếp từ mã nguồn (1 lệnh PowerShell)

Mở PowerShell tại `D:\Multi-Agents-Harness` và chạy:

```powershell
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA "AH-Phase1B-UAT"
$env:HARNESS_PORT = "4790"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

- **Tiêu chí khởi chạy đạt:** Terminal in `Agent Harness http://127.0.0.1:4790` (không lỗi crash; dữ liệu mới tự tạo SQLite **`user_version = 26`**).
- **Lấy khóa đăng nhập cục bộ** tại PowerShell tab thứ 2:
  ```powershell
  Get-Content (Join-Path $env:LOCALAPPDATA "AH-Phase1B-UAT\owner_local_secret.key")
  ```

---

## Phần A — Kiểm thử trực tiếp trên Giao diện Web & Windows Desktop (Bấm nút từng bước)

### Bước 1 · Đăng nhập vào bản Phase 1B

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **1.1** | Mở trình duyệt tại `http://127.0.0.1:4790`. | - Hiện màn hình **Agent Harness** có ô **`Khóa đăng nhập`** và nút **`Đăng nhập`**, không lỗi trắng trang. |
| **1.2** | Dán khóa từ `AH-Phase1B-UAT\owner_local_secret.key` → bấm **`Đăng nhập`**. | - Vào được workspace chính (thanh trái đủ nút điều hướng, khung chat và thanh chọn `Mode` / `Orchestrator Model` / `Effort`). |

---

### Bước 2 · Nghiệm thu thực tế lỗi **`RK-036`** — Hộp thoại chọn thư mục Windows thật (`UAT_PENDING` · KHÔNG MOCK)

> Đây là mục tái hiện lỗi thực tế ở Phase 0 (`OL-2026-12-01-A03`). Cần Owner trực tiếp bấm chuột trên laptop để xác nhận đóng hẳn `RK-036`.

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **2.1** | Trên thanh bên trái, bấm nút **`+ Open Project`**. | - Mở panel **`Mở dự án`**, hiển thị nút **`Chọn thư mục trên Windows...`** và ô nhập đường dẫn. |
| **2.2** | Bấm nút **`Chọn thư mục trên Windows...`**. | - **Hộp thoại Windows File Explorer thật** (kiểu Explorer có thanh địa chỉ & nút chọn thư mục, tiêu đề hiển thị rõ ràng) **bật lên ngay trước cửa sổ trình duyệt** và có biểu tượng thật trên Windows Taskbar (không còn treo ở dòng chờ, không còn ẩn sau trình duyệt với `MainWindowHandle = 0`). |
| **2.3** | Chọn thử thư mục `D:\Multi-Agents-Harness` (hoặc bất kỳ thư mục dự án cục bộ nào) rồi bấm **`Select Folder`** (hoặc bấm **`Cancel`** để kiểm tra hủy). | - Khi bấm **`Select Folder`**: hộp thoại đóng ngay, đường dẫn thư mục vừa chọn điền đúng vào ô đường dẫn trên web.<br>- Khi bấm **`Cancel`** (hoặc đóng panel khi hộp thoại đang mở): không treo nút, không còn tiến trình `powershell.exe` mồ côi chạy nền. |
| **2.4** | Bấm **`Mở dự án`** (hoặc **`Đóng`** nếu chỉ kiểm chọn thư mục). | - Dự án mở bình thường, không lỗi 500. |

---

### Bước 3 · Kiểm tra giao diện `workspace_write`, `/compact`, Rewind và nút `Xem thay đổi` giữ nguyên sau F5 (`Slice 1B-2` / `N07`)

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **3.1** | Ở thanh dưới khung chat, đổi dropdown **`Mode`** từ `Auto-Orchestrate` / `Plan Only` sang **`Workspace Write`**. | - Xuất hiện ngay dropdown **`Làn sửa tệp`** (`composer-lane`).<br>- Khi phiên chưa có làn `EXECUTOR` được duyệt khớp model/effort, hiển thị rõ **`Chưa có làn được duyệt`** (bị disable, không cho gửi mù).<br>- Khi có 1 làn khớp, tự chọn làn đó; khi có >= 2 làn khớp, hiện mục hướng dẫn **`Chọn làn sửa tệp…`** thay vì ô trắng trống. |
| **3.2** | Chuyển **`Mode`** lại về `Plan Only`. Gõ **`/compact`** vào ô chat và nhấn `Enter` (trên phiên mới chưa đủ 4 tin). | - Không còn thông báo giả *"Lệnh /compact chưa khả dụng."* và cũng **không báo nén thành công giả**: hiển thị rõ trạng thái trung thực từ máy chủ (*"Chưa có phiên hội thoại đã lưu..."* hoặc *"Hội thoại còn ngắn, chưa cần nén ngữ cảnh."*). |
| **3.3** | Chạy đoạn PowerShell ở **Bước B.1** bên dưới (tạo 1 task + 1 lane thử không đốt quota), sau đó quay lại trình duyệt và bấm **`F5`** tải lại trang (đăng nhập lại nếu cần). | - Ngay sau **`F5`** (kể cả khi không có worker live nào đang chạy), khu vực làn vẫn hiện nút **`Xem thay đổi · lane-uat-1b-f5`**. |
| **3.4** | Bấm nút **`Xem thay đổi · lane-uat-1b-f5`**. | - Hộp thoại **`Thay đổi của làn lane-uat-1b-f5`** mở ra bình thường (có tab `Ứng viên`, `Đã áp dụng`, nút `Đóng`), không lỗi console. Bấm **`Đóng`**. |
| **3.5** | *(Tùy chọn, nếu kiểm lại nhanh gói delta Phase 1A `3.1`)* Bấm **`Role Routing Matrix`** trên thanh trái. | - Hiện đủ 9 vai (gồm **`Maintainer`** và **`Planner`**), **`Gemini 4 Carbon`** mở chọn bình thường (không còn nhãn `OWNER-LOCKED`), không có `Gemini 4 Argon` đã sunset. Bấm **`Đóng`**. |

---

## Phần B — Kiểm chứng các chốt Lõi Phase 1B bằng PowerShell (0 đốt quota, ~10 giây)

### B.1 · Kiểm chứng trực tiếp API trên server `http://127.0.0.1:4790` (`Slice 1B-2` & `1B-3`)

Chạy lệnh sau tại cửa sổ PowerShell thứ 2 (`D:\Multi-Agents-Harness`):

```powershell
node -e "
const fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dataDir = path.join(process.env.LOCALAPPDATA, 'AH-Phase1B-UAT');
const key = fs.readFileSync(path.join(dataDir, 'owner_local_secret.key'), 'utf8').trim();
(async () => {
  const login = await (await fetch('http://127.0.0.1:4790/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:4790' },
    body: JSON.stringify({ username: 'owner', password: key })
  })).json();
  const headers = { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json' };
  const policy = await (await fetch('http://127.0.0.1:4790/api/model-policy', { headers })).json();
  const task = await (await fetch('http://127.0.0.1:4790/api/tasks', {
    method: 'POST', headers, body: JSON.stringify({
      clientRequestId: 'uat-p1b-' + Date.now(), title: 'UAT Phase 1B F5 Diff', prompt: 'Verify 1B', taskType: 'UI_ONLY'
    })
  })).json();
  const taskId = task.task.taskId;
  await fetch('http://127.0.0.1:4790/api/grants/approve', {
    method: 'POST', headers, body: JSON.stringify({
      taskId, ownerApprovalOlId: 'OL-2026-12-02-A02',
      slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }]
    })
  });
  const lane = await fetch('http://127.0.0.1:4790/api/lanes/dispatch', {
    method: 'POST', headers, body: JSON.stringify({
      taskId, laneId: 'lane-uat-1b-f5', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1
    })
  });
  const compact = await fetch('http://127.0.0.1:4790/api/chat/compact', {
    method: 'POST', headers, body: JSON.stringify({ projectId: policy.projectId, taskId })
  });
  const compactBody = await compact.json();
  const database = new DatabaseSync(path.join(dataDir, 'harness_state.db'), { readOnly: true });
  const version = database.prepare('PRAGMA user_version').get().user_version;
  database.close();
  console.log('1) SQLite user_version ->', version);
  console.log('2) Dispatch lane-uat-1b-f5 ->', lane.status);
  console.log('3) POST /api/chat/compact (short session) ->', compact.status, compactBody.compacted, compactBody.reason);
  await fetch('http://127.0.0.1:4790/api/auth/logout', { method: 'POST', headers });
})();
"
```

| Dòng kết quả | Kết quả bắt buộc (PASS) | Hạng mục xác minh |
|---|---|---|
| `1) SQLite user_version` | **`26`** | Migration schema v26 (`STOP_UNVERIFIED` + cascade + `VACUUM INTO`) |
| `2) Dispatch lane-uat-1b-f5` | **`201`** *(hoặc `409` nếu chạy lặp lại)* | Tạo làn phục vụ kiểm nút **`Xem thay đổi`** sau F5 ở Bước 3.3 |
| `3) POST /api/chat/compact (short session)` | **`200 false NOTHING_TO_COMPACT`** | Endpoint nén ngữ cảnh xác nhận trung thực từ máy chủ |

---

### B.2 · Kiểm chứng bộ kiểm thử Phase 1B, tốc độ `test_project_stacks`, Clean-Room Portable & Scanners

```powershell
node --test Tools/AgentHarness/test/test_phase1b_allowlist_and_folder_picker.mjs Tools/AgentHarness/test/test_phase1b_rewind_compact_ui.mjs Tools/AgentHarness/test/test_phase1b_reconciler_and_supervisor.mjs Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs Tools/AgentHarness/test/test_project_stacks.mjs
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

| Lệnh kiểm tra | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|
| **4 tệp `test_phase1b_*.mjs` + `test_project_stacks.mjs`** | **`26/26 PASS`, `0 fail`, `0 skip`**, exit code `0`, tổng thời gian ~`3–5s` (`test_project_stacks.mjs` giảm từ ~`83s` xuống ~`1.6s` sau khi bỏ blocking `spawnSync('powershell.exe')`). |
| **`clean_room_smoke_test.mjs`** | **`"ok": true`, `"manifestVerified": true`, `"cleanRoomE2ePassed": true`**, exit code `0`, gồm tệp `.portable` + `windows_m4_guard.exe`, **`0` tệp `node_modules`/Playwright** trong gói Portable. |
| **`scan_javascript_rules.mjs`** | **`Đã quét 73 tệp · 0 blocker · 9 advisory · 610 nợ cũ BR-026`**, exit code `0` (`0` vi phạm viết tắt mới). |
| **`scan_secrets.mjs`** | **`TỔNG: CHẮC = 0 · NGHI VẤN = 0`** trên `284+` tệp, exit code `0`. |

---

## Phần C — Dọn sạch sau khi kiểm thử xong

1. Quay lại cửa sổ PowerShell thứ 1 và bấm **`Ctrl + C`** để dừng server UAT cổng `4790`.
2. *(Tùy chọn)* Xóa thư mục dữ liệu tạm `%LOCALAPPDATA%\AH-Phase1B-UAT`.

---

## Xác nhận hoàn tất Phase 1B

Sau khi kiểm xong các bước trên (đặc biệt là **Bước 2 — hộp thoại chọn thư mục Windows thật `RK-036`**), Owner phản hồi kết quả (ví dụ: *"Phase 1B đạt, chốt commit Phase 1B và mở Phase 2"*). Orchestrator sẽ ghi nhận xác nhận UAT `RK-036`, tạo **Git commit cục bộ riêng cho Phase 1B** (chưa `git push`, giữ nguyên `X31–X33` và `X29-A`), rồi chuyển sang **Phase 2 (`Account Pool, Providers & Continuity`)**.
