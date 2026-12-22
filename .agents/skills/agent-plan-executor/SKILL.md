---
name: agent-plan-executor
description: Thực thi Specialist/Engineering theo QualityContract, Pre-Execution Impact Audit, 5 Bản lề V2, InPlaceBranchLease/Hardware Mutex và kiểm chứng 2 tầng REAL_RUNTIME trên Multi-Agents-Harness.
---

# Agent Plan Executor — Specialist & Engineering (Multi-Agents-Harness V2)

- **Luật tham chiếu:** [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## 1. Tiền-Thực-Thi (`Pre-Execution Impact Audit`), `Smart L1..EOF` & 5 Bản lề V2

1. **Đọc trọn tệp (`Smart L1..EOF` + 1-hop) & Cấm cắt lát `read_file`:** Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, `QualityContract` (`AC-1..N` + `Rubric` qua `harness_contract_get`), `ExperienceMemory` của guild (`01..12`), và đọc liền mạch `L1..EOF` (+ 1-hop caller/callee) mọi tệp mã nguồn/hợp đồng/test trong phạm vi sửa — **cấm truyền `StartLine`/`EndLine` nhỏ hơn khung `800` dòng** (chỉ miễn trừ autogen/lockfile). Tệp mới `<= 500` dòng (trần `<= 800`, `.agents/**/*.md <= 600`); thêm **`> 30` dòng** hoặc tính năng/handler mới vào tệp **`>= 700` dòng** **`BẮT BUỘC tách` (`Step 0 Split`)** (`0` đổi hành vi, giữ chữ ký & `.meta` GUIDs).
2. **`Pre-Execution Impact Audit`:** Trước khi ghi tệp đầu tiên, kiểm tra đủ tác động chéo (DTO/OpenAPI/TS, SQLite tx/lock/CDC, mutex/cleanup, nhánh `!= main/master`, `ProtectedVerificationGlobs`). Yêu cầu còn `>= 2` cách hiểu ảnh hưởng hành vi/UX phải hỏi rõ hoặc báo `BLOCKED_WITH_EVIDENCE` (`SPEC_AMBIGUOUS`/`NEEDS_CLARIFICATION`).
3. **Khóa Pha 2 theo `preset` & 5 Bản lề V2 + Quyết định #6:**
   - **`preset=standard`/`full-studio`:** Chỉ sửa tệp sau khi Pha 2 `QualityContract` đã khóa cứng; **`preset=quick`:** chỉ sửa khi Grant `PHASE_2` đã duyệt.
   - **Bản lề 1 + Quyết định #6 (`ProtectedVerificationGlobs` & Holdout):** Mọi tệp ghi phải nằm trong `Allowed Files` (cấm `scope = "."`) và không đụng `ProtectedVerificationGlobs` (`DENY > ALLOW`; không bao giờ sửa `.agents/packs/**` hay `.harness/policy/**` trừ khi Owner cấp ngoại lệ per-session loopback ngoài system globs); không chạm Holdout Suite ngoài `projectRoot`.
   - **Bản lề 2–5:** Giữ `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); không giả mạo `producer` bằng chứng (`403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`, bằng chứng Lớp 2 do `harness_runner`/`independent_qa` đóng dấu); dùng `POST .../harness-review/report-blocked` (`BLOCKED_WITH_EVIDENCE`, `0` phạt) khi tắc môi trường/thiếu đặc tả; tuân thủ `SliceLimits` (`maxFilesPerNode`, `maxDiffLines`).
4. **Lease, Mutex & Host Windows:** Trên `IN_PLACE_BRANCH_LEASE`, xác nhận nhánh `!= main/master` (không đổi tên nhánh ngầm), giữ Hardware Mutex (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`) và `HARNESS_LEASE_TOKEN` khớp `Library/AntigravityBridgeV2/harness_lease.json`. PowerShell 5.1 chỉ dùng `;` + `$LASTEXITCODE`; DB/Docker/ACID dùng Python `3.12+` (`uv`); Unity test dùng `unity_run_tests_live` tránh tràn Virtual Commit `~37.5 GiB`.

## 2. Kiểm chứng 2 Tầng Bắt Buộc, Anti-Mock & Negative Proof (Trước `[done]`)

1. **Tầng 1 — Build, Test Cô lập, Anti-Mock & Negative Proof:**
   - Với `Multi-Agents-Harness`: đặt `GOTOOLCHAIN=auto`, giữ `active_run_id`, đối chiếu `(session_id, run_id, qa_round_id, revision)` + ghi `change_log` trong cùng tx ngắn (không giữ `writeMu`/tx khi chờ I/O), đồng bộ `npm run sqlc` / `npm run api`, chạy `go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, `vite build`.
   - **Anti-Mock & Negative Proof:** Tuyệt đối cấm `[Ignore]`, `t.Skip`, `.skip`, `.only`, xóa test ngoài scope, gắn mock/fake/stub vào `PlayMode`/`Live`/`UAT`, hoặc `total == 0`. Mọi cổng bảo vệ/kiểm định phải chứng minh 2 chiều (nhét vi phạm → ĐỎ; gỡ → XANH); lệnh quét `0` file hoặc chạy `0` test là **FAIL**.
2. **Tầng 2 — `REAL_RUNTIME` UAT E2E Bắt Buộc (Cấm bỏ qua, thiếu = `BLOCKED`):**
   - **Với `Multi-Agents-Harness` (mọi thay đổi UI/UX, Orchestrator/DAG, Board/Inspector/Settings, Daemon, Packs/AccessGate, CLI/IPC):** BẮT BUỘC chạy trên `ao-spike.exe` + Electron/browser thật với `AO_DATA_DIR` cô lập (`POL-02`), chụp ảnh màn hình + thu log daemon/SSE sống (không F5; `ao preview` không thay thế).
   - **Với 12-Guild Studio (`01..12`):** Đăng ký đầy đủ bằng chứng đa phương thức khớp `sha256` & `verified_revision` (`contact_sheet_6view`, `wireframe`/`uv_checker`, `blender_viewport_8view` Blender `5.2.6 LTS`, `urp_filmstrip_8frame`, `audio_sync_report`, `playmode_screenshot` + `vram_fps_profile` `1920x1080` VRAM `< 3.5 GiB`, `acid_race_report` 16-luồng `SERIALIZABLE`).
3. Đóng sạch mọi tiến trình tạm, cập nhật `progress.md` trung thực kèm `file:dòng` và output lệnh vừa chạy; **tuyệt đối không** chạy `git commit`/`git push` khi chưa có lệnh duyệt từ Owner.
