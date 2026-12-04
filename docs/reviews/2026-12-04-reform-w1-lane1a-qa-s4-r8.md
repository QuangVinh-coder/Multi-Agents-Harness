# Báo cáo QA S4 Độc lập (Vòng R8 · Ngoại lệ Owner `OL-2026-12-04-A05` — `QA_PASS`) — `reform-w1-lane1a`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23eae-f044-7420-9e23-73f68fd4024e` · `readOnlyVerified: true`)
- **Candidate Revision:** `3ef26f25757edf2b5f4843242ecbda2cd1939c69635a6ffd84157f4a1784ea91`

R8 đạt `AC-W1-1A-BUSINESS-GRAPH`. Kiểm định độc lập trên Node.js `24.14.0` với dữ liệu trong bộ nhớ xác nhận cả bốn finding đã đóng.

| Finding | Trạng thái | Bằng chứng R8 |
|---|---|---|
| F-01 | CLOSED | Bộ phân tích nhận diện `json plan-coverage` trong một lượt duyệt theo trạng thái fence. Cả `~~~markdown` và fence bốn backtick đều bỏ qua `REQ-EXAMPLE`, giữ đúng 13 REQ trước và 14 REQ sau. Khối thật cấp ngoài cùng dùng backtick hoặc tilde đều đạt. JSON sai cú pháp, mảng `[]`, khối chưa đóng và hai khối trùng đều trả `ERR_AC_CONTRACT_INCOMPLETE`, kể cả khi bảng có đủ 27 REQ hợp lệ. |
| F-02 | CLOSED | `Open Stage 3.3 and never open Stage 3.4.` cho phép 3.3 và chặn 3.4. `OL-2026-12-01-A01` chặn cả hai. |
| F-03 | CLOSED | Phân tích từ `scan_typescript_declarations.mjs` và từ miền `ai_control_plane_gates` trả về cùng 27 mã REQ. |
| F-04 | CLOSED | Gate 7 chấp nhận cả hai dạng hash hex hoa và thường, từ chối đủ 13 biến thể không hợp lệ. |

Revision tính lại từ hai tệp khớp `3ef26f25757edf2b5f4843242ecbda2cd1939c69635a6ffd84157f4a1784ea91`. SHA-256 nguyên byte của log Host khớp `47b8119b402ce2a07c5b57c36a6a487f9da1eec4bbbecbb3a2220ef6d7cb6605`. Host ghi nhận ca lồng fence RED trên R7, GREEN trên R8, 598 dòng, 0 JSCC blocker và secrets 0/0.

### Files read in full (C80)

- [build_architecture_graph.mjs — candidate R8](/D:/Multi-Agents-Harness/agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh/Tools/AIControlPlane/build_architecture_graph.mjs)
- [Báo cáo QA S4 vòng R7](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1a-qa-s4-r7.md)

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "3ef26f25757edf2b5f4843242ecbda2cd1939c69635a6ffd84157f4a1784ea91",
  "acceptanceResults": [
    {
      "id": "AC-W1-1A-BUSINESS-GRAPH",
      "status": "PASS",
      "evidenceClass": "REAL_RUNTIME_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/verify_w1_1a_r5.mjs && node scratch/verify_w1_1a_r7.mjs && node scratch/verify_w1_1a_r8.mjs",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1a_verify.log",
      "rawOutputSha256": "47b8119b402ce2a07c5b57c36a6a487f9da1eec4bbbecbb3a2220ef6d7cb6605"
    }
  ]
}
```
