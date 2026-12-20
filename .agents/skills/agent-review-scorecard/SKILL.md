---
name: agent-review-scorecard
description: Phân xử CTO độc lập 4 cực và chấm 10 cổng G1–G10 (bằng chứng đa phương thức sha256, Anti-Mock, Red-Team PoC, Experience Distillation) trên Multi-Agents-Harness.
---

# Agent Review Scorecard — CTO Arbitration & G1–G10 Gatekeeper (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md).

## 1. Độc lập 4 cực & Phân xử CTO Chỉ đọc

1. Xác nhận tính độc lập của bộ tứ `(Executor, QAVerifier, BlackBoxHacker, CTO)` — người chấm/phân xử khác tác giả diff và CTO tuyệt đối không dùng lại `ReviewerModel` vừa lỗi.
2. Đọc toàn bộ diff, `QualityContract` (`AC-1..N` + `Rubric`), danh sách `EvidenceArtifacts` (`sha256` + `verifiedRevision`), lịch sử vòng QA/Red-Team và `progress.md` / `task_plan.md` ở chế độ chỉ đọc; theo dõi `CTOStagnationStats` để ra phán quyết `RETRY_FIX`, `CTO_APPROVE` hoặc `ESCALATE_OWNER`.

## 2. Chấm 10 Cổng G1–G10 trước khi Chốt Mốc

1. Kiểm chứng tách bạch hai lớp:
   - **Lớp cô lập & Anti-Mock (`G2–G4`):** `GOTOOLCHAIN=auto go build ./...`, `ao-spike.exe`, `go test -count=1` (`store`, `harnessloop`, `controllers`, `daemon`, `httpd`, `mcpserver`, `review`, `skillassets`), `npx tsgo --noEmit`, `vitest`, `npx vite build`, cùng `AntimockGate` (`0` skip/focus/UAT-mock, `total > 0`).
   - **Lớp Bằng chứng Đa phương thức, Red-Team & Runtime (`G5–G10`):** Đối chiếu từng `AC-1..N`, kiểm `Allowed Files` + `.meta` sidecar + `InPlaceBranchLease` (`!= main/master`) + Hardware Mutex (`gpu:host`, `blender:host`, `unity:<root>`), xác thực `sha256` của mọi bằng chứng cứng (6-view contact sheet, 8-view Blender viewport, URP 8-frame filmstrip, audio sync ms, `1920x1080` FPS/VRAM, 16-thread `SERIALIZABLE` race), xác nhận đóng sạch PoC `BLACKBOX_REDTEAM` và hoàn tất chưng cất Pha 6 vào `ExperienceMemory` (`01..12`).
2. Xác nhận `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), bảo vệ repo chính của Owner khi merge (`UnityYAMLMerge.exe` / binary fail-closed), chặn control routes trên LAN, và `0` lệnh `git commit` / `git push` chưa được Owner duyệt.
3. Kết luận rõ `PASS` hoặc `BLOCKED` cho từng cổng `G1–G10` kèm mã revision và danh sách rủi ro tồn đọng (nếu có).
