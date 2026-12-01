# Plan kiểm thử lại các chức năng Harness

> **TRẠNG THÁI: DRAFT** — Soạn theo X15, cập nhật phạm vi kiểm lại theo X24. Chờ khảo sát, Gate 7 và duyệt thực hiện.

## Mục tiêu và phạm vi

Kiểm lại mọi cơ chế đã nghiệm thu còn áp dụng, trên cùng gói Harness và đúng nghiệp vụ hiện hành. Bao phủ các mốc trong [hồ sơ nghiệm thu](../CONTEXT_CONTINUITY.md#1-lịch-sử-chặng-đã-hoàn-tất--được-owner-nghiệm-thu-accepted) và các đợt ghi riêng trong [sổ Owner](../owner-log/2026-11.md). Theo [X24](../owner-log/2026-12.md#ol-2026-12-01-x24--đưa-quy-trình-phân-vai-vào-luồng-chạy-và-kiểm-nghiệm-thu-ở-đợt-riêng), lập hai bảng riêng trên đúng gói đã khóa revision và mã băm. Bảng thứ nhất ghi các mốc Owner đã nghiệm thu và tiêu chí còn hiệu lực. Bảng thứ hai ghi các Plan đã phát hiện sai sót cần nghiệm thu lại, bắt đầu từ M4.1/2B với `AC-M4-17`. Từng tiêu chí ghi kết quả từ lượt kiểm này và dẫn hồ sơ gốc. Owner chốt từng mốc theo bằng chứng của bảng tương ứng.

### Gate 0 — Căn cứ và cách lọc tiêu chí

| Nguồn | Dùng để xác định |
|---|---|
| [Ba Plan đã đóng](README.md#completed--đã-nghiệm-thu) và [hồ sơ bàn giao](../owner_review/README.md) | Danh mục chức năng gốc, tiêu chí, quyết định nghiệm thu và ca đã từng chạy. Bổ sung hồ sơ M1.5/RN Pilot, Rules v2, đợt siết control plane theo sổ Owner. |
| [Luật phân vai hiện hành](../../.agents/rules/control-plane-governance.md), [Company workflow](../../.agents/rules/company-workflow.md), [sổ tháng 12](../owner-log/2026-12.md) | Kết quả hợp lệ hiện nay và căn cứ đánh dấu các tiêu chí đã thay thế. |
| [Ca E2E M2](../../Tools/AgentHarness/test/test_harness_end_to_end.mjs), [ca trình duyệt](../../Tools/AgentHarness/test/test_browser_interface.mjs), [kiểm gói sạch](../../Tools/AgentHarness/scripts/clean_room_smoke_test.mjs) | Vị trí phải kiểm kỹ giả lập và assertion cũ. Một ca có thể kiểm nhiều tiêu chí, vì vậy đối chiếu từng assertion và đường chạy. |
| [Điều tra 2B và hồ sơ M4.1](../handoff/2026-11-28-codex-readable-harness.md#kiểm-lại-nghiệm-thu-m41), [cổng tích hợp Company](../../.agents/skills/agent-orchestrate/scripts/company_merge.mjs) | Tái hiện trường hợp chữ ký hợp lệ nhưng tiêu chí bắt buộc còn thiếu; kiểm vết từ báo cáo QA đến quyết định chốt gói. |

Lập bảng đối chiếu từng tiêu chí, ghi mốc gốc, quyết định thay đổi nếu có, hành vi mong đợi hiện nay và ca kiểm. Giữ kiểm mọi chức năng còn hiệu lực. Mục đã thay thế hoặc đã bỏ có căn cứ thì đưa ra khỏi mẫu số nghiệm thu và gỡ chính assertion hoặc kịch bản cũ tương ứng khỏi bộ kiểm đang dùng khi được cấp quyền. Bảo toàn các assertion còn giá trị trong cùng ca và giữ lịch sử, biên nhận cũ để truy vết.

**Ví dụ.** Gỡ kỳ vọng ép tỷ lệ 70/30. Giữ kiểm tạo task một lần, phân vai đúng miền và chặn khai provider sai. Thêm ca phân vai theo chính sách Live Usage hiện hành. Nếu đường cấp grant vẫn từ chối phân công hợp lệ vì tỷ lệ cũ, ca theo nghiệp vụ hiện tại ghi `FAIL`. Khi chưa rõ quyết định nào áp dụng hoặc hai nguồn hiện hành mâu thuẫn, báo xung đột và giữ ca chờ xác minh, không tự chuyển sang danh sách bỏ.

### Gate 1–3 — Phạm vi kịch bản và cách chạy

| Mốc | Nhóm hành vi cần kiểm lại |
|---|---|
| **M1.5/RN Pilot, Rules v2 và đợt siết công cụ điều phối** | Thực thi cần grant thì thiếu grant phải chặn. Đổi hồ sơ vẫn giữ đủ lineage, tác giả không tự ký. Khôi phục sau gián đoạn không gọi lại việc đã hoàn tất. Lệnh không treo khi thiếu credential. Watchdog giữ tiến trình hợp lệ, thoát đúng khi vượt điều kiện; không tiêu trùng lượt, không trùng mã sổ Owner. Sửa revision hoặc báo cáo sau ký thì chặn tích hợp. Kiểm phần cơ chế còn dùng trong Harness; hiện không có bản chạy RN độc lập trong repo. |
| **M2** | Mở launcher ngoài repo; đăng nhập, đăng xuất, thu hồi phiên; phân quyền; mở dự án, truyền đúng luật/skill xuống lane; gửi trùng không sinh việc trùng; chữ ký đúng revision; dữ liệu cũ nâng cấp và lưu đủ sau restart; đối chiếu manifest và biên nhận. |
| **M2.1/M2.2** | Replay đúng sự kiện và phân biệt số 0 với dữ liệu thiếu; so sánh review hai bên kèm điểm lệch; đổi hồ sơ theo quota và giữ mốc; chặn duyệt lại sau khi revision đổi; Remote Bridge, KeepAwake và xác nhận lặp; giọng nói tiếng Việt tạo ticket nháp, chặn chạy trước xác nhận. |
| **M3.1 Foundation** | Chọn thư mục dữ liệu hợp lệ trên máy không có ổ D; cổng mặc định bận; mở hai lần chỉ một tiến trình ghi. Cô lập workspace, không chép secret. Đồng bộ và hoàn tác khi có sửa tay hoặc tiến trình chết giữa chừng. Đối chiếu byte cũ, dữ liệu nhị phân và nhật ký phục hồi. |
| **M3.2 Orchestration** | Quota đúng hồ sơ và đúng cửa sổ có số đo; số đo thiếu được thể hiện rõ. Giữ hồ sơ vật lý giữa hai dự án; Hủy một lượt không đụng lượt khác; phục hồi Orchestrator không dispatch trùng. Kiểm SSE, dọn lịch sử không mất hoặc nhân đôi dữ liệu, Startup Doctor, policy/preset, biên nhận giữa CLI và app. |
| **M3.3 Stacks và Chat-First** | Mở Git, Plastic và thư mục thường; giữ đúng dự án, tài khoản và lịch sử khi A → B → A hoặc restart. Kiểm adapter và đầu ra build trên dự án mẫu. Mode, model, effort và preset thực sự tới máy chủ, trạng thái worker và hỏi quyết định hiện đúng phiên. |
| **M3.3 UX** | Bấm chọn thư mục Windows, thấy hộp thoại thật, chọn đúng và hủy sạch. Add Account theo luồng đang áp dụng, giữ đúng hồ sơ khi đổi dự án; Usage làm mới đúng tài khoản. Rules & Skills giữ hai nguồn trùng mà không ghi đè; resize/composer và lịch sử sau F5. Remote trên 4G, QR thật, đăng nhập và tắt truy cập. |

**Làn kiểm gói và nền.** Cố định revision nguồn, mã băm gói, manifest, dữ liệu cũ mẫu và cấu hình đã duyệt. Đóng gói và kiểm ở thư mục sạch. Dùng hồ sơ thử đúng quyền, có bản sao để kiểm nâng cấp hay khôi phục. Dò đủ các bộ kiểm trong [thư mục test hiện hành](../../Tools/AgentHarness/test), gồm E2E, Foundation, Orchestration, Stacks, UX API, CDP, nhóm test chat/diff liên quan và các scanner. Chạy ca mức module từ đúng nguồn dùng để dựng gói. Chạy ca hành vi bàn giao từ launcher của chính gói đó. Ghi nhận suite thiếu hoặc đổi tên trước khi công bố kết quả.

**Làn trình duyệt và thiết bị.** QA thao tác từ giao diện Harness trên gói được giao, dùng Edge/Chrome headless CDP qua loopback theo IDE-07. Owner thao tác phần cần GUI Windows, xác thực của hãng, mic hoặc điện thoại thật. QA chuẩn bị kịch bản và ghi bằng chứng sau thao tác; ghi cửa sổ usage mà tài khoản thực sự có. Chạy các ca từng lọt trước khi chạy toàn bộ. Driver giả lập dùng cho lỗi mạng, quota, crash và biên dữ liệu có kiểm soát. Mỗi ca thật cần đúng điểm vào sản phẩm và bằng chứng kết quả.

**Làn quy trình ký.** Kiểm grant, lineage, chữ ký, revision, kết quả bắt buộc thiếu và phát hành gói. Ghi lỗi khi chữ ký và mã băm đều đúng nhưng máy hoặc quy trình vẫn chốt một tiêu chí chưa chạy. Kiểm red qua trạng thái hiện hành và dùng kết quả làm đầu vào Plan sửa phù hợp, giữ Plan kiểm thử tập trung vào quan sát và kết luận.

Phạm vi ghi của QA dự kiến là ma trận, báo cáo và bằng chứng được phép lưu, cùng các ca kiểm cần sửa để bám nghiệp vụ mới nếu được duyệt ở lần mở thực hiện. Lập danh sách tệp cho từng lane sau khi xác minh code và nguồn. Phát hiện sai hành vi sản phẩm thì tách finding, giao theo phạm vi sửa đã được duyệt. Plan này chạy độc lập với đồ thị và Plan phân vai.

### Gate 4 — Trạng thái và tình huống biên

Track 2 vì quét nhiều module và hành trình người dùng. `TIER_C` cho dữ liệu, quyền, grant, ký và tích hợp. `TIER_B` cho luồng chính, tài khoản, browser và Remote. Ca bắt buộc được xác định theo tiêu chí.

| Tình huống | Kết quả trong ma trận |
|---|---|
| Ca đã chạy đúng gói, thiết bị và cách kiểm yêu cầu | `PASS` hoặc `FAIL` theo hành vi quan sát; có log hoặc bằng chứng thao tác. |
| Thiếu thiết bị, profile, quota, môi trường hoặc kết quả cần người dùng xác nhận | `CHƯA KIỂM` kèm lý do. Mục bắt buộc vẫn mở. |
| Gói sai hash hoặc fixture thay cho bước bắt buộc chạy thật | Bằng chứng không đủ để chốt tiêu chí. Lưu nguồn kết quả để truy vết và kiểm trên đúng gói. |
| Tiêu chí cũ bị quyết định mới thay thế | `LOẠI KHỎI PHẠM VI` kèm quyết định và ca kiểm mới nếu hành vi còn tồn tại. |
| Code đi ngược nghiệp vụ hiện tại | `FAIL` trên ca theo nghiệp vụ hiện hành; ghi bước tái hiện, ảnh hưởng và đầu mối xử lý. |
| Tiêu chí bắt buộc còn mở nhưng QA/CTO ký qua | Báo lỗi cổng nghiệm thu. Gói vẫn chờ xác minh, dù đã có biên nhận tích hợp. |

### Gate 5 — Đầu ra và điều kiện kết thúc

| Mã | Điều kiện đạt |
|---|---|
| `RETEST-01` | Mỗi tiêu chí đã nghiệm thu có một dòng truy vết, được giữ hoặc loại có căn cứ. Không bỏ sót các mốc ngoài chỉ mục, không dùng hành vi code hiện tại làm căn cứ bỏ tiêu chí. |
| `RETEST-02` | Báo cáo ghi đúng gói và dữ liệu thử, điểm vào, thao tác, kết quả thực tế và bằng chứng của từng ca. Chạy đủ ca hồi quy còn áp dụng trên gói đó. |
| `RETEST-03` | Có bằng chứng Windows/CLI/thiết bị thật cho các mục bắt buộc tương ứng. Log ghi rõ bước nào do QA chạy và bước nào Owner trực tiếp xác nhận. |
| `RETEST-04` | Kiểm trường hợp chữ ký hợp lệ nhưng thiếu AC bắt buộc, bằng chứng sai revision hoặc sai gói, và AC thuộc mốc khác. Dùng ca từ [Plan phân vai](2026-12-01-plan-harness-roles-and-conflicts.md). Kiểm tiêu chí UI bằng thao tác thật đến kết quả cuối. Khi tiêu chí yêu cầu, dùng Windows, đăng nhập hãng, quota hoặc điện thoại 4G thật. Ghi `CHƯA KIỂM` khi thiếu bằng chứng và `FAIL` khi hành vi còn sai. |
| `RETEST-05` | Kết quả tổng hợp phân biệt chức năng đã nghiệm thu cũ còn áp dụng và tính năng đang phát triển. Chỉ trình kết luận đạt khi toàn bộ tiêu chí bắt buộc trong phạm vi đã `PASS`. |

### Gate 6–7 — Điều kiện trước khi mở thực hiện

Bản này chưa có Plan fix. Cần đọc trọn suite, phạm vi các bộ test, đường nạp dữ liệu và bằng chứng lịch sử liên quan. Xác nhận danh sách artifact và phương án dữ liệu thật với Owner trước khi giao ca cần môi trường bên ngoài. Researcher rà độc lập tiêu chí và phần bị loại, Planner cập nhật Plan, sau đó Orchestrator trình Owner trước khi cấp quyền. Chưa chạy lượt khảo sát hoặc Gate 7 chính thức.
