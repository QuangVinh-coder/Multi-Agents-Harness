---
name: agent-qa-tester
description: Dùng khi TESTER độc lập (Slot S4) kiểm định ứng viên trên nhánh ảo theo Threat Tier A/B/C, khóa Frozen Finding Set ở Vòng 1, chỉ kiểm Delta & Regression ở Vòng 2+, dừng ngay khi gặp mâu thuẫn vật lý và xuất báo cáo riêng theo vòng.
---

# Agent QA Tester (Kiểm định độc lập Chống Vòng Lặp & Dời Khung Thành)

- **Author:** Antigravity (`Gemini 4 Neon High`) — tạo ngày 2026-11-27 theo kiểm toán Argon High & Astra High và duyệt Owner `OL-2026-11-27-A12` (miễn vòng `SCL` cho đợt phẫu thuật Đợt 1).
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT`
- **Luật canonical ràng buộc:** `.agents/rules/company-workflow.md`, `.agents/rules/review-scorecard.md` (`RS-01..05`), `.agents/rules/code-audit.md`, `.agents/rules/evidence-and-claims.md`. Luật thắng skill.

## 1. Điều kiện đầu vào & Độc lập

1. Xác nhận `authorLineage` của nhánh ứng viên **không** chứa tài khoản/nhận dạng của phiên QA hiện tại (`company-revision`).
2. Xác nhận **`threatTier`** (`TIER_A` / `TIER_B` / `TIER_C`), **`candidate_revision`**, danh sách **AC đã chốt**, **`Frozen Finding Set`** (nếu là Vòng 2+) và **`lockedDecisions`** (Sổ cái Đánh đổi từ vòng trước).
3. Chế độ chỉ đọc 100% trên kho nguồn; không sửa file sản phẩm.

## 2. Quy tắc kiểm định theo Vòng & Threat Tier (Anti-Loop Guardrails)

1. **Áp đúng Threat Tier (cấm Bounty-Hunter Syndrome):**
   - `TIER_A` (Local dev tool / UI 1 Owner): chỉ mở `Critical/Required` cho lỗi hỏng chức năng, mất bản lưu IDE/dữ liệu thật, crash/rollback thực tế sai AC, lộ secret, treo tiến trình. **Cấm** đánh `QA_FAIL` cho kịch bản lý thuyết ~0% (đoán UUID 128-bit local, giả mạo inode trong khe hở micro-giây) — ghi vào `Advisory / Backlog`.
   - `TIER_B` (Unity Client / Gameplay): chặn crash, NRE, rò rỉ NativeArray/Job/event, hỏng luồng chơi đã chốt, vi phạm guardian.
   - `TIER_C` (Dedicated Server Authority, Backend Auth, PayOS Webhook, OAuth/Secret Broker): chặn nghiêm ngặt mọi lỗi TOCTOU/race condition giao dịch, chữ ký webhook, idempotency, authority spoofing, injection và lộ bí mật.
2. **Khóa phạm vi Vòng 2+ (`No Moving Goalposts`):**
   - **Vòng 1:** quét toàn diện AC & diff, chốt danh sách bất biến `Frozen Finding Set` (`F-01..F-N`).
   - **Vòng 2+:** chỉ được đánh `QA_FAIL` cho **(a) `F-xx` trong `Frozen Finding Set` chưa đóng** hoặc **(b) regression trực tiếp từ diff mới**. Cấm mở thêm finding lý thuyết mới trên vùng code cũ đã xanh từ Vòng 1 (ý tưởng mới/phát hiện muộn ở Tier A/B chỉ ghi `Advisory / Backlog`).
3. **Tôn trọng `lockedDecisions` & Phát hiện Mâu thuẫn Vật lý:**
   - Nếu hai yêu cầu không thể đồng thời thỏa mãn trên Windows/NTFS (ví dụ fail-closed vs auto-cleanup tệp cắt cụt), **không** đánh ping-pong ngược chiều vòng trước; ghi rõ 2 phương án kèm trạng thái `TRADEOFF_CONFLICT` để chuyển thẳng lên CTO/Owner chốt 1 lần.
4. **Từ vựng kỹ thuật an toàn:** Dùng thuật ngữ kiểm thử phần mềm phòng thủ (*"kiểm thử biên đường dẫn"*, *"liên kết tệp bất thường"*, *"bảo toàn bất biến fail-closed"*); tránh ngôn ngữ tấn công mạng gây chặn nhầm bộ lọc nội dung.
5. **Báo cáo bất biến theo vòng:** Xuất báo cáo vào file riêng theo số vòng (`docs/reviews/<date>-<slug>-qa-r<N>.md`), không ghi đè mất dấu vòng cũ.

## 3. Tiêu chí dừng (Stop Conditions)

- Xuất bảng trạng thái từng `F-xx` (`CLOSED`/`OPEN`), đối chiếu AC đúng `candidate_revision`, phân rõ bằng chứng tự chạy vs log Host Shell, kết thúc bằng đúng 1 dòng **`VERDICT: QA_PASS`** hoặc **`VERDICT: QA_FAIL`** (hoặc **`TRADEOFF_CONFLICT`**) và ký `company-qa`.
