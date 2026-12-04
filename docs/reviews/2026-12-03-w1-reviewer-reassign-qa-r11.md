# Báo cáo QA S4 Độc lập R11 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23c16-6776-74b3-b89b-1bbde82876cd` · `readOnlyVerified: true`)
- **Candidate Revision:** `d109faecbf05cbf9ab6a0ae262da63fbb65688ac9d55c04e6c2bd8a41748b319`

**F-01 đã đóng trên R11.** QA tính lại `candidateRevision` từ hồ sơ nhánh và nội dung `company_merge.mjs`, khớp `d109faecbf05cbf9ab6a0ae262da63fbb65688ac9d55c04e6c2bd8a41748b319`. SHA-256 của diff `-U8` và của JSON Host được cung cấp đều khớp handoff.

1. **Tuổi lượt thực thi.** Mã bắt buộc `slotAttemptIdsAtReassignment` là mảng và hai mốc thời gian hợp lệ. Lượt ký phải có `updatedAt >= reassignmentRecord.at` và `attemptId` đã được slot tiêu thụ sau lần đổi reviewer. Thiếu danh sách hoặc dùng lượt cũ đều bị chặn bằng `ERR_STALE_SLOT_ATTEMPT`.
2. **Định danh phiên.** Cả `grant-threads`, `x23-threads`, `launch/*.json` và `BRANCH_MANIFEST.json` đều dùng `matchesSessionTraceRecord` để xét `threadId` hoặc `conversationId`. Host xác nhận đã chấp nhận phiên Codex dùng `threadId` trong manifest của lane.
3. **Thu hồi khóa.** Khi `readdirSync` lỗi, hàm chỉ bỏ qua `ENOENT`. Mọi lỗi khác đều ném `ERR_CREDENTIAL_PURGE_FAILED`. QA đếm được **21 ca âm phân biệt**, khớp `g10NegativeChecksCount` và handoff.

Host ghi nhận RED cho cả ba điểm trên đúng R10 `c541d6ff…`. Phiên QA này đối chiếu mã và log ở chế độ chỉ đọc. `F-02`, `CTO-R2-01` và `CTO-R5-01` tiếp tục **CLOSED**.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "d109faecbf05cbf9ab6a0ae262da63fbb65688ac9d55c04e6c2bd8a41748b319",
  "acceptanceResults": [
    {
      "id": "AC-W1-RR-REASSIGN-REVIEWER",
      "status": "PASS",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/step2_reassign_and_land_w0_r3.mjs",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/w1_rr_r11_verify.log",
      "rawOutputSha256": "f6dc4634fb28d7dad81108d49a6fb1d134643f78111bdce98f9604da962caaf5"
    }
  ]
}
```
