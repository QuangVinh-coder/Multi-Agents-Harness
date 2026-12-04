# Báo cáo QA S4 Độc lập R2 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bab-8191-79a0-99cf-039f5356af9c` · `readOnlyVerified: true`)
- **Candidate Revision:** `258bed7bde5f389ccf052be0a769484414103b4eff3a8a522f5fb7ae33700e3c`

Đã xác nhận đúng revision `258bed7bde5f389ccf052be0a769484414103b4eff3a8a522f5fb7ae33700e3c`. Bản vá chỉ thay đổi `company_merge.mjs`. Thân hàm `checkGrant` khớp nguyên văn với bản gốc và vẫn được gọi trước khi đổi reviewer.

- **F-01 — CLOSED.** Khi đổi QA hoặc CTO của một miền, R2 sinh khóa ngẫu nhiên 32 byte và thay mã băm của đúng vai trò. Log Host xác nhận cả hai khóa cũ bị từ chối và các reviewer ký bằng khóa mới đã tích hợp thành công.
- **F-02 — CLOSED.** `preCtoCheck` chỉ nhận verdict đúng revision của QA hiện tại sau lần đổi QA gần nhất. `integrate` áp dụng cùng điều kiện cho QA và từng miền CTO. Tôi kiểm độc lập trong bộ nhớ rằng đổi QA hoặc CTO phụ trách đều làm mất hiệu lực `ARBITRATION` trước mốc đổi, kể cả khi định danh người ký trùng lại.
- **BR-026 — 0 vi phạm mới.** Quét độc lập 119 tệp ghi nhận 608 mục nợ cũ. Sandbox chặn tiến trình con kiểm cú pháp của scanner, nên tôi chạy riêng phép quét BR-026 và `node --check` trên tệp ứng viên. Cả hai đạt.

Lệnh `company-revision` đã lấy và nhả khóa ghi tạm thời của CLI trong lúc đọc revision.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "258bed7bde5f389ccf052be0a769484414103b4eff3a8a522f5fb7ae33700e3c",
  "acceptanceResults": [
    {
      "id": "AC-W1-RR-REASSIGN-REVIEWER",
      "status": "PASS",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/step2_reassign_and_land_w0_r3.mjs",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/w1_rr_r2_verify.log",
      "rawOutputSha256": "e604634f31a6ade461a73f99a847523f78aedea5a568c5095c31e6c28ec732b6"
    }
  ]
}
```
