---
name: agent-handoff
description: Dùng khi tạo, cập nhật mỗi mốc, khôi phục sau compact/phiên mới (TW-04), hoặc đóng hồ sơ handoff trong docs/handoff/ (và BRANCH_HANDOFF.md trong nhánh ảo agents/branches/) của Harness.
---

# Agent Handoff (Quản lý Trạng thái sống & Khôi phục Ngữ cảnh)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22 theo quyết định owner `OL-2026-11-22-A01`..`OL-2026-11-22-A12`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `.agents/rules/team-workflow.md` (`TW-02..05`, `TW-09`, `TW-11`), `.agents/rules/owner-dialogue-log.md` (`OL-01..07`).

Ghi task, vai, mốc thời gian, baseline, quyết định, kết quả và bước kế tiếp vào handoff. Với Company Mode ghi các trường giao nhận của `.agents/rules/company-workflow.md`, giữ lịch sử revision/finding/chữ ký qua resume. Ticket cũ giữ mode đã chọn khi mở.

Khi thay đổi ảnh hưởng nhiều hồ sơ, đối chiếu [vai phụ trách từng loại hồ sơ](../../rules/team-workflow.md#ai-cập-nhật-hồ-sơ-trong-company-mode). Trong handoff, ghi hồ sơ cần cập nhật, vai thực hiện và bản đã được bàn giao để người giữ khóa đồng bộ cây chính.

## 1. Tạo Handoff và Nhận khóa (`TW-02`)

1. Tên file handoff trên cây chính: `docs/handoff/YYYY-MM-DD-<agent>-<slug>.md` (giữ gọn dưới ~150 dòng).
2. Trước khi tạo handoff:
   - Ghi revision và trạng thái từ VCS của workspace. Với thư mục không dùng VCS, ghi gốc vật lý và danh mục tệp thuộc phạm vi.
   - Lấy giờ máy chính xác đến giây kèm múi giờ: `Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"` (định dạng `YYYY-MM-DD HH:MM:SS +07:00`).
3. Cập nhật `docs/STATUS.md` trong cùng lượt:
   - Cập nhật mục `## Ảnh chụp trạng thái` (`**Ghi lúc:** YYYY-MM-DD HH:MM:SS +07:00`, workspace, head, số dòng pending).
   - Thêm đúng 1 dòng vào bảng `## Đang làm`:
     Ghi agent, vai, việc, liên kết đến handoff, mốc bắt đầu và trạng thái.
   - Với các nhánh ảo chạy song song trong `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>/`: chỉ `ORCHESTRATOR` giữ dòng khóa trong `docs/STATUS.md`, còn mỗi subagent ghi tiến độ vào file `BRANCH_HANDOFF.md` bên trong thư mục nhánh ảo của mình (`TW-11`).

## 2. Duy trì Handoff qua từng Mốc & Biên Milestone (Gate 1)

- Ghi đè mục `## Current state (ghi đè mỗi mốc)` và cập nhật dòng `- **Updated:** YYYY-MM-DD HH:MM:SS +07:00`:
  - Ngay sau khi xong một milestone hoặc một bước lớn;
  - Trước khi chạy lệnh dài (build, kiểm thử hoặc gọi subagent CLI);
  - Trước khi đổi hướng hoặc dừng báo `BLOCKED: plan`;
  - Cùng `docs/STATUS.md` trước khi đề nghị Owner mở thread mới tại các mốc [tách phiên Orchestrator](../../rules/team-workflow.md#tách-phiên-orchestrator) (Gate 1).
- Mục `## Quyết định (chỉ ghi thêm)` luôn trích mã `OL-YYYY-MM-DD-<chữ><NN>` đã có thật trong `docs/owner-log/YYYY-MM.md`. Tuyệt đối không trích một mã `OL-` chưa được ghi vào `docs/owner-log/`.

## 3. Khôi phục Ngữ cảnh sau Compact, Hết Usage hoặc Phiên mới (`TW-04`, `OL-2026-11-22-A18`, `A19`)

Không bao giờ làm tiếp dựa vào trí nhớ cuộc chat hay bản tóm tắt compact. Đọc theo đúng thứ tự:
1. `AGENTS.md`
2. `docs/STATUS.md` (`## Đang làm`)
3. File handoff của task mình trong `docs/handoff/` (chỉ đọc handoff của task mình)
4. File plan `ACTIVE` (hoặc `DRAFT` nếu Planner bị ngắt giữa chừng) trong `docs/plans/`
5. Grep `docs/owner-log/` (tháng hiện tại và tháng trước) theo tên file handoff/plan để đọc nguyên văn lời owner
6. Khi được giao khôi phục nhánh ảo của Orchestrator, đọc hồ sơ của nhánh được giao hoặc dùng `node .agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs recover <branchOrTaskPath>` để xác định `threadId`, trạng thái lượt và đầu ra đã có. Áp dụng [chốt hạn mức khi điều phối](../../rules/control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) trước khi nối phiên. Nhánh `INTEGRATED` hoặc `COMPLETED` đã có kết quả bàn giao.

## 4. Đóng Handoff sau khi Owner Nghiệm thu (`TW-05`, `TW-09`)

Chỉ thực hiện khi owner đã chính thức nghiệm thu (`ACCEPTED`):
1. **Bước 1 (Ghi lịch sử trước):** Thêm mốc nghiệm thu vào `docs/CONTEXT_CONTINUITY.md` (mục lịch sử chặng đã hoàn tất) và `docs/STATUS.md`.
2. **Bước 2 (Chuyển bản dễ đọc):** Chuyển bản dễ đọc của task từ `docs/owner_review/` vào `docs/owner_review/DaNghiemThu/` và cập nhật `docs/owner_review/README.md` (`TW-09` mục 6).
3. **Bước 3 (Cập nhật Plan & STATUS):** Đổi banner dòng 3 của plan trong `docs/plans/` sang `COMPLETED` (và chuyển mục trong `docs/plans/README.md`), cập nhật `docs/STATUS.md`.
4. **Bước 4 (Xóa handoff cuối cùng):** Xóa file handoff đã đóng trong `docs/handoff/` và dòng tương ứng trong `docs/STATUS.md` → `## Đang làm`. Không bao giờ xóa handoff trước khi đã ghi mốc vào `docs/CONTEXT_CONTINUITY.md`.
5. Đối chiếu liên kết, trạng thái và mã quyết định với hồ sơ đã ghi.

## Trường phục hồi theo hợp đồng hậu H1

Gắn `businessGraphSha256` và `contractRevision` vào handoff theo nguồn đã khóa. Ghi `evidenceClass` cho từng nhóm kết quả và revision của ứng viên đã kiểm. Khi nối phiên, đối chiếu lại đồ thị và hợp đồng. Nếu lệch, lấy Context Manifest hiện hành qua `--impact` rồi kiểm lại căn cứ trước khi tiếp tục dùng các kết luận cũ.
