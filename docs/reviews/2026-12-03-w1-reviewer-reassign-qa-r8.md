# Báo cáo QA S4 Độc lập R8 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bec-e066-7b53-867d-72024edf0ada` · `readOnlyVerified: true`)
- **Candidate Revision:** `f9d79fc94f52191be2cb2c69f92981bbe3fd1a08d5467fa9f021b94580d7e8db`

Đã tính lại `candidateRevision` từ hồ sơ nhánh và nội dung tệp. Kết quả khớp `f9d79fc94f52191be2cb2c69f92981bbe3fd1a08d5467fa9f021b94580d7e8db`. Manifest chỉ có `company_merge.mjs`. `authorLineage` chỉ chứa tác giả Gemini, độc lập với QA Codex.

**`CTO-R5-01` — CLOSED.** Khi đổi reviewer, `verifyCanonicalModelIndependence()` tích lũy khóa `<provider>:<model>` của mọi vai còn lại, kể cả hai CTO thuộc hai domain khác nhau, rồi đối chiếu reviewer mới với tập đó. Lệnh `company-reassign-reviewer` hoàn tất kiểm tra này trước khi tạo credential. Sau khi đổi reviewer, `evaluatePostReassignmentReviewerSet()` bắt đầu từ khóa QA và thêm từng khóa CTO đã kiểm. Cả `company-pre-cto-check` và `company-integrate` đều dùng kết quả này.

**G4 và G10 đạt theo log Host R8.** Host ghi nhận RED trên đúng R1, R5, R6 và R7. Trên R8, cả 17 ca CLI bị từ chối đều giữ nguyên hash hồ sơ nhánh và số tệp credential. Với hai domain CTO trùng model, Host xác nhận cả ba kết quả: từ chối đổi reviewer trước khi xoay khóa, `readyForCto=false` và từ chối tích hợp. Phiên QA này trực tiếp kiểm mã và revision. Kết quả chạy CLI lấy từ log Host.

`F-01`, `F-02` và `CTO-R2-01` giữ trạng thái `CLOSED`. Toàn bộ bốn finding đã đóng.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "f9d79fc94f52191be2cb2c69f92981bbe3fd1a08d5467fa9f021b94580d7e8db",
  "acceptanceResults": [
    {
      "id": "AC-W1-RR-REASSIGN-REVIEWER",
      "status": "PASS",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/step2_reassign_and_land_w0_r3.mjs",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/w1_rr_r8_verify.log",
      "rawOutputSha256": "29027018338a8162cd9cd7e90f46bdc9d8f723a569d1f7a94a63320a2aef67b9"
    }
  ]
}
```
