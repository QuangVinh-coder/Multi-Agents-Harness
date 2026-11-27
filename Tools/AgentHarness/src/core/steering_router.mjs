import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fenceOrchestrator, withImmediateTransaction } from '../db/harness_db.mjs';
import { fsError, isSafeId, sha256 } from './fs_safe.mjs';
import { hashProjectRoot } from './workspace_isolation_a31.mjs';

const kinds = ['CHAT', 'STATUS', 'NEXT_STEP', 'SCOPE_CONFLICT'];
const actions = Object.freeze([
  Object.freeze({ decision: 'STOP_AND_APPLY', label: 'Dừng worker & áp hướng mới' }),
  Object.freeze({ decision: 'FINISH_THEN_PATCH', label: 'Để chạy xong rồi vá' }),
]);
const active = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);
const view = (row) => ({
  steeringId: row.steering_id, taskId: row.task_id, generation: row.generation, requestId: row.request_id,
  kind: row.kind, state: row.state, laneIds: JSON.parse(row.lane_ids_json), workerIds: JSON.parse(row.worker_ids_json),
  decision: row.decision, createdAtUtc: row.created_at_utc, updatedAtUtc: row.updated_at_utc,
  ...(row.state === 'AWAITING_OWNER' && {
    warning: 'Hướng mới xung đột với worker đang chạy.',
    actions,
  }),
});

export function createSteeringRouter({ db, workers, now = Date.now, publish = () => {} }) {
  const iso = () => new Date(now()).toISOString();
  const rows = (taskId) => db.prepare('SELECT * FROM steering_events WHERE task_id = ? ORDER BY rowid').all(taskId);
  const read = db.prepare('SELECT * FROM steering_events WHERE steering_id = ?');
  const task = db.prepare('SELECT project_context_json FROM tasks WHERE task_id = ?');

  function requireTask(projectId, taskId) {
    const row = task.get(taskId);
    if (!row) throw fsError('ERR_TASK_NOT_FOUND');
    let owner;
    try { owner = hashProjectRoot(fs.realpathSync.native(JSON.parse(row.project_context_json).projectPath)); } catch {}
    if (!projectId || projectId !== owner) throw fsError('ERR_PROJECT_MISMATCH');
  }

  function refresh(taskId, activeWorkers) {
    const activeIds = new Set(activeWorkers.map((run) => run.runId));
    let earlierNextStep = false;
    const result = [];
    for (const row of rows(taskId)) {
      const unfinished = JSON.parse(row.worker_ids_json).some((id) => activeIds.has(id));
      if (!unfinished && (row.state === 'WAITING_WORKERS' || row.state === 'PENDING' && !earlierNextStep)) {
        if (db.prepare("UPDATE steering_events SET state = 'READY', updated_at_utc = ? WHERE steering_id = ? AND state = ?")
          .run(iso(), row.steering_id, row.state).changes) {
          row.state = 'READY';
          row.updated_at_utc = iso();
        }
      }
      if (row.kind === 'NEXT_STEP' && row.state !== 'CONSUMED') earlierNextStep = true;
      result.push(view(row));
    }
    return result;
  }

  function routeSteering({ sessionId, orchestratorGeneration, requestId, taskId, kind = 'CHAT', laneIds = [], body }) {
    if (![sessionId, taskId, requestId].every(isSafeId) || !kinds.includes(kind) || typeof body !== 'string' ||
      !Array.isArray(laneIds) || !laneIds.every(isSafeId) || new Set(laneIds).size !== laneIds.length) {
      throw fsError(kind === 'SCOPE_CONFLICT' ? 'ERR_INVALID_STEERING_SCOPE' : 'ERR_INVALID_STEERING_PAYLOAD');
    }
    const routed = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const projectId = session.orchestrator_project_id;
      requireTask(projectId, taskId);
      const runList = workers.listWorkers({ projectId }).filter((run) => run.taskId === taskId);
      const activeWorkers = runList.filter((run) => active.has(run.state));
      if (kind === 'CHAT' || kind === 'STATUS') {
        return { kind, taskId, workers: runList, steering: refresh(taskId, activeWorkers) };
      }
      const orderedLanes = [...laneIds].sort();
      const requestHash = sha256(JSON.stringify([orchestratorGeneration, taskId, kind, orderedLanes, body]));
      const existing = db.prepare('SELECT * FROM steering_events WHERE session_id = ? AND request_id = ?').get(sessionId, requestId);
      if (existing) {
        if (existing.request_sha256 !== requestHash) throw fsError('ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        refresh(taskId, activeWorkers);
        return view(read.get(existing.steering_id));
      }
      if (kind === 'SCOPE_CONFLICT' && (!orderedLanes.length ||
        orderedLanes.some((laneId) => !activeWorkers.some((run) => run.laneId === laneId)))) {
        throw fsError('ERR_INVALID_STEERING_SCOPE');
      }
      if (kind === 'NEXT_STEP' && orderedLanes.some((laneId) =>
        !db.prepare('SELECT 1 FROM lanes WHERE lane_id = ? AND task_id = ?').get(laneId, taskId))) {
        throw fsError('ERR_INVALID_STEERING_SCOPE');
      }
      const workerIds = activeWorkers.filter((run) => kind === 'NEXT_STEP' || orderedLanes.includes(run.laneId)).map((run) => run.runId);
      const id = randomUUID();
      const time = iso();
      db.prepare('INSERT INTO steering_events VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)').run(
        id, sessionId, taskId, requestId, requestHash, orchestratorGeneration, kind,
        kind === 'SCOPE_CONFLICT' ? 'AWAITING_OWNER' : 'PENDING', JSON.stringify(orderedLanes),
        JSON.stringify(workerIds), body, time, time);
      return { ...view(read.get(id)), projectId };
    });
    if (!routed.projectId) return routed;
    const { projectId, ...data } = routed;
    publish({ projectId, type: 'steering-routed', data });
    return data;
  }

  function resolveSteering({ sessionId, orchestratorGeneration, steeringId, decision }) {
    if (!isSafeId(steeringId) || !actions.some((item) => item.decision === decision)) throw fsError('ERR_INVALID_STEERING_PAYLOAD');
    const { projectId, row, stop } = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const row = read.get(steeringId);
      if (!row) throw fsError('ERR_STEERING_NOT_FOUND');
      const projectId = session.orchestrator_project_id;
      requireTask(projectId, row.task_id);
      if (row.decision && row.decision !== decision) throw fsError('ERR_STEERING_ALREADY_RESOLVED');
      const changed = db.prepare("UPDATE steering_events SET decision = ?, state = 'WAITING_WORKERS', updated_at_utc = ? WHERE steering_id = ? AND state = 'AWAITING_OWNER' AND decision IS NULL")
        .run(decision, iso(), steeringId).changes;
      if (!changed && !row.decision) throw fsError('ERR_INVALID_STEERING_PAYLOAD');
      return { projectId, row, stop: changed && decision === 'STOP_AND_APPLY' };
    });
    const workerActions = stop ? JSON.parse(row.worker_ids_json).map((runId) => ({ runId, ...workers.requestSoftStop({ runId }) })) : [];
    const activeWorkers = workers.listWorkers({ projectId }).filter((run) => run.taskId === row.task_id && active.has(run.state));
    const steering = refresh(row.task_id, activeWorkers).find((event) => event.steeringId === steeringId);
    const data = { ...steering, ...(stop && { workerActions }) };
    publish({ projectId, type: 'steering-resolved', data });
    return data;
  }

  function listSteering({ projectId, taskId } = {}) {
    const live = workers.listWorkers({ projectId }).filter((run) => active.has(run.state));
    const ids = taskId ? [taskId] : db.prepare('SELECT DISTINCT task_id FROM steering_events ORDER BY task_id').all().map((row) => row.task_id);
    return ids.flatMap((id) => {
      try { requireTask(projectId, id); }
      catch { return []; }
      return refresh(id, live);
    });
  }

  function consumeReady({ sessionId, orchestratorGeneration, steeringId }) {
    const row = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      if (session.supervisor_state !== 'ACTIVE') return null;
      const found = read.get(steeringId);
      if (!found) throw fsError('ERR_STEERING_NOT_FOUND');
      if (found.session_id !== sessionId || found.generation > orchestratorGeneration) return null;
      requireTask(session.orchestrator_project_id, found.task_id);
      const live = workers.listWorkers({ projectId: session.orchestrator_project_id }).filter((run) => active.has(run.state));
      refresh(found.task_id, live);
      const changed = db.prepare("UPDATE steering_events SET state = 'CONSUMED', updated_at_utc = ? WHERE steering_id = ? AND session_id = ? AND generation <= ? AND state = 'READY'")
        .run(iso(), steeringId, sessionId, orchestratorGeneration).changes;
      return changed ? read.get(steeringId) : null;
    });
    return row && { ...view(row), body: row.body };
  }

  function takeReady({ sessionId, orchestratorGeneration, projectId }) {
    const session = db.prepare("SELECT 1 FROM sessions WHERE session_id=? AND orchestrator_generation=? AND orchestrator_project_id=? AND role='OWNER' AND supervisor_state='ACTIVE'")
      .get(sessionId, orchestratorGeneration, projectId);
    if (!session) return [];
    return listSteering({ projectId }).filter(({ steeringId, state, generation }) =>
      state === 'READY' && generation <= orchestratorGeneration && read.get(steeringId)?.session_id === sessionId)
      .map(({ steeringId }) => consumeReady({ sessionId, orchestratorGeneration, steeringId })).filter(Boolean);
  }

  return { routeSteering, resolveSteering, listSteering, consumeReady, takeReady };
}
