# MASTER PLAN CẢI TỔ TOÀN DIỆN MULTI-AGENTS-HARNESS (HỆ THỐNG A & B)

> **TRẠNG THÁI: ACTIVE (PHASE 0 `cac245b`, PHASE 1A `07e53f9b` & PHASE 1B `ed3e04a4` ĐÃ CHỐT COMMIT CỤC BỘ · PHASE 2 ĐÃ ĐẠT `QA_PASS` R3 `242/242` + `CTO_APPROVE` `G1–G10` · CHỜ OWNER UAT & LỆNH COMMIT PHASE 2 / MỞ PHASE 3)** — Phase 2 (`Account Pool, Providers & Continuity`) hoàn tất trên nền commit Phase 1B `ed3e04a4624e238a6a2c7d8336b2b02570d869fe`, đã đạt **`QA_PASS` R3** (`fa0d105a-07a3-4df4-b8ea-0eb27e247cc0`, đóng trọn `F-01..F-03`, **`242/242`** test ngoại tuyến PASS, `scan_javascript_rules` `84` tệp `0` blocker / `0` nợ mới `BR-026`, `scan_secrets` `301` tệp `0/0`, Clean-Room Portable `ok: true` `5b7f75c3...`) và **`CTO_APPROVE`** (`16e2f84c-b795-4b31-9cc7-d76dd78469f7`, `G1–G10` `10/10` PASS, `0` finding chặn; `ADV-P2-03` đã đồng bộ ngay, `ADV-P2-01/02` `TIER_A` ghi backlog Phase 3). Đã xuất hướng dẫn nghiệm thu step-by-step tại `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-2.md` (`OL-2026-12-02-A01`). Toàn bộ Phase 2 đang ở working tree **chưa commit** (không `git push`), chờ Owner UAT và xác nhận trước khi commit riêng Phase 2 & mở **Phase 3**.

- **Người lập & hiệu chỉnh:** Gemini (Antigravity) — Orchestrator đợt kiểm toán và thực thi Master Plan
- **Revision baseline:** `HEAD a7424482...` → Phase 0 `cac245bc4ee7754c15bfef2d38e3e5111e3b90bf` → Phase 1A `07e53f9bd6cb174b2da68dbce50a04d9588c1364` → Phase 1B `ed3e04a4624e238a6a2c7d8336b2b02570d869fe` → Phase 2 (đã qua `QA_PASS` R3 + `CTO_APPROVE` `G1–G10`, chờ Owner UAT & lệnh commit cục bộ; bảo toàn nguyên 4 tệp `OL-2026-12-01-X31..X33` và hồ sơ `X29-A`)
- **Hồ sơ kiểm toán gốc:** [Báo cáo Kiểm toán Độc lập lần thứ ba (2026-12-01)](../research/2026-12-01-plan-harness-reform-master-plan/2026-12-01-independent-audit-report.md)
- **Tài liệu nguồn đối chiếu:** `MULTI_AGENTS_HARNESS_CROSS_AUDIT_UNIFIED_DIRECTION_V2.md`, `MULTI_AGENTS_HARNESS_MASTER_AUDIT_AND_REMEDIATION.md`, `multi_agents_harness_gemini_independent_audit.md`, `docs/owner-log/2026-11.md`, `docs/owner-log/2026-12.md` (`X01–X33`, `A01–A04`, `2026-12-02-A01..A04`).
- **Ranh giới thẩm quyền hiện tại:** Chờ Owner nghiệm thu Phase 2 theo `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-2.md`, xác nhận tạo commit cục bộ riêng cho Phase 2 (không `git push`) và cấp quyền mở **Phase 3 (`Hybrid UX, Delta SSE, dọn 100% 610 nợ cũ BR-026`)**.

---

## Gate 0 — Các Quyết định Owner đã chốt (`OWNER_APPROVED`) & Kỷ luật Bằng chứng

### 0.1. Tổng hợp 6 quyết định `Q1–Q6` đã khóa (không hỏi lại)

| Mã | Trạng thái | Quyết định đã chốt của Owner |
|---|---|---|
| **Q1** | `OWNER_APPROVED` | Hợp nhất `X28`, `X29-A`, phần còn hiệu lực của `M4.1/M4.2` và các Plan liên quan vào **một Master Plan duy nhất**. Tách Phase 1 thành **Phase 1A (Reform the Factory)** và **Phase 1B (Runtime Reliability)** có Exit Gate riêng. Đưa **`AUD3-02` (`WORKSPACE_MISMATCH`)** lên **Phase 0** với nguyên tắc phân biệt rạch ròi workspace chưa báo cáo với workspace thực sự không khớp, không vô hiệu hóa kiểm tra danh tính và không coi `UNKNOWN` là xác thực thành công. **Không tự ý đóng Plan cũ hay xóa hồ sơ `X29-A`** cho đến khi chứng minh đầy đủ truy vết chuyển giao. |
| **Q2** | `OWNER_APPROVED` | Dùng **Playwright trong `devDependencies` chỉ cho Development và QA**; tuyệt đối không đóng gói Playwright hay browser binaries vào bản Windows Portable production. Kiểm thử tương tác thật (cấm `node.click()`, `force: true`, API bypass cho hành trình bắt buộc). Phân biệt rạch ròi **Mobile viewport** với **kiểm thử điện thoại & mạng 4G/Wi-Fi thật (`UAT_PENDING`)**. |
| **Q3** | `OWNER_APPROVED` | Phase 0–2 ổn định backend, runtime và UI hiện hữu. **React + TypeScript + Vite build tĩnh** là ứng viên ưu tiên cho Hybrid UX ở Phase 3, nhưng trước khi chốt migration phải làm **prototype nhỏ so sánh công bằng với Preact và Vanilla JavaScript tổ chức tốt** theo đủ 9 tiêu chí (bảo trì, nhất quán UI state, hiệu năng, kích thước build, hệ sinh thái component, workflow visualization, accessibility, phân phối Windows Portable, chi phí migration & kiểm thử). TypeScript **không thay thế** runtime schema validation và contract testing. Trình Owner duyệt công nghệ + wireframe trước khi migration. |
| **Q4** | `OWNER_APPROVED` | Giữ **TUYỆT ĐỐI KHÔNG VIẾT TẮT (`BR-026`)** trong mọi tên do dự án tự định nghĩa (kể cả viết tắt phổ biến ngành), không nới lỏng để tiết kiệm quota. Tinh giản số lượng và độ dài comment tiếng Việt (bỏ lặp hiển nhiên, bỏ ép comment mọi vòng lặp 1–2 dòng, bỏ quy trình dịch/humanizer 4 lượt) nhưng giữ mã dễ đọc cho intern/fresher. Chuyển đổi có kiểm soát: **scanner chặn cứng mọi vi phạm mới**, mã mới/refactor tuân thủ 100%, lập **Legacy Baseline** cho vi phạm cũ có lộ trình xử lý (**không có ngoại lệ vĩnh viễn**), không đổi tên hàng loạt thiếu phân tích dependency làm vỡ compatibility/API/schema, giữ nguyên symbol thuộc hợp đồng ngoài, và **xác minh xử lý 100% nợ kỹ thuật `BR-026`** trước khi nghiệm thu cải tổ toàn diện. |
| **Q5** | `OWNER_APPROVED` | Thay polling 30 giây cố định bằng **Adaptive Watchdog**: giữ mục tiêu phát hiện hồi quota sớm và tiếp tục kịp thời qua `resetAt` + single-flight + backoff + jitter + kiểm tra sớm có giới hạn + nút làm mới thủ công. Tuân thủ hợp đồng chính thức **`ordinaryUsageAllowed`** của Codex và capability thực tế từng phiên bản provider; tuyệt đối không tự suy diễn đã hồi chỉ từ phần trăm hay `resetAt`. |
| **Q6** | `OWNER_APPROVED` | Tạm dùng **Checkpoint + `WAIT_RESOURCE`** trong khi chưa xác minh cơ chế tự xoay tài nguyên cùng hãng hợp lệ. Tự tiếp tục khi provider xác nhận đủ điều kiện và quyền thực thi còn hợp lệ. Chuyển khác hãng **bắt buộc có xác nhận Owner trên cả Desktop và Mobile**. Official Credits chỉ dùng sau khi Owner xác nhận chi phí. Cấm tự hạ model, cấm rò dữ liệu `BUSINESS → PERSONAL`, cấm né hạn mức. Giữ nguyên nhiệm vụ nghiên cứu `BR-011` cho chuyển tài nguyên hợp lệ cùng hãng; không đánh dấu hoàn thành chỉ vì đã tắt auto-rotation. |

### 0.2. Kỷ luật phân loại bằng chứng và trạng thái kiểm chứng

Để loại trừ tuyệt đối tình trạng đánh đồng, Master Plan tách rạch ròi **3 hệ thống nhãn**:

1. **Nhãn Bằng chứng kiểm toán:** `REPRODUCED_CURRENT` (đã tái hiện trực tiếp có lệnh + fixture + đầu ra gốc + revision + môi trường), `CODE_OBSERVED` (đọc mã `C80` có `file:line`, cần ca RED trước khi sửa), `DOC_VERIFIED` (từ tài liệu/schema chính thức của hãng), `HISTORICAL_FIXED` (đã sửa kèm hồi quy), `HYPOTHESIS`, `BLOCKED_ENV`. *(Lưu ý: trong 24 mục `AUD3-01..24`, chỉ 4 mục `AUD3-01, 02, 10, 14` đã tái hiện thực nghiệm ở giai đoạn chỉ đọc; 20 mục còn lại ở mức `CODE_OBSERVED` và bắt buộc chạy ca RED cô lập trước khi vá.)*
2. **Nhãn Mức độ hoàn thành kiểm thử (bắt buộc cho mọi Exit Gate):**
   - `INFRA_READY`: Hạ tầng kiểm thử (runner, Playwright, Clean-Room có `m32`, harness giả lập) đã dựng xong và vận hành được.
   - `RED_VERIFIED`: Ca kiểm thử đối kháng/negative đã chạy và **phát hiện đúng lỗi** trên mã nền.
   - `FIX_VERIFIED`: Tính năng/lỗi đã được sửa và vượt qua ca targeted/smoke/negative tương ứng trên đúng ứng viên.
   - `FULL_ACCEPTED`: Đã qua toàn bộ chuỗi nghiệm thu bắt buộc (bao gồm môi trường thật / gói Portable khóa hash / `UAT` nếu có).
3. **Nhãn Trạng thái Containment & Bảo mật:**
   - `CONTAINED`: Đường thực thi nguy hiểm đã bị chặn hoặc vô hiệu hóa tức thì.
   - `ROOT_CAUSE_FIXED`: Nguyên nhân gốc trong mã/thiết kế đã được sửa dứt điểm.
   - `VERIFIED`: Đã chứng minh bằng ca kiểm thử đối kháng độc lập.
   - `RESIDUAL_RISK`: Giới hạn còn lại được công bố trung thực (ví dụ: không dùng `innerHTML` không chứng minh an toàn XSS tuyệt đối; dùng DPAPI không chứng minh an toàn toàn bộ vòng đời credential; `scan_secrets` `0/0` không chứng minh 0 bí mật).

---

## 1. Kiến trúc Mục tiêu Tinh gọn (3 Lõi Trách nhiệm Dùng chung cho A & B)

Kiến trúc cải tổ giữ gọn **3 lõi trách nhiệm dùng chung** cho cả Hệ thống A (CLI mỏng) và Hệ thống B (HTTP/SSE runtime), tái sử dụng tối đa các thành phần đang chạy tốt và **không tạo thêm subsystem mới** khi có thể hợp nhất vào thành phần hiện hữu:

```mermaid
flowchart TD
  Owner["Owner (Desktop / Mobile)"] --> UI["Hybrid UI: Chat Workspace + Control Center"]
  CLI["Hệ thống A: Company CLI / Scripts mỏng"] --> CORE
  UI <--> API["Authorized HTTP + Delta SSE API"]
  API <--> CORE["LÕI 1: Authoritative State, Policy & Governance Core"]

  subgraph CORE["LÕI 1 — Trạng thái Thẩm quyền, Chính sách & Chống Lặp"]
    direction TB
    POL["Single Policy & Compliance Evaluator (A & B dùng chung)"]
    AUTH["Session Authority Lease + Task Ownership Lease (kiểm soát cả writer vật lý)"]
    LOOP["System-Wide Loop & Budget Controller (10 cấp độ, trần 5 chiến lược/finding)"]
    EVG["Deterministic AC & Evidence Gate (CLI & Bridge dùng chung)"]
    IMP["Static Dependency Scanner + Impact Map nhẹ (docs/architecture/)"]
  end

  CORE <--> DB[("Authoritative Durable Stores\n(SQLite WAL + hợp đồng đồng bộ nhất quán,\nKHÔNG bắt buộc gộp máy móc thành 1 tệp)")]
  CORE <--> ADP["LÕI 2: Thin Provider Adapters & Global Account Pool"]

  subgraph ADP["LÕI 2 — Global Account Pool & Provider Adapters"]
    direction TB
    POOL["Global Account Pool (providerId + canonicalUserId + workspaceId)"]
    CODEX["Codex Adapter (0.170 schema: accountSession/list, ordinaryUsageAllowed, isolated CODEX_HOME)"]
    AGY["Antigravity Adapter (agy -p / stream-json / WSL isolation, phân biệt UNREPORTED vs MISMATCH)"]
    SUP["Unified Worker Supervisor (Win32 Job Object + tree kill + reasonCode bắt buộc)"]
  end

  CORE <--> VER["LÕI 3: Real-Input Verification & Guarded Data Safety"]

  subgraph VER["LÕI 3 — Kiểm chứng Thật & An toàn Dữ liệu"]
    direction TB
    TEST["Real-Input Verifiers (Playwright devDep cho Web; Stack Adapters cho Unity/CLI/Desktop/Mobile)"]
    SAFE["Guarded Three-Way Sync, Unity .meta, Scoped Workspace Policy & Startup Reconciler"]
  end

  SAFE <--> DB
```

### Nguyên tắc kiến trúc bắt buộc (hiệu chỉnh theo phản biện)

1. **Không bắt buộc gộp mọi bảng vào một tệp SQLite duy nhất:** Mỗi nhóm trạng thái nghiệp vụ phải có **một nguồn thẩm quyền duy nhất (single authoritative store)** và hợp đồng cập nhật nhất quán (gồm `busy_timeout` đứng đầu, mức `synchronous` đồng nhất, backup nhất quán xử lý WAL và đối soát khởi động). Việc giữ `harness_state.db` + `broker_state.db` tách riêng hay gộp vào 1 tệp sẽ được quyết định dựa trên benchmark khóa ghi và độ phức tạp đối soát ở Phase 1A/1B — không ép gộp máy móc.
2. **Không chia nhỏ tệp máy móc theo ngưỡng 600 dòng:** Tách hai god-files (`orchestration_runtime.mjs` 5.079 dòng và `harness_engine.mjs` 3.278 dòng) theo **ranh giới trách nhiệm nghiệp vụ rõ ràng** (Chat Lifecycle, Account & Usage, Authority & Leases, Integration & Rollback, Remote & Approvals), không xé lẻ vụn vặt chỉ để chiều số dòng.
3. **Task Lease Transfer phải kiểm soát writer vật lý thực tế:** Khi chuyển quyền sở hữu Task từ Session A sang Session B (hoặc khi Hủy / `SCOPE_CONFLICT` / Handoff), hệ thống **không chỉ cập nhật dòng `fencing_token` trong SQLite** mà bắt buộc: (a) ra lệnh dừng và xác minh cây tiến trình worker cũ đã thoát qua Win32 Job Object / systemd control-group; (b) thu hồi quyền ghi trên lane/workspace lock; (c) chỉ cấp lease và mở writer cho Session mới sau khi writer cũ đã ngừng ghi thực tế (nếu không xác minh được → chuyển `RECONCILIATION_REQUIRED` / `BLOCKED`, tuyệt đối không chạy 2 writer song song).
4. **Phạm vi `workspaceAllowlist` an toàn (cấm mở toàn máy):** Tuyệt đối không sửa lỗi `AUD3-04` bằng cách mở quyền toàn bộ ổ đĩa hay theo dõi vô điều kiện mọi tệp. Định nghĩa rõ **Scoped Project Tracking Policy**: chỉ theo dõi các tệp thuộc chính `canonicalProjectRoot` sau khi kiểm tra `realpath`/chống symlink-junction, loại trừ cứng thư mục VCS (`.git`, `.plastic`), thư mục build/sinh tự động (`Library`, `Temp`, `Obj`, `node_modules`, `dist`), tệp nhị phân quá ngưỡng dung lượng và tệp secret (`.env*`, `*.key`, `*.dpapi`, `*.db`); bảo toàn tuyệt đối sửa đổi thủ công của Owner và cặp `asset` + `asset.meta` của Unity.

---

## 2. Phương án Công nghệ Frontend & So sánh Kiến trúc (Theo Q3)

- **Phase 0, 1A, 1B và Phase 2:** Giữ nguyên backend Node.js 24 ESM + SQLite và sửa triệt để các lỗi nặng trên giao diện hiện có (`panels.js`, `workspace_view.js`, `chat_controller.js`, `workspace_controller.js`, `styles.css`). Không rewrite UI khi lõi chưa tin cậy.
- **Phase 3 (Hybrid UX — Chat Workspace + Control Center tham khảo IA công khai Harness.io):**
  - **Ứng viên ưu tiên:** **React + TypeScript + Vite (build ra static bundle HTML/JS/CSS)** phục vụ bởi chính Node.js Portable (giữ nguyên **0 runtime `node_modules`** trong gói Portable).
  - **Bắt buộc trước khi chốt migration:** Dựng một **prototype nhỏ có phạm vi cố định** (gồm 1 màn hình Chat streaming delta + 1 màn hình Control Center mini với danh sách Session/Worker/Approval) để so sánh trực tiếp **React + TS + Vite** với **Preact + TS + Vite** và **Vanilla JS tổ chức module tốt** trên đủ **9 tiêu chí bắt buộc**:
    1. Khả năng bảo trì (độ rõ ràng & tuân thủ `BR-026` không viết tắt)
    2. Tính nhất quán của UI state (đồng bộ SSE đa phiên, tránh lệch pha & giật cuộn)
    3. Hiệu năng (render streaming dài, chuyển view nhanh, dung lượng RAM)
    4. Kích thước build tĩnh
    5. Hệ sinh thái component (bảng, modal/dialog accessibility, keyboard nav)
    6. Khả năng trực quan hóa workflow (Adaptive/Custom Role DAG, execution timeline)
    7. Accessibility (focus trap, ARIA, keyboard, mobile touch targets `>=44px`)
    8. Tương thích phân phối Windows Portable (0 runtime phụ, clean-room build tái lập)
    9. Chi phí migration và kiểm thử (Playwright + contract tests)
  - **Bất biến bắt buộc:** TypeScript **chỉ kiểm tra lúc biên dịch, không thay thế runtime schema validation và contract testing** giữa Backend API/SSE và Frontend (vẫn bắt buộc validator runtime cho mọi payload API/SSE). Trình bảng chấm điểm 9 tiêu chí + wireframe Hybrid UX cho Owner phê duyệt trước khi bắt đầu migration Phase 3.
- **Không viết lại bằng Go/Rust/Electron/Tauri:** Rủi ro Second-System Effect quá cao, mất nhiều tháng tái tạo Unity `.meta`, Plastic SCM, Three-Way Sync, Win32 Guard mà không giải quyết đúng nguyên nhân gốc.
- **Không dùng `OrchestratorInc/agent-orchestrator` làm nền tảng** (đã xác minh lỗi `#855`, `#2802`, `#1457`, `#6449`).

---

## 3. Cơ chế Chống Vòng lặp & Kiểm soát Ngân sách Toàn Hệ thống (10 Cấp độ)

Tích hợp trực tiếp vào **Lõi 1** (dùng chung cho cả A, B và mọi Custom Role trong tương lai — **không dựng thêm subsystem riêng**). Thay thế hoàn toàn 4 mức trần xung đột hiện tại (`Escalation Cap = 2`, `totalQaFails >= 3`, `3+3` cũ, và vòng 5 hướng sau tích hợp).

### 3.1. Ma trận kiểm soát 10 cấp độ

| Cấp độ kiểm soát | Cơ chế cưỡng chế bằng runtime | Lỗi ngăn chặn |
|---|---|---|
| **1. Workflow** | Tổng ngân sách lượt & tổng thời gian tường (wall-clock) theo Track; kiểm tra đồ thị chờ (wait-for graph) chặn chu trình phụ thuộc giữa các lane/role. | Deadlock đa lane, workflow chạy vô tận. |
| **2. Task** | Phát hiện **dao động chéo finding (A↔B oscillation)**: lưu chữ ký tập lỗi của mỗi candidate (`failingAcceptanceSetHash`); nếu sửa A làm tái xuất hiện B rồi sửa B làm tái xuất hiện A quá 1 chu kỳ → buộc dừng chuyển phân tích kiến trúc / báo Owner. | Sửa A hỏng B, sửa B hỏng lại A. |
| **3. Finding** | **Trần cứng tối đa 5 phương pháp khắc phục thực sự khác nhau (`BR-024`).** Danh tính bất biến (`findingId` + `canonicalFingerprint` + `aliasLineage`). **Mốc 2 `QA_FAIL` liên tiếp** tự mở bước **RCA Checkpoint** (đọc log & mã gốc trước khi cấp chiến lược 3..5). Dừng **sớm hơn 5** nếu không có tiến triển, lặp cách cũ, hết quyền hoặc `TRADEOFF_CONFLICT`. | Vòng sửa QA–Executor vô hạn, tạo finding mới để reset lượt. |
| **4. Execution** | Giới hạn lượt thực thi tổng và wall-timeout cứng cho từng lượt chạy (có phân biệt timeout hạ tầng vs lỗi sản phẩm). | Executor thrashing 40–59 lượt trước khi tới QA. |
| **5. Diagnostic** | Ngân sách riêng (tối đa 2 lượt/finding trong tổng ngân sách task); mỗi lượt phải khai báo giả thuyết cần loại trừ và bằng chứng phân biệt cần thu. | Gọi agent chạy lặp log không mục đích. |
| **6. Retry (Transient)** | Chỉ cho lỗi tạm thời có mã rõ ràng (`NETWORK`, `TRANSIENT_429`, `LOCK_BUSY`), backoff mũ + jitter, tối đa 2 lần; cấm gắn nhãn transient cho bug tất định. | Retry storm, biến lỗi thật thành vòng thử lại. |
| **7. Worker Restart** | Giới hạn số lần khởi động lại tiến trình (tối đa 2/task), kiểm tra PID/Job Object thật thay vì đoán theo trạng thái cũ, chặn crash-loop. | Worker restart loop, zombie sessions. |
| **8. Handoff** | Giới hạn số bước bàn giao tài khoản/phiên cho cùng một lượt chưa tiến triển (tối đa 2 hop nếu không có tiến độ mới); cấm ping-pong qua lại giữa 2 profile/session. | Account/Session handoff loop. |
| **9. Approval** | Khử trùng lặp theo `(blockerId, stateVersion)`; khi chạm trần hoặc bế tắc chỉ gửi **đúng 1 báo cáo tổng hợp** (mục tiêu, AC hỏng, các phương pháp đã thử & lý do hỏng, bằng chứng, rủi ro, phương án đề xuất). Nếu Owner từ chối hoặc chưa trả lời → giữ nguyên `BLOCKED`, cấm spam xin thêm lượt. | Approval loop / spam Owner. |
| **10. Research & Plan** | Trần tối đa 2 vòng phản biện Researcher ↔ Planner cho cùng 1 Plan version; nếu còn mâu thuẫn kiến trúc/nghiệp vụ thật → chốt báo cáo xung đột trình Owner một lần. | Tranh luận nghiên cứu không hồi kết. |

### 3.2. Phân biệt lặp vô ích vs kiểm chứng hợp lệ & Chống đánh tráo chiến lược

- **Regression Rerun hợp lệ (KHÔNG tính là chiến lược mới, KHÔNG bị chặn như lặp vô ích):** Chạy lại đúng ca kiểm thử cũ **sau khi có bản vá mã mới (`candidateHash` đã đổi)** để xác nhận lỗi đã sửa hoặc không gây hồi quy. Vẫn chịu trần chạy tổng để tránh lặp vô nghĩa khi không có thay đổi mới.
- **Kiểm chứng tính mới của chiến lược (không chỉ dựa vào diff hash hay đổi câu chữ prompt):** Mỗi chiến lược sửa (`REMEDIATION_STRATEGY`) bắt buộc khai báo cấu trúc có kiểm soát: `(rootCauseHypothesis, targetLayerOrComponent, changeMechanism, expectedDiscriminatingOutcome)`. Runtime đối chiếu tuple này + lịch sử lỗi đã loại trừ: nếu trùng cơ chế đã thất bại (dù đổi prompt, đổi model, đổi agent hay đổi tên biến tạo diff hash khác) → từ chối ngay trước khi spawn (`ERR_DUPLICATE_STRATEGY`) và chuyển sang Diagnostic hoặc báo Owner.
- **Bất biến không reset:** Re-issue grant, đổi tài khoản, đổi model/provider, mở Session mới, tách task con, tạo Custom Role mới, khởi động lại server hay đổi tiêu đề finding **tuyệt đối không làm giảm hoặc xóa** bộ đếm lịch sử trong SQLite.

---

## 4. Định nghĩa Chính thức `ACC-01..10` & `POL-01..10` và Tuân thủ Nhà cung cấp

*(Định nghĩa đầy đủ để mọi tham chiếu trong Bảng truy vết và Exit Gate đều có điều kiện kiểm chứng đo được.)*

### 4.1. Bộ Tiêu chí Tài khoản & Usage (`ACC-01` đến `ACC-10`)

| Mã AC | Tiêu chí kiểm chứng bắt buộc | Mức bằng chứng yêu cầu | Phase đạt `FIX_VERIFIED` |
|---|---|---|---|
| **ACC-01** | Từ giao diện thật (kể cả khi chưa mở Project nào), bấm `+ Add Account` theo từng provider mở đúng luồng đăng nhập chính thức; hỗ trợ hủy sạch (gồm đóng panel không rò tiến trình / không gây `409 BUSY`); không yêu cầu nhập token thô. | `USER_JOURNEY` (Playwright) + `UAT` cho bước OAuth thật | Phase 2 |
| **ACC-02** | Một tài khoản OpenAI có nhiều workspace (Personal Plus + Business): ưu tiên Phương án A (`accountSession/list` khám phá workspace thật → Owner chọn tạo profile riêng); nếu CLI không hỗ trợ chạy đồng thời từ 1 lần đăng nhập, kích hoạt Phương án B minh bạch và **không** đánh dấu Phương án A đạt. | `INTEGRATION` + `REAL_ENV_MANUAL` (small authorized smoke) | Phase 2 |
| **ACC-03** | Cùng 1 email/tài khoản có 2 workspace: định danh bằng `(providerId, canonicalUserId, workspaceId)`, không ghi đè hay trùng lặp sai; usage và tiến trình chạy đúng workspace đích; không suy diễn 2 workspace có 2 quota độc lập nếu hãng dùng allowance chung. | `INTEGRATION` + `USER_JOURNEY` | Phase 2 |
| **ACC-04** | Bộ đọc Usage (`usage_probes.mjs`) xử lý chính xác: Free 1 cửa sổ tuần, Paid 2+ cửa sổ, `rateLimitsByLimitId`, 20 `PlanType` của Codex `0.170`, `ordinaryUsageAllowed`, `credits`, `spendControlReached`, `UNKNOWN`, `STALE`, `EXHAUSTED`, và phân biệt `WORKSPACE_UNREPORTED_BY_PROBE` vs `WORKSPACE_MISMATCH`. | `UNIT` + `CONTRACT` (`N09`) | Phase 0 (`AUD3-02`) & Phase 2 (đầy đủ) |
| **ACC-05** | Danh sách Model, Effort và Fast 1.5x được suy ra động từ capability/entitlement thật của profile khả dụng (`model/list`, `agy models`). Khi có 0 tài khoản hoặc lựa chọn stale/không khả dụng → khóa gửi rõ ràng + nút hướng dẫn thêm tài khoản; không còn nút `Fast 1.5x` giả; không tự hạ model. | `USER_JOURNEY` (Playwright `N04`) | Phase 2 |
| **ACC-06** | Sắp xếp thứ tự ưu tiên theo Owner (không ép trả phí trước Free), làm mới, tắt, xóa, đăng nhập lại, F5 và khởi động lại gói Portable đều bảo toàn đúng danh tính profile, không mất cấu hình và không dừng tác vụ đang chạy. | `USER_JOURNEY` + `PORTABLE_SMOKE` | Phase 2 |
| **ACC-07** | Nhiều Project và nhiều Chat Session dùng chung Global Account Pool không giới hạn nhân tạo theo Project, nhưng không rò trạng thái/credential giữa các Project và không vi phạm quyền dữ liệu tổ chức (`BUSINESS` vs `PERSONAL`). | `INTEGRATION` + `USER_JOURNEY` (`N10`, `N12`) | Phase 2 |
| **ACC-08** | Lỗi probe (`timeout`, `429` có exit code != 0, `auth_required`, `schema lạ`, `offline`) được phân loại đúng mã, dùng Adaptive Watchdog (resetAt + single-flight + backoff + jitter + làm mới thủ công), không tạo bão probe, không gửi inference để đoán quota. | `UNIT` + `INTEGRATION` (`N09`) | Phase 2 |
| **ACC-09** | Giao diện hiển thị tách bạch trạng thái `AUTHENTICATED`, `CAPABLE`, `QUOTA_STATE` và `POLICY_STATUS`; profile đã đăng nhập nhưng thuộc đường tích hợp `POLICY_BLOCKED` không thể được khởi chạy. | `USER_JOURNEY` (Playwright) | Phase 2 |
| **ACC-10** | Provider tạm gác (`Claude Code`) và mở rộng tương lai (`Custom CLI`) hiển thị rõ trạng thái tạm gác/chưa hỗ trợ, không xuất hiện model không gọi được trong danh sách khả dụng và không ảnh hưởng Codex/Antigravity. | `USER_JOURNEY` (Playwright) | Phase 2 |

### 4.2. Bộ Tiêu chí Tuân thủ Nhà cung cấp & An toàn Tài khoản (`POL-01` đến `POL-10`)

| Mã AC | Tiêu chí kiểm chứng bắt buộc | Mức bằng chứng yêu cầu | Phase đạt `FIX_VERIFIED` |
|---|---|---|---|
| **POL-01** | Mỗi cặp `(provider, transport, plan/scope, operation)` có metadata tuân thủ gắn nguồn tài liệu chính thức, ngày kiểm chứng (`checkedAt`) và trạng thái (`ALLOWED / CONDITIONAL / UNKNOWN / PROHIBITED / EXPIRED`). Trạng thái `UNKNOWN / PROHIBITED / EXPIRED` mặc định **chặn cứng (fail-closed)**. | `CONTRACT` + `DOC_VERIFIED` | Phase 0 (containment) & Phase 2 (đầy đủ) |
| **POL-02** | Tuyệt đối không trích raw OAuth token ngoài runtime chính thức, không dùng raw inference proxy, không lưu credential vào SQLite/log/event/evidence/export; `scan_secrets` nâng cấp bắt được `sk-*`, `AKIA*`, `ghp_*`, JWT, dòng dài và dọn sạch tệp tạm credential. | `STATIC` + `NEGATIVE` (`N13`, `N15`) | Phase 0 |
| **POL-03** | Antigravity WSL từ chối rõ ràng khi sai `accountDigest`/binding, thiếu helper, sai binary hoặc hết phiên; **không bao giờ** fallback âm thầm sang `agy.exe` Windows mặc định khi WSL đang bật (kể cả ở `worker_supervisor`); diệt sạch cây tiến trình qua systemd/Job Object. | `INTEGRATION` + `NEGATIVE` (`N12`) | Phase 0 (chặn fallback) & Phase 2 (đầy đủ) |
| **POL-04** | Phân loại chuẩn 429 tạm thời, hết quota, hết credits (`"out of credits"` / `usage_limit_exceeded`), hết hạn đăng nhập, bị từ chối chính sách / đình chỉ tài khoản: dừng an toàn vào `WAIT_RESOURCE` / `PAUSED_QUOTA` / `POLICY_BLOCKED`, **không tự xoay sang tài khoản consumer khác** và không retry vô hạn. | `UNIT` + `INTEGRATION` (`N09`) | Phase 0 (containment) & Phase 2 (đầy đủ) |
| **POL-05** | Mọi điểm vào (UI, HTTP API, CLI, Worker, Watchdog, Remote Mobile, Custom Role) đều đi qua cùng 1 Compliance Gate; phê duyệt của Owner không được dùng để vượt qua hành vi bị cấm (`PROHIBITED`). | `INTEGRATION` + `NEGATIVE` (`N11`, `N12`) | Phase 1A & Phase 2 |
| **POL-06** | Chuyển khác hãng (Cross-Provider Handoff) luôn khóa chờ xác nhận Owner trên cả Desktop và Mobile, hiển thị rõ lý do, capability, model/effort, ánh xạ vai trò và phạm vi dữ liệu; từ chối approval cũ/sai phạm vi; chặn cứng gửi dữ liệu `WORK_CONFIDENTIAL` sang tài khoản `PERSONAL` không có quyền. | `INTEGRATION` + `USER_JOURNEY` (`N12`) + Mobile `UAT` | Phase 2 & Phase 3 (Mobile UI) |
| **POL-07** | Bàn giao ngữ cảnh hợp lệ (trong cùng phiên khi hồi quota, hoặc chuyển Task sang Session B, hoặc chuyển hãng đã được duyệt) bảo toàn trọn vẹn checkpoint, finding, attempt ledger (không reset bộ đếm), không tạo 2 Orchestrator, không tự hạ model và không phát sinh ghi tệp trùng khi crash giữa chừng. | `INTEGRATION` + `FAULT_INJECTION` (`N06`, `N07`, `N10`) | Phase 1B & Phase 2 |
| **POL-08** | Khi nhà cung cấp đổi điều khoản/schema hoặc metadata tuân thủ hết hạn trong lúc task đang chạy: tạm dừng & xác minh lại an toàn, hiển thị rõ lý do; rollback phiên bản Harness không bao giờ tự bật lại đường chạy đã bị chặn. | `INTEGRATION` + `MIGRATION_TEST` | Phase 2 |
| **POL-09** | Adaptive Watchdog tuân thủ `ordinaryUsageAllowed`, gộp yêu cầu đồng thời (single-flight), có backoff/jitter và kiểm tra sớm có giới hạn, không suy diễn `UNKNOWN` thành `0%`/`100%`, không tự mua hay bật Official Credits khi chưa có xác nhận chi phí của Owner. | `UNIT` + `INTEGRATION` | Phase 2 |
| **POL-10** | Smoke test trên tài khoản thật chỉ chạy sau khi hoàn tất rà soát điều khoản + fixture test đạt + Owner cấp phép rõ ràng, với 1 tác vụ nhỏ trong giới hạn bình thường; tuyệt đối không cố làm cạn quota thật hay thử kích hoạt đình chỉ tài khoản. | `REAL_ENV_MANUAL` (có duyệt riêng) | Phase 2 & Phase 3 |

---

## 5. Bảng Truy vết Toàn Hệ thống (Mandatory Traceability Matrix)

### 5.1. Ma trận truy vết đầy đủ từ Quyết định Owner đến Bằng chứng Nghiệm thu

| Nhóm nghiệp vụ & Quyết định Owner (`BR` / `OL`) | AC của Plan cũ liên quan | Finding ChatGPT | Finding Gemini | Cross-Audit V2 | Phát hiện Đợt 3 (`AUD3`) | Risk Register | Hạng mục & Lát triển khai | Phụ thuộc | Phase | Ca kiểm (`Test IDs`) | Mức bằng chứng yêu cầu |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Cổng nghiệm thu thật & tách trạng thái bàn giao** (`BR-014`, `BR-015`, `X19`, `X24`, `X25`, `X27`) | `ROLE-06`, `X28-04`, `RETEST-04`, `AC-M4-08`, `AC-M4-17` | `F-01`, `F-04`, `F-05` | `CF-03`, `ORF-01` | `U-01` | `AUD3-09`, `AUD3-13` | `RSK-01` | Hợp nhất AC/Evidence Gate (`company_merge` + `bridge`), bootstrap verifier độc lập, Clean-Room nạp đủ `m32` | Phase 0 Bootstrap | **Phase 1A** (hạ tầng & cổng) → **Phase 1B/2/3** (đạt toàn phần) | `N01`, `N02`, `N16` (1A: `RED_VERIFIED`; 1B: `FIX_VERIFIED`) | `INTEGRATION` + `NEGATIVE` + `PORTABLE_SMOKE` |
| **Kiểm thử giao diện tương tác thật & Bộ chọn thư mục Windows** (`BR-014`, `BR-015`, `Q2`, `X10–X12`, `X19`, `OL-2026-12-01-A03/A04`) | `AC-UX-01`, `EC-UX-01`, `AC-M4-01..04`, `RETEST-02..04` | `F-01`, `F-02`, `F-03` | `CF-07`, `NEW-07`, `ORF-01` | `U-02` | `AUD3-17` | `RSK-01`, `RK-036` | Cài Playwright (`devDep`), bỏ `node.click()` & bỏ vá `window.fetch` ở `Ca 21b`, khóa remote gọi `pickFolder`, sửa dứt điểm lỗi hộp thoại chọn thư mục Windows bị ẩn (`RK-036`: `PID 7088`, `MainWindowHandle = 0`, `windowsHide: true` + Form `Opacity = 0` tại `hypertext_transfer_protocol_controller.mjs:348`) và sửa `title` COM dialog | Q2 đã duyệt | **Phase 0** (chặn remote `pickFolder`) → **Phase 1A** (hạ tầng Playwright `INFRA_READY`) → **Phase 1B** (sửa dứt điểm `RK-036` + kiểm thao tác thật trên Windows desktop, cấm mock) → **Phase 2/3** (`FIX_VERIFIED`) | `N03`, `Playwright Suite`, `UAT Windows Dialog (thao tác thật)` | `USER_JOURNEY` + `REAL_ENV_MANUAL` (COM dialog thật, cấm mock) |
| **Split-brain QA/Grant, Grant Reset & Fail-open Resume** (`BR-024`, `X28`, `X29-A`, `X30`) | `X28-03`, `X28-05`, `X29-A1..A4`, `AC-M2-01..03` | `F-09` | `CF-01`, `CF-02`, `NEW-01`, `NEW-02` | `U-03`, `U-04` | `AUD3-01`, `AUD3-23` | `RSK-03` | Đưa QA verdict + grant consumption vào cùng nguồn thẩm quyền; cấm re-issue reset lượt; fail-closed khi resume thiếu grant; sửa `codex_turn` & `manage_virtual_branch` | Phase 0 (`AUD3-01`) | **Phase 0** (`AUD3-01`) → **Phase 1A** (Grant/QA/Resume) | `N05`, `test_company_researcher_policy` | `UNIT` + `INTEGRATION` + `NEGATIVE` |
| **Chống vòng lặp 10 tầng & Trần 5 phương pháp khác nhau** (`BR-024`, `X01–X03`, `X42`, `X45`) | `ROLE-05`, `X28-05`, `Plan M4 (5 hướng)` | `F-09`, `F-10` | `CF-06`, `NEW-04`, `ORF-03` | `U-05` | `AUD3-23` | `RSK-03` | Triển khai Finding & 5-Strategy Attempt Ledger + kiểm soát 10 cấp độ (gồm dao động A↔B, Researcher↔Planner, Custom Role) + sửa `watchdog_runner` | `U-03`, `U-04` | **Phase 1A** | `N06`, `N08` | `UNIT` + `INTEGRATION` + `ADVERSARIAL` |
| **Policy Drift, bỏ 70/30, Role Routing & Fast Mode** (`BR-008`, `BR-010`, `X02`, `X23–X28`, `X47`) | `ROLE-03`, `ROLE-03A`, `X28-01`, `X28-02`, `EC-M2-01..03`, `AC-M4-14` | `F-06`, `F-14` | `CF-05`, `ORF-04` | `U-08` | `AUD3-06`, `AUD3-16`, `AUD3-21` | `RSK-06` | Một `model_policy` duy nhất; xóa 70/30 khỏi HTTP/Voice/E2E; gỡ Researcher/Argon/`EXECUTOR` hard-pin; thêm `MAINTAINER` & `PLANNER`; nối thật hoặc gỡ placebo `Fast 1.5x`; sửa `submitRemoteApproval` | Phase 0 containment | **Phase 1A** (Policy/Grant/CLI/API) → **Phase 2** (UI dynamic + Fast thật) | `N11`, `ACC-05` | `UNIT` + `CONTRACT` + `USER_JOURNEY` |
| **Global Account Pool, Add Account & Model/Effort động** (`BR-007..010`, `X13`, `X27`) | `AC-UX-06`, `AC-UX-07`, `AC-M4-14`, `AC-M4-17` | `F-03`, `F-11`, `F-14` | `CF-04`, `NEW-03` | `U-06`, `U-07` | `AUD3-15`, `AUD3-16` | `RSK-05` | Tách Account Pool khỏi `projectId` (UI/API/DB); sửa lỗi Standby thêm nhầm Project A; hủy OAuth sạch khi đóng panel; lọc model/effort theo profile sống | Phase 1A Policy & Phase 1B DB | **Phase 2** | `ACC-01..10`, `N04` | `USER_JOURNEY` (Playwright) + `UAT` OAuth |
| **Usage Parser động, `WORKSPACE_MISMATCH` & Adaptive Watchdog** (`BR-008`, `BR-010`, `Q5`, `X27`) | `AC-M4-18`, `AC-M3-02`, `EC-M3-02` | `F-07`, `F-22` | `CF-08`, `HR-04` | `U-09` | `AUD3-02`, `AUD3-24` | `RSK-05`, `RSK-08` | Tách `WORKSPACE_UNREPORTED_BY_PROBE` vs `WORKSPACE_MISMATCH` ngay Phase 0; nâng cấp parser `buckets[]` + `ordinaryUsageAllowed` + 20 `PlanType` + Adaptive Watchdog ở Phase 2 | Không (cho `AUD3-02`); Phase 1A/1B (cho đầy đủ) | **Phase 0** (`AUD3-02`) → **Phase 2** (đầy đủ) | `ACC-04`, `ACC-08`, `POL-09`, `N09` | `UNIT` + `CONTRACT` + `INTEGRATION` |
| **Provider Compliance, WSL Isolation & Phục hồi Quota Hợp lệ** (`BR-011`, `BR-012`, `Q6`, `X03`, `X21–X23`, `X25`) | `AC-M4-12`, `AC-M4-13`, `AC-M4-16`, `AC-M4-17` | `F-19..F-24` | `§13`, `NEW-05`, `NEW-09`, `HR-01..03` | `U-15`, `U-16`, `U-17` | `AUD3-02`, `AUD3-05`, `AUD3-24` | `RSK-02`, `RSK-07`, `RSK-09` | Khóa mặc định tự xoay consumer & xóa legacy Business→Personal ở Phase 0; Codex Phương án A (`accountSession/list`, cô lập server) + spike Antigravity `--app_data_dir`/WSL + Checkpoint/`WAIT_RESOURCE` + duyệt chuyển hãng ở Phase 2 | Phase 0 containment & Phase 1B reconciler | **Phase 0** (containment) → **Phase 2** (full) → **Phase 3** (Mobile UI duyệt chuyển hãng) | `POL-01..10`, `ACC-02`, `ACC-03`, `N09`, `N12` | `CONTRACT` + `NEGATIVE` + `UAT` giới hạn |
| **An toàn Rewind, Edit Message, Compact, Cancel, Workspace Write & Startup Reconciler** (`BR-004..006`, `X14`, `A30`) | `AC-M3-01`, `AC-M4-02`, `AC-M4-04`, `AC-M4-05`, `AC-M4-09`, `AC-M4-10`, `AC-M4-11` | `F-10`, `F-12`, `F-13` | `CF-09`, `CF-12`, `NEW-06` | `U-10`, `U-13` | `AUD3-03`, `AUD3-04`, `AUD3-05`, `AUD3-11`, `AUD3-12`, `AUD3-14`, `AUD3-17`, `AUD3-20`, `AUD3-21`, `AUD3-22` | `RSK-05`, `RSK-08`, `RK-032`, `RK-033`, `RK-034` | Scoped `workspaceAllowlist` an toàn; sửa Rewind `"undefined"`, `WAITING_USAGE` 409 & `UNCERTAIN`; sửa `workspace_write` UI; Startup Reconciler hợp nhất (`chat_runs`, `worker_runs`, `broker`, `rollback_journal`); nối Win32 Guard + `requestSoftStop` vào `worker_supervisor`; bỏ `spawnSync` trong khóa DB; nâng SQLite v26 + dọn cascade; kiểm Cancel, Edit Message, Compact | Phase 1A Factory | **Phase 1B** | `N07`, `N10`, `N16`, `test_foundation`, `test_project_stacks`, `test_live_chat`, `Playwright Core` | `UNIT` + `INTEGRATION` + `FAULT_INJECTION` + `USER_JOURNEY` |
| **Multi-Session Authority, Continuity & Bảo vệ tài nguyên Orchestrator** (`BR-003..006`, `X22`, `CPG-02`) | `AC-M3-02`, `AC-M4-06`, `AC-M4-07`, `AC-M4-12` | `F-12` | `§15`, `HR-01` | `U-15` | `AUD3-03`, `AUD3-05`, `AUD3-21` | `RSK-05`, `RSK-07` | Tách `session_authority_leases` (1 Orchestrator/session) và `task_ownership_leases` (dừng writer vật lý trước chuyển giao); sửa `updateSessionWorkspace` thiếu `WHERE`; bảo toàn 20% Orchestrator floor/slot chống starvation; xóa mã chết `codex_session_resume.mjs` | Phase 1A & 1B | **Phase 2** | `N10`, `POL-07`, `ACC-07` | `INTEGRATION` + `CONCURRENCY` + `FAULT_INJECTION` |
| **Intent, Dependency Graph, Preflight & Tiết kiệm ngữ cảnh (`X31–X33`)** (`BR-013`, `BR-017`, `X15`, `X31–X33`, `X49–X53`) | `GRAPH-01..04`, `ROLE-01`, `ROLE-02`, `X28-03`, `X28-06` | `F-08`, `F-15` | `CF-10`, `CF-11`, `NEW-08`, `NEW-10`, `ORF-02` | `U-11`, `U-12`, `U-14` | `AUD3-23` | `RSK-03`, `RSK-06` | Khóa `planSha256` trong `run_research.mjs`; Preflight <1s cho nhánh ảo; Intent & Impact Brief + `code-graph.json`/`domain-graph.json`/`source-catalog.json` nhẹ; giữ trọn quy tắc `X31–X33` (20k char / 2k token / tách thread 15 lượt / 120 gọi / 250k token) | Phase 1A | **Phase 1A** (Preflight + Research hash) → **Phase 2** (Graph + Intent eval) | `N08`, `N11`, `GRAPH-01..04` | `UNIT` + `INTEGRATION` + `EVAL_SET` |
| **Rules & Skills (không ghi đè, sao chép prompt) & Chuẩn `BR-026`** (`BR-026`, `Q4`, `A26`, `X13`, `X17`, `X44`, `X48`) | `AC-UX-05`, `AC-M4-15`, `ROLE-04`, `X28-06`, `Plan Readability` | `F-15`, `F-17` | `HR-07` | `U-19`, `U-20` | `AUD3-19` (`Escape` modal), `F-15` (8/17 rules & lọc nhầm Unity skill) | `RSK-06` | Quét động đủ 17/17 luật, giữ Unity skill cho dự án Unity, sửa `Escape` dialog Rules; mở rộng `scan_javascript_rules.mjs` kiểm không viết tắt `JSCC-02` trên toàn repo + Legacy Baseline + tinh giản comment theo `Q4`; dọn dẫn chiếu hỏng (`DEVELOPMENT_HISTORY.md`, `.claude/`) | Q4 đã duyệt | **Phase 1A** (Scanner + Legacy Baseline + dọn luật/catalog) → **Phase 1B–3** (xóa sạch nợ `BR-026`) | `test_javascript_rules_scanner`, `AC-UX-05`, `AC-M4-15` | `STATIC` + `USER_JOURNEY` + `DEBT_ZERO_CHECK` |
| **Bảo mật lõi, Remote Access (Desktop & Mobile) & An toàn Dữ liệu Unity/Plastic/Git/Plain** (`BR-002`, `X04–X09`, `X16`, `A30`) | `AC-UX-02`, `EC-UX-02`, `AC-M3-03`, `AC-M3-04`, `EC-M2-10..15` | `F-13`, `F-16`, `F-17` | `HR-02`, `HR-05`, `HR-06` | `U-18`, `U-19` | `AUD3-07`, `AUD3-08`, `AUD3-10`, `AUD3-19`, `AUD3-24` | `RSK-04`, `RK-032`, `RK-034` | Phase 0 containment (`keepAwakePath`, `CODEX_ALLOW_USER_CONFIG`, `scan_secrets`, Remote `pickFolder`/rate-limit/`Origin`/revoke); Phase 1B `RK-034` & Unity `.meta` edge cases; Phase 3 Remote token hash/TTL/TLS + đủ loại duyệt Mobile + đóng `RK-032` | Phase 0 containment | **Phase 0** (containment) → **Phase 1B** (`RK-034`/`.meta`) → **Phase 3** (Remote hardening & `RK-032`) | `N13`, `N14`, `N15`, `test_project_stacks`, Mobile `UAT` | `SECURITY_NEGATIVE` + `INTEGRATION` + `REAL_ENV_MANUAL` |
| **Hybrid UX (Chat + Control Center), Streaming mượt & Đóng gói Windows Portable** (`BR-021`, `BR-022`, `Q3`, `X12–X14`) | `AC-UX-03`, `AC-UX-04`, `AC-UX-08`, `AC-MVC-01..05`, `AC-M4-08` | `F-17`, `F-18` | `§22`, `§23` | `U-19`, `U-20` | `AUD3-13`, `AUD3-17`, `AUD3-18`, `AUD3-19` | `RSK-01`, `RSK-08`, `RSK-10` | Phase 1B sửa `.portable`, `default-model-policy` upgrade, nút Diff sau F5; Phase 3 chạy prototype so sánh 9 tiêu chí (React/TS vs Preact vs Vanilla) → trình duyệt → triển khai Hybrid UX + Delta SSE streaming + Control Center + Copy LAN fallback + Mobile layout | Q3 prototype + Owner duyệt wireframe | **Phase 1B** (Portable parity & Diff entry) → **Phase 3** (Hybrid UX & Delta SSE) | `N16`, `Playwright Desktop+Mobile`, `RETEST-01..05` | `USER_JOURNEY` + `PORTABLE_RELEASE` + `EXPLORATORY` |
| **Adaptive Orchestration, Custom Roles & Continuous Learning (Hệ thống A & B)** (`BR-016`, `BR-019`, `BR-020`, `BR-023`, `X02`, `X46`) | `AC-M3-03`, `RETEST-01..05` | `F-18` | `§17`, `§24` | `U-20` | — | `RSK-10` | 3 Track theo mức ảnh hưởng (`Fast`/`Standard`/`Full Company`), Custom Role JSON schema chịu kiểm soát 10 tầng, vòng học lỗi lọt + hết hạn tri thức (`checkedAt`), chạy 1 pilot Hệ thống B (dự án Unity) | Phase 1A–2 hoàn chỉnh | **Phase 3** | `Pilot Unity`, `Custom Role negative`, `Full Regression` | `INTEGRATION` + `REAL_PROJECT_PILOT` |

### 5.2. Quy tắc bảo toàn & Điều kiện đánh dấu `SUPERSEDED` cho Plan cũ và `X29-A`

Tuyệt đối **không** tự ý xóa hồ sơ `X29-A` (`agents/branches/fix/lane1-x29a-researcher-policy/...`, `company-x29-a-researcher-policy.json`) hay đổi banner Plan cũ sang `SUPERSEDED` trước khi hoàn tất **Bảng kiểm Chuyển giao (Transfer Sign-off Checklist)**:
1. Mọi AC còn hiệu lực của Plan cũ đã xuất hiện trong Mục 5.1 với Phase, Test ID và Evidence Level cụ thể.
2. Mọi thay đổi chưa tích hợp (gồm 4 tệp `X31–X33` và tệp ứng viên tạm của `X29-A`) đã được ghi nhận mã băm, đối chiếu và quyết định giữ/chuyển giao rõ ràng.
3. Mọi finding mở, grant đang mở và bằng chứng đã ký lịch sử được lưu nguyên trong hồ sơ lịch sử (read-only archive), không xóa dấu vết kiểm toán.

---

## 6. Dependency và Exit Gate Khả thi cho 5 Giai đoạn (`Phase 0`, `1A`, `1B`, `2`, `3`)

```mermaid
flowchart LR
  P0["Phase 0\nContainment P0, Bảo mật cấp bách,\nAUD3-01/02 & Bootstrap Độc lập"] --> P1A["Phase 1A — Reform the Factory\nPolicy, Grant, 10-Level Loop,\nAC Gate, Preflight, Test Infra"]
  P1A --> P1B["Phase 1B — Runtime Reliability\nAllowlist, Rewind, Workspace Write,\nReconciler, Worker Guard, SQLite, I/O"]
  P1B --> P2["Phase 2 — Pool, Providers & Continuity\nGlobal Pool, Dynamic Usage/Watchdog,\nCodex A/WSL, Multi-Session, Retest"]
  P2 --> P3["Phase 3 — Hybrid UX, B & Release\nPrototype Q3, Control Center, Remote Hardening,\nCustom Roles, Unity Pilot, Full Regression"]
```

### Phân bổ chính xác ca kiểm (`N01–N16`, `ACC`, `POL`) và Exit Gate theo từng Phase

| Phase | Mục tiêu cốt lõi | Ca kiểm thuộc phạm vi Phase & Trạng thái yêu cầu | Exit Gate khả thi (KHÔNG đòi vượt Phase) |
|---|---|---|---|
| **Phase 0 — Containment P0 & Bootstrap** | Chặn đường tự xoay consumer trái ToS + rò `BUSINESS→PERSONAL`; vá bảo mật P0 (`keepAwakePath`, `CODEX_ALLOW_USER_CONFIG`, `scan_secrets`, chặn remote `pickFolder`, login rate-limit/`Origin`/revoke); sửa `AUD3-01` (`codex_turn`) và `AUD3-02` (`WORKSPACE_UNREPORTED_BY_PROBE` vs `WORKSPACE_MISMATCH`); khóa baseline & thiết lập Independent Bootstrap. | `N13` (`FIX_VERIFIED`), `N14` (`FIX_VERIFIED`), `N15` (`FIX_VERIFIED`), `N09` phần `AUD3-01/02` + `POL-02/04` containment (`FIX_VERIFIED`), `N12` phần chặn legacy `BUSINESS→PERSONAL` (`FIX_VERIFIED`). | Toàn bộ rủi ro P0 đã ở trạng thái `CONTAINED` hoặc `ROOT_CAUSE_FIXED` + `VERIFIED` qua runner độc lập; 0 thay đổi phá hủy `X29-A` hay working tree; cập nhật `STATUS`/`RISK_REGISTER` (đóng `RK-035`). |
| **Phase 1A — Reform the Factory** *(HOÀN TẤT & CHỐT COMMIT `2026-12-02` — `QA_PASS` R2 + `CTO_APPROVE`)* | Cải tổ toàn bộ "nhà máy" phát triển cho cả A & B: 1 Policy Engine bỏ 70/30, Researcher pin & `OWNER-LOCKED` trên `Gemini 4 Carbon` (`OL-2026-11-30-X12`), đủ `MAINTAINER`/`PLANNER` xuyên Policy/API/UI; hợp nhất QA verdict + Grant + Finding/Attempt Ledger 10 tầng (`BR-024`) nối thật vào `company_merge.mjs` & `watchdog_runner.mjs` (`ADV-01`); cổng AC/Evidence Gate fail-closed từ chối AC thiếu/rỗng trên cả A & B (`ADV-06`); khóa `planSha256` ở `run_research`; Preflight nhánh ảo <1s; cài Playwright `devDep` + dựng Clean-Room có `m32`; mở rộng `scan_javascript_rules` cho `BR-026` + lập Legacy Baseline + tinh giản comment `Q4` + sửa `rules_and_skills_catalog`. | `N01`, `N02`, `N05`, `N06`, `N08`, `N11`, `3.1`, `ADV-01` (Hệ thống A), `ADV-06` (**`FIX_VERIFIED`**); `N03` (Playwright overlay & `Role Routing Matrix` **`FIX_VERIFIED`**); `N04`, `N16` (hạ tầng Playwright & Clean-Room `m32` đạt **`INFRA_READY`** + **`RED_VERIFIED`**). | **ĐÃ ĐẠT (`QA_PASS` 10/10 Gates + `QA_PASS` delta R2 `d99c82d8...` đóng `F-01` + `CTO_APPROVE` G1–G10):** `13/13` Phase 1A + `11/11` CDP `Ca 20b/21b` + `41/41` orchestration + `13/13` E2E offline + `6/6` ca đối kháng delta + Portable Clean-Room PASS (`876cb701...`, `0` rò Playwright) + `scan_javascript_rules` `69` tệp `0` blocker (`610` nợ cũ `BR-026`) + `scan_secrets` `280` tệp `0/0`. |
| **Phase 1B — Runtime Reliability** *(HOÀN TẤT `2026-12-02` — `QA_PASS` R2 + `CTO_APPROVE` · CHỜ OWNER UAT `RK-036`)* | Sửa toàn bộ lỗi lõi runtime & toàn vẹn dữ liệu: Scoped `workspaceAllowlist` (`SCOPED_PROJECT_ROOT`); sửa Rewind (`"undefined"`, `WAITING_USAGE` 409, `UNCERTAIN`), Edit Message, Compact xác nhận từ máy chủ, Cancel; sửa `workspace_write` UI (`composer-lane`) & nút Diff sau F5; sửa dứt điểm hộp thoại chọn thư mục Windows (`RK-036`: `IFileDialog.Show(IntPtr.Zero)`, foreground promoter, tiêu đề qua env, diệt cây tiến trình khi abort/close); Startup Reconciler hợp nhất (`chat_runs`, `worker_runs`, `broker`, `rollback_journal`); dừng cây Worker + `STOP_UNVERIFIED`; bỏ `spawnSync('powershell.exe')` khỏi `findWindowsReparsePoints` & fast-path self PID; `GET /api/orchestration/status` chỉ đọc (`peekReady`) + `POST /api/steering/consume`; SQLite v26 có `VACUUM INTO` backup + cascade delete; `.portable` marker + `default-model-policy` tự nâng cấp tách khỏi `owner-model-policy-override.json`; đóng `RK-033`, `RK-034`, Unity `.meta` biên. | `N07`, `N10`, `N16`, `RK-033`, `RK-034`, `RSK-08` I/O (**`FIX_VERIFIED`**); `RK-036` (**`FIX_VERIFIED`** tự động trên COM dialog thật · **`UAT_PENDING`** thao tác bấm desktop của Owner); `test_project_stacks` giảm từ ~83s xuống `1.63s`. | **ĐÃ ĐẠT CỔNG TỰ ĐỘNG (`QA_PASS` R2 `229/229` + `7/7` đối kháng + `CTO_APPROVE` `G1–G10` 10/10 PASS + Clean-Room Portable `ok: true` gồm `.portable` & `windows_m4_guard.exe`, `0` rò Playwright):** sẵn sàng cho Owner UAT (gồm `RK-036` bấm desktop thật) và chốt commit Phase 1B. |
| **Phase 2 — Account Pool, Providers & Continuity** | Global Account Pool không cần `projectId` (sửa Standby nhầm Project A, hủy OAuth sạch); Model/Effort/Fast động theo profile sống; Usage Parser động (`1/2/N` bucket, 20 `PlanType`, `ordinaryUsageAllowed`, `rateLimitsByLimitId`) + Adaptive Watchdog (`Q5`); Spike Codex Phương án A (`accountSession/list`, tách tiến trình) + Fallback B; Spike Antigravity `--app_data_dir`/WSL (đưa helper vào repo, bỏ fallback Windows); Multi-Session Authority (`session_authority_leases` + `task_ownership_leases` dừng writer vật lý) + `WAIT_RESOURCE` + Cross-Provider Approval Desktop; hoàn thiện `code-graph`/`domain-graph`/`source-catalog` nhẹ; chạy đợt kiểm lại `acceptance-retest`. | `ACC-01..10`, `POL-01..10` (mức fixture/integration/Playwright; bước live theo `POL-10`), `N04`, `N09` (đầy đủ), `N10` (đầy đủ multi-session), `N12` (đầy đủ) đạt **`FIX_VERIFIED`**; bước OAuth/MFA/4G thật ghi rõ `UAT_PENDING` cho đến khi có bằng chứng. | Toàn bộ luồng Account Pool, đa workspace, multi-session continuity, Adaptive Watchdog và chức năng M2–M4.1 còn hiệu lực đạt `FIX_VERIFIED` trên đúng gói Portable khóa hash; `BR-011` tiếp tục giữ báo cáo nghiên cứu trung thực. |
| **Phase 3 — Hybrid UX, Hệ thống B & Release** | Prototype so sánh 9 tiêu chí (`React+TS+Vite` vs `Preact` vs `Vanilla`) + wireframe trình Owner duyệt (`Q3`); triển khai Hybrid UX (Chat Workspace + Control Center) + Delta SSE streaming + đủ loại duyệt trên Mobile (gồm chuyển hãng `X03`) + sửa layout mobile & Copy LAN; hardening Remote Access (token hash/TTL/TLS) & đóng `RK-032`; Adaptive Tracks + Custom Role schema + Failure Learning cho A & B; chạy 1 Pilot Hệ thống B (dự án Unity); đóng **100% nợ kỹ thuật `BR-026` (Legacy Baseline = 0)**; Full Regression & Exploratory trên gói Portable phát hành. | Full Regression toàn danh mục `RETEST-01..05` + `N01–N16` + `ACC-01..10` + `POL-01..10` + Pilot Unity + `BR-026 Debt = 0` + Desktop & Mobile UAT (**`FULL_ACCEPTED`**). | Gói Windows Portable `RELEASE_READY` khóa `artifactSha256`, 0 blocker bắt buộc, 0 nợ viết tắt `BR-026`, Owner kiểm tra và thực hiện quyền phủ quyết/nghiệm thu cuối. |

---

## 7. Cơ chế Bootstrap Độc lập (Áp dụng ngay từ Phase 0 đến hết Phase 1A)

Vì chính `assignment_grant.mjs`, `company_merge.mjs`, `codex_turn.mjs`, `run_research.mjs` và `clean_room_smoke_test.mjs` đang là đối tượng bị lỗi, **không được dùng cổng cũ đang lỗi để tự chứng nhận bản vá cho chính nó**. Áp dụng quy trình **Independent Bootstrap 6 bước** cho mọi lát thuộc Phase 0 và Phase 1A:

1. **Khóa Baseline & Phạm vi:** Ghi nhận `HEAD`, diff working tree, và danh sách SHA-256 của mọi tệp trong `Allowed Files` + tệp phụ thuộc trực tiếp. Sao lưu nguyên trạng hồ sơ `X29-A` và thư mục dữ liệu (không bao gồm secrets).
2. **Tái hiện RED độc lập trước khi sửa:** Chạy script tái hiện cô lập (trong thư mục tạm ngoài cây chính, nạp trực tiếp byte nguồn hiện tại) để ghi nhận lỗi thật trên mã trước sửa (`RED_VERIFIED`).
3. **Sửa trong môi trường cô lập theo lát dọc nhỏ:** Mỗi lát có danh sách `Allowed Files` hẹp, ngân sách lượt rõ ràng và bước Preflight tự động kiểm tra đủ tệp nền/quyền trước khi gọi agent. Không mở 1 làn Executor khổng lồ cho cả Phase.
4. **Kiểm chứng bằng Runner & Oracle độc lập:** Dùng trực tiếp `node --test` trên bộ test đối kháng mới + verifier độc lập chạy từ **bản ứng viên đã khóa SHA-256** (không đi qua `company-integrate` cũ hay `test_browser_interface` cũ). Người/agent viết mã không được tự ký duyệt (giữ nguyên `TW-02`/`TW-11`).
5. **Chạy trọn bộ ca đối kháng của lát:** Bắt buộc chứng minh cả chiều dương (hành vi hợp lệ đi qua) lẫn chiều âm (cố tình vượt cổng/bypass/thiếu AC/lặp chiến lược/đọc tệp trái phép bị chặn cứng).
6. **Chuyển giao có kiểm soát:** Chỉ thay thế cơ chế cũ trên cây chính sau khi bản ứng viên vượt qua bước 4–5 và có biên nhận kiểm chứng độc lập (và Owner phê duyệt với mốc chuyển cổng `company_merge.mjs`). **Cấm dùng Bootstrap để bỏ qua quyền hạn, giảm chất lượng hay miễn bằng chứng.**

---

## 8. Phạm vi Triển khai Phase 0 — Gói Trình Duyệt Thực Thi Ngay

Phase 0 được chia thành **3 lát nhỏ, độc lập, hoàn chỉnh theo chiều dọc** (không mở 1 làn khổng lồ). Mọi thay đổi mã mới trong Phase 0 tuân thủ 100% `BR-026` (không viết tắt).

### 8.1. Bảng Biện pháp Containment & Trạng thái Mục tiêu của Phase 0

| Mã lỗi / Rủi ro | Biện pháp trong Phase 0 | Trạng thái đạt sau Phase 0 | Trạng thái còn lại chuyển sang Phase sau |
|---|---|---|---|
| **F-19, F-24** (Tự xoay consumer trái ToS & xoay xuyên `BUSINESS→PERSONAL`) | Gắn cờ fail-closed `ALLOW_CONSUMER_AUTO_ROTATION = false` mặc định trên cả `harness_supervisor.mjs` & `orchestration_runtime.mjs`; chặn cứng đường xoay xuyên `BUSINESS→PERSONAL` trong `harness_engine.mjs` (`simulateQuota429Failover`, `checkCircuitBreakerInternal`). | `CONTAINED` + `VERIFIED` | `ROOT_CAUSE_FIXED` hoàn chỉnh cùng Compliance Gate & `WAIT_RESOURCE` ở Phase 2 (`RESIDUAL_RISK`: giữ nghiên cứu `BR-011`). |
| **AUD3-07** (`keepAwakePath` đọc tệp/UNC tùy ý) | Bỏ hoàn toàn tham số `keepAwakePath` từ URL query ở `hypertext_transfer_protocol_controller.mjs` & `harness_engine.mjs:2573-2633`; chỉ đọc đường dẫn cố định trong `dataDir` đã kiểm `realpath`. | `ROOT_CAUSE_FIXED` + `VERIFIED` | Đóng hoàn toàn. |
| **AUD3-08** (`CODEX_ALLOW_USER_CONFIG=1` mất sandbox & rò env) | Giữ đủ toàn bộ cờ `-c` hardening (`writable_roots=[]`, `network_access=false`, `features.multi_agent=false`, `-a never`) khi bật `CODEX_ALLOW_USER_CONFIG=1`; chuyển sang `isolatedCliEnv`; chặn ghi `[out]` khi `--read-only` & kiểm `safePath` trong `codex_turn.mjs`. | `ROOT_CAUSE_FIXED` + `VERIFIED` | `RESIDUAL_RISK`: giới hạn OS-level của Windows sandbox vẫn được công bố rõ. |
| **AUD3-01** (`codex_turn.mjs` mất lý do `"out of credits"` / `usage_limit_exceeded`) | Đọc `event.error.codex_error_info`, bắt `usage_limit_exceeded` & `"out of credits"` → `PAUSED_QUOTA`, lưu nguyên `reasonCode` + tóm tắt lỗi đã redact thay vì ghi đè `"BLOCKED"`. | `ROOT_CAUSE_FIXED` + `VERIFIED` | Đóng hoàn toàn; mở đường sạch để tái xử lý nghiệp vụ X29-A ở Phase 1A. |
| **AUD3-10** (`scan_secrets.mjs` lọt `sk-*` & dòng dài) | Bổ sung regex `sk-*` (`sk-proj-*`, `sk-ant-*`), `AKIA*`, `ghp_*`, JWT; quét không bỏ qua dòng >4.000 ký tự; trả exit code != 0 khi có `NGHI VẤN` (trừ mục allowlist có lý do). | `ROOT_CAUSE_FIXED` + `VERIFIED` | `RESIDUAL_RISK`: scanner regex không thay thế review thủ công; dọn tệp tạm credential hoàn thiện tiếp ở Phase 1A (`company_merge.mjs`). |
| **F-16** (Lỗ hổng Remote cấp bách) | Chặn yêu cầu từ Remote gọi `pickFolder` (trả `403`); thêm rate-limit đơn giản chống brute-force `POST /api/auth/login`; kiểm `Content-Type: application/json` + `Origin`; thu hồi session token cấp qua Remote khi tắt Remote Access; bổ sung `[::1]` vào `isLoopbackHostHeader`. | `CONTAINED` + `VERIFIED` | Hardening đầy đủ (hash token DB, TTL thiết bị, khuyến nghị/cảnh báo TLS, Mobile UI duyệt) hoàn thiện ở Phase 3. |
| **AUD3-02** (Antigravity `PERSONAL`/`BUSINESS` tự nhiễm độc `WORKSPACE_MISMATCH`) | Sửa `usage_probes.mjs:298,458-461`: tách rõ `WORKSPACE_UNREPORTED_BY_PROBE` (khi payload usage không mang trường workspace như Antigravity `/usage`) với `WORKSPACE_MISMATCH` (khi provider báo workspace khác rõ ràng như Codex `PERSONAL` vs `BUSINESS`). **Không** coi `UNKNOWN` là xác thực danh tính thành công và **không** tắt `verifyIdentity` / rào dữ liệu `BUSINESS`. | `ROOT_CAUSE_FIXED` + `VERIFIED` | Nâng cấp parser 1/2/N bucket & `ordinaryUsageAllowed` hoàn thiện ở Phase 2. |

### 8.2. Chi tiết 3 lát triển khai dọc của Phase 0

| Lát | Mục tiêu & Tệp cho phép ghi (`Allowed Files`) + SHA-256 baseline | Dependency & Preflight | Ngân sách & Điều kiện dừng | Tiêu chí nghiệm thu quan sát được (AC) |
|---|---|---|---|---|
| **Slice 0A — Control Plane Safety (`AUD3-01`, `AUD3-08`, `AUD3-10`)** | 1. `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` (`F56CF303...`)<br>2. `Tools/AIControlPlane/scan_secrets.mjs` (`D0F5C75D...`)<br>3. `Tools/AgentHarness/test/test_phase0_control_plane_safety.mjs` (mới) | Độc lập 100%; không phụ thuộc server chạy. Preflight kiểm Node 24 + SHA-256 2 tệp khớp baseline + thư mục tạm ghi được. | Tối đa 1 lượt Executor + 1 lượt QA độc lập; dừng ngay sau tối đa 2 chiến lược khác nhau (hoặc 1 lỗi hạ tầng chưa sửa). | **`P0-AC-01`:** JSONL giả lập `"out of credits"` / `usage_limit_exceeded` trả `PAUSED_QUOTA` (mã 3) và lưu nguyên `reasonCode` + lỗi đã redact.<br>**`P0-AC-02`:** Bật `CODEX_ALLOW_USER_CONFIG=1` vẫn giữ đủ cờ sandbox/network/multi-agent, không rò biến canary trong env, chặn ghi `[out]` khi `--read-only`.<br>**`P0-AC-03` (`N15`):** `scan_secrets.mjs` bắt 100% mẫu `sk-proj-*`, `AKIA*`, `ghp_*` (cả dòng 10.000 ký tự) và trả exit code != 0 khi có `NGHI VẤN`; chạy trên repo thật sạch `0/0`. |
| **Slice 0B — Provider Containment & `AUD3-02` (`F-19`, `F-24`, `AUD3-02`)** | 1. `Tools/AgentHarness/src/core/usage_probes.mjs` (`4C2A23E2...`)<br>2. `Tools/AgentHarness/src/core/harness_supervisor.mjs` (`F2E1604C...`)<br>3. `Tools/AgentHarness/src/models/harness_engine.mjs` (`9DE5EB10...`, chỉ phạm vi `simulateQuota429Failover` & `checkCircuitBreakerInternal`)<br>4. `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` (`1EE9F305...`, chỉ nhánh chặn auto-rotation consumer mặc định)<br>5. `Tools/AgentHarness/test/test_phase0_provider_containment.mjs` (mới) | Độc lập với Slice 0A; giữ tương thích với ca kiểm `test_orchestration.mjs` hợp lệ (tách rõ cờ test fixture vs mặc định production fail-closed). | Tối đa 2 lượt Executor + 1 lượt QA độc lập; dừng sớm nếu phát hiện xung đột cần sửa thêm ngoài `Allowed Files`. | **`P0-AC-04` (`AUD3-02`):** Probe Antigravity `PERSONAL` trả `LIVE` kèm cờ `workspaceVerification: 'UNREPORTED_BY_PROBE'` (không tự nhiễm độc `WORKSPACE_MISMATCH`); Codex trả `PERSONAL` khi kỳ vọng `BUSINESS` vẫn bị chặn cứng `WORKSPACE_MISMATCH`; Codex trả `UNKNOWN` không được coi là xác thực thành công cho `BUSINESS`.<br>**`P0-AC-05` (`POL-04`):** Mặc định production không tự xoay tài khoản consumer khi 429/hết quota mà chuyển `WAIT_RESOURCE` / `POLICY_BLOCKED`.<br>**`P0-AC-06` (`N12`):** `simulateQuota429Failover` & `checkCircuitBreakerInternal` chặn cứng xoay xuyên `BUSINESS → PERSONAL`. |
| **Slice 0C — Remote & Local File Security Containment (`AUD3-07`, `F-16`)** | 1. `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs` (`F3C5A7BF...`)<br>2. `Tools/AgentHarness/src/controllers/remote_access.mjs` (`F31B7405...`)<br>3. `Tools/AgentHarness/src/models/harness_engine.mjs` (`9DE5EB10...`, chỉ `getRemoteControlStatus` & `login` rate-limit/revoke)<br>4. `Tools/AgentHarness/test/test_phase0_security_containment.mjs` (mới)<br>*(Ghi chú: 0B và 0C cùng chạm `harness_engine.mjs` nên chạy tuần tự `0B → 0C` hoặc chốt baseline mới sau 0B.)* | Chạy sau khi chốt 0B (tránh đụng `harness_engine.mjs`). Kiểm hồi quy `test_user_experience_endpoints.mjs` & `test_orchestration.mjs`. | Tối đa 2 lượt Executor + 1 lượt QA độc lập; dừng ngay nếu bất kỳ ca hồi quy xác thực hợp lệ nào bị gãy. | **`P0-AC-07` (`N13`):** `GET /api/remote/status?keepAwakePath=...` bỏ qua/từ chối tham số client, không đọc tệp ngoài `dataDir` hay UNC.<br>**`P0-AC-08` (`N14`):** Remote gọi `pickFolder` trả `403`; login sai liên tiếp bị chặn `429`; `Content-Type: text/plain` hoặc `Origin` ngoại lai bị chặn; tắt Remote Access thu hồi ngay token cấp qua Remote (`401`); `[::1]` hợp lệ trên loopback.<br>**`P0-AC-09`:** Đồng bộ `docs/STATUS.md`, `docs/RISK_REGISTER.md` (đóng `RK-035`) và `docs/owner-log/2026-12.md` mà không xóa hay làm mất hồ sơ `X29-A`. |

- **Checkpoint & Rollback Phase 0:** Trước khi mở Slice 0A, chụp bản sao lưu sạch danh sách hash + nhánh `X29-A`. Mỗi lát kết thúc bằng chạy lại toàn bộ bộ kiểm thử ngoại tuyến hiện hữu + bộ test mới của lát (`0A/0B/0C`) bằng runner độc lập. Nếu cần rollback một lát do hồi quy chức năng không liên quan, **tuyệt đối không** rollback bỏ đi lớp khóa `POLICY_BLOCKED` hay vá lỗ hổng đọc tệp tùy ý `AUD3-07`.

---

## 9. Chiến lược Migration, SQLite Backup, Kiểm thử, Sổ Rủi ro & Definition of Done

### 9.1. Migration & Backup SQLite nhất quán (WAL-safe)

- Trước mọi migration schema (bắt đầu từ Phase 1B `v25 → v26`): dùng cơ chế sao lưu nhất quán xử lý đúng WAL (thực thi `PRAGMA wal_checkpoint(TRUNCATE)` trong khóa độc quyền hoặc lệnh `VACUUM INTO '<backupPath>'` tích hợp của SQLite) để tạo bản sao lưu đơn tệp hoàn chỉnh, tính SHA-256 và kiểm tra `PRAGMA integrity_check` trước khi chạy `ALTER`/`CREATE`.
- Không bao giờ sao chép raw secrets/tokens vào bản sao lưu chia sẻ.
- Nâng cấp gói Windows Portable: ghi tệp `.portable`, tách `default-model-policy.json` (có kiểm hash để cập nhật tự động khi nâng cấp bản mặc định) khỏi tệp tùy chỉnh riêng của Owner (`owner-model-policy-override.json`).
- **Ràng buộc Rollback:** Bất kỳ thao tác rollback binary/schema nào đều cấm kích hoạt lại các đường tự xoay tài khoản consumer chưa xác minh ToS (`F-19`), đường xoay xuyên `BUSINESS → PERSONAL` (`F-24`), hay cổng `company_merge` cũ bỏ qua AC (`F-05`).

### 9.2. Chiến lược Kiểm thử 5 Tầng (Hiệu chỉnh theo Q2 & Hệ thống A/B)

1. **Tầng 0 — Static, Secrets & `BR-026`:** `scan_secrets.mjs` (đã nâng cấp ở Phase 0), `scan_javascript_rules.mjs` (mở rộng Phase 1A quét toàn repo, chặn 100% vi phạm viết tắt mới và theo dõi Legacy Baseline cho đến khi về `0` ở cuối Phase 3).
2. **Tầng 1 — Unit & Contract (`node:test`):** Policy/Compliance, 10-level anti-loop state machine, Usage parser động (`ordinaryUsageAllowed`, 1/2/N bucket, 20 `PlanType`), Diff & Unity `.meta`, SQLite migration/backup.
3. **Tầng 2 — Integration & Fault Injection (`node:test`):** Startup Reconciler, `windows_m4_guard.exe`, Three-Way Sync, Task Lease Transfer (dừng writer vật lý cũ), Remote security containment, Delta SSE streaming.
4. **Tầng 3 — Real-Input UI & Platform Verifiers:**
   - **Playwright (`devDependencies` only — Q2):** Thao tác chuột/bàn phím/cảm ứng thật (visibility, hit-target, stability, enabled) trên Desktop (`1440×960`) và Mobile viewport (`375×812`) kèm trace & screenshot đã redact. Cấm `node.click()`, `force: true`, `dispatchEvent`, vá `window.fetch` hay gọi API thay hành trình UI bắt buộc.
   - **Phân biệt rõ `UAT_PENDING`:** Mobile viewport trong Playwright **chỉ kiểm layout/tương tác CSS/DOM**, không thay thế kiểm thử điện thoại và mạng 4G/Wi-Fi thật; hộp thoại chọn thư mục Windows COM và đăng nhập OAuth/MFA thật hai hãng cũng giữ trạng thái `UAT_PENDING` cho đến khi có thao tác thật được xác nhận.
   - **Hệ thống B đa stack:** Cắm verifier theo năng lực dự án đích (Unity Edit/Play Mode & build, CLI stdio, API client, Desktop/Mobile).
5. **Tầng 4 — Full Regression & Exploratory Testing:** Chạy trọn danh mục chức năng còn hiệu lực (`RETEST-01..05`) trên đúng gói Windows Portable khóa `artifactSha256` + phiên Exploratory theo rủi ro trước mỗi milestone/release. Mở rộng Mutation/Benchmark định lượng sau khi nền tảng Phase 1–2 ổn định.

### 9.3. Sổ Rủi ro Hợp nhất (Dự kiến cập nhật vào `docs/RISK_REGISTER.md` ở Phase 0)

| Mã | Mức | Trạng thái hiện tại | Mô tả rủi ro | Phase kiểm soát & đóng |
|---|---|---|---|---|
| `RK-032` | P1 | `CODE_OBSERVED` (Mở) | Cửa sổ TOCTOU ở nhánh non-guarded và `removeGuardedRetiredFile` trong `three_way_synchronization.mjs` | Phase 3 |
| `RK-033` | P2 | `CODE_OBSERVED` (Mở) | Sai ngoặc ưu tiên tại `workspace_controller.js:502-505` làm trễ `refreshStatus` | Phase 1B |
| `RK-034` | P1 | `CODE_OBSERVED` (Mở) | `resolveTargetProjectScan` (`harness_engine.mjs:1106`) chưa dùng `capturePhysicalProjectRoot` | Phase 1B |
| `RK-035` | — | `HISTORICAL_FIXED` | Đã sửa tại `test_foundation.mjs:578-592`, cần cập nhật đóng sổ | Phase 0 (`Slice 0C`) |
| `RSK-01` | **P0** | `REPRODUCED_CURRENT` / `CODE_OBSERVED` | Nghiệm thu giả (`False PASS`) do cổng chỉ kiểm chữ ký, `node.click()`, mock UX, `Ca 21b` vá fetch, Clean-Room bỏ `m32` | Phase 1A (cổng + hạ tầng) → Phase 1B/2/3 |
| `RSK-02` | **P0** | `CODE_OBSERVED` | Rủi ro khóa tài khoản do tự xoay consumer chưa xác minh ToS & xoay xuyên `BUSINESS→PERSONAL` | Phase 0 (`CONTAINED`) → Phase 2 (`POL-01..10`) |
| `RSK-03` | **P0** | `REPRODUCED_CURRENT` | Vòng lặp đốt quota & vượt quyền grant (4 trần xung đột, split-brain QA/Grant, re-issue reset lượt, `codex_turn` mất lý do lỗi) | Phase 0 (`AUD3-01`) → Phase 1A (`N05`, `N06`) |
| `RSK-04` | **P0** | `REPRODUCED_CURRENT` / `CODE_OBSERVED` | Lỗ hổng bảo mật: `keepAwakePath` đọc tệp/UNC tùy ý, `CODEX_ALLOW_USER_CONFIG=1` mất sandbox, `scan_secrets` lọt `sk-*`, Remote HTTP thiếu rate-limit/revoke | Phase 0 (`CONTAINED`/`ROOT_CAUSE_FIXED`) → Phase 3 (Remote hardening) |
| `RSK-05` | **P0** | `REPRODUCED_CURRENT` / `CODE_OBSERVED` | Kẹt phiên/hồ sơ vĩnh viễn & hỏng Portable mặc định (`AUD3-02` tự nhiễm độc, `AUD3-03` brick broker, `AUD3-04` allowlist rỗng, `AUD3-05` `STOP_UNVERIFIED`) | Phase 0 (`AUD3-02`) → Phase 1B (`AUD3-03/04/05`) |
| `RSK-06` | **P0** | `REPRODUCED_CURRENT` | Policy Drift đa điểm vào (70/30, Researcher pin, `validateChatInput` ép `EXECUTOR`, test oracle bảo vệ luật cũ) | Phase 1A (`N11`) |
| `RSK-07` | **P1** | `DOC_VERIFIED` | `accountSession/switch` của Codex dừng toàn bộ loaded threads nếu dùng chung `app-server` giữa các workspace | Phase 2 (cô lập server theo workspace) |
| `RSK-08` | **P1** | `REPRODUCED_CURRENT` | Tắc nghẽn Event Loop & khóa DB do `spawnSync('powershell.exe')` trong `BEGIN IMMEDIATE` + SSE streaming $O(N^2)$ | Phase 1B (I/O & DB) → Phase 3 (Delta SSE) |
| `RSK-09` | **P1** | `CODE_OBSERVED` | Script pilot WSL ngoài repo (TUI scraping mong manh, 10,01 GB đĩa cho 4 distro) | Phase 2 (đưa vào repo + spike tối ưu) |
| `RSK-10` | **P1** | `HYPOTHESIS` | Nguy cơ phình scope/over-engineering hoặc vỡ tương thích khi xử lý nợ viết tắt `BR-026` | Xuyên suốt (3 Lõi gọn + Legacy Baseline `BR-026` có phân tích dependency) |

### 9.4. Definition of Done (Thống nhất A & B)

Một Phase hoặc bản phát hành chỉ được đánh dấu hoàn tất khi đạt **đồng thời**:
1. Mọi tiêu chí trong Exit Gate của Phase đó đạt đúng trạng thái (`INFRA_READY` / `RED_VERIFIED` / `FIX_VERIFIED` / `FULL_ACCEPTED`), không hạ severity và không thay thế hành trình bắt buộc bằng mock/`SKIP`.
2. 0 Policy Drift trên toàn bộ điểm vào liên quan; toàn bộ ca đối kháng (`N01–N16`) thuộc Phase vượt qua bằng runner độc lập; lưu đủ lệnh, fixture, kết quả thực thi gốc, `candidateRevision`, `artifactSha256` và môi trường.
3. Thẩm quyền phiên/task, dừng writer vật lý khi chuyển giao, kiểm soát vòng lặp 10 cấp độ (trần 5 chiến lược/finding), bảo toàn tệp Owner sửa tay + Unity `.meta` + Git/Plastic/Plain được chứng minh.
4. Tuân thủ `BR-026`: 0 vi phạm mới trên mọi lát (scanner chặn cứng); trước khi nghiệm thu cải tổ toàn diện ở cuối Phase 3, **100% Legacy Baseline nợ kỹ thuật `BR-026` đã được xử lý và kiểm chứng không làm vỡ tương thích**.
5. Mọi bước đòi hỏi thao tác người thật chưa chạy (MFA, hộp thoại OS thật, điện thoại 4G thật) và mọi blocker pháp lý/kỹ thuật chưa giải quyết được ghi nhận minh bạch (`UAT_PENDING` / `BLOCKED`), tuyệt đối không thổi phồng thành `RELEASE_READY`.

---

## 10. Các Blocker thực sự còn tồn tại (Không che giấu)

1. **Chính sách tự động xoay tài khoản consumer cùng hãng (`BR-011`):** Chưa có xác nhận văn bản từ OpenAI hay Google cho phép tự động luân chuyển tài khoản consumer để tiếp tục sau khi chạm Usage Limit. Trạng thái giữ nguyên **`POLICY_BLOCKED`** mặc định; nhiệm vụ nghiên cứu phương thức hợp lệ (`BR-011`) tiếp tục mở và **không** được đánh dấu hoàn thành chỉ vì đã tắt auto-rotation.
2. **Khả năng tạo nhiều profile thực thi chạy song song từ 1 lần đăng nhập Codex (`Phương án A`):** `codex-cli 0.170.0` đã xác nhận có `accountSession/list` và `accountSession/switch`, nhưng chưa có bằng chứng thực nghiệm liệu có tạo được nhiều `CODEX_HOME` chạy đồng thời Personal + Business mà không sao chép token thô hay làm `switch` dừng loaded threads hay không. Cần 1 spike thực nghiệm an toàn ở Phase 2 (fallback sẵn sàng: Phương án B).
3. **Cách ly đa tài khoản Antigravity nhẹ hơn ~2,5 GB/distro:** Cần kiểm chứng thực nghiệm ở Phase 2 cho cờ `--app_data_dir` trên `agy.exe` Windows (quan sát được từ tiến trình `--hub`) và phương án 1 distro WSL nhiều Linux user để xác nhận mức độ cách ly D-Bus/keyring thật sự trước khi quyết định.
4. **Kiểm chứng trên thiết bị & môi trường thật (`UAT_PENDING`):** Thao tác chọn thư mục trên Windows COM thật, đăng nhập OAuth/MFA thật hai hãng và duyệt chuyển hãng trên điện thoại qua 4G/Tailscale vẫn cần xác nhận thực tế của Owner khi tới đúng mốc Phase 1B / Phase 2 / Phase 3.

---

## Gate 6–7 — Điều kiện mở Thực thi Phase 0

- Sau khi Owner phê duyệt **Master Plan bản hiệu chỉnh này và phạm vi Phase 0 (`Slice 0A → Slice 0B → Slice 0C`)**, Orchestrator sẽ:
  1. Ghi nguyên văn phê duyệt của Owner vào `docs/owner-log/2026-12.md`, cập nhật `docs/STATUS.md` (nhận khóa ghi `IN_PROGRESS` cho Phase 0, bảo toàn nguyên trạng hồ sơ `X29-A`) và `docs/plans/README.md`.
  2. Thực hiện lần lượt từng lát dọc **0A → 0B → 0C** theo đúng **Cơ chế Bootstrap Độc lập 6 bước** (Mục 7): khóa hash → tái hiện RED → sửa cô lập → kiểm chứng độc lập bằng runner & ca đối kháng → báo cáo kết quả kèm bằng chứng gốc cho Owner trước khi mở Phase 1A.
- **Tuyệt đối không mở làn thực thi vượt phạm vi Phase 0 hoặc tự mở Phase 1A trước khi Phase 0 đạt đủ Exit Gate.**
