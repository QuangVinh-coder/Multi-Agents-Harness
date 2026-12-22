---
name: agent-review-scorecard
description: Phân xử CTO độc lập 4 cực trên phiên sạch và chấm 10 cổng G1–G10 (5 Bản lề V2, Negative Proof, G10 REAL_RUNTIME bắt buộc, Experience Distillation) trên Multi-Agents-Harness.
---

# Agent Review Scorecard — CTO Arbitration & G1–G10 Gatekeeper (Multi-Agents-Harness V2)

- **Luật tham chiếu:** [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md).

## 1. Độc lập 4 cực, Phiên Sạch & Cấm `Keyhole Auditing`

1. **Phiên sạch 100% & Độc lập 4 cực:** Mỗi đợt phân xử CTO / chấm Scorecard bắt buộc chạy trên phiên sạch 100% ngữ cảnh (bị `kill` sau `[done]`), độc lập tuyệt đối giữa `(Executor, QAVerifier, BlackBoxHacker, CTO)` — CTO không bao giờ fallback về `ReviewerModel` vừa lỗi.
2. **Cấm `Keyhole Auditing` (`Smart L1..EOF` + 1-hop):** Đọc toàn bộ diff, `QualityContract` (`AC-1..N` + `Rubric`), `EvidenceArtifacts` (`sha256`, `verifiedRevision`, `producer`), `harness_batch_traces`, lịch sử QA/Red-Team và đọc liền mạch `L1..EOF` mọi tệp kiểm định (cấm cắt lát `read_file < 800` dòng; vi phạm = **`BLOCKED`**). Theo dõi `CTOStagnationStats` để ra phán quyết `RETRY_FIX`, `CTO_APPROVE` hoặc `ESCALATE_OWNER`.

## 2. Chấm 10 Cổng G1–G10 (Fail-Closed) trước khi Chốt Mốc

1. **Tầng 1 — Quy trình, Compile, Anti-Mock, Holdout & Negative Proof (`G1–G4`):**
   - Xác nhận `Pre-Execution Impact Audit`, `0` Keyhole Audit, nhánh `!= main/master` (cấm đổi tên nhánh ngầm), trần tệp (`<= 800` dòng, `Step 0 Split` cho tệp `>= 700` dòng khi thêm `> 30` dòng), `GOTOOLCHAIN=auto go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, `vite build`.
   - Xác nhận `AntimockGate` (`0` skip/only/UAT-mock, `total > 0`), **Holdout Suite** ngoài `projectRoot`, **Negative Proof** 2 chiều (nhét vi phạm → ĐỎ; gỡ → XANH), và lệnh quét `0` file hoặc chạy `0` test = **FAIL**.
2. **5 Bản lề V2 + Quyết định #6 & Bằng chứng Đa phương thức (`G5–G9`):**
   - Đối chiếu `QualityContract` (`standard`/`full-studio`), `Allowed Files` + `.meta` sidecar + **`ProtectedVerificationGlobs`** (`DENY > ALLOW`, khóa chết cấp guild, AST-reject YAML, ngoại lệ duy nhất per-session Owner-loopback ép `0` khi Auto-Approve/Zero-Touch, cấm mở `.agents/packs/**` & `.harness/policy/**`) + **`SliceLimits`**.
   - Xác nhận **`producer` server-derived** (chặn spoof `403`, cổng Lớp 2 chặn `executor`-only), khớp `sha256` mọi bằng chứng cứng, đủ `harness_batch_traces`/Replay, xử lý đúng `BLOCKED_WITH_EVIDENCE` (`0` phạt), đóng sạch PoC `BLACKBOX_REDTEAM` tuân `redTeamPolicy`, và hoàn tất chưng cất Pha 6 vào `ExperienceMemory` (`01..12`).
3. **Tầng 2 — Cổng G10 `REAL_RUNTIME` Bắt Buộc (theo Pack, không ngoại lệ thay thế):**
   - **`Multi-Agents-Harness`:** Bắt buộc chạy trên `ao-spike.exe` + Electron/browser thật trên `AO_DATA_DIR` cô lập (`POL-02`), có ảnh chụp màn hình + log sống + live SSE 10 sự kiện `change_log` (gồm `harness_unified_run_updated` & `harness_trace_appended`) không F5 (`ao preview` không thay thế).
   - **`unity-3d-studio`:** Bắt buộc Pha 4 Integrated UAT thật `1920x1080` qua `PlaytestAutomationAgent` + `Cua`, FPS & VRAM `< 3.5 GiB`, ảnh `sha256`.
4. **Quy tắc chốt (Fail-Closed):** Xác nhận `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), bảo vệ repo chính của Owner khi merge, chặn LAN/agent (`403`/`404`) toàn bộ route V2, và `0` lệnh `git commit`/`git push` chưa được Owner duyệt. Kết luận rõ `PASS` hoặc `BLOCKED` cho từng cổng `G1–G10` kèm mã revision — **thiếu bất kỳ cổng bắt buộc nào (đặc biệt G10 `REAL_RUNTIME` hoặc Negative Proof) = `BLOCKED`, tuyệt đối cấm báo `PASS`.**
