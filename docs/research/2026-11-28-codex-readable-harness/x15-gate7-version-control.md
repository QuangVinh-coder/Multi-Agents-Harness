# Gate 7 X15 — Adapter quản lý mã nguồn

Rà độc lập chỉ đọc bằng Codex `gpt-6.2-sol` High theo `OL-2026-11-28-X15`. `read_only_verified: true`. Kết quả PASS cho thiết kế lát 1 sau khi ghi R-01 và R-02 vào brief.

- **R-01.** Giữ đường dẫn cũ, export `detectProjectVcs` và `runVcsCommand`, tùy chọn `cwd`, `timeoutMs`, `spawnImpl`, trường kết quả và giá trị `ERR_*`. Giữ phụ thuộc `fs_safe.mjs`. Nếu thêm tên tệp đầy đủ, giữ một triển khai và re-export từ đường dẫn cũ. Startup đọc `.root`, engine đọc cả `.vcsType` và `.root`, bộ phân giải thư mục dựa vào `.vcsType` để bảo vệ dữ liệu. [Startup](../../../Tools/AgentHarness/src/server.mjs#L145) · [Engine](../../../Tools/AgentHarness/src/models/harness_engine.mjs#L364) · [Bộ phân giải thư mục](../../../Tools/AgentHarness/src/core/data_dir_resolver.mjs#L172)
- **R-02.** Đo bằng đồng hồ và tiến trình giả lập. Thứ tự trước khi chờ là timer mặc định 10.000 ms rồi tới listener. Hết giờ yêu cầu `SIGKILL`, đóng hai luồng, `unref`, dọn timer và listener một lần. `close` đến sau dọn dẹp giữ `signal: null`; nếu `close(null, 'SIGKILL')` phát ngay khi giả lập `kill`, kết quả giữ `signal: 'SIGKILL'`. Cả hai dùng `ERR_VCS_TIMEOUT`. Đầu vào sai trả `ERR_INVALID_ARG_VALUE` trước khi gọi tiến trình.

Foundation `Ca 20a|Ca 23.1` trên Node 24.14.0 đạt 4/4 trên baseline. Fixture bộ hẹn giờ và đầu vào sai trên baseline cũng đạt. SHA-256 của adapter là `E564D78C47CC6D2C3F387489AB901BEB5D89BE91A72D1C6E5331BC39DF7F66E2`, của tệp Foundation là `9692C11969EE08A9B88201574A6CA345FA7E7866B246CC6D95CFB9C1AD5E7502`.
