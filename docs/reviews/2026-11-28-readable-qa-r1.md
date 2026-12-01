# Kiểm định độc lập vòng 1 cho chuẩn hóa mã Harness

Ticket `TASK-2026-1128-HARNESS-READABILITY`, quyết định `OL-2026-11-28-X04`. S4 là slot `qa`, Codex `gpt-6.2-sol/high`. Lịch sử tác giả của ứng viên gồm `foundation`, `app`, `tools`. S4 ghi bằng chứng tại tệp này.

- Candidate revision `f56cc12101db58f841105e69a989aadba6053ee6993b2246fd7884ef66c3ad5f`.
- Cây kiểm thử `%TEMP%/readable-1795824598858/candidate-f56cc12101db`. Baseline là bản chụp cây đã có R0–R4, gồm tệp chưa track, nằm trong `baseline` của cùng thư mục.
- Grant `readability-x04` ghi `TIER_C` và quyết định `OL-2026-11-28-X04`. Plan Gate 4 áp dụng mức này cho truy cập, định danh, remote, secret, ghi/hoàn tác và giao dịch. Tier A áp dụng cho trình bày và cách viết. [Plan đang áp dụng](../plans/2026-11-28-codex-readable-harness.md)

## Kiểm tra do S4 trực tiếp chạy

| Kiểm tra | Kết quả |
| --- | --- |
| SHA-256 từng tệp | 52/52 mục revision khớp. 60/60 mục danh mục source/test khớp, hash tổng `8017618b29ef849f697fb417e3d41cec6bf124664be0c1d9a44a6c3251bbd434`. Hai tệp rule/skill chép đè vào cây QA khớp bản Orchestrator. |
| `node --check`, Node 24.14.0 | 55/55 tệp JavaScript/ESM trong cây QA đạt. |
| `node Tools/AIControlPlane/scan-js-rules.mjs` | Baseline 34 tệp, ứng viên 35 tệp. Cả hai 0 blocker và 1 advisory cho cùng module engine. |
| `node Tools/AIControlPlane/scan-secrets.mjs --summary` | Baseline 183 tệp và ứng viên 184 tệp. Cả hai 0 chắc, 0 nghi vấn. |
| `node fs-contract.mjs <tree>` | Hai cây đạt. Xác nhận đọc thành công, file thiếu, lọc trước đọc, đối số sai, thứ tự callback ghi, dọn tệp tạm khi guard chặn, mặc định 5 lần thử và chạy lại guard trước thao tác thử lại. Fixture bổ sung do S4 chạy xác nhận không gọi `allowFile` với file thiếu/thư mục, chuyển nguyên lỗi của bộ lọc và chỉ gọi một lần khi đọc tệp được cho phép. |
| `node control-contract.mjs <tree>` | Hai cây đạt. Thư mục fixture riêng kiểm số thứ tự sổ Owner, giới hạn lượt theo grant, vòng revision/QA/pre-CTO/CTO/integration với hồ sơ thử. |
| `node static-contract.mjs <candidateTree> candidate` | 9 URL tài nguyên công khai 200, 2 URL controller phía server 404. Kiểm module mới, hai đường dẫn `/app.js` và `/views/app.js`, cùng hai export công khai. Chạy trên loopback với hồ sơ tạm và PATH rút gọn. |
| Import trực tiếp các module ứng viên và baseline | 31 bộ tên export cũ giống nhau. Hàm định dạng chat qua đường dẫn cũ và mới giữ cấu trúc kết quả cho chuỗi rỗng, tin nhắn thường và tin nhắn có cấu hình. Phần trăm sử dụng giữ bốn nhánh rỗng, `null`, `0` và tính từ phần còn lại. |

## Đối chiếu diff và tiêu chí

- `readTreeFile` giữ bốn trường hợp trong Gate 4, kiểm tệp thường trước khi gọi `allowFile`, rồi mới đọc nội dung. Giữ `mode: null` trên Windows và phép lấy bit quyền POSIX. Retry giữ ba mã lỗi tạm, số lần gọi tối đa và guard trước mỗi lần đổi tên. Các nhánh phân loại xung đột trong đồng bộ giữ thứ tự va chạm đường dẫn, đường dẫn không an toàn, đổi hoa/thường ở thư mục cha, rồi mới tính kết quả đồng bộ.
- Schema giữ phiên bản 24, luồng mở cơ sở dữ liệu cũ và giao dịch SQLite đồng bộ. Các thay đổi ở định danh tiến trình, cấp phép, xác thực repo, retry và sổ khôi phục được rà theo thứ tự thao tác và phía gọi. Tool CLI giữ ý nghĩa mã thoát và các trường JSON. Các câu lệnh test hợp đồng dùng tiến trình và dữ liệu fixture, kể cả hồ sơ cấp quyền.
- Allowlist bổ sung đích cố định `views/format_display.js`. Hai đường dẫn app giữ export cũ. Gói Windows vẫn sao chép thư mục `src`, chứa formatter mới. Luồng Host, Remote PIN/session và Bearer giữ vị trí kiểm. Nhánh SSE kiểm luồng hiện hành trước khi xử lý khung và giữ cơ chế hủy khi đổi dự án.
- So sánh diff cả bảy tệp test. Hai bộ hiện hữu thêm assertion cho URL formatter. Các thay đổi khác giữ assertion, fixture đầu vào và điều kiện gọi lại. Kiểm inventory Foundation vẫn băm từng tệp và so sánh cả đường dẫn. M3.2 dùng executable fixture cho các ca cần mô phỏng tiến trình provider.
- Sáu tệp rule/skill do Orchestrator sửa trên main được rà riêng. JSCC/VCS và skill ưu tiên ý nghĩa của hợp đồng, cho phép JSDoc dài theo hành vi và duy trì phạm vi viết mã của Executor. Rule bảo mật phân biệt quyền đọc tại máy, dữ liệu ghi log và tệp công bố qua Git. Quy tắc quyền commit/push vẫn theo AGENTS.md. Chỉ mục và AGENTS.md trỏ tới hai chuẩn. Những tệp quy tắc này nằm ngoài phần mã được khóa bởi candidate revision.

## Bằng chứng hồi quy của Orchestrator được S4 đối chiếu

| Bộ | Baseline | Ứng viên |
| --- | --- | --- |
| Scanner test | 14/14 | 14/14 |
| M3.1 Foundation, đối chiếu theo từng ca | 72/73 đạt qua lượt đầy đủ và chạy lại ngắn. Ca hai CLI có lỗi fixture đã lặp lại. | 72/73 đạt qua chạy lại đủ nhóm. Cùng lỗi fixture ca hai CLI. |
| M3.2 Orchestration trên đường dẫn tạm ngắn | 33/33 | 33/33 |
| M3.3 Stacks trên đường dẫn tạm ngắn | 17/17 | 17/17 |
| M3.3 UX API | 15/15 | 15/15 |
| Clean-room Windows Portable | Manifest và smoke đạt | Manifest và smoke đạt |
| E2E offline trên đường dẫn tạm ngắn | 11/12, cùng một assertion ở Ca 5 | 11/12, cùng một assertion ở Ca 5 |
| CDP Ca 20b trên đường dẫn tạm ngắn | Timeout trước khi kết nối CDP | Cùng timeout trước khi kết nối CDP |

Đối chiếu log dưới `%TEMP%/readable-1795824598858`. M3.2 và Stacks dùng `qb-*.log` và `qc-*.log`. Bốn ca E2E có phần phụ thuộc CLI, quota hoặc remote thật là 6, 11, 13 và 15 được lọc khỏi phép chạy `short-base-test-harness-e2e.log` và `short-new-test-harness-e2e.log`. Ca 5 kiểm luồng failover đến bước quota rồi so giá trị SQLite `[45, 18]` với trường quota live rỗng `[null, 18]`. Cả baseline và ứng viên cho cùng kết quả. Kiểm tài nguyên tĩnh trong phần kết hợp của Ca 6 có bằng chứng trực tiếp từ S4 và UX API. CDP dừng trước khi vào các bước kiểm DOM; trạng thái này chưa cung cấp kết quả UI thực. Logs clean-room báo `manifestVerified` và `cleanRoomE2ePassed` đều true. S4 trực tiếp chạy clean-room trên baseline và kiểm đối chiếu log ứng viên.

Ca 23.1–23.3 của Foundation vướng fixture tính chiều dài đường dẫn trên lần chạy trong cây tạm dài. Hai phép chạy tập trung bằng đường dẫn tạm ngắn đạt 2/2 ở mỗi cây. S4 còn chạy lại Ca 23.6–23.7 trên cả hai cây. Kiểm giữ khóa và release đúng token đạt. Kiểm hai CLI đã mở cùng URL và tiến trình thua đã thoát, sau đó assertion của fixture thấy hai dòng WAL từ cùng PID thắng. Fixture ghi mọi lệnh bật WAL theo PID. DB Harness và DB Profile Broker đều bật WAL từ cùng tiến trình trên cả hai cây. Phần còn lại sau assertion đó chưa được thực thi trong ca này. M3.2 ban đầu có ba lỗi khi dùng hồ sơ tạm dài. Kết quả dùng để đối chiếu là lượt chạy lại 33/33 ở mỗi cây với thư mục ngắn.

Toàn bộ 25 ca cấp cao nhất của Foundation đã có kết quả ở hai cây, gồm 48 ca con trong nhóm 24.4. Với ứng viên, dùng tám ca đầu từ `candidate-foundation-test-m3-1-foundation.log`, dùng `c-foundation-path-test-m3-1-foundation.log` cho ca đường dẫn và dùng các lần chạy S4 `s4-candidate-lock-*` cùng `s4-foundation-0`–`4` cho ca còn lại. Riêng nhóm 24.4 đạt 53/53 gồm đổi tên theo hoa/thường, phục hồi WAL, tệp tạm 0 byte hoặc ghi dở và xác minh định danh.

## Giới hạn bằng chứng

- Scanner vẫn báo module `models/harness_engine.mjs` dài. Phạm vi này tăng từ 2.761 lên 2.827 dòng do cách viết tường minh và chú thích. Plan giữ việc tách hoặc di chuyển theo lịch sau M4.1.
- Không có dữ liệu kiểm quota hoặc CLI thật trong vòng này. Ca E2E có điều kiện live và phần DOM của Ca 20b ở trạng thái chưa xác minh. Rà soát giữ riêng kết quả HTTP loopback, fixture Windows và cấu hình Portable.

## Finding vòng 1

Frozen Finding Set rỗng. Các phép kiểm có thể đối chiếu với baseline không phát hiện hồi quy từ diff, gồm các bất biến Tier C của lane đã chạy bằng fixture. Các giới hạn và lỗi fixture có sẵn được lưu ở trên.

VERDICT: QA_PASS
