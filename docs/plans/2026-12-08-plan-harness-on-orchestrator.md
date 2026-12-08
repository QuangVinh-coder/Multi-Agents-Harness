# Plan Tích hợp Multi-Agents-Harness trên nền Agent Orchestrator (`OL-2026-12-08-C09`)

**TRẠNG THÁI:** `ACTIVE · MILESTONE_1_GRANTED` (`2026-12-08`, Owner đã chốt qua `/grill-me` và phê duyệt phạm vi Mốc 1)
**Repo đích:** `D:\Harness-Orchestrator-Lab` (nhánh `spike/harness-integration`, upstream `3bb5062fc20b2333f6114b79158c98ac6b9982b0`, `Apache-2.0`)
**Repo nguồn tham khảo (chỉ đọc):** `D:\Multi-Agents-Harness` (bảo toàn nguyên trạng; dừng hướng port giao diện Orchestrator sang Tauri)

---

## Gate 0–1 — Kiến trúc & Quyết định đã duyệt (`OL-2026-12-08-C09`)

1. **Giữ nền Orchestrator gốc:** Electron/React, Go daemon (`ao`), Board, Chat, Settings, Usage, phiên và Git worktree.
2. **Kiến trúc Hybrid theo chặng (1 tiến trình, 1 SQLite):**
   - **Mốc 1:** Viết trực tiếp nghiệp vụ **phân vai (role)** và **Grant/phê duyệt Harness** vào Go daemon + SQLite của Orchestrator, nối thẳng vào Board/SSE gốc (không chạy Node sidecar).
   - **Mốc 2+:** Vá Antigravity theo `POL-02` (không đọc file token, không cần Developer Mode symlink trên Windows), xoay acc nâng cao, cổng `QA_PASS`/`CTO_APPROVE` SHA-256 và `BR-024`.
3. **Luồng Board & Phê duyệt Mốc 1:**
   - Task chờ duyệt hiển thị ở cột **`Needs you`** trên Board gốc kèm **badge Harness**.
   - Bấm thẻ mở panel chi tiết hiển thị **Phạm vi (scope), Vai (role), Model và Mã OL**, cùng nút **Duyệt / Từ chối**.
   - Với duyệt cấp quyền chạy **Pha 2**, chỉ mở nút **Duyệt** khi đủ thông tin Grant theo luật Harness (`scope`, `role`, `model`, `ownerOlId` dạng `OL-...`).
   - Duyệt xong hiển thị trạng thái **`Đã duyệt · Chờ chạy`** — **chỉ chuyển sang `Working` khi agent thực sự bắt đầu chạy**.
4. **An toàn `POL-02` & Windows Symlink ở Mốc 1:**
   - Tạm tắt quản lý tài khoản **Antigravity** trong Go daemon (kể cả kiểm tra/probe nền) trừ khi đặt biến môi trường `HARNESS_ENABLE_AGY_ACCOUNTS=1`, đảm bảo `os.read == 0` đối với tệp OAuth token.
   - Chỉ vá `os.Symlink` ở Mốc 1 nếu nó chặn trực tiếp luồng nghiệm thu trên Windows; Mốc 2 xử lý triệt để Windows không bật Developer Mode.
5. **Nhận diện & Chạy Mốc 1:**
   - Đổi tên/tiêu đề hiển thị sang **Multi-Agents-Harness**, kèm `NOTICE` (`Apache-2.0`).
   - Chạy bằng **1 lệnh dev** (`scripts/dev-harness.ps1`) bật Go daemon + Electron UI. Đóng gói bộ cài Windows để ở mốc sau.

---

## Gate 2–4 — Assignment Grant & Phạm vi tệp Mốc 1

| Lane / Hạng mục | Phạm vi tệp được phép sửa trong `D:\Harness-Orchestrator-Lab` | Trách nhiệm |
|---|---|---|
| **Plan & Attribution** | `NOTICE`, `docs/plans/2026-12-08-plan-harness-on-orchestrator.md`, `scripts/dev-harness.ps1` | Cập nhật Plan, ghi nguồn Apache-2.0, cung cấp 1 lệnh chạy dev |
| **Go Backend (`POL-02` + Grant)** | `backend/internal/service/agentaccounts/service.go`, `backend/internal/harnessgrant/**`, `backend/internal/httpd/**` | Tắt Antigravity probe mặc định; lưu SQLite & API/SSE cho Harness Grant + trạng thái chờ chạy |
| **Electron / React UI** | `frontend/index.html`, `frontend/src/renderer/lib/harness-grant-api.ts`, `frontend/src/renderer/components/SessionsBoard*.tsx`, `frontend/src/renderer/components/SessionInspector*` (hoặc panel chi tiết phiên tương ứng) | Nhận diện Multi-Agents-Harness, badge Harness trên thẻ `Needs you`, panel Phạm vi/Vai/Model/Mã OL + Duyệt/Từ chối + chuyển `Đã duyệt · Chờ chạy` → `Working` |

---

## Gate 5–7 — Kiểm định & Nghiệm thu Mốc 1

- **Gate 7:** Rà hợp đồng REST `/api/v1/harness/grants` & `/api/v1/sessions/{sessionId}/harness-grant*`, kiểm tra `POL-02` (`ProviderAgy` bị tắt mặc định), kiểm tra `tsgo --noEmit` + `go test`.
- **Tiêu chí nghiệm thu thực tế (`AC-M1-01..04`):**
  1. `GOTOOLCHAIN=auto go test ./internal/harnessgrant/... ./internal/service/agentaccounts/... ./internal/httpd/...` PASS và build `ao-spike.exe` sạch (`exit 0`).
  2. `tsgo --noEmit` & `vite build --config vite.renderer.config.ts` PASS (`0` lỗi).
  3. **Nghiệm thu luồng sống trên app thật:** mở từ `D:\Harness-Orchestrator-Lab`, giao task có Harness Grant → xuất hiện ở cột **`Needs you`** với badge Harness → bấm thẻ thấy đủ Phạm vi/Vai/Model/Mã OL (chặn duyệt nếu thiếu info Pha 2) → bấm **Duyệt** → hiển thị **`Đã duyệt · Chờ chạy`** → chuyển **`Working`** khi agent thực sự chạy.
  4. Bàn giao 1 lệnh mở app + bằng chứng thao tác & ảnh chụp.
