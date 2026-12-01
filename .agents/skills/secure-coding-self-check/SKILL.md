---
name: secure-coding-self-check
description: Tự kiểm ranh giới dữ liệu, quyền, tiến trình và tài nguyên trước khi bàn giao Harness hoặc dự án đích.
---

# Tự kiểm an toàn trước khi bàn giao

Áp dụng [SC-01..16](../../rules/secure-coding.md) cho entry point đang thay đổi. Dùng lệnh kiểm của stack và Plan.

1. Lần theo đầu vào tới điểm thực thi hoặc ghi dữ liệu. Kiểm schema, giới hạn, danh tính, quyền và phạm vi dự án.
2. Đối chiếu thao tác đồng thời, gửi lặp, hủy và lỗi giữa chừng. Kiểm trạng thái tệp và dữ liệu sau yêu cầu.
3. Với đường dẫn và lệnh, dùng API có kiểm tra hàm mở tệp, gốc vật lý và argv riêng. Kiểm tài nguyên được thu hồi ở mọi đường kết thúc.
4. Kiểm dữ liệu nhạy cảm trong log, lỗi, đầu ra và gói phát hành. Với Harness chạy `node Tools/AIControlPlane/scan_secrets.mjs`.
5. Ghi revision, lệnh, kết quả và bước runtime vẫn cần Owner. Nếu phát hiện vấn đề ngoài phạm vi, ghi vị trí và bằng chứng vào báo cáo.
