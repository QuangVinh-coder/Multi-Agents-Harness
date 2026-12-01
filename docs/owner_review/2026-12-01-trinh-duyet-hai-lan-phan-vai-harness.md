# Trình duyệt hai phần sửa Harness theo X25

> Tóm tắt từ: `docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md`

Ngày 01/12/2026 lúc 10:38 +07:00, Gate 7 đã đạt trên đúng bản Plan có SHA-256 `30E30242BC1EBB666F389D4B5FD2C409F086AD803B71BD50B5818039F93F6CF5`. Đây là hồ sơ trình duyệt phạm vi trước X28. Theo X28, luồng Company được đưa vào phạm vi đồng bộ chung. [Kết quả Gate 7](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x25-gate7.md)

## 1. Phạm vi sửa

| Phần sửa | Kết quả cần thấy | Phạm vi |
|---|---|---|
| Cấp quyền | Phân công hợp lệ qua API dù tỷ lệ giữa các hãng khác 70/30. Cả hai lượt thử giữ việc chặn slot khai sai hãng hoặc model. | 2 tệp. `ROLE-03A` |
| Cổng Company | Còn một tiêu chí bắt buộc thiếu bằng chứng thì giữ mốc chờ. Kết quả ký đúng người và đúng revision vẫn phải qua bước đối chiếu tiêu chí. | 5 tệp. `ROLE-06` |

## 2. Cách xử lý làn cũ và nghiệm thu

- Giữ biên nhận lịch sử. Với làn cũ đang mở, gắn danh sách tiêu chí đã duyệt rồi ký lại trên đúng revision. Nếu đang tích hợp dở, giữ tệp và nhật ký để đối soát.
- Kiểm kỹ thuật hai phần sửa trên ứng viên của từng làn trước tích hợp. Đợt kiểm lại trên gói thật theo X24 vẫn ở Plan riêng, gồm thao tác **Add Account** đến khi Harness nhận đúng hồ sơ Antigravity.

## 3. Bảng phân công đề xuất

| Vai | Model và effort | Trách nhiệm |
|---|---|---|
| Điều phối | Codex 6.2 Astra · medium | Giữ khóa và điều phối hai phần sửa. |
| Lead Company và Lead Harness | Codex 6.2 Sol · xhigh | Đồng ký hợp đồng hai bên trước khi giao sửa. |
| Executor theo làn | Codex 6.2 Sol · high | Sửa và bàn giao đúng phạm vi từng làn. |
| QA độc lập | Codex 6.2 Sol · high | Chạy hồi quy và báo từng tiêu chí trên đúng ứng viên. |
| CTO độc lập | Codex 6.2 Astra · medium | Kiểm revision, bằng chứng và quyền tích hợp. |

X26 xác nhận bảng phân công `all-codex`. X27 mở riêng làn cổng Company.

## 4. Trạng thái hiện tại

Ngày 01/12/2026 lúc 11:01 +07:00, hai Lead đã rà hợp đồng và xác định cần anh xác nhận cách tích hợp lần đầu. Cổng trên cây chính hiện là bản cũ. Đề xuất dùng bản ứng viên đã kiểm và khóa mã băm để chạy cổng trước khi ghi bản sửa vào cây chính. Lần tích hợp bản sửa dùng đường Company CLI có sẵn, chế độ `CLI_LEGACY`. Bộ test vẫn kiểm cả đường CLI và đường tích hợp vật lý có binding.

- Làn `ROLE-06`, phạm vi 5 tệp và các vai độc lập trong bảng.
- Nhánh `agents/branches/fix/lane1-company-acceptance-x27/codex-gpt-6.2-sol-high`.
- SHA-256 hợp đồng làn `3621766866dee69c6c45eca345e08e72a0e7b26843eb00cf32b2f43f3dbe5b75`.

Phương án trên là đề xuất tại mốc X27. Phạm vi mới theo X28 đang được cập nhật trong Plan phân vai. Cây mã chưa đổi, M4.1 còn chờ nghiệm thu trên đúng gói.
