/**
 * Core quản lý quyền giữ thư mục xác thực CLI theo từng dự án qua SQLite.
 * Khi xét quyền giữ tạm (lease), Harness dùng PID và thời điểm khởi chạy để phân biệt tiến trình cũ với PID được cấp lại.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createFileSystemError, isPathWithin, isSafeId, isSha256, pathKey, sha256, windows } from './safe_file_system_operation.mjs';

const LEASE_TTL_MS = 35_000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const PROCESS_QUERY_TIMEOUT_MS = 2_500;
/** Nhận PID dương nằm trong giới hạn số nguyên 32 bit mà hệ điều hành dùng. */
const pidOk = (pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff;
/** Chỉ nhận thời điểm khởi chạy tính bằng mili giây nếu đó là số nguyên dương an toàn. */
const processTimeOk = (value) => Number.isSafeInteger(value) && value > 0;
/** Nhận diện SQLite đang khóa DB để gọi bên ngoài có thể thử lại. */
const busy = (error) => error?.errcode === 5 || error?.errcode === 6 || /\b(?:busy|locked)\b/i.test(error?.message ?? '');

const SELF_PROCESS_START_MILLISECONDS = Math.max(1, Math.floor(Date.now() - process.uptime() * 1000));

/** Kiểm tra PID còn sống hay đã thoát và lấy startTimeMs để chống nhầm PID bị hệ điều hành tái sử dụng. */
export function inspectProcessIdentity(pid) {
  if (!pidOk(pid)) return { status: 'UNKNOWN' };
  if (pid === process.pid) {
    return { status: 'ALIVE', startTimeMs: SELF_PROCESS_START_MILLISECONDS };
  }
  try { process.kill(pid, 0); }
  catch (error) {
    return { status: error.code === 'ESRCH' ? 'DEAD' : 'UNKNOWN' };
  }
  if (windows) {
    const program = filePath.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = '$p = Get-Process -Id ' + pid + ' -ErrorAction Stop; ' +
      '[DateTimeOffset]::new($p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()';
    const result = spawnSync(program, ['-NoProfile', '-NonInteractive', '-Command', script], {
      shell: false, windowsHide: true, encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS, maxBuffer: 4096,
    });
    const startTimeMs = Number(result.stdout?.trim());
    return !result.error && result.status === 0 && processTimeOk(startTimeMs)
      ? { status: 'ALIVE', startTimeMs } : { status: 'UNKNOWN' };
  }
  try {
    const stat = fileSystem.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z') return { status: 'DEAD' };
    const boot = /^btime (\d+)$/m.exec(fileSystem.readFileSync('/proc/stat', 'utf8'));
    const startTimeMs = Number(boot?.[1]) * 1000 + Number(fields[19]) * 10;
    return processTimeOk(startTimeMs) ? { status: 'ALIVE', startTimeMs } : { status: 'UNKNOWN' };
  } catch (error) {
    return { status: error.code === 'ENOENT' && process.platform === 'linux' ? 'DEAD' : 'UNKNOWN' };
  }
}

/**
 * Chuẩn hóa thư mục xác thực sau khi kiểm tra đường dẫn tuyệt đối và thư mục thật.
 * @param directory Đường dẫn cần kiểm tra.
 * @returns Đường dẫn thật, không có dấu phân cách cuối.
 * @throws ERR_AUTH_DIR_NOT_ALLOWED nếu đường dẫn sai định dạng hoặc trỏ tới thư mục gốc.
 */
function normalizeDirectory(directory) {
  if (typeof directory !== 'string' || !filePath.isAbsolute(directory) || /[\0\r\n]/.test(directory) ||
    (windows && (/^[\\/]{2}[?.][\\/]/.test(directory) || !/^[A-Za-z]:[\\/]/.test(directory)))) {
    throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
  }
  const tail = directory.slice(filePath.parse(directory).root.length);
  if (tail.split(/[\\/]/).some((part) => part === '..' || part === '.' ||
    windows && (part.includes(':') || /[. ]$/.test(part)))) throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
  const real = filePath.normalize(fileSystem.realpathSync.native(directory));
  if (real === filePath.parse(real).root || !fileSystem.statSync(real).isDirectory()) throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
  return real.replace(/[\\/]+$/, '');
}

/** Lấy PID và thời điểm khởi chạy của các tiến trình con trên Windows, hoặc `null` nếu không xác minh được. */
export function inspectWindowsProcessTree(pid) {
  if (!windows || !pidOk(pid)) return null;
  const program = filePath.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "$ErrorActionPreference='Stop'; $all=@(Get-CimInstance Win32_Process); $ids=@(" + pid + "); " +
    /* PowerShell mở rộng PID bằng `for`, quét tiến trình con bằng `foreach` và chỉ nhận con tạo sau cha.
       Dừng nếu cây vượt 256 PID. */
    'for($i=0;$i -lt $ids.Count;$i++){ foreach($c in $all){ if($c.ParentProcessId -eq $ids[$i] -and ' +
    '$ids -notcontains $c.ProcessId){$parent=$all | Where-Object {$_.ProcessId -eq $ids[$i]}; ' +
    'if($c.CreationDate -ge $parent.CreationDate){$ids+= $c.ProcessId}} }; if($ids.Count -gt 256){exit 1} }; ' +
    'foreach($id in $ids){$p=Get-Process -Id $id; $former=$all | Where-Object {$_.ProcessId -eq $id}; ' +
    '$start=[DateTimeOffset]::new($p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds(); ' +
    'if([DateTimeOffset]::new($former.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() -ne $start){exit 1}; "$id $start"}';
  const result = spawnSync(program, ['-NoProfile', '-NonInteractive', '-Command', script], {
    shell: false, windowsHide: true, encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS, maxBuffer: 16384,
  });
  if (result.error || result.status !== 0) return null;
  const members = result.stdout.trim().split(/\r?\n/).map((line) => {
    const [pid, startTimeMs] = line.trim().split(' ').map(Number);
    return { pid, startTimeMs };
  });
  return members[0]?.pid === pid && members.every(({ pid, startTimeMs }) => pidOk(pid) && processTimeOk(startTimeMs)) ? members : null;
}

/**
 * Mở DB cấp, gia hạn và thu hồi quyền giữ thư mục xác thực theo đường dẫn thật.
 * @param options.brokerDir Thư mục chứa `broker_state.db`.
 * @param [options.authRoots] Các thư mục gốc mà profile được phép dùng.
 * @param [options.localAccountDirectory] Đường dẫn chính xác của tài khoản hệ thống được phép liên kết.
 * @returns Các hàm quản lý quyền giữ. Gọi `close` để dừng gia hạn tự động và đóng DB.
 */
export function openProfileBroker({ brokerDir, authRoots = [], localAccountDirectory, now = Date.now, inspectProcess = inspectProcessIdentity } = {}) {
  if (!filePath.isAbsolute(brokerDir ?? '') || !Array.isArray(authRoots) || typeof now !== 'function' ||
    typeof inspectProcess !== 'function') throw createFileSystemError('ERR_INVALID_BROKER_OPTIONS');
  let roots;
  try { roots = authRoots.map(normalizeDirectory); }
  catch (cause) { throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED', {}, cause); }
  fileSystem.mkdirSync(brokerDir, { recursive: true });
  const db = new DatabaseSync(filePath.join(brokerDir, 'broker_state.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS profile_leases (
        physical_dir_key TEXT PRIMARY KEY, lease_version INTEGER NOT NULL, owner_project_id TEXT,
        owner_pid INTEGER, owner_process_start_ms INTEGER, heartbeat_at_utc TEXT, expires_at_utc TEXT,
        claims_json TEXT NOT NULL DEFAULT '{}'
      );
    `);
  } catch (cause) {
    db.close();
    if (busy(cause)) throw createFileSystemError('ERR_BROKER_BUSY', {}, cause);
    throw cause;
  }
  const read = db.prepare('SELECT * FROM profile_leases WHERE physical_dir_key = ?');
  const tracked = new Map();
  let closed = false;

  /**
   * Xác nhận thư mục xác thực nằm trong một gốc được phép và tạo khóa vật lý cho DB.
   * @param authDir Thư mục profile muốn dùng.
   * @returns Đường dẫn chuẩn cùng SHA-256 của khóa đường dẫn.
   * @throws ERR_AUTH_DIR_NOT_ALLOWED nếu thư mục nằm ngoài các gốc đã cấu hình.
   */
  function describeAuthDir(authDir) {
    try {
      const canonicalDir = normalizeDirectory(authDir);
      // Kho tài khoản hệ thống phải trùng đúng đường dẫn, kể cả sau khi phân giải liên kết.
      const matchesLocalAccount = localAccountDirectory && pathKey(authDir) === pathKey(localAccountDirectory) &&
        pathKey(canonicalDir) === pathKey(localAccountDirectory);
      if (!matchesLocalAccount && !roots.some((root) => isPathWithin(pathKey(root), pathKey(canonicalDir)))) {
        throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
      }
      return { canonicalDir, physicalDirKey: sha256(pathKey(canonicalDir)) };
    } catch (cause) {
      throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED', {}, cause);
    }
  }

  /**
   * Chạy thao tác DB trong lượt ghi; rollback khi lỗi và đổi lỗi SQLite bận sang lỗi broker.
   * @param callback Thao tác đồng bộ cần chạy trong giao dịch.
   * @returns Giá trị callback trả về sau khi commit.
   * @throws Lỗi callback hoặc ERR_BROKER_BUSY nếu SQLite chưa nhả khóa.
   */
  function transaction(callback) {
    let began = false;
    try {
      // Giữ quyền ghi ngay khi mở giao dịch để lần kiểm và lưu quyền giữ diễn ra liền nhau.
      db.exec('BEGIN IMMEDIATE');
      began = true;
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (cause) {
      if (began) db.exec('ROLLBACK');
      if (busy(cause)) throw createFileSystemError('ERR_BROKER_BUSY', {}, cause);
      throw cause;
    }
  }

  /** Đổi một hàng lease SQLite thành đối tượng camelCase và phân tích danh sách claim. */
  function view(row) {
    return { physicalDirKey: row.physical_dir_key, leaseVersion: row.lease_version,
      ownerProjectId: row.owner_project_id, ownerPid: row.owner_pid, ownerProcessStartMs: row.owner_process_start_ms,
      heartbeatAtUtc: row.heartbeat_at_utc, expiresAtUtc: row.expires_at_utc,
      claims: Object.values(JSON.parse(row.claims_json)) };
  }

  /** Trả về true khi dự án, PID và thời điểm khởi chạy đều khớp chủ lease. */
  function ownerMatches(row, identity) {
    return row && row.owner_project_id === identity.projectId && row.owner_pid === identity.ownerPid &&
      row.owner_process_start_ms === identity.ownerProcessStartMs;
  }

  /** Từ chối identity thiếu mã dự án, PID, thời điểm khởi chạy hoặc phiên bản lease hợp lệ. */
  function validate(identity, withVersion) {
    if (!isSafeId(identity.projectId) || !pidOk(identity.ownerPid) || !processTimeOk(identity.ownerProcessStartMs) ||
      (withVersion && (!isSha256(identity.physicalDirKey) || !Number.isSafeInteger(identity.leaseVersion) ||
        identity.leaseVersion < 0))) throw createFileSystemError('ERR_INVALID_LEASE_OPTIONS');
  }

  /** So PID với thời điểm khởi chạy đã lưu để phát hiện tiến trình chết hoặc PID được cấp lại. */
  function status(pid, startTimeMs) {
    const result = inspectProcess(pid);
    if (result?.status === 'DEAD') return 'DEAD';
    if (result?.status !== 'ALIVE' || !processTimeOk(result.startTimeMs)) return 'UNKNOWN';
    return result.startTimeMs === startTimeMs ? 'ALIVE' : 'DEAD';
  }

  /**
   * Cho đổi chủ sau khi xác minh tiến trình chủ và mọi lượt đang dùng thư mục đã dừng.
   * @param row Hàng lease đang được giữ trong DB.
   * @param nowMs Thời điểm hiện tại tính bằng mili giây.
   * @param claims Các claim đang gắn với lease này.
   * @throws ERR_PROCESS_IDENTITY_UNKNOWN khi chưa xác minh được tiến trình. ERR_PROFILE_LEASE_BUSY khi chủ vẫn còn quyền hoặc còn Worker đang chạy.
   */
  function requireReclaimable(row, nowMs, claims) {
    const state = status(row.owner_pid, row.owner_process_start_ms);
    if (state === 'UNKNOWN') throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
    // Probe chỉ được thu hồi sau khi cả Harness cũ lẫn CLI probe đã dừng; claim thiếu PID vẫn bị giữ.
    // Bỏ claim IDLE; các claim khác chỉ được thu hồi khi nhận diện được PID và tiến trình đã dừng.
    for (const claim of Object.values(claims)) {
      if (claim.phase === 'IDLE') continue;
      if (claim.phase === 'PROBING' && state !== 'DEAD') throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
      if (claim.phase === 'PROBING' && (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs))) {
        throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
      }
      if (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs)) throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
      const child = status(claim.pid, claim.startTimeMs);
      if (child === 'UNKNOWN') throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
      if (child === 'ALIVE') throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
    }
    if (state === 'ALIVE' && Date.parse(row.expires_at_utc) > nowMs) throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
  }

  /** Lấy thời gian hiện tại và tính mốc heartbeat, hết hạn cho lease mới hoặc được gia hạn. */
  function times() {
    const ms = now();
    return { ms, heartbeat: new Date(ms).toISOString(), expires: new Date(ms + LEASE_TTL_MS).toISOString() };
  }

  /**
   * Cho một phiên hoặc Worker dùng thư mục đăng nhập sau khi kiểm tra ai đang giữ và tiến trình nào còn chạy.
   * Nếu đã dọn hết lượt cách ly và danh sách trống, bỏ qua bước kiểm chủ cũ.
   * @param identity Dự án, tiến trình, mã lượt xin quyền và thư mục đăng nhập cần dùng.
   * @returns Thông tin quyền dùng đã lưu, gồm phiên bản mới nhất và danh sách lượt đang dùng.
   * @throws Lỗi xác thực, ERR_PROFILE_LEASE_BUSY, ERR_PROCESS_IDENTITY_UNKNOWN hoặc ERR_PROFILE_LEASE_STALE.
   */
  function acquireLease(identity) {
    validate(identity, false);
    if (!isSafeId(identity.claimId)) throw createFileSystemError('ERR_INVALID_LEASE_OPTIONS');
    const { physicalDirKey } = describeAuthDir(identity.authDir);
    const result = transaction(() => {
      const current = read.get(physicalDirKey);
      const { ms, heartbeat, expires } = times();
      const sameOwner = ownerMatches(current, identity);
      const claims = Object.assign(Object.create(null), current ? JSON.parse(current.claims_json) : null);
      let clearedQuarantine = false;
      const renewingExistingIdleClaim = sameOwner && claims[identity.claimId]?.phase === 'IDLE';
      // Phiên đã có quyền dùng hồ sơ vẫn được gia hạn trong lúc Harness kiểm tra hạn mức.
      // Lượt mới của cùng chủ phải đợi kiểm tra xong trước khi xin quyền dùng.
      for (const claim of Object.values(claims)) {
        if (claim.phase === 'PROBING' && sameOwner && !renewingExistingIdleClaim) {
          throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
        }
        if (claim.phase !== 'QUARANTINED') continue;
        if (!claim.members?.length || claim.members.some(({ pid, startTimeMs }) => status(pid, startTimeMs) !== 'DEAD')) {
          throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
        }
        delete claims[claim.claimId];
        clearedQuarantine = true;
      }
      // Tăng số phiên giữ khi đổi chủ để yêu cầu gia hạn từ chủ cũ bị từ chối.
      const previousVersion = current?.lease_version ?? 0;
      const version = sameOwner ? current.lease_version : previousVersion + 1;
      if (!Number.isSafeInteger(version)) throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
      if (!sameOwner) {
        if (current?.owner_project_id && !(clearedQuarantine && !Object.keys(claims).length)) {
          requireReclaimable(current, ms, claims);
        }
        // Khi lease đổi chủ, xóa claim cũ để chủ mới bắt đầu với danh sách quyền giữ sạch.
        for (const key of Object.keys(claims)) delete claims[key];
      }
      claims[identity.claimId] ??= { claimId: identity.claimId, phase: 'IDLE' };
      if (!current) {
        db.prepare('INSERT INTO profile_leases VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          physicalDirKey, version, identity.projectId, identity.ownerPid, identity.ownerProcessStartMs,
          heartbeat, expires, JSON.stringify(claims));
      } else {
        const { changes } = db.prepare(`
          UPDATE profile_leases SET lease_version=?, owner_project_id=?, owner_pid=?, owner_process_start_ms=?,
            heartbeat_at_utc=?, expires_at_utc=?, claims_json=?
          WHERE physical_dir_key=? AND lease_version=? AND owner_project_id IS ? AND owner_pid IS ?
            AND owner_process_start_ms IS ?
        `).run(version, identity.projectId, identity.ownerPid, identity.ownerProcessStartMs, heartbeat, expires,
          JSON.stringify(claims), physicalDirKey, current.lease_version, current.owner_project_id, current.owner_pid,
          current.owner_process_start_ms);
        if (changes !== 1) throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
      }
      return view(read.get(physicalDirKey));
    });
    tracked.set(physicalDirKey, { physicalDirKey, projectId: identity.projectId, ownerPid: identity.ownerPid,
      ownerProcessStartMs: identity.ownerProcessStartMs, leaseVersion: result.leaseVersion });
    return result;
  }

  /**
   * Cập nhật claim trong lease khi chủ và phiên bản vẫn khớp với DB.
   * @param identity Danh tính chủ lease cùng khóa và phiên bản đang giữ.
   * @param change Hàm đồng bộ sửa các claim trong giao dịch.
   * @returns Lease đã cập nhật hoặc báo chưa nhả claim nếu change trả về false.
   * @throws ERR_PROFILE_LEASE_STALE nếu lease đã đổi chủ hoặc sang phiên bản khác.
   */
  function modify(identity, change) {
    validate(identity, true);
    return transaction(() => {
      const current = read.get(identity.physicalDirKey);
      if (!ownerMatches(current, identity) || current.lease_version !== identity.leaseVersion) {
        throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
      }
      const claims = Object.assign(Object.create(null), JSON.parse(current.claims_json));
      const result = change(claims);
      if (result === false) return { released: false, leaseVersion: current.lease_version };
      const hasClaims = Object.keys(claims).length !== 0;
      const { heartbeat, expires } = times();
      const { changes } = db.prepare(`
        UPDATE profile_leases SET owner_project_id=?, owner_pid=?, owner_process_start_ms=?,
          heartbeat_at_utc=?, expires_at_utc=?, claims_json=?
        WHERE physical_dir_key=? AND lease_version=? AND owner_project_id=? AND owner_pid=? AND owner_process_start_ms=?
      `).run(hasClaims ? identity.projectId : null, hasClaims ? identity.ownerPid : null,
        hasClaims ? identity.ownerProcessStartMs : null, hasClaims ? heartbeat : null, hasClaims ? expires : null,
        JSON.stringify(claims), identity.physicalDirKey, identity.leaseVersion, identity.projectId, identity.ownerPid,
        identity.ownerProcessStartMs);
      if (changes !== 1) throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
      return view(read.get(identity.physicalDirKey));
    });
  }

  /**
   * Kéo dài thời gian được dùng thư mục đăng nhập và kiểm tra lượt chạy có chuyển đúng trạng thái.
   * @param identity Thông tin quyền dùng hiện tại và trạng thái lượt chạy cần ghi, nếu có.
   * @returns Thông tin quyền dùng sau khi gia hạn.
   * @throws ERR_INVALID_LEASE_OPTIONS khi đầu vào sai. ERR_PROFILE_LEASE_STALE khi quyền đã đổi, lượt đã mất, đi lùi trạng thái hoặc đổi định danh tiến trình.
   */
  function renewLease(identity) {
    const { claim } = identity;
    if (claim && (!isSafeId(claim.claimId) || !['IDLE', 'STARTING', 'PROBING', 'RUNNING', 'QUARANTINED'].includes(claim.phase) ||
      (claim.phase === 'RUNNING' && (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs))) ||
      ((claim.pid === undefined) !== (claim.startTimeMs === undefined)) ||
      (claim.pid !== undefined && (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs))) ||
      (claim.phase === 'QUARANTINED' && (!Array.isArray(claim.members) || claim.members.length > 256 ||
        claim.members.some((member) => !pidOk(member?.pid) || !processTimeOk(member?.startTimeMs)))))) {
      throw createFileSystemError('ERR_INVALID_LEASE_OPTIONS');
    }
    return modify(identity, (claims) => {
      if (claim) {
        if (!Object.hasOwn(claims, claim.claimId)) throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
        const previous = claims[claim.claimId];
        const order = ['IDLE', 'STARTING', 'PROBING', 'RUNNING', 'QUARANTINED'];
        const processIdentityChanged = previous.pid &&
          (previous.pid !== claim.pid || previous.startTimeMs !== claim.startTimeMs);
        const previousProcessStatus = processIdentityChanged ? status(previous.pid, previous.startTimeMs) : null;
        let cleanupMembers = claim.phase === 'QUARANTINED' ? claim.members : undefined;
        if (claim.phase === 'QUARANTINED' && previous.pid && previousProcessStatus !== 'DEAD' &&
          !cleanupMembers.some((member) => member.pid === previous.pid && member.startTimeMs === previous.startTimeMs)) {
          cleanupMembers = cleanupMembers.length < 256
            ? [{ pid: previous.pid, startTimeMs: previous.startTimeMs }, ...cleanupMembers]
            : [];
        }
        const nextProbeStartedAfterExit = processIdentityChanged && previous.phase === 'PROBING' &&
          claim.phase === 'PROBING' && previousProcessStatus === 'DEAD';
        const previousProcessTrackedForCleanup = processIdentityChanged && claim.phase === 'QUARANTINED' &&
          (cleanupMembers.length === 0 || previousProcessStatus === 'DEAD' ||
            cleanupMembers.some((member) => member.pid === previous.pid && member.startTimeMs === previous.startTimeMs));
        if (order.indexOf(claim.phase) < order.indexOf(previous.phase) ||
          (processIdentityChanged && !nextProbeStartedAfterExit && !previousProcessTrackedForCleanup)) {
          throw createFileSystemError('ERR_PROFILE_LEASE_STALE');
        }
        claims[claim.claimId] = { claimId: claim.claimId, phase: claim.phase,
          ...(claim.pid !== undefined && { pid: claim.pid, startTimeMs: claim.startTimeMs }),
          ...(claim.phase === 'QUARANTINED' && { members: cleanupMembers }) };
      }
    });
  }

  /**
   * Bỏ một lượt khỏi danh sách dùng thư mục đăng nhập. Khi bỏ lượt cuối, thư mục không còn chủ giữ.
   * @param identity Thông tin quyền dùng và mã lượt. Với lượt cách ly, đặt cleanupVerified thành true sau khi xác nhận đã dọn tiến trình.
   * @returns released và leaseVersion. released là false nếu lượt đó đã vắng mặt.
   * @throws ERR_PROFILE_LEASE_BUSY khi chưa xác minh dọn lượt cách ly. Đầu vào sai hoặc quyền đã đổi cũng bị từ chối.
   */
  function releaseLease(identity) {
    if (!isSafeId(identity.claimId)) throw createFileSystemError('ERR_INVALID_LEASE_OPTIONS');
    const result = modify(identity, (claims) => {
      if (!Object.hasOwn(claims, identity.claimId)) return false;
      if (claims[identity.claimId].phase === 'QUARANTINED' && identity.cleanupVerified !== true) {
        throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
      }
      delete claims[identity.claimId];
    });
    if (result.ownerProjectId === null) tracked.delete(identity.physicalDirKey);
    return { released: result.released !== false, leaseVersion: result.leaseVersion };
  }

  const heartbeat = setInterval(() => {
    // Thử gia hạn từng lease đang theo dõi; bỏ lease khỏi danh sách nếu lỗi không phải do broker bận.
    for (const [key, identity] of tracked) {
      try { renewLease(identity); }
      catch (error) { if (error.code !== 'ERR_BROKER_BUSY') tracked.delete(key); }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  /** Đối soát mọi lease đang tồn đọng lúc khởi động và thu hồi các lease có chủ cùng toàn bộ tiến trình con đã chết. */
  function reconcileLeases() {
    if (closed) return { inspected: 0, reclaimed: 0, preserved: 0 };
    return transaction(() => {
      const leaseRows = db.prepare('SELECT * FROM profile_leases').all();
      const currentTimeMilliseconds = now();
      let reclaimed = 0;
      let preserved = 0;
      for (const leaseRow of leaseRows) {
        if (!leaseRow.owner_project_id) continue;
        const claims = Object.assign(Object.create(null), JSON.parse(leaseRow.claims_json || '{}'));
        const ownerState = status(leaseRow.owner_pid, leaseRow.owner_process_start_ms);
        const leaseExpired = Number.isFinite(Date.parse(leaseRow.expires_at_utc)) &&
          Date.parse(leaseRow.expires_at_utc) <= currentTimeMilliseconds;
        let claimsChanged = false;
        let hasLiveOrUnknownClaim = false;
        for (const [claimKey, claim] of Object.entries(claims)) {
          if (claim.phase === 'QUARANTINED') {
            const members = Array.isArray(claim.members) ? claim.members : [];
            const allMembersDead = members.length > 0 &&
              members.every(({ pid, startTimeMs }) => status(pid, startTimeMs) === 'DEAD');
            // Claim cách ly rỗng thuộc chủ đã thoát và quá hạn TTL là trạng thái mồ côi cần giải phóng khi khởi động lại.
            const orphanedEmptyQuarantine = members.length === 0 && ownerState === 'DEAD' && leaseExpired;
            if (allMembersDead || orphanedEmptyQuarantine) {
              delete claims[claimKey];
              claimsChanged = true;
            } else {
              hasLiveOrUnknownClaim = true;
            }
            continue;
          }
          if (claim.phase === 'IDLE') {
            if (ownerState === 'DEAD') {
              delete claims[claimKey];
              claimsChanged = true;
            }
            continue;
          }
          if (claim.phase === 'STARTING') {
            if (ownerState === 'DEAD' && !pidOk(claim.pid)) {
              delete claims[claimKey];
              claimsChanged = true;
            } else {
              hasLiveOrUnknownClaim = true;
            }
            continue;
          }
          if (pidOk(claim.pid) && processTimeOk(claim.startTimeMs) && status(claim.pid, claim.startTimeMs) === 'DEAD') {
            if (claim.phase !== 'PROBING' || ownerState === 'DEAD') {
              delete claims[claimKey];
              claimsChanged = true;
              continue;
            }
          }
          hasLiveOrUnknownClaim = true;
        }
        if (ownerState === 'DEAD' && !hasLiveOrUnknownClaim && Object.keys(claims).length === 0) {
          db.prepare(`
            UPDATE profile_leases
            SET lease_version = lease_version + 1, owner_project_id = NULL, owner_pid = NULL,
                owner_process_start_ms = NULL, heartbeat_at_utc = NULL, expires_at_utc = NULL, claims_json = '{}'
            WHERE physical_dir_key = ? AND lease_version = ?
          `).run(leaseRow.physical_dir_key, leaseRow.lease_version);
          tracked.delete(leaseRow.physical_dir_key);
          reclaimed += 1;
        } else if (claimsChanged) {
          db.prepare('UPDATE profile_leases SET claims_json = ? WHERE physical_dir_key = ? AND lease_version = ?')
            .run(JSON.stringify(claims), leaseRow.physical_dir_key, leaseRow.lease_version);
          preserved += 1;
        } else {
          preserved += 1;
        }
      }
      return { inspected: leaseRows.length, reclaimed, preserved };
    });
  }

  return { acquireLease, renewLease, releaseLease, describeAuthDir, inspectProcess, reconcileLeases,
    /** Đọc các lease theo khóa thư mục để kiểm tra trạng thái broker. */
    listLeases: () => db.prepare('SELECT * FROM profile_leases ORDER BY physical_dir_key').all().map(view),
    /** Dừng heartbeat, bỏ các lease đang theo dõi và đóng kết nối SQLite. */
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      tracked.clear();
      db.close();
    },
  };
}
