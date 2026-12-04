# Phán quyết Phân xử Domain CTO S5 (`wave1_gemini_1a`) — `reform-w1-lane1a` R2 (`Escalation Cap = 2`)
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23d27-274e-71c2-9ee4-bdab53bd8d0e` · `readOnlyVerified: true`)
- **Candidate Revision:** `b4270060e1ba0e63915eecf586b1b2823226fd157a1603ed1df587427e39f0cd`
- **Decision:** `RETURN_TO_FIX` (`VERIFIED_FAIL` · `TIER_C`)

## Phán quyết Domain CTO S5

**Trả `reform-w1-lane1a` về sửa một lượt R3.** `AC-W1-1A-BUSINESS-GRAPH` còn lỗi đã xác minh (`VERIFIED_FAIL`, `TIER_C`). `company-revision` xác nhận đúng R2 `b4270060e1ba0e63915eecf586b1b2823226fd157a1603ed1df587427e39f0cd`. Hai báo cáo QA và bản lưu của từng vòng đều khớp SHA-256 trong hồ sơ. Grant đang khóa ở `consecutiveQaFails = 2`. **F-01, F-02 và F-04 còn mở. F-03 đã đóng.** [QA R1](/D:/Multi-Agents-Harness/docs/reviews/2026-12-03-reform-w1-lane1a-qa-s4-r1.md) · [QA R2](/D:/Multi-Agents-Harness/docs/reviews/2026-12-03-reform-w1-lane1a-qa-s4-r2.md)

### Nguyên nhân gốc chung

`verifyPlanCompleteness` ghi nhận độ bao phủ và trả `ok` dựa trên các dấu hiệu thay thế cho bằng chứng. Chuỗi sau ép kiểu được tính là AC. Trích đoạn Owner khớp hash và trùng từ khóa được tính là quyền mở mốc. Tệp tồn tại hoặc cờ boolean được tính là Gate 7 đã đạt. Các kiểm tra này diễn ra trên cùng đường cấp grant, nơi caller dùng `ok`, `verified` và danh sách lỗi để quyết định phát hành. Tôi đã tái hiện cả ba finding bằng API của đúng R2 trên Node.js 24 với fixture trong bộ nhớ. Kết quả `GRAPH-01..05` kiểm hành vi sinh và phát hiện lệch đồ thị, nên R3 cần kiểm riêng đường `--verify-plan` đến quyết định cấp grant. [Mã R2, luồng kiểm Plan](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:448) · [Caller cấp grant](/D:/Multi-Agents-Harness/.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs:129) · [Bộ kiểm GRAPH](/D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase2_architecture_graph.mjs:20)

### Yêu cầu sửa R3

| Finding | Điều kiện đóng |
|---|---|
| **F-01 · Bao phủ REQ** | Kiểm kiểu và định dạng sau khi đọc Plan ở cả JSON, khối `plan-coverage` và bảng Markdown. Từ chối `acIds` chứa `null`, số, boolean, object, mảng lồng, mã rỗng hoặc sai định dạng, kể cả danh sách có lẫn mã hợp lệ. Từ chối REQ lạ và các dòng trùng có disposition mâu thuẫn. `PRESERVED_UNCHANGED` phải có tham chiếu baseline và lệnh hồi quy là chuỗi hợp lệ. Chỉ dòng đã qua toàn bộ kiểm tra mới được đưa vào danh sách bao phủ, danh sách bảo toàn và ánh xạ AC dùng cho Gate 7. Giữ các mã lỗi tương ứng `ERR_AC_CONTRACT_INCOMPLETE`, `ERR_MISSING_IMPACTED_REQ` và `ERR_PRESERVED_NO_REGRESSION_PLAN`. [Điểm ghi nhận bao phủ](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:494) |
| **F-02 · Thẩm quyền mở mốc** | Xác minh **hành động cho phép bắt đầu** và **đúng REQ hoặc đúng mốc bao gồm REQ** trong lời Owner nguyên văn. `planRef`, tên Master Plan chung, metadata và việc nhắc mã REQ chỉ cung cấp ngữ cảnh. Cả đường `authorityEvidence` lẫn đường chỉ có `ownerOlId` phải từ chối quyết định hoãn, phủ định, mở mốc khác hoặc trùng tiền tố mã REQ. `OL-2026-12-01-A01` phải trả `ERR_FUTURE_SCOPE_CREEP` khi dùng cho `REQ-MP-33`. Giữ ca đạt cho lệnh mở đúng mốc và các quyết định `DEFERRED`/`SUPERSEDED` lịch sử hợp lệ. [Kiểm thẩm quyền](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:157) · [Lời Owner mở Phase 0](/D:/Multi-Agents-Harness/docs/owner-log/2026-12.md:427) |
| **F-04 · Gate 7** | Khi một AC dùng chung cho từ 3 REQ ở ít nhất 2 miền, chỉ trả đạt khi bằng chứng từ lượt rà độc lập đã được xác minh nguồn, có phán quyết đạt, khớp SHA-256 của Plan và bao phủ đúng các AC, REQ và miền đã kích hoạt kiểm tra. Trả `NEEDS_SEMANTIC_GATE7_AUDIT` cho `AGENTS.md`, hồ sơ sai Plan hoặc thiếu phạm vi, liên kết trỏ ra ngoài repo và cờ tự xác nhận qua API hoặc CLI. Kiểm cả ca đạt với báo cáo hợp lệ và ca nằm dưới ngưỡng kích hoạt. [Cổng Gate 7 trên R2](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:543) · [Hợp đồng v1](/D:/Multi-Agents-Harness/docs/architecture/contracts/2026-12-03-reform-integration-contract.md:94) |

R3 phải chứng minh các ca lỗi gốc và ca đồng đẳng theo cặp **RED trên R2 → GREEN trên R3**, có ca hợp lệ đối chứng. QA S4 chạy CLI và kiểm caller cấp grant trên cùng revision R3. Giữ hồi quy F-03 với cùng tập **27 REQ hiện hành**, `GRAPH-01..05` đạt, `--check` thoát `0`, module **dưới 600 dòng** và **0 vi phạm `BR-026`** trên module. Chỉ chuyển tích hợp sau `QA_PASS` và `CTO_APPROVE` trên đúng R3.

### Files read in full (C80)

- [Mã ứng viên `build_architecture_graph.mjs`](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs) — dòng 1–592.
- [QA S4 R1](/D:/Multi-Agents-Harness/docs/reviews/2026-12-03-reform-w1-lane1a-qa-s4-r1.md) và [QA S4 R2](/D:/Multi-Agents-Harness/docs/reviews/2026-12-03-reform-w1-lane1a-qa-s4-r2.md) — dòng 1–45 mỗi tệp.
- [Caller cấp grant](/D:/Multi-Agents-Harness/.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs) — dòng 1–1214. [Hợp đồng tích hợp v1](/D:/Multi-Agents-Harness/docs/architecture/contracts/2026-12-03-reform-integration-contract.md) — dòng 1–142. [Bộ kiểm GRAPH](/D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase2_architecture_graph.mjs) — dòng 1–109.

Phán quyết được ban hành trong phiên chỉ đọc. Việc ghi nhận `company-arbitrate` và `company-rca` vào hồ sơ Company còn chờ phiên có quyền ghi. [Handoff điều phối](/D:/Multi-Agents-Harness/docs/handoff/2026-12-03-harness-engineering-governance-and-dynamic-models.md:67)

ARBITRATION_DECISION: RETURN_TO_FIX
