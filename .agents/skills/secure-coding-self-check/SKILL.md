---
name: secure-coding-self-check
description: Quy trình tự kiểm bảo mật cho EXECUTOR trước khi báo done một task có code nhận dữ liệu từ client, mạng, file, dòng lệnh hoặc biến môi trường trong repo Do an 3 (C# Unity, công cụ Node, backend). Dùng sau khi viết xong code và trước báo cáo cuối; cũng dùng khi được giao rà một file theo secure-coding.md. Không thay cho review của agent khác.
---

# Secure coding self-check (Do an 3)

## Trạng thái và nguồn gốc (SG-01/SL-10)

- **Maturity:** `PILOT` — owner nghiệm thu gói và duyệt dùng thử ở `OL-2026-11-13-C14`; đã qua cross-audit 2 vòng (Antigravity, 2026-11-13); self-audit theo `skill-self-audit-protocol.md` chưa chạy riêng (owner duyệt khi đã biết điều này); chưa dùng trên task thật. **Phạm vi dùng thử:** Phase 1 (chuyển hệ thống wave sang server quyết định); ngoài phạm vi này skill chỉ là tham khảo. Sau task đó ghi kinh nghiệm theo SL-03. Owner cho tạo ở `OL-2026-11-13-C07`. Báo cáo phải ghi `SKILL_USED: secure-coding-self-check · SOURCE: project-local · QUALIFICATION_STATUS: PILOT`.
- Luật nằm ở `.agents/rules/secure-coding.md` (SC); skill chỉ là thứ tự thao tác. Nội dung thủ tục = `GENERIC_BEST_PRACTICE`; hai máy quét đã chạy thử trên repo ngày 2026-11-13 (`REPOSITORY_VERIFIED` là chúng chạy được, không phải là chúng bắt hết).
- Tự kiểm sạch **không** có nghĩa code an toàn. Nó chỉ có nghĩa các câu hỏi đã biết đã được trả lời.

## Quy trình

**Theo cỡ task (owner chốt ở `OL-2026-11-13-C10`):** task VỪA/LỚN làm đủ bước 1–7. Task NHỎ chỉ làm bước 4 và bước 7. Task chạm HP, sát thương, Gold, item, phần thưởng, xác thực, thanh toán hoặc networking/authority là LỚN theo `AGENTS.md` §5; phân vân cỡ thì chọn cỡ lớn hơn.

### 1. Liệt kê cửa vào

Trong các file task đã chạm, tìm mọi điểm dữ liệu ngoài đi vào. Gợi ý tìm: thuộc tính RPC, `GetInput`, callback kết nối của runner, `Environment.GetCommandLineArgs`, `GetEnvironmentVariable`, `process.env`, `process.argv`, handler HTTP, `JSON.parse`, `JsonUtility.FromJson`, đọc file, `PlayerPrefs`. Lập bảng: cửa vào → `file:dòng` → ai điều khiển dữ liệu.

Không có cửa vào nào ⇒ ghi rõ "task không có đường dữ liệu từ ngoài" kèm lệnh grep đã chạy, rồi nhảy tới bước 4.

### 2. Trả lời checklist cho từng cửa vào

Dùng `.claude/handoff/security-abuse-checklist.md` (11 câu). Mỗi câu trả lời bằng `file:dòng`, hoặc "không áp dụng vì…". Câu chưa trả lời được là việc chưa xong, không phải chi tiết.

### 3. Chạy ca lạm dụng

Mỗi cửa vào ít nhất một ca: giá trị ngoài khoảng, `NaN`/âm/0/cực lớn, đối tượng của người khác, gửi lặp nhanh, gửi sai pha, thiếu/sai khóa. Ưu tiên test tự động (EditMode cho C# thuần, `node --test` cho Node) và phải thấy test **đỏ trên code chưa có bước kiểm** rồi mới xanh (G4). Ca cần hai tiến trình thật ⇒ viết bước cho owner, nhãn `NEEDS_RUNTIME_VERIFICATION`.

### 4. Chạy máy quét và đọc kết quả

```text
node Tools/AIControlPlane/scan-csharp-rules.mjs <file-hoặc-thư-mục của task>
node Tools/AIControlPlane/scan-secrets.mjs <đường dẫn của task>   (không tham số = quét vùng mặc định)
```

Đọc từng dòng nhóm `SC-*` **thuộc phần task thêm hoặc sửa**. Mỗi dòng: sửa, hoặc ghi một câu vì sao không phải lỗi; dòng đã xác nhận đúng có thể tắt bằng `// sc-scan: allow SC-xx <lý do>` (reviewer sẽ đọc). Không dán số tổng mà không đọc.

### 5. Kiểm thứ sẽ nằm trong bản client

Liệt kê phần code mới chỉ server cần. Xác nhận nó được bọc `#if UNITY_SERVER` hoặc nằm ngoài assembly của client (SC-08). Executor chỉ kiểm tĩnh: khối `#if`, cấu hình assembly, và không có `[Networked]`/`[Rpc]`/field serialize nào nằm trong khối `#if` (SC-08). Việc soi thư mục `_Data/Managed` của bản client là bước `OWNER-ONLY` **sau khi owner build mới**; ghi nó vào checklist cho owner với nhãn `NEEDS_EDITOR_VERIFICATION`. Không dùng bản build cũ trên đĩa làm bằng chứng.

### 6. Log và lỗi

Đọc mọi dòng log mới: có bí mật không, có dữ liệu client chưa cắt không, lỗi có kèm lý do không (SC-09). Đọc mọi `catch` mới: xử lý được hay nuốt lỗi (SC-10).

### 7. Ghi lại

- Thêm/cập nhật dòng `docs/RISK_REGISTER.md` cho thứ phát hiện mà task không sửa (RK-02). Sổ cần khóa ghi: file phải nằm trong phạm vi handoff của task; nếu không, viết dòng đề xuất vào báo cáo, không đặt mã.
- Báo cáo cuối giữ đúng 12 trường của CE-07, không thêm trường: kết quả máy quét và ca lạm dụng đã chạy vào trường Tests / Verification; bảng cửa vào và câu trả lời checklist vào trường High-Risk Checklist Answers; phần còn `NEEDS_*` ghi ở trường tương ứng.

## Dừng và báo khi

Phát hiện bí mật thật trong file được theo dõi: **không** chép giá trị vào báo cáo hay log; báo vị trí `file:dòng` và đề nghị owner đổi bí mật (SC-07). Phát hiện lỗ hổng ngoài phạm vi task: `REPORT ONLY` + sổ rủi ro, không tự sửa.
