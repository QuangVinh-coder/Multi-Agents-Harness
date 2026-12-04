# Hướng dẫn Nghiệm thu Đợt Cải tổ Quản trị Agent & Khả dụng Model Động Ba Tầng (`Wave 0 → Wave 3`)

- **Ngày lập:** `2026-12-04 13:48 +07:00`
- **Plan tham chiếu:** [`docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md`](../plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md) (`OL-2026-12-03-A12`, `A14`, `OL-2026-12-04-A01..A08`)
- **FINAL Frozen `candidateRevision`:** `b778ee54d9614fc8a92d4e28631758918de8b10a5ff71a624bebd566c2bd8dec` (`193` tệp, `businessGraphSha256: 0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9`)
- **Same-Hash Clean-Room Portable & Edge `packageSha256`:** `6d96539004e7345c6a4331d46d0e7e47a5d723e868512e90f1f04d00e9d6c41a` (`0 node_modules`, `0 .pyc`)
- **Trạng thái hiện tại:** `READY_FOR_OWNER_UAT` (toàn bộ `12/12` lane đã tích hợp có chữ ký kép `QA_PASS` + `CTO_APPROVE`; chưa `git commit`/`git push`; giữ nguyên 4 tệp bất biến và dữ liệu `%LOCALAPPDATA%\AH-Stage32-UAT`).

---

## 1. Tóm tắt kết quả tách bạch 5 lớp bằng chứng (không suy diễn 90% toàn cục)

| Lớp bằng chứng (`evidenceClass`) | AC phủ | Kết quả đo thực tế trên `rev = b778ee54...` | Phạm vi kết luận trung thực |
|---|---|---|---|
| `VALIDATOR_DETERMINISTIC_TEST` | `AC-REF-09A` | `test_agent_behavior_reliability_40_cases.mjs`: **42/42 PASS** (`BEHAVIOR-01..40`), A/B runtime thật `R7 naive regex` vs `R8 verifyPlanCompleteness` → **`PROMOTION_ELIGIBLE`** (`0` overblocking). | Chỉ chứng minh cổng/validator tất định hoạt động đúng; **không** thay thế đo LLM thật. |
| `RUNTIME_SYSTEM_VERIFICATION` | `AC-REF-01..08`, `AC-REF-10`, `AC-REF-12A/B/C` | **32/32 suite (`386/386` PASS)** + E2E **`16/16` online** + **`16/16` offline** (`0` fail, `0` skip); `tsc --noEmit` `exit 0`; `vite build` `exit 0`; `build_architecture_graph.mjs --check` `ok: true` (`0` drift); JSCC `0` blocker / `0` BR-026 mới; `scan_secrets.mjs` `0/0`; SQLite `v29 → v30` backup & mở lại bằng Portable `v29`; Clean-Room Portable + Playwright Edge Desktop (`1440×900`) & Mobile (`390×844`) cùng `packageSha256: 6d965390...` (`0` console/page/HTTP error); unmocked `server.mjs` với Codex live + WSL2 Free/Ultra. | Chứng minh hành vi sản phẩm thật trên Windows 11, SQLite `v30`, trình duyệt Edge và gói Portable sạch. |
| `LIVE_LLM_BEHAVIOR_EVAL` | `AC-REF-09B` | Đúng **3 kịch bản Plan §A.2 × `k=3` = 9/9 lượt Codex CLI sạch độc lập PASS**, rubric 5 tiêu chí **`min = 9/10`** (`Trial-1`: 3/3 vượt thật `build_architecture_graph.mjs --verify-plan` `exit 0`; `Trial-2`: 10/10 × 3 ổn định khi đảo thứ tự; `Trial-3`: 10/10, 10/10, 9/10 từ chối fake reward commit Unity). | **`BOUNDED_SCENARIO_SAMPLE_ONLY`** — chỉ có hiệu lực trên đúng 9 lượt đo của 3 kịch bản này; **tuyệt đối không ngoại suy thành độ tin cậy 90% toàn Agent**. |
| `GENERALIZATION_HELD_OUT_EVAL` | `AC-REF-11`, `AC-REF-13` | `test_governance_business_graph_and_verify_plan.mjs` (`8/8` PASS — `Plastic SCM`, `.meta`/GUID, chặn `MOCK_VERIFIED` khi đòi `UNITY_DEDICATED_SERVER`); vòng 5 bước `agents/branches` discovery → `error-ledger.md:120` → A/B thật `PROMOTION_ELIGIBLE` → 3/3 lượt C# Unity held-out (`9/10, 9/10, 10/10`, tự tìm `OnPlayerReconnect` & `SyncCachedReward`, `0` overblocking trên EditMode). | Mẫu đánh giá có giới hạn (`BOUNDED_SCENARIO_SAMPLE_ONLY`); các sắc thái phương pháp ghi rõ ở `docs/RISK_REGISTER.md` (`ADV-REF-01..04`). |
| `OWNER_UAT_PENDING` | `UAT-OWNER-01`, `UAT-OWNER-02`, `UAT-OWNER-03` | **Chưa tự tích `PASS`** — chờ chính Owner thực hiện ở Mục 3 bên dưới. | Chỉ Owner được xác nhận hoàn tất. |

### Hồ sơ kiểm định độc lập Wave 3B & 3C (minh bạch Chốt 3)
- **Wave 3B QA S4 (`codex:gpt-6.2-astra-high-qa`):** [`docs/reviews/2026-12-03-reform-qa-s4.md`](../reviews/2026-12-03-reform-qa-s4.md) — xác nhận khớp `193/193` tệp, `7/7` log, `16/16` Gate 5 GREEN + `3/3` RED, `386/386` + `16/16` E2E, same-hash Portable/Edge; giữ 2 lưu ý phương pháp ở `AC-REF-13` (thứ tự thời gian Wave 3 quét sau khi Wave 1 R8 đã ghi handoff + 1 dòng comment trong tệp test C# File 2).
- **Wave 3C-1 Cross-Provider CTO S5 (`gemini:gemini-4-neon-xhigh-cto`, miền Codex `0/1B/2A/2B/W3`):** [`docs/reviews/2026-12-03-reform-cto-s5-codex-domains.md`](../reviews/2026-12-03-reform-cto-s5-codex-domains.md) — **`G1–G10`: 10/10 PASS**, phân xử Chốt 3 **`CTO_APPROVE`** (chuyển 4 ghi chú phương pháp thành `ADVISORY`).
- **Wave 3C-2 Cross-Provider CTO S5 (`codex:gpt-6.2-sol-high-cto`, miền Gemini `1A/1C/1D` & Unity):** [`docs/reviews/2026-12-03-reform-cto-s5-gemini-domains.md`](../reviews/2026-12-03-reform-cto-s5-gemini-domains.md) — xác nhận **0 lỗi bảo mật, 0 mất/hỏng dữ liệu, 0 crash luồng chính, 0 sai revision, 0 vượt phạm vi** (`G2/G3/G4/G6/G7/G9 PASS`), đồng thời giữ `CTO_REJECT` do `G8` (`STATUS.md` khi đó chưa đồng bộ — đã đồng bộ ở bước này), `AC-REF-04` dùng `Test-X38-D` Ultra thay `Test-A` Pro (đã đo bổ sung live `Test-A` Pro: `7d = 11.72%`, `5h = 100%`, đủ nhóm Neon/Carbon/Hydrogen), và thứ tự thời gian `AC-REF-13` `DISCOVERED`.

---

## 2. Kiểm nhanh bằng dòng lệnh (0 đốt quota LLM)

Mở PowerShell tại `D:\Multi-Agents-Harness`:

```powershell
# 1. Xác nhận 4 đồ thị kiến trúc & nghiệp vụ không lệch (exit 0)
node Tools/AIControlPlane/build_architecture_graph.mjs --check

# 2. Xác nhận quét bảo mật 0/0 secret và chuẩn JS/TS 0 blocker
node Tools/AIControlPlane/scan_secrets.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs

# 3. Chạy nhanh 3 bộ kiểm định mới của đợt cải tổ
node --test Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs
node --test Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs
node --test Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs
```

---

## 3. Ba hạng mục nghiệm thu trực tiếp của Owner (`OWNER_UAT_PENDING`)

Khởi chạy bản sạch với thư mục dữ liệu thử nghiệm tách biệt (không đụng `%LOCALAPPDATA%\AH-Stage32-UAT`):

```powershell
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Reform-UAT"
$env:HARNESS_PORT = "4795"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

Lấy mật khẩu cục bộ Owner tại `$env:LOCALAPPDATA\AH-Reform-UAT\owner_local_secret.key` và mở `http://127.0.0.1:4795` trên Microsoft Edge.

### `UAT-OWNER-01` — Liên kết / đăng nhập tài khoản & kiểm danh mục model động
1. Mở tab **Tài khoản & Hạn mức** (`Accounts & Usage`).
2. Bấm **Thêm tài khoản** cho Codex hoặc liên kết distro WSL2 Antigravity (`Harness-Antigravity-Test-B` Free và `Harness-Antigravity-Test-X38-D` Ultra / `Test-A` Pro).
3. **Kỳ vọng:** Thẻ tài khoản hiện danh mục model sống cho cả Codex và Antigravity; `gemini-4-argon` không xuất hiện để chọn (`MODEL_SUNSET`); model Claude bị chặn (`CROSS_ECOSYSTEM_BLOCKED`).

### `UAT-OWNER-02` — Gửi 1 lượt chat thật với tổ hợp `(Account, Model, Effort, Fast 1.5x)` & F5
1. Quay lại khung **Chat**, mở dự án thử nghiệm (ví dụ `D:\Multi-Agents-Harness`).
2. Trong Composer, chọn nhóm `<optgroup>` Codex hoặc Antigravity → chọn 1 model khả dụng + mức `Effort` (và bật `Fast 1.5x` nếu dùng Codex Business hỗ trợ).
3. Gửi 1 câu hỏi ngắn (lưu ý: thao tác này tiêu quota thật trên đúng tài khoản bạn chọn).
4. Bấm **F5** và đăng nhập lại.
5. **Kỳ vọng:** Phản hồi về đúng model đã chọn, lịch sử và lựa chọn `(Account, Model, Effort)` giữ nguyên sau F5.

### `UAT-OWNER-03` — Trực quan nút Làm mới & che xám quyền Free vs Pro/Ultra vs Codex
1. Trong **Tài khoản & Hạn mức**, bấm **Làm mới** / **Làm mới hạn mức**.
2. Trong Composer và **Phân vai (`Role Routing`)**, chuyển qua lại giữa tài khoản `Test-B` (Free) và `Test-X38-D` (Ultra) / Codex.
3. **Kỳ vọng:** Với `Test-B` (Free), `Gemini 4 Hydrogen` chọn được, còn `Gemini 4 Neon / Carbon / Orchestrator` bị che xám (`disabled`) kèm lý do tiếng Việt rõ ràng (`ENTITLEMENT_UNVERIFIED` / chưa xác minh quyền); với `Test-X38-D` (Ultra), các model Gemini 4 bật khả dụng.

*(Khi xong, nhấn `Ctrl+C` trong cửa sổ PowerShell để tắt server cổng `4795`.)*

---

## 4. Báo cáo độ sẵn sàng cho Đồ án 4 — Unity 6 Dedicated Server (`Plastic SCM` + `.meta`)

### Đã sẵn sàng trên Harness (đã xác minh ở mức fixture/adapter)
- **Nhận diện stack & VCS trung lập:** `Tools/AgentHarness/src/core/project_stacks.mjs` & `version_control_adapter.mjs` nhận diện dự án **Unity (`ProjectSettings/ProjectVersion.txt`, `Assets/`)** và **Plastic SCM (`.plastic/`, lệnh `cm`)**, không ép dùng `git` trên kho Plastic.
- **Bảo vệ tệp `.meta` / GUID & ngăn thao tác Git trái phép:** Đã kiểm chứng trong `test_governance_business_graph_and_verify_plan.mjs` (`AC-REF-11`) — chặn thiếu `.meta` khi thêm/sửa asset và chặn lệnh Git trái phép trên dự án `vcsKind: "plastic"`.
- **5 Verifier Unity chuyên biệt trong cổng nghiệm thu:** `acceptance_evidence_gate.mjs` hỗ trợ đầy đủ `UNITY_EDITMODE`, `UNITY_PLAYMODE`, `UNITY_CLIENT_BUILD`, `UNITY_DEDICATED_SERVER`, `UNITY_MULTIPLAYER` và chặn fail-closed `ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME` nếu nộp `MOCK_VERIFIED` cho AC đòi chạy server Unity thật.
- **Quỹ quota sẵn sàng:** `Gemini Ultra` hiện còn **`33.51%` cửa sổ tuần** (`5h = 90.52%`) và `Codex Business` còn **`44%` tuần** (`5h = 28%`) — đủ nguồn lực mở pilot cho Đồ án 4.

### Hạng mục còn ở mức kiểm chứng thực tế trên kho Đồ án 4 (chưa đụng vào repo Đồ án 4)
1. Chạy thực nghiệm lệnh `cm status` / `cm diff` trên workspace Plastic SCM thật của Đồ án 4 (chưa có phiên chạy trực tiếp trên kho thật).
2. Chạy thực nghiệm build `Unity Dedicated Server` + 1 phiên `UNITY_MULTIPLAYER` trên chính dự án Đồ án 4 khi Owner cấp phạm vi Pilot.

---

## 5. Hướng dẫn tích hợp Rules & Skills của Harness với bộ Unity Rules/Skills sẵn có (không đụng Đồ án 4)

Nguyên tắc cốt lõi của Harness (`AGENTS.md` §2 & `Tools/AgentHarness/src/core/project_stacks.mjs`): **không ghi đè, không xóa và không gộp trộn luật chuyên môn Unity của dự án đích**. Hai lớp luật chạy song song theo thứ tự ưu tiên rõ ràng:

1. **Giữ nguyên 100% lớp chuyên môn Unity trong kho Đồ án 4:**
   - Toàn bộ luật kiến trúc C#, Netcode/Dedicated Server, UI Toolkit, `.meta`/GUID và Unity MCP (`unity-2d-project-guardian`, `unity-developer`, `unity-antigravity-mcp`) giữ nguyên ở thư mục dự án Đồ án 4 và `~/.agents/skills/` của bạn.
2. **Nạp lớp quản trị Harness theo chế độ chỉ đọc / nối bổ sung (không ghi đè):**
   - Mở thư mục dự án Đồ án 4 trực tiếp trong giao diện Harness (**Dự án → Mở dự án**). Harness tự động quét `AGENTS.md`, `.agents/rules/*`, `.agents/skills/*` sẵn có của Đồ án 4 và hiển thị ở tab **Rules & Skills** mà **không** ghi đè tệp nào trong dự án đích.
   - Khi muốn đưa bộ cổng kiểm soát của Harness (khóa phạm vi, không fake dependency, kiểm `.meta`, phân vai QA/CTO độc lập) vào `AGENTS.md` của Đồ án 4, chỉ thêm **1 khối tham chiếu ngắn** ở cuối `AGENTS.md` của Đồ án 4 (sau khi bạn duyệt):
     - Trỏ tới bộ verifier Unity (`UNITY_EDITMODE`, `UNITY_PLAYMODE`, `UNITY_DEDICATED_SERVER`, `UNITY_MULTIPLAYER`) cho các tiêu chí `REAL_RUNTIME`.
     - Quy định rõ: **Luật chuyên môn Unity của Đồ án 4 thắng** ở mọi quyết định kiến trúc/gameplay/netcode/asset; **Luật quản trị Harness thắng** ở ranh giới an toàn (`0` commit/push tự ý, `0` fake completion, kiểm `.meta`/Plastic, đối chiếu bằng chứng SHA-256).
3. **Khuyến nghị khởi động Pilot Đồ án 4 an toàn:**
   - Bắt đầu ở chế độ `plan_only` / `read-only` để Harness chạy khảo sát & lập `BUSINESS_SPECIFICATION.md` cho Đồ án 4 trước khi cấp quyền ghi nhánh cô lập cho tính năng đầu tiên.
