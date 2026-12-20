# Harness Execution Contract — *Thin Rules, Thick Verifiers*

Hợp đồng thực thi tối thiểu cho Specialist và Engineer làm việc trên **Multi-Agents-Harness** và các dự án **12-Guild Studio**: tự do sáng tạo giải pháp kỹ thuật/nghệ thuật tối ưu (không gò bó cách triển khai chi tiết), nhưng phải vượt qua 100% các cổng kiểm máy tính và bằng chứng đa phương thức dưới đây.

## 1. Khởi động, Khóa Pha 2 & Lease Phần cứng

1. **Đọc ngữ cảnh (`Smart L1..EOF`, `C80` & Experience Memory):** Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, đọc trọn `L1..EOF` (+ `1-hop` caller/callee `C80`) mọi tệp mã nguồn/hợp đồng/test thuộc phạm vi sửa (miễn trừ tệp tự sinh `schema.ts`/`openapi.yaml`/`gen/*`/lockfile), cùng `QualityContract` (`AC-1..N` + `Rubric`) và `ExperienceMemory` (`.harness/experience/<guild_id>.md`) trước khi sửa tệp. Giữ tệp mới mục tiêu **`<= 500` dòng** (trần cứng **`<= 800` dòng**; `.agents/**/*.md` **`<= 600` dòng**); khi sửa sâu tệp di sản `> 800` dòng thì tách phần mở rộng sang tệp con cùng package (`Step 0 Split`, `0` đổi hành vi, giữ nguyên `.meta` GUIDs).
2. **Shift-Left Lock & Phạm vi ghi:** Chỉ ghi tệp sau khi Pha 2 `QualityContract` đã khóa (hoặc Grant `PHASE_2` đã duyệt) và nằm gọn trong `Allowed Files` của node/guild (cấm `scope = "."`; tệp sidecar `.meta` đi kèm tệp hợp lệ được tự động ghép cặp; cần mở rộng scope phải dừng báo `BLOCKED`).
3. **`InPlaceBranchLease` & Hardware Mutex:** Trên workspace tại chỗ (`IN_PLACE_BRANCH_LEASE`), tuyệt đối chỉ thao tác khi nhánh Git `!= main` và `!= master`, nắm giữ đúng mutex phần cứng (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`) cùng token `HARNESS_LEASE_TOKEN` khớp `Library/AntigravityBridgeV2/harness_lease.json`. Luôn chạy test Unity qua Editor đang mở (`unity_run_tests_live`) thay vì mở tiến trình batchmode `Unity.exe` thứ hai gây tràn trần Virtual Commit `~37.5 GiB` trên Windows.

## 2. Cổng Anti-Mock & Bằng chứng Đa phương thức (`sha256`-Fenced Hard Evidence)

- **Luật Anti-Mock (`antimock.go`):** Cấm thêm cờ bỏ qua/lọc test (`[Ignore]`, `t.Skip`, `.skip`, `.only`), cấm xóa test hiện có ngoài scope, cấm đưa mock/fake/stub vào đường kiểm thử `PlayMode` / `Live` / `UAT`, và cấm báo cáo kết quả test có `total == 0`.
- **Bằng chứng cứng bắt buộc theo Guild (`harness_evidence_register`, khớp `sha256` & `verified_revision`):**
  - **3D & TechArt (`03`) / Rig & Anim (`04`):** Contact sheet 6 góc (`contact_sheet_6view`) + `wireframe` / `uv_checker`; vòng lặp Vision 8 góc chụp từ Blender `5.2.6 LTS` viewport (`blender_viewport_8view`); bảo toàn Custom Split Normals + Shape Keys, xương ngón tay rest-pose `0°`, 1 `LODGroup` gốc và khớp toán học 3 cửa sổ `combatWindows` (`Anticipation`, `ActiveOrImpact`, `Recovery`).
  - **VFX & Rendering (`05`):** Dải phim 8 khung hình render thật trong URP (`urp_filmstrip_8frame`) và biên dịch shader qua offscreen URP `Camera.Render()` (`SRP Batcher == 0`).
  - **Audio (`06`):** Báo cáo độ lệch mili-giây âm thanh–va chạm (`audio_sync_report` từ `FFmpeg ebur128` + `librosa` so với cửa sổ `ActiveOrImpact`).
  - **Gameplay & UI (`07`) / QA & Perf (`10`):** Ảnh chụp PlayMode / Standalone `1920x1080` (`playmode_screenshot`) và hồ sơ hiệu năng (`vram_fps_profile`: cửa sổ được focus tiền cảnh, đạt ngưỡng FPS & Dedicated VRAM `< 3.5 GiB`).
  - **Netcode & Backend (`08`):** Báo cáo kiểm thử tranh chấp 16 luồng `SERIALIZABLE` chạy bằng Python `3.12+` (`uv`) (`acid_race_report` — không viết trình chạy DB/Docker bằng PowerShell để tránh lỗi Defender AMSI).
  - **Black-Box Red-Team (`10` / Pha 5):** Hồ sơ khai thác hộp đen tái hiện được (`redteam_poc`: `attackVector` + `pocSteps`) xây dựng thuần túy từ `SurfaceManifest.json`.

## 3. Chuẩn Go / SQLite / Shell & Hồ sơ

- **Shell & Host:** Trên Windows PowerShell 5.1 chỉ nối lệnh bằng `;` và kiểm tra `$LASTEXITCODE` (cấm `&&`, `||`, `rm -rf`, `head -n`, `grep`). Với Go luôn đặt `GOTOOLCHAIN=auto`.
- **SQLite & API Contract:** Không giữ `writeMu` hoặc transaction SQLite mở khi chờ tiến trình ngoài, lượt agent hay dọn Reviewer; đối chiếu `(session_id, run_id, qa_round_id, revision)` và ghi `change_log` CDC trong cùng transaction ngắn. Không sửa migration đã merge (thêm mới vào `shippedMigrations`, chạy `npm run sqlc`); khi đổi DTO/route phải chạy `npm run api` cập nhật đồng bộ `openapi.yaml` và `frontend/src/api/schema.ts`.
- **Hai lớp kiểm chứng & Git Safety:** Tách bạch rõ bằng chứng test cô lập (`go build ./...`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, `vite build`) với `REAL_RUNTIME` trên `AO_DATA_DIR` cô lập / engine thật. Luôn giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), cập nhật `progress.md` trung thực và **không bao giờ** chạy `git commit` hay `git push` khi chưa có lệnh duyệt rõ ràng từ Owner.
