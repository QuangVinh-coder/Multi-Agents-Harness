---
name: agent-orchestrate
description: Điều phối V2 Unified DAG, Declarative Domain Packs, 12-Guild Studio, 5 Bản lề chống lách luật, InPlaceBranchLease/Hardware Mutex và nghiệm thu đa phương thức G10 trên Multi-Agents-Harness.
---

# Agent Orchestrate — V2 Unified DAG & 12-Guild Studio (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-review-scorecard.md](../../rules/harness-review-scorecard.md).
- **Skill phối hợp:** [agent-plan-executor](../agent-plan-executor/SKILL.md), [agent-qa-tester](../agent-qa-tester/SKILL.md), [agent-review-scorecard](../agent-review-scorecard/SKILL.md).

## 1. Khởi động, Phiên Sạch & Pha 1–2 (Unified DAG → Shift-Left `QualityContract`)

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`; chạy `git status --short --branch` xác nhận nhánh `!= main` và `!= master`; giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`) và không tự sửa mã nguồn trong phiên Orchestrator.
2. **Kỷ luật "1 Nhiệm vụ = 1 Subagent Sạch":** Ngay khi 1 worker báo `[done]` và kết quả đã chốt an toàn trên đĩa/board, **`BẮT BUỘC kill` ngay lập tức**; mọi nhiệm vụ/đợt audit/verify mới **`BẮT BUỘC add` subagent hoàn toàn mới sạch 100% ngữ cảnh** (ngoại lệ duy nhất: gọi lại tối đa 1 lần để sửa bug `verifier` vừa trả về cho chính đoạn code nó vừa viết khi chưa bị ngắt `>= 2` lần).
3. **Phase 1 (`INTAKE_DAG` — Unified DAG `preset × runMode` & Domain Packs):** Nạp Pack từ `backend/internal/packs/` + `.agents/packs/*.yaml`, dựng đồ thị DAG tô-pô qua `harness_dag_upsert` / `harness_guilds_list` cho 12 Guilds (`01..12`) với `preset` (`quick` | `standard` | `full-studio`) × `runMode` (`step` | `unattended`):
   - Mỗi nút DAG bắt buộc có `allowedFilesScope` tách biệt, tường minh (cấm tuyệt đối `scope = "."`; sidecar `.meta` tự ghép cặp).
   - Với `IN_PLACE_BRANCH_LEASE`, xác nhận nhánh `!= main/master` (cấm đổi tên nhánh ngầm) và khai báo đủ `requiredMutexKeys` (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`).
4. **Phase 2 (`QUALITY_CONTRACT`):** Với `standard`/`full-studio`, kích hoạt phiên sạch `SPEC_QA` khóa `QualityContract` (`AC-1..N`, `Rubric`, `antiMockRule`, `requiredEvidenceKind`, `interfaceContracts`) qua `contract-submit` **trước khi** mở lượt ghi Specialist (chỉ `preset=quick` dùng Grant `PHASE_2`). Bảo đảm độc lập 4 cực `(Executor, QAVerifier, BlackBoxHacker, CTO)`.

## 2. Điều phối Pha 3–6, 5 Bản lề V2 & Nghiệm thu G10 Bắt Buộc

1. **Phase 3 (`PRE_EXECUTION_IMPACT_AUDIT` → `SPECIALIST_EXEC`):**
   - Giao worker qua `ao spawn` / `session_spawn`: **bắt buộc** truyền tường minh `guildId` và `scope` cho mọi DAG worker, và **bắt buộc** truyền `readOnly` cho mọi phiên `SPEC_QA` / `QA_VERIFIER` / `RED_TEAM` / `CTO` / Audit (bỏ trống `--agent`/`--model` mặc định để áp Role Routing + `fallbacks[]`).
   - Bảo đảm `Pre-Execution Impact Audit` (`studio_impact_audit.go`, đọc trọn `L1..EOF` + 1-hop) chạy trước lượt ghi đầu tiên. Chạy cổng dày qua `harness_review_run` gồm đủ **5 Bản lề V2 + Quyết định #6**: `AllowedFiles` + `ProtectedVerificationGlobs` (`DENY > ALLOW`, khóa chết cấp guild, AST-reject YAML, cấm mở `.agents/packs/**` & `.harness/policy/**`) + `SliceLimits` → `AntimockGate` → `LINT_TEST` + Holdout ngoài `projectRoot` → `QA_VERIFIER` đa phương thức (kiểm `producer` server-derived, chặn `executor`-only ở Lớp 2) → `EXECUTOR_FIX` / `CTO_RUNNING` (hoặc lối thoát `BLOCKED_WITH_EVIDENCE` `0` phạt).
   - Theo dõi `harness_batch_traces` và dùng **Replay** trực tiếp từ đúng nút/pha lỗi khi phục hồi.
2. **Phase 4 (`INTEGRATED_UAT` — G10 Bắt buộc) & Phase 5 (`BLACKBOX_REDTEAM`):**
   - **G10 bắt buộc theo Pack (thiếu = `BLOCKED`, cấm `PASS`):** `Multi-Agents-Harness` chạy `REAL_RUNTIME` UAT E2E trên `ao-spike.exe` + Electron/browser thật (`AO_DATA_DIR` cô lập, `POL-02`, ảnh chụp + log sống + live SSE 10 sự kiện `change_log` gồm `harness_unified_run_updated` & `harness_trace_appended` không F5); `unity-3d-studio` chạy `1920x1080` qua `PlaytestAutomationAgent` + `Cua` (FPS & VRAM `< 3.5 GiB`, `sha256`).
   - Kích hoạt phiên sạch `RED_TEAM` trong thư mục tạm cô lập **chỉ chứa `SurfaceManifest.json`**, tuân thủ `redTeamPolicy` của Pack (`unity_mcp_only` vs `loopback_http`), chỉ định tuyến finding có PoC tái hiện (`attackVector` + `pocSteps`) về đúng `guild_id`.
3. **Phase 6 (`RELEASE_DISTILL`) & Bàn giao:**
   - Gom nhánh trong integration worktree riêng (`UnityYAMLMerge.exe` cho `.unity`/`.prefab`, đồng bộ `.meta`, fail-closed cho `.blend`/`.fbx`, `0` sửa repo chính của Owner) và chưng cất lỗi vào `ExperienceMemory` (`hit_count >= 2` → tạo nút `PROMOTED` sang `09` `guild.pipeline_tooling`).
   - Chấm [agent-review-scorecard](../agent-review-scorecard/SKILL.md) (`G1–G10`), cập nhật `progress.md`, đóng sạch tiến trình tạm và dừng trước `git commit` / `git push` chờ Owner duyệt.
