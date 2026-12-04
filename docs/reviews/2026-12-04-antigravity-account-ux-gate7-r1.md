<!-- model: codex:gpt-6.2-astra-high; conversation: 01a23ff3-4b7f-7af2-af45-fbaf4f437b60; read_only_verified: true; plan_sha256: b03b7da90c1bc03e7e1c1aded35a3eeda8435829cdb1b5f1bc51193f9d4783ff -->
# Báo cáo Gate 7 R1 — Plan cải tiến UX quản lý tài khoản Antigravity

- **Ngày:** 2026-12-04
- **Reviewer độc lập:** Researcher (`codex:gpt-6.2-astra-high`, khác model với Planner `gpt-6.2-sol`)
- **Plan SHA-256 đã rà:** `b03b7da90c1bc03e7e1c1aded35a3eeda8435829cdb1b5f1bc51193f9d4783ff`
- **Phán quyết:** `GATE_7_NEEDS_REVISION`

---

### R-01

Đúng SHA và đủ 29 REQ (`--verify-plan` `verified: true`). Phát hiện điểm lệch với Quyết định 3 của `OL-2026-12-04-A10`: tiêu đề thẻ phải luôn ưu tiên **Gmail + huy hiệu gói (`ULTRA`/`PRO`/`FREE`)** (và ô trống là `Ô trống #N — Chưa đăng nhập`), còn `nickname` là tên gợi nhớ bổ sung hiển thị kèm, không thay thế Gmail làm tiêu đề chính.

### R-02

1. **BLOCKER — Đầu ra build tĩnh `Tools/AgentHarness/frontend/dist/`:** `frontend/dist/` đang được Git theo dõi và `package_windows.mjs` sao chép trực tiếp vào gói Portable. Cần nêu rõ trong Plan quy trình build tĩnh `npm run build:frontend` tạo lại `Tools/AgentHarness/frontend/dist/` cho cùng revision trước Clean-Room Portable và QA/CTO.
2. **Standby Mode (`0` dự án mở):** `GET /wsl-environments`, `POST /inspect`, `POST /nickname`, `POST /wsl-bindings` và `DELETE /wsl-bindings/:id` phải dùng `requireWindowsSubsystemLifecycleOwner(token, input.projectId)` để hoạt động trọn vẹn ở Standby (không lỗi `ERR_PROJECT_MISMATCH`).
3. **D4 & D5:** Không đổi SQLite `user_version` (giữ `v30`); kiểm đồng bộ `nickname` qua cả `/wsl-environments/nickname` lẫn `/api/account-profiles/update`.
4. **D6:** Phân biệt rõ `NOT_SIGNED_IN` (xác nhận không có phiên) với `INSPECT_TIMEOUT` / `INSPECT_PARSE_FAILED` (không coi là ô trống để tái dùng).
5. **C80:** Hoàn tất danh sách tệp đã đọc trọn trong Gate 0.

### R-03

`GATE_7_NEEDS_REVISION` — Cần chỉnh các điểm R-01/R-02 rồi chạy lại `--verify-plan` và rà Gate 7 R2.
