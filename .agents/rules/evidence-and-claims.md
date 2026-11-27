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
| `IMPLEMENTED_ACTIVE` | Code tồn tại **và** thực sự chạy trong scene/luồng production |
| `IMPLEMENTED_DORMANT` | Code tồn tại nhưng không được gọi / không wire vào scene đang dùng |
| `DESIGNED_ONLY` | Mới có thiết kế/tài liệu, chưa có code |
| `NEEDS_RUNTIME_OR_EDITOR_VERIFICATION` | Không thể kết luận nếu không mở Unity Editor hoặc chạy thật |

## EV-03 — Phân loại mức bằng chứng của một claim

| Nhãn | Nghĩa |
| --- | --- |
| `OFFICIAL_DOC_VERIFIED` | Đã tra tài liệu chính thức hiện hành của tool/SDK |
| `LOCAL_RUNTIME_VERIFIED` | Đã quan sát hành vi thật trên máy này (log, output lệnh, nội dung thực sự được load) |
| `STATICALLY_VERIFIED` | Đọc trực tiếp từ source/YAML/config, chưa chạy |
| `SUPPORTED_BUT_NEEDS_RUNTIME_PROOF` | Tài liệu nói khả thi, nhưng project chưa chứng minh bằng lần chạy thật |
| `NEEDS_EXTERNAL_VERIFICATION` | Cần bên thứ ba / hạ tầng ngoài để xác nhận |
| `NEEDS_EDITOR_VERIFICATION` | Cần mở Unity Editor (wiring scene/prefab/`.asset`, binding `m_Script`) |
| `NEEDS_RUNTIME_VERIFICATION` | Cần chạy thật (Play Mode, server thật, VPS thật) |
| `INFERENCE` | Suy luận, chưa xác minh |
| `NOT_VERIFIED` | Chưa kiểm tra |
| `OWNER_DECISION_REQUIRED` | Không phải câu hỏi kỹ thuật; owner phải quyết |
| `OPEN_QUESTION` | Chưa có quyết định |
| `INCORRECT_OR_OVERCLAIMED` | Phát biểu trước đây sai hoặc mạnh hơn bằng chứng |

Khi trạng thái tiến hoá của bằng chứng có ích, dùng thang: `DESIGNED` → `IMPLEMENTED` → `STATICALLY_REVIEWED` → `LOCALLY_TESTED` → `INTEGRATION_TESTED` → `LOAD_TESTED` → `PRODUCTION_VERIFIED`.

## EV-04 — Runtime thắng static khi mâu thuẫn

Khi kết luận rút từ đọc tĩnh (source, scene YAML) mâu thuẫn với bằng chứng runtime đã có (log Console, hành vi quan sát được trong game), **không** được chọn kết luận tĩnh chỉ vì nó hợp lý hơn. Dừng lại và xin bằng chứng runtime cụ thể (**nguyên văn log**, không phải diễn giải).

Đọc tĩnh đủ mạnh để **loại trừ** một giả thuyết (chứng minh điều gì đó không thể xảy ra, ví dụ một hàm không được gọi ở đâu cả). Nó **không** đủ mạnh để **xác nhận** một giả thuyết chống lại bằng chứng runtime trái ngược.

## EV-05 — Wiring Unity không chứng minh được từ source

Scene / prefab / ScriptableObject wiring không bao giờ chứng minh được chỉ bằng đọc code. Nói thẳng ra điều đó thay vì đoán.

Đặc biệt (xem `coding-convention.md` UCC-28): sau khi move/rename/split một file định nghĩa `MonoBehaviour`/`ScriptableObject`, "nó compile được" và "scene YAML vẫn có guid" đều **không** chứng minh binding `m_Script` còn sống. Phải mở đúng asset đích và đọc dòng `m_Script`.

## EV-06 — Nhãn trong `CODEBASE_MAP.md` là hợp đồng, không phải trang trí

`CODEBASE_MAP.md` gắn nhãn độ tin cậy cho từng phát biểu (`Đã xác minh từ code`, `Cần kiểm tra thêm trong Unity Editor`). Agent khác tin các nhãn đó mà không đọc lại.

- Không bao giờ nâng cấp một nhãn mà chính bạn chưa tự xác minh.
- Map cũ sai còn tệ hơn không có map. Cập nhật đúng section bị ảnh hưởng trước khi báo done, chỉ sửa section đó, không viết lại cả file.

## EV-07 — Ranh giới G0 (hạ tầng always-online) chưa được chứng minh

Control-plane phải biết: **G0 chưa được coi là hoàn thành.** Không claim `VERIFIED` cho bất kỳ mục nào dưới đây khi chưa có lần chạy thật:

- Build Linux x64 Dedicated Server; build client
- Chạy thật server/client cục bộ; bằng chứng State Authority; bằng chứng replication
- Firewall/UDP trên VPS; readiness/heartbeat
- Mức độ sẵn sàng của `Tools/DedicatedServerOrchestrator/` so với contract cần có (**chưa audit**)
- Vòng đời tiến trình/PID; dọn dẹp sau crash
- Hành vi reconnect trên Internet thật (không phải LAN)
- Benchmark RAM/CPU; số tiến trình chạy song song được; reboot VPS
- Vòng đời logging production

Sự hiện diện tĩnh của file/script **không** phải bằng chứng runtime.

## EV-08 — Báo cáo phải nêu cả cái không làm

Mọi báo cáo hoàn thành phải nêu rõ: file đã đổi, bước kiểm tra thật sự đã chạy, và **cái gì chưa verify + vì sao**. Trong repo này không có pipeline build/test CLI:

- Compile check = mở Unity Editor 6000.0.74f1 với Console sạch, hoặc build `Assembly-CSharp.csproj` trong Rider/VS (chỉ compile C#, không phải build player).
- `Assets/Tests/EditMode/EditMode.asmdef` tồn tại nhưng **không có file test nào**; chạy qua `Window > General > Test Runner` nếu có test được thêm.
- Verification thực tế = bước Play Mode thủ công từ một scene production trực tiếp dưới `Assets/Scenes/`. Mỗi section hệ thống trong `CODEBASE_MAP.md` có phần "Cách test nhanh" — dùng đúng các bước đó.

Khi không có check tự động nào cover được thay đổi, "verification" là **một bước Play Mode thủ công được nêu tên cụ thể**, không phải một pass/fail tự động.

## EV-09 — Không tin báo cáo của agent trước như tin bằng chứng

Báo cáo của một agent (kể cả của chính bạn ở lượt trước) là **claim**, không phải evidence. Khi review hoặc tiếp nối công việc: đọc lại repository thật. Migration report / summary không thay thế được việc audit lại từ đầu.
