/**
 * Core lưu hướng dẫn Owner gửi giữa lượt và xác định khi nào Orchestrator được nhận hướng dẫn tiếp theo.
 * Hướng dẫn xung đột phải có quyết định của Owner và đợi Worker liên quan kết thúc.
 */
import fileSystem from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fenceOrchestrator, withImmediateTransaction } from '../models/harness_database.mjs';
import { createFileSystemError, isSafeId, sha256 } from './safe_file_system_operation.mjs';
import { hashProjectRoot } from './workspace_isolation.mjs';

/** Truyền chốt chờ Owner dọc cạnh phụ thuộc. Các lane nằm ngoài đường đi vẫn được chạy. */
export function evaluateLaneOwnerBlock({ laneId, blockedLaneIds = [], dependencyEdges = [] } = {}) {
  const blocked = new Set(blockedLaneIds);
  const pending = [laneId];
  const visited = new Set();
  // Đi từ consumer ngược về producer, mỗi lane chỉ xét một lần kể cả khi dữ liệu có chu trình.
  while (pending.length > 0) {
    const currentLane = pending.pop();
    if (visited.has(currentLane)) continue;
    visited.add(currentLane);
    if (blocked.has(currentLane)) {
      return { allowed: false, status: 'BLOCKED_AWAITING_OWNER', blockedByLaneId: currentLane };
    }
    pending.push(...dependencyEdges.filter((edge) =>
      (edge.consumerLaneId ?? edge.consumer_lane_id ?? edge.from) === currentLane)
      .map((edge) => edge.producerLaneId ?? edge.producer_lane_id ?? edge.to).filter(Boolean));
  }
  return { allowed: true, status: 'READY' };
}

/** Đọc các quyết định chờ và cạnh liên quan theo project trước khi giao lane. */
export function readLaneOwnerBlock(database, projectId, laneId) {
  const hasEdges = database.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'lane_dependency_edges'").get();
  const dependencyEdges = hasEdges ? database.prepare(`
    SELECT consumer_lane_id, producer_lane_id FROM lane_dependency_edges
    WHERE project_id = ? AND status IN ('WAITING', 'SATISFIED')
  `).all(projectId) : [];
  const blockedLaneIds = database.prepare(`
    SELECT lane_ids_json FROM steering_events WHERE kind = 'SCOPE_CONFLICT' AND state = 'AWAITING_OWNER'
  `).all().flatMap((row) => JSON.parse(row.lane_ids_json));
  return evaluateLaneOwnerBlock({ laneId, blockedLaneIds, dependencyEdges });
}

const kinds = ['CHAT', 'STATUS', 'NEXT_STEP', 'SCOPE_CONFLICT'];
const actions = Object.freeze([
  Object.freeze({ decision: 'STOP_AND_APPLY', label: 'Dừng worker & áp hướng mới' }),
  Object.freeze({ decision: 'FINISH_THEN_PATCH', label: 'Để chạy xong rồi vá' }),
]);
const active = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);
/** Đổi hàng steering trong DB thành dữ liệu sự kiện; thêm lựa chọn Owner khi cần duyệt. */
const view = (row) => ({
  steeringId: row.steering_id, taskId: row.task_id, generation: row.generation, requestId: row.request_id,
  kind: row.kind, state: row.state, laneIds: JSON.parse(row.lane_ids_json), workerIds: JSON.parse(row.worker_ids_json),
  decision: row.decision, createdAtUtc: row.created_at_utc, updatedAtUtc: row.updated_at_utc,
  ...(row.state === 'AWAITING_OWNER' && {
    warning: 'Hướng mới xung đột với worker đang chạy.',
    actions,
  }),
});

/** Tạo các hàm gửi, duyệt và lấy chỉ đạo theo dự án, phiên và đời điều phối đang có quyền ghi. */
export function createSteeringRouter({ db, workers, now = Date.now, publish = () => {} }) {
  /** Lấy thời điểm theo đồng hồ router và lưu dưới dạng UTC. */
  const iso = () => new Date(now()).toISOString();
  /** Đọc các hướng dẫn của task theo đúng thứ tự đã ghi vào DB. */
  const rows = (taskId) => db.prepare('SELECT * FROM steering_events WHERE task_id = ? ORDER BY rowid').all(taskId);
  const read = db.prepare('SELECT * FROM steering_events WHERE steering_id = ?');
  const task = db.prepare('SELECT project_context_json FROM tasks WHERE task_id = ?');

  /** Trả chốt chờ Owner hiện hành cho một lane trong đúng project. */
  function getLaneOwnerBlock({ projectId, taskId, laneId }) {
    requireTask(projectId, taskId);
    return readLaneOwnerBlock(db, projectId, laneId);
  }

  /** Xác nhận đường dẫn gốc của task thuộc đúng dự án đang mở. */
  function requireTask(projectId, taskId) {
    const row = task.get(taskId);
    if (!row) throw createFileSystemError('ERR_TASK_NOT_FOUND');
    let owner;
    try {
      const storedProject = JSON.parse(row.project_context_json).projectPath;
      owner = hashProjectRoot(fileSystem.realpathSync.native(storedProject));
    } catch {
      throw createFileSystemError('ERR_PROJECT_MISMATCH');
    }
    if (!projectId || projectId !== owner) throw createFileSystemError('ERR_PROJECT_MISMATCH');
  }

  /**
   * Cập nhật READY khi Worker liên quan đã dừng và giữ NEXT_STEP theo thứ tự Owner gửi.
   * @param taskId Task sở hữu các hướng dẫn.
   * @param activeWorkers Worker đang chạy trong dự án.
   * @returns Danh sách hướng dẫn sau khi cập nhật trạng thái.
   */
  function refresh(taskId, activeWorkers) {
    const activeIds = new Set(activeWorkers.map((run) => run.runId));
    let earlierNextStep = false;
    const result = [];
    // Xét theo thứ tự lưu; chuyển sang READY khi worker đã xong và PENDING không bị NEXT_STEP chưa dùng chặn.
    for (const row of rows(taskId)) {
      const hasUnfinishedWorker = JSON.parse(row.worker_ids_json).some((id) => activeIds.has(id));
      const mayAdvance = row.state === 'WAITING_WORKERS' || (row.state === 'PENDING' && !earlierNextStep);
      if (!hasUnfinishedWorker && mayAdvance) {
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

  /**
   * Kiểm tra và lưu chỉ đạo Owner, hoặc trả dữ liệu chat/status mà không tạo sự kiện mới.
   * @param sessionId Phiên Owner đang gửi chỉ đạo.
   * @param orchestratorGeneration Đời Orchestrator được phép nhận chỉ đạo.
   * @param requestId ID chống xử lý trùng của request.
   * @param taskId Task nhận chỉ đạo.
   * @param [kind='CHAT'] Loại CHAT, STATUS, NEXT_STEP hoặc SCOPE_CONFLICT.
   * @param [laneIds=[]] Các lane chịu ảnh hưởng.
   * @param body Nội dung Owner gửi.
   * @returns Dữ liệu chỉ đạo và Worker liên quan; chỉ đạo mới cũng được phát tới dự án.
   * @throws Lỗi nếu phiên, phạm vi lane hoặc nội dung gửi lại không hợp lệ.
   */
  function routeSteering({ sessionId, orchestratorGeneration, requestId, taskId, kind = 'CHAT', laneIds = [], body }) {
    if (![sessionId, taskId, requestId].every(isSafeId) || !kinds.includes(kind) || typeof body !== 'string' ||
      !Array.isArray(laneIds) || !laneIds.every(isSafeId) || new Set(laneIds).size !== laneIds.length) {
      throw createFileSystemError(kind === 'SCOPE_CONFLICT' ? 'ERR_INVALID_STEERING_SCOPE' : 'ERR_INVALID_STEERING_PAYLOAD');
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
        // Gửi lại cùng requestId chỉ đọc kết quả cũ nếu nội dung và phạm vi giống nhau.
        if (existing.request_sha256 !== requestHash) throw createFileSystemError('ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        refresh(taskId, activeWorkers);
        return view(read.get(existing.steering_id));
      }
      if (kind === 'SCOPE_CONFLICT' && (!orderedLanes.length ||
        orderedLanes.some((laneId) => !activeWorkers.some((run) => run.laneId === laneId)))) {
        throw createFileSystemError('ERR_INVALID_STEERING_SCOPE');
      }
      if (kind === 'NEXT_STEP' && orderedLanes.some((laneId) =>
        !db.prepare('SELECT 1 FROM lanes WHERE lane_id = ? AND task_id = ?').get(laneId, taskId))) {
        throw createFileSystemError('ERR_INVALID_STEERING_SCOPE');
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

  /**
   * Ghi quyết định Owner cho xung đột rồi yêu cầu dừng Worker nếu chọn STOP_AND_APPLY.
   * @param sessionId Phiên Owner đang duyệt.
   * @param orchestratorGeneration Đời Orchestrator được phép ghi.
   * @param steeringId Chỉ đạo đang chờ quyết định.
   * @param decision STOP_AND_APPLY hoặc FINISH_THEN_PATCH.
   * @returns Chỉ đạo sau cập nhật, kèm trạng thái yêu cầu dừng nếu có.
   * @throws Lỗi nếu chỉ đạo không tồn tại, đã được quyết định khác hoặc không hợp lệ.
   */
  function resolveSteering({ sessionId, orchestratorGeneration, steeringId, decision }) {
    if (!isSafeId(steeringId) || !actions.some((item) => item.decision === decision)) throw createFileSystemError('ERR_INVALID_STEERING_PAYLOAD');
    const { projectId, row, stop } = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const row = read.get(steeringId);
      if (!row) throw createFileSystemError('ERR_STEERING_NOT_FOUND');
      const projectId = session.orchestrator_project_id;
      requireTask(projectId, row.task_id);
      if (row.decision && row.decision !== decision) throw createFileSystemError('ERR_STEERING_ALREADY_RESOLVED');
      const changed = db.prepare("UPDATE steering_events SET decision = ?, state = 'WAITING_WORKERS', updated_at_utc = ? WHERE steering_id = ? AND state = 'AWAITING_OWNER' AND decision IS NULL")
        .run(decision, iso(), steeringId).changes;
      if (!changed && !row.decision) throw createFileSystemError('ERR_INVALID_STEERING_PAYLOAD');
      return { projectId, row, stop: changed && decision === 'STOP_AND_APPLY' };
    });
    let workerActions = [];
    if (stop) {
      // Yêu cầu dừng bên ngoài giao dịch, sau khi lựa chọn của Owner đã được ghi.
      const runIds = JSON.parse(row.worker_ids_json);
      workerActions = runIds.map((runId) => ({ runId, ...workers.requestSoftStop({ runId }) }));
    }
    const activeWorkers = workers.listWorkers({ projectId }).filter((run) => run.taskId === row.task_id && active.has(run.state));
    const steering = refresh(row.task_id, activeWorkers).find((event) => event.steeringId === steeringId);
    const data = { ...steering, ...(stop && { workerActions }) };
    publish({ projectId, type: 'steering-resolved', data });
    return data;
  }

  /**
   * Liệt kê chỉ đạo của dự án, làm mới trạng thái và có thể giới hạn vào một task.
   * @param projectId ID dự án đang xem.
   * @param [taskId] Chỉ đọc task này nếu được truyền vào.
   * @returns Các chỉ đạo mà task thuộc đúng dự án.
   */
  function listSteering({ projectId, taskId } = {}) {
    const live = workers.listWorkers({ projectId }).filter((run) => active.has(run.state));
    const ids = taskId ? [taskId] : db.prepare('SELECT DISTINCT task_id FROM steering_events ORDER BY task_id').all().map((row) => row.task_id);
    return ids.flatMap((id) => {
      try { requireTask(projectId, id); }
      catch { return []; }
      return refresh(id, live);
    });
  }

  /**
   * Đánh dấu một chỉ đạo READY là CONSUMED nếu phiên và đời Orchestrator vẫn có quyền nhận.
   * @param sessionId Phiên Owner đang lấy chỉ đạo.
   * @param orchestratorGeneration Đời Orchestrator hiện hành.
   * @param steeringId Chỉ đạo cần nhận.
   * @returns Chỉ đạo kèm nội dung. Trả null nếu phiên chưa ACTIVE, chỉ đạo thuộc phiên khác, thuộc đời sau hoặc chưa READY.
   * @throws ERR_STEERING_NOT_FOUND khi thiếu chỉ đạo. Phiên Owner hoặc đời điều phối sai cũng bị từ chối.
   */
  function consumeReady({ sessionId, orchestratorGeneration, steeringId }) {
    const row = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      if (session.supervisor_state !== 'ACTIVE') return null;
      const found = read.get(steeringId);
      if (!found) throw createFileSystemError('ERR_STEERING_NOT_FOUND');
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

  /**
   * Đọc các chỉ đạo đang ở trạng thái READY của phiên Owner hiện hành mà không đổi trạng thái sang CONSUMED.
   * @param sessionId Phiên Owner đang xem trạng thái.
   * @param orchestratorGeneration Đời Orchestrator hiện hành.
   * @param projectId Dự án gắn với phiên.
   * @returns Danh sách chỉ đạo READY kèm nội dung.
   */
  function peekReady({ sessionId, orchestratorGeneration, projectId }) {
    const session = db.prepare("SELECT 1 FROM sessions WHERE session_id=? AND orchestrator_generation=? AND orchestrator_project_id=? AND role='OWNER' AND supervisor_state='ACTIVE'")
      .get(sessionId, orchestratorGeneration, projectId);
    if (!session) return [];
    return listSteering({ projectId })
      .filter(({ steeringId, state, generation }) =>
        state === 'READY' && generation <= orchestratorGeneration && read.get(steeringId)?.session_id === sessionId)
      .map(({ steeringId }) => {
        const storedRow = read.get(steeringId);
        return storedRow ? { ...view(storedRow), body: storedRow.body } : null;
      })
      .filter(Boolean);
  }

  /**
   * Lấy và đánh dấu đã nhận các chỉ đạo READY của phiên Owner hiện hành.
   * @param sessionId Phiên Owner đang nhận chỉ đạo.
   * @param orchestratorGeneration Đời Orchestrator hiện hành.
   * @param projectId Dự án gắn với phiên.
   * @returns Các chỉ đạo đã được chuyển sang CONSUMED.
   */
  function takeReady({ sessionId, orchestratorGeneration, projectId }) {
    const session = db.prepare("SELECT 1 FROM sessions WHERE session_id=? AND orchestrator_generation=? AND orchestrator_project_id=? AND role='OWNER' AND supervisor_state='ACTIVE'")
      .get(sessionId, orchestratorGeneration, projectId);
    if (!session) return [];
    return listSteering({ projectId }).filter(({ steeringId, state, generation }) =>
      state === 'READY' && generation <= orchestratorGeneration && read.get(steeringId)?.session_id === sessionId)
      .map(({ steeringId }) => consumeReady({ sessionId, orchestratorGeneration, steeringId })).filter(Boolean);
  }

  return { routeSteering, resolveSteering, listSteering, consumeReady, peekReady, takeReady, getLaneOwnerBlock };
}
