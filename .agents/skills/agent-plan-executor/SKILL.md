---
name: agent-plan-executor
description: Thực thi Specialist/Engineering theo QualityContract trong Allowed Files, tuân thủ InPlaceBranchLease/Hardware Mutex và đăng ký bằng chứng đa phương thức sha256 trên Multi-Agents-Harness.
---

# Agent Plan Executor — Specialist & Engineering (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## 1. Khởi động & Ranh giới trước khi ghi

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, ngữ cảnh mã (`C80`), `QualityContract` (`AC-1..N` + `Rubric` qua `harness_contract_get`) và các thẻ `ExperienceMemory` của guild (`01..12`).
2. Tự do thiết kế giải pháp kỹ thuật/nghệ thuật tối ưu (*Thin Rules*), nhưng chỉ sửa tệp sau khi Pha 2 `QualityContract` đã khóa (hoặc Grant `PHASE_2` đã duyệt) và nằm đúng trong `Allowed Files` (cấm `scope = "."`; sidecar `.meta` đi kèm được tự ghép cặp; thiếu quyền tệp phải dừng báo `BLOCKED`).
3. Trên workspace `IN_PLACE_BRANCH_LEASE`: xác nhận nhánh Git `!= main` và `!= master`, giữ đúng Hardware Mutex (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`) và truyền `HARNESS_LEASE_TOKEN` khớp `Library/AntigravityBridgeV2/harness_lease.json`. Trên Windows PowerShell 5.1 chỉ dùng `;` + `$LASTEXITCODE`; trình kiểm DB/Docker/ACID phải viết bằng Python `3.12+` (`uv`); test Unity chạy qua Editor đang mở (`unity_run_tests_live`) để không chạm trần Virtual Commit `~37.5 GiB`.

## 2. Thực thi, Cổng Anti-Mock & Bằng chứng `sha256`

1. **Với Backend Go / SQLite / React (`Multi-Agents-Harness`):**
   - Đặt `GOTOOLCHAIN=auto`; giữ khóa đơn-lượt (`active_run_id`), đối chiếu `(session_id, run_id, qa_round_id, revision)` và ghi `change_log` CDC trong cùng transaction SQLite ngắn; không giữ `writeMu`/tx khi chờ I/O hay tiến trình ngoài.
   - Đồng bộ `npm run sqlc` (khi đổi queries/migration mới trong `shippedMigrations`) và `npm run api` (khi đổi DTO/routes); chạy `go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`.
2. **Với các Guild Sản xuất (`01..12`) & Cổng `AntimockGate`:**
   - Tuyệt đối không thêm `[Ignore]`, `t.Skip`, `.skip`, `.only`, không gắn mock/fake/stub vào `PlayMode`/`Live`/`UAT`, và không để báo cáo test `total == 0`.
   - Tạo và đăng ký đầy đủ bằng chứng đa phương thức bắt buộc (`harness_evidence_register`) gắn `sha256` + `verified_revision` khớp revision hiện tại: contact sheet 6 góc (`contact_sheet_6view`), `wireframe` / `uv_checker`, Vision 8 góc Blender `5.2.6 LTS` (`blender_viewport_8view`), dải phim 8 khung URP (`urp_filmstrip_8frame`), độ lệch âm thanh ms (`audio_sync_report`), ảnh & telemetry PlayMode/Standalone `1920x1080` (`playmode_screenshot`, `vram_fps_profile`), hoặc báo cáo tranh chấp 16 luồng `SERIALIZABLE` (`acid_race_report`).
3. Cập nhật `progress.md` / báo cáo kết quả trung thực; tuyệt đối không chạy `git commit` hay `git push` khi chưa có lệnh duyệt rõ ràng từ Owner.
