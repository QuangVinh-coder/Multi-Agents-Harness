<!-- actor: codex:gpt-6.2-astra-high-qa; read_only: true; lane4Revision: ea3a5ebe3356161729b1199fd5250e4392d846288bc184651a3fd338b0a0b072 -->

## Independent QA R2 · Wave 2 · Lane 4

**11/11 tệp khớp từng byte** giữa working tree và nhánh ảo. Tính lại SHA-256 theo thứ tự 11 tệp trong Plan cho cùng revision `ea3a5ebe3356161729b1199fd5250e4392d846288bc184651a3fd338b0a0b072` trên cả hai cây. **4/6 finding đã đóng.** F-04 còn lỗi kiểm ngày và F-05 còn thiếu phép đo bắt buộc trên trình duyệt. [Phạm vi 11 tệp](D:/Multi-Agents-Harness/docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md:256) · [Frozen Finding Set R1](D:/Multi-Agents-Harness/docs/reviews/2026-12-04-chat-ux-wave2-lane4-qa-r1.md:6)

| Finding | R2 | Bằng chứng |
|---|---|---|
| F-01 | **CLOSED** | Khi gạt công tắc, giao diện hủy GET cũ và tăng bộ đếm phiên bản. Playwright xác nhận POST trả `200 {ok:true}` thiếu `policy` hiện lỗi, công tắc giữ trạng thái tắt. Host cũng ghi nhận gạt thành công khi đang làm mới quota. [Xử lý GET](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx:179) · [Xử lý POST](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx:336) · [Ca Edge](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:617) |
| F-02 | **CLOSED** | Kiểm độc lập trong bộ nhớ cho thấy cả jitter và Watchdog ở `PAUSED_QUOTA` đều đếm `25s → 24s`. Sau 5 phút rỗi, lượt mới thiếu `startedAtUtc` bắt đầu ở `00:00`. [Điều kiện đếm](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/chat/execution_timeline.tsx:29) · [Đồng hồ và mốc bắt đầu](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/chat/execution_timeline.tsx:128) |
| F-03 | **CLOSED** | Ca Edge chuyển từ `63%` live sang `48% / 77%` stale ngay trên trang đang mở. Cả Sidebar và thẻ tài khoản hiện `Số liệu cũ lúc HH:mm`. Ảnh Portable xác nhận cả hai vị trí. [Sidebar](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/application/control_center.tsx:138) · [Thẻ tài khoản](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx:260) · [Kiểm DOM](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:834) |
| F-04 | **OPEN** | Gọi trực tiếp hai guard trên revision này với `nextCheckAtUtc: "2026-02-30T00:00:00Z"` đều trả `true`. `Date.parse` chuẩn hóa ngày không tồn tại sang tháng 3, khiến giao diện có thể đếm tới sai ngày. Hai guard đã loại chuỗi không phân tích được và `startedAtUtc` kiểu số. Reducer cũng đã xử lý đúng ba khóa `constructor`, `toString`, `__proto__`. [Hàm kiểm ngày](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/contracts/chat_events.ts:188) · [SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/contracts/chat_events.ts:279) · [History](D:/Multi-Agents-Harness/Tools/AgentHarness/frontend/src/contracts/chat_events.ts:311) |
| F-05 | **OPEN** | Đã có bằng chứng restart sau reorder/opt-in, Portable `/viewer` trả `404`, nhãn activity cụ thể, bấm rescan, live → stale, đủ viewport/theme và GUI → CLI thật. Phần còn thiếu là số dòng preview **thực sự hiển thị** sau khi bấm thu gọn. Desktop chỉ so chiều cao khung trước/sau và vị trí cuộn. Mobile chỉ kiểm preview xuất hiện. Cả hai ca vẫn có thể đạt khi preview hiển thị 4 dòng. [Desktop](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:418) · [Mobile](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs:450) |
| F-06 | **CLOSED** | Desktop gắn bộ thu `console.error`, `pageerror`, HTTP `>=400` và `requestfailed` cho trang chính và popup. Mobile giới hạn ngoại lệ `ERR_ABORTED` theo đường dẫn và thao tác. Cả hai suite đạt trên Source và Portable. [Bộ thu Desktop](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:94) · [Gắn vào popup](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:1316) · [Bộ thu Mobile](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs:106) |

### Bằng chứng host và kiểm tra độc lập

- SHA-256 báo cáo `REAL_RUNTIME` khớp `9d58753188fbcd57aa6fa62620036f0f7f815e6bdc8f4b92017cdf74f7e3c2d7`. Báo cáo ghi `mockedComponents: []`, Source và Portable đều có 0 lỗi được collector ghi nhận. Clean-Room và lượt chạy Portable dùng cùng package SHA `6b3579ca4b9f710d85a8f4c0c9e9821e30ec5d0c165d2e108a5ad7da85b479a9`, kiểm manifest sau chạy đạt, `0 node_modules`. Đã kiểm kích thước **32 PNG**, gồm 16 ảnh `1440×900` và 16 ảnh `390×844`. [Báo cáo runtime](C:/Users/Vinh/.gemini/antigravity/brain/70b0e84c-9cf6-41c5-a845-2954d8f2b00f/scratch/real_runtime_audit_report.json:3) · [Ảnh chụp](C:/Users/Vinh/.gemini/antigravity/brain/70b0e84c-9cf6-41c5-a845-2954d8f2b00f/scratch/screenshots/)
- Host Edge đạt **Desktop 2/2**, **Mobile 2/2**. `test_browser_interface.mjs` trượt Ca 20b.6 trong lượt chạy gộp vì thiếu một tin steering, sau đó đạt **11/11** khi chạy riêng. Host build Vite thành công. QA chạy lại `tsc --noEmit`, 6/6 ca contract chỉ đọc, graph **84 nút / 239 cạnh / 0 drift** và secrets **488 tệp / 0/0**. Trong 11 tệp có **0 `any` tường minh, 0 `dangerouslySetInnerHTML`**. Host JSCC ghi **131 tệp / 0 blocker / 608 BR-026 cũ / 0 mới**. Sandbox chặn tiến trình con `node --check` bằng `EPERM`; lượt quét quy tắc độc lập khi tắt riêng bước cú pháp cũng cho `131 / 0 / 608`. [Log chạy gộp](C:/Users/Vinh/.gemini/antigravity/brain/70b0e84c-9cf6-41c5-a845-2954d8f2b00f/.system_generated/tasks/task-746.log:41) · [Log chạy lại](C:/Users/Vinh/.gemini/antigravity/brain/70b0e84c-9cf6-41c5-a845-2954d8f2b00f/.system_generated/tasks/task-752.log:10)

### Trạng thái AC

| AC | Kết quả đối chiếu |
|---|---|
| AC-UXR-01 | **VERIFIED** · Hạng của cả hai hãng được kiểm sau F5 và restart. |
| AC-UXR-02 | **PARTIAL** · Opt-in bền qua restart. Lane 1 đã kiểm logic sau jitter. Báo cáo GUI zero-mock chưa ghi nhận một lần chuyển ở ngưỡng `≤10%` và Watchdog tự hồi bằng tài khoản thứ hai. |
| AC-UXR-03 | **VERIFIED** · Markdown, ca E-07 và ma trận Desktop/Mobile Dark/Light có bằng chứng. |
| AC-UXR-04 | **VERIFIED** · Mở tab thật, đọc đúng nội dung, tô sáng dòng trên Portable, chặn tệp bí mật và trả `404` cho tài liệu ngoài gói. |
| AC-UXR-05 | **PARTIAL** · Hai nút và cuộn về đầu tin đạt. Còn phép đo 2–3 dòng hiển thị ở F-05. |
| AC-UXR-06 | **PARTIAL** · GUI chạy Codex và Antigravity WSL2 thật, có pulse, timer, activity và giữ phản hồi qua F5. Dữ liệu đếm ngược sai ngày vẫn lọt qua F-04. |
| AC-UXR-07 | **PARTIAL** · Đã kiểm tiến độ, stale và payload rescan. Báo cáo live ghi `UPDATED` cho cả warm refresh và rescan, chưa ghi số lần khởi chạy `wsl.exe` hoặc `agy models` để xác nhận hành vi cache. [Bằng chứng warm/rescan](C:/Users/Vinh/.gemini/antigravity/brain/70b0e84c-9cf6-41c5-a845-2954d8f2b00f/scratch/real_runtime_audit_report.json:107) |
| AC-UXR-08 | **PARTIAL** · Portable, build, typecheck, graph và hai scanner đạt. Handoff vẫn xếp hồi quy đủ 26 REQ ở bước Pre-CTO. [Handoff](D:/Multi-Agents-Harness/docs/handoff/2026-12-04-chat-ux-streaming-viewer-and-provider-rotation.md:35) |
| AC-UXR-09 | **UAT_PENDING · OWNER-ONLY** |

Đây là lần `QA_FAIL` thứ hai liên tiếp. Theo Escalation Cap = 2, Orchestrator chuyển CTO phân xử F-04 và F-05 cùng bằng chứng trên.

VERDICT: QA_FAIL
