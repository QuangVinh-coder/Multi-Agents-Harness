# Hướng dẫn Nghiệm thu Phase 1A (`Reform the Factory`) — Step-by-Step & Tiêu chí Nghiệm thu

- **Mốc áp dụng:** Phase 1A (`Slices 1A-1 → 1A-4` + gói hoàn thiện delta `3.1`/`ADV-01`/`ADV-06`) trên nền commit Phase 0 `cac245bc4ee7754c15bfef2d38e3e5111e3b90bf` (đã đạt **`QA_PASS` 10/10 Gates**, **`QA_PASS` delta R2** & **`CTO_APPROVE` G1–G10**).
- **Trạng thái chốt (`OL-2026-12-02-A02`):** Owner đã nghiệm thu `B.1`/`B.2` và cấp quyền chốt commit cục bộ riêng cho Phase 1A + mở tự chủ Phase 1B. Nếu Owner muốn kiểm nhanh lại UI sau gói delta `3.1`, chỉ cần thực hiện **Bước 3.1** dưới đây (không cần chạy lại toàn bộ). *(Lưu ý: chọn động đầy đủ model Codex theo từng tài khoản thuộc **Phase 2 `ACC-05`**, không mở rộng scope Phase 1A.)*
- **Nguyên tắc an toàn:** Mọi bước dưới đây chạy trên thư mục dữ liệu cô lập `%LOCALAPPDATA%\AH-Phase1A-UAT` (bảo toàn nguyên `%LOCALAPPDATA%\AH` thật) và **0 tiêu hao quota LLM thật** (không bấm đăng nhập tài khoản Codex/Antigravity thật, không gửi chat CLI thật).

---

## Chuẩn bị · Khởi chạy ứng dụng từ mã nguồn Phase 1A (1 lệnh PowerShell)

Mở PowerShell tại `D:\Multi-Agents-Harness` và chạy lệnh sau để bật bản Phase 1A trên cổng `4790` với dữ liệu cô lập:

```powershell
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA "AH-Phase1A-UAT"
$env:HARNESS_PORT = "4790"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

- **Tiêu chí khởi chạy đạt:** Terminal in ra `Agent Harness http://127.0.0.1:4790` (không lỗi crash).
- **Lấy khóa đăng nhập cục bộ:** Mở PowerShell tab thứ 2 và chạy:
  ```powershell
  Get-Content (Join-Path $env:LOCALAPPDATA "AH-Phase1A-UAT\owner_local_secret.key")
  ```

---

## Phần A — Kiểm thử trực tiếp trên Giao diện Web (Bấm nút từng bước)

### Bước 1 · Đăng nhập cục bộ vào bản Phase 1A

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **1.1** | Mở trình duyệt tại `http://127.0.0.1:4790`. | - Hiện màn hình **Agent Harness** có ô **`Khóa đăng nhập`** và nút **`Đăng nhập`**, không trắng trang, không lỗi console. |
| **1.2** | Dán khóa vừa lấy từ `AH-Phase1A-UAT\owner_local_secret.key` vào ô **`Khóa đăng nhập`** → bấm **`Đăng nhập`**. | - Vào được workspace chính (hiện thanh bên trái gồm `+ New Session`, `+ Open Project`, `Accounts & Usage`, `Rules & Skills`, `Automation & Remote`, `Role Routing Matrix`, `Developer / Audit`, `Đăng xuất`). |

---

### Bước 2 · Kiểm tra Danh mục `Rules & Skills` nạp động đủ 17/17 luật (`F-15` — Slice `1A-1`)

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **2.1** | Trên thanh bên trái, bấm nút **`Rules & Skills`**. | - Panel **`Rules & Skills`** mở ra sạch sẽ.<br>- Trong nhóm luật nền (`Global Core Rules`), phải xuất hiện **đầy đủ 17 luật** đang có trong `.agents/rules/` (bao gồm các luật trước đây bị thiếu như **`core/coding-convention.md`**, **`core/company-workflow.md`**, **`core/review-scorecard.md`**, **`core/documentation-cleanup.md`**, **`core/vietnamese-comment-standard.md`** — không còn bị cứng 8 luật cũ). |
| **2.2** | Bấm nút **`Đóng`** ở góc trên phải panel `Rules & Skills`. | - Panel đóng mượt, quay lại màn hình workspace chính không kẹt lớp phủ. |

---

### Bước 3 · Kiểm tra `Role Routing Matrix` đã bỏ 70/30, đủ `MAINTAINER`/`PLANNER` & gỡ `OWNER-LOCKED` trên `Gemini 4 Carbon` (`N11` / `3.1` — `OL-2026-11-30-X12`)

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **3.1** | Trên thanh bên trái, bấm nút **`Role Routing Matrix`**. | - Panel **`Role Routing Matrix`** mở ra bình thường.<br>- Hiển thị đủ 9 vai gồm **`Maintainer`** và **`Planner`** cùng các vai điều phối/thực thi (`Orchestrator`, `Researcher`, `Lead`, `Executor`, `Tester`, `CTO`, `Commenter`) và preset **`harness-default`**, **`all-codex`**.<br>- Vai **`Researcher`** không còn bị khóa cứng chỉ được dùng Gemini (hỗ trợ cả Codex theo cấu hình).<br>- Model **`Gemini 4 Carbon`** hiển thị mở chọn bình thường (**không còn nhãn `OWNER-LOCKED`**, không bị disable); các model `Gemini 4 Argon` đã sunset bị lọc khỏi dropdown chọn model.<br>- *(Mở động danh sách model theo từng tài khoản Codex thuộc **Phase 2 `ACC-05`**.)* |
| **3.2** | Bấm nút **`Đóng`** ở góc trên phải panel. | - Panel đóng bình thường. |

---

### Bước 4 · Kiểm tra `Accounts & Usage` ở trạng thái bể tài khoản rỗng (`N04` — Hạ tầng cho Phase 2)

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **4.1** | Trên thanh bên trái, bấm nút **`Accounts & Usage`**. | - Panel mở bình thường, hiển thị 3 nhóm `Codex`, `Antigravity`, `Claude Code` (*"Tạm gác đăng nhập Claude Code."*), không báo lỗi 500 hay `WORKSPACE_MISMATCH` giả.<br>- *(Lưu ý trung thực theo Exit Gate Phase 1A: không cần bấm `+ Add Account`; việc vô hiệu hóa model chọn cứng khi bể tài khoản rỗng `AUD3-16` thuộc phạm vi **Phase 2**, hiện Phase 1A đã dựng sẵn test Playwright `RED_VERIFIED` bắt đúng điểm này).* |
| **4.2** | Bấm nút **`Đóng`** → sau đó bấm **`Đăng xuất`** ở góc dưới thanh bên trái. | - Giao diện quay lại màn hình **`Đăng nhập`** sạch sẽ. |

---

## Phần B — Kiểm chứng các chốt "Nhà máy" Phase 1A bằng PowerShell (0 đốt quota, ~15 giây)

Các chốt lõi của Phase 1A nằm ở Policy Engine (`N11`), Grant/QA/Anti-loop (`N05`, `N06`), AC/Evidence Gate (`N01/N02`), `run_research` + `preflight` (`N08`), `BR-026` Scanner (`Q4`) và Playwright + Clean-Room (`Q2`). Chạy từng nhóm lệnh sau tại cửa sổ PowerShell thứ 2 (`D:\Multi-Agents-Harness`):

### B.1 · Kiểm chứng API Policy trực tiếp trên server đang chạy `http://127.0.0.1:4790` (`N11`)

```powershell
node -e "
const fs = require('node:fs'), path = require('node:path');
const key = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'AH-Phase1A-UAT', 'owner_local_secret.key'), 'utf8').trim();
(async () => {
  const login = await (await fetch('http://127.0.0.1:4790/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:4790' },
    body: JSON.stringify({ username: 'owner', password: key })
  })).json();
  const headers = { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json' };
  const task = await (await fetch('http://127.0.0.1:4790/api/tasks', {
    method: 'POST', headers, body: JSON.stringify({ clientRequestId: 'uat-p1a-' + Date.now(), title: 'UAT Phase 1A', prompt: 'Check N11', taskType: 'UI_ONLY' })
  })).json();
  const taskId = task.task.taskId;

  const r1 = await fetch('http://127.0.0.1:4790/api/grants/approve', {
    method: 'POST', headers, body: JSON.stringify({
      taskId, ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { role: 'RESEARCHER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
        { role: 'MAINTAINER', provider: 'antigravity', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 }
      ]
    })
  });
  console.log('1) 50/50 + RESEARCHER Codex + MAINTAINER ->', r1.status, (await r1.json()).grant?.allocationSummary?.mode);

  const r2 = await fetch('http://127.0.0.1:4790/api/grants/approve', {
    method: 'POST', headers, body: JSON.stringify({
      taskId, ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [{ role: 'CTO', model: 'claude-opus-5.5', effort: 'max', workerCount: 1 }]
    })
  });
  console.log('2) Chặn Claude max thiếu provider ->', r2.status, await r2.text());

  const r3 = await fetch('http://127.0.0.1:4790/api/grants/approve', {
    method: 'POST', headers, body: JSON.stringify({
      taskId, ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'ultra-fake-effort', workerCount: 1 }]
    })
  });
  console.log('3) Chặn effort bịa Codex ->', r3.status, await r3.text());

  await fetch('http://127.0.0.1:4790/api/auth/logout', { method: 'POST', headers });
})();
"
```

| Dòng kết quả | Kết quả bắt buộc (PASS) | Hạng mục xác minh |
|---|---|---|
| `1) 50/50 + RESEARCHER Codex + MAINTAINER` | **`200`** · `live_usage_dynamic` | Gỡ `70/30`, mở `RESEARCHER` Codex & `MAINTAINER` (`N11`) |
| `2) Chặn Claude max thiếu provider` | **`403`** · `ERR_FORBIDDEN_EFFORT` | Chặn lách `provider` rỗng (`F-04`) |
| `3) Chặn effort bịa Codex` | **`403`** · `ERR_POLICY_EFFORT_FORBIDDEN` | Siết effort Codex theo policy (`F-04`) |

---

### B.2 · Kiểm chứng bộ đối kháng tự động Phase 1A + Playwright tương tác thật + Scanner (`Q2`, `Q4`, `N01`..`N16`)

```powershell
node --test Tools/AgentHarness/test/test_phase1a_unified_policy_and_catalog.mjs Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs Tools/AgentHarness/test/test_phase1a_playwright_and_cleanroom.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

| Lệnh kiểm tra | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|
| **`test_phase1a_*.mjs` (4 tệp)** | **`13/13 PASS`, `0 fail`, `0 skip`**, exit code `0` (xác minh `N01/02/03/05/06/08/11`, `3.1`, `ADV-01`, `ADV-06` = `FIX_VERIFIED`, `N04/16` `INFRA_READY` + `RED_VERIFIED`, Playwright chuột thật kiểm overlay + `Role Routing Matrix` + không đóng gói `node_modules`/Playwright vào Portable). |
| **`scan_javascript_rules.mjs`** | **`Đã quét 69 tệp · 0 blocker · 8 advisory · 610 nợ cũ BR-026`**, exit code `0` (0 vi phạm viết tắt mới so với mốc `cac245b`). |
| **`scan_secrets.mjs`** | **`TỔNG: CHẮC = 0 · NGHI VẤN = 0`** trên `280` tệp, exit code `0`. |

---

## Phần C — Dọn sạch sau khi kiểm thử xong

1. Quay lại cửa sổ PowerShell thứ 1 đang chạy `node Tools/AgentHarness/src/server.mjs` và bấm **`Ctrl + C`** để dừng server UAT.
2. *(Tùy chọn)* Xóa thư mục dữ liệu tạm `%LOCALAPPDATA%\AH-Phase1A-UAT` nếu không cần giữ lại.

---

## Xác nhận hoàn tất Phase 1A

Sau khi kiểm xong các bước trên, Owner chỉ cần nhắn xác nhận (ví dụ: *"Phase 1A đạt, chốt commit Phase 1A và mở Phase 1B"*) — Orchestrator sẽ tạo **Git commit cục bộ riêng cho Phase 1A** (chưa `git push`, giữ nguyên `X31–X33` và `X29-A`) rồi chuyển ngay sang thực thi **Phase 1B (`Runtime Reliability`)**.
