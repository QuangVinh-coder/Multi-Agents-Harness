# Khảo sát Tối ưu Vòng Review, Trả Lỗi và Xoay Tài khoản trên Orchestrator Lab

- **Ngày lập:** 2026-12-08
- **Repo đích:** `D:\Harness-Orchestrator-Lab` (nhánh `spike/harness-integration`, base upstream `3bb5062fc20b2333f6114b79158c98ac6b9982b0`)
- **Repo đối chiếu (chỉ đọc):** `D:\Multi-Agents-Harness` (`AGENTS.md`, `docs/STATUS.md`, `.agents/rules/company-workflow.md`, `OL-2026-12-08-C09..C10`)
- **Mục tiêu:** Đề xuất phương án nhỏ nhất trên Go daemon + SQLite + Electron/React hiện có để Harness phân vai, tự kiểm lint/test, review độc lập theo SHA, trả finding cho agent sửa (giới hạn 2 vòng QA fail) và xoay tài khoản Codex/Antigravity an toàn trước `/grill-me`.

---

## 1. Hiện trạng thật của Mốc 1 & phần upstream đã có

### 1.1. Đã chạy thật (Mốc 1 verified)
- **Tắt `ProviderAgy` mặc định (`POL-02`):** `backend/internal/daemon/daemon.go:2319` chỉ nạp `&agentaccount.Agy{...}` khi `HARNESS_ENABLE_AGY_ACCOUNTS == "1"`.
- **SQLite & Store (`ao.db`):** Migration `20261208165600000_harness_session_grants.sql` + `backend/internal/storage/sqlite/store/harness_grant_store.go` kiểm đủ 4 trường `PHASE_2` (`scope`, `role`, `model`, `ownerOlId` khớp `OL-...`). Duyệt chuyển `PENDING_APPROVAL` → `APPROVED_WAITING_RUN`, không tự chuyển `RUNNING`.
- **REST & Session Hook:** `backend/internal/httpd/controllers/harness_grants.go` (`/api/v1/harness/grants`, `/api/v1/sessions/{sessionId}/harness-grant{,/approve,/reject,/mark-running}`) + `SessionsController.send` (`sessions.go`) chặn `409 HARNESS_GRANT_REQUIRED` khi chưa duyệt và chuyển `APPROVED_WAITING_RUN` → `RUNNING` khi agent nhận lệnh chạy.
- **UI & Launcher:** `HarnessGrantPanel.tsx`, `SessionsBoard.tsx`, `SessionsBoardAdapters.tsx`, nhận diện `Multi-Agents-Harness`, và `scripts/dev-harness.ps1` (`-Web` và Electron).

### 1.2. Đã có trong mã upstream (chưa nối nghiệp vụ Harness)
- **Auto-review theo PR:** `backend/internal/autoreview/coordinator.go` đã có `sessionGate` (worker, chưa terminated, idle >= `1m`), khóa theo `(PRURL, TargetSHA)`, chặn chạy trùng khi `IsActive()` / `VerdictApproved` / `VerdictChangesRequested` / `ReviewRunCancelled` / `!FailureReason.AutoRetryable()`, và giới hạn retry lỗi kỹ thuật (`AutoReviewFailedRetryLimit`).
- **Tự chuyển tài khoản khi đụng quota:** `backend/internal/service/chat/account_handoff.go` + `backend/internal/service/agentaccounts/service.go` (`HandoffTarget`, `KeepReadingLimits`) đã có hàng đợi `AccountHandoffCandidateTurns`, backoff 15s, chọn tài khoản cùng provider có `HandoffHeadroom` lớn nhất, chuyển phiên (`StartAccountTransition(..., Drain)`), tự gửi lại lượt, và chặn lặp nếu lượt retry tiếp tục đụng limit (`RetryOfTurnID`).

### 1.3. Còn trong Plan (Mốc 2+)
- Vòng tự kiểm lint/test trước review, reviewer độc lập cho worktree nội bộ (không cần GitHub PR), vòng trả finding có giới hạn `Escalation Cap = 2` + `CTO_APPROVE` theo `SHA`, trạng thái `Chờ hồi hạn mức`, tối ưu SSE thay polling, và mở lại `agy` theo `POL-02` + đóng gói Windows.

---

## 2. Đối chiếu mã nguồn 4 repo

| Phần lấy từ repo nào (commit / đường dẫn) | Hành vi đã kiểm | Đánh dấu | Áp vào chỗ nào trong Lab | Lý do & Chi phí tích hợp |
|---|---|---|---|---|
| **Orchestrator** (`3bb5062`, `backend/internal/autoreview/coordinator.go`: `EvaluateSession`, `sessionGate`, `existingHeadReason`) | Quét worker idle `>=1m`, khóa review theo `(PRURL, TargetSHA)`, chặn retry khi Cancel/Approved/ChangesRequested cùng SHA | **Sửa nhỏ** | `backend/internal/autoreview/` + bảng `harness_review_rounds` | Dùng lại toàn bộ idle gate & chống lặp; chỉ cần bổ sung nhánh review theo **worktree `HEAD` SHA** khi chưa có GitHub PR và giới hạn 2 vòng `QA_FAIL` (`~1` file store + mở rộng coordinator). |
| **Orchestrator** (`3bb5062`, `backend/internal/service/chat/account_handoff.go`, `agentaccounts/service.go`: `HandoffTarget`) | Tự bắt turn đụng `UsageLimit`, tìm acc còn headroom cao nhất, drain & switch phiên, resend turn, chặn retry đôi | **Dùng lại nguyên trạng (Codex) / Sửa nhỏ (hết acc)** | `backend/internal/service/chat/account_handoff.go` | Cơ chế Codex đã hoàn chỉnh. Chỉ sửa nhỏ nhánh `target == ""` để ghi trạng thái `Chờ hồi hạn mức` kèm `resetAt` cho UI/Board. |
| **Orchestrator** (`3bb5062`, `backend/internal/adapters/agentaccount/agy.go`: `ReadAccount`, `readAgySignIn`) | Đọc file đăng nhập trong thư mục saved account rồi chạy `agy --print /usage --output-format json` | **Để sau (Mốc 2, siết POL-02)** | `backend/internal/adapters/agentaccount/agy.go` & `daemon.go` | Hiện vẫn đụng file đăng nhập trong thư mục tài khoản. Giữ tắt ở Mốc 1 (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); Mốc 2 chuyển sang luồng `agy` CLI chính thức không chạm token file. |
| **Aider** (`5dc9490bb35f9729ef2c95d00a19ccd30c26339c`, `aider/coders/base_coder.py`: `auto_lint`, `lint_cmds`, `auto_test`, `test_cmd`) | Tự chạy lint trên file vừa sửa và chạy `test_cmd`; nếu `exit != 0`, đẩy log lỗi lại cho coder tự sửa trước khi bàn giao | **Học cách làm** | Go runner hook trước bước dispatch Reviewer | Không kéo code Python của Aider; chạy thẳng lệnh `lint/test` của project/Grant (như `go test`, `tsgo`, `vitest`) trong Go daemon và trả stderr rút gọn cho Executor nếu fail. Chi phí thấp. |
| **Superpowers** (`22f0b463e7a5e579904dd6211a520321035526f7`, `skills/subagent-driven-development/SKILL.md` & `references/fix-loop.md`) | Tách Executor tự kiểm và Reviewer phiên sạch đọc diff `BASE..HEAD`; fix-loop nhắm đúng finding mở; ledger bền vững chống quên sau restart/compact | **Học cách làm** | Quy trình prompt/dispatch Reviewer & bảng SQLite `harness_review_rounds` | Giữ Reviewer ở phiên sạch độc lập (khác `author`/`authorLineage`) chỉ nhận `Grant + brief + diff BASE..HEAD + kết quả test`, không nhồi lịch sử chat dài gây tốn token. |
| **Harness** (`d25b7a1cef877c493296f4653aa0d8c1d76d7d9b`, `app/api/controller/pullreq/review_submit.go` & `app/services/protection/verify_pullreq.go`) | `ReviewSubmit` bắt buộc `CommitSHA`, cấm tự duyệt PR của mình; `MergeVerify` vô hiệu approval cũ nếu `reviewer.SHA != pullReq.SourceSHA` (`RequireLatestCommit`), cập nhật UI qua activity seq | **Học cách làm** | `harness_session_grants` / `harness_review_rounds` + Gate tích hợp + SSE | Khóa `QA_PASS`/`CTO_APPROVE` theo đúng `commit_sha`; mọi commit mới trên worktree tự làm mất hiệu lực duyệt cũ trên UI & API. |

---

## 3. Đề xuất phương án nhỏ nhất (Go daemon + SQLite)

### 3.1. Phân vai & Vòng tự kiểm → Review → Trả lỗi
```text
Grant (PHASE_2 đã duyệt)
  → Executor chạy trong worktree (chụp BASE SHA)
  → Runner tự kiểm (lint/test của repo):
       ├─ FAIL → trả thẳng stderr rút gọn cho chính Executor sửa (không tốn lượt Reviewer)
       └─ PASS → chụp HEAD SHA, khóa hàng đợi review cho (session_id, head_sha)
  → Reviewer phiên sạch độc lập (khác provider/model hoặc phiên sạch khác authorLineage):
       ├─ QA_PASS (khớp HEAD SHA) → sẵn sàng CTO_APPROVE / tích hợp
       └─ QA_FAIL (kèm findings: AC/tiêu chí, bằng chứng fail, scope sửa):
            ├─ round < 2 → trả đúng danh sách finding mở cho Executor sửa trên cùng worktree
            └─ round >= 2 (Escalation Cap = 2) → khóa vòng tự sửa, chuyển Needs you (CTO / Owner phân xử)
```
- **Chống gửi trùng khi daemon restart / SSE reconnect:** Dùng bảng SQLite `harness_review_rounds` với khóa duy nhất `(session_id, target_sha, round_no)` và trạng thái `QUEUED | RUNNING | PASSED | FAILED | ESCALATED`. Chỉ dispatch lượt mới khi cập nhật trạng thái nguyên tử trong transaction SQLite; khi daemon khởi động lại, các round `RUNNING` cũ được đánh dấu gián đoạn/hòa giải thay vì bắn lại prompt mù.

### 3.2. So sánh & Phương án Xoay tài khoản (Codex vs Antigravity)

| Khía cạnh | Codex (`ProviderCodex`) | Antigravity (`ProviderAgy`) |
|---|---|---|
| **Chọn profile & lưu vết** | Hỗ trợ nhiều `auth.json` theo thư mục profile (`codex.go`), `DefaultAccountEnv`, `HandoffTarget` chọn acc có headroom cao nhất | Dùng `agy` CLI chính thức (`--gemini_dir=`), `readAgySignIn` đọc file sign-in trong folder (`agy.go`) — **đang tắt mặc định theo `POL-02`** |
| **Tín hiệu quota** | Đọc trực tiếp từ Codex rate-limit headers / usage limits | Chạy `agy --print /usage --output-format json` (mất timeout CLI tối đa 30s) |
| **Chuyển phiên & gửi lại lượt** | `account_handoff.go` đã làm sẵn (`StartAccountTransition(..., Drain)` + retry turn, chặn lặp 2 lần) | Chưa bật ở Mốc 1; Mốc 2 phải xác minh `agy` chính thức cho phép đổi profile giữa chừng mà không vi phạm điều khoản hay đọc file token thô |
| **Khi chạm quota toàn pool** | Hiện trả về `stayOnAccount` với text note; **đề xuất thêm trạng thái `Chờ hồi hạn mức` (`WAITING_QUOTA_RESET`)** | Giữ tắt ở Mốc 1; nếu Mốc 2 chỉ có 1 acc chính chủ hoặc đụng quota -> cùng đưa vào `Chờ hồi hạn mức` |
| **Mức độ đã kiểm chứng** | **Đã đọc mã + chạy session thật ở Mốc 1** (chưa test live kịch bản cố ý đốt quota thật xuống 0%) | **Mới đọc mã**; giữ tắt hoàn toàn (`os.read == 0`) theo `POL-02` |

### 3.3. Tối ưu theo bằng chứng
- **Số đo đang có ở Mốc 1:** `store` Go test `1.69s`, `controllers` Go test `1.82s`, `vite build` `54.70s`, `predev` lần đầu `61.9s`.
- **3 điểm gây chậm / đốt quota / lặp đã quan sát trong mã:**
  1. **React đang poll `/api/v1/harness/grants` mỗi `4000ms`** (`harness-grant-api.ts:112, 121`) thay vì nhận sự kiện qua SSE `/api/v1/events`. Chuyển sang CDC/SSE event sẽ bỏ polling nền 4s khi Board đứng yên.
  2. **`KeepReadingLimits` chạy mỗi `1m`** (`agentaccounts/service.go:249`): đã giảm tải khi tắt `Agy`, nhưng cần giữ chỉ đọc khi có phiên đang chạy hoặc người dùng mở màn Accounts/Usage.
  3. **`autoreview/coordinator.go` gắn cứng với GitHub PR** và sweep mỗi `1m` (`DefaultIdleThreshold = 1m`): với task làm trên worktree nội bộ, cần trigger ngay sau khi `Executor` kết thúc lượt và `lint/test` đạt thay vì chờ sweep 1 phút hoặc yêu cầu mở PR GitHub.
- **Phép đo còn thiếu (bổ sung ở Mốc 2):** Thời gian chạy `lint/test` runner trung bình, số lượt sửa trung bình trước khi `QA_PASS`, tỷ lệ lỗi `review` lặp trên cùng `SHA`, và test cô lập `account_handoff` khi mọi acc đều hết headroom.

---

## 4. Lát cắt kiểm đầu tiên đề xuất (M2-Slice-1)

1. Giao 1 task trên Board (có Grant `PHASE_2` `EXECUTOR` đủ `scope`, `role`, `model`, `ownerOlId`).
2. Executor sửa tệp trong worktree nhưng **cố ý thiếu 1 kiểm thử / lỗi nhỏ** → runner `test_cmd` báo fail (hoặc pass để qua Reviewer) → **Reviewer phiên sạch độc lập** trả 1 finding có cấu trúc (`acId`, `evidence`, `scope`).
3. Hệ thống tự trả finding cho Executor sửa → Executor tạo commit `SHA` mới → Reviewer tự động review lại **chỉ trên `SHA` mới** → trả `QA_PASS` (cập nhật UI qua SSE).
4. Kiểm thêm ca biên: nếu ép `QA_FAIL` 2 lần liên tiếp → dừng vòng sửa tự động (`Escalation Cap = 2`), đẩy thẻ vào **`Needs you`** chờ CTO/Owner phân xử.

---

## 5. Các quyết định còn mở trước `/grill-me` (xếp theo phụ thuộc)

1. **Q1 — Phạm vi kích hoạt Vòng tự review (Worktree nội bộ vs chỉ PR GitHub):**
   - *Lựa chọn A (Khuyến nghị):* Hỗ trợ review trực tiếp theo **Git worktree `HEAD SHA`** trong SQLite ngay cả khi chưa push/mở PR GitHub (giữ nguyên luồng PR khi có PR).
   - *Lựa chọn B:* Giữ nguyên upstream, chỉ auto-review khi worker đã mở GitHub PR.
   - *Hệ quả:* Chọn A giúp toàn bộ task cục bộ trong Harness tự review được mà không cần remote GitHub; chọn B đơn giản nhất nhưng vô dụng với nhánh/worktree cục bộ.
2. **Q2 — Cổng tự kiểm `lint/test` trước khi gọi Reviewer:**
   - *Lựa chọn A (Khuyến nghị):* Cấu hình lệnh `lint/test` theo từng project (hoặc Grant); fail thì trả thẳng log lỗi rút gọn cho Executor tự sửa (tối đa N lượt nội bộ, không tính vào `Escalation Cap = 2` của QA).
   - *Lựa chọn B:* Không chạy runner ở Go daemon, giao toàn bộ cho prompt của Executor tự chạy.
   - *Hệ quả:* Chọn A tiết kiệm quota Reviewer vì không bao giờ gọi Reviewer cho code còn gãy compile/test; chọn B ít code daemon hơn nhưng dễ lọt lỗi compile lên QA.
3. **Q3 — Tiêu chí "Độc lập" cho Reviewer ở Mốc 2:**
   - *Lựa chọn A (Khuyến nghị):* Bắt buộc **phiên sạch (fresh session)** + **khác `authorLineage` / ưu tiên khác model hoặc khác provider** (fallback cùng provider khác model nếu chỉ bật Codex).
   - *Lựa chọn B:* Bắt buộc khác hẳn hãng (vd Codex viết ↔ Claude/Agy review).
   - *Hệ quả:* Chọn A chạy được ngay khi chỉ mới đăng nhập 1 hãng (Codex) mà vẫn giữ phiên sạch không thiên vị; chọn B chặt nhất nhưng sẽ bị kẹt nếu chưa bật `agy`/`claude`.
4. **Q4 — Xử lý khi hết quota toàn bộ tài khoản Codex (`target == ""`):**
   - *Lựa chọn A (Khuyến nghị):* Giữ nguyên `account_handoff.go` cho Codex, và khi mọi acc đều hết headroom thì chuyển task sang trạng thái **`Chờ hồi hạn mức`** (`WAITING_QUOTA_RESET`, hiện ở `Needs you` kèm thời gian reset), tạm giữ không bật `agy` cho tới khi xác minh `POL-02`.
   - *Lựa chọn B:* Cho phép tự fallback sang provider khác (`claude-code` / `agy`) ngay khi Codex hết quota.
   - *Hệ quả:* Chọn A an toàn tuyệt đối theo `POL-02` và tránh đổi model/provider ngoài phạm vi Grant đã duyệt; chọn B tăng độ liên tục nhưng dễ phá ràng buộc Grant/Model và `POL-02`.
5. **Q5 — Cơ chế cập nhật UI Board/Inspector:**
   - *Lựa chọn A (Khuyến nghị):* Phát sự kiện SSE qua `/api/v1/events` khi `harness_session_grants` hoặc `harness_review_rounds` đổi, bỏ polling 4s.
   - *Lựa chọn B:* Giữ polling 4s như Mốc 1.
   - *Hệ quả:* Chọn A mượt hơn và giảm tải daemon; chọn B không cần đụng `EventsController`/CDC ở chặng đầu.
6. **Q6 (`OL-2026-12-08-C12`) — Phạm vi áp dụng cấu hình Provider / Model / Mức suy luận cho từng vai (Orchestrator, Executor, QA, CTO):**
   - *Lựa chọn A (Khuyến nghị):* Lưu mặc định toàn app + cho phép ghi đè theo dự án, đồng thời cho chỉnh riêng trên từng task/Grant trước khi duyệt Pha 2 (kế thừa 3 tầng: App -> Dự án -> Task).
   - *Lựa chọn B:* Chỉ cấu hình một cấp cố định (toàn app hoặc chỉ theo dự án).
   - *Hệ quả:* Chọn A giữ tiện lợi mặc định nhưng vẫn linh hoạt ép model mạnh hơn cho task khó hoặc đổi model giữ tính độc lập QA/CTO; chọn B đơn giản hơn nhưng thiếu linh hoạt khi gặp task phức tạp.
7. **Q7 (`OL-2026-12-08-C12`) — Khi model đã chọn cho vai không khả dụng (hết quota / không hỗ trợ / lỗi):**
   - *Lựa chọn A (Khuyến nghị):* Tự dùng phương án dự phòng theo cấu hình (chọn model/acc khác hợp lệ trong cùng provider hoặc fallback đã khai báo mà vẫn giữ tính độc lập `author != qa != cto`, ghi log provider/model thực tế), chỉ chuyển sang `Chờ hồi hạn mức` nếu không còn phương án dự phòng hợp lệ.
   - *Lựa chọn B:* Dừng ngay và chuyển sang trạng thái chờ (`Chờ hồi hạn mức` / `Needs you`) không tự đổi model.
   - *Hệ quả:* Chọn A giữ luồng chạy liên tục nhưng vẫn bảo toàn ràng buộc độc lập QA/CTO; chọn B kiểm soát chi phí/model chặt tuyệt đối nhưng dễ dừng task giữa chừng.
