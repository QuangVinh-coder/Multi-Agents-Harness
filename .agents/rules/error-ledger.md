---
trigger: model_decision
description: "Cổng trước khi báo done và sổ lỗi đã gặp. Đọc trước khi báo một thay đổi là xong, và sau khi sửa một lỗi có bằng chứng."
---
# Cổng trước khi báo done và sổ lỗi dùng chung

Luật dùng chung cho mọi agent. Canonical: `.agents/rules/error-ledger.md`.
Part 1 là cổng phải qua trước khi báo một thay đổi là xong. Part 2 là sổ lỗi đã gặp: agent sửa một lỗi có bằng chứng phải thêm dòng ngay trong task đó (`team-workflow.md` TW-08). Các luật chuyên đề (`evidence-and-claims.md`, `codex-execution-contract.md` CE-07) vẫn áp dụng.

## Part 1 — Cổng trước khi báo "done"

### Thay đổi mã, tài sản hoặc cấu hình

1. Chạy kiểm cú pháp hoặc build và bộ test liên quan theo Plan.
2. Kiểm điểm vào bình thường nếu thay đổi hành vi. Khi cần môi trường bên ngoài hoặc thao tác Owner, ghi mã ca, kết quả mong đợi và trạng thái chờ xác minh.
3. Đối chiếu phạm vi tệp, cập nhật tài liệu liên quan và lưu log trước khi báo xong.

### Thay đổi control-plane / tài liệu

1. Chạy phép kiểm có trong checkout theo phạm vi. Đối chiếu thủ công Gates và metadata khi chưa có validator.
2. Mọi đường dẫn và tham chiếu mới trỏ tới file có thật.
3. Tự kiểm 4 trục (`team-workflow.md` TW-07) và nêu kết quả ra thành lời.

## Part 2 — Sổ lỗi đã gặp

[Các ghi nhận trước khi tách Harness](../../docs/history/2026-11-pre-standalone-error-ledger.md).

Định dạng dòng: `Ngày / agent | Triệu chứng | Nguyên nhân đã chứng minh | Cách phòng | Cách kiểm`. Chỉ ghi nguyên nhân **đã chứng minh**; nguyên nhân chỉ dựa trên ghi nhận của một phiên thì ghi rõ nguồn và nhãn bằng chứng. Không ghi phỏng đoán như fact.

| Ngày / agent | Triệu chứng | Nguyên nhân đã chứng minh | Cách phòng | Cách kiểm |
| --- | --- | --- | --- | --- |
| 2026-11-26 / nhóm M1 | Helper integrate cũ có thể ghi cả file ngoài brief hoặc ghi đè đích đã đổi. Research wrapper có thể tính fallback local là phản hồi provider | Đường Company khóa scope, baseline, QA và CTO theo hash. Runner yêu cầu lượt thật thành công | Giữ các ca từ chối và recovery trong bộ hồi quy | `node --test Tools/AIControlPlane/test-*.mjs`, biên nhận M1-CAPACITY và báo cáo research-02 |
| 2026-11-30 / Codex (X44) | Lượt Researcher trên kho Git bị chặn khi lấy baseline | Script gọi một công cụ trạng thái cố định cho mọi loại dự án | Dò VCS và đối chiếu chỉ mục, trạng thái, nội dung tệp thay đổi hoặc danh mục thư mục thường | Ca Researcher fingerprints trong `test_orchestration.mjs` và thử chụp trên gốc Main |
| 2026-11-30 / Codex (X51) | Luật và skill gán việc tìm nguồn cho Orchestrator | Lấy giới hạn truy cập web của một script làm quy định phân vai | Chốt quyền và trách nhiệm theo luồng Company, ghi giới hạn công cụ trong phần chạy script | So hai lượt với X51, rà lại dẫn chiếu phân vai và kiểm điều kiện khóa web trong `run_research.mjs` |
| 2026-11-30 / Codex (OL-2026-11-30-X53) | Agent có thể xin duyệt Pha 1 dù Company cho tự giao các lượt chỉ đọc | Team Workflow và hai skill giữ điều kiện cũ trái luật Company | Dẫn quyền giao việc về một mục trong luật Company | Rà câu bắt duyệt Pha 1 trong luật và skill, đối chiếu cổng duyệt Pha 2 |
| 2026-11-30 / Codex (OL-2026-11-30-X53) | TW-08 yêu cầu đi qua tệp quản trị skill vắng mặt | Dẫn chiếu bằng tên tệp chưa có đích trong checkout | Dẫn trực tiếp đến luật bảo trì và kiểm được cả tệp lẫn tiêu đề | Mở đích liên kết từ TW-08, rà lại tên tệp và nhãn cũ trong hướng dẫn |
| 2026-12-01 / Codex (X11) | Bấm nút chọn thư mục và không thấy hộp thoại trên laptop | Tiến trình picker đã tạo cửa sổ Browse For Folder nhưng hộp thoại không ở tiền cảnh, web không báo đang đợi | Cho hộp thoại có cửa sổ chủ hiển thị ưu tiên và báo chờ trong giao diện | Bấm nút trên Windows, thấy hộp thoại trước trình duyệt, chọn thư mục và đối chiếu ô đường dẫn. Kiểm Hủy và mở lại |

| 2026-12-01 / Codex (X31) | Quy trình cũ có thể tiếp tục gọi worker khi nguồn hạn mức chung với Orchestrator đã sát sàn, hoặc tự đổi hồ sơ sau lỗi quota | Luật chỉ nêu sàn 20% mà chưa đưa vào bước quyết định mở từng lượt. Skill vẫn hướng dẫn tự đổi hồ sơ, trái quyết định gác cơ chế xoay tài khoản | Áp dụng [chốt hạn mức](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) trước khi mở, nối hoặc thử lại | Đối chiếu lượt mở mới và nối phiên với các ca cùng nguồn, 5 giờ và 7 ngày lệch nhau, thiếu số đo, và 429 trước hoặc sau mốc hồi. Kiểm kết quả gọi hay chờ trong hồ sơ điều phối |

## Part 3 — Cập nhật sổ

- Thêm dòng mới ở cuối bảng, không sửa dòng cũ. Dòng hóa ra sai thì thêm dòng mới ghi `SUPERSEDED: <dòng nào>, lý do`.
- Cột "Cách kiểm" phải là thứ chạy hoặc quan sát được (lệnh, check validator, bước kiểm runtime), không phải "cẩn thận hơn".
- MAINTAINER chuẩn hóa câu chữ khi review, không đổi nghĩa.
