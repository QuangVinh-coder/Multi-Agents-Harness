# Trình duyệt làn đầu X29-A

> Tóm tắt từ: `docs/plans/2026-12-01-plan-harness-roles-and-conflicts.md`

Ngày 01/12/2026, Gate 7 đã đạt cho làn đầu của đợt đồng bộ X28. [Kết quả Gate 7](../research/2026-12-01-plan-harness-roles-and-conflicts/2026-12-01-x29-a-gate7.md)

## 1. Phạm vi

Trình cấp quyền cũ từ chối Researcher khi cấu hình đã chọn `all-codex`. Bản sửa đưa lần mở mới và nối phiên vào đúng preset đã giao, giới hạn lượt ở chế độ chỉ đọc. Phạm vi gồm hai tệp mã và một tệp test mới. Đây là điều kiện nền để các lượt khảo sát dùng đúng vai và model.

## 2. Kết quả cần kiểm

- Mở đúng lượt Researcher theo preset đã duyệt.
- Sai hoặc thiếu quyền thì dừng trước khi mở tiến trình hay trừ lượt.
- Cấp lại cùng một grant giữ đúng số lượt đã dùng. Nối phiên thiếu quyền hoặc không khớp phiên cũ phải dừng.
- Chạy qua CLI với executable thử cục bộ và giữ hồi quy cho grant cũ, M4-X23 và kiểm validator policy chung.

## 3. Bảng phân công all-codex

| Vai | Model và effort |
|---|---|
| Orchestrator, CTO độc lập | Codex 6.2 Astra · medium |
| Lead CLI, Lead policy | Codex 6.2 Sol · xhigh |
| Executor, QA độc lập | Codex 6.2 Sol · high |

## 4. Trạng thái thực hiện

Bản Plan có SHA-256 `7C7B6FEC18464C796D602413C65DC58369E84751114EE25F7640EF346BEDB400` đã qua rà độc lập. Owner đã duyệt Plan và bảng phân công theo X30. Hai Lead đang đối chiếu hợp đồng. Chưa mở nhánh Executor.
