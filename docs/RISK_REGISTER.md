# Sổ rủi ro — Multi-Agents-Harness

Tách riêng các mục rủi ro thuộc **Agent Harness** từ quá trình phát triển Chặng M3 (`OL-2026-11-27-A30`).

| Mã | Mức | Trạng thái | Mô tả | Cách xử lý / Kế hoạch đóng |
|---|---|---|---|---|
| `RK-030` | Trung bình | **ĐÃ KIỂM** | Khả năng va chạm tệp tạm `writeTempPath` cùng tên cùng tiền tố với inode ngoại lai trong `rollback_journal.mjs` | Đã đóng và có test hồi quy PASS trong Lát M3.2 (`test-m3-2-orchestration.mjs` `G4 RK-030`). |
| `RK-031` | Thấp | **ĐÃ KIỂM** | Ca biên `storage_janitor.mjs` khi nạp lại dòng trùng sau khi archive đã ở trạng thái `PRUNED` | Đã đóng và có 4 ca test hồi quy PASS trong Lát M3.3 (`test-m3-3-stacks.mjs` `RK-031`). |
| `RK-032` | Thấp (`TIER_A`) | **MỞ (Backlog M4)** | Cửa sổ TOCTOU rất hẹp trong `three_way_sync.mjs` nếu file trên Main bị thay đổi đúng giữa bước đọc kiểm tra và bước ghi atomic trong lúc Unity/IDE sửa song song | Ghi nhận qua `ARBITRATED_PASS` ở M3.3 Lane 1 (`OL-2026-11-27-A21`); dự kiến siết nốt trong **Đợt 3 (`M4.2` · Lane 3A)**. |
