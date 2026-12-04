---
trigger: model_decision
description: "Nhãn bằng chứng và cách phát biểu đã/chưa kiểm chứng, ranh giới G0. Đọc trước khi báo cáo kết quả hoặc claim một điều đã chạy được."
---
# Kỷ luật bằng chứng và cách phát biểu claim

Luật dùng chung cho Claude và Codex. Canonical: `.agents/rules/evidence-and-claims.md`.

## EV-01 — Nguyên tắc cứng

```text
FILE EXISTS  !=  PRODUCTION BEHAVIOR EXISTS
IT COMPILES  !=  IT IS WIRED
I READ IT    !=  I TESTED IT
```

Không bao giờ báo "safe", "đã test", "all tests pass" khi chưa thực sự chạy hoặc quan sát. Thiếu bằng chứng là `NOT_VERIFIED` — **không** được coi là bằng chứng cho việc code đúng, cũng không phải bằng chứng code sai.

## EV-02 — Phân loại mức độ hiện thực của một hệ thống

Khi mô tả một hệ thống là "có", phải nói rõ nó ở mức nào:

| Nhãn | Nghĩa |
| --- | --- |
| `IMPLEMENTED_ACTIVE` | Code tồn tại **và** thực sự chạy trong điểm vào đang dùng |
| `IMPLEMENTED_DORMANT` | Code tồn tại nhưng không được gọi / không wire vào luồng đang dùng |
| `DESIGNED_ONLY` | Mới có thiết kế/tài liệu, chưa có code |
| `NEEDS_RUNTIME_OR_EDITOR_VERIFICATION` | Cần kiểm hành vi khi chạy hoặc bằng công cụ chuyên môn của dự án |

## EV-03 — Phân loại mức bằng chứng của một claim

| Nhãn | Nghĩa |
| --- | --- |
| `OFFICIAL_DOC_VERIFIED` | Đã tra tài liệu chính thức hiện hành của tool/SDK |
| `LOCAL_RUNTIME_VERIFIED` | Đã quan sát hành vi thật trên máy này (log, output lệnh, nội dung thực sự được load) |
| `STATICALLY_VERIFIED` | Đọc trực tiếp từ source/YAML/config, chưa chạy |
| `SUPPORTED_BUT_NEEDS_RUNTIME_PROOF` | Tài liệu nói khả thi, nhưng project chưa chứng minh bằng lần chạy thật |
| `NEEDS_EXTERNAL_VERIFICATION` | Cần bên thứ ba / hạ tầng ngoài để xác nhận |
| `NEEDS_EDITOR_VERIFICATION` | Cần công cụ chuyên môn để xác minh cấu hình hoặc tài sản của dự án |
| `NEEDS_RUNTIME_VERIFICATION` | Cần chạy thật trên môi trường áp dụng |
| `INFERENCE` | Suy luận, chưa xác minh |
| `NOT_VERIFIED` | Chưa kiểm tra |
| `OWNER_DECISION_REQUIRED` | Không phải câu hỏi kỹ thuật; owner phải quyết |
| `OPEN_QUESTION` | Chưa có quyết định |
| `INCORRECT_OR_OVERCLAIMED` | Phát biểu trước đây sai hoặc mạnh hơn bằng chứng |

Khi trạng thái tiến hoá của bằng chứng có ích, dùng thang: `DESIGNED` → `IMPLEMENTED` → `STATICALLY_REVIEWED` → `LOCALLY_TESTED` → `INTEGRATION_TESTED` → `LOAD_TESTED` → `PRODUCTION_VERIFIED`.

## EV-04 — Runtime thắng static khi mâu thuẫn

Khi kết luận rút từ đọc tĩnh (source, scene YAML) mâu thuẫn với bằng chứng runtime đã có (log Console, hành vi quan sát được trong game), **không** được chọn kết luận tĩnh chỉ vì nó hợp lý hơn. Dừng lại và xin bằng chứng runtime cụ thể (**nguyên văn log**, không phải diễn giải).

Đọc tĩnh đủ mạnh để **loại trừ** một giả thuyết (chứng minh điều gì đó không thể xảy ra, ví dụ một hàm không được gọi ở đâu cả). Nó **không** đủ mạnh để **xác nhận** một giả thuyết chống lại bằng chứng runtime trái ngược.

## EV-05 — Kết nối runtime cần bằng chứng đúng lớp

Vết gọi trong mã, cấu hình và việc gọi qua điểm vào thực tế chứng minh các lớp khác nhau. Ghi rõ đã xác nhận lớp nào, revision nào và đường chạy nào.

## EV-06 — Nhãn trong tài liệu kiến trúc

Giữ nguồn, mốc kiểm và mức bằng chứng cho từng kết luận. Khi thay đổi hành vi, cập nhật phần tài liệu liên quan và nguồn dẫn.

## EV-07 — Bằng chứng theo môi trường

Kiểm bằng fixture, bản đóng gói cục bộ và môi trường triển khai cho kết luận khác nhau. Chỉ ghi đã xác minh trên môi trường thực sự chạy, nêu hệ điều hành, cấu hình và dữ liệu kiểm cần thiết.

## EV-08 — Báo cáo phạm vi kiểm chứng, 5 Cấp độ Kiểm thử & Trạng thái trung thực (`OL-2026-12-02-A23`, `OL-2026-12-04-A14`)

Nêu revision, lệnh, mã thoát, số ca, bằng chứng (`userAction`, `beforeState`/`afterState`, `realComponents` vs `mockedComponents`) và bước chờ Owner. Phân biệt rành mạch **5 cấp độ kiểm thử** và không dùng cấp độ thấp để tuyên bố cấp độ cao đã `PASS`:

| Cấp độ kiểm thử | Mục tiêu | Mock / Stub / Fixture | Phạm vi chứng minh |
|---|---|---|---|
| **1. Unit Testing** | Logic hàm/validator/parser cô lập, tất định | Được phép dùng đúng mục đích | Không chứng minh tích hợp hay production |
| **2. Integration Testing** | Hợp đồng giữa các module/tầng gần nhau, fault injection | Được phép ở ranh giới ngoài phạm vi | Không chứng minh hành trình người dùng cuối |
| **3. System Testing** | Đường thực thi thật của ứng dụng/server/DB/CLI/runtime | **Cấm** đi vòng ranh giới thật đang kiểm | Hành vi hệ thống trong môi trường thật |
| **4. End-to-End (Real User Journey)** | Thao tác người dùng thật từ điểm vào đến kết quả cuối + F5/restart | **Cấm tuyệt đối** cho tiêu chí `REAL_RUNTIME` | Nghiệp vụ người dùng thực tế hoạt động |
| **5. Owner UAT** | Xác nhận sản phẩm của Owner (OAuth/MFA/thiết bị thật/trải nghiệm) | Không thay thế kiểm thử kỹ thuật bắt buộc | Phê duyệt cuối của Owner (`UAT_PENDING` cho tới khi Owner xác nhận) |

Phân biệt rành mạch các trạng thái sau khi báo cáo từng AC hoặc chức năng:

| Trạng thái | Ý nghĩa bắt buộc | Được tính `PASS` nghiệm thu? |
|---|---|---|
| `PASS` / `FIX_VERIFIED` / `FULL_ACCEPTED` | Đã chạy kiểm chứng thật đúng môi trường, đúng verifier và đúng revision ứng viên | Có |
| `FAIL` | Đã chạy và quan sát sai hành vi / sai ngưỡng | Không (chặn) |
| `PARTIAL` | Mới kiểm một phần luồng hoặc mới qua vài ca đơn lẻ | Không (cấm gộp thành `PASS` toàn bộ) |
| `MOCK_VERIFIED` | Chỉ chạy bằng mock / API fixture / stub | Không cho tiêu chí yêu cầu `REAL_RUNTIME` |
| `NOT_RUN` | Chưa thực thi kiểm thử | Không (chặn) |
| `ENV_UNAVAILABLE` | Thiếu CLI, dịch vụ, thiết bị hoặc môi trường chạy thật | Không (chặn, báo trung thực blocker) |
| `UAT_PENDING` | Cần thao tác thật của Owner (OAuth/MFA/thiết bị thật/tài khoản thật/production) | Không tự ký thay Owner |

- `QA_PASS` trong một phạm vi kiểm thử **không** đồng nghĩa toàn bộ chức năng/sản phẩm đã được nghiệm thu.
- **Nguyên tắc bất biến Real User Journey (`OL-2026-12-04-A14`):** **Cấm** bỏ qua kiểm thử `REAL_RUNTIME` bắt buộc để tiết kiệm quota, token, thời gian hoặc tài nguyên — dùng lượt kiểm chứng thật ngắn gọn, có mục tiêu thay vì né kiểm thử hoặc thay bằng fixture. **Cấm** gọi trực tiếp handler/API rồi tuyên bố thao tác GUI `PASS`, **cấm** đánh đồng compile/HTTP 200/exit 0/khởi chạy tiến trình với nghiệp vụ hoàn thành, và **cấm** chuyển kiểm thử kỹ thuật bắt buộc sang Owner UAT.
- **An toàn dữ liệu thật:** Vẫn **cấm** sửa/xóa hủy hoại tài khoản thật, kho dữ liệu đang chạy của Owner hoặc tài nguyên sản xuất; dùng bản sao cô lập hợp lệ cho kiểm chứng thật và chỉ ghi `ENV_UNAVAILABLE` / `UAT_PENDING` khi thực sự thiếu quyền/môi trường hoặc thuộc thao tác chỉ Owner mới làm được.

## EV-09 — Không tin báo cáo của agent trước như tin bằng chứng

Báo cáo của một agent (kể cả của chính bạn ở lượt trước) là **claim**, không phải evidence. Khi review hoặc tiếp nối công việc: đọc lại repository thật. Migration report / summary không thay thế được việc audit lại từ đầu.

## EV-10 — Lớp bằng chứng của cải tổ Harness

| evidenceClass | Phạm vi kết luận được phép |
|---|---|
| `VALIDATOR_DETERMINISTIC_TEST` | Hành vi validator tất định với ca có oracle |
| `RUNTIME_SYSTEM_VERIFICATION` | Luồng sản phẩm thực đã chạy trong môi trường ghi rõ |
| `LIVE_LLM_BEHAVIOR_EVAL` | Hành vi lượt LLM thật trên đúng kịch bản và mẫu đã đo |
| `GENERALIZATION_HELD_OUT_EVAL` | Kết quả trên ca mới ngoài tập dùng để phát hiện và sửa |
| `OWNER_UAT_PENDING` | Tiêu chí còn chờ Owner thao tác và xác nhận |

Ghi lớp, revision, nguồn, cỡ mẫu và phạm vi kết luận theo từng AC. Bốn mươi unit test chỉ chứng minh các validator đã thử. Chín lượt LLM chỉ cho kết quả `BOUNDED_SCENARIO_SAMPLE_ONLY` trên ba kịch bản đã đo. Cấm ngoại suy từ hai bộ này thành tuyên bố toàn bộ Agent đạt 90% độ tin cậy.
