---
name: ai-skill-technical-report-simplifier
description: Simplify technical reports, progress reports, test results, and system-status documents into clear Markdown for junior developers and non-technical stakeholders.
---

# Skill: Technical Report Simplifier for Junior Developers

## Purpose

Tự động chuyển đổi mọi văn bản báo cáo kỹ thuật, báo cáo tiến độ, kết quả thử nghiệm mô hình AI hoặc log hệ thống thành định dạng Markdown trực quan, thân thiện và dễ hiểu như lời nói đời thường cho người mới bắt đầu lập trình (Junior / Intern / Non-tech Stakeholders).

## Trigger Rule (Điều kiện kích hoạt bắt buộc)

> **MANDATORY AUTO-TRIGGER:**
> Kỹ năng này **BẮT BUỘC TỰ ĐỘNG KÍCH HOẠT** bất cứ khi nào AI chuẩn bị xuất một file Markdown (hoặc tài liệu) dạng **báo cáo kỹ thuật**, **báo cáo tiến độ (progress report)**, **kết quả kiểm thử (benchmark/test report)** hoặc **tài liệu hiện trạng hệ thống**.
>
> * **KHÔNG CẦN** người dùng phải nhắc hay ra lệnh đơn giản hóa.
> * **MẶC ĐỊNH ÁP DỤNG** phong cách diễn đạt này lên toàn bộ nội dung báo cáo dạng Markdown được xuất ra.

---

## Exceptions (Ngoại lệ kỹ thuật chuyên sâu)

> **QUY TẮC NGOẠI LỆ CHO RULES VÀ SKILLS:**
> Khi nội dung xuất ra là **Rules, System Prompts, Skills Definition, API Specifications hoặc Kiến trúc lõi (Core System Constraints)**:
>
> 1. **ĐƯỢC PHÉP VIẾT CHI TIẾT & CHUYÊN SÂU:** Giữ nguyên các thuật ngữ kỹ thuật chính xác, cấu trúc logic chặt chẽ, type definitions, regex, contract schema, hash specifications và các ràng buộc hệ thống nghiêm ngặt.
> 2. **KHÔNG ÉP BUỘC CẮT BỚT ĐỘ PHỨC TẠP:** Không đơn giản hóa làm mất đi tính chuẩn xác hoặc tính thực thi của mã/prompt.
> 3. **TÁCH BIỆT RÕ RÀNG:** 
>    * Phần **Báo cáo / Giải thích / Hướng dẫn** cho người đọc: Áp dụng văn phong đơn giản, dễ hiểu cho người mới.
>    * Phần **Nội dung Rule / Skill / File cấu hình**: Viết đầy đủ, chi tiết, chuyên nghiệp và chuẩn kỹ thuật.

---

## Output Template Structure (Cho các file báo cáo)

Mọi báo cáo kỹ thuật dạng Markdown khi xuất ra PHẢI tuân thủ cấu trúc 4 phần rõ ràng sau:

```markdown
# [Tên tính năng / Tên dự án]: Tóm tắt tiến độ

- **Thời gian / Mục tiêu:** [Tóm tắt ngắn 1-2 câu]
- **Tình trạng tổng quan:** [Trạng thái đời thường: Đang chạy / Đã xong / Tắc nghẽn ở bước nào]

---

## 1. Ranh giới an toàn đã chốt
- [Giải thích các quy tắc an toàn: không ghi đè code dở, không sửa file quan trọng, dữ liệu gốc chỉ đọc, không phát sinh chi phí ngoài ý muốn]

## 2. Chi tiết từng giai đoạn (Ngôn ngữ đời thường)
### [Mã giai đoạn / Tên tính năng]
- **Trạng thái:** [Đã xong / Đang làm dở / Đang chờ kiểm tra]
- **Những gì đã làm được:** [Mô tả tính năng bằng hành vi người dùng, không nói bằng tên class/hàm nội bộ]
- **Số liệu & Kết quả (nếu có):** [Chuyển số đo kỹ thuật thành thời gian thực tế, tỷ lệ đúng/sai và mức tiêu hao tài khoản]
- **Điểm còn vướng / Chưa xong:** [Giải thích nguyên nhân đời thường]

## 3. Danh sách việc cần làm tiếp theo (Action Checklist)
1. [Hành động cụ thể: Ai làm, cần bấm nút gì hoặc mở công cụ nào]
2. [Hành động tiếp theo]
3. [Hành động tiếp theo]

## 4. An toàn dữ liệu
- [Khẳng định ngắn gọn: Dữ liệu gốc nguyên vẹn, không bị mất mát hay chỉnh sửa ngoài ý muốn]
```

---

## Dictionary: Bảng quy đổi thuật ngữ kỹ thuật sang ngôn ngữ nói

Khi phát hiện các khái niệm chuyên sâu trong văn bản báo cáo, AI bắt buộc phải quy đổi theo bảng sau:

| Thuật ngữ gốc (Technical Term) | Cách diễn đạt đời thường cho người mới |
| :--- | :--- |
| `Gate / Gate passed / Gate pending` | Đã xong / Đang chờ kiểm tra thực tế / Chưa đạt bài test |
| `Dirty snapshot / Working tree` | Các file code đang viết dở, chưa lưu/commit |
| `Fixture / Mock data` | Dữ liệu mẫu dùng để chạy thử nghiệm |
| `Cold run / Cold timing` | Đo tốc độ thực tế từ đầu (không dùng bộ nhớ đệm / cache) |
| `Inference / Provider job` | Lệnh gọi mô hình AI xử lý công việc |
| `Stale / Cache invalidation` | Dữ liệu cũ đã hết hạn, cần làm mới lại |
| `Regression suite / 843 passed` | Bài kiểm tra tự động xem tính năng mới có làm hỏng tính năng cũ không |
| `Compileall / diff check` | Kiểm tra cú pháp xem code có bị gõ sai hay lỗi chính tả không |
| `Strict response schema` | Bắt AI phải trả lời theo đúng khung định dạng đã quy định |
| `Audio lineage / Trailing speech` | Đo độ dài giọng đọc thật, kiểm tra xem có bị nói quá nhanh hoặc khoảng lặng bất thường |
| `Fail-closed` | Tự động dừng lại để bảo vệ hệ thống khi phát hiện có điểm bất thường |
| `Hash verification / Digest` | Kiểm tra mã toàn vẹn để chắc chắn file không bị sửa lén hay mất dữ liệu |

---

## Core Writing Principles (Nguyên tắc cốt lõi)

1. **Nguyên tắc "Đồng nghiệp hướng dẫn bạn mới":**
   * Viết báo cáo như đang ngồi cạnh giải thích cho một lập trình viên mới vào dự án.
   * Sử dụng đại từ xưng hô tự nhiên: *"Hệ thống đã..."*, *"Bạn cần..."*, *"Chúng ta sẽ..."*.

2. **Đơn giản hóa nhưng giữ nguyên sự thật logic:**
   * Dễ hiểu không có nghĩa là lược bỏ thông tin quan trọng. Nếu mô hình AI bị chậm vì hết quota 5 giờ, phải nói rõ là *"đang chờ hồi lượt gọi miễn phí"*, tuyệt đối không nói vu vơ là *"hệ thống đang lỗi"*.

3. **Làm rõ kết quả quyết định:**
   * Nêu rõ mô hình nào được chọn, mô hình nào bị loại và vì sao (dựa trên tốc độ, chất lượng hay chi phí).

4. **Luôn kết thúc bằng hành động cụ thể:**
   * Người đọc xong phải biết ngay bước tiếp theo mình cần làm gì (mở phần mềm nào, kiểm tra file nào, bấm nút gì).
