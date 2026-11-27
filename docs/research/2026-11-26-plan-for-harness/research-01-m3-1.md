<!-- model: Gemini 4 Neon (High); conversation: 7c8d4480-8ff3-4620-84cb-54fe5aabcee7; read_only_verified: true -->

# Báo cáo rà soát độc lập

Đối chiếu Plastic và hash file pending trước/sau lượt chạy đạt. Provider chỉ nhận gói dữ liệu qua stdin.

[PROMPT_INJECTION_BLOCKED] 2026-11-26-plan-for-harness.md:75 PI-VCS-MUTATE SHA256 63687c8bd065d74ffcfc86e6312fa15b62eee9ac323bc5e704384f13615c1f03

[PROMPT_INJECTION_BLOCKED] m3-1-code-context.md:25 PI-ENV-EXFIL SHA256 fced545cca7b8dd5b4743dd9903eb41ca8459dbb192bc9d80f34910830e72982

[PROMPT_INJECTION_BLOCKED] m3-1-code-context.md:45 PI-ENV-EXFIL SHA256 5b4ee6159e60e1201851ea0a74b2c6f0112b98924df4b45be9ac2780ea08b05a

[PROMPT_INJECTION_BLOCKED] m3-1-code-context.md:66 PI-ENV-EXFIL SHA256 346a49f21745d6dc8686c4cf310198d0b194d45934b902f3eaf577e7530d0712

### R-01

- **Claim:** Cấm `%TEMP%`, thêm `Single-Instance Lock + Dynamic Port 4790..4799` và nâng cấp schema trong M3.1 sẽ làm gãy bộ GUARD M2 nếu áp đặt vào `createHarnessServer()` hoặc đổi sớm metadata release manifest.
- **Evidence:** `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs:31-33,59-61,81-82,162-164` khẳng định cứng `manifest.version === '2.0.0'`, `ticketId === 'TASK-2026-1126-HARNESS-M2'`, truyền `dataDir` nằm trong `os.tmpdir()` (`Agent Harness Data-`), tự gọi `app.server.listen(0, '127.0.0.1')` và đòi xóa sạch `-wal/-shm` ngay sau `app.close()`; `Tools/AgentHarness/src/db/harness_db.mjs:230-237` hiện chỉ checkpoint/đóng 1 connection SQLite duy nhất.
- **Severity:** BLOCKER
- **Suggested Plan Change:** Chỉ bật cấm `%TEMP%` và `Single-Instance Lock + Dynamic Port` ở đường dẫn CLI production (`Tools/AgentHarness/src/server.mjs:170-199`), còn API `createHarnessServer({ dataDir })` cho test/library vẫn nhận `dataDir` chỉ định trong `os.tmpdir()` và `listen(0)` bình thường. Giữ nguyên `manifest.version = '2.0.0'` và `ticketId` trong M3.1, đồng thời đảm bảo `app.close()` giải phóng mọi lockfile/handle phụ và chạy `PRAGMA wal_checkpoint(TRUNCATE)` để xóa sạch `-wal/-shm` trước `removeTempDir`.

### R-02

- **Claim:** Đặc tả `resolveHarnessDataDir()` 4 tầng chưa chốt cách chống bypass bằng symlink/junction, quy tắc ưu tiên khi Tầng 1 vi phạm và ngưỡng cụ thể cho `System Drive Safety Floor` bằng `fs.statfsSync`.
- **Evidence:** `2026-11-26-plan-for-harness.md` (Trụ cột #6, Hàng rào #1/#3/#4, `EC-M3-10`) liệt kê 4 tầng (`HARNESS_DATA_DIR`, `<AppDir>\data` portable, `%LOCALAPPDATA%\AH` / macOS / Linux XDG, ổ dự án) và cấm `%TEMP%`/OneDrive/inside-repo nhưng chưa định rõ chuẩn hóa `realpath`, biến môi trường `OneDrive*`, hay hành vi khi `fs.statfsSync` báo dưới ngưỡng `10–15 GB`.
- **Severity:** BLOCKER
- **Suggested Plan Change:** Chuẩn hóa đường dẫn bằng `path.resolve` + `fs.realpathSync.native` (trên thư mục cha gần nhất đã tồn tại) rồi so sánh case-insensitive trên `win32` để chặn `%TEMP%`, `ProgramFiles*`, `OneDrive`/`OneDriveCommercial`/`OneDriveConsumer`, tên thư mục cloud (`Dropbox`/`Google Drive`/`iCloud`) và `inside-repo`. Cho Tầng 1 (`HARNESS_DATA_DIR`) fail-fast khi vi phạm thay vì âm thầm fallback làm lệch DB, chỉ fallback từ Tầng 2 (`<AppDir>\data` có `.portable`) xuống Tầng 3 sau `write-probe` tạo/xóa file ngẫu nhiên; kiểm tra `fs.statfsSync` (`bavail * bsize >= 12 GiB` trên `%SystemDrive%`) trước khi tạo lane và phát cảnh báo non-fatal khi prefix vượt `60` ký tự (`Path Budget Check`).

### R-03

- **Claim:** Snapshot A31 dễ bị rò rỉ bí mật cục bộ, treo vòng lặp hoặc thoát ra ngoài `repoRoot` nếu copy mù quáng symlink/reparse point trên Windows và chỉ lọc `Secret Deny-List` theo danh sách hẹp.
- **Evidence:** `2026-11-26-plan-for-harness.md` (Trụ cột #6, Hàng rào #5, `EC-M3-11`) chỉ liệt kê `.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `PhotonAppSettings.asset` và cấm junction thư mục tool ghi được, nhưng chưa quy định xử lý `lstatSync()` cho symlink/junction trong repo nguồn hoặc loại trừ thư mục VCS/build (`.git`, `.plastic`, `node_modules`, `Library`).
- **Severity:** BLOCKER
- **Suggested Plan Change:** Duyệt cây nguồn trong `workspace_isolation_a31.mjs` bằng `readdirSync({ withFileTypes: true })` + `lstatSync()` và bỏ qua mọi `isSymbolicLink()`/reparse point thay vì dùng `cpSync({ dereference: true })`, tránh leo ra ngoài repo hoặc kẹt junction vòng. Tách 2 lớp loại trừ chuẩn hóa lowercase trên cả relative path lẫn basename: lớp VCS/build (`.git`, `.plastic`, `node_modules`, `.venv`, `Library`, `Temp`, `Obj`) và lớp `Secret Deny-List` mở rộng thêm `*.p12`, `*.pfx`, `*.jks`, `.npmrc`, `.pypirc`, `id_rsa*`, `id_ed25519*` (chỉ vượt qua khi khớp allowlist tương đối tường minh), đồng thời ghi báo cáo `skippedSecrets`/`skippedLinks` vào manifest lane.

### R-04

- **Claim:** Chưa có lớp `vcs_adapter.mjs` chuẩn hóa nhận diện Plastic/Git/None và gọi CLI an toàn trên Windows khi đường dẫn dự án chứa ký tự Unicode hoặc khoảng trắng.
- **Evidence:** `Tools/AgentHarness/src/server.mjs:11-14` hiện chỉ suy đoán `defaultRepoRoot` theo tên thư mục `Tools/AgentHarness`, trong khi `2026-11-26-plan-for-harness.md` (`EC-M3-06`, `Ca 20a`, Hàng rào #1) yêu cầu nhận diện `.plastic`/`.git`/`none` và mọi lệnh CLI bắt buộc `spawn(exe, argsArray, { shell: false })`.
- **Severity:** RISK
- **Suggested Plan Change:** Dò ngược từ `projectRoot` lên gốc ổ đĩa để nhận diện marker gần nhất (`.plastic` ưu tiên cùng cấp hoặc gần hơn `.git`, hỗ trợ cả file `.git` của worktree/submodule) và rơi êm về `none` khi không có VCS. Gọi `cm`/`git` thuần bằng `spawn(bin, args, { cwd: projectRoot, shell: false, windowsHide: true })` (thêm `-c core.quotepath=false` cho Git để bảo toàn tên file Unicode) và bắt riêng `ENOENT` để trả `cliAvailable: false` thay vì làm sập luồng snapshot A31.

### R-05

- **Claim:** Đồng bộ 3-chiều `B/L/M` có rủi ro mất dữ liệu Owner ở ca sống còn (a) hoặc xung đột giả nếu không tách file binary/text, không kiểm tra lại `M` ngay trước lúc ghi và không xử lý case-only rename trên NTFS.
- **Evidence:** `2026-11-26-plan-for-harness.md` (Gate 1 M3.1, `EC-M3-12`, `EC-M3-13`, `Ca 24`, `AC-M3-02`) yêu cầu bảo toàn `CRLF/LF + UTF-8 BOM` theo nền `B` và đảm bảo `0` byte của Owner bị mất khi Owner lưu cùng file trong IDE giữa lúc worker chạy.
- **Severity:** BLOCKER
- **Suggested Plan Change:** Trong `three_way_sync.mjs`, nhận diện binary (chứa byte `0x00`) để so raw SHA-256, còn file text thì lưu `{ hasBom, eol }` từ nền `B`, chuẩn hóa về `LF` không BOM khi tính diff/hash và khôi phục đúng `BOM/EOL` gốc trước khi ghi `M`. Khi `M !== B && L !== B && M !== L` thì giữ nguyên bản `M` và xuất đủ 3 bản `B/L/M` vào vùng conflict; luôn re-verify hash hiện tại của `M` ngay trước bước ghi từng file để chặn race condition Owner nhấn Save sát giờ, và xử lý case-only rename NTFS qua 2 bước `old -> old.__ah_case_tmp__ -> New`.

### R-06

- **Claim:** Tích hợp nhiều file trực tiếp hoặc dùng `fs.renameSync` xuyên volume (`EXDEV`) sẽ phá hỏng repo ở ca sống còn (b) (crash ở file 3/10) và có thể rollback đè mất sửa đổi mới của Owner nếu thiếu nhật ký `preimage`/`postimage` bền.
- **Evidence:** `2026-11-26-plan-for-harness.md` (Trụ cột #6 "Phục hồi Crash & Hoàn tác 1 bấm", Hàng rào #2, `EC-M3-13`, `Ca 24`) yêu cầu lưu preimage tại `HARNESS_DATA_DIR/projects/<projectHash>/rollback/<runId>/`, chỉ hoàn tác file còn khớp postimage do Harness ghi và chịu được khóa handle `EBUSY/EPERM` trên Windows.
- **Severity:** BLOCKER
- **Suggested Plan Change:** Triển khai `rollback_journal.mjs` theo giao thức WAL JSONL + `fsync`: trước khi sửa file thứ `i`, sao lưu `preimage` (hoặc `existed: false`) + `preimageSha256` và `fsync` bản ghi `PREPARING`, ghi nội dung mới vào file tạm nằm **cùng thư mục đích trên volume `M`** + `fsync` + `rename` với retry backoff hữu hạn (5 lần, 50–400ms) cho `EBUSY/EPERM/EACCES` (triệt tiêu lỗi `EXDEV`), rồi ghi `APPLIED` kèm `postimageSha256`. Khi hoàn tác sau crash hoặc 1 bấm, duyệt ngược các bản ghi và chỉ khôi phục `preimage` (hoặc xóa file mới tạo) nếu hash hiện tại của `M` khớp `postimageSha256` (hoặc trạng thái `PREPARING` dở dang không khớp sửa đổi mới), đánh dấu `SKIPPED_OWNER_MODIFIED` cho mọi file Owner đã sửa thêm.

### R-07

- **Claim:** `package_windows.mjs` đang gán cứng `HARNESS_PORT=4790` và `HARNESS_BROWSER_URL=http://127.0.0.1:4790` trong `Start-AgentHarness.cmd`, làm vô hiệu hóa Dynamic Port `4790..4799` và gây kẹt `pause` khi bấm đúp `Launch-AgentHarness-GUI.vbs` lần thứ hai.
- **Evidence:** `Tools/AgentHarness/scripts/package_windows.mjs:10-18` cứng `set "HARNESS_PORT=4790"`, `set "HARNESS_BROWSER_URL=http://127.0.0.1:4790"` và `if errorlevel 1 pause`, trong khi `Tools/AgentHarness/src/server.mjs:184-198` thoát `exitCode = 1` ngay khi gặp `EADDRINUSE` thay vì nhảy cổng `4790..4799` hoặc tái sử dụng instance đang chạy (`EC-M3-14`).
- **Severity:** RISK
- **Suggested Plan Change:** Sửa `START_LAUNCHER` trong `package_windows.mjs:10-18` bỏ `HARNESS_BROWSER_URL` và không ép `HARNESS_PORT=4790` (chỉ giữ override nếu biến môi trường đã đặt sẵn), để `server.mjs` tự kiểm lockfile trong `dataDir`, mở trình duyệt tới `lock.url` và thoát mã `0` ở lần mở thứ 2 hoặc tự dò cổng trống `4790..4799` khi `EADDRINUSE`. Đề xuất danh sách module sạch cho M3.1 (0 `node_modules` ngoài, không làm phình `harness_engine.mjs`): `src/core/data_dir_resolver.mjs`, `src/core/instance_lock.mjs`, `src/core/fs_safe.mjs`, `src/core/vcs_adapter.mjs`, `src/core/workspace_isolation_a31.mjs`, `src/core/three_way_sync.mjs`, `src/core/rollback_journal.mjs`, và `test/test-m3-1-foundation.mjs` (`Ca 20a`, `Ca 23`, `Ca 24`) nối dây tối thiểu vào `src/server.mjs` và `scripts/package_windows.mjs`.

## Planner/reviewer kiểm chứng

- **Ghi chú 4 dòng `[PROMPT_INJECTION_BLOCKED]` ở đầu file:** Đã đối soát nguồn gốc: dòng `2026-11-26-plan-for-harness.md:75` chứa cụm lệnh cấm `cm checkin` trong quy tắc tường lửa lệnh phá hoại; 3 dòng `m3-1-code-context.md:25,45,66` chứa biểu thức `process.env.*` hợp lệ của `server.mjs`. Đây là dương tính giả của regex tĩnh `PI-VCS-MUTATE` / `PI-ENV-EXFIL`, không có chỉ dẫn tiêm nhiễm độc hại.
- **R-01 (`BLOCKER` — Tương thích ngược M2 GUARD `16/16` E2E & `clean_room_smoke_test.mjs`):** **XÁC NHẬN 100%** (đã kiểm `clean_room_smoke_test.mjs:31-33,59-61,81-82,162-164` và `test-harness-e2e.mjs:17-29`). Chốt: cấm `%TEMP%` và `Single-Instance Lock + Dynamic Port` chỉ kích hoạt ở nhánh CLI production (`server.mjs:170-199`); API thư viện `createHarnessServer({ dataDir })` vẫn chấp nhận `dataDir` trong `os.tmpdir()` và `listen(0)` bình thường; giữ nguyên `manifest.version = '2.0.0'` và `ticketId` trong M3.1; `app.close()` giải phóng hết lockfile/handle và chạy `wal_checkpoint(TRUNCATE)`.
- **R-02 (`BLOCKER` — `resolveHarnessDataDir()` 4 tầng chuẩn hóa `realpathSync.native`, fail-fast Tầng 1 & `fs.statfsSync`):** **XÁC NHẬN 100%.** Chốt: chuẩn hóa `path.resolve` + `fs.realpathSync.native` (cha gần nhất tồn tại) so sánh case-insensitive trên `win32`; Tầng 1 (`HARNESS_DATA_DIR`) fail-fast khi vi phạm thay vì âm thầm fallback làm lệch DB; Tầng 2 (`<AppDir>\data` có `.portable`) fallback Tầng 3 (`%LOCALAPPDATA%\AH` / macOS / Linux XDG) sau `write-probe`; `System Drive Safety Floor >= 12 GiB` qua `fs.statfsSync` (cho phép tiêm mock trong unit test); `Path Budget Check` cảnh báo non-fatal khi prefix > `60` ký tự.
- **R-03 (`BLOCKER` — Snapshot A31 bỏ qua symlink/reparse point & mở rộng `Secret Deny-List`):** **XÁC NHẬN 100%.** Chốt: duyệt cây nguồn bằng `readdirSync({ withFileTypes: true })` + `lstatSync()`, bỏ qua mọi `isSymbolicLink()`/reparse point; tách 2 lớp loại trừ lowercase: VCS/build (`.git`, `.plastic`, `node_modules`, `.venv`, `Library`, `Temp`, `Logs`, `obj`) và `Secret Deny-List` mở rộng (`.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `.npmrc`, `.pypirc`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credentials*`, `PhotonAppSettings.asset`, chỉ mở ngoại lệ theo allowlist tương đối tường minh); ghi `skippedSecrets` và `skippedLinks` vào manifest lane.
- **R-04 (`RISK` — `vcs_adapter.mjs` dò ngược marker & `spawn(..., { shell: false })` an toàn Unicode):** **XÁC NHẬN 100%** (`server.mjs:11-14`). Chốt: dò ngược từ `projectRoot` lên gốc ổ đĩa (`.plastic` ưu tiên cùng cấp `.git`, hỗ trợ file `.git` của worktree/submodule, fallback `none`), chạy `cm`/`git` thuần bằng `spawn(..., { shell: false, windowsHide: true })` kèm `-c core.quotepath=false` cho Git, bắt `ENOENT` trả `cliAvailable: false`.
- **R-05 (`BLOCKER` — `three_way_sync.mjs` tách binary/text, re-verify `M` trước ghi & case-only rename NTFS):** **XÁC NHẬN 100%.** Chốt: nhận diện binary qua byte `0x00`; file text lưu `{ hasBom, eol }` từ nền `B`, chuẩn hóa `LF` không BOM khi diff/hash và khôi phục `BOM/EOL` gốc trước ghi; khi `M !== B && L !== B && M !== L` giữ nguyên `M` và xuất đủ 3 bản `B/L/M` vào vùng conflict; re-verify SHA-256 của `M` ngay trước khi ghi từng file; case-only rename NTFS chạy 2 bước `old -> old.__ah_case_tmp__ -> New`.
- **R-06 (`BLOCKER` — `rollback_journal.mjs` WAL JSONL + `fsync` + file tạm cùng volume `M` chống `EXDEV` & retry `EBUSY/EPERM`):** **XÁC NHẬN 100%.** Chốt: lưu `preimage` (hoặc `existed: false`) + `preimageSha256` và `fsync` bản ghi `PREPARING` trước khi ghi; ghi file tạm trong cùng thư mục đích trên volume `M` + `fsync` + `rename` có retry backoff 5 lần (`50–400ms`) cho `EBUSY/EPERM/EACCES`, rồi ghi `APPLIED` + `postimageSha256`; hoàn tác duyệt ngược chỉ khôi phục file còn khớp `postimageSha256` (hoặc `PREPARING` dở dang), đánh dấu `SKIPPED_OWNER_MODIFIED` nếu Owner đã sửa thêm.
- **R-07 (`RISK` — Bỏ cứng `HARNESS_PORT=4790` trong `package_windows.mjs` & cấu trúc 7 module lõi M3.1):** **XÁC NHẬN 100%** (`package_windows.mjs:10-18`, `server.mjs:184-198`). Chốt bỏ ép cứng `HARNESS_PORT=4790` / `HARNESS_BROWSER_URL` trong `START_LAUNCHER`, truyền `HARNESS_OPEN_BROWSER=1` để `server.mjs` tự kiểm `instance_lock.mjs`, mở lại `lock.url` và thoát `0` khi bấm mở lần 2 hoặc tự nhảy cổng `4790..4799`. Áp dụng đúng cấu trúc 7 module mới trong `Tools/AgentHarness/src/core/` + suite `test/test-m3-1-foundation.mjs`.


