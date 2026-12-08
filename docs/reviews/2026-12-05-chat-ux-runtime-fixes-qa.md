<!-- actor: antigravity:gemini-4-neon-high-qa; session: c3473379-e517-4b4b-8455-7e7b57b32c46; read_only: true; candidateRevision: a6ed0f6cbba1609abb9cd692f43435a8dcc31bc50ca9acf0592aef6e9aa8d6c8 -->
# Báo cáo QA độc lập — `OL-2026-12-05-A02`, `OL-2026-12-05-A03`, `Ca 20b.6` & `Ca 21b`

- **Vai trò QA:** `antigravity:gemini-4-neon-high-qa` (chế độ chỉ đọc 100%, khác hãng/model với tác giả `codex:gpt-6.2-sol xhigh`)
- **Revision kiểm định (`candidateRevision`):** `a6ed0f6cbba1609abb9cd692f43435a8dcc31bc50ca9acf0592aef6e9aa8d6c8`
- **Đối chiếu `candidate_manifest.json`:** **36/36** tệp khớp SHA-256 tuyệt đối trên working tree hiện tại (`0` mismatch); `immutableChecks` (`br026_legacy_baseline.json`, prototype HTML) và `x29aChecks` đều `true`.
- **Đối chiếu `real_runtime_audit_report.json`:** SHA-256 tự tính lại = `9d58753188fbcd57aa6fa62620036f0f7f815e6bdc8f4b92017cdf74f7e3c2d7` (**khớp 100%**).

## 1. Findings (`TIER_C` / `TIER_B` / `TIER_A`)

| Mã | Mức độ / Tier | Trạng thái | Phạm vi | Chi tiết & đánh giá |
|---|---|---|---|---|
| — | `TIER_C` / `TIER_B` | **0 BLOCKER** | Toàn bộ 10 tệp trọng điểm & 36 tệp manifest | Không phát hiện lỗi an toàn, rò rỉ dữ liệu, sai hợp đồng quota, sai đồng bộ state hay hồi quy trên luồng chính. |
| `ADV-01` | `TIER_A` (`ADVISORY`) | Đã dọn sạch bởi Orchestrator | `D:\Multi-Agents-Harness\undefined` (untracked) | Tệp rác không nằm trong manifest/Portable; đã xóa ngay sau QA. |
| `ADV-02` | `TIER_A` (`ADVISORY`) | Ghi nhận biên UX phụ | `accounts_and_usage.tsx:536,753` | Nếu mở hộp thoại thêm tài khoản đúng lúc `refreshAllAccounts` đang chạy rồi bấm `Hủy`, `setSaving(false)` có thể mở khóa sớm nút làm mới trong khi vòng lặp vẫn chạy; rủi ro thấp. |

## 2. Xác minh kỹ thuật, bảo mật & `REAL_RUNTIME`

- `harness_wsl_sign_in_account.py`: xử lý trọn onboarding `agy 1.5.24` (`tokyo night`/`choose your color scheme`, `terms of service` + `[done]` -> `\x1b[B\r`, `do you trust the contents of this project` -> `\r`) cả trước và sau `submitted_code`; `credential_scope_stamp` & `oauth_token_stamp` stat-only với `follow_symlinks=False`; `0` rò rỉ PTY/token (`POL-02`/`POL-03`); đo sống `auth_url` trong **`761ms`**.
- `accounts_and_usage.tsx` + `antigravity_wsl_environments.tsx` + `desktop.css`: tách `toggle-same-provider-rotation` khỏi `saving` dùng chung sang `savingRotationPolicy`, giữ trọn `F-01`, hiện `Đang lưu…` & `rotation-policy-error` ngay trong thẻ, chuyển `Bước 2/3` trước `POST .../sign-in`, truyền `AbortSignal`, nút `Hủy` giải phóng `saving`.
- `account_capability_coordinator.mjs` + `orchestration_runtime.mjs`: khép vùng chết `11%..23%` cho chat tương tác (`interactiveChatQuotaFloorPercent = 10` tại cả `validateChatInput` lẫn `revalidateChatBeforeSpawn`), giữ nguyên sàn worker `AC-REF-07` (`20%+4%=24%`, tuần QA `>10%`) trên cả 5 điểm gọi non-chat.
- `chat_session.tsx` + `test_browser_interface.mjs`: khôi phục `<p className="owner-message-text">` (`Ca 20b.6`) và phát NDJSON khi có `--json` (`Ca 21b`), đạt `11/11` PASS.
- Scanners & Artifacts: `scan_javascript_rules.mjs` (`131` tệp · `0` blocker · `608` BR-026 cũ / `0` mới), `scan_secrets.mjs` (`488` tệp · `0/0`), `0` explicit `any`, `0` `dangerouslySetInnerHTML`, `0` `__pycache__`, `0 node_modules`.
- Zero-mock `REAL_RUNTIME` (`mockedComponents: []`, `0` lỗi Source & Portable): đủ 4 tài khoản thật (`dquangvinh2005`, `bito148pro` 17–19%, `bito145pro` PRO, `cattuong500t` PRO), Same-Hash Windows Portable (`6b3579ca...`, `/viewer` tô sáng dòng `Program.cs#L2`, `404` ngoài gói, `403` `.env`).

VERDICT: QA_PASS
