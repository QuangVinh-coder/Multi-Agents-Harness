# Báo cáo QA S4 Độc lập (Vòng R7 · Ngoại lệ Owner `OL-2026-12-04-A04` — `QA_FAIL`) — `reform-w1-lane1a`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23ea1-6e1c-7f42-b80e-b58ae2dd068a` · `readOnlyVerified: true`)
- **Candidate Revision:** `691e1668eaeedebd6e586d4ca0be70ed777193072ea86f763e9b75c7e8890581`

**R7 chưa đạt `AC-W1-1A-BUSINESS-GRAPH`.** Kiểm độc lập trên Node.js `24.14.0` với dữ liệu trong bộ nhớ xác nhận F-01 còn mở.

| Finding | Trạng thái | Bằng chứng R7 |
|---|---|---|
| F-01 | **OPEN** | Sáu ca khác ký tự fence, dấu đóng quá ngắn hoặc có nội dung thừa đều giữ đủ 27 REQ. Tuy nhiên, khi khối `~~~markdown` chứa ví dụ ba backtick mang nhãn `json plan-coverage`, API đọc nhầm `REQ-EXAMPLE`, trả `ERR_AC_CONTRACT_INCOMPLETE` và bỏ cả 27 REQ thật ở trước và sau khối. Dòng 430 tìm `plan-coverage` trên toàn văn trước khi xét fence. |
| F-02 | **CLOSED** | `Open Stage 3.3 and never open Stage 3.4.` cho phép 3.3 và chặn 3.4. `OL-2026-12-01-A01` chặn cả hai. |
| F-03 | **CLOSED** | Phân tích từ `scan_typescript_declarations.mjs` và từ miền `ai_control_plane_gates` trả cùng 27 mã REQ. |
| F-04 | **CLOSED** | Chấp nhận hash báo cáo Gate 7 ở dạng hex hoa và thường. Từ chối đủ 13 biến thể gồm khoảng trắng, xuống dòng, độ dài 63/65, ngoài hex, sai hash, sai kiểu và thiếu trường. |

Revision tính lại từ hai tệp khớp `691e1668eaeedebd6e586d4ca0be70ed777193072ea86f763e9b75c7e8890581`. SHA-256 nguyên byte của log Host khớp `7948571e2cf60a9a25da900b18b2eff2aaef331140db869c35e4a7fb3c357fc4`. Host ghi nhận R5/R7 PASS, 598 dòng, 0 JSCC blocker và secrets 0/0.

### Files read in full (C80)

- [build_architecture_graph.mjs R7, điểm lỗi tại dòng 430](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs:430)
- [Báo cáo QA S4 R6](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1a-qa-s4-r6.md)

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "691e1668eaeedebd6e586d4ca0be70ed777193072ea86f763e9b75c7e8890581",
  "acceptanceResults": [
    {
      "id": "AC-W1-1A-BUSINESS-GRAPH",
      "status": "FAIL",
      "evidenceClass": "REAL_RUNTIME_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/verify_w1_1a_r5.mjs && node scratch/verify_w1_1a_r7.mjs",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1a_verify.log",
      "rawOutputSha256": "7948571e2cf60a9a25da900b18b2eff2aaef331140db869c35e4a7fb3c357fc4"
    }
  ]
}
```
