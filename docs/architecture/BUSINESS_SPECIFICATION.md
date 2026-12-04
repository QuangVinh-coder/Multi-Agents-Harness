# Đặc tả Nghiệp vụ Đa luồng — Multi-Agents-Harness (`BUSINESS_SPECIFICATION`)

> Nguồn sự thật nghiệp vụ duy nhất (Single Source of Truth) cho toàn bộ lịch sử quyết định của Multi-Agents-Harness (`A12-1`, Hợp đồng `v1` · `OL-2026-12-03-A08..A14`). Tệp `docs/architecture/business-graph.json` được sinh tất định từ khối `json business-requirements` bên dưới bởi `Tools/AIControlPlane/build_architecture_graph.mjs`.

## 1. Ba Workflow Chuẩn

| Workflow | Ý nghĩa trong Multi-Agents-Harness | Phạm vi kiểm chứng |
|---|---|---|
| `CURRENT` | Hành vi sản phẩm và quản trị đang vận hành thực tế trên nhánh chính, đã có bằng chứng mã nguồn và bộ kiểm thử bảo vệ chống hồi quy. | Bảo toàn nguyên vẹn (`PRESERVED_UNCHANGED`) qua kiểm hồi quy khi sửa vùng lân cận. |
| `DESTINATION` | Trạng thái đích đã được Owner phê duyệt cho các chặng tương lai hoặc kiến trúc mục tiêu dài hạn (`FUTURE_PHASE` như `R5–R9`, Chặng `3.3`, `3.4`, mở dự án Đồ án 4 Unity). | Khóa ràng buộc thiết kế (`designConstraintsToPreserve`), cấm triển khai sớm (`ERR_FUTURE_SCOPE_CREEP`) khi chưa có quyết định Owner mở mốc. |
| `TRANSITION` | Các năng lực đang triển khai trong đợt cải tổ hiện hành (`Wave 0 → Wave 3`) để chuyển đổi từ `CURRENT` sang `DESTINATION` không đứt gãy dữ liệu hay quyền bảo mật. | Bắt buộc xuất hiện trong Plan Coverage Matrix, có AC nguyên tử và `evidenceClass` trung thực. |

## 2. Sáu Chiều Trạng thái Bắt buộc cho mỗi `REQ-*`

1. **Thẩm quyền (`authorityStatus`):** `OWNER_APPROVED` hoặc `PROPOSED_UNAPPROVED`.
2. **Vòng đời (`lifecycleStatus`):** `ACTIVE`, `DEFERRED`, hoặc `SUPERSEDED` (hai trạng thái sau bắt buộc có `authorityEvidence` đối chiếu nguyên văn sổ lời Owner).
3. **Lịch thực hiện (`schedulingStatus`):** `CURRENT_PHASE` hoặc `FUTURE_PHASE`.
4. **Triển khai (`implementationStatus`):** `IMPLEMENTED`, `IN_PROGRESS`, `NOT_STARTED`, hoặc `DEPRECATED`.
5. **Tích hợp (`integrationStatus`):** `INTEGRATED`, `PARTIAL_STUB`, `UNWIRED`, hoặc `RETIRED`.
6. **Kiểm chứng (`verificationStatus`):** `VERIFIED`, `PARTIAL`, `UNVERIFIED`, hoặc `RETIRED`.

## Source Inventory

Bảng kiểm kê đầy đủ toàn bộ các nguồn nghiệp vụ, luật quản trị, kế hoạch và sổ lời Owner xuyên suốt lịch sử dự án tại thời điểm lập đặc tả:

| Đường dẫn nguồn | SHA-256 (16 ký tự) | Tiêu đề tài liệu |
|---|---|---|
| `AGENTS.md` | `ffcea602133c3986` | AGENTS.md — Hợp đồng dự án Multi-Agents-Harness |
| `docs/CONTEXT_CONTINUITY.md` | `58e4bd6dd21aa831` | CONTEXT_CONTINUITY — Hồ sơ kế thừa ngữ cảnh liên tục cho Multi-Agents-Harness |
| `docs/RISK_REGISTER.md` | `bce319c3eb8c3879` | Sổ rủi ro — Multi-Agents-Harness |
| `docs/owner-log/2026-11.md` | `1c4fc3224c54e8a8` | docs/owner-log/2026-11.md |
| `docs/owner-log/2026-12.md` | `60a5400c0af600da` | Owner dialogue log — 2026-12 |
| `docs/plans/README.md` | `344d7b82e2b58d88` | Mục lục Plan — Multi-Agents-Harness |
| `docs/plans/2026-11-26-plan-for-harness.md` | `4ec242ecdabfa963` | docs/plans/2026-11-26-plan-for-harness.md |
| `docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md` | `f0ea074cc600c967` | Quy trình công ty đa-agent phân tầng (M1.5) và ứng dụng Agent Harness (M2) |
| `docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md` | `d5eb69b415c8ca0b` | docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md |
| `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md` | `3fc5d4b30bd50805` | Plan M4 — Đợt 2 (`M4.1` Live Chat + Diff/Rollback) & Đợt 3 (`M4.2`) |
| `docs/plans/2026-11-28-codex-readable-harness.md` | `ea4ffc3c218b5eac` | Code và comment dễ đọc cho toàn bộ Harness |
| `docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md` | `4d40e3431bfa1625` | Plan Chuẩn hóa Coding/Comment & Refactor Cây 3 Gốc MVC (`R0–R4`) |
| `docs/plans/2026-12-01-plan-harness-acceptance-retest.md` | `52cffcf751b76516` | Plan kiểm thử lại các chức năng Harness |
| `docs/plans/2026-12-01-plan-harness-architecture-graph.md` | `e0a5d9ff1b82ce47` | Plan đồ thị kiến trúc hiện hành của Harness |
| `docs/plans/2026-12-01-plan-harness-reform-master-plan.md` | `a3d3cb9abdd2b4fe` | MASTER PLAN CẢI TỔ TOÀN DIỆN MULTI-AGENTS-HARNESS (HỆ THỐNG A & B) |
| `docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md` | `c2094dc2788f25dc` | Plan cập nhật phân vai và quy trình xử lý xung đột |
| `docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md` | `2984c55487dc3267` | Plan Chặng 3.1 — Hybrid Desktop và Delta SSE |
| `docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md` | `3f4b3a29ff0c100b` | Plan Phase 3 — Chặng 3.2: Đa tài khoản Antigravity (`A1`), Mobile & Hardening |
| `docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md` | `43c0ac65d823dc8d` | Kế hoạch Cải tổ Quản trị Hệ thống Agent & Khả dụng Model Động Ba Tầng |
| `.agents/rules/INDEX.md` | `62c83edddcf6fdc7` | INDEX — Mục lục luật Multi-Agents-Harness |
| `.agents/rules/code-audit.md` | `db6cccd1d1df56cf` | Code Audit Rule |
| `.agents/rules/codex-execution-contract.md` | `41c79639af5463fc` | Hợp đồng thực thi của Codex và mọi EXECUTOR |
| `.agents/rules/coding-convention.md` | `61cb7689256fc35e` | Chuẩn viết mã JavaScript của Agent Harness |
| `.agents/rules/company-workflow.md` | `f62cf8ebcd218139` | Quy trình công ty agent |
| `.agents/rules/control-plane-governance.md` | `3dd337c71ac286db` | Quản trị control-plane — ai quyết định gì |
| `.agents/rules/control-plane-security.md` | `9f44067e319406ff` | An toàn control-plane |
| `.agents/rules/documentation-cleanup.md` | `952413aa886e284b` | Bảo trì luật, skill và tài liệu Harness |
| `.agents/rules/error-ledger.md` | `c77cd9804f98e674` | Cổng trước khi báo done và sổ lỗi dùng chung |
| `.agents/rules/evidence-and-claims.md` | `46cb61c06e892f76` | Kỷ luật bằng chứng và cách phát biểu claim |
| `.agents/rules/executor-ide-safety.md` | `e6b528f3292cec10` | An toàn cho executor và orchestrator — Multi-Agents-Harness |
| `.agents/rules/owner-dialogue-log.md` | `0cbf229a551614a4` | Sổ ghi nguyên văn lời owner |
| `.agents/rules/review-scorecard.md` | `ad2d15c91a226944` | Bảng chấm review G1–G10 |
| `.agents/rules/risk-register.md` | `ee462c7abbf4db66` | Sổ rủi ro sống (RK-01..05) |
| `.agents/rules/secure-coding.md` | `c0e97c3c6b1d71ff` | Viết code an toàn (SC-01..16) |
| `.agents/rules/team-workflow.md` | `2ea08813081375fe` | Phối hợp nhiều agent — vai, khóa ghi, nhánh ảo, Gates 0–7, handoff |
| `.agents/rules/vietnamese-comment-standard.md` | `309daee676a9c85c` | Chuẩn comment tiếng Việt cho Multi-Agents-Harness (VCS-01..10) |

## 3. Đồ thị Yêu cầu Nghiệp vụ Tất định (`business-requirements`)

```json business-requirements
{
  "schemaVersion": 1,
  "contractRevision": "v1",
  "vcsKind": "git",
  "projectProfile": "multi-agents-harness",
  "workflows": {
    "CURRENT": "Hành vi sản phẩm và cổng quản trị đang chạy thực tế trên cây chính, cần bảo toàn hồi quy.",
    "DESTINATION": "Kiến trúc đích đã phê duyệt cho các chặng tương lai (R5-R9, Stage 3.3, Stage 3.4, Đồ án 4 Unity).",
    "TRANSITION": "Các yêu cầu cải tổ quản trị Agent, khả dụng model động 3 tầng và độ tin cậy đang triển khai trong Wave 0-3."
  },
  "sourceInventory": [
    { "path": "AGENTS.md", "sha256Prefix": "ffcea602133c3986", "title": "AGENTS.md — Hợp đồng dự án Multi-Agents-Harness" },
    { "path": "docs/CONTEXT_CONTINUITY.md", "sha256Prefix": "58e4bd6dd21aa831", "title": "CONTEXT_CONTINUITY — Hồ sơ kế thừa ngữ cảnh liên tục" },
    { "path": "docs/RISK_REGISTER.md", "sha256Prefix": "bce319c3eb8c3879", "title": "Sổ rủi ro — Multi-Agents-Harness" },
    { "path": "docs/owner-log/2026-11.md", "sha256Prefix": "1c4fc3224c54e8a8", "title": "docs/owner-log/2026-11.md" },
    { "path": "docs/owner-log/2026-12.md", "sha256Prefix": "60a5400c0af600da", "title": "Owner dialogue log — 2026-12" },
    { "path": "docs/plans/README.md", "sha256Prefix": "344d7b82e2b58d88", "title": "Mục lục Plan — Multi-Agents-Harness" },
    { "path": "docs/plans/2026-11-26-plan-for-harness.md", "sha256Prefix": "4ec242ecdabfa963", "title": "Plan M3.1-3.3 Harness Foundation" },
    { "path": "docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md", "sha256Prefix": "f0ea074cc600c967", "title": "Quy trình công ty đa-agent phân tầng (M1.5) và ứng dụng Agent Harness (M2)" },
    { "path": "docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md", "sha256Prefix": "d5eb69b415c8ca0b", "title": "Plan Fix Harness M3.3 UX" },
    { "path": "docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md", "sha256Prefix": "3fc5d4b30bd50805", "title": "Plan M4 — Đợt 2 (M4.1) & Đợt 3 (M4.2)" },
    { "path": "docs/plans/2026-11-28-codex-readable-harness.md", "sha256Prefix": "ea4ffc3c218b5eac", "title": "Code và comment dễ đọc cho toàn bộ Harness" },
    { "path": "docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md", "sha256Prefix": "4d40e3431bfa1625", "title": "Plan Chuẩn hóa Coding/Comment & Refactor Cây 3 Gốc MVC (R0-R4)" },
    { "path": "docs/plans/2026-12-01-plan-harness-acceptance-retest.md", "sha256Prefix": "52cffcf751b76516", "title": "Plan kiểm thử lại các chức năng Harness" },
    { "path": "docs/plans/2026-12-01-plan-harness-architecture-graph.md", "sha256Prefix": "e0a5d9ff1b82ce47", "title": "Plan đồ thị kiến trúc hiện hành của Harness" },
    { "path": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md", "sha256Prefix": "a3d3cb9abdd2b4fe", "title": "MASTER PLAN CẢI TỔ TOÀN DIỆN MULTI-AGENTS-HARNESS (HỆ THỐNG A & B)" },
    { "path": "docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md", "sha256Prefix": "c2094dc2788f25dc", "title": "Plan cập nhật phân vai và quy trình xử lý xung đột" },
    { "path": "docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md", "sha256Prefix": "2984c55487dc3267", "title": "Plan Chặng 3.1 — Hybrid Desktop và Delta SSE" },
    { "path": "docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md", "sha256Prefix": "3f4b3a29ff0c100b", "title": "Plan Phase 3 — Chặng 3.2: Đa tài khoản Antigravity (A1), Mobile & Hardening" },
    { "path": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md", "sha256Prefix": "43c0ac65d823dc8d", "title": "Kế hoạch Cải tổ Quản trị Hệ thống Agent & Khả dụng Model Động Ba Tầng" },
    { "path": ".agents/rules/INDEX.md", "sha256Prefix": "62c83edddcf6fdc7", "title": "INDEX — Mục lục luật Multi-Agents-Harness" },
    { "path": ".agents/rules/code-audit.md", "sha256Prefix": "db6cccd1d1df56cf", "title": "Code Audit Rule" },
    { "path": ".agents/rules/codex-execution-contract.md", "sha256Prefix": "41c79639af5463fc", "title": "Hợp đồng thực thi của Codex và mọi EXECUTOR" },
    { "path": ".agents/rules/coding-convention.md", "sha256Prefix": "61cb7689256fc35e", "title": "Chuẩn viết mã JavaScript của Agent Harness" },
    { "path": ".agents/rules/company-workflow.md", "sha256Prefix": "f62cf8ebcd218139", "title": "Quy trình công ty agent" },
    { "path": ".agents/rules/control-plane-governance.md", "sha256Prefix": "3dd337c71ac286db", "title": "Quản trị control-plane — ai quyết định gì" },
    { "path": ".agents/rules/control-plane-security.md", "sha256Prefix": "9f44067e319406ff", "title": "An toàn control-plane" },
    { "path": ".agents/rules/documentation-cleanup.md", "sha256Prefix": "952413aa886e284b", "title": "Bảo trì luật, skill và tài liệu Harness" },
    { "path": ".agents/rules/error-ledger.md", "sha256Prefix": "c77cd9804f98e674", "title": "Cổng trước khi báo done và sổ lỗi dùng chung" },
    { "path": ".agents/rules/evidence-and-claims.md", "sha256Prefix": "46cb61c06e892f76", "title": "Kỷ luật bằng chứng và cách phát biểu claim" },
    { "path": ".agents/rules/executor-ide-safety.md", "sha256Prefix": "e6b528f3292cec10", "title": "An toàn cho executor và orchestrator" },
    { "path": ".agents/rules/owner-dialogue-log.md", "sha256Prefix": "0cbf229a551614a4", "title": "Sổ ghi nguyên văn lời owner" },
    { "path": ".agents/rules/review-scorecard.md", "sha256Prefix": "ad2d15c91a226944", "title": "Bảng chấm review G1-G10" },
    { "path": ".agents/rules/risk-register.md", "sha256Prefix": "ee462c7abbf4db66", "title": "Sổ rủi ro sống (RK-01..05)" },
    { "path": ".agents/rules/secure-coding.md", "sha256Prefix": "c0e97c3c6b1d71ff", "title": "Viết code an toàn (SC-01..16)" },
    { "path": ".agents/rules/team-workflow.md", "sha256Prefix": "2ea08813081375fe", "title": "Phối hợp nhiều agent — vai, khóa ghi, nhánh ảo, Gates 0-7" },
    { "path": ".agents/rules/vietnamese-comment-standard.md", "sha256Prefix": "309daee676a9c85c", "title": "Chuẩn comment tiếng Việt (VCS-01..10)" }
  ],
  "requirements": [
    {
      "reqId": "REQ-GOV-01",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Thẩm quyền Company Mode, khóa ghi chính, nhánh ảo và 3 chốt chống vòng lặp",
      "summary": "Owner quyết định sản phẩm và git push; Orchestrator giữ duy nhất 1 khóa ghi cây chính; chia lane theo module/chức năng, giới hạn lý do CTO trả lại bản đã QA_PASS và chặn vượt phạm vi ghi qua assignment_grant và company_merge.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A19", "OL-2026-11-27-A21", "OL-2026-11-30-X46"],
      "planRef": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs",
        ".agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs"
      ],
      "codeRefs": [
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs",
        ".agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs"
      ],
      "evidenceRefs": ["AGENTS.md", ".agents/rules/company-workflow.md", ".agents/rules/team-workflow.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-QA-01", "REQ-QA-02"],
        "sharedContracts": ["contract-v1-company-grant"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Mọi tệp thay đổi trên nhánh ảo phải nằm trong Allowed Files đã ký grant.",
        "Không tích hợp lên cây chính khi thiếu chữ ký QA và CTO đúng revision."
      ]
    },
    {
      "reqId": "REQ-GOV-02",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Khôi phục ngữ cảnh liên tục, sổ lời Owner append-only, rà xung đột và dọn tài liệu",
      "summary": "Ghi nguyên văn chỉ đạo Owner vào docs/owner-log bằng log_owner_dialogue.mjs; rà toàn bộ mã nguồn, luật và Plan đang hiệu lực khi Owner đổi yêu cầu; hoàn tất bước dọn nội dung lỗi thời trước khi báo xong và tự học 5 bước sau mỗi sai lầm.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-30-X32", "OL-2026-11-30-X45", "OL-2026-11-30-X48", "OL-2026-11-30-X51", "OL-2026-12-02-A06"],
      "planRef": "docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/log_owner_dialogue.mjs",
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/log_owner_dialogue.mjs",
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["AGENTS.md", "docs/CONTEXT_CONTINUITY.md", ".agents/rules/documentation-cleanup.md", ".agents/rules/error-ledger.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-GOV-04"],
        "sharedContracts": ["contract-v1-owner-authority"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "docs/owner-log/*.md chỉ append-only, không sửa hoặc xóa mục lịch sử.",
        "Phát hiện xung đột nghiệp vụ phải dừng trình Owner quyết định trước khi sửa."
      ]
    },
    {
      "reqId": "REQ-GOV-03",
      "workflow": "CURRENT",
      "domain": "usage_and_watchdog",
      "title": "Chốt hạn mức trước điều phối CPG-02, chính sách model banned/sunset và không tự hạ cấp",
      "summary": "Áp dụng chốt hạn mức sàn >= 20% trên nguồn dùng chung trước mỗi lượt mở mới/nối phiên/thử lại; phủ quyết tuyệt đối model đã sunset (Argon 2026-11-30), bị cấm (Gemini 3.8 Flash, Claude trong Antigravity) và không tự hạ model hoặc effort.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-01-X31", "OL-2026-12-03-A08", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/model_policy.mjs",
        "Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs",
        "Tools/AgentHarness/src/core/usage_probes.mjs",
        ".agents/skills/agent-orchestrate/scripts/codex_turn.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/model_policy.mjs",
        "Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs",
        "Tools/AgentHarness/src/core/usage_probes.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs"
      ],
      "evidenceRefs": [".agents/rules/control-plane-governance.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-M4-14", "REQ-M4-12"],
        "sharedContracts": ["contract-v1-model-choice"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Layer 2 policy luôn phủ quyết trước Layer 3 entitlement và trước quota.",
        "Không bao giờ nới lỏng Argon sunset 2026-11-30 hay cross-ecosystem Claude trong Antigravity."
      ]
    },
    {
      "reqId": "REQ-ARCH-01",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Bộ sinh và cổng chống lệch đồ thị kiến trúc bắt buộc ở G3 và G8",
      "summary": "Sinh tất định code-graph.json, domain-graph.json, source-catalog.json và business-graph.json bao phủ cả backend ESM, frontend React/TypeScript và control plane; cổng --check khóa 0-drift bắt buộc trước G8/Pre-CTO Sync Gate.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-03-A05", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-01-plan-harness-architecture-graph.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_architecture_graph.mjs"
      ],
      "evidenceRefs": [".agents/rules/documentation-cleanup.md", ".agents/rules/review-scorecard.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-GOV-04", "REQ-GOV-05"],
        "sharedContracts": ["contract-v1-business-graph"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Giữ tương thích ngược 100% cho GRAPH-01..05 kể cả thư mục tạm tối giản không có business-graph."
      ]
    },
    {
      "reqId": "REQ-QA-01",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Độc lập kiểm định QA S4 và CTO S5 theo phiên sạch + khác hãng hoặc khác model",
      "summary": "Tác giả tuyệt đối không chấm QA hoặc CTO cho chính diff của mình qua authorLineage; theo hiệu chỉnh OL-2026-12-03-A14, độc lập được đảm bảo bằng phiên sạch cô lập kèm khác provider hoặc khác model (<provider>:<model>-<effort>-<role>), không ép người dùng cá nhân phải có nhiều tài khoản Gmail/OpenAI; TIER_C cấm waiver và TIER_A không phá hủy chỉ ghi ADVISORY.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A19", "OL-2026-12-03-A12", "OL-2026-12-03-A14"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs"
      ],
      "codeRefs": [
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs",
        "Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs"
      ],
      "evidenceRefs": [".agents/rules/review-scorecard.md", ".agents/rules/company-workflow.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-01"],
        "constrains": ["REQ-GOV-08", "REQ-GOV-10"],
        "sharedContracts": ["contract-v1-evidence-class"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "actorId độc lập dùng cấu trúc <provider>:<model>-<effort>-<role>, luôn khóa author != qa != cto và !authorLineage.includes(reviewer)."
      ]
    },
    {
      "reqId": "REQ-QA-02",
      "workflow": "CURRENT",
      "domain": "multi_session_continuity",
      "title": "Sổ vòng sửa lỗi sau QA và khóa chống lặp chiến lược",
      "summary": "Mọi finding từ QA được theo dõi theo từng lỗi trong remediation_attempt_ledger với danh sách chiến lược đã thử và kết quả kiểm chứng, ngăn lặp cùng một hướng sửa và kích hoạt phân xử CTO khi vượt ngưỡng.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A21", "OL-2026-12-01-A01"],
      "planRef": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs",
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs"
      ],
      "evidenceRefs": [".agents/rules/company-workflow.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-01"],
        "constrains": ["REQ-GOV-07"],
        "sharedContracts": ["contract-v1-company-grant"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không reset bộ đếm remediation khi đổi phiên, đổi provider hay handoff."
      ]
    },
    {
      "reqId": "REQ-REL-01",
      "workflow": "CURRENT",
      "domain": "remote_access_and_http",
      "title": "Đóng gói Windows Portable 0 node_modules, 0 bước build runtime và sạch bí mật/bytecode",
      "summary": "Bản phát hành Windows Portable chỉ gồm backend Node.js 24 ESM và frontend dist/ đã build sẵn, chạy sạch trong Clean-Room với 0 node_modules, 0 tệp __pycache__/.pyc, scan_secrets 0/0 và vượt qua Playwright Microsoft Edge thật.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-02-A18", "OL-2026-12-03-A01", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/scripts/clean_room_smoke_test.mjs",
        "Tools/AgentHarness/src/controllers/frontend_distribution.mjs",
        "Tools/AIControlPlane/scan_secrets.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/scripts/clean_room_smoke_test.mjs",
        "Tools/AgentHarness/src/controllers/frontend_distribution.mjs",
        "Tools/AIControlPlane/scan_secrets.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs",
        "Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs"
      ],
      "evidenceRefs": ["AGENTS.md", ".agents/rules/error-ledger.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-M3-FOUNDATION"],
        "constrains": ["REQ-MP-UNITY-LIVE"],
        "sharedContracts": ["contract-v1-portable-release"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Tuyệt đối không thêm runtime dependency vào gói Portable; mọi script chạy Python phải dùng -B và PYTHONDONTWRITEBYTECODE=1."
      ]
    },
    {
      "reqId": "REQ-HIST-M2",
      "workflow": "CURRENT",
      "domain": "multi_session_continuity",
      "title": "Bảo toàn lõi điều phối M2 và nguyên tắc bọc CLI chính chủ không viết lại LLM loop",
      "summary": "Harness điều phối các worker bằng cách gọi trực tiếp CLI chính chủ (codex, agy) trong quy trình công ty phân tầng, tuyệt đối không viết lại vòng suy luận LLM nội bộ và giữ tách bạch vai trò điều phối.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-26-A10", "OL-2026-11-27-A28"],
      "planRef": "docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/worker_supervisor.mjs",
        "Tools/AgentHarness/src/models/harness_engine.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/worker_supervisor.mjs",
        "Tools/AgentHarness/src/models/harness_engine.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md"],
      "relations": {
        "dependsOn": [],
        "constrains": [],
        "sharedContracts": ["contract-v1-portable-release"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Luôn gọi binary native hợp lệ với shell: false, cấm .cmd/.ps1 và cấm tự viết lại agentic inference loop."
      ]
    },
    {
      "reqId": "REQ-HIST-M3-FOUNDATION",
      "workflow": "CURRENT",
      "domain": "multi_session_continuity",
      "title": "Bảo toàn nền tảng M3.1-3.3: SQLite WAL, 3-way sync, rollback journal và Startup Doctor",
      "summary": "Duy trì lưu trữ SQLite WAL tại HARNESS_DATA_DIR/%LOCALAPPDATA%\\AH ngoài cây nguồn, đồng bộ 3 chiều, nhật ký khôi phục nguyên tử và kiểm tra môi trường Startup Doctor lúc khởi chạy.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A03", "OL-2026-11-27-A12", "OL-2026-11-27-A20"],
      "planRef": "docs/plans/2026-11-26-plan-for-harness.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/three_way_synchronization.mjs",
        "Tools/AgentHarness/src/core/rollback_journal.mjs",
        "Tools/AgentHarness/src/core/startup_doctor.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/three_way_synchronization.mjs",
        "Tools/AgentHarness/src/core/rollback_journal.mjs",
        "Tools/AgentHarness/src/core/startup_doctor.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-26-plan-for-harness.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-GOV-09"],
        "sharedContracts": ["contract-v1-portable-release"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không ghi tệp runtime, SQLite hay secret vào cây mã nguồn; mọi lệnh đọc kiểm tra DB dùng readOnly: true."
      ]
    },
    {
      "reqId": "REQ-HIST-M3-UX",
      "workflow": "CURRENT",
      "domain": "react_desktop_and_mobile_frontend",
      "title": "Bảo toàn cải tiến trải nghiệm M3.3 UX và hộp thoại chọn thư mục tiền cảnh",
      "summary": "Giữ nguyên các sửa lỗi trải nghiệm người dùng của M3.3 gồm hộp thoại chọn thư mục luôn hiện tiền cảnh có báo trạng thái chờ, không ẩn phía sau trình duyệt, và phản hồi rõ lỗi trên UI.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A20", "OL-2026-12-01-X11"],
      "planRef": "docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs",
        "Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs",
        "Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-27-plan-fix-harness-m3-3-ux.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-M3-FOUNDATION"],
        "constrains": [],
        "sharedContracts": ["contract-v1-remote-and-chat"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Tránh tạo trải nghiệm treo không phản hồi khi gọi hộp thoại hệ điều hành từ giao diện web."
      ]
    },
    {
      "reqId": "REQ-HIST-MERGE-RULES",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Hợp nhất chỉ đọc Global Core và Project-Local Rules cho đa dự án và đa VCS",
      "summary": "Harness nhận diện tự động stack và công cụ VCS khi mở dự án đích; luật chuyên môn được đọc từ chính dự án đích và hợp nhất chỉ đọc với bộ luật chung mà không ghi đè luật của dự án đích.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-27-A26", "OL-2026-11-27-A30"],
      "planRef": "docs/plans/2026-11-26-plan-for-harness.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/harness_engine.mjs",
        "Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/harness_engine.mjs",
        "Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["AGENTS.md", ".agents/rules/control-plane-governance.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-UNITY-READY"],
        "sharedContracts": ["contract-v1-unity-profile"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không ghi đè tệp luật của dự án đích; hỗ trợ đa stack Unity/Node/Python/Native."
      ]
    },
    {
      "reqId": "REQ-HIST-MVC-R0R4",
      "workflow": "CURRENT",
      "domain": "legacy_browser_mvc_views",
      "title": "Bảo toàn kiến trúc Passive MVC 3 gốc đã hoàn tất ở chặng R0-R4",
      "summary": "Duy trì phân tầng 3 gốc models/, controllers/ và views/ cùng chiều phụ thuộc nghiêm ngặt giữa máy chủ và lớp tương thích trình duyệt MVC cũ, được khóa tự động bởi bộ quét quy tắc JavaScript.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-28-A01", "OL-2026-11-28-A03"],
      "planRef": "docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/controllers/browser/workspace_controller.js",
        "Tools/AgentHarness/src/controllers/browser/chat_controller.js",
        "Tools/AgentHarness/src/views/workspace_view.js",
        "Tools/AgentHarness/src/views/panels.js",
        "Tools/AgentHarness/src/views/harness_application.js",
        "Tools/AgentHarness/src/views/format_display.js"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/controllers/browser/workspace_controller.js",
        "Tools/AgentHarness/src/controllers/browser/chat_controller.js",
        "Tools/AgentHarness/src/views/workspace_view.js",
        "Tools/AgentHarness/src/views/panels.js"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_javascript_rules_scanner.mjs"
      ],
      "evidenceRefs": [".agents/rules/coding-convention.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-HIST-MVC-R5R9"],
        "sharedContracts": ["contract-v1-mvc-boundaries"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Mã trình duyệt cấm import node:*, models/, core/; models/ cấm import views/ và controllers/."
      ]
    },
    {
      "reqId": "REQ-HIST-JSCC-BR026",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Chuẩn mã hóa JSCC, chú thích tiếng Việt VCS và 0 vi phạm BR-026 mới",
      "summary": "Mọi mã nguồn JavaScript/TypeScript mới hoặc sửa đổi phải viết đầy đủ từ tiếng Anh (0 viết tắt BR-026 mới trên baseline 608), tuân thủ chuẩn chú thích tiếng Việt VCS-01..10 và vượt qua scan_javascript_rules.mjs.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-28-X05", "OL-2026-11-28-X06", "OL-2026-11-28-X07", "OL-2026-11-28-X09", "OL-2026-11-28-X12"],
      "planRef": "docs/plans/2026-11-28-codex-readable-harness.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/scan_javascript_rules.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/scan_javascript_rules.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_javascript_rules_scanner.mjs"
      ],
      "evidenceRefs": [".agents/rules/coding-convention.md", ".agents/rules/vietnamese-comment-standard.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-MP-34"],
        "sharedContracts": ["contract-v1-mvc-boundaries"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Giữ nguyên SHA-256 tệp br026_legacy_baseline.json và duy trì 0 nợ BR-026 mới."
      ]
    },
    {
      "reqId": "REQ-HIST-X29A",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Bảo toàn chính sách Researcher chỉ đọc X29-A và hồ sơ kiểm toán bất biến",
      "summary": "Researcher thực thi chỉ đọc trước khi lập Plan và rà độc lập ở Gate 7; giữ nguyên toàn vẹn byte cho hồ sơ nghiệm thu X29-A đã đóng băng SHA-256 trong danh mục cam kết DEC-01.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-30-X51", "OL-2026-12-01-X29", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "codeRefs": [
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-01"],
        "constrains": [],
        "sharedContracts": ["contract-v1-company-grant"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không sửa hoặc xóa nhánh lịch sử lane1-x29a-researcher-policy và grant company-x29-a-researcher-policy.json."
      ]
    },
    {
      "reqId": "REQ-M4-12",
      "workflow": "CURRENT",
      "domain": "usage_and_watchdog",
      "title": "Sàn bảo vệ Orchestrator >= 20%, loại tài khoản Free khỏi auto-rotation và ngưỡng Pro <= 10%",
      "summary": "Giữ sàn dự trữ >= 20% trên nguồn dùng chung Orchestrator; tài khoản Free chỉ dùng khi chọn tay và bị loại tuyệt đối khỏi mọi vòng tự xoay; Pro dừng tự xoay ở <= 10% và giữ khóa fail-closed auto-rotation trừ khi VERIFIED_COMPLIANT.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-11-30-X06", "OL-2026-11-30-X11", "OL-2026-12-02-A31"],
      "planRef": "docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs",
        "Tools/AgentHarness/src/core/provider_compliance_gate.mjs",
        "Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs",
        "Tools/AgentHarness/src/core/provider_compliance_gate.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs",
        "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-03", "REQ-M4-18"],
        "constrains": ["REQ-M4-14"],
        "sharedContracts": ["contract-v1-model-choice"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Tài khoản Free không bao giờ lọt vào vòng auto-rotation; trạng thái quota độc lập với ModelChoice.status."
      ]
    },
    {
      "reqId": "REQ-M4-18",
      "workflow": "CURRENT",
      "domain": "provider_compliance_and_wsl",
      "title": "Phân vùng bảo mật workspace STANDARD vs WORK_CONFIDENTIAL (F-24) và cổng tuân thủ POL-01..10",
      "summary": "Cưỡng chế phân loại bảo mật workspace F-24 và các chốt POL-01..10 để ngăn rò rỉ dữ liệu công việc sang tài khoản cá nhân không tuân thủ hoặc trộn lẫn hồ sơ giữa các mức bảo mật.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-02-A31", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/provider_compliance_gate.mjs",
        "Tools/AgentHarness/src/core/codex_workspace_discovery.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/provider_compliance_gate.mjs",
        "Tools/AgentHarness/src/core/codex_workspace_discovery.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md"],
      "relations": {
        "dependsOn": [],
        "constrains": ["REQ-M4-12", "REQ-WSL-LIFE"],
        "sharedContracts": ["contract-v1-wsl-isolation"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không cho phép hạ cấp điều kiện tuân thủ WORK_CONFIDENTIAL hoặc bỏ qua cổng POL-01..10."
      ]
    },
    {
      "reqId": "REQ-CORE-CHAT",
      "workflow": "CURRENT",
      "domain": "multi_session_continuity",
      "title": "Lõi Live Chat: Delta SSE bền vững, Stop Job Object, Rewind/Edit và Rollback RK-032",
      "summary": "Bảo toàn toàn bộ luồng chat trực tiếp gồm lưu bền vững delta SSE qua tải lại trang, dừng tiến trình sạch bằng Job Object, chỉnh sửa/tua lại hội thoại, nút thu gọn phản hồi Orchestrator và khôi phục diff RK-032.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-02-A16", "OL-2026-12-02-A18"],
      "planRef": "docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/orchestration/chat_message_deltas.mjs",
        "Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs",
        "Tools/AgentHarness/src/models/workspace/diff_rollback_service.mjs",
        "Tools/AgentHarness/src/core/session_authority_manager.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/orchestration/chat_message_deltas.mjs",
        "Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs",
        "Tools/AgentHarness/src/models/workspace/diff_rollback_service.mjs",
        "Tools/AgentHarness/src/core/session_authority_manager.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs",
        "Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-M3-FOUNDATION"],
        "constrains": [],
        "sharedContracts": ["contract-v1-remote-and-chat"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Mọi migration SQLite phải bảo toàn phiên PAUSED_QUOTA và khả năng tiếp tục lượt tạm dừng."
      ]
    },
    {
      "reqId": "REQ-WSL-LIFE",
      "workflow": "CURRENT",
      "domain": "provider_compliance_and_wsl",
      "title": "Vòng đời đa tài khoản Antigravity WSL2, bảo vệ bí mật POL-02 và liên kết lại sau gỡ",
      "summary": "Cô lập nhiều tài khoản Antigravity theo distro WSL2 với identity fencing POL-03, chặn tuyệt đối đọc token OAuth POL-02 (read_calls=0), hiển thị đầy đủ Gmail trên thẻ và cho phép liên kết lại sạch sau khi gỡ hoặc xóa (OL-2026-12-03-A07).",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-03-A01", "OL-2026-12-03-A03", "OL-2026-12-03-A07"],
      "planRef": "docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs",
        "Tools/AgentHarness/src/core/profile_broker.mjs",
        "Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs",
        "Tools/AgentHarness/src/core/profile_broker.mjs",
        "Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md"],
      "relations": {
        "dependsOn": ["REQ-M4-18"],
        "constrains": ["REQ-M4-14"],
        "sharedContracts": ["contract-v1-wsl-isolation"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không fallback hồ sơ WSL2 sang Windows native; mọi lỗi quyền OSError/PermissionError ở probe phải fail-closed."
      ]
    },
    {
      "reqId": "REQ-REMOTE-V29",
      "workflow": "CURRENT",
      "domain": "remote_access_and_http",
      "title": "Truy cập web từ xa bảo mật TLS + vòng đời token, Mobile 390x844 và Global Approval Banner",
      "summary": "Bảo toàn truy cập từ xa qua LAN/Tailscale với digest token/TTL/TLS, giao diện Mobile Companion 390x844, thanh phê duyệt toàn cục Global Approval Banner và quy trình hướng dẫn nghiệm thu UAT từng bước.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IMPLEMENTED",
      "integrationStatus": "INTEGRATED",
      "verificationStatus": "VERIFIED",
      "decisionRefs": ["OL-2026-12-02-A01", "OL-2026-12-03-A01"],
      "planRef": "docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/controllers/remote_access.mjs",
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs",
        "Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/controllers/remote_access.mjs",
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs",
        "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md"],
      "relations": {
        "dependsOn": ["REQ-CORE-CHAT"],
        "constrains": [],
        "sharedContracts": ["contract-v1-remote-and-chat"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không làm vỡ điều khiển công tắc remote-web-access bất đồng bộ và giữ nguyên bảo mật token digest."
      ]
    },
    {
      "reqId": "REQ-M4-14",
      "workflow": "TRANSITION",
      "domain": "react_desktop_and_mobile_frontend",
      "title": "Khả dụng model động 3 tầng, nhóm optgroup theo hãng và đồng bộ 2 chiều theo profileId",
      "summary": "Thay thế hoàn toàn bảng quyền gói cố định bằng cơ chế đánh giá 3 tầng (Catalog CLI -> Policy Harness -> Entitlement thực tế từ agy usage command.data.groups và Codex model/list); hiển thị live models trên cả thẻ Codex và Antigravity; gom nhóm <optgroup> theo provider, đồng bộ 2 chiều Account-Model-Effort-Fast 1.5x theo profileId và che xám disabled kèm lý do trung thực.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-02-A22", "OL-2026-12-02-A23", "OL-2026-12-03-A08", "OL-2026-12-03-A10", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/provider_capability_discovery.mjs",
        "Tools/AgentHarness/src/core/usage_probes.mjs",
        "Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs",
        "Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs",
        "Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx",
        "Tools/AgentHarness/frontend/src/panels/role_routing_matrix.tsx",
        "Tools/AgentHarness/frontend/src/chat/chat_composer.tsx"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/provider_capability_discovery.mjs",
        "Tools/AgentHarness/src/core/usage_probes.mjs",
        "Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs",
        "Tools/AgentHarness/frontend/src/contracts/account_usage.ts",
        "Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx",
        "Tools/AgentHarness/frontend/src/panels/role_routing_matrix.tsx",
        "Tools/AgentHarness/frontend/src/chat/chat_composer.tsx"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/src/core/account_capability_coordinator.mjs",
        "Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_global_pool_and_playwright_ui.mjs",
        "Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-03"],
        "constrains": ["REQ-MP-33"],
        "sharedContracts": ["contract-v1-model-choice"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Cấm suy diễn quyền model từ tên gói Free/Pro/Ultra; giữ ModelChoice.status độc lập hoàn toàn với quotaStatus.",
        "Model vắng trong agy usage groups trả ENTITLEMENT_UNVERIFIED (MISSING_FROM_USAGE_QUOTA_GROUP), không kết luận quá mức UNSUPPORTED_BY_ACCOUNT."
      ]
    },
    {
      "reqId": "REQ-GOV-04",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Đặc tả nghiệp vụ 3 Workflow, kiểm ngữ nghĩa authorityEvidence và phân tích tác động đa hop",
      "summary": "Khởi tạo BUSINESS_SPECIFICATION.md kiểm kê toàn bộ nguồn lịch sử dự án, sinh business-graph.json có lessonIndex trích từ error-ledger.md, xác minh ngữ nghĩa đầy đủ mọi mục DEFERRED/SUPERSEDED và cung cấp lệnh --impact đa hop xuất Context Manifest.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A09", "OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "plannedCodeRefs": [
        "docs/architecture/BUSINESS_SPECIFICATION.md",
        "docs/architecture/business-graph.json",
        "Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_architecture_graph.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-ARCH-01", "REQ-GOV-02"],
        "constrains": ["REQ-GOV-05", "REQ-UNITY-READY"],
        "sharedContracts": ["contract-v1-business-graph"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Mọi mục DEFERRED/SUPERSEDED phải vượt qua đối chiếu OL thật, decisionKind hợp lệ, SHA-256 trích đoạn nguyên văn và khớp đối tượng/động từ xử lý."
      ]
    },
    {
      "reqId": "REQ-GOV-05",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Cổng --verify-plan 6 chốt cứng trước grant, đối chiếu ngược actualDiff và niêm phong Pre-H1",
      "summary": "Chạy đồng bộ verifyPlanCompleteness trước mọi lệnh cấp assignment grant để chặn drift đồ thị, thiếu REQ, scope creep FUTURE_PHASE, giả OL, thiếu kế hoạch hồi quy PRESERVED_UNCHANGED và gắn cờ NEEDS_SEMANTIC_GATE7_AUDIT; khóa vĩnh viễn bootstrapMode sau H1 và kiểm ngược actualDiff khi nghiệm thu.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A09", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs",
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs",
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-04", "REQ-GOV-01"],
        "constrains": ["REQ-GOV-10"],
        "sharedContracts": ["contract-v1-business-graph"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "verifyPlanCompleteness phải là hàm đồng bộ và tương thích cả chữ ký 2 tham số lẫn 3 tham số."
      ]
    },
    {
      "reqId": "REQ-GOV-06",
      "workflow": "TRANSITION",
      "domain": "multi_session_continuity",
      "title": "Artifact Collaboration Envelope trên bảng messages và kênh tranh luận tối đa 2 vòng",
      "summary": "Mở rộng trực tiếp bảng messages với envelope_version, authority_level do runtime ký, content_sha256, business_graph_sha256 và canonical_issue_id để chặn prompt injection giả mạo thẩm quyền; tách kênh COLLABORATION_DISPUTE giới hạn 2 vòng khỏi kênh sửa QA.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs",
        "Tools/AgentHarness/src/core/steering_router.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs",
        "Tools/AgentHarness/src/core/steering_router.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-01"],
        "constrains": [],
        "sharedContracts": ["contract-v1-sqlite-v30"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không tạo bảng trùng; mọi văn bản trong artifact đều là untrusted text, chỉ tin authority_level do runtime ký."
      ]
    },
    {
      "reqId": "REQ-GOV-07",
      "workflow": "TRANSITION",
      "domain": "multi_session_continuity",
      "title": "Nhật ký sự kiện 2 pha JSON-SQLite PREPARED-COMMITTED và phục hồi crash idempotent",
      "summary": "Ghi append-only qa_verdict_events và remediation_attempt_events bằng eventId và sync_intent_id qua 2 pha PREPARED -> SQLite COMMIT -> JSON COMMITTED; reconcileCrossStoreLedger hợp nhất sự kiện không mất dữ liệu, tính lại consecutiveQaFails từ đuôi chuỗi nhân quả và chặn tiêu kép rcaCheckpointId.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs",
        "Tools/AgentHarness/src/models/harness_database.mjs",
        ".agents/skills/agent-orchestrate/scripts/assignment_grant.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs",
        "Tools/AgentHarness/src/models/harness_database.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-QA-02"],
        "constrains": [],
        "sharedContracts": ["contract-v1-sqlite-v30"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Payload mâu thuẫn cùng eventId hoặc xung đột consumedByGrantId phải trả ERR_LEDGER_DIVERGENCE."
      ]
    },
    {
      "reqId": "REQ-GOV-08",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Quản trị quyết định CTO dựa trên bằng chứng và bảng decision_records",
      "summary": "Bổ sung bảng decision_records ở SQLite v30 lưu predeclared_criteria_json, provenance_summary_json, verdict_kind (APPROVE | REJECT_BOTH | ABSTAIN | ESCALATE), residual_risk và dissent_note, tái sử dụng verdicts và shadow_diffs cho đối chứng chống thiên lệch.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        ".agents/skills/agent-orchestrate/scripts/company_merge.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md", ".agents/rules/review-scorecard.md"],
      "relations": {
        "dependsOn": ["REQ-QA-01"],
        "constrains": [],
        "sharedContracts": ["contract-v1-sqlite-v30"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Tái sử dụng verdicts và shadow_diffs hiện hữu, không tạo subsystem lưu vết song song."
      ]
    },
    {
      "reqId": "REQ-GOV-09",
      "workflow": "TRANSITION",
      "domain": "multi_session_continuity",
      "title": "Nâng cấp SQLite v29-v30 có sao lưu toàn vẹn, WAIT_DEPENDENCY và atomic resume",
      "summary": "Chạy VACUUM INTO và PRAGMA integrity_check trước BEGIN IMMEDIATE khi nâng cấp SQLite v29->v30; tạo lane_dependency_edges và lane_resume_intents; recordIntegration cập nhật cạnh và sinh intent trong 1 giao dịch nguyên tử, chặn chu trình ERR_DEPENDENCY_CYCLE_DETECTED và chỉ spawn sau khi thắng CLAIM + worker_runs.RESERVED.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/integration_receipt_bridge.mjs",
        "Tools/AgentHarness/src/core/worker_supervisor.mjs",
        "Tools/AgentHarness/frontend/src/contracts/workspace_state.ts"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/models/harness_database.mjs",
        "Tools/AgentHarness/src/core/integration_receipt_bridge.mjs",
        "Tools/AgentHarness/src/core/worker_supervisor.mjs",
        "Tools/AgentHarness/frontend/src/contracts/workspace_state.ts"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/src/core/dependency_readiness_coordinator.mjs",
        "Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-M3-FOUNDATION", "REQ-GOV-01"],
        "constrains": [],
        "sharedContracts": ["contract-v1-sqlite-v30"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Giữ alias ERR_WORKFLOW_DEPENDENCY_CYCLE cho caller cũ bên cạnh mã chuẩn ERR_DEPENDENCY_CYCLE_DETECTED."
      ]
    },
    {
      "reqId": "REQ-GOV-10",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Phân lớp 5 evidenceClass trung thực, 40 ca BEHAVIOR-01..40 và báo cáo độ tin cậy không ngoại suy",
      "summary": "Gói bằng chứng schema v2 bắt buộc gắn evidenceClass cho từng AC và từ chối ERROR_EVIDENCE_CLASS_MISMATCH khi nộp sai lớp; triển khai trọn bộ 40 ca kiểm định hành vi tất định BEHAVIOR-01..40 tách riêng khỏi 9 lượt LLM k=3 (BOUNDED_SCENARIO_SAMPLE_ONLY) và báo NOT_MEASURED khi tokens_used IS NULL.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs",
        "Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs",
        "Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AIControlPlane/reliability_analytics.mjs",
        "Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-05", "REQ-QA-01"],
        "constrains": ["REQ-LEARN-PROACTIVE"],
        "sharedContracts": ["contract-v1-evidence-class"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không ép tokens_used IS NULL thành 0; không ngoại suy unit test thành phần trăm độ tin cậy toàn cục của LLM."
      ]
    },
    {
      "reqId": "REQ-LEARN-PROACTIVE",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Khám phá chủ động mẫu sai sót chưa từng biết và vòng đời 5 bước kiểm định độc lập",
      "summary": "Quét trực tiếp các bảng trace thực tế (--discover-unknown-patterns) để phát hiện bất thường và sự cố suýt xảy ra chưa có canonical_failure_pattern_id, lập chỉ mục bài học tổng quát trong business-graph.json và hoàn tất vòng đời DISCOVERED -> VERIFIED -> GENERALIZED -> HARDENED -> INDEPENDENTLY_VALIDATED_ON_NOVEL_CASE.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-12-02-A06", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AIControlPlane/reliability_analytics.mjs",
        "Tools/AgentHarness/test/test_agent_behavior_reliability_40_cases.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase2_architecture_graph.mjs"
      ],
      "evidenceRefs": [".agents/rules/error-ledger.md", "docs/architecture/contracts/2026-12-03-reform-integration-contract.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-10", "REQ-GOV-02"],
        "constrains": [],
        "sharedContracts": ["contract-v1-evidence-class"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Bước cuối cùng bắt buộc kiểm định độc lập ngoài authorLineage trên tình huống mới kèm positive control đạt 0 overblock."
      ]
    },
    {
      "reqId": "REQ-UNITY-READY",
      "workflow": "TRANSITION",
      "domain": "ai_control_plane_gates",
      "title": "Sẵn sàng đa dự án cho Đồ án 4 Unity Dedicated Server với Plastic SCM và chốt tệp .meta",
      "summary": "Hỗ trợ trung lập vcsKind='plastic' và projectProfile='unity-dedicated-server' trong business-graph.json và bộ kiểm bất biến dự án: phát hiện thiếu tệp .meta cho .cs/.prefab/.unity (ERR_UNITY_MISSING_META_FILE), chặn sử dụng .git trên kho Plastic (ERR_PLASTIC_VCS_VIOLATION) và hỗ trợ lớp verifier Unity.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "IN_PROGRESS",
      "integrationStatus": "PARTIAL_STUB",
      "verificationStatus": "PARTIAL",
      "decisionRefs": ["OL-2026-11-27-A30", "OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": "plastic",
      "projectProfile": "unity-dedicated-server",
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs",
        "Tools/AIControlPlane/acceptance_evidence_gate.mjs"
      ],
      "plannedCodeRefs": [
        "Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["AGENTS.md", "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-MERGE-RULES", "REQ-GOV-04"],
        "constrains": ["REQ-MP-UNITY-LIVE"],
        "sharedContracts": ["contract-v1-unity-profile"]
      },
      "scheduledAfter": null,
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Bất biến dự án Unity phải tách biệt khỏi kho Git của Harness để kiểm thử độc lập trên fixture held-out."
      ]
    },
    {
      "reqId": "REQ-HIST-MVC-R5R9",
      "workflow": "DESTINATION",
      "domain": "legacy_browser_mvc_views",
      "title": "Hoàn thiện chặng refactor MVC R5-R9 sau mốc M4.1",
      "summary": "Các bước refactor cấu trúc MVC R5-R9 còn lại được xếp lịch thực hiện sau khi M4.1 ổn định theo Plan MVC và quyết định OL-2026-11-28-A03; không kéo sớm vào đợt cải tổ hiện hành.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "FUTURE_PHASE",
      "implementationStatus": "NOT_STARTED",
      "integrationStatus": "UNWIRED",
      "verificationStatus": "UNVERIFIED",
      "decisionRefs": ["OL-2026-11-28-A03", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/views/workspace_view.js",
        "Tools/AgentHarness/src/views/harness_application.js"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/views/workspace_view.js",
        "Tools/AgentHarness/src/views/harness_application.js"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_javascript_rules_scanner.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-11-28-plan-harness-mvc-refactor-r0-r4.md", "docs/plans/README.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-MVC-R0R4"],
        "constrains": [],
        "sharedContracts": ["contract-v1-mvc-boundaries"]
      },
      "scheduledAfter": "M4.1",
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Giữ sạch ranh giới Passive MVC giữa models/, controllers/ và views/ để R5-R9 tiếp nối không gãy."
      ]
    },
    {
      "reqId": "REQ-MP-33",
      "workflow": "DESTINATION",
      "domain": "react_desktop_and_mobile_frontend",
      "title": "Chặng 3.3 Master Plan: Giao diện Adaptive Tracks và biểu mẫu Custom Roles đầy đủ",
      "summary": "Triển khai giao diện quản lý Adaptive Tracks và tạo vai tùy biến đầy đủ ở Chặng 3.3 sau khi hoàn tất đợt cải tổ Wave 0-3; chỉ giữ ràng buộc thiết kế ở hiện tại, cấm scope creep.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "FUTURE_PHASE",
      "implementationStatus": "NOT_STARTED",
      "integrationStatus": "UNWIRED",
      "verificationStatus": "UNVERIFIED",
      "decisionRefs": ["OL-2026-12-01-A01", "OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/frontend/src/panels/role_routing_matrix.tsx"
      ],
      "codeRefs": [
        "Tools/AgentHarness/frontend/src/panels/role_routing_matrix.tsx"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-01-plan-harness-reform-master-plan.md"],
      "relations": {
        "dependsOn": ["REQ-GOV-01", "REQ-M4-14"],
        "constrains": [],
        "sharedContracts": ["contract-v1-future-stage33"]
      },
      "scheduledAfter": "Wave-3-Reform",
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "RoleRoutingMatrix phải duy trì cấu trúc vai linh hoạt dựa trên ModelChoice theo profileId để mở rộng sang Custom Roles."
      ]
    },
    {
      "reqId": "REQ-MP-34",
      "workflow": "DESTINATION",
      "domain": "ai_control_plane_gates",
      "title": "Chặng 3.4 Master Plan: Dọn sạch toàn bộ 608 nợ cũ BR-026 về 0",
      "summary": "Thanh toán toàn bộ 608 mục nợ đặt tên viết tắt lịch sử trong br026_legacy_baseline.json về 0 ở Chặng 3.4 riêng biệt; trong đợt cải tổ hiện hành chỉ giữ 0 nợ mới và khóa bất biến tệp baseline.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "FUTURE_PHASE",
      "implementationStatus": "NOT_STARTED",
      "integrationStatus": "UNWIRED",
      "verificationStatus": "UNVERIFIED",
      "decisionRefs": ["OL-2026-12-01-A01", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md",
      "authorityEvidence": null,
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AIControlPlane/scan_javascript_rules.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/scan_javascript_rules.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_javascript_rules_scanner.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-01-plan-harness-reform-master-plan.md"],
      "relations": {
        "dependsOn": ["REQ-HIST-JSCC-BR026"],
        "constrains": [],
        "sharedContracts": ["contract-v1-mvc-boundaries"]
      },
      "scheduledAfter": "Wave-3-Reform",
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Không phát sinh thêm bất kỳ vi phạm BR-026 mới nào để Chặng 3.4 chỉ cần xử lý đúng tập 608 nợ cũ."
      ]
    },
    {
      "reqId": "REQ-MP-UNITY-LIVE",
      "workflow": "DESTINATION",
      "domain": "ai_control_plane_gates",
      "title": "Đưa dự án thực tế Đồ án 4 Unity Dedicated Server vào vận hành trên Harness",
      "summary": "Giai đoạn pilot thực tế mở dự án Đồ án 4 Unity Dedicated Server (Plastic SCM) trực tiếp trên Multi-Agents-Harness sau khi Wave 3 và Owner UAT hoàn tất.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "ACTIVE",
      "schedulingStatus": "FUTURE_PHASE",
      "implementationStatus": "NOT_STARTED",
      "integrationStatus": "UNWIRED",
      "verificationStatus": "UNVERIFIED",
      "decisionRefs": ["OL-2026-12-01-A01", "OL-2026-12-03-A11", "OL-2026-12-03-A12"],
      "planRef": "docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md",
      "authorityEvidence": null,
      "vcsKind": "plastic",
      "projectProfile": "unity-dedicated-server",
      "siblingPaths": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "codeRefs": [
        "Tools/AIControlPlane/build_architecture_graph.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md"],
      "relations": {
        "dependsOn": ["REQ-UNITY-READY", "REQ-REL-01"],
        "constrains": [],
        "sharedContracts": ["contract-v1-unity-profile"]
      },
      "scheduledAfter": "Wave-3-Reform",
      "supersededBy": null,
      "supersedingOlId": null,
      "designConstraintsToPreserve": [
        "Duy trì schema trung lập VCS Plastic SCM và chốt .meta từ ngay Wave 1A/1B."
      ]
    },
    {
      "reqId": "REQ-M4-16",
      "workflow": "CURRENT",
      "domain": "provider_compliance_and_wsl",
      "title": "Xoay tài khoản khác hãng khi hết quota (C1-A đã thay thế, giữ điều phối đa provider)",
      "summary": "Cơ chế tự động xoay sang nhà cung cấp khác khi cạn quota đã bị thay thế bởi quyết định chốt C1-A tại OL-2026-12-02-A31 (route /api/approvals/cross-provider* trả 410), nhưng giữ nguyên 100% khả năng phân vai và điều phối đa provider.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "SUPERSEDED",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "DEPRECATED",
      "integrationStatus": "RETIRED",
      "verificationStatus": "RETIRED",
      "decisionRefs": ["OL-2026-12-02-A31"],
      "planRef": "docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md",
      "authorityEvidence": {
        "olId": "OL-2026-12-02-A31",
        "decisionKind": "APPROVAL",
        "verbatimExcerpt": "Chốt C1-A, nhưng giữ nguyên khả năng phân vai và điều phối đa provider.",
        "excerptSha256": "737cf6afa96d7e2c1f3bc66108237d01445a69b8e65668ae996f912b0744ae44",
        "targetKeywords": ["C1-A", "đa provider"],
        "dispositionVerb": "Chốt"
      },
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs"
      ],
      "evidenceRefs": ["docs/owner-log/2026-12.md"],
      "relations": {
        "dependsOn": [],
        "constrains": [],
        "sharedContracts": ["contract-v1-retired-cross-provider"]
      },
      "scheduledAfter": null,
      "supersededBy": "REQ-M4-12",
      "supersedingOlId": "OL-2026-12-02-A31",
      "designConstraintsToPreserve": [
        "Giữ route cũ trả 410 và không DROP bảng SQLite lịch sử; bảo toàn đầy đủ điều phối đa provider theo vai."
      ]
    },
    {
      "reqId": "REQ-HIST-RATIO-70-30",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Tỷ lệ phân bổ cố định 70/30 cũ đã được thay thế khi phê duyệt Master Plan",
      "summary": "Quy ước chia cố định 70/30 trước đây đã bị thay thế khi Owner chính thức phê duyệt Master Plan bản hiệu chỉnh mới nhất tại OL-2026-12-01-A01, chuyển sang phân vai linh hoạt theo năng lực và hạn mức thực tế.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "SUPERSEDED",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "DEPRECATED",
      "integrationStatus": "RETIRED",
      "verificationStatus": "RETIRED",
      "decisionRefs": ["OL-2026-12-01-A01"],
      "planRef": "docs/plans/2026-12-01-plan-harness-reform-master-plan.md",
      "authorityEvidence": {
        "olId": "OL-2026-12-01-A01",
        "decisionKind": "APPROVAL",
        "verbatimExcerpt": "Tôi chính thức phê duyệt Master Plan bản hiệu chỉnh mới nhất và cấp quyền bắt đầu thực thi Phase 0, bao gồm toàn bộ Slice 0A → 0B → 0C.",
        "excerptSha256": "14435339130c6900ff30827ac05a5a9d33b00e5cff90e9f47d3db1d1df358095",
        "targetKeywords": ["Master Plan", "phê duyệt"],
        "dispositionVerb": "phê duyệt"
      },
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        "Tools/AgentHarness/src/core/model_policy.mjs"
      ],
      "codeRefs": [
        "Tools/AgentHarness/src/core/model_policy.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/owner-log/2026-12.md"],
      "relations": {
        "dependsOn": [],
        "constrains": [],
        "sharedContracts": ["contract-v1-retired-ratio"]
      },
      "scheduledAfter": null,
      "supersededBy": "REQ-GOV-03",
      "supersedingOlId": "OL-2026-12-01-A01",
      "designConstraintsToPreserve": []
    },
    {
      "reqId": "REQ-HIST-X28-ROLES",
      "workflow": "CURRENT",
      "domain": "ai_control_plane_gates",
      "title": "Định nghĩa phân vai cũ lỗi thời trước X28 đã được yêu cầu sửa TOÀN BỘ",
      "summary": "Các định nghĩa phân vai cũ đã lỗi thời trước mốc X28 được Owner yêu cầu sửa TOÀN BỘ theo mô hình phân vai Researcher, Planner, Maintainer thống nhất trong Company Mode tại OL-2026-12-01-X28.",
      "authorityStatus": "OWNER_APPROVED",
      "lifecycleStatus": "SUPERSEDED",
      "schedulingStatus": "CURRENT_PHASE",
      "implementationStatus": "DEPRECATED",
      "integrationStatus": "RETIRED",
      "verificationStatus": "RETIRED",
      "decisionRefs": ["OL-2026-12-01-X28"],
      "planRef": "docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md",
      "authorityEvidence": {
        "olId": "OL-2026-12-01-X28",
        "decisionKind": "CORRECTION",
        "verbatimExcerpt": "cái tôi cần là sửa TOÀN BỘ những cái đã cũ, đã lỗi thời theo cái mới đã bàn hôm qua",
        "excerptSha256": "3b6e048921d6982cc113f4ff0a35abe3e12f5f432dc692fb4f86b4ba33093183",
        "targetKeywords": ["sửa TOÀN BỘ", "lỗi thời"],
        "dispositionVerb": "sửa"
      },
      "vcsKind": null,
      "projectProfile": null,
      "siblingPaths": [
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "codeRefs": [
        ".agents/skills/agent-research/scripts/run_research.mjs"
      ],
      "testRefs": [
        "Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs"
      ],
      "evidenceRefs": ["docs/owner-log/2026-12.md"],
      "relations": {
        "dependsOn": [],
        "constrains": [],
        "sharedContracts": ["contract-v1-retired-roles"]
      },
      "scheduledAfter": null,
      "supersededBy": "REQ-GOV-01",
      "supersedingOlId": "OL-2026-12-01-X28",
      "designConstraintsToPreserve": [
        "Không khôi phục hướng dẫn phân vai cũ trái luật Company Mode."
      ]
    }
  ]
}
```
