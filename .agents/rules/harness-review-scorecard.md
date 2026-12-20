# Harness Review Scorecard (G1–G10 — Go / SQLite / Board & 12-Guild Studio DAG)

Bảng chấm nghiệm thu độc lập theo triết lý **Thin Rules, Thick Verifiers** trên **Multi-Agents-Harness** trước khi bàn giao mốc.

| Cổng | Nội dung kiểm định độc lập | Ngưỡng `PASS` |
| --- | --- | --- |
| **G1 Quy trình & Độc lập 4 cực** | Đọc đủ hồ sơ dự án và **đọc trọn `L1..EOF` (+ 1-hop)** mọi tệp mã nguồn/hợp đồng được kiểm định (cấm `Keyhole Auditing` cắt mảnh -> `BLOCKED`); giữ `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); độc lập 4 cực `(Executor, QAVerifier, BlackBoxHacker, CTO)`; nhánh `!= main/master`; tệp mới đạt trần `<= 800` dòng (miễn trừ codegen/lockfile) | Đúng vai, `0` Keyhole Audit, `0` tự `git commit`/`git push` |
| **G2 Compile & Codegen** | `GOTOOLCHAIN=auto go build ./...` + `ao-spike.exe`, `npx tsgo --noEmit`, đồng bộ `sqlc` / `openapi.yaml` + `schema.ts` (hoặc Roslyn `/warnaserror` & Blender `5.2.6 LTS` lock) | Exit `0`, `0` warning/drift |
| **G3 Test cô lập & Anti-Mock** | Suite mục tiêu (`store`, `harnessloop`, `controllers`, `daemon`, `httpd`, `mcpserver`, `review`, `skillassets`, `vitest`) + `AntimockGate` (`antimock.go`) | 100% `PASS`, `0` skip/focus/UAT-mock, `total > 0` |
| **G4 Hồi quy, Lease & Mutex** | Fence `QARoundID`, `STALE`, restart recovery, `InPlaceBranchLease` (`!= main/master` + thu hồi `harness_lease.json`), khóa tuần tự `gpu:host`/`blender:host`/`unity:<root>`, merge an toàn (`.meta`, `AA`, `UnityYAMLMerge.exe`, binary fail-closed) | Đủ ca biên theo Plan |
| **G5 Shift-Left `QualityContract`** | Khóa `QualityContract` (`AC-1..N` + `Rubric` + `antiMockRule`) ở Pha 2 trước mọi lượt ghi của Specialist; chấm độc lập từng AC | Mọi `AC-1..N` bắt buộc đạt |
| **G6 Phạm vi & Sidecar `.meta`** | `git status -s` & diff khớp `Allowed Files` của node/guild (cấm `scope = "."`), áp đúng `ignore_globs` + ghép cặp `.meta`; không đụng repo chính khi merge | `0` tệp vượt phạm vi |
| **G7 An toàn tĩnh & Cô lập Red-Team** | Không giữ `writeMu`/tx SQLite khi chờ I/O; giữ sandbox chỉ đọc + allowlist MCP reviewer; Pha 5 Red-Team chỉ thấy `SurfaceManifest.json`; `autonomy_mode` chỉ Owner đổi & chặn trên LAN | `0` lỗ hổng ranh giới |
| **G8 Bằng chứng `sha256` & Chưng cất** | Đủ `harness_evidence_artifacts` khớp `sha256` + `verified_revision` (contact sheet 6 góc, Blender 8 góc Vision, URP 8-frame filmstrip, audio ms sync, `1920x1080` FPS/VRAM, 16-thread ACID race) + chưng cất Pha 6 vào `ExperienceMemory` (`01..12`) | Bằng chứng khớp SHA, đồng bộ hồ sơ |
| **G9 Finding QA & Red-Team PoC** | Đối chiếu toàn bộ vòng `QA_VERIFIER`, `CTO_RUNNING` và `BLACKBOX_REDTEAM` (`attackVector` + `pocSteps`) | `0` lỗi P1 / PoC tái hiện còn mở |
| **G10 `REAL_RUNTIME` & Multimodal UAT** | Smoke test Board `REAL_RUNTIME` trên `AO_DATA_DIR` cô lập (live SSE 10 sự kiện `change_log` không F5) và/hoặc Pha 4 Integrated UAT `1920x1080` qua `PlaytestAutomationAgent` + `Cua` | Đạt luồng sống end-to-end |
