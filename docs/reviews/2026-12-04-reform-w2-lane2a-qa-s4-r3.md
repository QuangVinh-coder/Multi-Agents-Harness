# Báo cáo QA S4 Độc lập (Vòng R3 — `QA_PASS`) — `reform-w2-lane2a`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23efd-cc76-7cb1-a777-db2478cffec2` · `readOnlyVerified: true`)
- **Candidate Revision:** `7a19e52c4e1cbbdc9265291b0b797f70bb41e6aedd212dec224ff33e92fa6bd1`

**F-06 đã đóng. Cả 6/6 finding đã đóng.** `AC-W2-2A-RUNTIME-WIRING` đạt trên revision R3 của `reform-w2-lane2a`.

- Với `gemini-4-neon-high` và help chỉ thiếu `--sandbox`, fixture Node độc lập ghi nhận đúng **1 probe**. Runtime xác nhận probe đã dừng rồi trả `ERR_CHAT_PRODUCTION_PROVIDER_UNSUPPORTED` trước khi phân giải thư mục hoặc dựng argv.
- Với help hợp lệ, probe chạy đúng **1 lần**. Đuôi argv khớp nguyên vẹn `--mode plan --sandbox --disable-slash-commands --model gemini-4-neon-high --input-format text --print`.
- `supportedWithoutEffort: true` chỉ được chấp nhận cho model hậu tố. Transport WSL hiện vẫn từ chối help thiếu riêng `--effort`.
- **F-01–F-05 giữ trạng thái đóng.** Thay riêng khối probe bằng mã R2 trong bộ nhớ tái tạo đúng revision R2 trên cả 9 tệp. Tám tệp còn lại và phần còn lại của runner khớp theo byte.

Revision tính lại từ 9 tệp là `7a19e52c4e1cbbdc9265291b0b797f70bb41e6aedd212dec224ff33e92fa6bd1`. SHA-256 nguyên byte của log host là `400b8dcc52c2a867d3b05492f18b695eb40b2acdc90b8bdc6e428dcf0678975a`. Host ghi 44/44 PASS, `F06_HOST_REPRO_PASS calls=1`, hai coordinator 219 và 363 dòng, 0 JSCC blocker, 0 BR-026 mới và secrets 0/0.

### Files read in full (C80)

`2026-12-04-reform-w2-lane2a-qa-s4-r2.md`, `2026-12-04-reform-w2-lane2a-cto-arbitrate-r2.md`, `chat_stream_runner.mjs` và `BRANCH_HANDOFF.md` của nhánh R3.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "7a19e52c4e1cbbdc9265291b0b797f70bb41e6aedd212dec224ff33e92fa6bd1",
  "acceptanceResults": [
    {
      "id": "AC-W2-2A-RUNTIME-WIRING",
      "status": "PASS",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/run_w2_2a_r3_and_qa_r3.mjs (Lane 2A R3 44/44 + F-06 PASS)",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-lane2a_r3_verify.log",
      "rawOutputSha256": "400b8dcc52c2a867d3b05492f18b695eb40b2acdc90b8bdc6e428dcf0678975a"
    }
  ]
}
```
