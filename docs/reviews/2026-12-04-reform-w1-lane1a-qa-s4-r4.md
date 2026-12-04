# Báo cáo QA S4 Độc lập (`QA_FAIL`) — `reform-w1-lane1a`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23d6e-01e3-7303-a70f-488d8f31f506` · `readOnlyVerified: true`)
- **Candidate Revision:** `0251d768e2d2465fbbffcf72d828360e9527952e1c0847c47df4ad40480255e8`

**`AC-W1-1A-BUSINESS-GRAPH` chưa đạt.** `company-revision` xác nhận đúng R4 `0251d768e2d2465fbbffcf72d828360e9527952e1c0847c47df4ad40480255e8`. Đối chiếu điều kiện đóng của CTO, **1/4 finding đã đóng**. [QA R3](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1a-qa-s4-r3.md:7) · [Phán quyết CTO](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1a-cto-arbitrate-r2.md:16)

| Finding | Kết quả kiểm độc lập |
|---|---|
| **F-01 · OPEN** | CLI `--verify-plan` nhận đủ 27/27 REQ khi bảng Markdown có `\|` đầu dòng, kể cả khi bỏ `\|` cuối. Cùng bảng hợp lệ, bỏ cả hai dấu biên thì bộ đọc bỏ toàn bộ dòng. CLI trả `coveredReqIds: []`, `ERR_MISSING_IMPACTED_REQ`, exit `1`. [build_architecture_graph.mjs:436](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:436) |
| **F-02 · OPEN** | API chấp nhận `Open Stage 3.3.` cho `REQ-MP-33`. Với `Open Stage 3.3 and defer Stage 3.4.`, API trả `ERR_FUTURE_SCOPE_CREEP`. Bộ kiểm áp dụng động từ hoãn của mốc 3.4 cho cả câu, chặn nhầm mốc 3.3 mà Owner đã mở. [build_architecture_graph.mjs:210](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:210) |
| **F-03 · CLOSED** | QA kiểm lại từ `scan_typescript_declarations.mjs` và từ miền `ai_control_plane_gates`. Hai kết quả khớp từng mã trong tập 27 REQ hiện hành. |
| **F-04 · OPEN** | SHA của Plan được kiểm ở header, nhưng `finalSha256` có thể chỉ xác thực thân báo cáo. Ca đạt của Host dùng chính dạng này và thân báo cáo thiếu SHA của Plan. Vì vậy, dấu vết xác thực nội dung nhận xét nhưng chưa ràng buộc nhận xét với đúng bản Plan theo yêu cầu CTO. [build_architecture_graph.mjs:77](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:77) · [Ca Host:233](/C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/run_wave1_codex_first_resume.mjs:233) |

QA chạy các ca CLI/API trên dữ liệu trong bộ nhớ và xác nhận **0 lỗi `BR-026` mới**, 608 nợ cũ. Đặc tả có 36 REQ, ba workflow và đủ sáu chiều trạng thái. SHA-256 log Host khớp giá trị đã giao. Host ghi nhận `GRAPH-01..05` đạt và `--check` không có drift hay lỗi ngữ nghĩa. [Log Host](/C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1a_verify.log:11)

### Files read in full (C80)

| Tệp trong nhánh R4 | Dòng đã đọc |
|---|---:|
| `Tools/AIControlPlane/build_architecture_graph.mjs` | 1–597 |
| `docs/architecture/BUSINESS_SPECIFICATION.md` | 1–1683 |
| `BRANCH_HANDOFF.md` | 1–22 |
| `BRANCH_MANIFEST.json` | 1–53 |

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "0251d768e2d2465fbbffcf72d828360e9527952e1c0847c47df4ad40480255e8",
  "acceptanceResults": [
    {
      "id": "AC-W1-1A-BUSINESS-GRAPH",
      "status": "FAIL",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "host-overlay-verify",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1a_verify.log"
    }
  ]
}
```
