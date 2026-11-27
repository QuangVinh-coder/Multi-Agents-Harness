<!-- model: Gemini 4 Neon (High); conversation: 5a3bb6de-504e-455c-abc3-9fc9dfcfed1a; read_only_verified: true -->

# Báo cáo rà soát độc lập

Đối chiếu Plastic và hash file pending trước/sau lượt chạy đạt. Provider chỉ nhận gói dữ liệu qua stdin.

### R-01

- **Claim:** EC-M2-12 (Budget Circuit-Breaker <15%) chưa xử lý trường hợp usedPct === null (Antigravity LIVE_MODELS_ONLY) hoặc probe lỗi 503, chưa định nghĩa công thức ghép 2 cửa sổ 5h/7d của Codex, và thiếu ràng buộc kiểm tra COOLDOWN_429 / cập nhật author_lineage_json khi AUTO_ROTATE.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:144, :148, :150
- **Severity:** BLOCKER
- **Suggested Plan Change:** Bổ sung trực tiếp vào EC-M2-12 và Ca 13: (1) khi usedPct === null hoặc probe liveVerified === false thì không so sánh số học (tránh lỗi JS null < 15 gây chặn oan 429) mà trả circuitBreakerAction: "SKIPPED_UNKNOWN_QUOTA" kèm ghi audit; (2) tính effectiveRemainingPct = Math.min(remaining5h, remaining7d) và chốt rõ so sánh chặt < threshold (mặc định 15, validate 1..95); (3) khi AUTO_ROTATE phải loại các slot đang COOLDOWN_429 hoặc có effectiveRemainingPct < threshold, đồng thời nối slot mới vào author_lineage_json để bảo toàn bất biến chống tự duyệt EC-M2-05.

### R-02

- **Claim:** EC-M2-14 (#1 Remote Control Bridge) chưa chốt ranh giới mạng với Loopback Guard (EC-M2-08), gán cứng tên host máy cá nhân (desktop-ki1h1jr-quantum-spark) và đường dẫn ngoài repo (C:\Users\Vinh\Scripts\SmartKeepAwake_Worker.ps1), đồng thời thiếu các ca biên lỗi/xung đột duyệt từ xa.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:19, :125, :146, :152, :170, :207
- **Severity:** BLOCKER
- **Suggested Plan Change:** Chốt trong EC-M2-14 và HARNESS-API-CONTRACT-v1.2 trước khi mở M2.2: (1) khẳng định HTTP server vẫn bind cứng 127.0.0.1 (giữ nguyên EC-M2-08), mọi lệnh từ xa đi qua cầu nối/tunnel cục bộ của agy remote-control; (2) tham số hóa keepAwakeStatePath và cơ chế inject probe thay vì assert cứng "desktop-ki1h1jr-quantum-spark" hay đường dẫn C:\Users\Vinh\... để clean_room_smoke_test.mjs chạy độc lập máy; (3) bổ sung ca biên cho POST /api/remote/approve: 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH khi trùng idempotencyKey nhưng khác payload, 409 khi target đang ở DRAFT hoặc đã trôi candidateRevision, hỗ trợ decision APPROVE/REJECT, và trạng thái UNAVAILABLE/STALE khi agy remote-control chưa đăng ký hoặc keepawake_state.json thiếu/hỏng/PID đã tắt.

### R-03

- **Claim:** EC-M2-15 (#5 Voice-to-Ticket tiếng Việt) nêu hỗ trợ "upload ghi âm 20–30s / transcript giọng nói offline" nhưng mâu thuẫn với ràng buộc kiến trúc không cài package ngoài và không khai báo công cụ STT cục bộ, đồng thời thiếu các ca biên input/vòng đời DRAFT.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:20, :153, :171, :208, :212, :256
- **Severity:** RISK
- **Suggested Plan Change:** Làm rõ ranh giới kỹ thuật M2.2 cho #5: Web Speech API (vi-VN) chỉ xử lý mic trực tiếp trên trình duyệt; với luồng upload tệp ghi âm 20–30s cần nêu rõ hoặc dùng STT CLI cục bộ có sẵn được khai báo trong hợp đồng, hoặc chỉ lưu metadata tệp âm thanh + yêu cầu kèm transcript/trả 422 tường minh khi thiếu STT (không giả lập chuyển âm). Bổ sung vào EC-M2-15 và Ca 16 các ca biên: transcript rỗng/nhiễu (400), giới hạn dung lượng payload/tệp, tiếng Việt không dấu, confirm-draft trên task không ở trạng thái DRAFT (409), và hành động hủy nháp (DISCARDED).

### R-04

- **Claim:** EC-M2-11 (#2 Replay & Usage Timeline Debugger) chỉ mô tả nhánh thuận, thiếu kiểm tra an toàn đường dẫn tệp (path traversal), chống nhân đôi bản ghi khi nạp lại (idempotent ingest) và chịu lỗi dòng JSONL hỏng / phân biệt 0 với null.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:14, :149, :166, :204, :250
- **Severity:** RISK
- **Suggested Plan Change:** Mở rộng EC-M2-11 và Ca 12: (1) nếu POST /api/timeline/ingest nhận đường dẫn tệp transcript.jsonl / company-*, bắt buộc kiểm tra path.resolve nằm trong thư mục gốc được phép (trả 403 ERR_PATH_OUTSIDE_ALLOWED_ROOT nếu vượt biên); (2) đặt khóa chống trùng theo (task_id, candidate_revision, step_index/event_hash) để nạp lại nhiều lần không nhân đôi tổng tokens_used/duration_ms trong runComparison; (3) bỏ qua an toàn các dòng JSONL bị cắt cụt (trả kèm skippedMalformedLines) và bảo toàn giá trị số 0 khác null.

### R-05

- **Claim:** EC-M2-13 (#4 A-B Shadow Diff) thiếu quy tắc cho phát hiện bất đối xứng (chỉ 1 bên báo lỗi), không chặn 2 luồng lệch candidateRevision hoặc trùng provider, và chưa quy định vô hiệu hóa kết quả đã chốt (ADJUDICATED_BY_OWNER) khi diff thay đổi.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:16, :142, :151, :168, :206, :252
- **Severity:** RISK
- **Suggested Plan Change:** Bổ sung vào EC-M2-13 và Ca 14: (1) so khớp outer-join theo gateOrTopic sao cho mục chỉ có ở Gemini hoặc chỉ có ở Codex được đưa vào conflictItems (bên thiếu đánh dấu OMITTED); (2) từ chối (400/409) nếu 2 luồng trùng provider/actorId hoặc khác candidateRevision; (3) kiểm tra ownerApprovalOlId (/^OL-\S+$/) và xác nhận mọi conflictItems đều có quyết định khi adjudicate, đồng thời chuyển sang STALE_BY_DIFF nếu candidateRevision của task bị sửa sau đó (đồng bộ với EC-M2-04).

### R-06

- **Claim:** Kế hoạch SQLite Migration (EC-M2-07, G9) chưa bao phủ đủ cột liên kết project_id trên bảng tasks, chưa đánh giá rủi ro ràng buộc CHECK trên tasks.status khi thêm trạng thái DRAFT, và chưa kiểm thử tính idempotent khi mở lại DB đã migrate qua từng chặng M2.1 -> M2.2.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:68, :121, :145, :153, :164
- **Severity:** RISK
- **Suggested Plan Change:** Liệt kê tường minh toàn bộ cột cần kiểm tra PRAGMA table_info và ALTER TABLE (gồm cả project_id nếu tasks liên kết projects), xác nhận bảng tasks cũ không bị khóa CHECK(status ...) gây lỗi với 'DRAFT', đánh số PRAGMA user_version theo chặng (M2 -> M2.1 -> M2.2), và bổ sung trong Ca 10 bước đóng/mở lại DB cũ 2 lần liên tiếp để chứng minh migration idempotent không lỗi duplicate column.

### R-07

- **Claim:** Lộ trình tách 2 chặng M2.1 -> M2.2 thiếu bước cấp Assignment Grant ở Chặng M2.2, dùng chung một đường dẫn biên nhận tích hợp (receipt.json) gây nguy cơ ghi đè lịch sử M2.1, và có bất nhất nội bộ về findings G1/G8 cùng thiếu docs/owner-log/2026-11.md trong danh mục C80.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:22-55, :103-104, :184-193, :203, :232, :249
- **Severity:** RISK
- **Suggested Plan Change:** (1) Thêm bước cấp Assignment Grant cho TASK-2026-1126-HARNESS-M2-2 và bước cập nhật STATUS.md/handoff/owner_review vào Step 3; (2) tách tên tệp biên nhận tích hợp, QA và CTO theo từng chặng (ví dụ *-m21-receipt.json và *-m22-receipt.json) trong AC-M2-05; (3) giải trình rõ nội dung G1 và G8 (hoặc gỡ khỏi dòng 249 nếu CTO chỉ mở 3 finding G5, G7, G9) và bổ sung docs/owner-log/2026-11.md vào mục Files read in full (C80).

### R-08

- **Claim:** Ràng buộc cứng "đúng 10 file" trong Tools/AgentHarness/** có nguy cơ gây phình đơn tệp quá lớn (harness_engine.mjs đã 980 dòng và app.js đã 834 dòng trước khi thêm 5 tính năng #1..#5), làm tăng rủi ro lỗi chỉnh sửa dưới giới hạn maxTurns: 4 của Coding Executor.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:11, :42, :45, :85-95, :241, :262, :275, :280
- **Severity:** RISK
- **Suggested Plan Change:** Đặt ngưỡng rà soát tại Cổng Nghiệm Thu giữa chặng (M2.1 -> M2.2): nếu harness_engine.mjs hoặc app.js vượt ~1.200 dòng sau M2.1, đề xuất Owner nới Allowed Files sang các mô-đun con gọn trong Tools/AgentHarness/src/core/ (như timeline.mjs, shadow_diff.mjs, remote_bridge.mjs, voice_ticket.mjs) trước khi triển khai M2.2; nếu giữ nguyên 10 tệp, cần chia khối hàm rõ ranh giới và dự phòng tăng maxTurns khi cần.

### R-09

- **Claim:** Cách tách 2 chặng M2.1 (Plan fix 1 + #2 Replay Timeline, #3 Budget Circuit-Breaker, #4 A-B Shadow Diff) và M2.2 (#1 Remote Control Bridge, #5 Voice-to-Ticket) kèm Cổng Nghiệm Thu Owner ở giữa tách biệt hợp lý giữa nhóm tính năng lõi dữ liệu/kiểm soát nội bộ tất định và nhóm tính năng phụ thuộc ngoại vi OS/trình duyệt.
- **Evidence:** 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:11-20, :114-115, :248-256
- **Severity:** INFO
- **Suggested Plan Change:** Giữ nguyên cấu trúc 2 chặng có cổng nghiệm thu ở giữa, cập nhật 2 điểm BLOCKER (EC-M2-12, EC-M2-14) và 6 điểm RISK vào Plan & HARNESS-API-CONTRACT-v1.2 trước khi trình Owner duyệt mở Pha 2.

## Planner/reviewer kiểm chứng

- **R-01 (`BLOCKER` — `EC-M2-12` xử lý `usedPct === null`, công thức 2 cửa sổ 5h/7d của Codex và nối `author_lineage_json` khi `AUTO_ROTATE`):** **XÁC NHẬN 100%.** Đã cập nhật vào `EC-M2-12` trong Plan và `HARNESS-API-CONTRACT-v1.2`: (1) khi `usedPct === null` hoặc `liveVerified === false` thì không so sánh số học mà trả `circuitBreakerAction: "SKIPPED_UNKNOWN_QUOTA"` kèm ghi audit; (2) tính `effectiveRemainingPct = Math.min(remaining5h, remaining7d)` (hoặc `100 - slot.usedPct`) và kiểm tra `safeRemainingThresholdPct` trong khoảng `1..95` (mặc định `15`); (3) khi `AUTO_ROTATE` chỉ chọn slot không ở `COOLDOWN_429` và có `effectiveRemainingPct >= safeRemainingThresholdPct`, đồng thời nối slot mới vào `author_lineage_json`.
- **R-02 (`BLOCKER` — `EC-M2-14` giữ cứng Loopback Guard `127.0.0.1`, tham số hóa `keepAwakeStatePath`/`hostName` và các ca biên `/api/remote/approve`):** **XÁC NHẬN 100%.** Đã cập nhật vào `EC-M2-14` và `HARNESS-API-CONTRACT-v1.2`: (1) HTTP server vẫn bind cứng `127.0.0.1` (`EC-M2-08`), mọi kết nối điện thoại đi qua tunnel cục bộ của `agy remote-control`; (2) tham số hóa `keepAwakeStatePath` và `hostName` (mặc định đọc máy thật của Owner nhưng cho phép inject trong `clean_room_smoke_test.mjs`); (3) bổ sung kiểm tra `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`, chặn duyệt task còn ở `DRAFT` hoặc đã trôi `candidateRevision`, hỗ trợ `decision: 'APPROVE' | 'REJECT'`, và trả trạng thái `UNAVAILABLE` / `STALE` khi daemon chưa đăng ký hoặc PID trong `keepawake_state.json` không còn sống.
- **R-03 (`RISK` — `EC-M2-15` làm rõ nguồn STT cho `Voice-to-Ticket tiếng Việt` và các ca biên `DRAFT` / `DISCARDED`):** **XÁC NHẬN 100%.** Đã làm rõ trong `EC-M2-15` và `HARNESS-API-CONTRACT-v1.2`: trên trình duyệt dùng Web Speech API (`vi-VN`); với gói upload metadata âm thanh 20–30s mà không kèm `transcriptText` và không cấu hình STT CLI cục bộ thì trả `422 ERR_STT_TRANSCRIPT_REQUIRED` trung thực (không giả lập chuyển âm); hỗ trợ tiếng Việt có dấu và không dấu, từ chối transcript rỗng (`400 INVALID_VOICE_TRANSCRIPT`), chặn `confirm-draft` trên task không ở trạng thái `DRAFT` (`409 ERR_TASK_NOT_IN_DRAFT`), và hỗ trợ `POST /api/tickets/discard-draft` (`status: 'DISCARDED'`).
- **R-04 (`RISK` — `EC-M2-11` chống path traversal, idempotent ingest theo `(task_id, candidate_revision, step_index)` và chịu lỗi JSONL cắt cụt):** **XÁC NHẬN 100%.** Đã bổ sung vào `EC-M2-11` và `HARNESS-API-CONTRACT-v1.2`: kiểm tra `isWithin(allowedRoot, resolvedPath)` (`403 ERR_PATH_OUTSIDE_ALLOWED_ROOT`), đặt ràng buộc `UNIQUE(task_id, candidate_revision, step_index)` với `ON CONFLICT DO UPDATE` để nạp lại không nhân đôi `tokens_used` hay `duration_ms`, bỏ qua dòng JSONL hỏng kèm bộ đếm `skippedMalformedLines`, và bảo toàn số `0` khác `null`.
- **R-05 (`RISK` — `EC-M2-13` outer-join phát hiện bất đối xứng, chặn trùng provider/lệch revision và chuyển `STALE_BY_DIFF` khi trôi diff):** **XÁC NHẬN 100%.** Đã bổ sung vào `EC-M2-13` và `HARNESS-API-CONTRACT-v1.2`: dùng outer-join theo `gateOrTopic` (bên thiếu đánh dấu `OMITTED` và đưa vào `conflictItems`), trả `400`/`409` nếu 2 luồng trùng provider/actorId hoặc lệch `candidateRevision`, kiểm tra `ownerApprovalOlId` (`/^OL-\S+$/`) khi `adjudicate`, và tự động đổi `ADJUDICATED_BY_OWNER` sang `STALE_BY_DIFF` khi lane bị `mutateLaneDiff`.
- **R-06 (`RISK` — SQLite Migration idempotent, kiểm tra không có `CHECK(status)` chặn `'DRAFT'` và test mở lại DB cũ 2 lần):** **XÁC NHẬN 100%.** Đã kiểm chứng `Tools/AgentHarness/src/db/harness_db.mjs:44` (`status TEXT NOT NULL`, không có `CHECK` chặn `'DRAFT'`), liệt kê đầy đủ 4 cột `ALTER TABLE` (`tasks.project_context_json`, `tasks.draft_metadata_json`, `lanes.project_context_json`, `lanes.circuit_breaker_json`) và yêu cầu `Ca 10` đóng/mở lại DB cũ 2 lần liên tiếp để chứng minh tính idempotent.
- **R-07 (`RISK` — Bổ sung `docs/owner-log/2026-11.md` vào C80, làm rõ `G1`/`G8` và tách biên nhận M2.1 / M2.2):** **XÁC NHẬN 100%.** Đã bổ sung `docs/owner-log/2026-11.md` vào `### Files read in full (C80)`, giải trình rõ `G1` (trích dẫn `TW-10` dòng 78 chỉ áp cho file C#) và `G8` (`validate-control-plane.mjs` 48 PASS), đồng thời quy định bước cấp `Assignment Grant` và biên nhận cho cả M2.1 và M2.2.
- **R-08 (`RISK` — Cho phép tách mô-đun con dưới `Tools/AgentHarness/src/core/*.mjs` để tránh phình đơn tệp):** **XÁC NHẬN 100%.** Đã cập nhật mục `Scope` trong Plan để cho phép tách các mô-đun hỗ trợ gọn trong `Tools/AgentHarness/src/core/` (nằm trọn trong `AllowedPaths: ["Tools/AgentHarness/**"]`) khi cần giữ `harness_engine.mjs` và `app.js` dưới ngưỡng phức tạp.
- **R-09 (`INFO` — Cấu trúc tách 2 chặng M2.1 & M2.2 có cổng nghiệm thu ở giữa):** **XÁC NHẬN 100%.** Giữ nguyên cấu trúc 2 chặng và trình Owner duyệt Bảng phân công Pha 2.


