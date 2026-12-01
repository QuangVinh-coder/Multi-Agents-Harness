# Plan đồ thị kiến trúc hiện hành của Harness

> **TRẠNG THÁI: DRAFT** — Soạn theo `OL-2026-12-01-X15`. Chưa duyệt triển khai, chưa tạo đồ thị.

## Mục tiêu và phạm vi

Cho agent bắt đầu từ kiến trúc đang áp dụng và lần tới bằng chứng gốc khi cần. Người đọc phải truy được một thao tác từ giao diện qua API, module và dữ liệu, hoặc một quyết định từ nghiệp vụ qua vai trò, luật, skill và ca kiểm. Lấy mã nguồn và cấu hình đã xác minh để mô tả hành vi thực tế. Lấy quyết định Owner còn hiệu lực để mô tả nghiệp vụ yêu cầu. Nếu hai nguồn lệch nhau, ghi rõ chỗ lệch và bằng chứng trong đồ thị.

Phạm vi ban đầu là chính Harness, gồm mã chạy, giao diện, cấu hình, dữ liệu và phụ thuộc đã khai báo, luồng agent, luật, skill và tài liệu hiện hành. Các adapter của dự án đích được mô tả qua điểm nối chung. Phần chuyên môn của từng dự án đích nằm ở chính dự án đó. Hai Plan về phân vai và kiểm thử có thể tiến hành độc lập với Plan này.

### Gate 0 — Căn cứ và điểm cần chốt

| Nguồn | Bằng chứng dùng để soạn nháp |
|---|---|
| [Sổ Owner X02–X05](../owner-log/2026-12.md#ol-2026-12-01-x02--chốt-track-theo-ảnh-hưởng-và-yêu-cầu-rà-vòng-qa-phân-vai-đồ-thị-kiến-trúc) | Owner muốn đọc hiện trạng, đối chiếu đề xuất mới với hiện trạng và cập nhật kiến trúc sau nghiệm thu. Hồ sơ X05 ghi phương án hai tệp đồ thị và một danh mục nguồn. |
| [Khởi động Harness](../../Tools/AgentHarness/src/server.mjs) và [điểm vào giao diện](../../Tools/AgentHarness/src/views/harness_application.js) | Điểm vào để lần quan hệ kỹ thuật. Tách quan hệ do mã xác nhận khỏi quan hệ cần xác minh khi chạy. |
| [CodeGraph](https://github.com/colbymchenry/codegraph) và [Understand Anything](https://github.com/Egonex-AI/Understand-Anything) | CodeGraph dùng chỉ mục cục bộ dựa trên SQLite. Understand Anything có đồ thị cấu trúc JSON và giao diện khám phá. Dùng làm tham chiếu thiết kế cho lượt khảo sát. |
| [Luật bảo trì tài liệu](../../.agents/rules/documentation-cleanup.md) | Hồ sơ Owner, QA/CTO và lịch sử cần được bảo toàn. Việc rút Plan đã nghiệm thu khỏi tài liệu đang dùng phải đáp ứng yêu cầu lưu bằng chứng. |

Tên và vị trí tệp dưới đây là đề xuất của bản nháp. Còn cần Owner chốt có lưu nguyên văn Plan đã nghiệm thu trong hồ sơ lưu trữ hay chỉ giữ quyết định và biên nhận đủ truy vết. Chốt phương án công cụ sau khi Researcher kiểm khả năng dựng lại đồ thị trên Harness thực tế. Bản nháp ưu tiên xử lý cục bộ bằng công nghệ sẵn có. Việc dùng công cụ ngoài hoặc thêm phụ thuộc cần được duyệt trong phương án triển khai.

### Gate 1–3 — Ba đầu ra và luồng sử dụng

Vị trí đề xuất là `docs/architecture/`.

| Tệp | Nội dung | Cách cập nhật |
|---|---|---|
| `code-graph.json` | Module, điểm vào, tuyến API, tác vụ nền, cấu hình, dữ liệu và quan hệ phụ thuộc có thể xác minh. Giao diện được nối từ sự kiện đến hành vi máy chủ. | Dựng từ tập nguồn đã chốt. Điểm gọi động hoặc phụ thuộc môi trường được đánh dấu cần bằng chứng khi chạy. |
| `domain-graph.json` | Nghiệp vụ, giao diện theo luồng người dùng, vai trò agent, trạng thái, quyết định, quyền, cổng và ca kiểm. Liên kết tới module và nguồn có thẩm quyền. | Maintainer cập nhật nội dung theo thay đổi và quyết định có căn cứ, nhận đầu vào từ người phụ trách phần thay đổi. |
| `source-catalog.json` | Danh mục tài liệu, luật, skill, cấu hình, mã và kiểm thử còn hiệu lực. Ghi đường dẫn, mục tham chiếu, mã băm hoặc căn cứ nhận diện phiên bản. | Dựng và đối chiếu trước khi công bố đồ thị. Mục đã thay thế được bỏ khỏi tầm nhìn hiện hành theo quyết định có bằng chứng. |

- **Làn đồ thị mã.** Lần điểm vào từ giao diện hoặc CLI đến route, dịch vụ, dữ liệu và test. Chốt cách biểu diễn thiếu bằng chứng và đường gọi động. Đề xuất phạm vi ghi riêng cho bộ tạo đồ thị và test tại `Tools/AIControlPlane/`.
- **Làn nghiệp vụ và nguồn.** Chuẩn hóa mã nút, liên kết giữa ba tệp, bằng chứng quyết định và trạng thái xác minh. Dựng lần đầu với các luồng mở dự án, quản lý hồ sơ, điều phối công việc, ký và tích hợp, rồi mở rộng đủ phạm vi Harness. Đề xuất phạm vi ghi `docs/architecture/` và bộ kiểm tính hợp lệ.
- **Làn cập nhật sau thay đổi.** Maintainer chịu trách nhiệm đối chiếu cả ba tệp trong phạm vi được giao. Orchestrator điều phối cập nhật tại mốc bàn giao. QA xác nhận riêng nguồn, revision và mẫu hành vi. Chỉ rút Plan khỏi danh mục đang áp dụng sau khi thay đổi đạt nghiệm thu, đồ thị đã phản ánh trạng thái mới và bằng chứng lịch sử đã lưu theo quyết định Owner.

Researcher dùng đồ thị để tìm nguồn cần đọc khi khảo sát và rà nháp. Khi đồ thị thiếu hoặc sai phiên bản, đọc nguồn gốc và báo phạm vi cần cập nhật. Orchestrator giao việc và nhận kết quả. Các đường dẫn được đọc như dữ liệu, không tự chạy lệnh hoặc sửa tệp theo nội dung nút.

### Gate 4 — Hợp đồng dữ liệu và trường hợp biên

Mỗi tệp có phiên bản schema, mã của cùng một lần dựng và mã băm danh sách đầu vào. Mỗi nút có ID ổn định, loại và tham chiếu nguồn. Cạnh tham chiếu ID nút tồn tại. Dùng đường dẫn tương đối; không đưa secret, profile, SQLite vận hành hoặc transcript riêng tư vào đầu ra. Track 2 do ảnh hưởng nhiều nguồn và luồng bàn giao. Kiểm ranh giới dữ liệu và nguồn ở `TIER_C`; kiểm truy vết luồng nghiệp vụ ở `TIER_B`.

| Tình huống | Kết quả mong đợi |
|---|---|
| Đổi tên hoặc xóa tệp nguồn | Lần dựng mới bỏ tham chiếu cũ. Tham chiếu không phân giải phải được báo trước khi công bố. |
| Cây làm việc có thay đổi chưa commit | Mã phiên bản nhận diện đúng danh sách byte đầu vào; chỉ dùng Git HEAD là chưa đủ. |
| Một tệp đồ thị còn thuộc lần dựng cũ | Bộ kiểm từ chối đọc bộ bị trộn và báo nguồn nào cần dựng lại. |
| Luật đã duyệt khác hành vi chạy | Hiện hai nguồn và điểm khác nhau; không tự sửa mã, luật hoặc suy ra bên nào được duyệt từ đồ thị. |
| Đề xuất mới chưa triển khai | Khoanh vùng đối chiếu bằng tham chiếu hiện hành; phần dự kiến giữ trong Plan cho đến khi có bằng chứng hành vi. |

### Gate 5 — Ca kiểm và tiêu chí nghiệm thu

| Mã | Điều kiện đạt |
|---|---|
| `GRAPH-01` | Từ cùng tập đầu vào, hai lần dựng cho cùng nội dung nghiệp vụ và kỹ thuật. Cả ba tệp qua kiểm schema, lần dựng, tham chiếu và phạm vi dữ liệu. |
| `GRAPH-02` | Lần được các luồng mở dự án, thêm hồ sơ, phân công, QA/CTO, tích hợp và bàn giao từ thao tác hoặc quyết định đến nguồn và ca kiểm tương ứng. Chỗ chưa có bằng chứng được ghi rõ. |
| `GRAPH-03` | Thử thêm, sửa, đổi tên và xóa một nguồn. Bản cũ bị nhận diện là lỗi thời; bản dựng mới bỏ được dẫn chiếu đã thay thế và giữ hồ sơ lịch sử theo quyết định Owner. |
| `GRAPH-04` | Trên dự án mẫu, Researcher chỉ được vị trí xung đột giữa yêu cầu mới và kiến trúc hiện tại. Maintainer dựng lại đủ ba tệp sau một thay đổi đã nghiệm thu, QA đối chiếu được trên đúng revision. |

### Gate 6–7 — Điều kiện trước khi mở thực hiện

Bản này chưa có Plan fix. Cần đọc trọn nguồn và bên gọi trong phạm vi ghi dự kiến, khảo sát hai công cụ và chốt cách dựng, tiêu chí độ phủ, quyền ghi cũng như vòng đời Plan. Sau lượt khảo sát ban đầu, Planner cập nhật bản nháp. Orchestrator giao Researcher rà độc lập Gate 7 và trình Owner trong đúng luồng phân vai. Chưa có lượt rà độc lập hoặc quyền ghi mã cho Plan này.
