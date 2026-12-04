**VERDICT: CTO_REJECT** — Phase 3, Stage 3.2, Revision R7.

**`CTO-R5-POL02-JSON = CLOSED`.** Cả 7 finding đã khóa đều đóng. S4 đã ký `QA_PASS` đúng revision, và 9/9 AC đạt ở mốc kỹ thuật. Lý do duy nhất chặn chữ ký S5 là **G6**. Manifest R7 chứa một tệp bytecode Python ngoài danh sách `Allowed Files`. RS-01 quy định vi phạm G6 vẫn chặn sau `QA_PASS`. [Biên bản S4](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/qa_stage32_r7_output.md:1) · [Quy tắc chấm CTO](D:/Multi-Agents-Harness/.agents/rules/review-scorecard.md:18)

| Định danh | SHA-256 |
|---|---|
| `candidateManifestSha256` | `B0F64BD31DEFC3576071A3ECC73895D47E2F3465738908D5B2DCC5AFFCAF2ACC` |
| `sharedPackageSha256` | `0a368ec28cdf12001f24ae8e569f12932a4bc264b76d88df11c08a5aaa3b41f7` |

### Finding chặn G6

`Tools/AgentHarness/scripts/wsl/__pycache__/harness_wsl_identity_probe.cpython-312.pyc` vắng mặt trong manifest R5, xuất hiện ở R6 và **đổi SHA tại R7**. S5 băm trực tiếp tệp trên đĩa được `120CCD11A7BA4F8374ACDB1CA93E7FAB0BBF5B9354179E3C53FEBB460EC35FF5`, khớp mục 326 của manifest R7. Git cũng liệt kê đúng đường dẫn này là tệp untracked. Plan cho phép sửa `harness_wsl_identity_probe.py` và suite hồi quy, còn danh sách được duyệt không gồm `__pycache__`. Như vậy, 132/132 hash khớp xác nhận chính tệp ngoài phạm vi đã nằm trong ứng viên được ký. [Manifest R6](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r6_evidence/stage32_r6_candidate_manifest.json:322) · [Manifest R7](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r7_evidence/stage32_r7_candidate_manifest.json:326) · [Allowed Files](D:/Multi-Agents-Harness/docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md:119)

**Cách đóng finding:** Hai lệnh Python trong suite nạp probe trực tiếp từ cây nguồn bằng `exec_module`. Thêm `-B` cho hai lần gọi này, loại đúng tệp cache khỏi cây ứng viên trước khi đóng gói, rồi xác minh nó vẫn vắng mặt sau hồi quy. Packager sao chép đệ quy thư mục `scripts`, nên cần kiểm cả `RELEASE_MANIFEST.json` của gói mới. Thư mục Portable tạm của R7 đã hết tồn tại tại đường dẫn Host ghi lại. S5 xác nhận SHA Portable từ các log khớp nhau, còn finding G6 được chứng minh trực tiếp trên **candidate manifest**. Lượt ký tiếp theo cần dùng SHA mới cho cả S4 và S5. [Lần gọi thứ nhất](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs:1216) · [Lần gọi thứ hai](D:/Multi-Agents-Harness/Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs:1329) · [Bộ đóng gói](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/package_windows.mjs:135)

### Kiểm chứng POL-02

S5 đọc trực tiếp probe và xác nhận cả `verified-account.json`, `account_metadata.json` và `credential-user-scope` đi qua cùng helper. Helper kiểm loại tệp, danh tính inode OAuth và kích thước trên descriptor trước `os.read`, rồi đóng descriptor trong `finally`. Khi không xác định được danh tính OAuth do lỗi quyền hoặc I/O, probe dừng trước vòng đọc metadata. S5 chạy độc lập `main()` trong bộ nhớ với `PermissionError` và `EIO` tại cả `os.lstat` lẫn `os.stat` đích symlink. **4/4 trả `78`, stdout rỗng, `os.open = 0`, `os.read = 0`.** [Probe](D:/Multi-Agents-Harness/Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py:26) · [Điểm gọi từ Harness](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs:136)

Trên WSL2 thật, S5 đối chiếu assertion của script Linux với log Host. Ba nguồn hợp lệ trả đúng digest. Sáu ca liên kết trên ba đường và hai ca `chmod 000` trên hai đường JSON đều trả `78`, stdout rỗng và không đọc byte nào. Đây là kết quả chạy trên Host theo IDE-08. [Assertion Linux](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/wsl_pol02_linux_verify.py:59) · [Log WSL2](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r7_evidence/stage32_r7_real_server_audit_raw.log:41)

### Scorecard G1–G10

| Cổng | Kết quả | Căn cứ |
|---|---|---|
| G1 · Quy trình | PASS | S4, Host Summary và SHA manifest do S5 tự băm khớp nhau. Đủ 132 đường dẫn riêng biệt, 132/132 hash khớp. |
| G2 · Biên dịch | PASS | S5 chạy `node --check` trên 53/53 tệp JS/MJS trong manifest và `tsc --noEmit` trên frontend. Tất cả `exit 0`. |
| G3 · Hồi quy | PASS | Host đạt 316/316 ca trong 29 suite và 13/13 E2E offline, tổng 329/329. Suite Stage 3.2 đạt 21/21. |
| G4 · Test hành vi | PASS | Lỗi quyền còn mở ở R6 đã có kết quả GREEN trên R7. S5 kiểm thêm bốn nhánh lỗi quyền/I/O. Ba gói RED đều bị gate từ chối đúng nguyên nhân. |
| G5 · Truy vết AC | PASS | S5 chạy GREEN với `--verify-artifacts`, nhận `exit 0`, đủ 9 ID, `verifiedArtifactsCount=9`, `isPartial=false`. |
| G6 · Phạm vi | **FAIL** | 7/7 tệp bảo toàn khớp nguyên byte. Có một tệp `.pyc` ngoài Allowed Files trong manifest R7. |
| G7 · Kiểm tĩnh | PASS | S5 quét secret trên 353 tệp, kết quả `0/0`. JSCC trong sandbox gặp `spawnSync EPERM`. Số liệu JSCC dùng để chấm đến từ Host R7, gồm 116 tệp, 0 blocker, 12 advisory và 608 nợ cũ BR-026. |
| G8 · Hồ sơ | PASS | STATUS, checkpoint §15, mục lục Plan, error ledger và biên bản S4 truy được đến lượt R7. |
| G9 · Finding nặng | **FAIL** | Còn một finding `Required` về phạm vi, chính là finding G6 ở trên. Cả 7 finding đã khóa đều `CLOSED`. |
| G10 · Runtime | PASS | Host đạt 14/14 kiểm tra server thật. Log Clean-Room và các suite giao diện khớp SHA Portable. Ba mục Owner UAT được Plan ghi riêng. |

Các gói RED lần lượt trả `exit 1` vì sai SHA raw log (`tampered`), dùng mock cho AC yêu cầu `REAL_RUNTIME` (`mock`), và dùng trạng thái cấp gói `FIX_VERIFIED` (`bypass`). [Gói GREEN](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r7_evidence/stage32_r7_evidence_packet_green.json) · [Host Summary](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r7_evidence/stage32_r7_host_summary.json) · [Log Portable và JSCC](C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/stage32_r7_evidence/stage32_r7_portable_raw.log)

### Đối chiếu 9 AC

| AC | Kết quả | Bằng chứng quyết định |
|---|---|---|
| AC-3.2-01 | PASS | Hai distro WSL2 có digest riêng, binding tồn tại qua F5 và restart, gỡ Beta cập nhật cả UI lẫn đĩa. POL-02 đóng trên cả ba đường. |
| AC-3.2-02 | PASS | Ma trận phân loại dự án, ràng buộc Business/Personal và cổng quota theo provider đạt. |
| AC-3.2-03 | PASS | Bốn route chuyển hãng cũ trả `410`. Phân vai đa provider giữ đúng sau F5. |
| AC-3.2-04 | PASS | Lane độc lập hoàn tất khi lane khác chờ quota. Các ca gộp probe, backoff và nhận lại checkpoint đạt. |
| AC-3.2-05 | PASS | Source và Portable đạt kiểm tra bốn tab mobile, vùng chạm, tràn ngang và Copy LAN. Bộ ảnh có 11 PNG `390×844` và 5 PNG `1440×900`. |
| AC-3.2-06 | PASS | Banner hiện khi có yêu cầu chờ, mở đúng mục phê duyệt và biến mất sau xử lý. |
| AC-3.2-07 | PASS | Migration SQLite, lưu digest, TTL, thu hồi qua restart và TLS đạt. Bearer hết hạn trả `401`. |
| AC-3.2-08 | PASS | Các ca replace và delete giữ nguyên byte Owner sửa xen giữa và hoàn tất rollback. |
| AC-3.2-09 | PASS | Hồi quy, audit server, Clean-Room và gate đạt. Log ghi `postPlaywrightManifestVerified=true` và `strayHarnessNodeModules=false`. |

**`UAT_PENDING · OWNER-ONLY` còn đúng ba mục:** hoàn tất Google OAuth trên distro WSL2 mới chưa đăng nhập, thao tác trên điện thoại thật qua 4G + Tailscale, và chọn thư mục bằng hộp thoại Windows native. Biên bản S5 được bàn giao tại phản hồi này theo chế độ chỉ đọc. [Plan nghiệm thu](D:/Multi-Agents-Harness/docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md:185)