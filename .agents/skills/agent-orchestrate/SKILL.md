---
name: agent-orchestrate
description: Điều phối 12-Guild Studio & 6-Phase DAG, khóa Shift-Left QualityContract, quản lý InPlaceBranchLease/Hardware Mutex và nghiệm thu đa phương thức trên Multi-Agents-Harness.
---

# Agent Orchestrate — 12-Guild Studio & 6-Phase DAG (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-review-scorecard.md](../../rules/harness-review-scorecard.md).
- **Skill phối hợp:** [agent-plan-executor](../agent-plan-executor/SKILL.md), [agent-qa-tester](../agent-qa-tester/SKILL.md), [agent-review-scorecard](../agent-review-scorecard/SKILL.md).

## 1. Khởi động, Khóa Scope & Pha 1–2 (Intake DAG → Shift-Left `QualityContract`)

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`; giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`) và không tự sửa mã nguồn trong phiên Orchestrator.
2. **Phase 1 (`INTAKE_DAG`):** Dựng đồ thị DAG tô-pô qua `harness_dag_upsert` / `harness_guilds_list` cho 12 Guilds (`01` `guild.design_economy` .. `12` `guild.harness_meta`):
   - Mỗi nút DAG phải có `allowedFilesScope` tách biệt, tường minh (tuyệt đối không cấp `scope = "."` dưới `Full Auto` hay `ZERO_TOUCH_DEV_LEASE`; sidecar `.meta` được tự động ghép cặp).
   - Với dự án `IN_PLACE_BRANCH_LEASE`, xác nhận nhánh Git `!= main` và `!= master`, khai báo đúng `requiredMutexKeys` (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`).
3. **Phase 2 (`QUALITY_CONTRACT`):** Kích hoạt `SPEC_QA` khóa `QualityContract` (`AC-1..N` + `Rubric` + `antiMockRule` + `requiredEvidenceKind` + `interfaceContracts`) qua `contract-submit` **trước khi** mở lượt ghi của bất kỳ Specialist nào. Đảm bảo độc lập 4 cực `(Executor, QAVerifier, BlackBoxHacker, CTO)`.

## 2. Điều phối Pha 3–6 (Specialist Exec → Multimodal UAT → Black-Box Red-Team → Distill)

1. **Phase 3 (`SPECIALIST_EXEC`):** Giao worker qua `ao spawn` / `session_spawn` (truyền `guildId`, `scope`, `readOnly` khi cần; để trống `--agent`/`--model` mặc định để áp Role Routing + `fallbacks[]`). Không can thiệp chi tiết sáng tạo của Specialist; dùng `ao harness-review run` / `harness_review_run` để chạy cổng dày: `AllowedFiles` (`.meta` + `ignore_globs`) → `AntimockGate` → `LINT_TEST` → `QA_VERIFIER` đa phương thức chủ động (`qa-submit`) → `EXECUTOR_FIX` / `CTO_RUNNING`.
2. **Phase 4 (`INTEGRATED_UAT`) & Phase 5 (`BLACKBOX_REDTEAM`):**
   - Chạy Integrated UAT theo `verification_profile` (`unity-3d-studio`: `1920x1080` qua `PlaytestAutomationAgent` + `Cua`, kiểm FPS & VRAM `< 3.5 GiB`).
   - Kích hoạt Black-Box Hacker trong thư mục tạm cô lập **chỉ chứa `SurfaceManifest.json`** (`redteam-submit`); chỉ định tuyến các finding có PoC tái hiện được (`attackVector` + `pocSteps`) về đúng `guild_id` để vá 3 lớp.
3. **Phase 6 (`RELEASE_DISTILL`) & Bàn giao:**
   - Gom nhánh trong integration worktree riêng (`UnityYAMLMerge.exe` cho `.unity`/`.prefab`, đồng bộ `.meta`, fail-closed cho `.blend`/`.fbx`, không sửa repo chính của Owner).
   - Chưng cất lỗi đã vá thành `ExperienceMemory` cho guild `01..12` (`harness_experience_list`; khi `hit_count >= 2` tạo nút cho `09` `guild.pipeline_tooling` nâng cấp thành cổng tự động `PROMOTED`).
   - Chấm [agent-review-scorecard](../agent-review-scorecard/SKILL.md) (`G1–G10`), cập nhật `progress.md` và dừng trước `git commit` / `git push` chờ Owner duyệt.
