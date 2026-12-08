# Handoff — Nâng cấp Chat UX (Markdown, `/viewer`, Thu gọn hai đầu, Tiến trình sống), Tối ưu hạn mức Antigravity & Xoay tài khoản cùng hãng (`OL-2026-12-04-A18..A21`, `OL-2026-12-05-A01..A03`)

- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation`
- **Plan:** [`docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md`](../plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md) (`planSha256: ec172950f6bd95feaa599ae4787311f70fb4e24ed30ef7f706467c15c8d10250`, `--verify-plan` = `verified: true`)
- **Truy vết Gate 7 (`G1`):** [`gate7-r1.md`](../research/chat-ux-streaming-viewer-and-provider-rotation/gate7-r1.md) và [`gate7-r2.md`](../research/chat-ux-streaming-viewer-and-provider-rotation/gate7-r2.md) (Codex Researcher độc lập rà bản nháp `d9bfba5b...`, xác nhận chỉ còn 2 chỉnh sửa cuối trước M0: đồng bộ số tệp Lane 1 `7 -> 8` và chốt hàm động `isSameProviderAutomaticRotationEnabled()` trong `D1`; Planner áp dụng đúng 2 điểm đó tạo bản Plan niêm phong `ec172950...` đạt `--verify-plan` `verified: true`, `29` REQs).
- **Baseline commit cục bộ:** `eb4da0a` (chưa `git push`)
- **Candidate Manifest cuối (`36/36` tệp · `0` `__pycache__`/`.pyc` · `0` tệp `undefined` · `Tools/AgentHarness/node_modules = false` · `4/4` tệp bất biến nguyên byte):**
  - **`candidateRevision` (FINAL):** `860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18`
  - **`lane4Revision` (FINAL, 11/11 tệp khớp working tree ↔ nhánh ảo):** `c96352637ce6f4370ccd30c26acac42abab5875543bc8437c321ac1fec47aca2`
  - **`frontendDistRevision` (FINAL, `vite build` `177ms`):** `f7ee022c3597e5d69a7a7b1ee1795ea864c380834ecb04544a22226e0af88a9b`
  - **Đối chiếu bất biến miền Backend từ `a6ed0f6c...` → `860b9f6c...`:** Đúng **3 tệp** thay đổi sau CTO R1 là 3 tệp Frontend/Playwright (`chat_events.ts`, `test_phase3_desktop_playwright.mjs`, `test_phase3_mobile_and_approval_banner_playwright.mjs`); **0 byte backend thay đổi**, giữ nguyên 100% SHA-256 miền Codex đã được Antigravity CTO ký **`CTO_APPROVE`** ([`2026-12-04-chat-ux-cto-s5-codex-domain.md`](../reviews/2026-12-04-chat-ux-cto-s5-codex-domain.md)).
- **Architecture Graph (`build_architecture_graph.mjs --check` = `exit 0`):** `84` nodes / `239` edges / `36` businessNodes / `driftedArtifacts: []` / `semanticErrors: []`.
- **Trạng thái hiện tại:** `PAUSED_HANDOFF · READY_FOR_OWNER_UAT` (`2026-12-05 03:48 +07:00`, chưa `git commit` / `git push`; **Antigravity CTO S5 `683c8195…` + Final Addendum `cb0d1f77…`:** `CTO_APPROVE` 10/10 PASS; **Codex CTO S5 R2 `01a242c5…`:** `G2/G6/G7/G9 PASS`, `0` lỗi sản phẩm, đóng `F-04`/`F-05`, trình Owner 3 điểm môi trường/quy trình Chốt 3; Hướng dẫn UAT đã kiểm chạy sống 100% tại [`docs/owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md`](../owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md)).

## 1. Tiến độ thực thi, QA chéo hãng & CTO S5

1. **Wave 1 — `QA_PASS` chéo hãng kép:**
   - **Lane 1 (`Codex gpt-6.2-sol xhigh`, 8 tệp Backend):** R1 `QA_FAIL` → R2 Antigravity QA `48bdc315...` ([`qa-r2`](../reviews/2026-12-04-chat-ux-wave1-lane1-qa-r2.md)) ký **`QA_PASS`** (`143/143` hồi quy + `14/14` đối kháng PASS).
   - **Lane 2 (`Antigravity gemini-4-neon`, 8 tệp Frontend):** R1 `QA_FAIL` → R2 Codex QA `gpt-6.2-astra high` `01a241f5...` ([`qa-r2`](../reviews/2026-12-04-chat-ux-wave1-lane2-qa-r2.md)) ký **`QA_PASS`** (`16/16` contracts PASS).
2. **Wave 2 — Lane 3 `QA_PASS` & Lane 4 đóng sạch `F-01..F-06`:**
   - **Lane 3 (`Codex gpt-6.2-sol xhigh`, 8 tệp Backend):** R1 `QA_FAIL` → R2 Antigravity QA `5ab63f68...` ([`qa-r2`](../reviews/2026-12-04-chat-ux-wave2-lane3-qa-r2.md)) ký **`QA_PASS`** (`63/63` + `54/54` + `4/4` đối kháng PASS).
   - **Gói sửa lỗi Runtime theo Owner (`OL-2026-12-05-A02..A03` + `Ca 20b.6`/`Ca 21b`, do Codex `gpt-6.2-sol xhigh` viết mã):** Sửa tách lock `toggle-same-provider-rotation`, nâng `harness_wsl_sign_in_account.py` qua 4 màn onboarding `agy 1.5.24`, vá vùng chết hạn mức `11%..23%` cho chat tương tác (`interactiveChatQuotaFloorPercent = 10` tại 2 điểm gọi chat, bảo toàn `AC-REF-07` `24%` trên 5/5 điểm worker), và sửa `OwnerMessage`/`PortableChatFixture`. Antigravity QA `c3473379...` ([`runtime-fixes-qa`](../reviews/2026-12-05-chat-ux-runtime-fixes-qa.md)) ký **`QA_PASS`**. Đã ghi bài học tổng quát `IDE-08` tại `.agents/rules/error-ledger.md:125`.
   - **Lane 4 (`Antigravity` gốc + bản vá cuối `F-04`/`F-05` bởi Codex `gpt-6.2-sol xhigh`):**
     - R1 ([`qa-r1`](../reviews/2026-12-04-chat-ux-wave2-lane4-qa-r1.md)): `QA_FAIL` (`F-01..F-06`).
     - R2 ([`qa-r2`](../reviews/2026-12-04-chat-ux-wave2-lane4-qa-r2.md)): Đóng `F-01`, `F-02`, `F-03`, `F-06`; chuyển Chốt 3 (`Escalation Cap = 2`) cho `F-04` & `F-05`.
     - CTO S5 R1 ([`cto-s5-antigravity-domain-r1`](../reviews/2026-12-04-chat-ux-cto-s5-antigravity-domain-r1.md)): Phân xử `F-04` = `TIER_A ADVISORY`, `F-05` = `TIER_B` thiếu phép đo `2–3` dòng hiển thị, và trả về (`RETURN_TO_FIX`) để đồng bộ bằng chứng trên bản build cuối.
     - **Khắc phục dứt điểm sau CTO R1 (`candidateRevision: 860b9f6c...`, `lane4Revision: c9635263...`):**
       - **`F-04` ĐÃ ĐÓNG:** `isValidUtcTimestamp` (`chat_events.ts:188`) kiểm ngày/tháng/năm lịch UTC thực tế, từ chối `2026-02-30T00:00:00Z` (`229/229` ca kiểm PASS).
       - **`F-05` ĐÃ ĐÓNG:** Cả `test_phase3_desktop_playwright.mjs:418` lẫn `test_phase3_mobile_and_approval_banner_playwright.mjs:208` đo trực tiếp `renderedLines = previewHeight / lineHeight` (khẳng định `2–3` dòng hiển thị + clipping) trên cả Owner và Orchestrator sau khi bấm thu gọn ở đáy.
3. **Independent CTO S5 — Miền Codex Backend & Runtime Fixes (`Antigravity gemini-4-neon-xhigh-cto`, `683c8195...`):**
   - Đã ký **`VERDICT: CTO_APPROVE`** (`G1–G10`: 10/10 PASS, `0` Critical/Required; 3 mục `TIER_A` `ADV-CTO-BE-01/02/03` đã ghi vào `docs/RISK_REGISTER.md`, trong đó `ADV-CTO-BE-02` đã `CLOSED`) tại [`docs/reviews/2026-12-04-chat-ux-cto-s5-codex-domain.md`](../reviews/2026-12-04-chat-ux-cto-s5-codex-domain.md).

## 2. Bằng chứng thực thi trên đúng Revision cuối `860b9f6c...` (`frontend/dist/` `f7ee022c...`)

- **Kiểm tĩnh & Đồ thị:**
  - `npm run typecheck:frontend` (`tsc --noEmit`): `exit 0` (`0` lỗi).
  - `npm run build:frontend` (`vite build`): `exit 0` (`177ms`, `frontendDistRevision: f7ee022c...`).
  - `node Tools/AIControlPlane/build_architecture_graph.mjs --check`: `exit 0` (`84` nodes / `239` edges / `36` businessNodes / `driftedArtifacts: []`).
  - `node Tools/AIControlPlane/scan_javascript_rules.mjs`: `131` tệp · `0` blocker · `19` advisory · `608` nợ cũ `BR-026` (`0` mới).
  - `node Tools/AIControlPlane/scan_secrets.mjs`: `492` tệp · `CHẮC = 0 · NGHI VẤN = 0`.
  - Vệ sinh cây làm việc: `0` `__pycache__`/`.pyc`, `0` tệp `undefined`, `Tools/AgentHarness/node_modules = false`, `4/4` tệp bất biến khớp nguyên byte.
- **Kiểm thử tự động trên đúng bản build cuối (`134/134` PASS, `0` fail, `0` skip, log lưu kèm SHA-256):**
  - `test_browser_interface.mjs`: **`11/11` PASS** (`evidence_logs/test_browser_interface.txt`, SHA-256 `2f5e4b39e452aa61bae82228206fc830e8610e4e5202fb698e39cf0f3adca8de`).
  - `test_phase3_desktop_playwright.mjs` + `test_phase3_mobile_and_approval_banner_playwright.mjs` (`--test-concurrency=1`, gồm phép đo 2–3 dòng `F-05` Source & Portable Desktop/Mobile): **`4/4` PASS** (`evidence_logs/playwright_desktop_and_mobile.txt`, SHA-256 `a15907f572ced5da97099d849bde6b8fc714e839126481ee59ca82da8e24ddda`).
  - 6 suite Contracts + Backend + Rotation + Live Chat + Graph + Dist (`test_phase3_desktop_contracts.mjs`, `test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`, `test_phase2_usage_parser_and_watchdog.mjs`, `test_live_chat_and_file_difference_endpoints.mjs`, `test_phase2_architecture_graph.mjs`, `test_phase3_frontend_distribution.mjs`): **`119/119` PASS** (`evidence_logs/backend_and_contracts.txt`, SHA-256 `9872a8d74980699f4f0ee9d5829f98c6f16e9b327bc713e004b16e9a6983177c`).
  - **Tổng hợp hồi quy 26 REQ bảo toàn (14 suite lõi + Browser Interface + Playwright):** Đạt toàn bộ trừ duy nhất va chạm môi trường cổng `4795` ở `test_foundation.mjs` (`Ca 23.6–23.7` trả `ERR_INSTANCE_NO_FREE_PORT [4795]` do server UAT của Owner `PID 11908` đang lắng nghe `127.0.0.1:4795`, đã ghi nhận `ADV-CTO-BE-03`).
- **Kiểm chứng Zero-Mock `REAL_RUNTIME` (`Source` + Same-Hash `Windows Portable`) trên đúng bản build cuối (`exit 0`, `mockedComponents: []`):**
  - **Báo cáo gốc:** `C:\Users\Vinh\.gemini\antigravity\brain\70b0e84c-9cf6-41c5-a845-2954d8f2b00f\scratch\real_runtime_audit_report.json` (SHA-256 `5ad13c4f2a77acfbfc99441327355be9704556244ab3b693df98a2335cf81a73`, gắn trực tiếp `candidateRevision: 860b9f6c...`, `lane4Revision: c9635263...`, `frontendDistRevision: f7ee022c...`).
  - **4 tài khoản thật Owner chỉ định (`OL-2026-12-05-A02..A03`):**
    - Codex Business `bito148pro@gmail.com` (`17–19%`): chat thật qua Edge GUI đạt trong **`11.9s`** (`5` bước hoạt động sống, mở `/viewer` `AGENTS.md#L1-L5`, `0` token trên URL, bền qua F5).
    - Codex Business `dquangvinh2005@gmail.com`: chat thật qua Edge GUI đạt trong **`9.6s`**.
    - Antigravity PRO WSL2 `cattuong500t@gmail.com` (`Harness-AGY-Slot-1`) & `bito145pro@gmail.com` (`Harness-AGY-Slot-4`): làm mới thật + chat thật `agy 1.5.24 stream-json` đạt trong **`18.7s`** (`9` bước hoạt động sống, mở `/viewer` `README.md#L1-L5`, `0` token trên URL, bền qua F5).
    - Live `harness_wsl_sign_in_account.py` trên `agy 1.5.24` thật phát Google `auth_url` trong **`840ms`**.
    - Công tắc `toggle-same-provider-rotation` bật được ngay trong lúc làm mới đang chạy và bền vững qua F5; đổi thứ tự ưu tiên độc lập theo hãng; thu gọn hai đầu hoạt động mượt.
  - **Same-Hash Windows Portable (`packageSha256: 1ec3d76a848146cc07cccc33a57f6332f5a5b711079267d798ed286589b7e0db`, `0 node_modules`, `0 __pycache__`, `postPortableManifestVerified: true`):**
    - Clean-Room Smoke (`ok: true`, `manifestVerified: true`, `cleanRoomE2ePassed: true`), chat Codex thật **`9.2s`**, mở `/viewer` tô sáng đúng `Program.cs#L2`, tài liệu ngoài gói `docs/STATUS.md` trả `404 ERR_FILE_NOT_FOUND`, `.env` trả `403 ERR_FILE_VIEW_FORBIDDEN`, `sourceErrors: 0`, `portableErrors: 0`.
- **Cổng `acceptance_evidence_gate.mjs --verify-artifacts`:**
  - Chạy trực tiếp trên đúng `candidateRevision: 860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18` → **`exit 0`, `verified: true`, `verifiedArtifactsCount: 8`**, xác nhận `AC-UXR-01..08` `PASS` và giữ trung thực `AC-UXR-09` trong `uatPendingItems` (`evidence_logs/acceptance_evidence_gate_result.json`).

## 3. Bước tiếp theo ngay lập tức

1. Chạy **Codex CTO S5 R2 (`gpt-6.2-sol xhigh`, read-only, Fast ON)** chấm lại miền Antigravity Frontend (`Lane 2 + Lane 4`) trên `candidateRevision: 860b9f6c...` → lưu vào `docs/reviews/2026-12-04-chat-ux-cto-s5-antigravity-domain.md` (`VERDICT: CTO_APPROVE`).
2. Xuất & kiểm chạy sống 100% lệnh trong Hướng dẫn nghiệm thu Markdown (`docs/owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md`), giữ `AC-UXR-09` là `UAT_PENDING · OWNER-ONLY`.
3. Cập nhật `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md`, `docs/plans/README.md`, và `docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md`; kiểm sạch lần cuối (`0` `__pycache__`, `0` `undefined`, `scan_secrets` `0/0`, `build_architecture_graph --check` `exit 0`); **KHÔNG `git commit` / `git push`**; nhắc Owner khởi động lại server UAT `PID 11908` (cổng `4795`) trước khi nghiệm thu.
