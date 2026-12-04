/** So sánh checkpoint với Context Manifest hiện hành trước khi cấp quyền tiếp tục. */
export function verifyResumeContextFreshness(savedContext = {}, currentContext = {}) {
  const staleFields = ['contextDigest', 'businessGraphSha256'].filter((field) =>
    (savedContext?.[field] != null || currentContext?.[field] != null) &&
    (!savedContext?.[field] || savedContext[field] !== currentContext?.[field]));
  return staleFields.length > 0
    ? { allowed: false, status: 'CONTEXT_STALE', reasonCode: 'CONTEXT_STALE', staleFields, reloadContextManifest: true }
    : { allowed: true, status: 'CURRENT' };
}

/**
 * Quản lý thẩm quyền phiên điều phối (`session_authority_leases`) và quyền sở hữu tác vụ
 * (`task_ownership_leases`) trong SQLite (POL-07 / N10 / BR-003..006).
 * Bảo đảm mỗi phiên chỉ có tối đa 1 Orchestrator đang giữ quyền ghi và không chuyển giao tác vụ
 * sang phiên B khi tiến trình writer vật lý của phiên A chưa được xác minh đã dừng hẳn.
 */
import { createFileSystemError, isSafeId } from './safe_file_system_operation.mjs';
import { withImmediateTransaction } from '../models/harness_database.mjs';
import { inspectProcessIdentity } from './profile_broker.mjs';

const DEFAULT_AUTHORITY_LEASE_TTL_MILLISECONDS = 45_000;

/** Xác minh PID có khớp tiến trình đang sống hay đã thoát thật sự. */
function evaluateWriterProcessStatus(processIdentifier, processStartMilliseconds, inspectProcess) {
  if (!Number.isSafeInteger(processIdentifier) || processIdentifier <= 0) return 'DEAD';
  const inspected = inspectProcess(processIdentifier);
  if (inspected?.status === 'DEAD') return 'DEAD';
  if (inspected?.status !== 'ALIVE') return 'UNKNOWN';
  if (Number.isSafeInteger(processStartMilliseconds) && processStartMilliseconds > 0) {
    return inspected.startTimeMs === processStartMilliseconds ? 'ALIVE' : 'DEAD';
  }
  return 'ALIVE';
}

/**
 * Tạo bộ quản lý quyền điều phối đa phiên và bàn giao sở hữu tác vụ trên SQLite.
 * @param {object} options Kết nối SQLite, đồng hồ và hàm kiểm tra tiến trình hệ điều hành.
 */
export function createSessionAuthorityManager({
  database,
  now = Date.now,
  inspectProcess = inspectProcessIdentity,
  leaseTimeToLiveMilliseconds = DEFAULT_AUTHORITY_LEASE_TTL_MILLISECONDS,
} = {}) {
  if (!database) throw createFileSystemError('ERROR_SESSION_AUTHORITY_DATABASE_REQUIRED');

  const readSessionAuthority = database.prepare('SELECT * FROM session_authority_leases WHERE session_id = ?');
  const readTaskOwnership = database.prepare('SELECT * FROM task_ownership_leases WHERE task_id = ?');

  /** Chuyển bản ghi SQLite session_authority_leases sang đối tượng trả về chuẩn. */
  function formatSessionAuthorityRow(row) {
    if (!row) return null;
    return {
      sessionId: row.session_id,
      projectId: row.project_id,
      orchestratorId: row.orchestrator_id,
      authorityGeneration: row.authority_generation,
      ownerPid: row.owner_pid,
      ownerProcessStartMs: row.owner_process_start_ms,
      heartbeatAtUtc: row.heartbeat_at_utc,
      expiresAtUtc: row.expires_at_utc,
      status: row.status,
    };
  }

  /** Chuyển bản ghi SQLite task_ownership_leases sang đối tượng trả về chuẩn. */
  function formatTaskOwnershipRow(row) {
    if (!row) return null;
    return {
      taskId: row.task_id,
      sessionId: row.session_id,
      projectId: row.project_id,
      writerLaneId: row.writer_lane_id,
      writerPid: row.writer_pid,
      writerProcessStartMs: row.writer_process_start_ms,
      leaseVersion: row.lease_version,
      status: row.status,
      updatedAtUtc: row.updated_at_utc,
    };
  }

  /**
   * Cấp hoặc gia hạn quyền Orchestrator duy nhất cho một phiên (chặn tạo 2 Orchestrator song song).
   */
  function acquireSessionAuthority({
    sessionId,
    projectId,
    orchestratorId,
    ownerPid = process.pid,
    ownerProcessStartMs = null,
  } = {}) {
    if (!isSafeId(sessionId) || !isSafeId(projectId) || !isSafeId(orchestratorId)) {
      throw createFileSystemError('ERROR_SESSION_AUTHORITY_INVALID_INPUT');
    }
    const inspectedOwner = ownerProcessStartMs
      ? { status: 'ALIVE', startTimeMs: ownerProcessStartMs }
      : inspectProcess(ownerPid);
    if (inspectedOwner?.status !== 'ALIVE' || !Number.isSafeInteger(inspectedOwner.startTimeMs)) {
      throw createFileSystemError('ERROR_PROCESS_IDENTITY_UNKNOWN');
    }

    return withImmediateTransaction(database, () => {
      const currentMilliseconds = now();
      const heartbeatAtUtc = new Date(currentMilliseconds).toISOString();
      const expiresAtUtc = new Date(currentMilliseconds + leaseTimeToLiveMilliseconds).toISOString();
      const existing = readSessionAuthority.get(sessionId);

      if (!existing) {
        database.prepare(`
          INSERT INTO session_authority_leases
            (session_id, project_id, orchestrator_id, authority_generation, owner_pid, owner_process_start_ms, heartbeat_at_utc, expires_at_utc, status)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, 'ACTIVE')
        `).run(sessionId, projectId, orchestratorId, ownerPid, inspectedOwner.startTimeMs, heartbeatAtUtc, expiresAtUtc);
        return formatSessionAuthorityRow(readSessionAuthority.get(sessionId));
      }

      const sameAuthorityHolder =
        existing.status === 'ACTIVE' &&
        existing.orchestrator_id === orchestratorId &&
        existing.owner_pid === ownerPid &&
        existing.owner_process_start_ms === inspectedOwner.startTimeMs;
      if (sameAuthorityHolder) {
        database.prepare(`
          UPDATE session_authority_leases
          SET project_id = ?, heartbeat_at_utc = ?, expires_at_utc = ?, status = 'ACTIVE'
          WHERE session_id = ? AND authority_generation = ?
        `).run(projectId, heartbeatAtUtc, expiresAtUtc, sessionId, existing.authority_generation);
        return formatSessionAuthorityRow(readSessionAuthority.get(sessionId));
      }

      if (existing.status === 'ACTIVE') {
        const holderProcessState = evaluateWriterProcessStatus(
          existing.owner_pid,
          existing.owner_process_start_ms,
          inspectProcess,
        );
        const notExpired = Date.parse(existing.expires_at_utc) > currentMilliseconds;
        if (holderProcessState === 'UNKNOWN') {
          throw createFileSystemError('ERROR_PROCESS_IDENTITY_UNKNOWN');
        }
        if (holderProcessState === 'ALIVE' && notExpired) {
          throw createFileSystemError('ERROR_DUPLICATE_ORCHESTRATOR_AUTHORITY_BLOCKED', {
            sessionId,
            activeOrchestratorId: existing.orchestrator_id,
            authorityGeneration: existing.authority_generation,
          });
        }
      }

      const nextGeneration = existing.authority_generation + 1;
      database.prepare(`
        UPDATE session_authority_leases
        SET project_id = ?, orchestrator_id = ?, authority_generation = ?, owner_pid = ?,
            owner_process_start_ms = ?, heartbeat_at_utc = ?, expires_at_utc = ?, status = 'ACTIVE'
        WHERE session_id = ? AND authority_generation = ?
      `).run(
        projectId,
        orchestratorId,
        nextGeneration,
        ownerPid,
        inspectedOwner.startTimeMs,
        heartbeatAtUtc,
        expiresAtUtc,
        sessionId,
        existing.authority_generation,
      );
      return formatSessionAuthorityRow(readSessionAuthority.get(sessionId));
    });
  }

  /** Giải phóng quyền điều phối của một phiên đúng chủ sở hữu và generation. */
  function releaseSessionAuthority({ sessionId, orchestratorId, authorityGeneration } = {}) {
    if (!isSafeId(sessionId) || !isSafeId(orchestratorId)) {
      throw createFileSystemError('ERROR_SESSION_AUTHORITY_INVALID_INPUT');
    }
    return withImmediateTransaction(database, () => {
      const existing = readSessionAuthority.get(sessionId);
      if (!existing) return { released: false, sessionId };
      if (existing.orchestrator_id !== orchestratorId ||
        (authorityGeneration !== undefined && existing.authority_generation !== authorityGeneration)) {
        throw createFileSystemError('ERROR_SESSION_AUTHORITY_STALE');
      }
      database.prepare(`
        UPDATE session_authority_leases
        SET status = 'RELEASED', heartbeat_at_utc = ?
        WHERE session_id = ? AND authority_generation = ?
      `).run(new Date(now()).toISOString(), sessionId, existing.authority_generation);
      return { released: true, sessionId, authorityGeneration: existing.authority_generation };
    });
  }

  /** Đăng ký hoặc cập nhật quyền sở hữu vật lý (writer) cho một task. */
  function acquireTaskOwnership({
    taskId,
    sessionId,
    projectId,
    writerLaneId = null,
    writerPid = null,
    writerProcessStartMs = null,
  } = {}) {
    if (!isSafeId(taskId) || !isSafeId(sessionId) || !isSafeId(projectId)) {
      throw createFileSystemError('ERROR_TASK_OWNERSHIP_INVALID_INPUT');
    }
    return withImmediateTransaction(database, () => {
      const timestampUtc = new Date(now()).toISOString();
      const existing = readTaskOwnership.get(taskId);
      if (!existing) {
        database.prepare(`
          INSERT INTO task_ownership_leases
            (task_id, session_id, project_id, writer_lane_id, writer_pid, writer_process_start_ms, lease_version, status, updated_at_utc)
          VALUES (?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?)
        `).run(taskId, sessionId, projectId, writerLaneId, writerPid, writerProcessStartMs, timestampUtc);
        return formatTaskOwnershipRow(readTaskOwnership.get(taskId));
      }
      if (existing.session_id === sessionId && existing.status === 'ACTIVE') {
        database.prepare(`
          UPDATE task_ownership_leases
          SET writer_lane_id = ?, writer_pid = ?, writer_process_start_ms = ?, updated_at_utc = ?
          WHERE task_id = ? AND lease_version = ?
        `).run(writerLaneId, writerPid, writerProcessStartMs, timestampUtc, taskId, existing.lease_version);
        return formatTaskOwnershipRow(readTaskOwnership.get(taskId));
      }
      if (existing.status === 'ACTIVE') {
        const writerState = evaluateWriterProcessStatus(
          existing.writer_pid,
          existing.writer_process_start_ms,
          inspectProcess,
        );
        if (writerState !== 'DEAD') {
          throw createFileSystemError('ERROR_TASK_WRITER_STILL_ACTIVE', {
            taskId,
            activeSessionId: existing.session_id,
            writerPid: existing.writer_pid,
            writerState,
          });
        }
      }
      const nextVersion = existing.lease_version + 1;
      database.prepare(`
        UPDATE task_ownership_leases
        SET session_id = ?, project_id = ?, writer_lane_id = ?, writer_pid = ?, writer_process_start_ms = ?,
            lease_version = ?, status = 'ACTIVE', updated_at_utc = ?
        WHERE task_id = ? AND lease_version = ?
      `).run(
        sessionId,
        projectId,
        writerLaneId,
        writerPid,
        writerProcessStartMs,
        nextVersion,
        timestampUtc,
        taskId,
        existing.lease_version,
      );
      return formatTaskOwnershipRow(readTaskOwnership.get(taskId));
    });
  }

  /**
   * Chuyển giao quyền sở hữu tác vụ từ Phiên A sang Phiên B (POL-07 / N10).
   * Bắt buộc xác minh tiến trình writer vật lý của Phiên A đã dừng hẳn (DEAD) trước khi chuyển giao,
   * đồng thời tuyệt đối không xóa hay đặt lại bộ đếm remediation_attempt_records.
   */
  function transferTaskOwnership({
    taskId,
    fromSessionId,
    toSessionId,
    projectId,
    expectedLeaseVersion = null,
    targetWriterLaneId = null,
  } = {}) {
    if (!isSafeId(taskId) || !isSafeId(fromSessionId) || !isSafeId(toSessionId) || !isSafeId(projectId)) {
      throw createFileSystemError('ERROR_TASK_OWNERSHIP_INVALID_INPUT');
    }
    if (fromSessionId === toSessionId) {
      throw createFileSystemError('ERROR_TASK_HANDOFF_SAME_SESSION');
    }
    return withImmediateTransaction(database, () => {
      const existing = readTaskOwnership.get(taskId);
      if (!existing || existing.session_id !== fromSessionId) {
        throw createFileSystemError('ERROR_TASK_OWNERSHIP_NOT_HELD_BY_SOURCE_SESSION');
      }
      if (expectedLeaseVersion !== null && existing.lease_version !== expectedLeaseVersion) {
        throw createFileSystemError('ERROR_TASK_OWNERSHIP_VERSION_STALE');
      }
      const writerState = evaluateWriterProcessStatus(
        existing.writer_pid,
        existing.writer_process_start_ms,
        inspectProcess,
      );
      if (writerState !== 'DEAD') {
        throw createFileSystemError('ERROR_PHYSICAL_WRITER_STOP_REQUIRED_BEFORE_HANDOFF', {
          taskId,
          fromSessionId,
          writerPid: existing.writer_pid,
          writerState,
        });
      }
      const timestampUtc = new Date(now()).toISOString();
      const nextVersion = existing.lease_version + 1;
      database.prepare(`
        UPDATE task_ownership_leases
        SET session_id = ?, project_id = ?, writer_lane_id = ?, writer_pid = NULL,
            writer_process_start_ms = NULL, lease_version = ?, status = 'ACTIVE', updated_at_utc = ?
        WHERE task_id = ? AND lease_version = ?
      `).run(
        toSessionId,
        projectId,
        targetWriterLaneId,
        nextVersion,
        timestampUtc,
        taskId,
        existing.lease_version,
      );
      return formatTaskOwnershipRow(readTaskOwnership.get(taskId));
    });
  }

  /** Đọc quyền điều phối phiên hiện tại. */
  function getSessionAuthority(sessionId) {
    return formatSessionAuthorityRow(readSessionAuthority.get(sessionId));
  }

  /** Đọc quyền sở hữu tác vụ hiện tại. */
  function getTaskOwnership(taskId) {
    return formatTaskOwnershipRow(readTaskOwnership.get(taskId));
  }

  return {
    acquireSessionAuthority,
    releaseSessionAuthority,
    acquireTaskOwnership,
    transferTaskOwnership,
    getSessionAuthority,
    getTaskOwnership,
  };
}
