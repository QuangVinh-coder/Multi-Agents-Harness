## 1. Tóm tắt hiện trạng Frontend & Đóng gói Portable

Tại `HEAD 7865331`, hai thư mục `src/views` và `src/controllers/browser` có **8 tệp, 4.485 dòng**, tính cả dòng trống và chú thích. Sáu tệp Owner chỉ định chiếm 4.427 dòng. Riêng controller chat và view workspace đã chiếm 2.075 dòng.

| Tệp | Dòng | Trách nhiệm hiện tại |
|---|---:|---|
| `workspace_view.js` | 917 | Dựng shell, composer, lựa chọn model/effort và danh sách tin nhắn |
| `panels.js` | 970 | Dựng các panel, gồm thẻ tài khoản, trạng thái và cấu hình |
| `styles.css` | 374 | Biến CSS tại `:root`, bố cục desktop hai cột và breakpoint mobile |
| `harness_application.js` | 194 | Nối shell, panel và controller qua callback như `drawAccounts`, `drawComposer`, `drawChat` |
| `workspace_controller.js` | 814 | Quản lý workspace, snapshot và sự kiện điều phối |
| `chat_controller.js` | 1.158 | Quản lý phiên chat, composer, lịch sử, kết nối lại và luồng SSE |
| `format_display.js` + `index.html` | 40 + 18 | Định dạng hiển thị và điểm vào HTML |

**Đường phục vụ file tĩnh.** `server.mjs` khởi tạo máy chủ qua HTTP controller. Controller mới là nơi giữ bảng URL công khai và MIME. `GET /` trả `views/index.html`, trang này tải `/views/styles.css` và `/views/app.js`. Các URL tương thích `/app.js`, `/styles.css` cùng trỏ về nguồn hiện hành. Máy chủ đọc đúng tệp trong bảng, nên chép thêm `dist/` vào gói chưa đủ để trình duyệt tải được giao diện mới. [Điểm khởi động](D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs:11) · [Bảng URL](D:/Multi-Agents-Harness/Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs:250) · [Đọc file tĩnh](D:/Multi-Agents-Harness/Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs:756)

**Điểm nghẽn chat có ở cả hai đầu.** Mỗi chunk mới làm máy chủ nối `partialText`, ghi lại toàn bộ nội dung đã tích lũy vào SQLite rồi phát toàn bộ chuỗi qua `chat-message`. Trình duyệt nhận sự kiện lại gọi `loadChatHistory`; khi vẽ, `renderChat` duyệt `session.messages` và thay toàn bộ cây tin nhắn. Với *N* chunk bằng nhau, riêng số byte văn bản gửi theo cách này đã tăng theo `1 + 2 + … + N`. Đổi thư viện giao diện chỉ xử lý được phần cuối của đường đi này. [Ghi và phát từng chunk](D:/Multi-Agents-Harness/Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs:176) · [Nạp lịch sử khi nhận SSE](D:/Multi-Agents-Harness/Tools/AgentHarness/src/controllers/browser/chat_controller.js:695) · [Dựng lại hội thoại](D:/Multi-Agents-Harness/Tools/AgentHarness/src/views/workspace_view.js:889)

**Portable và bộ quét.** `package.json` gốc đã đặt Playwright trong `devDependencies`. `package_windows.mjs` chép `package.json` riêng của ứng dụng, `README.md`, `src/`, `scripts/`, biên dịch Windows guard lúc đóng gói rồi lập manifest SHA-256. Clean-room gọi chính hàm đóng gói, đối chiếu file thật với manifest và kiểm đường dẫn để phát hiện `node_modules` hoặc Playwright. Bộ quét JS hiện chỉ nhận `.js` và `.mjs`, dùng `node --check` cùng bộ đọc token riêng. **Mã `.ts`/`.tsx` hiện nằm ngoài kiểm tra BR-026**, dù lệnh quét hiện hữu trả thành công. [Package gốc](D:/Multi-Agents-Harness/package.json:14) · [Đóng gói Windows](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:198) · [Clean-room](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:217) · [Bộ lọc phần mở rộng](D:/Multi-Agents-Harness/Tools/AIControlPlane/scan_javascript_rules.mjs:15)

## 2. Bảng so sánh 9 tiêu chí Q3

Thang điểm **1–5**, điểm cao thuận lợi hơn cho Harness. Cả ba dùng cùng phạm vi Hybrid Desktop, Mobile, Chat, Accounts, Approval và Roles. Cột Preact dùng **TSX** làm cơ sở so sánh với React. Điểm là ước lượng từ mã nguồn và tài liệu kỹ thuật. Chưa có ba bản build tương đương để đo hiệu năng, kích thước, ngày công hoặc quota AI. [Master Plan §2](D:/Multi-Agents-Harness/docs/plans/2026-12-01-plan-harness-reform-master-plan.md:95) · [Khác biệt Preact/React](https://preactjs.com/guide/v10/differences-to-react/) · [React và external store](https://react.dev/reference/react/useSyncExternalStore) · [Hỗ trợ bàn phím và ARIA của React Flow](https://reactflow.dev/learn/advanced-use/accessibility) · [Modal dialog HTML](https://www.w3.org/WAI/WCAG22/Techniques/html/H102) · [Build tĩnh Vite](https://vite.dev/guide/static-deploy.html)

| Tiêu chí | Vanilla ESM + CSS Design Tokens | Preact + TS + Vite | React + TS + Vite |
|---|---|---|---|
| **1. Khả năng bảo trì (độ rõ ràng & tuân thủ `BR-026` không viết tắt)** | **3** · Design tokens thống nhất trình bày và bộ quét hiện tại kiểm được tên JavaScript. Đội vẫn phải giữ rõ đường đi từ controller đến từng vùng DOM. | **4** · Component và kiểu thuộc tính làm rõ ranh giới từng tính năng. Cần mở rộng bộ quét sang TS/TSX và giới hạn các điểm dùng `compat`. | **4** · Component và kiểu thuộc tính cho phép chia theo cùng ranh giới nghiệp vụ. Cần mở rộng bộ quét sang TS/TSX và thống nhất nơi sở hữu trạng thái. |
| **2. Tính nhất quán của UI state (đồng bộ SSE đa phiên, tránh lệch pha & giật cuộn)** | **4** · Store theo phiên và lượt chạy có thể cập nhật đúng vùng. Đội tự quản đăng ký, hủy đăng ký và neo cuộn khi đổi phiên. | **4** · Reducer dùng chung giữ banner và panel đồng bộ. Cursor SSE và vị trí cuộn vẫn phải quản theo từng phiên. | **4** · Reducer hoặc external store giúp các vùng đọc cùng trạng thái. Vẫn cần cursor theo phiên, snapshot khi nối lại và quy tắc neo cuộn. |
| **3. Hiệu năng (render streaming dài, chuyển view nhanh, dung lượng RAM)** | **4** · Nối trực tiếp Text node cho tin đang chạy. Cần giới hạn lịch sử trong DOM và đo thời gian chuyển view, RAM khi đổi qua lại nhiều phiên. | **4** · Cô lập tin đang chạy, gom delta rồi nối vào Text node qua `ref`. Cần đo lịch sử dài, chi phí dựng lại view và RAM sau khi đóng panel. | **4** · Dùng cùng cách cô lập và gom delta. Cần đo cả render lại component, thời gian chuyển view và RAM trên cùng fixture. |
| **4. Kích thước build tĩnh** | **5** · Asset chỉ cần mã ứng dụng, CSS và thành phần được chọn. Đây là phương án có ít mã nền giao diện nhất nếu cùng phạm vi. | **4** · Lõi Preact nhẹ. Tổng dung lượng gửi đến máy khách còn phụ thuộc `compat`, thư viện bảng và đồ thị có trong build. | **3** · Bundle chứa React và renderer cùng mã ứng dụng. Cần cân tổng asset và dung lượng tải nén với cùng bộ tính năng. |
| **5. Hệ sinh thái component (bảng, modal/dialog accessibility, keyboard nav)** | **3** · Tận dụng bảng HTML và `<dialog>` gốc. Bảng tương tác và điều hướng bàn phím xuyên vùng cần nhiều công tích hợp hơn. | **4** · Có thể dùng component tương thích qua `compat`. Cần kiểm trên phiên bản khóa với bảng, focus và điều hướng bàn phím thật. | **5** · Có nhiều lựa chọn dùng trực tiếp cho bảng, dialog và điều hướng bàn phím. Vẫn cần kiểm hành vi sau khi tích hợp. |
| **6. Khả năng trực quan hóa workflow (Adaptive/Custom Role DAG, execution timeline)** | **3** · Timeline đơn giản dùng được HTML. DAG tương tác cần ghép thư viện độc lập hoặc tự xử lý bố cục, thu phóng và chọn nút. | **4** · Timeline tách theo component. DAG có thể dùng thư viện độc lập hoặc thư viện React qua `compat` sau khi xác minh tương thích. | **5** · Có thể tích hợp React Flow cho nút và cạnh tương tác. Luồng Adaptive/Custom Role, quy tắc DAG và timeline vẫn thuộc ứng dụng. |
| **7. Accessibility (focus trap, ARIA, keyboard, mobile touch targets `>=44px`)** | **4** · `<dialog>` gốc hỗ trợ quản lý focus. Cần kiểm focus khi đóng hoặc đổi view, tên ARIA, bàn phím và vùng chạm theo CSS. | **4** · Dùng được HTML ngữ nghĩa và `<dialog>`. Cần kiểm hành vi của component bên thứ ba, bàn phím và vùng chạm. | **4** · Có thể dùng HTML ngữ nghĩa hoặc dialog từ thư viện. Cần kiểm focus, ARIA, bàn phím và vùng chạm trên các luồng đã ghép. |
| **8. Tương thích phân phối Windows Portable (0 runtime phụ, clean-room build tái lập)** | **5** · Giữ cơ chế đóng gói asset nguồn và phục vụ bằng Node.js Portable. Xác minh lại manifest và khởi động từ thư mục sạch. | **4** · Build tĩnh trước khi đóng gói. Máy đích chỉ dùng runtime Node.js sẵn có. Cần khóa toolchain build và xác minh manifest trong clean-room. | **4** · Dùng cùng quy trình build tĩnh trước khi đóng gói và cùng điều kiện clean-room. Node.js Portable phục vụ asset đã build. |
| **9. Chi phí migration và kiểm thử (Playwright + contract tests)** | **4** · Tái sử dụng entry, CSS, controller và runner hiện có. Cần thêm Playwright cho Hybrid và contract tests cho snapshot/delta SSE. | **3** · Di trú từng vùng bằng TSX. Thêm build, kiểm kiểu, bộ quét TS/TSX và kiểm asset từ gói thật, cùng Playwright và contract tests. | **3** · Cũng có thể di trú từng vùng. Phải kiểm phối hợp DOM cũ với React, chạy Playwright trên gói thật và giữ contract tests cho API/SSE. |

### Nhận xét bổ sung của Owner

- **Độ dễ đọc cho intern/fresher.** Vanilla dùng HTML, CSS và DOM quen thuộc, nhưng người mới phải lần theo callback qua nhiều lớp. Preact và React với TSX đặt cấu trúc cạnh kiểu thuộc tính. Cả hai cần quy ước rõ ai giữ trạng thái và ai đóng luồng SSE. Preact dùng HTM sẽ thêm cú pháp template cần học.
- **Hiệu quả và tiết kiệm quota khi AI phát triển, bảo trì.** Sửa cục bộ trên Vanilla có thể gọn. Component nhỏ và lỗi kiểu của Preact hoặc React giúp khoanh vùng thay đổi liên vùng. Để so quota, giao cùng một lỗi, cùng model/effort và cùng bài kiểm Playwright, rồi đối chiếu tổng token và số lượt sửa. Chưa có số đo để xếp hạng mức tiết kiệm.
- **An toàn kiểu TypeScript và runtime schema validation.** TypeScript strict trong Preact/React phát hiện sai kiểu hoặc thiếu thuộc tính trước khi chạy. Vanilla có thể dùng JSDoc và kiểm thử hợp đồng. Cả ba phải xác thực schema cho mọi payload API/SSE lúc chạy. Với Vite, chạy `tsc --noEmit` riêng và dùng Playwright đọc nhãn model trong DOM để bắt lại trường hợp `undefined`. [Vite và kiểm tra kiểu](https://vite.dev/guide/features#typescript)

## 3. Điểm khác biệt quyết định của React + TS + Vite

**So với Vanilla**, lý do chọn React là chi phí bảo trì khi nhiều vùng cùng phụ thuộc một quyết định nghiệp vụ. Ví dụ, một approval hết hiệu lực phải biến mất đồng thời ở banner desktop, banner mobile và Control Center. Một trạng thái chung có kiểu, với ba nơi chỉ đọc, dễ truy nguyên hơn ba callback tự cập nhật DOM. Vanilla vẫn hợp lý nếu Owner ưu tiên giữ nguyên chuỗi phát hành và đội sẵn sàng tự duy trì cơ chế đăng ký trạng thái.

**So với Preact**, React đáng chọn khi Control Center và workflow visualization dự kiến dùng component thuộc hệ React, hoặc khi cần giữ một cách viết TSX xuyên suốt để bàn giao. Preact cũng đạt yêu cầu trạng thái, TypeScript và streaming; lợi thế của nó là tải ít mã nền hơn. Nếu giao diện chủ yếu dùng component tự viết và dung lượng tải trên điện thoại là yếu tố quyết định, Preact là lựa chọn sát nhất. [Tài liệu tương thích Preact](https://preactjs.com/guide/v10/differences-to-react/)

**Hai thay đổi cần Owner duyệt cùng quyết định công nghệ:**

- **Sửa câu chữ `AGENTS.md` §2.** Đề xuất ghi “Backend dùng Node.js 24 ESM. Frontend được dùng các gói đã khóa phiên bản trên máy phát triển, kiểm thử và đóng gói. Windows Portable chỉ chứa backend và tài sản giao diện đã build; khởi chạy với `0 node_modules` và `0` bước build.” Câu này cho phép mã React nằm trong bundle trình duyệt và tiếp tục cấm phụ thuộc npm lúc chạy máy chủ. [Hợp đồng dự án](D:/Multi-Agents-Harness/AGENTS.md) · [Tiền lệ Playwright chỉ dùng khi phát triển](D:/Multi-Agents-Harness/package.json:23)
- **Mở rộng `scan_javascript_rules.mjs` trước tệp TSX production đầu tiên.** Thêm thư mục nguồn frontend, đọc cây cú pháp TypeScript cho `.ts`/`.tsx`, kiểm tên tự định nghĩa trong kiểu, props, hook, tham số và destructuring; giữ phân biệt trường API bên ngoài với tên do dự án đặt. Thêm ca đạt/trượt cho cả hai đuôi tệp và nhánh ảo. Quét nguồn tác giả, loại `dist/` và mã thư viện sinh sẵn, giữ mục tiêu BR-026 bằng 0. Chạy `tsc --noEmit` riêng vì Vite chỉ chuyển mã TS. Chú thích tiếng Việt tự nhiên vẫn cần người review đọc ngay tại phần logic khó như nối lại SSE và phục hồi F5. [Scanner hiện tại](D:/Multi-Agents-Harness/Tools/AIControlPlane/scan_javascript_rules.mjs:769) · [Cách Vite xử lý TypeScript](https://vite.dev/guide/features.html#typescript)

## 4. Kiến trúc tích hợp đề xuất nếu Owner chốt React + TS + Vite

Giữ `src/server.mjs`, backend Node.js 24 ESM, SQLite **`user_version = 27`**, cơ chế xác thực và các hợp đồng Phase 0–2. Đặt mã frontend bên ngoài `src/` vì trình đóng gói hiện sao chép cả cây `src/`. Cấu trúc dưới đây là đề xuất cho Chặng 3.1–3.3.

```text
Tools/AgentHarness/
  frontend/
    index.html
    src/
      application/       shell, bố cục, điều hướng và theme
      chat/              composer, timeline, tin nhắn đang phát
      accounts/          thẻ tài khoản, usage và thứ tự ưu tiên
      approvals/         banner dùng chung trên desktop và mobile
      roles/             Role Routing, trình sửa Form và JSON
      contracts/         kiểu dữ liệu và validator cho HTTP/SSE
      styles/            design tokens và bố cục thích ứng
    dist/                đầu ra build tĩnh
  src/                   backend hiện hành
  scripts/               đóng gói và clean-room
```

| Phần tích hợp | Thiết kế và cách xác nhận |
|---|---|
| **Bố cục và trạng thái** | Desktop có ba vùng kéo giãn, thu gọn và mở toàn màn hình; mobile dùng bốn tab. Lưu kích thước, theme và tùy chọn hiển thị ở trình duyệt. Sau F5, nạp lại task, lượt chạy, approval và thứ tự tài khoản từ máy chủ. Model/effort **đang chạy** lấy theo `runId`; chỉnh composer chỉ tác động **lượt tới**. Context Usage thiếu số liệu tin cậy thì hiển thị “Chưa có dữ liệu”. |
| **Chat và Delta SSE** | Bổ sung sự kiện delta tương thích với luồng cũ, có mã tin nhắn, mã lượt chạy và vị trí đoạn. Tải snapshot một lần rồi nối đúng phần mới. Bỏ qua đoạn trùng; khi hở đoạn hoặc hết hạn cursor thì nạp lại snapshot. Gom delta theo khung hình, chỉ cập nhật tin nhắn đang phát; định dạng Markdown khi chốt hoặc theo từng khối hoàn chỉnh. Phần lưu phải có cơ chế phục hồi đoạn đã phát mà không ghi lại toàn bộ tiền tố theo từng chunk. Đây là thay đổi đường dữ liệu cần được duyệt riêng trong phạm vi Delta SSE; chỉ thay frontend sẽ để nguyên chi phí SQLite và đường truyền. |
| **Accounts, Approval và Roles** | Thẻ gọn có một đèn và nhãn tiếng Việt; mở chi tiết thấy đủ `AUTHENTICATED`, `CAPABLE`, `QUOTA_STATE`, `POLICY_STATUS`. Reorder cho thấy `#1/#2` ngay trên thẻ và được kiểm lại sau F5. Một nguồn approval phục vụ cả hai bố cục. Chính backend tiếp tục chặn cứng `BUSINESS → PERSONAL`, kể cả khi gửi trực tiếp hoặc dùng approval cũ. Form và JSON dùng chung schema; JSON đang gõ dở được giữ làm bản nháp, chỉ cập nhật cấu hình khi hợp lệ. [Định nghĩa ACC-09](D:/Multi-Agents-Harness/docs/plans/2026-12-01-plan-harness-reform-master-plan.md:159) · [Ca chặn đang có trong Portable](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:276) |
| **Phục vụ `dist/`** | Vite build `index.html` và asset có hash trên máy đóng gói. HTTP controller phía sau `server.mjs` dùng danh mục đầu ra đã xác minh để ánh xạ URL tới đúng tệp và MIME. Cho tải HTML đăng nhập và asset cần thiết theo quy tắc Remote hiện có. URL asset không tồn tại trả `404`; `/api/*` và SSE tiếp tục vào đúng handler. Trong lúc di trú, giữ các alias và export cũ còn caller hoặc test sử dụng. [Vite build manifest](https://vite.dev/guide/backend-integration) |
| **Đóng gói và clean-room** | `package_windows.mjs` chép riêng `frontend/dist/` đã build vào `dist/` của Portable, ghi từng asset vào `RELEASE_MANIFEST.json`; thiếu entry hoặc chunk thì dừng đóng gói. `clean_room_smoke_test.mjs` tiếp tục gọi packager thật, kiểm hash và đường dẫn ở mọi độ sâu. Khởi động server từ thư mục sạch, không chạy npm/Vite. Playwright ở môi trường QA mở **chính URL của gói**, xác nhận mọi asset tải được và ứng dụng đăng nhập, gửi chat được. [Packager](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:198) · [Kiểm manifest clean-room](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:17) |

**Bằng chứng nghiệm thu nên giữ ngắn và đo được.** Với Playwright desktop/mobile, kéo rồi F5 để kiểm kích thước; thao tác bốn tab bằng bàn phím và kiểm focus; đổi model giữa lúc stream; đóng/mở timeline; đổi `#1/#2`; thử luồng duyệt bị cấm; nhập JSON lỗi rồi sửa hợp lệ. Với SSE, chạy cùng chuỗi ở *N* và *2N* chunk, ghi tổng byte, số lần tải lịch sử và số lần thay cây hội thoại. Khi mạng liên tục, số lần tải toàn bộ lịch sử phải độc lập với số chunk; tải lại giữa chừng hoặc nhận delta trùng vẫn phải cho văn bản cuối khớp từng ký tự. Đo cả lượng nội dung ghi SQLite để tránh dời điểm nghẽn từ mạng xuống đĩa.

## 5. Khuyến nghị chốt cho Owner

**Khuyến nghị chọn React + TypeScript + Vite build tĩnh** nếu Owner ưu tiên bảo trì lâu dài và mở rộng Control Center. Preact có lợi thế khi dung lượng tải qua Remote Mobile quyết định lựa chọn. Vanilla có lợi thế khi chi phí chuyển đổi và việc giữ nguyên chuỗi phát hành quan trọng nhất. Chưa có phép đo cho thấy React tiết kiệm quota AI hơn Preact hoặc tự làm chat nhanh hơn.

**Quyết định một lượt:** xem **một file HTML prototype độc lập** để duyệt bố cục và thao tác; dùng bảng trên để chốt stack, ngoại lệ build-time trong `AGENTS.md` và phạm vi scanner TS/TSX. Theo phân công Chặng 3.0, file HTML thuộc lượt **Executor**, sau đó đến **QA độc lập**. Báo cáo Researcher này hoàn tất phần so sánh chỉ đọc; bằng chứng chạy prototype, kích thước bundle và hiệu năng Portable vẫn chờ các lượt tương ứng. [Phân công Owner đã duyệt](D:/Multi-Agents-Harness/docs/owner-log/2026-12.md:599)
