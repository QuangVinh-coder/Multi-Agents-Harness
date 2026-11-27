# HARNESS-M3-2-CONTRACT.md

**Ticket** `TASK-2026-1127-HARNESS-M3-2` · **Vai** S2 Tech Lead · **Căn cứ** Plan `ACTIVE`, `OL-2026-11-27-A15`, Gate 7 `R-01..R-09`.

## 1. Phạm vi và tương thích

- Node.js 24 ESM, chỉ dùng module chuẩn, chạy trên Windows với đường dẫn Unicode và khoảng trắng. S3 ghi trong `Tools/AgentHarness/**` trên nhánh ảo được cấp. `Assets/**`, `Packages/**` và `ProjectSettings/**` nằm ngoài phạm vi.
- `harness_engine.mjs` nối các module mới và giữ hợp đồng M2. `createHarnessServer({ repoRoot, dataDir, expectedPassword })` tiếp tục chạy legacy. Nối tính năng mới qua tùy chọn khởi động `m32: { policyPath, brokerDir, authRoots, executables, customAllowlist }`. CLI production bật M3.2 khi có policy hợp lệ tại nguồn cấu hình tin cậy. Portable thiếu policy vẫn khởi động và chạy legacy. Policy được cấu hình tường minh nhưng lỗi phải báo `ERR_MODEL_POLICY_INVALID`.
- Sửa `Ca 10` trước khi ghép tính năng. Tính `expectedSkillsCount` độc lập với engine bằng số thư mục trực tiếp dưới `.agents/skills/` có `SKILL.md`, cùng quy tắc `Dirent.isDirectory()` của scanner hiện hành. Thay đủ ba số đếm và chuỗi `systemInstructionBrief`. Giữ các assert về skill bắt buộc, mở dự án, migration và dispatch.
- `Ca 2` giữ idempotency, miền CTO, `HARNESS_ALLOCATION_POLICY`, `DEFAULT_ACCOUNT_SLOTS`, whitelist legacy và HTTP 403 `ERR_ALLOCATION_70_30_VIOLATION`. Grant động dùng route riêng và đánh dấu `routingMode: 'live_usage_dynamic'` trong từng slot lưu DB. Mỗi luồng chỉ đọc grant của chính chế độ đó.
- `Ca 4` giữ `revisionFor(taskId, laneId, diffSummary)`, mailbox, thu hồi verdict theo lane/revision, QA trước CTO và các miền CTO bắt buộc. Lane vật lý được nhận diện bằng `dispatched_generation IS NOT NULL`; route mutate/integrate legacy trả `409 ERR_PHYSICAL_LANE_REQUIRES_BRIDGE` cho lane này.
- `Ca 6` giữ payload và nhánh offline của `/api/usage`, gồm `antigravity.sourceStatus = 'LIVE_MODELS_ONLY'` khi probe model thành công và `models[*].usedPct = null`. `Ca 13` giữ ngưỡng `< 15%`, ba Hard Pins, throttle, lineage, kiểm workspace và lỗi probe cũ. Sàn 20% chỉ áp dụng trên luồng mới.

## 2. Quy ước và migration SQLite

`Id` dùng `isSafeId()` hiện hành. `Hash` là SHA-256 hex thường 64 ký tự. `Utc` là ISO 8601 UTC từ `toISOString()`. `Generation` và `leaseVersion` là số nguyên an toàn không âm. `Pct` là số hữu hạn trong `[0,100]`. Các lỗi module có `error.code` ổn định. Dấu `?` trong chữ ký chỉ tham số tùy chọn.

Trong `harness_db.mjs`, tạo schema cũ và chạy migration/backfill v23 khi cần, sau đó thêm schema v24 trong cùng `BEGIN IMMEDIATE`. Dùng `PRAGMA table_info` để kiểm tra cột trước `ALTER TABLE`; đặt `PRAGMA user_version = 24` sau cùng. Mở lại v24 không reset dữ liệu. Version `>24` trả `ERR_HARNESS_SCHEMA_TOO_NEW` trước khi sửa DB. Giữ WAL và `foreign_keys = ON`; đóng connection khi migration lỗi.

| Bảng hiện có | Cột thêm |
| --- | --- |
| `sessions` | `session_id TEXT DEFAULT NULL`, `orchestrator_generation INTEGER NOT NULL DEFAULT 0`, `supervisor_state TEXT NOT NULL DEFAULT 'IDLE' CHECK(supervisor_state IN ('IDLE','ACTIVE','HIBERNATED_WAITING_RESET'))`, `active_profile_id TEXT DEFAULT NULL`, `hibernate_until_utc TEXT DEFAULT NULL`, `subagent_spawn_locked INTEGER NOT NULL DEFAULT 0 CHECK(subagent_spawn_locked IN (0,1))`, `orchestrator_project_id TEXT DEFAULT NULL` |
| `lanes` | `dispatched_generation INTEGER DEFAULT NULL`, `merkle_revision TEXT DEFAULT NULL`, `physical_receipt_path TEXT DEFAULT NULL`, `physical_receipt_sha256 TEXT DEFAULT NULL` |

`token` vẫn là PK đăng nhập. Khi phiên dùng M3.2, cấp `session_id` UUID một lần trong transaction và tạo unique index trên `sessions(session_id)`. Fencing dùng `session_id` đã xác thực phía server. Bảng lịch sử dùng `session_id` mờ và tồn tại sau logout. Logout thu hồi quyền ghi của phiên cũ; worker đang chạy giữ nguyên và kết quả chỉ được nhận lại qua phiên điều phối hợp lệ cùng dự án.

```sql
CREATE TABLE IF NOT EXISTS account_profiles (
  profile_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, provider TEXT NOT NULL,
  auth_dir TEXT NOT NULL, physical_dir_key TEXT NOT NULL,
  workspace_type TEXT NOT NULL CHECK(workspace_type IN ('BUSINESS','PERSONAL','UNKNOWN')),
  fast_mode TEXT NOT NULL DEFAULT 'auto_promo' CHECK(fast_mode IN ('auto_promo','always_on','off')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
  priority INTEGER NOT NULL DEFAULT 0, cooldown_until_utc TEXT, created_at_utc TEXT NOT NULL,
  UNIQUE(project_id, physical_dir_key, workspace_type)
);
CREATE TABLE IF NOT EXISTS usage_probe_snapshots (
  snapshot_id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES account_profiles(profile_id),
  probe_status TEXT NOT NULL CHECK(probe_status IN ('LIVE','UNKNOWN')),
  observed_at_utc TEXT NOT NULL, valid_until_utc TEXT, payload_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestrator_checkpoints (
  checkpoint_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
  orchestrator_generation INTEGER NOT NULL, reason TEXT NOT NULL,
  from_profile_id TEXT, to_profile_id TEXT, wake_at_utc TEXT,
  payload_json TEXT NOT NULL, created_at_utc TEXT NOT NULL,
  UNIQUE(session_id, orchestrator_generation)
);
CREATE TABLE IF NOT EXISTS worker_runs (
  run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(task_id), lane_id TEXT NOT NULL REFERENCES lanes(lane_id),
  grant_id TEXT NOT NULL REFERENCES assignment_grants(grant_id),
  profile_id TEXT NOT NULL REFERENCES account_profiles(profile_id),
  launch_generation INTEGER NOT NULL, request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','EXITED','FAILED_TO_START','START_UNKNOWN','COMMITTED')),
  pid INTEGER, process_start_ms INTEGER, exit_code INTEGER, exit_signal TEXT,
  effective_fast_mode INTEGER NOT NULL CHECK(effective_fast_mode IN (0,1)),
  evaluated_at_utc TEXT NOT NULL, result_json TEXT, updated_at_utc TEXT NOT NULL,
  UNIQUE(session_id, request_id)
);
CREATE TABLE IF NOT EXISTS steering_events (
  steering_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(task_id),
  request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL, generation INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('NEXT_STEP','SCOPE_CONFLICT')),
  state TEXT NOT NULL CHECK(state IN ('PENDING','AWAITING_OWNER','WAITING_WORKERS','READY','CONSUMED')),
  lane_ids_json TEXT NOT NULL, worker_ids_json TEXT NOT NULL, body TEXT NOT NULL,
  decision TEXT CHECK(decision IN ('STOP_AND_APPLY','FINISH_THEN_PATCH')),
  created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL,
  UNIQUE(session_id, request_id)
);
CREATE TABLE IF NOT EXISTS janitor_archives (
  archive_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id),
  archive_path TEXT NOT NULL UNIQUE, archive_sha256 TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK(row_count BETWEEN 1 AND 500),
  byte_length INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('READY','PRUNED')),
  created_at_utc TEXT NOT NULL, pruned_at_utc TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS m32_session_id ON sessions(session_id);
CREATE INDEX IF NOT EXISTS m32_usage_profile ON usage_probe_snapshots(profile_id, snapshot_id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS m32_worker_live_lane ON worker_runs(lane_id)
  WHERE state IN ('RESERVED','RUNNING','START_UNKNOWN');
CREATE INDEX IF NOT EXISTS m32_workers_project ON worker_runs(project_id, state);
CREATE INDEX IF NOT EXISTS m32_steering_task ON steering_events(task_id, state, created_at_utc);
CREATE INDEX IF NOT EXISTS m32_archives_task ON janitor_archives(task_id, state);
```

`projectId = hashProjectRoot(realProjectRoot)` theo A31. Auth dir, lease/version, lệnh và env do server quản lý. Response, SSE và audit dùng projection với các trường đã định kiểu. Auth path, bearer, credential, env dump và raw CLI output nằm ngoài projection.

## 3. Hợp đồng 10 module

### 3.1 `model_policy.mjs` · R-04

- `loadModelPolicy({ policyPath, customProviders? = [], customAllowlist? = [] }) → Policy` đồng bộ. Đọc schema v2 từ file tin cậy, kiểm kiểu, mốc UTC, tham chiếu provider/model, effort, default preset và danh mục cấm. Trả `ERR_MODEL_POLICY_INVALID` nếu sai. Bốn preset lấy nguyên vai từ file gồm `do-an-3-default`, `claude-codex-hybrid`, `all-codex`, `all-claude`.
- `validateSlotWithPolicy({ policy, presetId?, slot, nowUtcMs, autoFallbackSunset? = false }) → Slot` chuẩn hóa `{ role, provider, model, effort, workerCount }`. `workerCount` là số nguyên dương, mặc định `1`. `LEAD_UI` và `LEAD_BACKEND` kiểm quyền model theo `LEAD` và giữ tên vai khi lưu. Sai kiểu hoặc preset lạ trả `ERR_INVALID_POLICY_SLOT`; provider/model sai cặp trả `ERR_PROVIDER_MODEL_MISMATCH`.
- Kiểm danh mục cấm, `ownerLocked`, role, effort tối thiểu, Hard Pin của preset đang dùng và giới hạn Codex fan-out `Sol/high`. Các mã lần lượt là `ERR_POLICY_BANNED`, `ERR_POLICY_OWNER_LOCKED`, `ERR_POLICY_ROLE_FORBIDDEN`, `ERR_POLICY_EFFORT_FORBIDDEN`, `ERR_POLICY_HARD_PIN`, `ERR_FANOUT_REQUIRES_SOL_HIGH`. Policy hiện khóa Carbon trên luồng động. Role được khai báo trực tiếp trong preset là ngoại lệ chính xác cho tuple provider/model/effort của preset đó, gồm `RESEARCHER` ở ba preset còn lại. Override vẫn phải qua danh sách role của model; trường `userSelectableEffort` cho phép chọn effort hợp lệ trên đúng provider/model. Hard Pin `COMMENTER` áp dụng cho `unity-csharp-only`.
- Tại hoặc sau `sunsetAt`, trả `ERR_POLICY_MODEL_SUNSET` trừ khi grant cho phép `autoFallbackSunset === true`. Khi fallback, áp dụng `fallbackModel` và `fallbackEffort` từ policy, kiểm lại toàn bộ slot và ghi `sunsetFallbackApplied: true`. Dispatch kiểm lại sunset và pin của slot đã duyệt.
- Custom chỉ nhận đúng trường trong `customProviderSchema`, `id` không trùng built-in. `cli` phải resolve tới file thực thi tuyệt đối trong allowlist do Owner cài ở cấu hình cục bộ. `modelFlag`, `effortFlag`, profile flag/env và `usageCommand` phải khớp chính xác template đã allowlist cho provider đó. Giá trị model/effort phải thuộc danh mục của template. Từ chối shell, script wrapper `.cmd/.bat/.ps1`, env tùy ý, cờ lặp/ghi đè profile và executable từ HTTP bằng `ERR_CUSTOM_PROVIDER_NOT_ALLOWED`. Prompt đi qua stdin; mỗi cờ và giá trị là một phần tử argv.
- `resolveDispatchFastMode({ provider, workspaceType = 'UNKNOWN', profileFastMode?, policy, nowUtcMs }) → { enabled, reason, configKey, configValue, evaluatedAtUtc }`. Chỉ Codex bật Fast: `always_on` bật cả sau hạn, `off` tắt, `auto_promo` bật trên workspace thuộc `promoFreeWorkspaces` khi **strictly `< 2026-12-31T17:00:00Z`**. Theo kết quả `evaluateFastMode` và bổ sung `PROVIDER_UNSUPPORTED`. Khi tắt, hai trường config là `null`. Mode/clock sai trả `ERR_INVALID_FAST_MODE_INPUT`. Tính tại dispatch thật, ghi `worker_runs` và audit; khi bật truyền `['-c','service_tier="fast"']`.

### 3.2 `usage_probes.mjs` · R-02 · Ca 17

- `probeAgyUsageLive({ authDir, policy, executable, timeoutMs? = 8000, now? = Date.now })` và `probeCodexUsageLive({...}) → Promise<ProbeResult>`. Kết quả có `{ provider, probeStatus: 'LIVE'|'UNKNOWN', observedAtUtc, validUntilUtc, workspaceType, windows: { '5h': Window|null, '7d': Window|null }, reason, staleSnapshot }`. `Window = { remainingPct: Pct, resetAtUtc: Utc }`. Caller đã xác thực thư mục và giữ claim qua broker. Tham số nội bộ sai trả `ERR_INVALID_PROBE_OPTIONS`; lỗi vận hành trả `UNKNOWN`.
- AGY chạy `agy --app-data-dir <authDir> --print /usage --output-format json`. Chỉ nhận hai bucket đúng ID `gemini-5h`, `gemini-weekly`, theo bản ghi quota hoặc khóa của object JSON. Mỗi ID phải duy nhất và có `remaining_fraction` trong `[0,1]`, nhân `100`; parse `reset_time` có offset thành UTC. `workspaceType` là `UNKNOWN` cho AGY.
- Codex chạy `codex app-server` với `CODEX_HOME` riêng. JSON-RPC theo luồng sẵn có: `initialize` → `initialized` → `account/read` và `account/rateLimits/read`; chỉ nhận reply đúng ID. Chọn cửa sổ theo `windowDurationMins` đúng `300/10080`, tính `100 − usedPercent`, đổi Unix seconds thành UTC. Dùng `mapCodexPlanToWorkspaceType` hiện hành. Một profile chỉ nhận số liệu workspace khớp workspace thực trả về; không sao chép số liệu sang workspace khác và không suy ra workspace từ tên thư mục.
- Cache riêng với M2: key `sha256(provider + '|' + realpathLowercase(authDir))`, dùng TTL `max(60_000, usageProbeMinCacheSeconds * 1000)` sau probe thành công, cùng một promise cho mỗi key đang chạy. Nút làm mới đi qua TTL. Lỗi dùng backoff 5–10 giây có jitter và giữ snapshot sạch gần nhất để hiển thị. Snapshot stale, reset đã qua hoặc thiếu một cửa sổ hợp lệ không được cấp quyền định tuyến. `UNKNOWN` trả cả hai window hiện tại là `null`, kèm reason `SPAWN_FAILED`, `TIMEOUT`, `OUTPUT_LIMIT`, `EXIT_NONZERO`, `INVALID_RESPONSE`, `WORKSPACE_MISMATCH` hoặc `UNSUPPORTED_PROVIDER`.
- Spawn async với `shell: false`, `windowsHide: true`, env allowlist tối thiểu và đúng một cấu hình auth provider. Đếm byte cộng dồn stdout + stderr tối đa **524288** trước parse. Timeout hoặc vượt cap dừng đọc và dọn cây tiến trình trên Windows bằng `taskkill.exe /PID <pid> /T /F` với PID đã xác minh và timeout riêng; bắt đầu dọn cây trước khi PID gốc có thể biến mất. Dùng `child.kill()` làm fallback phù hợp, dọn listener, stdin và timer trên mọi nhánh. Timer `.unref()`. Thất bại xác minh dọn cây giữ claim cách ly theo §3.3. Chỉ persist DTO quota đã lọc; bỏ email và các trường account/raw.

### 3.3 `profile_broker.mjs` · R-03 · Ca 19

- `openProfileBroker({ brokerDir, now? = Date.now, inspectProcess? }) → Broker`. Tạo `broker_state.db` WAL, `busy_timeout = 5000`. Production mặc định `<resolvedDataDir>/broker`, trong đó `resolvedDataDir` là **gốc dùng chung toàn user cho broker**, trước khi chia DB theo dự án. Hai server có gốc dữ liệu riêng phải dùng cùng `brokerDir` cục bộ cấu hình lúc khởi động. Fixture và clean room dùng thư mục được tiêm, ngoài hồ sơ thật.
- Nhận auth dir đã tồn tại và nằm trong `authRoots` do Owner cấu hình. Kiểm absolute path, thành phần đường dẫn và containment **sau** `realpathSync.native()`. Loại root ổ đĩa, đường dẫn thoát root và đích phi thư mục. Chuẩn hóa dấu cuối, lowercase trên Windows. `physical_dir_key = sha256(canonicalDir)` độc lập provider, project và workspace. Kiểm lại key ngay trước khi tạo tiến trình. Đường dẫn sai trả `ERR_AUTH_DIR_NOT_ALLOWED`.
- `profile_leases` có `physical_dir_key TEXT PRIMARY KEY`, `lease_version INTEGER NOT NULL`, `owner_project_id TEXT`, `owner_pid INTEGER`, `owner_process_start_ms INTEGER`, `heartbeat_at_utc TEXT`, `expires_at_utc TEXT`, `claims_json TEXT NOT NULL DEFAULT '{}'`. Giữ hàng rỗng sau release để version luôn tăng. Mỗi claim là `{ claimId, phase: 'IDLE'|'STARTING'|'RUNNING', pid?, startTimeMs? }`. Cùng project **và** đúng cặp owner process có thể thêm claim dưới cùng lease; một project khác không được cấp cùng lúc.
- `acquireLease({ authDir, projectId, ownerPid, ownerProcessStartMs, claimId }) → Lease`; `renewLease({ physicalDirKey, projectId, ownerPid, ownerProcessStartMs, leaseVersion, claim? }) → Lease`; `releaseLease({ physicalDirKey, projectId, ownerPid, ownerProcessStartMs, leaseVersion, claimId }) → { released, leaseVersion }`; `listLeases() → Lease[]`; `close() → void`. `Lease` là dữ liệu hàng không chứa auth path. Heartbeat mỗi 10 giây, TTL 35 giây. Mọi mutation trong `BEGIN IMMEDIATE`, CAS đúng owner và version; lỗi `ERR_PROFILE_LEASE_BUSY`, `ERR_PROFILE_LEASE_STALE`, `ERR_PROCESS_IDENTITY_UNKNOWN` hoặc `ERR_BROKER_BUSY`.
- Reclaim lại trong transaction sau khi đối chiếu trạng thái và version đã quan sát. Xác minh `(pid, startTimeMs)` bằng thời điểm tạo process của OS; PID tái sử dụng là owner cũ đã chết. Có thể reclaim khi owner cũ đã chết hoặc TTL hết và các claim đều an toàn. Claim `RUNNING` chỉ an toàn khi process đã chết hoặc PID thuộc process mới. `STARTING` chưa biết PID và phép kiểm process trả `UNKNOWN` phải giữ cách ly. Heartbeat hết hạn chưa đủ để cướp profile của worker còn sống. Tự động release claim khi công việc thực sự kết thúc; đóng server giữ claim của child còn sống. Kiểm PID chỉ dùng helper OS tin cậy, có timeout.

### 3.4 `worker_supervisor.mjs` · R-05 · Ca 18

- `openWorkerSupervisor({ db, broker, policy, resolveLaunchSpec, now? }) → { dispatchWorker, commitWorkerResult, listWorkers, requestSoftStop, close }`. `dispatchWorker({ sessionId, orchestratorGeneration, requestId, taskId, laneId, grantId, role, model, effort, profileId }) → Promise<{ run, deduplicated }>` chạy một child cho một lane. Kiểm grant động, task, role, preset, scope, profile và workspace A31 phía server. `workerCount > 1` chỉ thực hiện bằng các lane/run riêng trong giới hạn grant. Chặn bằng `ERR_GRANT_NOT_APPROVED`, `ERR_GRANT_SLOT_MISMATCH`, `ERR_LANE_ALREADY_RUNNING`, `ERR_SCOPE_CONFLICT_PENDING`, `ERR_SUBAGENT_SPAWN_LOCKED`, `ERR_ORCHESTRATOR_HIBERNATED` hoặc `ERR_PROVIDER_ADAPTER_UNAVAILABLE` theo điều kiện.
- `resolveLaunchSpec` là adapter tin cậy trả `{ executable, args: string[], cwd, env, stdin }` cho Codex, AGY, Claude hoặc template Custom đã duyệt. Auth tương ứng qua `CODEX_HOME`, `--app-data-dir`, `CLAUDE_CONFIG_DIR` hoặc template Custom đã pass. Chỉ dùng executable được kiểm, argv rời, `shell: false`, `windowsHide: true`, `detached: true`. `cwd` là lane A31, nằm ngoài cây chính. Child và luồng chat có vòng đời riêng; đóng kết nối chat không đóng stdin của worker. Chỉ công bố trạng thái/tiến độ đã lọc, bỏ raw output.
- Trình tự dispatch: giữ claim → tạo `RESERVED` bền theo `(sessionId,requestId)` trong `BEGIN IMMEDIATE` → chuyển claim sang `STARTING` → vào **transaction thứ hai**, kiểm generation, trạng thái lane và reservation đúng trước lệnh `spawn()` đồng bộ. Câu kiểm ghi dạng `UPDATE ... WHERE session_id = ? AND orchestrator_generation = ?`; `changes === 0` trả `ERR_STALE_ORCHESTRATOR_GENERATION` ngay trước spawn. Không có `await` giữa fence và spawn. Chờ sự kiện child ngoài transaction; chuyển `RUNNING` và lưu identity, hoặc `FAILED_TO_START` và release nếu xác nhận chưa tạo process. Nếu crash/lỗi commit trong khoảng chưa rõ child đã chạy hay chưa, giữ `START_UNKNOWN` và claim cách ly; reconcile theo identity đã chứng thực trước khi cho chạy lại. Retry cùng request và payload trả run cũ; cùng ID payload khác trả `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.
- `commitWorkerResult({ sessionId, orchestratorGeneration, runId }) → RunView` kiểm generation và chuyển `EXITED → COMMITTED` trong một giao dịch. Callback OS chỉ được ghi quan sát PID/exit vào đúng run; Orchestrator mới có thể nhận kết quả từ worker thuộc generation cũ trong cùng dự án. Request từ generation cũ bị từ chối. `listWorkers({ projectId }) → RunView[]`; `requestSoftStop({ runId }) → { state: 'STOP_REQUESTED'|'DRAIN_AT_EXIT'|'ALREADY_EXITED' }` chỉ phát tín hiệu hợp tác qua adapter hỗ trợ và chỉ sau Owner xác nhận conflict. `close() → Promise<void>` dừng nhận việc, tháo handle/listener của Harness và giữ child sống.

### 3.5 `steering_router.mjs` · R-05 · EC-M3-01/02

- `createSteeringRouter({ db, workers, now? }) → { routeSteering, resolveSteering }`. `routeSteering({ sessionId, orchestratorGeneration, requestId, taskId, kind, laneIds? = [], body }) → SteeringView`. `kind` là `CHAT`, `STATUS`, `NEXT_STEP` hoặc `SCOPE_CONFLICT`. Message tự do mặc định `CHAT`. Conflict cần danh sách ID lane đã kiểm thuộc task và có worker chưa kết thúc; khi thiếu scope hợp lệ trả `ERR_INVALID_STEERING_SCOPE`.
- `CHAT/STATUS` trả snapshot hiện tại ngay, không chờ child; cùng PID, không tạo hàng steering. `NEXT_STEP` lưu FIFO `PENDING`, chụp tập run đang hoạt động của task; chuyển `READY` sau khi chúng kết thúc. Quyền dispatch mới vẫn đi qua grant và fence. `SCOPE_CONFLICT` lưu `AWAITING_OWNER` và khóa dispatch ở lane được nêu; các lane khác tiếp tục. Trả một dòng cảnh báo và hai lựa chọn `STOP_AND_APPLY` **Dừng worker & áp hướng mới** và `FINISH_THEN_PATCH` **Để chạy xong rồi vá**.
- `resolveSteering({ sessionId, orchestratorGeneration, steeringId, decision }) → SteeringView` kiểm fence và cập nhật một lần trong transaction. `STOP_AND_APPLY` yêu cầu dừng mềm đúng các run đã chụp. Với adapter thiếu kênh dừng mềm, báo `DRAIN_AT_EXIT` và đợi child thoát. `FINISH_THEN_PATCH` tiếp tục chạy, không gửi signal. Cả hai chỉ `READY` sau khi run liên quan kết thúc; nhận việc một lần qua CAS `READY → CONSUMED`. Retry cùng quyết định trả trạng thái hiện tại; đổi quyết định đã chốt trả `ERR_STEERING_ALREADY_RESOLVED`.

### 3.6 `harness_supervisor.mjs` · R-06 · EC-M3-08

- `createHarnessSupervisor({ db, broker, probes, workers, now?, schedule? }) → { start, applyUsage, handleQuota429, resume, status, close }`. `start({ sessionId, orchestratorGeneration, projectId, profileId })`, `applyUsage({ sessionId, orchestratorGeneration, profileId, snapshot })`, `handleQuota429({ sessionId, orchestratorGeneration, profileId, contextCursor })` và `resume({ sessionId, orchestratorGeneration })` trả `Promise<SupervisorView>`. Chỉ nhận snapshot và tín hiệu 429 chuẩn hóa từ adapter nội bộ. `status({ sessionId }) → SupervisorView`; `close() → void` hủy timer. Bộ điều phối trạng thái chạy **0 token**.
- Chỉ áp snapshot `LIVE` đúng provider/workspace/profile, còn hạn và đủ hai cửa sổ. Đặt khóa profile Orchestrator khi `min(5h,7d) <= 20`, mở khi có snapshot hợp lệ `> 20`. `UNKNOWN` giữ nguyên quyết định trước, gồm trạng thái chưa khóa. Worker profile khác xét theo grant/policy riêng. Sàn này không dừng worker đang chạy.
- 429 hợp lệ trên profile đang active lưu cooldown, tạo `ORCHESTRATOR_CHECKPOINT` gồm `activeWorkerIds`, `pendingSteeringIds`, `contextCursor`, rồi tăng generation. Chọn profile `ACTIVE` **cùng provider**, khác physical dir, tương thích workspace và cấp quyền hiện tại, hết cooldown, có quota hợp lệ `> 20%`, được broker cấp claim. Ưu tiên `priority` cao hơn, quota tối thiểu cao hơn, rồi `profileId` theo thứ tự byte. Giữ workspace Business khi grant chưa cho phép chuyển dữ liệu sang Personal.
- Hai DB WAL có transaction riêng. Giữ lease đích trước, rồi trong `BEGIN IMMEDIATE` của Harness kiểm fence lại và commit **checkpoint + generation mới + active profile/state** cùng lúc. Sau commit mới nhả claim Orchestrator cũ. Lỗi trước commit nhả claim đích mới, giữ phiên cũ; retry sau commit đọc trạng thái bền và hoàn tất release. Giữ toàn bộ claim worker. Không phát lại dispatch cũ từ checkpoint.
- Hết đích đạt điều kiện thì commit `HIBERNATED_WAITING_RESET`, `active_profile_id = NULL`, `hibernate_until_utc = wake_at_utc = min(reset_at_utc tương lai đã biết của pool cùng hãng)`. Nếu chưa có reset đáng tin, lưu `null`, chỉ đánh giá lại khi có probe hợp lệ hoặc Owner yêu cầu. Hẹn một timer `.unref()` mỗi phiên, dựng lại từ DB khi mở server, re-probe khi thức và chỉ resume nếu có đích đủ điều kiện. Nếu cache còn hạn, chờ lần probe hợp lệ kế tiếp; tránh timer lặp ngay. Cả failover và resume chỉ dùng hãng của checkpoint và giữ nguyên PID của worker.

### 3.7 `event_stream.mjs` · R-07 · Ca 22

- `createEventStream({ heartbeatMs? = 15000 }) → { publish, attach, revokeSession, close }`. `publish({ projectId, type, data }) → eventId` sau khi commit DB. `attach({ response, sessionId, projectId, lastEventId? }) → detach()` chạy sau xác thực và kiểm project. Phát `text/event-stream`, `Cache-Control: no-store`, ID dạng `<epoch UUID>:<seq tăng dần>`, JSON DTO ở `data:`. Heartbeat là comment. `revokeSession(sessionId)` đóng stream của phiên đã logout.
- Ring FIFO tối đa **2097152 byte** của frame UTF-8 tính bằng `Buffer.byteLength`. Client mới nhận cursor hiện tại; client reconnect nhận các event thuộc dự án và có ID sau cursor còn trong ring. ID sai dạng trả 400 `ERR_INVALID_EVENT_CURSOR`. Cursor quá cũ, sai epoch hoặc vượt head gửi `resync-required` với cursor hiện tại để client đọc lại snapshot.
- Tổng queue riêng và `response.writableLength` mỗi client tối đa **524288 byte**. Khi `write()` trả `false`, chờ `drain`, không ghi lặp frame đã nhận; vượt cap thì ngắt ngay client đó. Frame đơn vượt cap trả `ERR_SSE_EVENT_TOO_LARGE`; façade phát thông báo resync gọn và giữ state đã commit. `close()` idempotent, ngắt stream, tháo mọi listener và hủy heartbeat trước `server.close()`.

### 3.8 `storage_janitor.mjs` · R-07 · EC-M3-09

- `openStorageJanitor({ dbPath, archiveDir, batchSize? = 300, now? }) → { runOnce, readArchives, close }`. `runOnce() → Promise<{ archivedRows, prunedRows, deferred, archiveId }>` xử lý một batch. Cấu hình `batchSize` nguyên từ `200..500`, batch cuối được ít hơn. Trả `ERR_INVALID_JANITOR_OPTIONS` cho cấu hình sai. Một run đang chạy dùng chung kết quả; dùng connection riêng WAL với `busy_timeout = 0`; gặp `BUSY` trả `deferred: true`, nhường event loop và giữ dữ liệu.
- Chọn `timeline_events` của một task `INTEGRATED`, mọi lane đã tích hợp, không có worker/chỉ thị đang chờ, và thời điểm tích hợp muộn nhất trong các receipt **cũ hơn 14 ngày**. Thiếu mốc hợp lệ thì bỏ qua. Chọn theo `rowid` tăng dần. Archive toàn bộ cột của hàng, cả payload diff nếu nằm trong hàng timeline. `lanes.diff_summary`, source file, audit và receipt tiếp tục nằm ở nơi hiện hành.
- Ghi UTF-8 JSONL từng hàng kèm `rowid` vào `.jsonl.tmp` mở `wx` cùng thư mục đích, tính hash/byte/count, `fsync` và đóng. Mở đọc lại để đối chiếu SHA-256 và số hàng, rồi atomic rename sang tên content-addressed. Sai kiểm chứng trả `ERR_ARCHIVE_VERIFY_FAILED` trước mọi delete.
- Commit catalog `READY` trước. Sau đó một transaction ngắn kiểm lại eligibility và so từng hàng chuẩn hóa với bản lưu trước khi xóa đúng `step_id`; drift thì hoãn xóa cả lô. Cập nhật `PRUNED` trong cùng transaction xóa. Sau commit gọi `PRAGMA wal_checkpoint(PASSIVE)`; `TRUNCATE` chỉ ở lúc đóng yên. Retry kiểm lại file đã chốt và catalog trước khi prune. File lỗi hoặc thiếu trả `ERR_ARCHIVE_VERIFY_FAILED`; bản hot được giữ khi còn tồn tại.
- `readArchives({ taskId }) → Promise<Row[]>` xác minh hash/count trên archive `PRUNED`. `/api/timeline` ghép hot và archive theo thứ tự `rowid` gốc, dedupe theo `(taskId,candidateRevision,stepIndex)` với hot ưu tiên. Ingest lại khóa đã archive giữ `step_id`, `created_at` và vị trí gốc trong view. I/O archive ngoài write transaction. Chạy janitor qua entry point tường minh của M3.2. `close()` chờ batch đang chạy và đóng connection.

### 3.9 `integration_receipt_bridge.mjs` · R-08

- `computeMerkleRevision(entries: { relativePath, mode, sha256 }[]) → Hash`. Dùng path `/` tương đối đã qua `isSafeRelativePath`, không trùng `pathKey` trên Windows. Mode Company là `100644` hoặc `100755`, lấy từ file thật; Windows dùng `100644`. SHA-256 trên byte thô. Sắp theo `Buffer.compare` của path UTF-8. Lá `SHA256(0x00 || UTF8(JSON.stringify([relativePath,mode,sha256])))`; nút `SHA256(0x01 || trái32 || phải32)`; lẻ đưa lá/nút cuối lên tầng tiếp theo. Tập rỗng hoặc path/mode/hash sai trả `ERR_MERKLE_MANIFEST_INVALID`.
- `createIntegrationReceiptBridge({ db, receiptDir, readCompanyReceipt, readCandidateManifest }) → { stageCandidate, recordIntegration, verifyReceipt }`. `stageCandidate({ sessionId, orchestratorGeneration, laneId }) → { merkleRevision }` lấy manifest từ workspace A31 và allowlist server, đặt `candidate_revision = merkle_revision`, thu hồi verdict lệch revision như Ca 4. HTTP không cung cấp manifest, path hoặc hash thay cho file thật. `company_merge.mjs` vẫn ký revision riêng theo registry hiện hành.
- `recordIntegration({ sessionId, orchestratorGeneration, laneId, expectedRevision }) → ReceiptView` kiểm lane vật lý, Merkle, QA và đủ CTO trên revision tương ứng. Đọc receipt tích hợp từ registry Company tin cậy do S1 gắn vào lane. Đối chiếu `ticket/branch/companyRevision` đã gắn và đúng tập file/hash với candidate đã duyệt, kiểm byte đích đã được Company áp dụng. Bridge ghi bằng chứng trên thao tác tích hợp do Company thực hiện. Sai mối nối trả `ERR_COMPANY_RECEIPT_MISMATCH`; thiếu review hoặc revision lệch trả `ERR_REVISION_MISMATCH_OR_MISSING_CTO`.
- Ghi receipt JSON UTF-8 cố định theo lane/revision trong thư mục Harness bằng temp cùng volume `wx` → `fsync` → atomic rename. Envelope chứa ID, Merkle, Company revision, manifest và `physicalReceiptPath` tương đối. Sau đó giao dịch SQLite kiểm fence/revision lại, ghi `integrated_receipt_json`, `physical_receipt_path`, `physical_receipt_sha256` và trạng thái tích hợp. Retry sau file-rename trước DB-commit chỉ nhận lại file khi byte và bằng chứng Company khớp. `verifyReceipt({ laneId }) → ReceiptView` kiểm đường dẫn canonical dưới `receiptDir`, SHA-256 trên byte và các định danh/revision của file với DB theo cả hai chiều. File thiếu, sai hoặc đổi hướng trả `ERR_PHYSICAL_RECEIPT_MISMATCH`; giữ bản chứng cứ.

### 3.10 `startup_doctor.mjs` · R-09

`runStartupDoctor({ projectRoot, dataDir, executables?, timeoutMs? = 3000 }) → Promise<{ stack, tools, guidance }>` kiểm sáu tool `node/agy/codex/claude/git/cm`. Mỗi mục trả `{ name, status: 'OK'|'MISSING'|'UNSUPPORTED'|'TIMEOUT'|'ERROR', version: string|null }`. Dùng CLI version tĩnh, `node` dùng `process.execPath`, `cm` dùng `version`, các tool còn lại dùng `--version`. Trên Windows resolve native executable tin cậy trước, không gọi shim shell. `shell: false`, timeout và cap 64 KiB/tool. Với Node major khác 24 trả `UNSUPPORTED`. Tool thiếu không chặn legacy hay stack khác. `stack` ưu tiên `Unity` khi có `ProjectSettings/ProjectVersion.txt`, `Node` khi có `package.json`, `Python` khi có `pyproject.toml` hoặc `requirements.txt`, còn lại `UNKNOWN`. Project root không đọc được trả `ERR_DOCTOR_PROJECT_UNAVAILABLE`. Windows trả hướng dẫn **`OWNER-ONLY`** thêm đúng thư mục dữ liệu đã resolve vào Defender Exclusion; Doctor chỉ đọc và báo cáo.

## 4. HTTP và vòng đời server

Các route mới dùng Host loopback và Bearer `OWNER` hiện hành, ràng buộc project/task/lane phía server, body cap 1 MiB, từ chối khóa dư. Route cần M3.2 trả `503 ERR_M32_NOT_CONFIGURED` nếu tắt. Startup Doctor đọc được ở mode legacy. JSON lỗi `{ ok:false, status, error: error.code }`. Dùng 400 cho input sai, 403 cho vi phạm quyền/policy, 404 cho ID không tồn tại, 409 cho CAS/xung đột/evidence mismatch, 429 cho sàn quota, 503 cho phụ thuộc bận hoặc chưa sẵn sàng.

| Method và route | Payload chính và kết quả |
| --- | --- |
| `GET /api/model-policy` | Built-in providers, preset, policy Fast đã lọc và custom ID đã được chấp nhận |
| `GET /api/account-profiles` | `projectId` → danh sách profile đã lọc |
| `POST /api/account-profiles` | `{projectId,profileId,provider,authDir,workspaceType,fastMode?,priority?}` → 201; replay cùng ID/nội dung trả bản cũ; khác nội dung trả 409 |
| `GET /api/account-profiles/usage` | `projectId`, `profileId` → 200 với `LIVE/UNKNOWN`; cache miss probe qua broker; conflict lease báo `UNKNOWN` với reason `PROFILE_LEASE_BUSY` |
| `POST /api/orchestration/grants` | `{taskId,ownerApprovalOlId,presetId?,slots,autoFallbackSunset?}` → grant động; kiểm task đã rời `DRAFT`, chưa `DISCARDED`, và slot đúng policy |
| `GET /api/orchestration/status` | `projectId` → generation, supervisor state, wake, worker và steering snapshot |
| `POST /api/orchestration/start` | `{projectId,profileId,orchestratorGeneration}` → phiên active có fence; gọi lại cùng profile/state trả dữ liệu hiện tại |
| `POST /api/orchestration/resume` | `{orchestratorGeneration}` → đánh giá lại pool của checkpoint |
| `POST /api/workers/dispatch` | Các trường dispatch ở §3.4 trừ `sessionId` → 201 run mới, 200 replay |
| `POST /api/workers/commit` | `{orchestratorGeneration,runId}` → trạng thái commit |
| `POST /api/steering` và `POST /api/steering/resolve` | Payload §3.5 trừ `sessionId`; response gồm trạng thái, run liên quan và hành động hợp lệ |
| `GET /api/events/stream` | `projectId`, header `Last-Event-ID` tùy chọn → SSE |
| `POST /api/storage/janitor` | `{}` → chạy một batch, trả số hàng và `deferred` |
| `POST /api/integration/candidate` và `POST /api/integration/receipt` | `{laneId,orchestratorGeneration}` và `{laneId,orchestratorGeneration,expectedRevision}` → Merkle hoặc receipt đã kiểm |
| `GET /api/startup/doctor` | Dùng project root và data dir server đã resolve → báo cáo Doctor |

Façade sinh internal `sessionId`, process identity, clock và command từ cấu hình tin cậy. Không có route nhận raw command, credentials, `429` giả cho luồng động hay thông báo exit giả. Legacy `/api/agent/simulate-429` tiếp tục xử lý dữ liệu legacy. Khi đóng app, ngừng nhận việc mới, đóng SSE trước HTTP listener, hủy timer, chờ janitor và probe đang dọn, sau đó đóng các DB. Worker đang chạy giữ process và claim.

## 5. `RK-030` · vá đúng temp phục hồi

1. Trong `restoreFile`, truyền `onTempCreated({ tempPath, stat })` đồng bộ vào `atomicWriteFileSameVolume`. Gọi hook ngay sau `openSync(temp,'wx')` và `fstatSync(fd,{bigint:true})` hiện có, trước byte preimage đầu tiên. Hook append và `fsync` WAL `ROLLBACK_TEMP_CREATED { type, stepIndex, path, writeTempPath, dev, ino }`; `dev/ino` là chuỗi thập phân từ bigint. Lỗi ghi WAL làm dừng ghi temp và giữ cơ chế cleanup theo identity hiện tại của helper.
2. Parser chỉ nhận bản ghi sau `ROLLBACK_PREPARING` đúng step đang pending, cùng `path` và `writeTempPath` hợp lệ, mỗi intent có tối đa một record tạo temp. Record lạc pha, trùng, sai kiểu hoặc sai tên trả `ERR_ROLLBACK_JOURNAL_INVALID`. Journal v1 cũ vẫn đọc được.
3. Khi rollback gặp temp còn tồn tại, dùng `inspectTreePath` kiểm đường dẫn vật lý và regular file đúng cách viết tên. Dùng `lstatSync({ bigint:true })` đối chiếu chính xác `(dev,ino)` với WAL, đọc qua `readRegularFile` có đối chiếu identity và giữ `isPrefix` như điều kiện bổ sung. Kiểm lại ngay trước `unlink`, kể cả khi retry Windows. Mismatch, tên bị chiếm, thiếu record hoặc preimage sai trả `ERR_ROLLBACK_INTERRUPTED` với cause `ERR_FS_UNSAFE_PATH`. Giữ byte của Main và temp, giữ intent pending để `assertNoPendingIntegration` chặn run mới.
4. Temp vắng thì tiếp tục kiểm Main. Sau khi temp cũ đã được xác minh và dọn hoặc đã vắng, nếu cần `wx` lần nữa thì ghi bền một `ROLLBACK_PREPARING` re-arm cùng step/from/case state với **chỉ `writeTempPath` mới**. Parser nhận đúng biến thể này khi intent cũ đã có `ROLLBACK_TEMP_CREATED`, giữ nguyên case-stage và xóa identity temp cũ khỏi state replay. Nhánh retry case-rename hiện hành tiếp tục dùng quy tắc của nó.
5. **Trade-off TIER_A đã khóa.** Crash giữa `wx` và WAL `fsync` có thể để lại temp chưa đủ bằng chứng. Khi temp đó còn hiện diện, giữ fail-closed để Owner xử lý có kiểm tra. `CASE_STAGE1`, sentinel placeholder 0/13 byte, apply temp và hoàn tác crash 3/10 giữ quy tắc M3.1. Staging reservation riêng cùng volume trong dòng `RK-030` là cải tiến tiếp theo; AC lát này đóng việc xóa nhầm temp phục hồi bằng identity trong WAL. Khe giữa lần kiểm và `unlink` hoặc tái sử dụng inode theo giả định can thiệp cực hẹp ghi Advisory ở TIER_A. Sai hành vi bằng fixture thực vẫn là lỗi chặn.

## 6. Threat Tier, nghiệm thu và G4

| Tier | Phần áp dụng | Điều kiện chặn |
| --- | --- | --- |
| `TIER_C` | Broker, auth dir/env, Custom allowlist, stdin/argv, cô lập và cleanup cây CLI, ranh giới SSE và byte cap | Cấp trùng thư mục vật lý, PID reuse cấp sai, authority spoof, lộ secret, shell injection, child thoát cleanup nhưng claim bị nhả, SSE vượt cap. Lỗi bảo mật hoặc lỗi xác minh thực tế thuộc tier này không dùng Owner Waiver để qua cổng. |
| `TIER_A` | Fencing, detached worker, steering, supervisor, Merkle/receipt, janitor, Doctor, RK-030, Ca 10 | Sai AC, mất hoặc ghi đè dữ liệu, kill nhầm, double dispatch, treo tiến trình, receipt sai hoặc xóa trước xác minh. Giả định cực hẹp ngoài AC của TIER_A ghi Advisory/Backlog. |

| Nhóm | Fixture và kết quả bắt buộc |
| --- | --- |
| **Ca 17 · AC-M3-03** | Fixture CLI AGY và Codex trả 5h/7d, có Unicode và quota `0` hợp lệ. Cùng profile chồng request chỉ spawn một lần; hai profile dùng đúng cwd/env/flag, TTL 59999/60000 ms với clock giả. JSON hỏng, timeout, exit lỗi, stderr + stdout quá cap và workspace lệch cho `UNKNOWN`. Windows fixture có process cháu chứng minh timeout dọn cả cây. Bằng chứng live là lượt `/usage` và `account/rateLimits/read` chỉ đọc trên profile đã được phép, ghi số liệu/reset đã lọc hoặc trạng thái chưa xác minh. |
| **Ca 18 · AC-M3-04** | Hai child thật bằng Node fixture, lưu PID. `CHAT/STATUS` và `NEXT_STEP` phản hồi khi cả hai còn sống; queue mở sau đúng bước. `SCOPE_CONFLICT` trả đúng hai hành động, khóa đúng lane và cả hai nhánh xử lý chỉ tác động run đã chụp. Hai connection thử dispatch cùng lane và generation cũ sau bump: đúng một launch, `ERR_STALE_ORCHESTRATOR_GENERATION` trước spawn, retry idempotent. Kiểm commit cũ bị từ chối và phiên mới nhận kết quả child còn sống. |
| **Ca 19 · AC-M3-03** | Hai project DB, cùng broker, cùng auth dir qua alias/junction và khác hoa thường. Chỉ một project nhận lease; kiểm renew/release CAS, stale owner, PID tái sử dụng, process chưa rõ và child còn sống. Đọc đủ bốn preset, khóa policy, Custom allowlist và lệnh/env mẫu cho các adapter. Fast tại cutoff −1 ms, đúng mốc, +1 ms; Business, Personal, `off`, `always_on`, provider khác Codex. Dùng canary secret kiểm argv, response, log/SSE và SQLite; `scan-secrets` không có finding mới. Kiểm DB v23 có dữ liệu và mở v24 hai lần. |
| **Ca 21 · AC-M3-04** | Quota `20.01`, `20`, `UNKNOWN`; đúng hành vi khóa và giữ trạng thái. 429 lưu checkpoint đủ worker/steering/cursor một lần, bump generation, chuyển đến profile cùng hãng đủ quota; hai PID giữ nguyên. Cạn pool cùng hãng dù hãng khác còn quota thì hibernate đến reset sớm nhất. Kiểm hai lỗi giữa bước giữ lease và commit, wake qua restart, và pool không có reset hợp lệ. |
| **Ca 22 · AC-M3-04** | Ring chứa UTF-8 nhiều byte, replay `Last-Event-ID`, cursor cũ hoặc restart yêu cầu resync. Reader chậm bị ngắt ở cap, reader khỏe và chat/worker vẫn tiến triển. Task quá 14 ngày nhiều hàng đi qua ít nhất hai batch; hỏng hash, drift và crash trước prune giữ bản hot. Retry cho đúng row count/hash, replay timeline đủ và ingest lại không nhân hàng. `app.close()` thoát sạch khi SSE còn mở; `PASSIVE` chạy sau prune. |
| **Merkle · R-08** | Cùng manifest khác thứ tự cho cùng hash; đổi path/mode/byte cho hash khác. Company revision và Merkle cùng gắn vào receipt đúng lane; kiểm đổi file đích, thiếu receipt và lệch path/hash một phía. Mô phỏng file đã rename nhưng DB chưa commit và retry thành công; `Ca 4` tiếp tục xanh. |
| **RK-030** | `Ca 24.9` hiện mô phỏng tạo tệp ngoài hook và chấp nhận tệp thay thế trùng prefix. Sửa **chính ca hiện có**, giữ tổng 73: ngắt temp thật sau WAL `fsync`, chứng minh giữ đúng `(dev,ino)` thì phục hồi được và lần sau `ALREADY_ROLLED_BACK`. Suite mới kiểm tệp khác inode cùng tên/prefix, file rỗng và temp thiếu WAL đều được giữ, Main không đổi, WAL pending; giữ inode cũ ở tên khác trong fixture thay thế để tránh recycle giả. |
| **Ca 10 và Startup Doctor** | Ca 10 RED `15 !== 14`, GREEN sau thay count độc lập ở bốn điểm. Doctor kiểm đủ sáu hành vi gọi tool, Node khác major, thiếu CLI, timeout, path Unicode, nhận diện ba stack và nhãn Defender `OWNER-ONLY`; không đổi hệ thống. |
| **AC-M3-06** | `16/16` M2 GUARD, `73/73` M3.1 Foundation và Clean-Room Smoke `100%`. S4 xác minh đúng candidate revision trên Windows và đối chiếu manifest portable. |

**G4.** Trên snapshot trước sửa, ghi baseline và chạy RED theo nhóm `Ca 10`, `Ca 17/19`, `Ca 18/21`, `Ca 22`, `Merkle`, `RK-030`, `Doctor`. Mỗi nhóm cần ít nhất một sai khác hành vi quan sát được qua entry point hiện có, filesystem hoặc route mới trả 404; lỗi setup, import thiếu và sai binary không thay log RED. Sau sửa chạy lại cùng fixture để có GREEN và lưu base/candidate hash, lệnh, exit code, assert, log và PID trace khi áp dụng. S4 khóa Frozen Finding Set ở Vòng 1; vòng sau kiểm finding chưa đóng, regression trực tiếp và `SECURITY_DEFECT` thuộc tier. Chạm `Escalation Cap = 2` hoặc trade-off vật lý thì chuyển CTO phân xử theo Company workflow.

```powershell
node --test Tools/AgentHarness/test/test-harness-e2e.mjs
node --test Tools/AgentHarness/test/test-m3-1-foundation.mjs
node --test Tools/AgentHarness/test/test-m3-2-orchestration.mjs
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
node Tools/AIControlPlane/scan-secrets.mjs Tools/AgentHarness
```

Phiên S2 đối chiếu nguồn và chốt các quyết định triển khai về khóa phiên, giao dịch giữa hai DB, định dạng Merkle và fixture `Ca 24.9`. Kết quả thực chạy thuộc hồ sơ S3/S4. [Plan M3.2](../plans/2026-11-26-plan-for-harness.md) · [Gate 7 và kiểm chứng](../research/2026-11-26-plan-for-harness/research-02-m3-2.md) · [RK-030](../RISK_REGISTER.md) · [Phân xử F-05](2026-11-27-harness-m3-1-cto.md)