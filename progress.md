# Progress — Nhật ký tiến độ Mốc 1 & M2-Slice-1 (`D:\Harness-Orchestrator-Lab`)

## Đã hoàn tất trước điểm dừng hiện tại
- **Mốc 1 (Assignment Grant & Board cơ bản):** Đã triển khai `harness_session_grants`, API `/api/v1/harness/grants`, chặn `409 HARNESS_GRANT_REQUIRED` trên `/send`, tắt `ProviderAgy` mặc định (`POL-02`), React Board + Inspector Grant Panel, `scripts/dev-harness.ps1` (`-Web` và Desktop Electron với `better_sqlite3.node` build cho VS 18).
- **Khảo sát & `/grill-me` Mốc 2:** Hoàn tất bản khảo sát 4 repo ([`docs/research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md`](docs/research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md)) và 2 vòng `/grill-me`, khóa bản Plan sửa `M2-Slice-1` tại [`docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`](docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md).
- **M2-Slice-1 khung nền (đợt 1, chưa nối CLI thật & các bản vá 1–5):**
  - Đã tạo migration `20261208185900000_harness_m2_review_loop.sql`, `harness_review_store.go`, `runner.go`, `coordinator.go`, `harness_review.go`, và cập nhật SSE/UI ban đầu.

## Kết quả test đã chạy (trước bản sửa Chặng 1–4)
- `go test ./internal/storage/sqlite/store -run "TestHarness(Grant|Review|Role)" -v`: **6/6 PASS**
- `go test ./internal/harnessloop/... -v`: **10/10 PASS**
- `go test ./internal/httpd/controllers -run "TestHarness" -v`: **2/2 PASS**
- `go build -o ..\ao-spike.exe ./cmd/ao`: **exit 0**
- `frontend`: `npm run typecheck` (`tsgo --noEmit`) và `npx vite build --config vite.renderer.config.ts`: **exit 0**
- Live E2E khung nền M2-Slice-1 (dùng `qa-submit` API): `QA_FAIL` → `QA_PASS` qua SSE, không còn polling 4s.

## Việc đang chờ (Chặn trước khi sửa code)
- **Chờ Owner duyệt `Allowed Files` và Plan 4 chặng trong `task_plan.md`** trước khi mở khóa triển khai Chặng 1 → Chặng 4 (chưa sửa mã sản phẩm, chưa commit/push).
