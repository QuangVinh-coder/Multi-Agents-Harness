<!-- model: codex:gpt-6-luna-medium; conversation: 01a241b7-68e9-75a2-bbb2-167793709913; read_only_verified: true; plan_sha256: d9bfba5b2667b405996464fa53949506838a8a64318dfbbeb0d614af15db038e -->
# Gate 7 Independent Plan Scan — R2 (`chat-ux-streaming-viewer-and-provider-rotation`)

- **R-01:** Đã đóng mốc checkpoint đa chế độ sang sau Wave 2 Lane 3, thêm `harness_supervisor.mjs` vào Lane 1, chốt Portable trả `404` cho tài liệu ngoài gói. Chỉ còn đồng bộ số tệp Lane 1 trong bảng phân công (`7` -> `8`).
- **R-02:** Đã đóng đầy đủ công tắc mặc định OFF, kiểm lại sau jitter, CSP/`frame-ancestors 'none'`/`Referrer-Policy: no-referrer`, nonce TTL + origin/source, TOCTOU descriptor, `413` và trần độ sâu/số nút Markdown. Điểm cần chốt rõ trước Grant: hòa giải hàm đọc công tắc với cờ `m32.allowSameProviderAutomaticRotation` cũ để 1 công tắc Owner duy nhất luôn có hiệu lực ngay khi bật/tắt.
- **R-03:** Đã đóng đầy đủ ánh xạ mã thoát `77`/`78`, giữ 2 biến thể usage, chọn fallback `text` trước spawn và đếm văn bản trợ lý thực phát chống stream rỗng.
- **Khắc phục áp dụng ngay trước M0:** Đã đồng bộ số tệp Lane 1 (`8` tệp) và chốt rõ hàm động `isSameProviderAutomaticRotationEnabled()` trong `D1` (production đọc duy nhất `owner-rotation-policy.json`; chỉ tương thích fixture test cũ khi `m32.allowSameProviderAutomaticRotation === true`).
