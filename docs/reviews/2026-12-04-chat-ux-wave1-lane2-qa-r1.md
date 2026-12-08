<!-- actor: codex:gpt-6.2-astra-high-qa; session: 01a241de-f379-7680-8aad-bd6cec397f56; read_only: true; lane2Revision: 5f67c364a1c3b21cb565bc4bd230478c17fddb6e7807c79ccfbdbcdd84a5e4c2 -->
# QA Independent Review R1 — Wave 1 · Lane 2 (`lane2-chat-markdown-collapse-and-viewer-ui`)

**Wave 1 · Lane 2 chưa đạt QA R1.** Bốn ca unit D3/D4/D5 đều xanh, nhưng kiểm tra độc lập phát hiện renderer làm mất nội dung khi chạm trần AST, phản hồi ngắn vẫn hiện nút thu gọn và `/viewer` ngừng nhận grant hợp lệ sau 1,5 giây dù TTL là 15 giây.

Tôi đã đọc trọn **8/8 tệp**, đối chiếu SHA-256 giữa cây làm việc và nhánh ảo, rồi tính lại `lane2Revision` sau khi kiểm. Kết quả khớp `5f67c364a1c3b21cb565bc4bd230478c17fddb6e7807c79ccfbdbcdd84a5e4c2`. Phiên QA chỉ đọc, độc lập với tác giả `antigravity:gemini-4-neon-high-executor`. Không có tệp nào được sửa.

### Trạng thái từng hạng mục

| Hạng mục | Trạng thái | Lớp bằng chứng | Kết quả |
|---|---|---|---|
| D3 · Markdown và thẻ tệp | FAIL | `VALIDATOR_DETERMINISTIC_TEST` | Có tiêu đề cấp 1–4, đoạn văn, định dạng nội tuyến, khối mã có nhãn và nút sao chép, bảng `.table-scroll`, danh sách lồng, trích dẫn, đường kẻ và thẻ tệp. Sai hai nhãn trình bày ở F-06. |
| D3/E-07 · HTML, URI và ảnh ngoài | PASS | `VALIDATOR_DETERMINISTIC_TEST` | HTML thô đi qua text node React. Link web chỉ nhận HTTP(S), có `noopener noreferrer`. Các ca URI nguy hiểm và ảnh ngoài bị vô hiệu hóa. Renderer chỉ import React, không có `dangerouslySetInnerHTML`, `innerHTML` hay `eval`. |
| D3/E-07 · Giới hạn phân tích và bảo toàn phần dư | FAIL | `VALIDATOR_DETERMINISTIC_TEST` | Ca danh sách 20 tầng và bảng lớn của ứng viên đạt. Phần dư nội tuyến mất chữ ở trần 4.000 nút. Phân tích tĩnh còn xác định một đường quét lại văn bản không được ngân sách nút khống chế. F-01, F-02. |
| D4/E-11 · Ngưỡng thu gọn | FAIL | `VALIDATOR_DETERMINISTIC_TEST` | Render React xác nhận phản hồi 5 dòng vẫn có nút đầu. Tin kết thúc bằng ký tự xuống dòng cũng bị đếm lệch so với công thức của Plan. F-03, F-04. |
| D4 · Tin dài, preview, test ID và cuộn | PASS | `VALIDATOR_DETERMINISTIC_TEST` | Phản hồi 6 dòng và tin 420 ký tự có cả hai nút, giữ `stream-response` và hai ID Orchestrator. Component dùng chung nhận được cả hai ID Owner, hiện preview 3 dòng và `Mở rộng (6 dòng)`. Gọi handler nút đáy ghi nhận đúng `block: 'nearest'`, `behavior: 'smooth'`. |
| D5/E-10 · Ràng buộc grant và Bearer | PASS | `VALIDATOR_DETERMINISTIC_TEST` | Kiểm đúng loại bản tin, origin, opener, nonce và hạn. Grant hợp lệ tại giây thứ 1 được nhận đúng một lần rồi gỡ listener. Request dùng `window.location.origin`. Bearer nằm trong bộ nhớ, còn `localStorage` chỉ phục vụ preference. |
| D5/E-10 · Thời gian nhận grant | FAIL | `VALIDATOR_DETERMINISTIC_TEST` | Grant đúng tại giây thứ 2 bị bỏ vì listener đã bị gỡ. F-05. |
| D5 · Route và giao diện viewer | PASS | `VALIDATOR_DETERMINISTIC_TEST` | `/viewer` chọn `FileViewerPage`, `/` chọn `DesktopApplication`. Render độc lập không có opener trả về form đăng nhập. Mã component có hai chế độ Markdown/mã nguồn, số dòng và tô sáng dải đích, sao chép đường dẫn/nội dung và đổi theme theo preference. |
| TypeScript, BR-026, secret và CSS | PASS | `VALIDATOR_DETERMINISTIC_TEST` | Typecheck đạt. Sáu tệp TSX/MJS có 0 blocker quy tắc, 0 `any` tường minh và 0 BR-026 mới. Kiểm mẫu secret đủ 8 tệp cho `0/0`. Hai theme đều có màu nhấn, bảng cuộn ngang và CSS thích ứng cho viewport hẹp. |
| Lane 3/4 · Tích hợp và giao diện thật | DEFERRED_TO_WAVE_2_AS_PLANNED | `RUNTIME_SYSTEM_VERIFICATION` | `GET /viewer`, API đọc tệp, handshake phía Chat, nối Prompt Owner, build `dist/` và Playwright trên Source/Portable, Desktop/Mobile, Dark/Light. |

### Frozen Finding Set R1

| ID | Mức · trạng thái | Cách kiểm, kỳ vọng và thực tế |
|---|---|---|
| F-01 | **Required · OPEN** | **Mất nội dung khi chạm trần AST.** Với một đoạn Markdown hợp lệ có inline code đánh dấu `LAST` tại ranh giới ngân sách, kỳ vọng phần dư vẫn đọc được dưới dạng văn bản thuần. Kết quả `truncatedBySafetyLimit=true`, `nodeCount=4000`, nhưng `LAST` biến mất, còn chữ `END` phía sau vẫn hiện. AST thực có 4.000 nút con cộng một nút đoạn văn. Nhánh xử lý vẫn tiến con trỏ qua inline code khi `reserveNode` thất bại. `markdown_renderer.tsx:270` |
| F-02 | **Required · OPEN** | **Trần nút chưa giới hạn công việc tìm dấu đóng.** Lần theo nhánh delimiter chưa đóng của E-07 cho thấy hàm tìm dấu đóng quét phần còn lại của dòng. Khi không tìm thấy, vòng ngoài chỉ tiến một ký tự và có thể quét lại cùng phần văn bản. Trong khi đó các ký tự thường được gộp vào một text node. Kỳ vọng chi phí phân tích được giới hạn hoặc phần dư chuyển sang text. Thực tế số bước có thể tăng bậc hai dù số nút vẫn thấp. `markdown_renderer.tsx:205`, `markdown_renderer.tsx:283` |
| F-03 | **Required · OPEN** | **Phản hồi ngắn luôn có nút đầu.** Render `OrchestratorResponse` ở trạng thái mở với 5 dòng ngắn, rồi với 1 dòng dài 419 ký tự. Cả hai phải có 0 nút thu gọn. Cả hai thực tế đều hiện `toggle-orchestrator-response-<id>` vì component truyền `alwaysShowTopToggle={true}`. Ca 6 dòng và 420 ký tự đều hiện đúng hai nút. `orchestrator_response.tsx:35` |
| F-04 | **Required · OPEN** | **Bỏ dòng cuối khi tin kết thúc bằng xuống dòng.** Với `a\nb\nc\nd\ne\n`, công thức `split(/\r?\n/).length` trong D4 cho 6 dòng, đủ điều kiện hiện nút đáy. Component cắt ký tự xuống dòng cuối, trả 5 và thiếu nút đáy. Unit test hiện còn khóa giá trị sai này. `collapsible_message.tsx:15`, `test_phase3_desktop_contracts.mjs:637` |
| F-05 | **Required · OPEN** | **Viewer rút ngắn thời hạn bắt tay từ 15 giây xuống 1,5 giây.** Chạy effect của component với đồng hồ kiểm thử và grant đúng origin/source/nonce. Tại 1.000 ms, grant được nhận và listener được gỡ. Tại 2.000 ms, grant vẫn còn hạn nhưng listener đã mất và viewer chuyển sang đăng nhập. Unit test hiện chỉ gọi hàm xác thực nên không thấy lỗi vòng đời này. `file_viewer_page.tsx:15`, `file_viewer_page.tsx:276` |
| F-06 | **Advisory · OPEN** | **Hai nhãn chưa khớp D3.** Parse riêng chữ `OK` cho nút `text` thay vì badge thành công. Phân loại `App.cs` cho biểu tượng `C#`, trong khi mẫu đã chốt là `CS`. Unit test hiện kỳ vọng `C#`. `markdown_renderer.tsx:45`, `markdown_renderer.tsx:56` |

VERDICT: QA_FAIL
