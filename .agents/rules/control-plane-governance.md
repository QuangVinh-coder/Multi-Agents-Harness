---
trigger: model_decision
description: "Ai quyết định gì, bảng model/effort chuẩn, điều phối subagent có điều kiện, ranh giới authorization theo vùng file, phân lớp skill. Đọc khi lập plan, chọn model/effort, điều phối subagent hoặc kiểm quyền ghi."
---
# Quản trị control-plane — ai quyết định gì

Luật dùng chung cho mọi agent (Claude, Codex, Antigravity/Gemini). Canonical: `.agents/rules/control-plane-governance.md`.

## CPG-01 — Phân vai, kiến trúc ngữ cảnh 3 tầng và trách nhiệm (`OL-2026-11-22-A02`..`A11`, `OL-2026-11-26-A01`..`A07`)

1. Company Mode dùng ORCHESTRATOR, PLANNER, RESEARCHER, LEAD, EXECUTOR, COMMENTER, QA_LEAD, TESTER, CTO và MAINTAINER theo `company-workflow.md`. ORCHESTRATOR điều phối. Planner sở hữu plan (kiêm hoặc tách chuyên môn BA/Architect theo tín hiệu rủi ro). QA và CTO độc lập xác nhận đúng revision. Owner quyết mục tiêu, kiến trúc, chi phí ngoài hạn mức, duyệt Bảng phân công và quyết định ghi lên kho mã nguồn. MAINTAINER thực hiện phần bảo trì được giao theo [luật bảo trì](documentation-cleanup.md#maintainer-trong-company-mode). Direct Mode và REVIEWER tiếp tục theo CE-03/TW-01.
2. **Kiến trúc nạp ngữ cảnh 3 tầng cho mỗi thành viên (`OL-2026-11-26-A01`)**:
   - **Tầng 1 — Hiến pháp Công ty (`AGENTS.md` & luật nền):** Bắt buộc cho mọi vai (kỷ luật bằng chứng, ranh giới ghi, VCS, bảo mật không lộ secret, giao thức hộp thư có `reply-to` và `candidate_revision`).
   - **Tầng 2 — Điều lệ Vai trò (`Role Charter`):** Quy định quyết định vai đó sở hữu, điều cấm tự suy diễn, tiêu chuẩn đầu vào/đầu ra (DoR/DoD) và đường dẫn được phép chạm.
   - **Tầng 3 — Túi nghề Chuyên môn (`Domain Skill Pack`):** Gắn động theo loại dự án và tín hiệu rủi ro của task (Web, Backend, Desktop, di trú dữ liệu, bảo mật, UX và vận hành phát hành).

## CPG-02 — Nguồn cấu hình Model/Provider duy nhất, `Auto-Orchestrate` Pha 1 & Fast 1.5x (`R-V2-05`, `R-V2-12`, `OL-2026-11-26-A22`, `A31`, `A32`)

1. **Nguồn sự thật máy đọc duy nhất (`.agents/config/model-policy.json`):**
   - Mọi thông số provider (`antigravity`, `codex`, `claude`, và `customProviderSchema` cho agent/CLI tùy chỉnh do người dùng thêm), danh sách model/effort, cờ **Codex Fast Speed 1.5x** (`auto_promo | always_on | off`, cờ `-c service_tier="fast"`, hạn khuyến mãi Business tới `2026-12-31T17:00:00Z`), `Argon Sunset Watchdog (2026-11-30T00:00:00+07:00)` và các **Role Presets** (`harness-default`, `claude-codex-hybrid`, `all-codex`, `all-claude`) đều đọc từ `.agents/config/model-policy.json`. Không nhân bản số liệu model rải rác nhiều file luật.
2. **Cổng duyệt hai pha (`Auto-Orchestrate` Pha 1 chỉ đọc & Duyệt Pha 2 có ghi):**
   - **Pha 1 chỉ đọc.** Áp dụng [quyền giao việc Pha 1 trong luật Company](company-workflow.md#hai-pha-gọi-phiên-auto-orchestrate-pha-1--cổng-duyệt-pha-2--r-v2-05).
   - **Pha 2 (Có ghi):** Chỉ mở khi có Plan `ACTIVE` đủ Gates 0–7, quyết định duyệt của Owner (`OL-` / `Assignment Grant`) và khóa `IN_PROGRESS`.
3. **Định tuyến động theo Live Usage & Quy tắc cố định mặc định (Preset `harness-default`):**
   - Khi định tuyến theo Live Usage, so các cửa sổ hạn mức đang áp dụng của những lựa chọn đủ điều kiện trong phân công đã duyệt. Áp dụng [chốt hạn mức khi điều phối](#chốt-hạn-mức-khi-điều-phối) cho cả định tuyến theo hạn mức và lượt đã được gán sẵn.
   - Tra phân công từng vai trong preset đang dùng từ [model-policy.json](../config/model-policy.json), rồi đối chiếu quyền của ticket trước khi gọi. Quy tắc áp dụng cho `harness-default`, các preset khác và vai cấu hình qua `customProviderSchema`.
   - Khi hai vai có quan hệ cấp trên đã chốt trong cùng phân công, chọn model mạnh hơn cho vai cao hơn, hoặc cùng model với effort cao hơn 1–2 nấc mà hãng hỗ trợ. Nếu chưa có căn cứ so năng lực giữa hai model hoặc không có lựa chọn phù hợp trong quyền được cấp, báo Orchestrator để trình Owner. [Quyết định X02](../../docs/owner-log/2026-12.md#ol-2026-12-01-x02--chốt-track-theo-ảnh-hưởng-và-yêu-cầu-rà-vòng-qa-phân-vai-đồ-thị-kiến-trúc)
4. **Ranh giới CẤM tuyệt đối:**
   - **Cấm tạo `.claude/agents/**`**; **cấm subagent tự đẻ subagent**; **cấm chọn model ngầm** lệch `Assignment Grant`.
   - **CẤM `Gemini 3.8 Flash`** (mọi dòng Flash/Flash-Lite), **cấm gọi model Claude qua cổng Gemini/Antigravity**, **cấm mức effort `Max` của Claude Code**. Model `Gemini 4 Carbon` không còn khóa cứng `OWNER-LOCKED` (`OL-2026-11-30-X12`); khả dụng phụ thuộc năng lực thật của tài khoản.
   - **Argon Sunset Watchdog:** từ `2026-11-30T00:00:00+07:00`, mọi yêu cầu `Gemini 4 Argon` tự fallback sang `Gemini 4 Neon (XHigh)`.
5. **Độc lập thẩm định (Gate 7 & Review G1–G10):**
   - TESTER và CTO ký đúng revision và nằm ngoài `authorLineage` của ứng viên. Khi thiếu người đủ điều kiện hoặc cần thu bằng chứng ở phiên sạch, áp dụng [TW-11](team-workflow.md).

### Chốt hạn mức khi điều phối

Áp dụng trước mỗi lần Orchestrator mở mới, nối phiên hoặc thử lại một lượt LLM, ở cả hai pha và mọi preset. Chốt này bổ sung cho `Assignment Grant`. `maxTurns` giới hạn lượt được cấp quyền. Live Usage và phần dự trữ của Orchestrator quyết định lúc nào đủ hạn mức để chạy lượt đó. Căn cứ [R-V2-14](../../docs/owner-log/2026-11.md#ol-2026-11-26-a28--owner-phát-hiện-lỗ-hổng-chết-não-orchestrator-khi-cùng-hết-usage-với-sub-agent-orchestrator-starvation--brain-death-deadlock) và [X31](../../docs/owner-log/2026-12.md#ol-2026-12-01-x31--khắc-phục-lỗi-đốt-hạn-mức-5-giờ-trong-hướng-dẫn-điều-phối).

1. **Xác định đúng nguồn hạn mức.** Đối chiếu provider, tài khoản/workspace và nhóm hạn mức mà model hoặc service tier thực sự sử dụng. Đếm chung các lượt dùng cùng nguồn qua mọi lane, ticket, CLI hoặc profile. Tên slot riêng và session riêng chưa chứng minh nguồn độc lập. Khi chưa xác nhận độc lập, tính như dùng chung để xếp lượt.
2. **Đọc từng cửa sổ đang áp dụng bằng đường chỉ đọc.** Với Codex, dùng số đo cùng nguồn từ `codex app-server` qua `account/rateLimits/read` hoặc ảnh chụp gần nhất của đường đo đó. Ghi phần trăm còn lại, độ dài cửa sổ, thời điểm đo và `reset_time` nếu có. Đánh giá 5 giờ và 7 ngày riêng khi cả hai áp dụng. Căn cứ độ dài cửa sổ và dữ liệu provider để nhận diện 5 giờ, 7 ngày hoặc gói chỉ có một cửa sổ. Khi bất kỳ cửa sổ áp dụng nào hết quota, thiếu số đo hoặc chỉ còn số đo cũ không đại diện, xếp chờ, kể cả khi cửa sổ kia còn nhiều. Dùng chung một kết quả đo cho các lượt đang xét cùng nguồn nếu kết quả còn đại diện. Làm mới khi có lượt vừa tiêu hạn mức, đã đến mốc đặt lại hoặc có thay đổi liên quan. Dùng Supervisor hoặc đường đọc trạng thái cục bộ để chờ tới sự kiện tiếp theo. Cấm gửi prompt, mở lượt chat thử hoặc retry launcher để đo quota.
3. **Xếp hàng theo nguồn và bảo vệ phần dự trữ.** Mỗi nguồn chỉ giữ chỗ cho một lượt worker từ lúc quyết định giao đến khi có kết quả kết thúc. Orchestrator kiểm và ghi lượt giữ chỗ vào hồ sơ hiện có trước khi tiêu lượt grant hoặc gọi launcher. Các vai và lane có thể chạy song song khi đã xác nhận dùng nguồn độc lập, đủ hạn mức và đúng quyền. Ưu tiên nguồn worker riêng đã được phép. Với nguồn dùng chung với Orchestrator, trước khi gọi phải có số đo dùng được và ngân sách dự kiến của lượt, kể cả phần Orchestrator còn cần dùng và chế độ Fast nếu đã được giao. Chỉ giao khi phần còn lại dự kiến sau lượt ít nhất **20%** ở từng cửa sổ áp dụng. Nếu chưa xác định được số đo hoặc phần dự trữ, hay lượt có thể dùng vào phần dự trữ, xếp chờ. Sàn 20% này dùng cho quyết định giao worker của Orchestrator. Đối chiếu riêng model, effort và `fastMode` thực tế với quyền ticket, rồi ghi chúng cùng quyết định; số đo quota thường chưa xác lập trạng thái hay mức tiêu hao của lượt Fast.
4. **Đối soát trước khi mở hoặc thử lại.** Dùng task, lane, vai và revision hoặc bản đầu vào để đối chiếu hồ sơ, log, tiến trình và đầu ra. Nếu lượt tương ứng còn chạy, chờ. Nếu kết quả hợp lệ trên đúng revision đã có, dùng kết quả đó và giữ các bước độc lập còn thiếu. Nếu đã dừng giữa chừng, lưu mốc rồi chỉ gọi phần việc còn thiếu sau khi chẩn đoán và kiểm lại chốt này. Khi chưa rõ lượt đã chạy hay đã hoàn tất, xác minh bằng hồ sơ cục bộ trước. Thu ngữ cảnh theo đúng tệp và tiêu chí cần làm, dùng kiểm tra cục bộ cho đọc trạng thái, hash, log và đối chiếu đầu ra.
5. **Khi chạm hạn mức hoặc thiếu số đo tin cậy, lưu và chờ.** Với tín hiệu provider `PAUSED_QUOTA` hoặc `429` đã xác nhận là lỗi hạn mức, lưu thread, bước cuối, kết quả/diff đã có, cửa sổ bị chặn và mốc hồi nếu biết. Nếu `429` chưa rõ nguyên nhân, đối chiếu phản hồi provider và số đo chỉ đọc trước khi phân loại. Dừng mở hoặc gọi lại trên nguồn bị chặn. Tới mốc hồi do provider báo, hoặc khi có tín hiệu trạng thái mới từ provider, đo lại các cửa sổ cần dùng. Tiếp tục đúng một lượt từ mốc đã lưu nếu chốt cho phép và chưa có lượt sống. Khi chưa có số đo mới xác nhận đủ hạn mức, giữ chờ và báo mốc xét lại hoặc căn cứ đang thiếu. Việc tự xoay tài khoản/workspace đang được gác theo [X23](../../docs/owner-log/2026-12.md#ol-2026-12-01-x23--gác-vấn-đề-xoay-tài-khoản-và-chuẩn-hóa-luật-trước). Khi cần đổi phân công sang hãng khác, trình Owner xác nhận trước theo [X25](../../docs/owner-log/2026-11.md#ol-2026-11-30-x25--owner-duyệt-luồng-chuyển-hãng-hai-chiều-khi-hết-hạn-mức).

## CPG-03 — Ranh giới authorization của một task

Mỗi task chỉ được ghi trong phạm vi owner nêu tường minh. Mặc định:

| Vùng | Quyền mặc định |
| --- | --- |
| Mã và tài sản của dự án đích | Chỉ ghi trong Allowed Files của task và workspace đã cấp |
| `agents/branches/**` | Vùng nhánh ảo tạm thời ngoài cây mã sản phẩm và thư mục cấu hình điều phối; subagent chỉ được ghi vào đúng nhánh `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>[-w<N>]/` được giao (`team-workflow.md` TW-11) |
| Metadata VCS, bộ đệm và sản phẩm build | Adapter nhận diện theo stack và VCS của dự án đích. Các mục này nằm ngoài phạm vi ghi của lane |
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
4. Rule hoặc skill chuyên môn cục bộ thuộc phạm vi quản lý của dự án đang mở.
5. Skill điều phối và thực thi của dự án trong .agents/skills/**/SKILL.md
6. Skill global/user đã xác minh
7. Suy luận chung của agent
```

## CPG-05 — Skill global không phải luật dự án

Skill cài ở máy (`$HOME/.agents/skills/**` và các vị trí user-level khác) là capability tái sử dụng chung, không override quyết định của owner, `AGENTS.md`, luật trong thư mục này, guardian, hay scope của task. Mọi invariant quan trọng của dự án phải được versioned trong repository này.

## CPG-06 — Không tạo skill project-local trùng lặp

Trước khi tạo một skill project-local mới, phải kiểm tra capability đã có ở global, guardian hay `.agents/skills/` chưa. Skill project-local chỉ chính đáng khi mã hóa kiến thức/workflow đặc thù của dự án hoặc quy trình điều phối đã được owner chốt.

## CPG-07 — Bảo vệ bộ luật và skill của dự án đích

Chỉ chỉnh quy định cục bộ khi Owner giao rõ phạm vi. Với chức năng quét và hợp nhất, giữ nguyên tệp nguồn của cả hai lớp, giữ thông tin nơi xuất phát của từng mục và áp dụng quy tắc ưu tiên đã khai báo.

## CPG-08 — Đặt luật và hồ sơ ở đâu

| Loại nội dung | Nơi đúng |
| --- | --- |
| Invariant cốt lõi phải luôn bật | `AGENTS.md` (ngắn gọn) |
| Luật chi tiết dùng chung | `.agents/rules/**` (thư mục này) |
| Bootstrap + router riêng của Claude | `CLAUDE.md` |
| Adapter path-scoped cho Claude | `.claude/rules/**` (chỉ con trỏ, không chứa luật) |
| Skill điều phối & thực thi dùng chung | `.agents/skills/<tên-skill>/SKILL.md` cùng tài nguyên mà skill sử dụng |
| Kế hoạch triển khai & Plan fix (Gates 0–7) | `docs/plans/<YYYY-MM-DD-slug>.md` + mục lục `docs/plans/README.md` |
| Báo cáo rà soát chỉ đọc của Researcher | `docs/research/<plan-slug>/<file>.md` |
| Nhánh ảo khi nhiều subagent code song song | `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>[-w<N>]/` |
| Trạng thái hiện tại (khóa ghi, việc đang làm, cần owner quyết, head/pending) | `docs/STATUS.md` — xem `team-workflow.md` TW-03 |
| Tiến độ đang dở của một task | `docs/handoff/<file>` được STATUS trỏ tới |

## CPG-09 — Chính sách hỏi owner (có giới hạn)

Trước khi hỏi owner, bắt buộc grep `docs/owner-log/` theo chủ đề (`OL-05`). Chỉ hỏi khi: (1) thông tin thiếu không giải được từ repo/doc và đoán sai sẽ đổi bản chất công việc; (2) quyết định thuộc thẩm quyền owner; hoặc (3) còn ≥ 2 cách hiểu khác nhau sau khi đã đọc trọn code/doc liên quan theo `C80`.

## CPG-10 — Tự kiểm trước khi báo done

Đọc lại chính deliverable vừa tạo để tìm lỗi logic, mâu thuẫn, giả định đã cũ theo 4 trục `TW-07` — rồi **nêu kết quả tự kiểm ra thành lời**.

Khi thay đổi tài liệu dự án, kiểm lại nội dung hết hiệu lực và các dẫn chiếu theo [luật dọn tài liệu](documentation-cleanup.md).

## Năng lực theo vai và điều kiện giao lượt hậu H1

PEAS mô tả tiêu chí đạt, môi trường, thao tác có quyền và nguồn quan sát của vai. Ghi cùng phân công để người giao và người nhận đối chiếu.

| Vai | Tiêu chí đạt | Môi trường | Thao tác có quyền | Nguồn quan sát |
|---|---|---|---|---|
| Orchestrator | Giao đúng quyền và hạn mức | Ticket, grant, khóa ghi | Giao, đổi reviewer, chuyển quyết định | STATUS, quota, dependency |
| Researcher | Truy được nguồn và khoảng trống | Snapshot chỉ đọc | Khảo sát, rà Gate 7 | Mã, Plan, OL, nguồn ngoài |
| Planner | Bao phủ REQ và AC đo được | Plan và đồ thị hiện hành | Soạn Plan và Plan fix | Context Manifest, Research |
| Executor | Diff đúng phạm vi, hồi quy đạt | Nhánh ảo và grant ghi | Sửa, chạy kiểm thử | Plan, diff, log |
| QA Tester | Kết quả từng AC đúng revision | Ứng viên cố định, phiên sạch | Kiểm và ghi finding | Test, runtime, hồ sơ phạm vi |
| CTO | Quyết định có căn cứ và đúng revision | Phiên độc lập, hồ sơ QA | Chấm gate, ký hoặc phân xử | Finding, AC, rủi ro, đối chứng |
| Maintainer | Tài liệu và đồ thị đồng bộ | Phạm vi duy trì được giao | Cập nhật và kiểm đồ thị | Dẫn chiếu, hash, kết quả check |
| Custom Role | Chỉ số đạt đã chốt trong grant | Miền và phạm vi được giao | Hành động trong grant | Nguồn bằng chứng đã chốt |

Kiểm khả dụng model theo ba tầng. Tầng 1 lấy catalog đúng transport, profile và workspace. Tầng 2 áp policy về ban, sunset, phân loại dữ liệu, vai, effort và Fast. Tầng 3 kiểm bằng chứng entitlement hiện hành của hồ sơ. Thiếu bằng chứng trả `ENTITLEMENT_UNVERIFIED`. Quota là điều kiện giao lượt riêng.

Trước mỗi lượt, dùng `verifyDispatchReadiness` để kiểm dữ liệu hạn mức, sàn dự kiến sau khi trừ phần dự trữ của lượt và độc lập của reviewer. Theo `OL-2026-12-03-A14`, so hãng và model trong `actorId` với `authorLineage`, đồng thời xác nhận phiên sạch. Kiểm lại khi nối phiên, thử lại hoặc đổi reviewer.
