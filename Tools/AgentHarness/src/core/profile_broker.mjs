import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fsError, isPathWithin, isSafeId, isSha256, pathKey, sha256, windows } from './fs_safe.mjs';

const ttlMs = 35000;
const heartbeatMs = 10000;
const pidOk = (pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff;
const processTimeOk = (value) => Number.isSafeInteger(value) && value > 0;
const busy = (error) => error?.errcode === 5 || error?.errcode === 6 || /\b(?:busy|locked)\b/i.test(error?.message ?? '');

export function inspectProcessIdentity(pid) {
  if (!pidOk(pid)) return { status: 'UNKNOWN' };
  try { process.kill(pid, 0); }
  catch (error) { return { status: error.code === 'ESRCH' ? 'DEAD' : 'UNKNOWN' }; }
  if (windows) {
    const program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = '$p = Get-Process -Id ' + pid + ' -ErrorAction Stop; ' +
      '[DateTimeOffset]::new($p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()';
    const result = spawnSync(program, ['-NoProfile', '-NonInteractive', '-Command', script], {
      shell: false, windowsHide: true, encoding: 'utf8', timeout: 2500, maxBuffer: 4096,
    });
    const startTimeMs = Number(result.stdout?.trim());
    return !result.error && result.status === 0 && processTimeOk(startTimeMs)
      ? { status: 'ALIVE', startTimeMs } : { status: 'UNKNOWN' };
  }
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z') return { status: 'DEAD' };
    const boot = /^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'));
    const startTimeMs = Number(boot?.[1]) * 1000 + Number(fields[19]) * 10;
    return processTimeOk(startTimeMs) ? { status: 'ALIVE', startTimeMs } : { status: 'UNKNOWN' };
  } catch (error) {
    return { status: error.code === 'ENOENT' && process.platform === 'linux' ? 'DEAD' : 'UNKNOWN' };
  }
}

function normalizeDirectory(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\0\r\n]/.test(directory) ||
    (windows && (/^[\\/]{2}[?.][\\/]/.test(directory) || !/^[A-Za-z]:[\\/]/.test(directory)))) {
    throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
  }
  const tail = directory.slice(path.parse(directory).root.length);
  if (tail.split(/[\\/]/).some((part) => part === '..' || part === '.' ||
    windows && (part.includes(':') || /[. ]$/.test(part)))) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
  const real = path.normalize(fs.realpathSync.native(directory));
  if (real === path.parse(real).root || !fs.statSync(real).isDirectory()) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
  return real.replace(/[\\/]+$/, '');
}

export function inspectWindowsProcessTree(pid) {
  if (!windows || !pidOk(pid)) return null;
  const program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "$ErrorActionPreference='Stop'; $all=@(Get-CimInstance Win32_Process); $ids=@(" + pid + "); " +
    'for($i=0;$i -lt $ids.Count;$i++){ foreach($c in $all){ if($c.ParentProcessId -eq $ids[$i] -and ' +
    '$ids -notcontains $c.ProcessId){$parent=$all | Where-Object {$_.ProcessId -eq $ids[$i]}; ' +
    'if($c.CreationDate -ge $parent.CreationDate){$ids+= $c.ProcessId}} }; if($ids.Count -gt 256){exit 1} }; ' +
    'foreach($id in $ids){$p=Get-Process -Id $id; $former=$all | Where-Object {$_.ProcessId -eq $id}; ' +
    '$start=[DateTimeOffset]::new($p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds(); ' +
    'if([DateTimeOffset]::new($former.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() -ne $start){exit 1}; "$id $start"}';
  const result = spawnSync(program, ['-NoProfile', '-NonInteractive', '-Command', script], {
    shell: false, windowsHide: true, encoding: 'utf8', timeout: 2500, maxBuffer: 16384,
  });
  if (result.error || result.status !== 0) return null;
  const members = result.stdout.trim().split(/\r?\n/).map((line) => {
    const [pid, startTimeMs] = line.trim().split(' ').map(Number);
    return { pid, startTimeMs };
  });
  return members[0]?.pid === pid && members.every(({ pid, startTimeMs }) => pidOk(pid) && processTimeOk(startTimeMs)) ? members : null;
}

export function openProfileBroker({ brokerDir, authRoots = [], now = Date.now, inspectProcess = inspectProcessIdentity } = {}) {
  if (!path.isAbsolute(brokerDir ?? '') || !Array.isArray(authRoots) || typeof now !== 'function' ||
    typeof inspectProcess !== 'function') throw fsError('ERR_INVALID_BROKER_OPTIONS');
  let roots;
  try { roots = authRoots.map(normalizeDirectory); }
  catch (cause) { throw fsError('ERR_AUTH_DIR_NOT_ALLOWED', {}, cause); }
  fs.mkdirSync(brokerDir, { recursive: true });
  const db = new DatabaseSync(path.join(brokerDir, 'broker_state.db'));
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
    if (busy(cause)) throw fsError('ERR_BROKER_BUSY', {}, cause);
    throw cause;
  }
  const read = db.prepare('SELECT * FROM profile_leases WHERE physical_dir_key = ?');
  const tracked = new Map();
  let closed = false;

  function describeAuthDir(authDir) {
    try {
      const canonicalDir = normalizeDirectory(authDir);
      if (!roots.some((root) => isPathWithin(pathKey(root), pathKey(canonicalDir)))) {
        throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
      }
      return { canonicalDir, physicalDirKey: sha256(pathKey(canonicalDir)) };
    } catch (cause) {
      throw fsError('ERR_AUTH_DIR_NOT_ALLOWED', {}, cause);
    }
  }

  function transaction(callback) {
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (cause) {
      if (began) db.exec('ROLLBACK');
      if (busy(cause)) throw fsError('ERR_BROKER_BUSY', {}, cause);
      throw cause;
    }
  }

  function view(row) {
    return { physicalDirKey: row.physical_dir_key, leaseVersion: row.lease_version,
      ownerProjectId: row.owner_project_id, ownerPid: row.owner_pid, ownerProcessStartMs: row.owner_process_start_ms,
      heartbeatAtUtc: row.heartbeat_at_utc, expiresAtUtc: row.expires_at_utc,
      claims: Object.values(JSON.parse(row.claims_json)) };
  }

  function ownerMatches(row, identity) {
    return row && row.owner_project_id === identity.projectId && row.owner_pid === identity.ownerPid &&
      row.owner_process_start_ms === identity.ownerProcessStartMs;
  }

  function validate(identity, withVersion) {
    if (!isSafeId(identity.projectId) || !pidOk(identity.ownerPid) || !processTimeOk(identity.ownerProcessStartMs) ||
      (withVersion && (!isSha256(identity.physicalDirKey) || !Number.isSafeInteger(identity.leaseVersion) ||
        identity.leaseVersion < 0))) throw fsError('ERR_INVALID_LEASE_OPTIONS');
  }

  function status(pid, startTimeMs) {
    const result = inspectProcess(pid);
    if (result?.status === 'DEAD') return 'DEAD';
    if (result?.status !== 'ALIVE' || !processTimeOk(result.startTimeMs)) return 'UNKNOWN';
    return result.startTimeMs === startTimeMs ? 'ALIVE' : 'DEAD';
  }

  function requireReclaimable(row, nowMs, claims) {
    const state = status(row.owner_pid, row.owner_process_start_ms);
    if (state === 'UNKNOWN') throw fsError('ERR_PROCESS_IDENTITY_UNKNOWN');
    for (const claim of Object.values(claims)) {
      if (claim.phase === 'IDLE') continue;
      if (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs)) throw fsError('ERR_PROCESS_IDENTITY_UNKNOWN');
      const child = status(claim.pid, claim.startTimeMs);
      if (child === 'UNKNOWN') throw fsError('ERR_PROCESS_IDENTITY_UNKNOWN');
      if (child === 'ALIVE') throw fsError('ERR_PROFILE_LEASE_BUSY');
    }
    if (state === 'ALIVE' && Date.parse(row.expires_at_utc) > nowMs) throw fsError('ERR_PROFILE_LEASE_BUSY');
  }

  function times() {
    const ms = now();
    return { ms, heartbeat: new Date(ms).toISOString(), expires: new Date(ms + ttlMs).toISOString() };
  }

  function acquireLease(identity) {
    validate(identity, false);
    if (!isSafeId(identity.claimId)) throw fsError('ERR_INVALID_LEASE_OPTIONS');
    const { physicalDirKey } = describeAuthDir(identity.authDir);
    const result = transaction(() => {
      const current = read.get(physicalDirKey);
      const { ms, heartbeat, expires } = times();
      const sameOwner = ownerMatches(current, identity);
      const claims = Object.assign(Object.create(null), current ? JSON.parse(current.claims_json) : null);
      const renewingIdleClaim = sameOwner && claims[identity.claimId]?.phase === 'IDLE';
      let clearedQuarantine = false;
      for (const claim of Object.values(claims)) {
        if (claim.phase === 'PROBING' && !renewingIdleClaim) throw fsError('ERR_PROFILE_LEASE_BUSY');
        if (claim.phase !== 'QUARANTINED') continue;
        if (!claim.members?.length || claim.members.some(({ pid, startTimeMs }) => status(pid, startTimeMs) !== 'DEAD')) {
          throw fsError('ERR_PROFILE_LEASE_BUSY');
        }
        delete claims[claim.claimId];
        clearedQuarantine = true;
      }
      const version = sameOwner ? current.lease_version : (current?.lease_version ?? 0) + 1;
      if (!Number.isSafeInteger(version)) throw fsError('ERR_PROFILE_LEASE_STALE');
      if (!sameOwner) {
        if (current?.owner_project_id && !(clearedQuarantine && !Object.keys(claims).length)) {
          requireReclaimable(current, ms, claims);
        }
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
        if (changes !== 1) throw fsError('ERR_PROFILE_LEASE_STALE');
      }
      return view(read.get(physicalDirKey));
    });
    tracked.set(physicalDirKey, { physicalDirKey, projectId: identity.projectId, ownerPid: identity.ownerPid,
      ownerProcessStartMs: identity.ownerProcessStartMs, leaseVersion: result.leaseVersion });
    return result;
  }

  function modify(identity, change) {
    validate(identity, true);
    return transaction(() => {
      const current = read.get(identity.physicalDirKey);
      if (!ownerMatches(current, identity) || current.lease_version !== identity.leaseVersion) {
        throw fsError('ERR_PROFILE_LEASE_STALE');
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
      if (changes !== 1) throw fsError('ERR_PROFILE_LEASE_STALE');
      return view(read.get(identity.physicalDirKey));
    });
  }

  function renewLease(identity) {
    const { claim } = identity;
    if (claim && (!isSafeId(claim.claimId) || !['IDLE', 'STARTING', 'PROBING', 'RUNNING', 'QUARANTINED'].includes(claim.phase) ||
      (claim.phase === 'RUNNING' && (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs))) ||
      ((claim.pid === undefined) !== (claim.startTimeMs === undefined)) ||
      (claim.pid !== undefined && (!pidOk(claim.pid) || !processTimeOk(claim.startTimeMs))) ||
      (claim.phase === 'QUARANTINED' && (!Array.isArray(claim.members) || claim.members.length > 256 ||
        claim.members.some((member) => !pidOk(member?.pid) || !processTimeOk(member?.startTimeMs)))))) {
      throw fsError('ERR_INVALID_LEASE_OPTIONS');
    }
    return modify(identity, (claims) => {
      if (claim) {
        if (!Object.hasOwn(claims, claim.claimId)) throw fsError('ERR_PROFILE_LEASE_STALE');
        const previous = claims[claim.claimId];
        const order = ['IDLE', 'STARTING', 'PROBING', 'RUNNING', 'QUARANTINED'];
        if (order.indexOf(claim.phase) < order.indexOf(previous.phase) ||
          (previous.pid && (previous.pid !== claim.pid || previous.startTimeMs !== claim.startTimeMs))) {
          throw fsError('ERR_PROFILE_LEASE_STALE');
        }
        claims[claim.claimId] = { claimId: claim.claimId, phase: claim.phase,
          ...(claim.pid !== undefined && { pid: claim.pid, startTimeMs: claim.startTimeMs }),
          ...(claim.phase === 'QUARANTINED' && { members: claim.members ?? [] }) };
      }
    });
  }

  function releaseLease(identity) {
    if (!isSafeId(identity.claimId)) throw fsError('ERR_INVALID_LEASE_OPTIONS');
    const result = modify(identity, (claims) => {
      if (!Object.hasOwn(claims, identity.claimId)) return false;
      if (claims[identity.claimId].phase === 'QUARANTINED' && identity.cleanupVerified !== true) {
        throw fsError('ERR_PROFILE_LEASE_BUSY');
      }
      delete claims[identity.claimId];
    });
    if (result.ownerProjectId === null) tracked.delete(identity.physicalDirKey);
    return { released: result.released !== false, leaseVersion: result.leaseVersion };
  }

  const heartbeat = setInterval(() => {
    for (const [key, identity] of tracked) {
      try { renewLease(identity); }
      catch (error) { if (error.code !== 'ERR_BROKER_BUSY') tracked.delete(key); }
    }
  }, heartbeatMs);
  heartbeat.unref();

  return { acquireLease, renewLease, releaseLease, describeAuthDir, inspectProcess,
    listLeases: () => db.prepare('SELECT * FROM profile_leases ORDER BY physical_dir_key').all().map(view),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      tracked.clear();
      db.close();
    },
  };
}
