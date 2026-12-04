<!-- model: Codex gpt-6.2-sol (xhigh, service_tier=fast); account: Ctuet BUSINESS (bito148pro@gmail.com); conversation: 01a2399f-83be-7f63-9dfb-898c02043d2f; plan_sha256: ba6478928af52de3419a027806d86f26bcd8664a5d5cbf9d2885e565061f4a83; read_only_verified: true; duration_seconds: 225 -->

**`GATE_7_VERDICT: GATE_7_PASS_WITH_AMENDMENTS` — Đạt `A12-3`, xác nhận `15/15 AC`, `16/16 cặp lane WAW = 0` trong từng Wave, `26/26 tệp DEC-01` khớp 1-1 và `4/4` tệp bảo vệ khớp SHA-256; chỉ rõ 7 điểm khóa kỹ thuật cho `A12-1, 2, 4, 5, 6, 7, 8` trước khi mở Wave 0.**

| Điều kiện | Trạng thái R5 | Bằng chứng và điểm cần sửa |
|---|---|---|
| `A12-1` | Cần sửa | Bổ sung `CONTEXT_CONTINUITY.md`, `RISK_REGISTER.md`, `AGENTS.md`, `.agents/rules/*.md` vào danh sách bắt buộc của `AC-REF-01`; sửa trạng thái `R5–R9` trong Ma trận 1.4b thành `ACTIVE · FUTURE_PHASE` (xếp sau `M4.1` theo đúng `Plan MVC:19` & `OL-2026-11-28-A03`) thay vì gán nhầm `DEFERRED` theo `A01`. |
| `A12-2` | **Chặn** | Tách `AC-REF-09` thành `AC-REF-09A` (`UNIT_TEST` cho 40 ca validator) và `AC-REF-09B` (`REAL_RUNTIME` · `CLI_PROCESS_E2E` cho 9 lượt LLM `k=3`), đồng thời giữ trường `evidenceClass` trong normalizer v2 để cổng không chấp nhận gói chỉ có unit test. |
| `A12-3` | **Đạt ở cấp Plan** | Tái sử dụng trace và error ledger; `AC-REF-13` buộc ít nhất một vòng đời 5 bước, QA ngoài `authorLineage`, tình huống mới và positive control đạt `0` overblock. |
| `A12-4` | **Chặn** | Chỉ định cơ chế cấp hệ điều hành chặn ghi trước khi chạy tiến trình Gemini (`unshare -Urm` trong WSL2 tháo hoàn toàn `/mnt/c`, `/mnt/d` và mount chỉ đọc `EROFS` cho `.staging-readonly/`, fail-closed `ERR_OS_SANDBOX_UNAVAILABLE` nếu thiếu); niêm phong Bootstrap đa neo fail-closed ngay cả khi tệp `h1_governance_sealed.json` bị mất/hỏng sau H1. |
| `A12-5` | **Chặn** | Lưu lịch sử sự kiện append-only để `totalQaFails`/`attemptCount` tăng đơn điệu còn `consecutiveQaFails` tính lại từ đuôi chuỗi sự kiện (cho phép `QA_PASS` hợp lệ đặt về `0`); nêu rõ ca crash **sau SQLite `COMMIT`, trước JSON `COMMITTED`** + chạy lặp `reconcileCrossStoreLedger()` trong `AC-REF-03`. |
| `A12-6` | Cần sửa | Chỉ rõ bước preflight chỉ đọc của Orchestrator trước khi dispatch Wave 0; `AC-REF-07` kiểm cả `resume/retry`, sàn **dự kiến sau lượt** trên từng cửa sổ (`5h`, `7d`) và trạng thái `WAIT_RESOURCE` nếu `QA S4` chạm sàn mà không làm yếu `authorLineage`. |
| `A12-7` | Cần sửa | Tách quyền ghi tệp UAT Guide khỏi `W3-3C-2` (giao độc quyền cho `ORCH-00` sau khi các grant Wave 3 đóng) để giao `Allowed Files` xuyên Wave cũng bằng `∅`. |
| `A12-8` | Cần sửa | Đồng bộ câu mô tả đường găng §3.1 sang `~225 phút` cơ sở và tách riêng dòng `Quỹ dự phòng phát sinh` với dòng `Khung Owner UAT trực tiếp` trong bảng §6.2. |
