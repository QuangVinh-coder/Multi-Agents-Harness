# HARNESS-M3-1-CONTRACT.md

**Ticket** `TASK-2026-1127-HARNESS-M3-1`  
**Chặng** M3 · Lát M3.1  
**Hợp đồng** S2 Tech Lead → S3 Coding Executor · Node.js 24 ESM · 0 dependency npm ngoài

Phạm vi triển khai gồm bảy module `Tools/AgentHarness/src/core/` được chỉ định dưới đây, `test/test-m3-1-foundation.mjs`, nhánh CLI trong `src/server.mjs` và `START_LAUNCHER` trong `scripts/package_windows.mjs`. S3 thực thi trên nhánh ảo đã cấp. Việc tích hợp cây chính dùng quy trình Company và đúng candidate revision đã được QA/CTO duyệt. [Plan ACTIVE](../plans/2026-11-26-plan-for-harness.md) · [Gate 7 · R-01–R-07](../research/2026-11-26-plan-for-harness/research-01-m3-1.md) · [Handoff M3.1](../handoff/2026-11-27-harness-m3-1.md)

Các schema, mã lỗi và thứ tự thao tác dưới đây là quyết định kỹ thuật của S2. Trạng thái xác minh của bản hợp đồng là **đối chiếu tĩnh**. Các kết quả RED, GREEN, M2 GUARD và Clean-Room là tiêu chí nghiệm thu của candidate.

## 1. Quy ước chung

- Các API đồng bộ trả trực tiếp hoặc ném `Error`. Các API trả `Promise` reject theo cùng quy ước, riêng `runVcsCommand` trả kết quả lỗi có cấu trúc. Mã lỗi trên exception nằm ở `error.code`. Khi bọc lỗi hệ điều hành, giữ lỗi gốc trong `error.cause`. `ERR_INVALID_ARG_VALUE` dùng cho tham số hoặc enum sai. Các lỗi filesystem cấp thấp chưa có mã nghiệp vụ truyền nguyên `code` của Node.
- `Sha256` là chuỗi hex thường 64 ký tự của byte thực. Tệp rỗng có SHA-256 của buffer rỗng. Trạng thái **không tồn tại** dùng `null` cho cả đường dẫn phiên bản và hash.
- Đường dẫn trong manifest, plan và journal là đường dẫn tương đối chuẩn `/`, giữ cách viết thực tế của từng phiên bản. Từ chối đường dẫn tuyệt đối, segment rỗng, `.` hoặc `..`, backslash, NUL và tên Windows mơ hồ như ADS, tên thiết bị hoặc segment kết thúc bằng dấu chấm/khoảng trắng. `laneId` và `runId` là một segment an toàn theo `[A-Za-z0-9][A-Za-z0-9_-]{0,79}`. `projectHash` là SHA-256 UTF-8 của `projectRoot` vật lý đã chuẩn hóa, gập hoa/thường trên Windows.
- Kiểm tra vùng chứa theo từng segment và kiểm tra loại của mỗi thành phần trước khi đọc hoặc ghi. Thư mục hay file xuất hiện dưới dạng symlink, junction, reparse point hoặc kiểu đặc biệt được xử lý theo trạng thái riêng. **Chỉ `ENOENT` đã xác minh mới biểu thị vắng mặt.** Lỗi quyền, lỗi đọc và file bị che bởi một thành phần không an toàn không được diễn giải thành xóa file.
- Baseline và lane dùng để lập plan phải đứng yên trong phiên tích hợp. `executeThreeWayIntegration` và `rollbackIntegrationRun` dùng khóa ghi tích hợp theo dự án của caller Company. Quyền lưu file của Owner trong IDE vẫn tồn tại và được kiểm tra bằng raw hash ở thời điểm áp dụng.
- Artifact có thể chứa nội dung dự án. `baseline/`, conflict và rollback chỉ lưu dưới kho dữ liệu cục bộ của Harness. Output công khai và log kiểm thử chỉ dùng mã lỗi, đường dẫn và hash, với fixture bí mật giả.

## 2. `src/core/fs_safe.mjs` · R-02, R-05, R-06

```ts
resolveRealPathNearest(targetPath: string): string
isPathWithin(parent: string, candidate: string): boolean
retryOnTransientFsError<T>(
  fn: () => T,
  options?: { maxAttempts?: number, baseDelayMs?: number, maxDelayMs?: number }
): T
atomicWriteFileSameVolume(targetPath: string, contentBufferOrString: Buffer | string): void
renameCaseAware(fromPath: string, toPath: string): void
isBinaryBuffer(buf: Buffer): boolean
detectTextFormat(buf: Buffer): { hasBom: boolean, eol: 'LF' | 'CRLF' }
normalizeLfNoBom(text: string): string
applyTextFormat(lfText: string, format: { hasBom: boolean, eol: 'LF' | 'CRLF' }): string
```

- `resolveRealPathNearest` chuẩn hóa bằng `path.resolve`. Nếu đích tồn tại, trả `fs.realpathSync.native(đích)`. Nếu đích chưa tồn tại, đi lên thư mục cha gần nhất tồn tại, gọi `fs.realpathSync.native` rồi ghép lại suffix còn thiếu. Dùng `lstatSync` để phân biệt một link treo với một đường dẫn vắng mặt. Link treo, vòng link, cha là file và lỗi quyền đều làm dừng phân giải.
- `isPathWithin` nhận đường dẫn tuyệt đối đã chuẩn hóa. Trả `true` khi hai đường dẫn bằng nhau hoặc candidate là con theo ranh giới segment. Trên `win32`, so sánh không phân biệt hoa/thường. `C:\AH2` nằm ngoài `C:\AH`. Ổ khác và UNC share khác cũng nằm ngoài. Hàm này so sánh đường dẫn, caller chịu trách nhiệm phân giải vật lý.
- `retryOnTransientFsError` gọi `fn` ngay lần đầu. Mặc định tổng cộng tối đa **5 lần gọi**, với tối đa bốn lần chờ **50, 100, 200, 400 ms**. Giãn cách là `min(baseDelayMs * 2 ** (failedAttempt - 1), maxDelayMs)`. Chỉ retry `EBUSY`, `EPERM`, `EACCES`; hết lượt thì ném lại lỗi cuối. Dùng cơ chế chờ đồng bộ giới hạn thời gian, tránh vòng lặp đốt CPU. `fn` là callback đồng bộ.
- `atomicWriteFileSameVolume` yêu cầu thư mục đích đã tồn tại. Tạo `.ah_tmp__<uuid>` trong **chính thư mục đích** bằng `wx`, ghi đủ byte, `fs.fsyncSync(fd)`, đóng FD, rồi `fs.renameSync(temp, target)` qua retry. String được mã hóa UTF-8. Dọn đúng temp do lượt gọi sở hữu khi lỗi bắt được. Nếu bất ngờ gặp `EXDEV`, trả lỗi và giữ file đích. Việc dùng temp cùng thư mục loại bỏ nhu cầu chuyển file giữa volume của lane và volume của Main.
- `renameCaseAware` xử lý file thường. Khi hai đường dẫn chỉ khác hoa/thường ở tên file trên cùng thư mục Windows, thực hiện `old → old.__ah_case_tmp__<uuid> → New`. Kiểm tra tên thật qua `readdirSync` và kiểm tra đích trước từng chặng. Mỗi `renameSync` có retry riêng. Đích đã tồn tại dưới một tên độc lập trả `ERR_FS_TARGET_EXISTS`. Nếu chặng hai lỗi, chỉ chuyển temp về tên cũ khi tên cũ còn trống và temp vẫn là file của thao tác. Nếu chưa khôi phục được, giữ temp và ném `ERR_FS_CASE_RENAME_INCOMPLETE` với `error.tempPath`. Trường hợp rename thường dùng một bước và cùng quy tắc kiểm tra đích.
- Hai primitive ghi/rename có thể nhận options nội bộ ở tham số thứ ba để module tích hợp dùng chung đường ghi. `atomicWriteFileSameVolume` nhận `{ tempPath?, mode?, beforeCommit? }`, trong đó `beforeCommit()` chạy sau khi đóng temp và ngay trước **mỗi** lần `renameSync`. `renameCaseAware` nhận `{ tempPath?, beforeRename? }`, trong đó `beforeRename(fromPath, toPath)` chạy ngay trước mỗi lần thử từng chặng. Temp chỉ định phải đúng mẫu, cùng thư mục và được tạo độc quyền. Exception nghiệp vụ từ callback đi thẳng ra caller. `mode` áp dụng cho file tạm trước `fsync`, dùng để giữ quyền file thường trên POSIX.
- `isBinaryBuffer` trả `buf.includes(0x00)`. Pipeline manifest/sync cũng xếp byte không phải UTF-8 hợp lệ vào binary để tránh giải mã mất byte. `detectTextFormat` áp dụng cho UTF-8 text và ném `ERR_FS_INVALID_TEXT` nếu nhận binary. BOM là ba byte `EF BB BF` đầu file. Kiểu EOL lấy từ lần xuống dòng đầu tiên, mặc định `LF` cho file không có xuống dòng. `normalizeLfNoBom` bỏ đúng một `U+FEFF` đầu chuỗi và đổi `\r\n` thành `\n`, giữ `\r` đơn và newline cuối file. `applyTextFormat` nhận text đã chuẩn hóa, đổi `\n` theo `eol`, thêm BOM nếu `hasBom === true`. Với file trộn EOL, `NOOP` giữ nguyên toàn bộ byte, còn bản ghi mới dùng kiểu đã xác định từ phiên bản tham chiếu.

Nguồn đối chiếu primitive và ngữ nghĩa rename. [Node.js 24 File system](https://nodejs.org/download/release/latest-v24.x/docs/api/fs.html)

## 3. `src/core/data_dir_resolver.mjs` · R-02

```ts
resolveHarnessDataDir({
  env = process.env, platform = process.platform, appDir, projectPath = null,
  mode = 'production', statfsSyncImpl = fs.statfsSync, writeProbeImpl = defaultWriteProbe
}): {
  dataDir: string,
  source: 'ENV' | 'PORTABLE' | 'OS_STANDARD',
  warnings: PathWarning[],
  systemDriveSafety: SafetyFloorResult
}

suggestSameVolumeWorkspaceRoot({
  projectPath, env = process.env, platform = process.platform,
  mode = 'production', writeProbeImpl = defaultWriteProbe
}): { dataDir: string, source: 'SAME_VOLUME_SUGGESTION', warnings: PathWarning[] } | null

checkSystemDriveSafetyFloor(targetDir, {
  minFreeBytes = 12 * 1024 ** 3, env = process.env, platform = process.platform,
  statfsSyncImpl = fs.statfsSync
} = {}): SafetyFloorPass
```

`mode` là `'production' | 'test'`. `appDir` và `projectPath` nếu có là đường dẫn tuyệt đối; `projectPath` chỉ thư mục dự án thực, kể cả dự án không có VCS. `platform` chọn quy tắc OS; đường dẫn truy cập filesystem trong fixture phải tồn tại hoặc phân giải được theo cú pháp máy chạy test. `writeProbeImpl(absoluteDir)` là callback đồng bộ, trả `true` khi thử ghi và dọn thành công, `false` hoặc ném lỗi khi thất bại.

| Tầng | Chọn ứng viên và xử lý lỗi |
| --- | --- |
| 1 · `ENV` | `env.HARNESS_DATA_DIR` không rỗng là lựa chọn tường minh. Yêu cầu đường dẫn tuyệt đối, qua guard và probe. Vi phạm guard ném `ERR_DATA_DIR_FORBIDDEN`, probe thất bại ném `ERR_DATA_DIR_NOT_WRITABLE`. Dừng ngay ở tầng này để tránh mở nhầm DB. |
| 2 · `PORTABLE` | Khi `<appDir>/.portable` là file thường, thử `<appDir>/data`. Dùng khi qua guard và probe. Ứng viên bị cấm hoặc probe thất bại thì tiếp tục tầng 3. Chỉ có sẵn thư mục `data/` chưa đủ để chọn Portable. |
| 3 · `OS_STANDARD` | Windows dùng `%LOCALAPPDATA%\AH`. macOS dùng `~/Library/Application Support/AH`. Linux dùng `${XDG_DATA_HOME:-~/.local/share}/ah`, dùng XDG khi giá trị là đường dẫn tuyệt đối. Lấy home từ `env.HOME` nếu là đường dẫn tuyệt đối, mặc định `os.homedir()`. Thiếu đường dẫn chuẩn hợp lệ ném `ERR_DATA_DIR_OS_BASE_UNAVAILABLE`. Vẫn áp dụng guard và probe. |
| 4 · `SAME_VOLUME_SUGGESTION` | Helper riêng, gọi khi cần gợi ý cho một dự án. Trên Windows, dự án phải nằm trên ổ vật lý có ký tự ổ khác `%SystemDrive%`. Lấy ổ từ `projectPath` đã phân giải, thử `X:\AH` qua cùng guard và probe, rồi mới trả gợi ý. Trả `null` cho ổ hệ thống, đường dẫn không có drive letter, không xác định được ổ hệ thống, OS khác, guard từ chối hoặc probe thất bại. Gợi ý chỉ được áp dụng qua lựa chọn tường minh tầng 1. |

**Guard production.** Kiểm tra cả đường dẫn tuyệt đối trước phân giải và đường dẫn vật lý, kể cả khi ứng viên chưa tồn tại. Trên Windows, tra tên biến môi trường và so đường dẫn không phân biệt hoa/thường. Chặn các tập sau trước mọi `mkdir` hoặc probe.

| `error.reason` | Vùng cấm |
| --- | --- |
| `TEMP` | `env.TEMP`, `env.TMP`, `env.TMPDIR` nếu là đường dẫn tuyệt đối, và `os.tmpdir()`. |
| `PROGRAM_FILES` | `ProgramFiles`, `ProgramFiles(x86)`, `ProgramW6432`, cùng các gốc `Program Files` và `Program Files (x86)` dưới ổ hệ thống Windows khi có thể xác định. |
| `CLOUD_SYNC` | Gốc từ `OneDrive`, `OneDriveCommercial`, `OneDriveConsumer` và các biến gốc đồng bộ `Dropbox`, `GoogleDrive`, `iCloudDrive` nếu có. Chặn cả segment mang tên thư mục `OneDrive`, `OneDrive - <tổ chức>`, `OneDriveCommercial`, `OneDriveConsumer`, `Dropbox`, `Dropbox (<tổ chức>)`, `Google Drive`, `GoogleDrive`, `iCloud`, `iCloud Drive`, `iCloudDrive`. So theo segment đầy đủ. |
| `INSIDE_REPO` | Bằng hoặc nằm dưới `projectPath`, hoặc nằm trong cây có marker VCS do `detectProjectVcs` nhận diện. |

`ERR_DATA_DIR_FORBIDDEN` có `error.path` và `error.reason`; nếu khớp nhiều vùng, dùng thứ tự bảng. Không phân giải được ứng viên hoặc gốc guard cần thiết thì ném `ERR_DATA_DIR_PATH_UNRESOLVED`, hoặc bỏ ứng viên ở tầng 2. Probe mặc định tạo thư mục nếu thiếu, tạo file ngẫu nhiên `.ah-write-probe-<uuid>` bằng `wx`, ghi một byte, đóng và xóa file, rồi gỡ thư mục rỗng do chính probe tạo. Một probe tầng 4 thành công vẫn chỉ tạo **gợi ý**.

`PathWarning` có dạng `{ code, path }`. Trả tối đa một phần tử cho mỗi mã theo thứ tự `WARN_DATA_DIR_PATH_TOO_LONG` (`dataDir.length > 60`), `WARN_DATA_DIR_PATH_WHITESPACE` (`\s`), `WARN_DATA_DIR_PATH_NON_ASCII` (ký tự ngoài ASCII). Các cảnh báo không đổi tầng được chọn.

**Safety floor.** Trên Windows, chuẩn hóa `%SystemDrive%` thành gốc ổ và xác định volume của thư mục đích vật lý từ thư mục gần nhất tồn tại. So cùng ổ không phân biệt hoa/thường. Với đích được đặt qua junction hoặc volume mount, dùng volume thực. Nếu nằm trên ổ hệ thống, gọi `statfsSyncImpl(existingDir)` và tính `Number(stat.bavail) * Number(stat.bsize)`. Bằng ngưỡng thì đạt. Dưới ngưỡng ném `ERR_SYSTEM_DRIVE_LOW_SPACE`, kèm `targetDir`, `freeBytes`, `minFreeBytes`. Không xác định được ổ hệ thống trên Windows ném `ERR_SYSTEM_DRIVE_UNKNOWN`. Không đo được, hoặc kết quả không hợp lệ, ném `ERR_SYSTEM_DRIVE_STATFS_FAILED`. Trên OS khác hoặc ổ khác, trả `applies: false` và không gọi `statfsSyncImpl`.

```ts
type SafetyFloorPass = {
  ok: true, applies: boolean, freeBytes: number | null, minFreeBytes: number
}
type SafetyFloorResult = SafetyFloorPass | {
  ok: false, applies: boolean, freeBytes: number | null, minFreeBytes: number,
  errorCode: 'ERR_SYSTEM_DRIVE_LOW_SPACE' |
             'ERR_SYSTEM_DRIVE_UNKNOWN' | 'ERR_SYSTEM_DRIVE_STATFS_FAILED'
}
```

Resolver dùng `statfsSyncImpl` để trả `systemDriveSafety` dạng chẩn đoán lúc khởi động. Cổng chặn nằm ở `createIsolatedLaneWorkspace`, gọi lại phép đo ngay trước khi tạo lane. [Node.js 24 · `statfs.bavail`](https://nodejs.org/download/release/latest-v24.x/docs/api/fs.html#statfsbavail)

## 4. `src/core/instance_lock.mjs` · R-01, R-07

```ts
acquireSingleInstanceLock({
  dataDir, preferredPorts = [4790, 4791, 4792, 4793, 4794, 4795, 4796, 4797, 4798, 4799],
  isPidAlive = defaultIsPidAlive, probeHealth = defaultProbeHealth
}): Promise<ExistingInstance | InstanceHandle>

releaseSingleInstanceLock(handle: InstanceHandle): Promise<void>

listenOnDynamicPort(server, {
  host = '127.0.0.1', ports = [4790, 4791, 4792, 4793, 4794, 4795, 4796, 4797, 4798, 4799]
} = {}): Promise<{ host: string, port: number, url: string }>

type ExistingInstance = {
  mode: 'EXISTING_INSTANCE', url: string, pid: number, port: number
}
type InstanceHandle = {
  mode: 'NEW_INSTANCE', dataDir: string, lockPath: string, instanceId: string,
  pid: number, ports: number[],
  publish: (binding: { host: string, port: number, url: string }) => Promise<void>,
  release: () => Promise<void>
}
```

**Thứ tự bắt buộc** là acquire quyền khởi động → tạo M2 app → bind thành công → publish lock → báo URL. `acquireSingleInstanceLock` chưa có đối tượng HTTP nên `NEW_INSTANCE` là quyền khởi động dành riêng cho caller. `publish` ghi JSON nguyên tử vào `<dataDir>/harness_instance.lock.json` sau khi đã bind.

```json
{
  "version": 1,
  "pid": 1234,
  "port": 4791,
  "url": "http://127.0.0.1:4791",
  "instanceId": "550e8400-e29b-41d4-a716-446655440000"
}
```

- `isPidAlive(pid)` trả boolean hoặc `Promise<boolean>`. Mặc định dùng `process.kill(pid, 0)`, `ESRCH` là chết và `EPERM` được coi là còn sống. `probeHealth(url)` trả `null` hoặc `{ ok: true, service: 'agent-harness', pid, instanceId }`, đồng bộ hoặc Promise. Mặc định gọi `GET /api/health` trên origin IPv4 loopback đã xác thực, timeout 500 ms, từ chối redirect. Cả `pid` lẫn `instanceId` phải khớp lock và `url` phải đúng `port`. HTTP 200 từ ứng dụng khác không đủ.
- Với lock sống và health khớp, trả đúng bốn trường `EXISTING_INSTANCE`. Với lock chết hoặc JSON sai, chỉ tiến trình đã chiếm quyền khởi động mới được đọc lại rồi thu hồi lock. PID còn sống nhưng chưa xác minh được health thì chờ tối đa 5 giây, poll mỗi 50 ms giữa các lần probe, rồi trả `ERR_INSTANCE_UNVERIFIED`. Điều này giữ an toàn trong lúc tiến trình thứ nhất đang mở DB hoặc bind. Hết hạn chờ giành quyền mà chưa có endpoint hợp lệ trả `ERR_INSTANCE_START_TIMEOUT`.
- Hai tiến trình mở đồng thời phải có một chủ sở hữu duy nhất, cả khi thu hồi cùng lock cũ. Dùng thư mục `<dataDir>/.harness_instance_claims/` và vé chọn lượt do từng tiến trình sở hữu. Mỗi lượt công bố nguyên tử file riêng `<pid>-<instanceId>.json` với `choosing: true, ticket: null`, lấy `1 + max(ticket)` của claim sống rồi xuất nguyên tử `choosing: false, ticket`. Chỉ vào vùng khởi động khi mọi claim sống khác đã chọn xong và không có cặp `(ticket, instanceId)` nhỏ hơn. Claim giữ nguyên tới khi server và DB đã đóng. Claim chết được bỏ qua và dọn theo tên riêng, không thể trùng claim mới. Một tiến trình đang chờ vẫn có thể trả `EXISTING_INSTANCE` ngay khi health của lock công bố hợp lệ. Không dùng trình tự `exists → unlink → write` làm khóa.
- `listenOnDynamicPort` thử `ports` theo thứ tự truyền vào. Chỉ `EADDRINUSE` chuyển sang phần tử kế tiếp. Lỗi bind khác giữ `error.code` gốc. Hết danh sách ném `ERR_INSTANCE_NO_FREE_PORT` với `error.ports`. Gắn và tháo cặp listener tạm `listening/error` cho từng lần thử. Trả cổng `server.address().port`, kể cả khi override là `0`. CLI chỉ truyền `127.0.0.1`.
- `publish` chỉ dùng một lần cho handle đang giữ claim. Nếu lỗi, caller đóng app rồi release. `release()` và `releaseSingleInstanceLock(handle)` idempotent. Chỉ gỡ public lock còn khớp `pid` và `instanceId` của handle, sau đó gỡ claim của handle. Release sau `app.close()` để bên mở kế tiếp không khởi tạo SQLite khi instance cũ đang đóng.

Nguồn đối chiếu vòng đời bind. [Node.js 24 Net](https://nodejs.org/download/release/latest-v24.x/docs/api/net.html)

## 5. `src/core/vcs_adapter.mjs` · R-04

```ts
detectProjectVcs(projectRoot: string): {
  vcsType: 'plastic' | 'git' | 'none', root: string | null
}

runVcsCommand(vcsType, args: string[], {
  cwd, timeoutMs = 10_000, spawnImpl = spawn
}): Promise<{
  ok: boolean, cliAvailable: boolean, errorCode: string | null,
  exitCode: number | null, signal: string | null, stdout: string, stderr: string
}>
```

- `detectProjectVcs` nhận thư mục hiện hữu, phân giải vật lý và dò từ đó tới gốc ổ. Marker hợp lệ gần nhất thắng. Cùng cấp thì `.plastic` directory thắng `.git`. `.git` chấp nhận directory hoặc file thường của worktree/submodule. Bỏ marker là link. Không có marker thì trả `{ vcsType: 'none', root: null }`.
- `runVcsCommand('plastic', ...)` chạy `cm`. `runVcsCommand('git', ...)` chạy `git` với `['-c', 'core.quotepath=false', ...args]`. Gọi `spawnImpl(bin, argv, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })`. `cwd` và từng phần tử argv được truyền nguyên chuỗi, kể cả khoảng trắng và Unicode. Caller truyền lệnh VCS đọc được phép. Adapter không chạy VCS trong quá trình snapshot.
- Xác minh `cwd` là thư mục trước spawn. Gom buffer rồi giải mã UTF-8 để ký tự nhiều byte qua ranh giới chunk còn nguyên. Kết thúc bình thường theo sự kiện `close`, settle một lần và dọn timer/listener. Khi timeout, kết thúc child theo cơ chế Node và trả lỗi có thời hạn, kể cả khi pipe chưa tự đóng.

| Điều kiện | `ok` | `cliAvailable` | `errorCode` |
| --- | --- | --- | --- |
| Exit `0` | `true` | `true` | `null` |
| `none` | `false` | `false` | `ERR_VCS_NOT_DETECTED` |
| `cwd` thiếu hoặc không phải thư mục | `false` | `false` | `ERR_VCS_INVALID_CWD` |
| Spawn ném hoặc emit `ENOENT` | `false` | `false` | `ERR_VCS_CLI_NOT_FOUND` |
| Lỗi spawn khác | `false` | `false` | `ERR_VCS_SPAWN_FAILED` |
| Quá `timeoutMs` | `false` | `true` | `ERR_VCS_TIMEOUT` |
| Exit khác `0` hoặc bị signal trước timeout | `false` | `true` | `ERR_VCS_COMMAND_FAILED` |

`exitCode` và `signal` lấy từ `close` nếu đã nhận được, mặc định `null`. `stdout` và `stderr` là các chuỗi đã thu được, mặc định `''`. [Node.js 24 Child process](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html#child_processspawncommand-args-options)

## 6. `src/core/workspace_isolation_a31.mjs` · R-03

```ts
createIsolatedLaneWorkspace({
  dataDir, projectRoot, laneId, allowlist = [], safetyFloorOptions
}): {
  projectRoot: string, projectHash: string, laneId: string,
  laneDir: string, baselineDir: string, manifestPath: string,
  baselineManifest: BaselineManifest
}

type BaselineManifest = {
  version: 1, projectHash: string, laneId: string,
  entries: BaselineEntry[], skippedSecrets: string[], skippedLinks: string[]
}
type BaselineEntry = {
  path: string, kind: 'file' | 'directory', isBinary: boolean,
  rawSha256: string | null, normalizedSha256: string | null,
  hasBom: boolean, eol: 'LF' | 'CRLF' | null, size: number
}
```

Layout cố định dưới `<dataDir>/projects/<projectHash>/workspaces/<laneId>/`.

```text
<laneId>/
  tree/                   # laneDir và cwd của worker
  baseline/               # baselineDir, byte gốc B
  baseline-manifest.json  # manifestPath
```

1. Chuẩn hóa root, kiểm lại ranh giới vật lý của đích và gọi `checkSystemDriveSafetyFloor(dataDir, safetyFloorOptions)` trước mọi tạo thư mục lane. Đích nằm trong dự án ném `ERR_WORKSPACE_INSIDE_PROJECT`. `laneId` đã có ném `ERR_WORKSPACE_ALREADY_EXISTS`. Dựng dưới thư mục staging riêng cạnh `<laneId>` và chỉ công bố khi file cùng manifest đã hoàn tất. Khi lỗi, dọn staging do lượt gọi sở hữu.
2. Duyệt nguồn bằng `readdirSync({ withFileTypes: true })` kết hợp `lstatSync()`. Snapshot lấy working tree thực, gồm thay đổi chưa commit và file chưa theo dõi đủ điều kiện. Sao chép byte sang hai cây độc lập. Giữ mode file thường trên POSIX để chạy được build/test. **Snapshot tạo 0 file và 0 thư mục trong `projectRoot`.**
3. Bỏ qua symlink, junction và mọi reparse point. Ghi đường dẫn tương đối vào `skippedLinks`, dừng duyệt nhánh bị đánh dấu. Trên Windows, `lstatSync().isSymbolicLink()` chưa thấy hết các Windows reparse tag. Dùng Windows PowerShell đi kèm hệ điều hành để kiểm bit `FileAttributes.ReparsePoint` qua `[System.IO.File]::GetAttributes` theo lô từng thư mục trước khi đọc nội dung. Gọi executable hệ thống với `shell: false`, `windowsHide: true`, `-NoProfile`, `-NonInteractive`, script cố định và danh sách đường dẫn qua stdin. Timeout hoặc thiếu kết quả hợp lệ ném `ERR_WORKSPACE_REPARSE_CHECK_FAILED`. Đây là phép đọc metadata OS, không thêm dependency npm. File đặc biệt khác ném `ERR_WORKSPACE_UNSUPPORTED_ENTRY`. [Microsoft · Reparse point tags](https://learn.microsoft.com/en-us/windows/win32/fileio/reparse-point-tags) · [libuv · Windows filesystem](https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c)
4. Áp dụng hai lớp loại trừ theo tên thành phần đã chuyển lowercase. Lớp VCS/build loại cả nhánh hoặc file trùng `.git`, `.plastic`, `node_modules`, `.venv`, `Library`, `Temp`, `Logs`, `obj`. Lớp bí mật áp dụng `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `.npmrc`, `.pypirc`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credentials*`, `PhotonAppSettings.asset`. `allowlist` chỉ mở ngoại lệ cho **đúng đường dẫn tương đối của một file**. Với thư mục trùng deny-list, chỉ đi xuống các nhánh dẫn tới file được khai tường minh, các sibling tiếp tục bị chặn. `allowlist` không áp dụng cho lớp VCS/build và link. `skippedSecrets` lưu đường dẫn bị loại, mỗi nhánh bị prune ghi một lần.
5. `entries`, `skippedSecrets` và `skippedLinks` sắp tăng dần theo chuỗi, mỗi đường dẫn xuất hiện một lần. File text có hash raw, hash UTF-8 LF không BOM, `hasBom`, `eol` và `size` theo byte gốc. File binary có `normalizedSha256: null`, `hasBom: false`, `eol: null`. Directory có hai hash `null`, `isBinary: false`, `hasBom: false`, `eol: null`, `size: 0`. Va chạm định danh đường dẫn trong cùng cây ném `ERR_WORKSPACE_PATH_COLLISION`.

## 7. `src/core/three_way_sync.mjs` · R-05, R-06

### 7.1 Lập plan

```ts
computeThreeWayPlan({
  baselineManifest, laneDir, mainDir, allowlist = []
}): {
  version: 1, projectHash: string, laneId: string,
  laneDir: string, mainDir: string, baselineDir: string,
  entries: PlanEntry[]
}

type PlanEntry = {
  path: string,
  action: 'NOOP' | 'APPLY_WRITE' | 'APPLY_DELETE' | 'APPLY_CASE_RENAME' | 'CONFLICT',
  reason: 'DIVERGED' | 'UNSAFE_PATH' | 'PATH_COLLISION' | 'PARENT_CASE_RENAME' | null,
  baseline: VersionRef, lane: VersionRef, main: VersionRef
}
type VersionRef =
  | { kind: 'absent', path: null, rawSha256: null }
  | { kind: 'unsafe', path: string, rawSha256: null }
  | (Omit<BaselineEntry, 'kind'> & { kind: 'file' })
```

- `laneDir` là `tree/` của lane công bố. Suy ra `baselineDir` từ sibling `baseline/`. Xác minh `mainDir` vật lý cho cùng `projectHash` và các root cô lập không chồng lấn. Plan là JSON thuần, giữ cả raw hash để recheck và hash chuẩn hóa để so nội dung.
- Lập union file của `B`, `L`, `M` với cùng bộ lọc snapshot. Directory dùng để kiểm cấu trúc và tạo cha khi cần. Link, reparse hoặc file/directory thay thế che vị trí liên quan được biểu diễn `unsafe`, kể cả khi nằm trên một thành phần cha. `unsafe` và va chạm định danh tạo `CONFLICT`, không suy thành delete. Bỏ qua temp nội bộ khớp mẫu Harness; các run dở phải được xử lý trước một lần tích hợp mới.
- Trên Windows ghép theo đường dẫn gập case, đồng thời giữ tên rõ ràng của từng phiên bản. Case-only ở basename cùng thư mục là rename file. Đổi case cả thư mục cha được báo `CONFLICT/PARENT_CASE_RENAME`. Đổi tên khác case-fold key là hai mục thêm/xóa độc lập. Trên POSIX so tên chính xác.
- Khi mọi phiên bản hiện hữu là text, giá trị so sánh là `(tên thực, normalizedSha256)`. Nếu có phiên bản binary, so `(tên thực, rawSha256)` cho cả nhóm. Vắng mặt là một giá trị riêng. `path` của `PlanEntry` lấy lần lượt từ `L`, `M`, `B`, theo phiên bản đầu tiên có path. Sắp kết quả theo `path`, dùng thứ tự chuỗi cố định.

| Điều kiện, xét từ trên xuống | `action` |
| --- | --- |
| `L = B` hoặc `L = M` | `NOOP` |
| `M ≠ B`, `L ≠ B` và `M ≠ L` | `CONFLICT`, `reason: 'DIVERGED'` |
| `M = B` và `L` vắng | `APPLY_DELETE` |
| `M = B`, `L` và `M` hiện hữu, tên file đổi case trên Windows | `APPLY_CASE_RENAME` |
| `M = B`, `L` hiện hữu và các hàng trên không khớp | `APPLY_WRITE` |

`NOOP` gồm cả Owner sửa riêng, Owner xóa riêng và hai bên đã cùng đạt một kết quả. So sánh toàn file. Khi ghi text mới, lấy nội dung chuẩn hóa từ `L`, áp dụng `hasBom/eol` từ `B` nếu `B` là text, nếu không thì dùng format của `L`. Binary ghi byte `L` nguyên vẹn. `APPLY_CASE_RENAME` có thể kèm thay đổi nội dung. Nếu byte sau định dạng khác byte hiện tại, thực hiện rename trước rồi ghi nội dung mới như một bước có journal của cùng mục.

### 7.2 Thực thi

```ts
executeThreeWayIntegration({
  dataDir, projectHash, runId, plan, laneDir, mainDir, faultInjector
}): {
  runId: string, status: 'COMPLETED' | 'COMPLETED_WITH_CONFLICTS',
  journalPath: string, conflictDir: string | null,
  results: {
    path: string,
    status: 'NOOP' | 'APPLIED' | 'CONFLICT' | 'CONFLICT_LATE_DRIFT',
    action: PlanEntry['action'],
    postimageSha256: string | null,
    artifactDir: string | null
  }[]
}
```

1. Xác minh version, root binding, đường dẫn và hash của các bản `B/L` cần dùng. Baseline sai trả `ERR_BASELINE_MISMATCH`. Lane đã đổi so với candidate trong plan trả `ERR_LANE_DRIFT`. Plan không hợp lệ hoặc ràng buộc root sai trả `ERR_INTEGRATION_PLAN_INVALID`. `runId` đã có trả `ERR_INTEGRATION_RUN_EXISTS`. Không tự tiếp tục một run cũ bằng API execute.
2. Xuất toàn bộ `CONFLICT` có sẵn trong plan trước lần ghi Main đầu tiên. Mỗi artifact nằm ở `<dataDir>/projects/<projectHash>/conflicts/<runId>/<ordinal>/`, với `ordinal` sáu chữ số, bắt đầu từ `000001` theo vị trí trong `plan.entries`. `conflict.json` có `{ path, status, reason, baseline, lane, main }`. Ba phiên bản dùng `VersionRef`. File `B`, `L`, `M` chứa đúng raw bytes của bản tương ứng khi `kind: 'file'`. Với bản vắng hoặc không an toàn, manifest lưu trạng thái và artifact không đọc qua link hay tạo file rỗng giả. Bản `M` là bản an toàn đọc được tại lúc xuất conflict.
3. Đối với mỗi mục có thể áp dụng, lấy preimage `M`, xác minh raw hash và tên thật so với plan, ghi preimage bền và `PREPARING` theo §8. Chuẩn bị temp cùng thư mục đích. Sau khi đã staging và fsync, so **lại** tên, sự tồn tại và raw SHA-256 của `M` ngay trước rename/unlink. Chạy kiểm tra này bên trong callback retry, kể cả lần thử lại sau backoff. Delete dùng `unlinkSync` trên file đã xác minh. Case rename kiểm tra nguồn, temp và đích ở từng chặng, sau đó kiểm lại trước khi ghi nội dung nếu có.
4. Nếu `M` đổi trước thao tác, giữ byte Owner, xuất ba phiên bản theo cùng layout với `status: 'CONFLICT_LATE_DRIFT'`, `reason: 'MAIN_CHANGED_SINCE_PLAN'`, rồi tiếp tục các mục độc lập. File mới xuất hiện tại đích được xử lý như drift. Nếu drift xảy ra sau một chặng case rename đã thực hiện, ngừng mục ngay, giữ các đường dẫn Owner tạo hoặc sửa, giữ dấu vết trạng thái trung gian trong WAL để rollback có điều kiện. Báo lỗi xuất artifact là lỗi I/O của run và dừng các lần ghi tiếp theo.
5. `faultInjector(stepIndex, relPath)` là callback đồng bộ tùy chọn. `stepIndex` bắt đầu từ **1**, đếm mục thay đổi đã thực hiện mutation, bỏ `NOOP` và conflict. Gọi đúng một lần cho mỗi mục sau khi mutation đã hoàn tất và trước khi append `APPLIED`. Dùng điểm này để mô phỏng tiến trình chết ở file 3/10. Exception từ callback hoặc lỗi I/O giữa run ném `ERR_INTEGRATION_INTERRUPTED` với `runId`, `journalPath`, `stepIndex` và `path`, giữ `cause`. WAL đã ghi vẫn dùng được để phục hồi.
6. Khi thành công, append `APPLIED` với hash byte thực đã định trước cho kết quả Harness ghi, hoặc `null` cho delete. **Không** gán hash cho `APPLIED` bằng cách đọc lại rồi nhận bất kỳ nội dung hiện tại nào là bản của Harness. Trả `results` theo thứ tự plan. Có conflict thì `COMPLETED_WITH_CONFLICTS`. `conflictDir` là `null` nếu run không sinh artifact.

Kiểm tra hash và `renameSync` là hai syscall. Hợp đồng bảo vệ các thay đổi thấy được tại lần đọc cuối, kể cả sau khi staging và sau retry. Một IDE không phối hợp vẫn có thể ghi vào khe giữa hai syscall. Bằng chứng Ca 24 phải nêu rõ thời điểm edit được chèn, vì một bài test pass không chứng minh filesystem có phép thay thế có điều kiện theo hash. [Node.js 24 · `fs.renameSync`](https://nodejs.org/download/release/latest-v24.x/docs/api/fs.html#fsrenamesyncoldpath-newpath)

## 8. `src/core/rollback_journal.mjs` · R-06

```ts
rollbackIntegrationRun({ dataDir, projectHash, runId, mainDir }): {
  runId: string, journalPath: string,
  status: 'COMPLETED' | 'COMPLETED_WITH_SKIPS',
  results: {
    stepIndex: number, path: string,
    status: 'ROLLED_BACK' | 'NOT_APPLIED' | 'SKIPPED_OWNER_MODIFIED' | 'ALREADY_ROLLED_BACK'
  }[]
}
```

`three_way_sync.mjs` dùng bộ ghi journal trong module này. Công bố một named export nội bộ `openIntegrationJournal({ dataDir, projectHash, runId, mainDir })`. Nó trả `{ journalPath, append(record), storePreimage(stepIndex, bytes), close() }`. `storePreimage` trả đường dẫn tương đối `preimages/<stepIndex>.bin`, ghi độc quyền, `fsync` trước khi trả; `append` ghi một JSON object UTF-8 cùng `\n`, `fsync` trước khi trả; `close()` idempotent.

**Layout** `<dataDir>/projects/<projectHash>/rollback/<runId>/journal.jsonl` và `preimages/<stepIndex>.bin`. Header ràng buộc run với `mainDir` vật lý. Chỉ lưu preimage khi `M` tồn tại. Mọi trạng thái `State` dưới đây dùng `{ path, rawSha256 }`. Khi file vắng, cả hai trường là `null`.

| `type` | Các trường dữ liệu bắt buộc ngoài `type` |
| --- | --- |
| `BEGIN` | `version: 1`, `projectHash`, `runId`, `mainDir` |
| `PREPARING` | `stepIndex`, `path`, `action`, `before: State`, `intended: State`, `existed`, `preimagePath`, `preimageSha256`, `preimageMode`, `writeTempPath`, `caseTempPath`, `intermediate: State[]` |
| `APPLIED` | `stepIndex`, `path`, `postimageSha256` |
| `CONFLICT_LATE_DRIFT` | `stepIndex`, `path`, `artifactDir` |
| `DIR_CREATED` | `stepIndex`, `path`, `dev`, `ino` |
| `ROLLBACK_PREPARING` | `stepIndex`, `path`, `from: State`, `writeTempPath`, `caseTempPath`, `intermediate: State[]` |
| `ROLLBACK_RESULT` | `stepIndex`, `path`, `status` thuộc `ROLLED_BACK`, `NOT_APPLIED`, `SKIPPED_OWNER_MODIFIED` |

- `before` là `M` tại thời điểm chuẩn bị. `intended` là kết quả theo nội dung đã định dạng. `intermediate` liệt kê **chính xác** các trạng thái có thể do Harness tạo trong case rename, gồm tên temp với raw preimage và tên mới với raw preimage trước bước ghi nội dung, nếu bước đó cần thiết. `writeTempPath` và `caseTempPath` là đường dẫn tương đối dưới Main, `null` nếu không dùng. `preimagePath`, `preimageSha256`, `preimageMode` là `null` nếu file vắng. Hash preimage bằng `before.rawSha256`. `preimageMode` dùng mode file thường POSIX, `null` trên Windows.
- Thứ tự bền là **preimage → fsync preimage → PREPARING → fsync journal → mutation → APPLIED → fsync journal**. Cố định tên temp trước khi ghi `PREPARING`. Với file mới cần thư mục cha, ghi `DIR_CREATED` sau mỗi `mkdir` thành công và lưu định danh `dev/ino` dưới dạng chuỗi. Dọn từ trong ra ngoài khi rollback, chỉ `rmdir` thư mục còn rỗng và còn đúng định danh đã ghi. Thư mục có file của Owner hoặc chưa chứng minh được quyền sở hữu được giữ lại. Đồng bộ metadata thư mục trên nền tảng hỗ trợ. Bằng chứng process-crash trên Windows và bằng chứng mất điện thật có phạm vi khác nhau.
- Rollback kiểm header, version, toàn bộ dòng JSONL đã kết thúc bằng newline, sự hợp lệ của chuỗi record, root binding và hash của các preimage cần dùng **trước lần ghi Main đầu tiên**. Run không tồn tại ném `ERR_ROLLBACK_RUN_NOT_FOUND`. Root sai ném `ERR_ROLLBACK_TARGET_MISMATCH`. Journal/preimage hỏng ném `ERR_ROLLBACK_JOURNAL_INVALID`. Đuôi chưa kết thúc bằng `\n` có thể là append dở. Bỏ phần đuôi đó sau khi xác minh phần còn lại và truncate trước khi append tiếp. Một dòng đã kết thúc hợp lệ về delimiter nhưng hỏng nội dung làm dừng rollback.
- Duyệt các mục `PREPARING` theo `stepIndex` giảm dần. Với `APPLIED`, chỉ hoàn tác khi tên thực, sự tồn tại và raw hash của Main khớp postimage. Với `PREPARING` dang dở, phân biệt ba trường hợp dưới đây. Trên Windows, kiểm đúng cách viết tên bằng entry thực trong thư mục, vì `lstatSync` cùng một file có thể thành công qua cả hai cách viết.
  
  | Trạng thái hiện tại | Kết quả |
  | --- | --- |
  | Còn nguyên `before` | `NOT_APPLIED`. Dọn temp đã xác minh thuộc run. |
  | Khớp `intended` hoặc một trạng thái trung gian đã ghi, các vị trí liên quan khác còn trống như dự kiến | Khôi phục `before` từ preimage hoặc xóa file mới tạo. Trả `ROLLED_BACK`. |
  | Tên, sự tồn tại, kiểu file hoặc byte lệch khỏi mọi trạng thái do run có thể tạo | Giữ nguyên Main, ghi `SKIPPED_OWNER_MODIFIED`. |

- Một mục `CONFLICT_LATE_DRIFT` chưa có mutation không được rollback theo `intended` chỉ vì Owner tình cờ ghi ra cùng byte. Nếu trước drift đã có chặng case rename, chỉ phục hồi từ trạng thái trung gian mà journal chứng minh và khi các vị trí còn lại đáp ứng guard. Trạng thái mơ hồ được giữ lại với `SKIPPED_OWNER_MODIFIED`.
- Trước mỗi mutation của rollback, append và fsync `ROLLBACK_PREPARING`, xác minh lại tên và hash ngay trước từng lần cố ghi/xóa/rename. Khôi phục qua primitive same-volume và case-aware, giữ raw bytes và mode từ preimage. Append và fsync `ROLLBACK_RESULT` sau khi kết thúc mục. Nếu rollback chết giữa chừng, lượt sau đối chiếu `ROLLBACK_PREPARING` với preimage và trạng thái trung gian đã ghi để hoàn tất an toàn. Khi đã có kết quả terminal, trả `ALREADY_ROLLED_BACK` cho mục đã phục hồi, giữ nguyên `NOT_APPLIED` hoặc `SKIPPED_OWNER_MODIFIED` đã ghi. Một lượt gọi lại không ghi lại Main từ các mục terminal.
- `results` theo thứ tự xử lý ngược. Có `SKIPPED_OWNER_MODIFIED` thì `COMPLETED_WITH_SKIPS`. Lỗi I/O giữa rollback ném `ERR_ROLLBACK_INTERRUPTED` cùng `runId`, `journalPath`, `stepIndex`, `path` và `cause`. Một lần gọi export này là hành vi **hoàn tác một bấm** của M3.1.

## 9. Nối dây CLI và bảo toàn M2 GUARD · R-01, R-07

### `src/server.mjs`

- `createHarnessServer({ repoRoot, dataDir, expectedPassword } = {})` giữ cả giá trị mặc định hiện hành và shape `{ server, engine, close }`. API thư viện nhận `dataDir` chỉ định trong `os.tmpdir()`, cho caller `listen(0, '127.0.0.1')`, giữ auth, route, restore và hành vi `app.close()` hiện có. Factory không chạy resolver production, không giành lock và không tự listen khi import. Giữ một connection SQLite M2 và vòng đời `wal_checkpoint(TRUNCATE)` → `db.close()`. Sau `await app.close()`, `harness_state.db-wal` và `harness_state.db-shm` phải vắng. `src/db/harness_db.mjs` và schema M2 đứng ngoài diff.
- Nhánh entrypoint truyền `appDir: appRoot`, `mode: 'production'` và project root thực nếu đã xác định. Với package độc lập chưa mở dự án, truyền `projectPath: null`, thay vì coi gốc package là repo. Lấy `dataDir` đã chọn, gọi `acquireSingleInstanceLock` **trước** `createHarnessServer`.
- Mặc định dò đủ `4790..4799`. Giữ override `HARNESS_PORT` ưu tiên `PORT` khi biến đã đặt. Giá trị hợp lệ là số nguyên `0..65535`. Dùng nó làm lựa chọn đầu rồi nối dải mặc định bỏ trùng. Giá trị sai báo `ERR_INSTANCE_INVALID_PORT`. URL và lock luôn dùng cổng bind thực.
- Chỉ entrypoint thêm `GET /api/health` phục vụ probe. Route loopback trả health schema ở §4, không đọc DB và không trả secret hay session. `EXISTING_INSTANCE` bỏ qua tạo app và bind, dùng URL đã xác minh. Với `HARNESS_OPEN_BROWSER=1` trên Windows, spawn `rundll32.exe` với `['url.dll,FileProtocolHandler', url]`, `shell: false`, `windowsHide: true`, `detached: true`, `stdio: 'ignore'`, rồi `unref()`. Áp dụng cho cả instance mới và đang chạy. Lần mở lại thoát `0`. Lỗi mở browser chỉ báo lỗi launcher, không khởi tạo lại server.
- Với `NEW_INSTANCE`, gọi `listenOnDynamicPort`, publish lock rồi mới báo URL/mở browser. SIGINT, SIGTERM và lỗi khởi động dùng cùng đường dọn tài nguyên idempotent. Đóng app trước khi release. Lỗi khởi động thật trả exit `1`; lần mở lại hợp lệ trả `0`.

### `scripts/package_windows.mjs`

`START_LAUNCHER` giữ `setlocal`, `node "%~dp0src\server.mjs"`, CRLF và `if errorlevel 1 pause`. Thay hai dòng gán cổng/URL cố định bằng:

```bat
set "HARNESS_OPEN_BROWSER=1"
```

`Launch-AgentHarness-GUI.vbs` tiếp tục gọi `Start-AgentHarness.cmd`. `packageWindowsPortable` giữ manifest `version: '2.0.0'` và ticket mặc định `TASK-2026-1126-HARNESS-M2`, cách liệt kê file, tính hash, release stage và các tham số hiện có. Hash package được tính lại từ byte thực của candidate. Smoke test giữ nguyên các assertion, gồm đóng rồi mở lại DB và so state.

## 10. Test bắt buộc · `test/test-m3-1-foundation.mjs`

Dùng `node:test` và `node:assert/strict`. Đặt tên subtest bắt đầu bằng `Ca 20a`, `Ca 23` hoặc `Ca 24`. File, DB, dữ liệu giả, link và child process do từng test sở hữu. Dùng DI cho lỗi quyền, dung lượng, probe health và spawn. Dùng filesystem hoặc loopback thật cho các hành vi hệ điều hành được nêu dưới đây.

### Ca 20a · VCS và argv

| ID | Assertion bắt buộc |
| --- | --- |
| `20a.1` | Dò từ thư mục con lên đúng root của `.plastic`, `.git` directory và `.git` file. Marker gần hơn thắng marker ở xa. `.plastic` thắng `.git` cùng cấp. Plain folder trả `none/root: null`. |
| `20a.2` | `spawnImpl` nhận `cwd` có dấu và khoảng trắng, `shell: false`, `windowsHide: true`, từng argv nguyên vẹn. Git có đúng prefix `['-c', 'core.quotepath=false']`. Plastic dùng `cm` và argv gốc. |
| `20a.3` | Giả lập `ENOENT`, timeout, exit khác 0, `cwd` hỏng và `none`, kiểm đúng các trường của bảng §5. `none` và `cwd` hỏng không gọi spawn. UTF-8 chia giữa hai chunk được ghép lại nguyên chữ. |

### Ca 23 · Resolver, khóa đơn thể và CLI

| ID | Assertion bắt buộc |
| --- | --- |
| `23.1` | Tầng 1 thắng Portable. Tầng 1 phạm guard hoặc probe lỗi trả đúng mã, không probe tầng thấp hơn. Tầng 2 hợp lệ thắng OS standard. Marker thiếu, tồn tại dưới dạng link, guard fail hoặc probe fail thì dùng OS standard. Windows máy chỉ có ổ hệ thống chọn `%LOCALAPPDATA%\AH`. Kiểm suffix macOS, Linux XDG và Linux fallback. |
| `23.2` | Kiểm từng họ vùng cấm ở §3, kể cả biến OneDrive trỏ tới tên thư mục tùy chỉnh, ứng viên chưa tồn tại xuyên junction vào vùng cấm, `inside-repo` theo đường dẫn vật lý, khác drive, prefix gần giống và khác case trên Windows. Temp hợp lệ trong `mode: 'test'` và qua factory M2 với `listen(0)`. |
| `23.3` | Probe mặc định để lại 0 file thử. Gợi ý `X:\AH` chỉ có sau probe thành công ở ổ phụ và không đổi kết quả resolver. Kiểm probe từ chối, ổ hệ thống và không có drive letter. Kiểm riêng 60/61 ký tự, space, Unicode, mã cảnh báo và kết quả vẫn thành công. |
| `23.4` | `statfsSyncImpl` chứng minh số byte lấy từ `bavail * bsize`, gồm ngay dưới, bằng và trên `12 GiB`. Ổ khác không gọi statfs. Lỗi statfs có mã riêng. Resolver trả chẩn đoán ổ thấp; tạo lane trên cùng fixture bị chặn trước khi xuất hiện thư mục lane hoặc staging. |
| `23.5` | Chiếm cổng `4790` bằng server test rồi xác minh bind `4791`; trường hợp toàn dải bận cho `ERR_INSTANCE_NO_FREE_PORT`; lỗi bind khác dừng ngay. Kiểm số cổng trong URL và lock khớp socket thật, listener tạm được dọn. |
| `23.6` | Hai tiến trình cùng `dataDir` khởi động đồng thời từ fixture có lock chết. Chỉ một tiến trình nhận `NEW_INSTANCE`, chỉ một lần mở app/DB và một server listen. Tiến trình còn lại nhận đúng bốn trường `EXISTING_INSTANCE`. PID sống với health sai PID/instanceId hoặc HTTP 200 của server khác không được tái sử dụng làm instance hợp lệ. |
| `23.7` | Release lặp lại an toàn và không xóa public lock thuộc token khác. Khởi động lỗi giải phóng tài nguyên. Package sinh launcher với `HARNESS_OPEN_BROWSER=1`, bỏ hai gán cứng, vẫn đúng manifest M2. CLI mở lại trả `0` và dùng URL lock, kiểm browser invocation bằng stub, không mở GUI máy Owner. |

### Ca 24 · Snapshot, tích hợp, late drift và rollback

| ID | Assertion bắt buộc |
| --- | --- |
| `24.1` | Snapshot fixture Node và plain folder có nội dung đang sửa và file mới đủ điều kiện. Nguồn có cùng inventory và raw hash trước/sau, 0 file/thư mục sinh vào nguồn. `tree/` và `baseline/` có byte gốc, sửa `tree/` không đổi `B`. Chạy `node --check` và `node --test` thật từ `cwd` lane Node bằng `process.execPath`. |
| `24.2` | Mỗi mẫu deny-list có fixture, kể cả biến thể hoa/thường, thư mục bị prune và allowlist chính xác. Sibling của allowlist vẫn bị chặn. Mỗi tên VCS/build bị loại cả khi allowlist nêu tên. Junction Windows thật sang ngoài cây và junction tạo vòng được ghi vào `skippedLinks` và không được follow. Kiểm thêm nhánh bit ReparsePoint khi `lstat.isSymbolicLink()` là `false`. Manifest có đúng schema, thứ tự và hash. |
| `24.3` | Bảng `B/L/M` phủ `NOOP`, `APPLY_WRITE`, `APPLY_DELETE`, `APPLY_CASE_RENAME`, `CONFLICT`; gồm Owner-only, hai bản độc lập giống nhau, add/add khác nhau, delete/edit, file rỗng so với vắng mặt và đường dẫn bị chuyển thành link. Fixture binary có `0x00` và fixture UTF-8 lỗi được so raw. Fixture text đổi riêng BOM/EOL cho `NOOP`; sửa nội dung thực thì byte ghi ra khớp BOM, EOL và newline cuối file theo §7.1. |
| `24.4` | Rename chỉ đổi case trên NTFS thật theo `old → temp → New`. Kiểm exact spelling qua `readdirSync`, hash và temp đã dọn. Bao phủ rename có sửa nội dung, lỗi chặng hai, phục hồi từ temp case trong WAL, và không ghi đè đích mới xuất hiện. |
| `24.5` | Inject `EBUSY`, `EPERM`, `EACCES` rồi thành công, kiểm số lần thử và giới hạn. Lỗi không transient chỉ thử một lần. Spy chứng minh `fsync` xảy ra trước rename, temp cùng `dirname` đích và không có rename từ lane/data volume sang Main. Tại lỗi ghi có thể bắt được, byte Main cũ còn nguyên và temp được dọn hoặc có đường dẫn phục hồi trong WAL. |
| `24.6` | **Ca sống còn A — Owner lưu trong IDE khi lane đang sửa cùng file.** Sửa Main bằng bộ ghi fixture độc lập trước khi compute. Assert `CONFLICT`, hash Main bằng chính bản Owner, `B/L/M` trong artifact đều khớp bytes/hash thực, file lane khác hợp lệ vẫn áp dụng được. |
| `24.7` | **Ca sống còn A — lưu sát commit.** Compute ra `APPLY_WRITE`, sau đó chèn lần lưu Owner sau khi WAL `PREPARING` đã fsync, trước guard sát rename. Lặp trường hợp Owner lưu trong backoff sau lần `EBUSY`. Assert `CONFLICT_LATE_DRIFT`, raw hash của Owner giữ nguyên, artifact `M` là bản mới, không có `APPLIED` cho mục đó. Kiểm cả delete và đích file mới vừa được Owner tạo. |
| `24.8` | **Ca sống còn B — crash file 3/10.** Chạy child thật với 10 file theo thứ tự cố định. `faultInjector(3, ...)` gọi `process.exit` tại điểm trước `APPLIED`. Parent thấy file 1–3 đã đổi, 4–10 còn nguyên, WAL có `APPLIED` 1–2 và `PREPARING` 3. Gọi `rollbackIntegrationRun` **một lần**, assert thứ tự 3→2→1, cả 10 raw hash về ban đầu và temp do run sở hữu được dọn. |
| `24.9` | Lặp crash 3/10, Owner sửa file 2 sau crash. Rollback phục hồi 1 và 3, trả `SKIPPED_OWNER_MODIFIED` cho 2, 4–10 giữ nguyên. Thêm fixture `PREPARING` chết trước mutation, tail JSONL ghi dở, preimage sai hash, rollback gọi lặp, rollback file mới và file bị delete. Kiểm lỗi journal trước mọi mutation, kết quả `NOT_APPLIED` và giữ file Owner theo đúng bảng §8. |

Các fixture NTFS thật là bằng chứng Windows bắt buộc cho junction và case-only rename. Mock khác OS có thể kiểm nhánh điều khiển nhưng không thay kết quả Windows. Test crash dùng tiến trình chết thật trên fixture để chứng minh phục hồi từ artifact còn trên đĩa.

### Cổng RED → GREEN và hồi quy

1. **RED trên snapshot đầu vào thực của nhánh S3.** Đóng băng hash test và định danh baseline. Dùng test import động để ghi assertion export/module thiếu theo nhóm thay vì làm cả suite chết lúc load. Ghi rõ đây là RED về API mới. Chạy ít nhất một RED hành vi qua điểm vào hiện có, chẳng hạn package sinh hai dòng gán cổng/URL cũ hoặc CLI thoát khi `4790` bận. Giữ nguyên source baseline. Lỗi quyền fixture, tool hoặc cổng ngoài kiểm soát được ghi riêng khỏi assertion RED.
2. **GREEN trên candidate.** Chạy cùng file test, cùng fixture và Node 24. Ghi đường dẫn module thực được import, exit code và số ca pass/fail/skip. Mọi assertion bắt buộc của `20a/23/24` phải xanh. Lưu hash inventory nguồn, ba bản conflict, dòng WAL 1–3 và hash Main trước/sau rollback làm bằng chứng cho `AC-M3-01/02`.
3. **M2 GUARD.** Chạy đủ `16/16` E2E và smoke nguyên bản. Ca 11 E2E đòi `codex.exe app-server` và `agy.exe models` thật. Nếu môi trường thiếu điều kiện đó, trạng thái GUARD là chờ bằng chứng live, kể cả khi các ca còn lại xanh. Smoke phải trả `ok`, `manifestVerified`, `cleanRoomE2ePassed` đều `true`, exit `0`, và cleanup hoàn tất. [M2 E2E](../../Tools/AgentHarness/test/test-harness-e2e.mjs) · [Clean-Room Smoke](../../Tools/AgentHarness/scripts/clean_room_smoke_test.mjs)

Chạy từ thư mục gốc của candidate.

```powershell
node --test Tools/AgentHarness/test/test-m3-1-foundation.mjs
node --test Tools/AgentHarness/test/test-harness-e2e.mjs
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
node Tools/AIControlPlane/scan-secrets.mjs Tools/AgentHarness
```

Bàn giao QA gồm diff/hashes, candidate revision, log RED và GREEN, log `16/16` M2 GUARD, JSON Clean-Room và kết quả scanner. Hai ca sống còn chỉ đạt khi có bằng chứng raw hash của bản Owner được giữ nguyên và rollback xử lý được file thứ ba dù journal chưa có `APPLIED`.