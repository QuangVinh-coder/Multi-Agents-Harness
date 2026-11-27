import { randomUUID } from 'node:crypto';
import { fenceOrchestrator, withImmediateTransaction } from '../db/harness_db.mjs';
import { fsError, isSafeId } from './fs_safe.mjs';
import { latestPhysicalUsage, quotaFloor } from './usage_probes.mjs';

const releasable = ['ERR_PROFILE_LEASE_BUSY', 'ERR_PROFILE_LEASE_STALE', 'ERR_PROCESS_IDENTITY_UNKNOWN', 'ERR_BROKER_BUSY'];
const liveWorker = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);
const view = (row) => ({ projectId: row.orchestrator_project_id, orchestratorGeneration: row.orchestrator_generation,
  supervisorState: row.supervisor_state, activeProfileId: row.active_profile_id,
  hibernateUntilUtc: row.hibernate_until_utc, subagentSpawnLocked: Boolean(row.subagent_spawn_locked) });

export function createHarnessSupervisor({ db, broker, probes, workers, now = Date.now, schedule = setTimeout,
  ownerIdentity, publish = () => {}, quotaFloorPct = 20 }) {
  const timers = new Map();
  const pending = new Set();
  let closed = false;
  const read = db.prepare("SELECT * FROM sessions WHERE session_id = ? AND role = 'OWNER'");
  const profile = db.prepare('SELECT * FROM account_profiles WHERE profile_id = ? AND project_id = ?');
  const latest = db.prepare('SELECT payload_json FROM usage_probe_snapshots WHERE profile_id = ? ORDER BY snapshot_id DESC LIMIT 1');
  const checkpoint = db.prepare('SELECT * FROM orchestrator_checkpoints WHERE session_id = ? ORDER BY orchestrator_generation DESC LIMIT 1');
  const iso = (ms = now()) => new Date(ms).toISOString();

  function status({ sessionId }) {
    const session = read.get(sessionId);
    if (!session) throw fsError('ERR_STALE_ORCHESTRATOR_GENERATION');
    return view(session);
  }

  function acquire(sessionId, selected) {
    const inspected = ownerIdentity?.() ?? broker.inspectProcess(process.pid);
    if (inspected?.status !== 'ALIVE') throw fsError('ERR_PROCESS_IDENTITY_UNKNOWN');
    const identity = { projectId: selected.project_id, ownerPid: process.pid,
      ownerProcessStartMs: inspected.startTimeMs, claimId: sessionId };
    const lease = broker.acquireLease({ ...identity, authDir: selected.auth_dir });
    const claim = { ...identity, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    if (claim.physicalDirKey !== selected.physical_dir_key) {
      release(claim);
      throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
    }
    return claim;
  }

  function restoreActiveLease(session, selected) {
    let lease;
    try {
      if (selected?.status !== 'ACTIVE') throw fsError('ERR_PROFILE_NOT_FOUND');
      lease = acquire(session.session_id, selected);
      broker.renewLease(lease);
      reconcileClaims(session.session_id, session.orchestrator_project_id, selected.physical_dir_key);
    } catch (error) {
      if (lease) release(lease);
      withImmediateTransaction(db, () => {
        db.prepare("UPDATE sessions SET supervisor_state='IDLE', active_profile_id=NULL, subagent_spawn_locked=0, hibernate_until_utc=NULL, orchestrator_generation=orchestrator_generation+1 WHERE session_id=? AND orchestrator_generation=? AND supervisor_state='ACTIVE' AND active_profile_id=?")
          .run(session.session_id, session.orchestrator_generation, session.active_profile_id);
      });
      throw error;
    }
  }

  function release(claim) {
    try { broker.releaseLease(claim); }
    catch {}
  }

  function reconcileClaims(sessionId, projectId, keepKey) {
    for (const lease of broker.listLeases()) {
      if (lease.ownerProjectId !== projectId || lease.physicalDirKey === keepKey ||
        !lease.claims.some((claim) => claim.claimId === sessionId && claim.phase === 'IDLE')) continue;
      release({ projectId, claimId: sessionId, physicalDirKey: lease.physicalDirKey,
        ownerPid: lease.ownerPid, ownerProcessStartMs: lease.ownerProcessStartMs, leaseVersion: lease.leaseVersion });
    }
  }

  function report(session) {
    const data = status({ sessionId: session.session_id });
    publish({ projectId: data.projectId, type: 'orchestrator-state', data });
    return data;
  }

  function assertAtGeneration(sessionId, generation) {
    if (!Number.isSafeInteger(generation) || generation < 0) throw fsError('ERR_INVALID_ORCHESTRATOR_GENERATION');
    const session = read.get(sessionId);
    if (!session || session.orchestrator_generation !== generation) throw fsError('ERR_STALE_ORCHESTRATOR_GENERATION');
    return session;
  }

  function cancelWake(sessionId) {
    timers.get(sessionId)?.cancel();
    timers.delete(sessionId);
  }

  function armWake(session, waitUntil = Date.parse(session.hibernate_until_utc)) {
    cancelWake(session.session_id);
    if (closed || session.supervisor_state !== 'HIBERNATED_WAITING_RESET' || !Number.isFinite(waitUntil)) return;
    const timer = schedule(() => {
      timers.delete(session.session_id);
      if (now() < waitUntil) {
        armWake(session, waitUntil);
        return;
      }
      void resume({ sessionId: session.session_id, orchestratorGeneration: session.orchestrator_generation }).catch(() => {});
    }, Math.max(1, Math.min(waitUntil - now(), 2147483647)));
    timer?.unref?.();
    timers.set(session.session_id, { cancel: typeof timer === 'function' ? timer : () => clearTimeout(timer) });
  }

  async function start({ sessionId, orchestratorGeneration, projectId, profileId }) {
    const session = assertAtGeneration(sessionId, orchestratorGeneration);
    if (![projectId, profileId].every(isSafeId) ||
      session.orchestrator_project_id && session.orchestrator_project_id !== projectId) throw fsError('ERR_PROJECT_MISMATCH');
    const selected = profile.get(profileId, projectId);
    if (session.supervisor_state === 'ACTIVE') {
      if (session.active_profile_id !== profileId) throw fsError('ERR_ORCHESTRATOR_ALREADY_ACTIVE');
      restoreActiveLease(session, selected);
      return status({ sessionId });
    }
    if (session.supervisor_state !== 'IDLE') throw fsError('ERR_ORCHESTRATOR_HIBERNATED');
    if (!selected || selected.status !== 'ACTIVE') throw fsError('ERR_PROFILE_NOT_FOUND');
    const dest = acquire(sessionId, selected);
    try {
      withImmediateTransaction(db, () => {
        fenceOrchestrator(db, sessionId, orchestratorGeneration);
        const snapshot = JSON.parse(latest.get(profileId)?.payload_json ?? 'null');
        const quota = quotaFloor(snapshot, now(), selected);
        db.prepare("UPDATE sessions SET orchestrator_project_id=?, supervisor_state='ACTIVE', active_profile_id=?, hibernate_until_utc=NULL, subagent_spawn_locked=? WHERE session_id=?")
          .run(projectId, profileId, Number(quota !== null && quota <= quotaFloorPct), sessionId);
      });
    } catch (error) {
      release(dest);
      throw error;
    }
    return report(session);
  }

  async function applyUsage({ sessionId, orchestratorGeneration, profileId, snapshot }) {
    const result = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const target = profile.get(profileId, session.orchestrator_project_id);
      if (!target) throw fsError('ERR_PROFILE_NOT_FOUND');
      const active = profile.get(session.active_profile_id, session.orchestrator_project_id);
      const sameAuth = active?.physical_dir_key === target.physical_dir_key && active.provider === target.provider;
      const floor = sameAuth ? quotaFloor(snapshot, now(), active) : null;
      if (floor !== null) {
        db.prepare('UPDATE sessions SET subagent_spawn_locked=? WHERE session_id=?')
          .run(Number(floor <= quotaFloorPct), sessionId);
      }
      return session;
    });
    if (result.supervisor_state === 'HIBERNATED_WAITING_RESET' && snapshot?.probeStatus === 'LIVE') {
      return resume({ sessionId, orchestratorGeneration });
    }
    return report(result);
  }

  async function evaluatePool(session, original, { cooldown, wake }) {
    const pool = db.prepare("SELECT * FROM account_profiles WHERE project_id=? AND provider=? AND workspace_type=? AND status='ACTIVE'")
      .all(session.orchestrator_project_id, original.provider, original.workspace_type);
    const samples = await Promise.all(pool.map(async (item) => {
      const stored = JSON.parse(latest.get(item.profile_id)?.payload_json ?? 'null');
      let snapshot = stored;
      if ((wake || !stored) && typeof probes === 'function') {
        try { snapshot = await probes(item); } catch {}
      }
      return { item, snapshot };
    }));
    const nowMs = now();
    const resets = [];
    const candidates = [];
    for (const { item, snapshot } of samples) {
      const trusted = snapshot?.probeStatus === 'LIVE' ? snapshot : snapshot?.staleSnapshot;
      if (trusted?.provider === item.provider && trusted.workspaceType === item.workspace_type) {
        for (const key of ['5h', '7d']) {
          const reset = Date.parse(trusted.windows?.[key]?.resetAtUtc);
          if (reset > nowMs) resets.push(reset);
        }
      }
      const wait = item.profile_id === original.profile_id && cooldown ? cooldown : Date.parse(item.cooldown_until_utc);
      const quota = quotaFloor(snapshot, nowMs, item);
      if (latestPhysicalUsage(db, item)?.reason !== 'WORKSPACE_MISMATCH' && quota !== null && quota > quotaFloorPct && !(wait > nowMs) &&
        (wake || item.physical_dir_key !== original.physical_dir_key)) candidates.push({ item, quota });
    }
    candidates.sort((a, b) => b.item.priority - a.item.priority || b.quota - a.quota ||
      Buffer.compare(Buffer.from(a.item.profile_id), Buffer.from(b.item.profile_id)));
    let dest;
    let hold;
    for (const { item } of candidates) {
      try {
        hold = acquire(session.session_id, item);
        dest = item;
        break;
      } catch (err) {
        if (!releasable.includes(err.code)) throw err;
      }
    }
    return { dest, hold, wakeAtUtc: resets.length ? iso(Math.min(...resets)) : null };
  }

  async function transition429({ sessionId, orchestratorGeneration, profileId, contextCursor = null }) {
    if (!isSafeId(profileId) || (contextCursor !== null &&
      (typeof contextCursor !== 'string' || !/^[A-Za-z0-9_.:#-]{1,200}$/.test(contextCursor)))) {
      throw fsError('ERR_INVALID_QUOTA_SIGNAL');
    }
    const session = read.get(sessionId);
    const previous = checkpoint.get(sessionId);
    if (Number.isSafeInteger(orchestratorGeneration) && session?.orchestrator_generation === orchestratorGeneration + 1 &&
      previous?.orchestrator_generation === session.orchestrator_generation && previous.from_profile_id === profileId &&
      JSON.parse(previous.payload_json).contextCursor === contextCursor) {
      const keep = profile.get(session.active_profile_id, session.orchestrator_project_id)?.physical_dir_key;
      reconcileClaims(sessionId, session.orchestrator_project_id, keep);
      return status({ sessionId });
    }
    assertAtGeneration(sessionId, orchestratorGeneration);
    if (session.supervisor_state !== 'ACTIVE' || session.active_profile_id !== profileId) throw fsError('ERR_INVALID_QUOTA_SIGNAL');
    const original = profile.get(profileId, session.orchestrator_project_id);
    if (!original) throw fsError('ERR_PROFILE_NOT_FOUND');
    const prior = JSON.parse(latest.get(profileId)?.payload_json ?? 'null');
    const reset = ['5h', '7d'].map((key) => Date.parse((prior?.staleSnapshot ?? prior)?.windows?.[key]?.resetAtUtc))
      .filter((ms) => ms > now());
    const cooldown = reset.length ? Math.min(...reset) : now() + 60000;
    const target = await evaluatePool(session, original, { cooldown, wake: false });
    try {
      withImmediateTransaction(db, () => {
        const fenced = fenceOrchestrator(db, sessionId, orchestratorGeneration);
        if (fenced.active_profile_id !== profileId || fenced.supervisor_state !== 'ACTIVE') throw fsError('ERR_INVALID_QUOTA_SIGNAL');
        const activeWorkerIds = workers.listWorkers({ projectId: session.orchestrator_project_id })
          .filter((item) => liveWorker.has(item.state)).map((item) => item.runId);
        const pendingSteeringIds = db.prepare(`
          SELECT s.steering_id FROM steering_events s JOIN tasks t ON t.task_id=s.task_id
          WHERE s.state<>'CONSUMED' AND json_extract(t.project_context_json,'$.projectPath') IN (
            SELECT json_extract(t2.project_context_json,'$.projectPath') FROM tasks t2
            JOIN worker_runs w ON w.task_id=t2.task_id WHERE w.project_id=?
          ) OR s.state<>'CONSUMED' AND s.session_id=? ORDER BY s.rowid
        `).all(session.orchestrator_project_id, sessionId).map((row) => row.steering_id);
        const next = orchestratorGeneration + 1;
        if (!Number.isSafeInteger(next)) throw fsError('ERR_INVALID_ORCHESTRATOR_GENERATION');
        const wakeAtUtc = target.dest ? null : target.wakeAtUtc;
        db.prepare('UPDATE account_profiles SET cooldown_until_utc=? WHERE profile_id=?').run(iso(cooldown), profileId);
        db.prepare('INSERT INTO orchestrator_checkpoints VALUES (?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), sessionId,
          session.orchestrator_project_id, next, 'ORCHESTRATOR_CHECKPOINT', profileId, target.dest?.profile_id ?? null,
          wakeAtUtc, JSON.stringify({ activeWorkerIds, pendingSteeringIds, contextCursor }), iso());
        db.prepare('UPDATE sessions SET orchestrator_generation=?, supervisor_state=?, active_profile_id=?, hibernate_until_utc=?, subagent_spawn_locked=? WHERE session_id=?')
          .run(next, target.dest ? 'ACTIVE' : 'HIBERNATED_WAITING_RESET', target.dest?.profile_id ?? null, wakeAtUtc,
            Number(!target.dest), sessionId);
      });
    } catch (error) {
      if (target.hold) release(target.hold);
      throw error;
    }
    reconcileClaims(sessionId, session.orchestrator_project_id, target.dest?.physical_dir_key);
    const next = read.get(sessionId);
    armWake(next);
    return report(next);
  }

  async function wakeOrchestrator({ sessionId, orchestratorGeneration }) {
    const session = assertAtGeneration(sessionId, orchestratorGeneration);
    if (session.supervisor_state !== 'HIBERNATED_WAITING_RESET') return status({ sessionId });
    const previous = checkpoint.get(sessionId);
    const original = profile.get(previous?.from_profile_id ?? '', session.orchestrator_project_id);
    if (!original) throw fsError('ERR_PROFILE_NOT_FOUND');
    const target = await evaluatePool(session, original, { wake: true });
    try {
      withImmediateTransaction(db, () => {
        const fenced = fenceOrchestrator(db, sessionId, orchestratorGeneration);
        if (fenced.supervisor_state !== 'HIBERNATED_WAITING_RESET') throw fsError('ERR_ORCHESTRATOR_ALREADY_ACTIVE');
        const next = orchestratorGeneration + Number(Boolean(target.dest));
        if (!Number.isSafeInteger(next)) throw fsError('ERR_INVALID_ORCHESTRATOR_GENERATION');
        db.prepare('UPDATE sessions SET orchestrator_generation=?, supervisor_state=?, active_profile_id=?, hibernate_until_utc=?, subagent_spawn_locked=? WHERE session_id=?')
          .run(next, target.dest ? 'ACTIVE' : session.supervisor_state, target.dest?.profile_id ?? null,
            target.dest ? null : target.wakeAtUtc, Number(!target.dest), sessionId);
      });
    } catch (error) {
      if (target.hold) release(target.hold);
      throw error;
    }
    reconcileClaims(sessionId, session.orchestrator_project_id, target.dest?.physical_dir_key);
    const next = read.get(sessionId);
    armWake(next);
    return report(next);
  }

  function scheduleOperation(operation, args) {
    if (closed) return Promise.reject(fsError('ERR_ORCHESTRATOR_CLOSING'));
    const promise = operation(args);
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }
  const transitions = new Map();
  function transition(operation, args) {
    const key = args.sessionId;
    const running = transitions.get(key);
    if (running) return running.then(() => transition(operation, args), () => transition(operation, args));
    const promise = scheduleOperation(operation, args);
    transitions.set(key, promise);
    promise.then(() => transitions.delete(key), () => transitions.delete(key));
    return promise;
  }
  const handleQuota429 = (args) => transition(transition429, args);
  const resume = (args) => transition(wakeOrchestrator, args);

  for (const session of db.prepare("SELECT * FROM sessions WHERE supervisor_state<>'IDLE'").all()) {
    if (session.supervisor_state === 'HIBERNATED_WAITING_RESET') armWake(session);
    else {
      try { restoreActiveLease(session, profile.get(session.active_profile_id, session.orchestrator_project_id)); }
      catch (error) {
        if (read.get(session.session_id)?.supervisor_state === 'ACTIVE') throw error;
      }
    }
  }

  return {
    start, applyUsage, handleQuota429, resume, status, waitForIdle: () => Promise.allSettled([...pending]),
    revokeSession({ sessionId, projectId }) {
      cancelWake(sessionId);
      if (projectId) reconcileClaims(sessionId, projectId, null);
    },
    close() {
      closed = true;
      for (const sessionId of timers.keys()) cancelWake(sessionId);
    },
  };
}
