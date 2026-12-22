# Harness Execution Contract — V2 (*Thin Rules, Thick Verifiers*)

Hợp đồng thực thi tối thiểu cho Specialist và Engineer trên **Multi-Agents-Harness V2** và **12-Guild Studio**: tự do sáng tạo giải pháp tối ưu, nhưng bắt buộc vượt qua 100% cổng tiền-thực-thi, 5 Bản lề chống lách luật V2 + Quyết định #6 và kiểm chứng 2 tầng dưới đây.

## 1. Tiền-Thực-Thi (`Pre-Execution Impact Audit`), Đọc Trọn Tệp & Khóa Pha 2

1. **Đọc trọn tệp (`Smart L1..EOF` + 1-hop) & Cấm cắt lát `read_file`:** Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, `QualityContract` (`AC-1..N` + `Rubric`) và `ExperienceMemory` (`.harness/experience/<guild_id>.md`). Mọi tệp nguồn/hợp đồng/test trong phạm vi sửa phải đọc liền mạch `L1..EOF` (+ 1-hop caller/callee) — **cấm truyền `StartLine`/`EndLine` nhỏ hơn khung `800` dòng** (miễn trừ đóng: autogen `schema.ts`/`openapi.yaml`/`gen/*`/lockfile). Giữ tệp mới `<= 500` dòng (trần cứng `<= 800`, `.agents/**/*.md <= 600`); khi thêm **`> 30` dòng** hoặc tính năng/handler mới vào tệp **`>= 700` dòng**, **`BẮT BUỘC tách` (`Step 0 Split`)** (`0` đổi hành vi, giữ nguyên chữ ký & `.meta` GUIDs).
2. **`Pre-Execution Impact Audit` (`studio_impact_audit.go`):** Trước khi ghi tệp đầu tiên, bắt buộc rà đủ tác động chéo (DTO/OpenAPI/TS, SQLite tx/lock/CDC, mutex/cleanup, nhánh `!= main/master`, `ProtectedVerificationGlobs`). Nếu yêu cầu còn `>= 2` cách hiểu ảnh hưởng hành vi/UX, phải hỏi rõ hoặc báo `BLOCKED_WITH_EVIDENCE` (`SPEC_AMBIGUOUS`/`NEEDS_CLARIFICATION`).
3. **Shift-Left Lock theo `preset`:**
   - **`preset=standard` / `full-studio`:** BẮT BUỘC Pha 2 `QualityContract` đã khóa cứng trước mọi lượt ghi Specialist (không dùng `Grant PHASE_2` thay thế).
   - **`preset=quick`:** Chỉ được ghi khi Grant `PHASE_2` đã được duyệt.
   - Mọi tệp ghi phải nằm gọn trong `Allowed Files` của node/guild (cấm `scope = "."`; sidecar `.meta` tự ghép cặp).
4. **`InPlaceBranchLease` & Hardware Mutex:** Xác minh nhánh Git `!= main` và `!= master` (không đổi tên nhánh ngầm), giữ đúng mutex (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`) và `HARNESS_LEASE_TOKEN` khớp `Library/AntigravityBridgeV2/harness_lease.json`. Test Unity chạy qua Editor đang mở (`unity_run_tests_live`) tránh tràn Virtual Commit `~37.5 GiB`.

## 2. 5 Bản lề chống lách luật V2 + Quyết định bảo mật #6

- **Bản lề 1 + Quyết định #6 (`ProtectedVerificationGlobs` & Holdout):** Tuyệt đối không sửa tệp kiểm định thuộc `ProtectedVerificationGlobs` (`DENY > ALLOW` thắng `Allowed Files`; khóa chết cấp guild & AST-reject YAML chèn `allowProtectedVerificationWrite`). Ngoại lệ duy nhất là per-session Owner-loopback grant `allow_protected_verification_write` (ép `0` khi Auto-Approve/Zero-Touch; không bao giờ mở `.agents/packs/**` & `.harness/policy/**`). Không tạo/chạm Holdout Suite ngoài `projectRoot`.
- **Bản lề 2 (Sandbox, Red-Team & `POL-02`):** Không vượt ranh giới chỉ đọc/sandbox, giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), không chạm token OAuth Antigravity.
- **Bản lề 3 (Trusted Evidence `producer` & `sha256`):** Cấm giả mạo `producer` (`403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`); bằng chứng Lớp 2 (Pha 4 / `SubmitQA`) phải do `harness_runner` hoặc `independent_qa` đóng dấu `sha256` thật trên đĩa (bằng chứng `executor`-only bị chặn bởi `ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER`).
- **Bản lề 4 (`BLOCKED_WITH_EVIDENCE`):** Khi gặp tắc môi trường/thiếu đặc tả, nộp ngay `POST .../harness-review/report-blocked` (`ENV_BLOCKED` | `SPEC_AMBIGUOUS` | `NEEDS_CLARIFICATION`, `0` phạt đếm lỗi) — tuyệt đối cấm tự bịa/giả `PASS`.
- **Bản lề 5 (`SliceLimits`):** Giữ diff trong ngưỡng `maxFilesPerNode` và `maxDiffLines` của Pack (`warn` | `enforce`).

## 3. Anti-Mock, Negative Proof & Bằng chứng Đa phương thức

- **Anti-Mock (`antimock.go`), Negative Proof & `0 = FAIL`:** Cấm `[Ignore]`, `t.Skip`, `.skip`, `.only`, xóa test ngoài scope, mock/fake/stub trong `PlayMode`/`Live`/`UAT`, hoặc `total == 0`. Mọi cổng bảo vệ/kiểm định phải chứng minh 2 chiều (nhét vi phạm → ĐỎ; gỡ → XANH); lệnh quét `0` file hoặc chạy `0` test là **FAIL**.
- **Bằng chứng cứng theo Guild (`harness_evidence_register`, khớp `sha256` & `verified_revision`):** `03`/`04` (`contact_sheet_6view`, `wireframe`/`uv_checker`, `blender_viewport_8view` Blender `5.2.6 LTS`, rest-pose `0°`, 1 `LODGroup`, 3 `combatWindows`); `05` (`urp_filmstrip_8frame`, offscreen `Camera.Render()` `SRP Batcher == 0`); `06` (`audio_sync_report` `FFmpeg ebur128` + `librosa`); `07`/`10` (`playmode_screenshot` & `vram_fps_profile` `1920x1080` focused VRAM `< 3.5 GiB`); `08` (`acid_race_report` 16-luồng `SERIALIZABLE` Python `3.12+` `uv`); `10`/Pha 5 (`redteam_poc` thuần từ `SurfaceManifest.json`).

## 4. Chuẩn Go / SQLite / Shell & Kiểm Chứng 2 Tầng Bắt Buộc

- **Shell & SQLite/API:** PowerShell 5.1 chỉ dùng `;` + `$LASTEXITCODE` (cấm `&&`, `||`, `rm -rf`, `head -n`, `grep`); Go luôn đặt `GOTOOLCHAIN=auto`. Không giữ `writeMu`/tx SQLite khi chờ I/O; đối chiếu `(session_id, run_id, qa_round_id, revision)` và ghi `change_log` trong cùng tx ngắn; không sửa migration đã merge (`shippedMigrations` + `npm run sqlc`); đổi DTO/route phải chạy `npm run api`.
- **Kiểm chứng 2 tầng bắt buộc (cấm `"or"`):** Mọi thay đổi UI/UX, Orchestrator/DAG, Board/Inspector/Settings, Daemon, Packs/AccessGate, CLI/IPC bắt buộc đạt **CẢ HAI**:
  1. **Tầng 1 (Cô lập):** `go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, `vite build` + Anti-Mock (`total > 0`, `0` skip/only) + Negative Proof.
  2. **Tầng 2 (`REAL_RUNTIME` UAT E2E):** Chạy trên `ao-spike.exe` + Electron/browser thật trên `AO_DATA_DIR` cô lập (`POL-02`, ảnh chụp màn hình + log sống + live SSE không F5) hoặc engine/app thật theo Pack. Thiếu Tầng 2 = **`BLOCKED`**, cấm báo `PASS`.
- **Git Safety:** Cập nhật `progress.md` trung thực, đóng sạch tiến trình tạm, và **không bao giờ** chạy `git commit`/`git push` khi chưa có lệnh tường minh từ Owner.
