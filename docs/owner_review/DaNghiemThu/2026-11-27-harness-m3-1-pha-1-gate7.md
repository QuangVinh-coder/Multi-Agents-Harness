# Bản dễ đọc — Hoàn tất Pha 1 (Gate 7) Lát M3.1 & Trình Duyệt Bảng Phân Công Pha 2

> Tóm tắt từ: `docs/plans/2026-11-26-plan-for-harness.md`, `docs/research/2026-11-26-plan-for-harness/research-01-m3-1.md`, `.agents/config/model-policy.json`
> Cập nhật: 2026-11-27 01:05:00 +07:00

---

## 1. Ranh giới an toàn đã chốt

- **Pha 1 chỉ đọc 100% mã nguồn:** Chưa sửa bất kỳ dòng code nào trong `Tools/AgentHarness/**`, không chạm `Assets/**`, `Packages/**`, `ProjectSettings/**`.
- **Chỉ sau khi bạn duyệt Bảng phân công Pha 2 bên dưới**, Orchestrator mới đổi banner Plan sang `ACTIVE`, nhận khóa ghi `IN_PROGRESS` trong `docs/STATUS.md`, cấp `Assignment Grant` và cho đội agent viết code trên nhánh ảo cô lập.

---

## 2. Kết quả rà soát độc lập Gate 7 (`Gemini 4 Neon High`)

Lượt `RESEARCHER` độc lập (`conversation: 7c8d4480-8ff3-4620-84cb-54fe5aabcee7`, đã xác minh `read_only_verified: true` qua `cm status` + SHA-256 trước/sau) tìm ra **7 điểm kỹ thuật cốt lõi (`R-01..R-07`: 5 `BLOCKER`, 2 `RISK`)**, toàn bộ đã được đối chiếu và chốt giải pháp vào Plan M3.1:

1. **`R-01` (`BLOCKER` — Không làm vỡ 16 bài test nền M2):** Luật cấm `%TEMP%` và `Single-Instance Lock + Dynamic Port 4790..4799` chỉ bật khi người dùng chạy ứng dụng thật (CLI/Portable). Còn hàm `createHarnessServer({ dataDir })` phục vụ test vẫn nhận `os.tmpdir()` và `listen(0)` bình thường, giữ nguyên `manifest.version = '2.0.0'` và xóa sạch `-wal/-shm` khi đóng.
2. **`R-02` (`BLOCKER` — Chặn vượt rào `HARNESS_DATA_DIR` bằng symlink & kiểm dung lượng ổ `C:`):** Chuẩn hóa đường dẫn thật (`realpathSync.native`) để chặn tuyệt đối `%TEMP%`, `OneDrive`/`Dropbox`/`Google Drive`/`iCloud`, `Program Files` và đường dẫn lồng trong repo dự án. Nếu người dùng tự đặt `HARNESS_DATA_DIR` sai thì báo lỗi ngay (không âm thầm rơi sang thư mục khác làm lệch DB). Kiểm tra ổ hệ điều hành còn tối thiểu `12 GiB` trống trước khi dựng lane.
3. **`R-03` (`BLOCKER` — Snapshot A31 bỏ qua symlink/junction & khóa chặt bí mật):** Duyệt cây nguồn bằng `lstatSync()` và bỏ qua mọi symlink/reparse point để không bị leo ra ngoài repo hay lặp vô hạn; mở rộng danh sách chặn bí mật sang cả `*.p12`, `*.pfx`, `*.jks`, `.npmrc`, `.pypirc`, `id_rsa*`, `id_ed25519*`, `.env*`, `*.pem`, `*.key`, `PhotonAppSettings.asset`.
4. **`R-04` (`RISK` — Nhận diện VCS & đường dẫn tiếng Việt/khoảng trắng):** Dò ngược tìm `.plastic` / `.git` (kể cả file `.git` của worktree) hoặc thư mục thường; gọi `cm`/`git` bằng `spawn(..., { shell: false })` kèm `-c core.quotepath=false` để không gãy tên file tiếng Việt.
5. **`R-05` (`BLOCKER` — Đồng bộ 3-chiều `B/L/M` chống mất code Owner):** Tách file binary (có byte `0x00`) với file text; file text giữ nguyên `CRLF/LF` + `BOM` gốc; kiểm tra lại hash file trên cây chính ngay trước từng lần ghi; hỗ trợ đổi tên chỉ khác chữ hoa/thường trên Windows NTFS qua bước trung gian; khi Owner và worker cùng sửa khác nhau thì giữ nguyên bản của Owner và xuất đủ 3 bản `B/L/M` ra vùng xung đột.
6. **`R-06` (`BLOCKER` — Nhật ký chống mất điện giữa đợt tích hợp & lỗi `EXDEV` xuyên ổ):** Ghi nhật ký WAL (`PREPARING` → `APPLIED`) kèm `fsync` và lưu `preimage` trước khi sửa; ghi file tạm trên **cùng ổ đĩa đích** rồi `rename` kèm retry 5 lần cho lỗi `EBUSY/EPERM` của Windows Defender; khi hoàn tác 1 chạm chỉ khôi phục những file còn khớp bản Harness đã ghi (không bao giờ đè lên phần Owner vừa sửa thêm).
7. **`R-07` (`RISK` — Bỏ gán cứng cổng `4790` trong bộ chạy Portable):** Sửa `Start-AgentHarness.cmd` bỏ ép cứng `HARNESS_PORT=4790` và `HARNESS_BROWSER_URL`, chuyển sang cơ chế bấm mở lần 2 sẽ tự mở lại trình duyệt tới cửa sổ đang chạy (thoát mã `0`, không bị kẹt màn hình `pause`), hoặc tự nhảy cổng `4790..4799` nếu cổng `4790` bị app khác chiếm.

---

## 3. Cấu trúc 7 module mới của Lát M3.1 & Bảng phân công Pha 2 trình bạn duyệt

Toàn bộ mã nguồn mới nằm gọn trong `Tools/AgentHarness/` (`0 node_modules` ngoài):
- `src/core/fs_safe.mjs`, `data_dir_resolver.mjs`, `instance_lock.mjs`, `vcs_adapter.mjs`, `workspace_isolation_a31.mjs`, `three_way_sync.mjs`, `rollback_journal.mjs`
- `test/test-m3-1-foundation.mjs` (`Ca 20a`, `Ca 23`, `Ca 24` RED→GREEN, gồm 2 ca sống còn: Owner lưu file giữa lúc worker chạy & crash sau file thứ 3/10 + hoàn tác 1 bấm)
- Nối dây tối thiểu vào `src/server.mjs` và `scripts/package_windows.mjs`.

| Slot | Vai trò | Model / Effort | Fast Speed 1.5x | Nhiệm vụ |
| --- | --- | --- | --- | --- |
| `S1` | **ORCHESTRATOR** | `Gemini 4 Neon (High)` | — | Giữ khóa ghi, cấp Grant, điều phối nhánh ảo & tích hợp |
| `S2` | **TECH LEAD** | `Codex gpt-6.2-sol (xhigh)` | BẬT (`Business`) | Viết Hợp đồng API M3.1 phủ đủ `R-01..R-07` |
| `S3` | **CODING EXECUTOR** | `Codex gpt-6.2-sol (high)` | BẬT (`Business`) | Code 7 module + test RED→GREEN trên nhánh ảo |
| `S4` | **INDEPENDENT TESTER** | `Codex gpt-6.2-sol (high)` *(phiên độc lập)* | BẬT (`Business`) | Chạy toàn bộ test M3.1 + 16 GUARD M2 + Clean-Room, ký `company-qa PASS` |
| `S5` | **CTO (app)** | `Codex gpt-6.2-astra (medium)` *(độc lập)* | BẬT (`Business`) | Chấm G1–G10 đúng revision, ký `company-cto APPROVE` |

---

## 4. Việc cần bạn quyết định & An toàn dữ liệu

- **Cần bạn chốt:** Nhắn **"Duyệt Pha 2 M3.1"** để tôi kích hoạt Plan sang `ACTIVE`, mở khóa `IN_PROGRESS` và chạy đội Pha 2 theo bảng trên (hoặc báo điểm bạn muốn chỉnh trước khi chạy).
- **An toàn dữ liệu:** Pha 1 chỉ tạo báo cáo nghiên cứu, cập nhật Plan `DRAFT` và viết bản dễ đọc này; không chạm mã nguồn game Unity hay bất kỳ file code sản phẩm nào.
