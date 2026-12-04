# Thư mục owner_review — Multi-Agents-Harness

Góc đọc dễ hiểu dành riêng cho Owner (tuân `TW-09` & `ai-skill-technical-report-simplifier`, mốc thời gian ghi rõ ngày/tháng/năm + giờ:phút).

## 1. Đang chờ bạn đọc hoặc quyết định

| File | Đọc khi bạn muốn biết |
|---|---|
| [Hướng dẫn Nghiệm thu Đợt Cải tổ Quản trị Agent & Model Động Ba Tầng (`Wave 0 → Wave 3`, `READY_FOR_OWNER_UAT`)](2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md) | **Cải tổ Quản trị & Model Động (`OL-2026-12-03-A12..A14`, `OL-2026-12-04-A01..A08`, viết 04/12/2026 13:48 +07:00):** Báo cáo tách bạch 5 lớp `evidenceClass` (không suy diễn 90% toàn cục), kết quả `32/32` suite (`386/386`) + E2E `16/16` online/offline + Same-Hash Portable/Edge (`6d965390...`) + `16/16` Gate 5 GREEN & `3/3` RED, 3 bước Owner UAT (`UAT-OWNER-01..03`), đánh giá sẵn sàng **Đồ án 4 Unity Dedicated Server (`Plastic SCM` + `.meta`)** và hướng dẫn tích hợp Rules/Skills không ghi đè. |
| [Kế hoạch Cải tổ Quản trị Hệ thống Agent & Khả dụng Model Động Ba Tầng (Duyệt 1 lần)](2026-12-03-ke-hoach-cai-to-he-thong-agent-va-model-dong.md) | **Cải tổ Quản trị & Model Động (`OL-2026-12-03-A08..A11`, viết 03/12/2026 08:25 +07:00, `GATE_7_PASS`):** Bản tóm tắt đời thường về nguyên nhân gốc khiến AI bỏ sót nghiệp vụ, cơ chế nạp model động 3 tầng không gán cứng gói Free/Pro/Ultra, lộ trình song song Wave 0 → Wave 3 (`Gemini 4 Neon` + `Codex GPT-6.2 Sol`) và 3 quyết định `DEC-01..03` chờ bạn duyệt 1 lần. |
| [Hướng dẫn nghiệm thu Chặng 3.2 (Step-by-Step)](2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md) | **Phase 3 · Chặng 3.2 (viết 02/12/2026 23:45 +07:00):** Hướng dẫn từng bước nghiệm thu quản lý đa tài khoản Antigravity WSL2 (`A1`), tách `F-24` (`STANDARD`/`WORK_CONFIDENTIAL`) vs Quota Gate, `C1-A` (`410` giữ đa provider), Watchdog tự chủ, Mobile `390×844` 4 tab + Copy URL, Global Approval Banner, Remote Hardening `v29`/TLS và `RK-032`. |
| [Hướng dẫn nghiệm thu Desktop Chặng 3.1 R4](2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-1-r4.md) | Cách đối chiếu với prototype và kiểm sáu bản sửa A22 trên máy thật. Edge, CLI thật và Portable R4 đang chờ nghiệm thu. |
| [Hướng dẫn nghiệm thu Phase 2 (Step-by-Step)](2026-12-02-huong-dan-nghiem-thu-phase-2.md) | **Phase 2 (`Account Pool, Providers & Continuity`, viết 02/12/2026 09:42 AM, `QA_PASS` R3 `242/242` + `CTO_APPROVE` `G1–G10`):** Hướng dẫn từng bước (bấm nút giao diện + kiểm API/SQLite `v27`/Clean-Room/Scanner, 0 đốt quota) để Owner nghiệm thu Global Account Pool, Model/Effort/Fast động (`N04 = FIX_VERIFIED`), 4 nhãn `ACC-09`, Compliance Gate (`POL-01..10`, `BR-011` `POLICY_BLOCKED`, chặn `BUSINESS -> PERSONAL`, khóa `F-02`) và 2 spike thực nghiệm trước khi chốt commit Phase 2 và mở Phase 3. |
| [Hướng dẫn nghiệm thu Phase 1B (Step-by-Step)](2026-12-02-huong-dan-nghiem-thu-phase-1b.md) | **Phase 1B (`Runtime Reliability`, đã nghiệm thu `OL-2026-12-02-A03` & chốt commit cục bộ `ed3e04a4`, đóng `RK-036` `FULL_ACCEPTED`):** Hướng dẫn từng bước đã hoàn tất; giữ làm tài liệu tham chiếu. |
| [Hướng dẫn nghiệm thu Phase 1A (Step-by-Step)](2026-12-02-huong-dan-nghiem-thu-phase-1a.md) | **Phase 1A (`Reform the Factory`, đã chốt commit cục bộ `07e53f9b`, `QA_PASS` delta R2 + `CTO_APPROVE`):** Hướng dẫn từng bước đã nghiệm thu; giữ Bước `3.1` nếu Owner muốn kiểm nhanh lại UI sau gói delta. |
| [Trình duyệt làn đầu X29-A](2026-12-01-x29-a-duyet-quyen-researcher-codex.md) | Quyền Researcher Codex theo preset đã qua Gate 7. Chờ duyệt phạm vi và bảng phân công. |
| [Trình duyệt hai phần sửa Harness theo X25](2026-12-01-trinh-duyet-hai-lan-phan-vai-harness.md) | Hồ sơ phạm vi hai phần đã qua Gate 7 theo X25. X28 mở rộng thành đợt đồng bộ cơ chế agent. |
| [Đợt chuẩn hóa toàn Harness bằng Codex](2026-11-28-codex-readable-harness.md) | Đã tích hợp Pha 2 theo X04. Orchestrator trực tiếp sửa luật; các agent Codex sửa và kiểm mã nguồn. |
| [2026-11-28-ket-qua-refactor-mvc-r0-r4.md](2026-11-28-ket-qua-refactor-mvc-r0-r4.md) | **Kết quả hoàn thành Refactor MVC 3 Gốc (`R0–R4`, `READY_FOR_REVIEW`, viết 28/11/2026 05:25 AM):** Báo cáo dễ hiểu cho Owner về cây 3 gốc `models/` · `views/` · `controllers/`, `views/app.js` còn `131` dòng, mở khóa self-hosting A↔B, kết quả kiểm chứng sống trên Main (`8/8` CDP, `15/15` UX API, `33/33` M3.2, `17/17` Stacks, `14/14` Scanner, `Clean-Room 100%`, `0/0` secret) và hướng dẫn thử UAT. |
| [2026-11-28-plan-harness-mvc-refactor-r0-r4.md](2026-11-28-plan-harness-mvc-refactor-r0-r4.md) | **Plan Chuẩn hóa Code/Comment & Refactor Cây 3 Gốc MVC (`R0–R4` đã thực thi xong, viết 28/11/2026 02:30 AM):** Bản kế hoạch nền tảng đã duyệt theo `OL-2026-11-28-A03`. |
| [2026-11-27-plan-harness-m4-dot2-dot3.md](2026-11-27-plan-harness-m4-dot2-dot3.md) | **Lộ trình Đợt 2 (`M4.1`) & Đợt 3 (`M4.2`) (`DRAFT`, viết 27/11/2026 10:18 PM, đã đồng bộ đường dẫn MVC 28/11/2026):** Kế hoạch Live Chat Streaming + Markdown/Stop + Lưu SQLite + `Ctrl+V`/`@file`/Diff Viewer/Rollback 1 chạm (Đợt 2) và Live Worker Log + Pending Changes + Context Meter + MCP/Custom CLI + Usage Chart + Command Approval (Đợt 3). |

## 2. Đã nghiệm thu (`DaNghiemThu/`)

| File | Đọc khi bạn muốn biết |
|---|---|
| [2026-11-27-harness-m3-3-ux.md](DaNghiemThu/2026-11-27-harness-m3-3-ux.md) | **Đã nghiệm thu (27/11/2026 11:42 PM, `OL-2026-11-27-A30`):** Đợt 1 — 8 hạng mục UX M3.3, `83/83` PASS + Clean-Room `100%`. |
| [2026-11-27-harness-m3-3.md](DaNghiemThu/2026-11-27-harness-m3-3.md) | **Đã nghiệm thu (27/11/2026 11:42 PM, `OL-2026-11-27-A30`):** Chặng M3 — Lát M3.3 (Stacks Unity/Python/Native + Chat-First UI + CDP `Ca 20b`). |
| [2026-11-27-harness-m3-2.md](DaNghiemThu/2026-11-27-harness-m3-2.md) | **Đã nghiệm thu (27/11/2026 06:18 PM, `OL-2026-11-27-A20`):** Chặng M3 — Lát M3.2 (10 module lõi + SQLite `v24` + 3 chốt chống lặp). |
| [2026-11-27-harness-m3-1.md](DaNghiemThu/2026-11-27-harness-m3-1.md) | **Đã nghiệm thu (27/11/2026 06:20 AM, `OL-2026-11-27-A12`):** Chặng M3 — Lát M3.1 (7 module nền an toàn đa máy, `73/73` PASS). |
| [2026-11-27-harness-m3-1-pha-1-gate7.md](DaNghiemThu/2026-11-27-harness-m3-1-pha-1-gate7.md) | **Đã đóng cùng M3.1 (27/11/2026 06:20 AM, `OL-2026-11-27-A12`):** Báo cáo Gate 7 cho Lát M3.1. |
| [2026-11-26-harness-m2.md](DaNghiemThu/2026-11-26-harness-m2.md) | **Đã nghiệm thu (27/11/2026 00:33 AM, `OL-2026-11-27-A03`):** Chặng M2 / M2.1 / M2.2 Windows Portable Agent Harness. |
