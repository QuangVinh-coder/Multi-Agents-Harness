---
trigger: model_decision
description: "Ai quyết định gì, bảng model/effort chuẩn, điều phối subagent có điều kiện, ranh giới authorization theo vùng file, phân lớp skill. Đọc khi lập plan, chọn model/effort, điều phối subagent hoặc kiểm quyền ghi."
---
# Quản trị control-plane — ai quyết định gì

Luật dùng chung cho mọi agent (Claude, Codex, Antigravity/Gemini). Canonical: `.agents/rules/control-plane-governance.md`.

## CPG-01 — Phân vai, kiến trúc ngữ cảnh 3 tầng và trách nhiệm (`OL-2026-11-22-A02`..`A11`, `OL-2026-11-26-A01`..`A07`)

1. Company Mode dùng ORCHESTRATOR, PLANNER, RESEARCHER, LEAD, EXECUTOR, COMMENTER, QA_LEAD, TESTER và CTO theo `company-workflow.md`. ORCHESTRATOR điều phối. Planner sở hữu plan (kiêm hoặc tách chuyên môn BA/Architect theo tín hiệu rủi ro). QA và CTO độc lập xác nhận đúng revision. Owner quyết mục tiêu, kiến trúc, chi phí ngoài hạn mức, duyệt Bảng phân công và check-in. Direct Mode, REVIEWER và MAINTAINER tiếp tục theo CE-03/TW-01.
2. **Kiến trúc nạp ngữ cảnh 3 tầng cho mỗi thành viên (`OL-2026-11-26-A01`)**:
   - **Tầng 1 — Hiến pháp Công ty (`AGENTS.md` & luật nền):** Bắt buộc cho mọi vai (kỷ luật bằng chứng, ranh giới ghi, VCS, bảo mật không lộ secret, giao thức hộp thư có `reply-to` và `candidate_revision`).
   - **Tầng 2 — Điều lệ Vai trò (`Role Charter`):** Quy định quyết định vai đó sở hữu, điều cấm tự suy diễn, tiêu chuẩn đầu vào/đầu ra (DoR/DoD) và đường dẫn được phép chạm.
   - **Tầng 3 — Túi nghề Chuyên môn (`Domain Skill Pack`):** Gắn động theo loại dự án và tín hiệu rủi ro của task (Unity 2D/Fusion, Web/Backend, Desktop/Harness, Data Migration, AppSec, UX, Release/Ops).

## CPG-02 — Nguồn cấu hình Model/Provider duy nhất, `Auto-Orchestrate` Pha 1 & Fast 1.5x (`R-V2-05`, `R-V2-12`, `OL-2026-11-26-A22`, `A31`, `A32`)

1. **Nguồn sự thật máy đọc duy nhất (`.agents/config/model-policy.json`):**
   - Mọi thông số provider (`antigravity`, `codex`, `claude`, và `customProviderSchema` cho agent/CLI tùy chỉnh do người dùng thêm), danh sách model/effort, cờ **Codex Fast Speed 1.5x** (`auto_promo | always_on | off`, cờ `-c service_tier="fast"`, hạn khuyến mãi Business tới `2026-12-31T17:00:00Z`), `Argon Sunset Watchdog (2026-11-30T00:00:00+07:00)` và các **Role Presets** (`do-an-3-default`, `claude-codex-hybrid`, `all-codex`, `all-claude`) đều đọc từ `.agents/config/model-policy.json`. Không nhân bản số liệu model rải rác nhiều file luật.
2. **Cổng duyệt hai pha (`Auto-Orchestrate` Pha 1 chỉ đọc & Duyệt Pha 2 có ghi):**
   - **Pha 1 (Chỉ đọc):** Khi Owner giao bài toán rõ ràng, `ORCHESTRATOR` được phép tự chạy `RESEARCHER`/`PLANNER` chỉ đọc theo preset đang kích hoạt trong `model-policy.json` (tuyệt đối không sửa file sản phẩm) để lập Plan đủ Gates 0–7 rồi trình **một lần duy nhất** cùng Bảng phân công Pha 2.
   - **Pha 2 (Có ghi):** Chỉ mở khi có Plan `ACTIVE` đủ Gates 0–7, quyết định duyệt của Owner (`OL-` / `Assignment Grant`) và khóa `IN_PROGRESS`.
3. **Định tuyến động theo Live Usage & Quy tắc cố định mặc định (Preset `do-an-3-default`):**
   - Thay tỷ lệ cố định `70/30` cũ bằng **định tuyến động theo Live Usage thực** (`agy --print "/usage" --output-format json`, `codex app-server`, trạng thái hạn mức `claude`): ưu tiên dồn tải Coding (`Codex gpt-6.2-sol high`), Testing & Tech Lead/CTO phụ trợ (`gpt-6.2-astra medium` / `gpt-6.2-sol xhigh`) sang hãng còn nhiều quota dư, đồng thời giữ sàn **>= 20% quota cho `ORCHESTRATOR`** (`R-V2-14`).
   - Mặc định trong `do-an-3-default`: `RESEARCHER` dùng `Gemini 4 Neon (High)`, `CODING EXECUTOR` dùng `Codex gpt-6.2-sol (high)`, `COMMENTER` C# (`Assets/Scripts/**` only) dùng `Gemini 4 Hydrogen (High)`. Người dùng Harness có thể nạp preset khác (`claude-codex-hybrid`, `all-codex`, `all-claude`) hoặc tự cấu hình vai trò theo `customProviderSchema`.
4. **Ranh giới CẤM tuyệt đối:**
   - **Cấm tạo `.claude/agents/**`**; **cấm subagent tự đẻ subagent**; **cấm chọn model ngầm** lệch `Assignment Grant`.
   - **CẤM `Gemini 3.8 Flash`** (mọi dòng Flash/Flash-Lite), **cấm gọi model Claude qua cổng Gemini/Antigravity**, **cấm mức effort `Max` của Claude Code**, **khóa cứng `Gemini 4 Carbon` (`OWNER-LOCKED`)** trừ khi có mã `OL-` mở đích danh.
   - **Argon Sunset Watchdog:** từ `2026-11-30T00:00:00+07:00`, mọi yêu cầu `Gemini 4 Argon` tự fallback sang `Gemini 4 Neon (XHigh)`.
5. **Độc lập thẩm định (Gate 7 & Review G1–G10):**
   - Tác giả và mọi slot trong `authorLineage` không tự chấm `TESTER`/`CTO` cho chính diff; khi xảy ra failover hết slot, áp cơ chế 3 tầng (`R-V2-04` trong `team-workflow.md` TW-11) để tránh `Account Exhaustion Deadlock`.

## CPG-03 — Ranh giới authorization của một task

Mỗi task chỉ được ghi trong phạm vi owner nêu tường minh. Mặc định:

| Vùng | Quyền mặc định |
| --- | --- |
| `Assets/**`, `Packages/**`, `ProjectSettings/**` | Chỉ đọc, trừ khi task là task implementation đã duyệt qua Plan/handoff |
| `agents/branches/**` | Vùng nhánh ảo tạm thời ngoài `Assets/` và ngoài `.agents/`; subagent chỉ được ghi vào đúng nhánh `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>[-w<N>]/` được giao (`team-workflow.md` TW-11) |
| `UserSettings/**`, `Library/`, `Logs/`, `obj/`, `Temp/`, `.vs/`, `.plastic/`, `*.csproj`, `*.sln`, `*.csproj.lscache` | **Không bao giờ ghi** (generated/cache) |
| `CLAUDE.md`, `AGENTS.md`, `.claude/**`, `.agents/**`, `ignore.conf`, `Tools/AIControlPlane/**`, `Tools/AgentHarness/**` | Sửa được khi task là control-plane / harness được owner authorize |
| `CODEBASE_MAP.md`, `Project_Summary.md`, `*_GUIDE.md`, `todo.md` | Sửa được khi task về tài liệu; Executor cập nhật `CODEBASE_MAP.md` như một phần của "done" |
| `docs/plans/**`, `docs/research/**`, `docs/reviews/**`, `docs/handoff/**`, `docs/owner_review/**` | Theo mode và phạm vi của task. Company chỉ người giữ khóa ghi hồ sơ ở cây chính theo TW-02. |
| `docs/owner-log/YYYY-MM.md` | Mọi agent được phép ghi thêm (`append-only`) bất cứ lúc nào mà không cần giữ khóa (`owner-dialogue-log.md` OL-01) |

Mở rộng phạm vi im lặng là vi phạm. Phát hiện defect nằm ngoài scope: `REPORT ONLY`.

## CPG-04 — Phân lớp capability khi giải quyết một task

Thứ tự áp dụng, lớp dưới không override lớp trên:

```text
1. Authorization của task hiện tại (kèm các quyết định OL- mới nhất của owner)
2. AGENTS.md — hợp đồng dự án dùng chung
3. .agents/rules/** — luật dự án dùng chung (thư mục này)
4. .agents/skills/unity-2d-project-guardian/ — guardian project-local được bảo vệ
5. 7 skill điều phối dùng chung .agents/skills/agent-*/SKILL.md và các skill execution project-local khác
6. Skill global/user đã xác minh
7. Suy luận chung của agent
```

## CPG-05 — Skill global không phải luật dự án

Skill cài ở máy (`$HOME/.agents/skills/**` và các vị trí user-level khác) là capability tái sử dụng chung, không override quyết định của owner, `AGENTS.md`, luật trong thư mục này, guardian, hay scope của task. Mọi invariant quan trọng của dự án phải được versioned trong repository này.

## CPG-06 — Không tạo skill project-local trùng lặp

Trước khi tạo một skill project-local mới, phải kiểm tra capability đã có ở global, guardian hay `.agents/skills/` chưa. Skill project-local chỉ chính đáng khi mã hóa kiến thức/workflow đặc thù của dự án hoặc quy trình điều phối đã được owner chốt.

## CPG-07 — Guardian project-local được bảo vệ

`.agents/skills/unity-2d-project-guardian/**` là guardian được bảo vệ. **MUST NOT**: overwrite, rename, move, delete, thay bằng nội dung bên ngoài, merge im lặng, hoặc đẩy ra pool global.

## CPG-08 — Đặt luật và hồ sơ ở đâu

| Loại nội dung | Nơi đúng |
| --- | --- |
| Invariant cốt lõi phải luôn bật | `AGENTS.md` (ngắn gọn) |
| Luật chi tiết dùng chung | `.agents/rules/**` (thư mục này) |
| Bootstrap + router riêng của Claude | `CLAUDE.md` |
| Adapter path-scoped cho Claude | `.claude/rules/**` (chỉ con trỏ, không chứa luật) |
| Skill điều phối & thực thi dùng chung | `.agents/skills/**` (kèm whitelist trong `ignore.conf` và pointer mỏng trong `.claude/skills/**`) |
| Kế hoạch triển khai & Plan fix (Gates 0–7) | `docs/plans/<YYYY-MM-DD-slug>.md` + mục lục `docs/plans/README.md` |
| Báo cáo rà soát chỉ đọc của Researcher | `docs/research/<plan-slug>/<file>.md` |
| Nhánh ảo khi nhiều subagent code song song | `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>[-w<N>]/` |
| Trạng thái hiện tại (khóa ghi, việc đang làm, cần owner quyết, head/pending) | `docs/STATUS.md` — xem `team-workflow.md` TW-03 |
| Tiến độ đang dở của một task | `docs/handoff/<file>` được STATUS trỏ tới |

## CPG-09 — Chính sách hỏi owner (có giới hạn)

Trước khi hỏi owner, bắt buộc grep `docs/owner-log/` theo chủ đề (`OL-05`). Chỉ hỏi khi: (1) thông tin thiếu không giải được từ repo/doc và đoán sai sẽ đổi bản chất công việc; (2) quyết định thuộc thẩm quyền owner; hoặc (3) còn ≥ 2 cách hiểu khác nhau sau khi đã đọc trọn code/doc liên quan theo `C80`.

## CPG-10 — Tự kiểm trước khi báo done

Đọc lại chính deliverable vừa tạo để tìm lỗi logic, mâu thuẫn, giả định đã cũ theo 4 trục `TW-07` — rồi **nêu kết quả tự kiểm ra thành lời**.
