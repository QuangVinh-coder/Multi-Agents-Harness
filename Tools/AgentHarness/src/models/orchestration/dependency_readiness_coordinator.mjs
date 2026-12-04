/** Quản lý điều kiện tiên quyết của lane và nối intent đã được cấp với bộ mở Worker. */
import { detectWaitForGraphCycle } from '../../core/remediation_attempt_ledger.mjs';
import { createFileSystemError, isSafeId, isSha256, sha256 } from '../../core/safe_file_system_operation.mjs';
import { withImmediateTransaction } from '../harness_database.mjs';

const ACTIVE_WORKER_STATES = "'RESERVED', 'RUNNING', 'STARTING', 'START_UNKNOWN', 'STOP_UNVERIFIED'";

/** Trả payload cạnh theo tên trường dùng chung ở API. */
function dependencyEdgeView(row) {
  return {
    edgeId: row.edge_id, laneId: row.consumer_lane_id, producerLaneId: row.producer_lane_id,
    contractIdentifier: row.contract_identifier, contractRevision: row.required_contract_revision,
    contractDigest: row.required_contract_digest, producerRevision: row.required_producer_revision,
    status: row.status, receiptSha256: row.satisfied_receipt_sha256,
  };
}

/** Trả payload intent và request ID đã ghi để client có thể gửi lại cùng lượt. */
function resumeIntentView(row) {
  return {
    intentId: row.intent_id, laneId: row.lane_id, taskId: row.task_id, grantId: row.grant_id,
    checkpointRevision: row.checkpoint_revision, deterministicIntentRequestId: row.deterministic_request_id,
    status: row.status, claimedByRunId: row.claimed_by_run_id,
  };
}

/** So revision và hợp đồng với biên lai đã xác thực của lane cung cấp. */
function receiptSatisfiesEdge(receipt, edge) {
  if (!receipt.integration || edge.producerRevision && receipt.merkleRevision.toLowerCase() !== edge.producerRevision) return false;
  if (!edge.contractIdentifier) return true;
  return receipt.producedContracts?.some((contract) => contract.contractIdentifier === edge.contractIdentifier &&
    (!edge.contractRevision || contract.contractRevision === edge.contractRevision) &&
    (!edge.contractDigest || (isSha256(contract.contractDigest) && contract.contractDigest.toLowerCase() === edge.contractDigest))) ||
    (!edge.contractRevision && edge.contractDigest && receipt.manifest.some((file) =>
      file.relativePath === edge.contractIdentifier && file.sha256.toLowerCase() === edge.contractDigest));
}

/** Phối hợp SQLite, biên lai và Worker mà vẫn giữ mỗi giao dịch ở thành phần sở hữu. */
export function createDependencyReadinessCoordinator({ database, bridge, workers, broker, now, publish,
  requireProjectTask, isWindowsSubsystemProfile, stopRecoveredWindowsSubsystemWorker }) {
  const readLane = database.prepare('SELECT * FROM lanes WHERE lane_id = ?');
  const readEdges = database.prepare('SELECT * FROM lane_dependency_edges WHERE project_id = ? AND consumer_lane_id = ? ORDER BY edge_id');
  const readIntents = database.prepare('SELECT * FROM lane_resume_intents WHERE project_id = ? AND lane_id = ? ORDER BY rowid');
  const readActiveWorker = database.prepare(`SELECT 1 FROM worker_runs WHERE lane_id = ? AND state IN (${ACTIVE_WORKER_STATES})`);
  const readOtherActiveWorker = database.prepare(`SELECT 1 FROM worker_runs WHERE lane_id = ?
    AND state IN (${ACTIVE_WORKER_STATES}) AND NOT (run_id = ? AND state = 'RESERVED')`);
  const cancelUnstartedIntents = database.prepare(`UPDATE lane_resume_intents SET
    status = CASE status WHEN 'PENDING' THEN 'CANCELLED' ELSE 'STALE' END, updated_at_utc = ?
    WHERE project_id = ? AND lane_id = ? AND status IN ('PENDING', 'CLAIMED')`);
  const readIntent = database.prepare('SELECT * FROM lane_resume_intents WHERE intent_id = ?');
  const activateIntent = database.prepare(`INSERT INTO lane_resume_intents (intent_id, project_id, task_id, lane_id,
    checkpoint_revision, grant_id, deterministic_request_id, status, created_at_utc, updated_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
    ON CONFLICT(project_id, lane_id, checkpoint_revision, grant_id) DO UPDATE SET
      status = 'PENDING', claimed_by_run_id = NULL, deterministic_request_id = excluded.deterministic_request_id,
      updated_at_utc = excluded.updated_at_utc WHERE lane_resume_intents.status IN ('CANCELLED', 'STALE')`);
  const updateLaneStatus = database.prepare('UPDATE lanes SET status = ?, updated_at = ? WHERE lane_id = ?');

  /** Giữ một intent cho mỗi checkpoint và grant. Lượt thay thế tránh dùng mã yêu cầu đã gắn với worker cũ. */
  function activateResumeIntent(projectId, lane, checkpointRevision, grantId, timestamp) {
    const intentId = sha256(JSON.stringify([projectId, lane.lane_id, checkpointRevision, grantId]));
    const previous = readIntent.get(intentId);
    const requestId = previous?.claimed_by_run_id
      ? sha256(JSON.stringify([intentId, previous.claimed_by_run_id])) : previous?.deterministic_request_id ?? intentId;
    activateIntent.run(intentId, projectId, lane.task_id, lane.lane_id, checkpointRevision, grantId, requestId, timestamp, timestamp);
    return readIntent.get(intentId).status === 'PENDING';
  }

  /** Đọc lane trong phạm vi dự án đã xác thực, kể cả khi producer thuộc task khác. */
  function requireLane(projectId, laneId) {
    if (!isSafeId(laneId)) throw createFileSystemError('ERR_INVALID_LANE_ID');
    const lane = readLane.get(laneId);
    if (!lane) throw createFileSystemError('ERR_LANE_NOT_FOUND');
    requireProjectTask(projectId, lane.task_id);
    return lane;
  }

  /** Trả các điều kiện còn thiếu cùng intent đã được ghi trên cùng lane. */
  function readLaneReadiness(projectId, laneId) {
    const lane = requireLane(projectId, laneId);
    return projectLaneReadiness(projectId, lane);
  }

  /** Chiếu dữ liệu điều kiện lên snapshot lane đã đọc trong giao dịch của engine. */
  function readLaneDependencyProjection(lane) {
    const edge = database.prepare('SELECT project_id FROM lane_dependency_edges WHERE consumer_lane_id = ? LIMIT 1')
      .get(lane.lane_id);
    if (!edge) return {};
    const { dependencyStatus, missingPrerequisites, waitingOnLaneIds } = projectLaneReadiness(edge.project_id, lane);
    return { dependencyStatus, missingPrerequisites, waitingOnLaneIds };
  }

  /** Tạo trạng thái từ cạnh và intent thuộc đúng dự án của lane. */
  function projectLaneReadiness(projectId, lane) {
    const laneId = lane.lane_id;
    const dependencyEdges = readEdges.all(projectId, laneId).map(dependencyEdgeView);
    const resumeIntents = readIntents.all(projectId, laneId).map(resumeIntentView);
    const unresolvedEdges = dependencyEdges.filter((edge) => edge.status !== 'SATISFIED');
    const dependencyStatus = unresolvedEdges.length ? 'WAIT_DEPENDENCY' :
      resumeIntents.some((intent) => intent.status === 'PENDING') ? 'READY_TO_RESUME' :
        lane.status === 'WAIT_DEPENDENCY' ? 'WAIT_DEPENDENCY' : null;
    return { laneId, dependencyStatus, dependencyEdges, resumeIntents,
      missingPrerequisites: [...new Set(unresolvedEdges.map((edge) => edge.contractIdentifier ?? edge.producerLaneId))],
      waitingOnLaneIds: [...new Set(unresolvedEdges.map((edge) => edge.producerLaneId).filter(Boolean))] };
  }

  /** Chỉ chấp nhận dữ liệu hợp đồng rõ nguồn và chuẩn hóa hash trước khi lưu. */
  function normalizeDependencyEdge(edge, projectId, laneId) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) throw createFileSystemError('ERR_INVALID_DEPENDENCY_PAYLOAD');
    const { producerLaneId = null, contractIdentifier = null, contractRevision = null,
      contractDigest = null, producerRevision = null } = edge;
    if (!(producerLaneId || contractIdentifier) ||
      (contractIdentifier !== null && (typeof contractIdentifier !== 'string' || !contractIdentifier.trim() || contractIdentifier.length > 256)) ||
      (contractRevision !== null && (!contractIdentifier || !isSafeId(contractRevision))) ||
      (contractDigest !== null && (!contractIdentifier || !isSha256(contractDigest))) ||
      (producerRevision !== null && (!producerLaneId || !isSha256(producerRevision)))) {
      throw createFileSystemError('ERR_INVALID_DEPENDENCY_PAYLOAD');
    }
    if (producerLaneId !== null) requireLane(projectId, producerLaneId);
    const edgeId = sha256(JSON.stringify([projectId, laneId, producerLaneId, contractIdentifier]));
    return { edgeId, producerLaneId, contractIdentifier, contractRevision,
      contractDigest: contractDigest?.toLowerCase() ?? null, producerRevision: producerRevision?.toLowerCase() ?? null };
  }

  /** Đăng ký hoặc tái xác nhận các cạnh, khóa checkpoint trong cùng giao dịch với kiểm tra chu trình. */
  function registerDependencies({ projectId, laneId, dependencyEdges, checkpointRevision, grantId, checkpoint }) {
    if (!Array.isArray(dependencyEdges) || dependencyEdges.length === 0 || dependencyEdges.length > 100 ||
        (checkpoint !== undefined && (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)))) {
      throw createFileSystemError('ERR_INVALID_DEPENDENCY_PAYLOAD');
    }
    const result = withImmediateTransaction(database, () => {
      const lane = requireLane(projectId, laneId);
      if (lane.status === 'INTEGRATED' || readActiveWorker.get(laneId)) throw createFileSystemError('ERR_LANE_ALREADY_RUNNING');
      const previousBundle = JSON.parse(lane.continuation_bundle_json ?? '{}');
      const previousCheckpointRevision = previousBundle.checkpointRevision ?? previousBundle.checkpoint?.revision;
      const previousGrantId = previousBundle.grantId ?? previousBundle.checkpoint?.grantId;
      const nextCheckpointRevision = checkpointRevision ?? checkpoint?.revision ?? previousCheckpointRevision;
      const nextGrantId = grantId ?? checkpoint?.grantId ?? previousGrantId;
      if (!isSafeId(nextCheckpointRevision) || !isSafeId(nextGrantId) || !database.prepare(
        'SELECT 1 FROM assignment_grants WHERE task_id = ? AND grant_id = ?',
      ).get(lane.task_id, nextGrantId)) throw createFileSystemError('ERR_INVALID_DEPENDENCY_CHECKPOINT');

      const timestamp = new Date(now()).toISOString();
      const edges = dependencyEdges.map((edge) => normalizeDependencyEdge(edge, projectId, laneId));
      if (new Set(edges.map((edge) => edge.edgeId)).size !== edges.length) {
        throw createFileSystemError('ERR_INVALID_DEPENDENCY_PAYLOAD');
      }
      const previousEdges = new Map(readEdges.all(projectId, laneId).map((edge) => [edge.edge_id, edge]));
      const changesCheckpoint = nextGrantId !== previousGrantId || nextCheckpointRevision !== previousCheckpointRevision;
      for (const edge of edges) {
        const previous = previousEdges.get(edge.edgeId);
        const sameContract = previous && previous.required_contract_revision === edge.contractRevision &&
          previous.required_contract_digest === edge.contractDigest && previous.required_producer_revision === edge.producerRevision;
        if (sameContract && ['WAITING', 'SATISFIED'].includes(previous.status)) continue;
        let receipt = null;
        if (edge.producerLaneId && readLane.get(edge.producerLaneId)?.status === 'INTEGRATED') {
          try { receipt = bridge.verifyReceipt({ laneId: edge.producerLaneId }); }
          catch { /* Biên lai chưa đủ bằng chứng, giữ cạnh ở trạng thái chờ. */ }
        }
        const receiptDigest = receipt && receiptSatisfiesEdge(receipt, edge) ? receipt.physicalReceiptSha256 : null;
        database.prepare(`
          INSERT INTO lane_dependency_edges (edge_id, project_id, task_id, consumer_lane_id, producer_lane_id,
            contract_identifier, required_contract_revision, required_contract_digest, required_producer_revision,
            satisfied_receipt_sha256, status, created_at_utc, updated_at_utc)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (edge_id) DO UPDATE SET required_contract_revision = excluded.required_contract_revision,
            required_contract_digest = excluded.required_contract_digest, required_producer_revision = excluded.required_producer_revision,
            satisfied_receipt_sha256 = excluded.satisfied_receipt_sha256, status = excluded.status, updated_at_utc = excluded.updated_at_utc
        `).run(edge.edgeId, projectId, lane.task_id, laneId, edge.producerLaneId, edge.contractIdentifier,
          edge.contractRevision, edge.contractDigest, edge.producerRevision, receiptDigest,
          receiptDigest ? 'SATISFIED' : 'WAITING', timestamp, timestamp);
      }
      const graph = database.prepare(`SELECT consumer_lane_id AS "from", producer_lane_id AS "to"
        FROM lane_dependency_edges WHERE project_id = ? AND producer_lane_id IS NOT NULL AND status IN ('WAITING', 'SATISFIED')`,
      ).all(projectId);
      const cycle = detectWaitForGraphCycle(graph, { useCanonicalCode: true });
      if (cycle.hasCycle) throw createFileSystemError(cycle.errorCode, { cycle: cycle.cyclePath });

      const unresolved = readEdges.all(projectId, laneId).some((edge) => edge.status !== 'SATISFIED');
      if (changesCheckpoint || unresolved) cancelUnstartedIntents.run(timestamp, projectId, laneId);
      const bundle = { ...previousBundle, ...(checkpoint ? { checkpoint } : {}),
        checkpointRevision: nextCheckpointRevision, grantId: nextGrantId };
      let laneStatus = unresolved ? 'WAIT_DEPENDENCY' : lane.status;
      if (!unresolved && ['WAIT_DEPENDENCY', 'READY_TO_RESUME'].includes(laneStatus)) {
        laneStatus = activateResumeIntent(projectId, lane, nextCheckpointRevision, nextGrantId, timestamp)
          ? 'READY_TO_RESUME' : 'WAIT_DEPENDENCY';
      }
      database.prepare('UPDATE lanes SET status = ?, continuation_bundle_json = ?, updated_at = ? WHERE lane_id = ?')
        .run(laneStatus, JSON.stringify(bundle), timestamp, laneId);
      return readLaneReadiness(projectId, laneId);
    });
    publish({ projectId, type: 'lane-dependency-changed', data: result });
    return result;
  }

  /** Giữ khóa lane khi worker cũ còn mở. Chỉ bước trước spawn được bỏ qua reservation của chính lượt đó. */
  function assertWorkerStopped(laneId, reservedRunId = null) {
    const activeWorker = reservedRunId ? readOtherActiveWorker.get(laneId, reservedRunId) : readActiveWorker.get(laneId);
    if (activeWorker) {
      throw createFileSystemError('STOP_UNVERIFIED');
    }
  }

  /** Chỉ gọi Worker khi đã đọc được intent đúng lane; Worker nhận intent và reserve trong giao dịch riêng. */
  function claimIntentAndDispatchWorker(projectId, input, beforeReserve) {
    if (!input.resumeIntentId && !readLane.get(input.laneId ?? null)) {
      beforeReserve(input);
      return workers.dispatchWorker(input);
    }
    const readiness = readLaneReadiness(projectId, input.laneId);
    if (readiness.dependencyStatus === 'WAIT_DEPENDENCY') return { waiting: readiness };
    const intent = readiness.resumeIntents.find((candidate) => candidate.intentId === input.resumeIntentId);
    if (input.resumeIntentId && (!intent || input.grantId !== intent.grantId || input.taskId !== intent.taskId)) {
      throw createFileSystemError('ERR_RESUME_INTENT_STALE');
    }
    if (!intent && readiness.dependencyStatus === 'READY_TO_RESUME') throw createFileSystemError('ERR_RESUME_INTENT_REQUIRED');
    const request = intent ? { ...input, requestId: intent.deterministicIntentRequestId } : input;
    // Supervisor kiểm lại payload khi phát lại request cũ. Chỉ lượt mới cần lane trống để reserve.
    const existing = isSafeId(request.requestId) && database.prepare('SELECT 1 FROM worker_runs WHERE session_id = ? AND request_id = ?')
      .get(request.sessionId, request.requestId);
    if (!existing) assertWorkerStopped(input.laneId);
    assertReceiptsCurrent(projectId, input.laneId);
    beforeReserve(request);
    return workers.dispatchWorker(request);
  }

  /** Từ chối biên lai đã mất hiệu lực, kể cả khi rollback đã commit WAL trước khi SQLite được cập nhật. */
  function assertReceiptsCurrent(projectId, laneId) {
    for (const row of readEdges.all(projectId, laneId)) {
      if (row.status !== 'SATISFIED') throw createFileSystemError('WAIT_DEPENDENCY');
      try {
        // Cạnh chỉ định hợp đồng giữ producer rỗng và nhận diện bên xuất qua hash biên lai.
        const producerLaneId = row.producer_lane_id ?? database.prepare(
          "SELECT lane_id FROM lanes WHERE physical_receipt_sha256 = ? AND status = 'INTEGRATED'",
        ).get(row.satisfied_receipt_sha256)?.lane_id;
        requireLane(projectId, producerLaneId);
        const receipt = bridge.verifyReceipt({ laneId: producerLaneId });
        if (receipt.physicalReceiptSha256 === row.satisfied_receipt_sha256 &&
          receiptSatisfiesEdge(receipt, dependencyEdgeView(row))) continue;
      } catch { /* Biên lai vật lý không còn dùng được để cấp quyền chạy. */ }
      throw createFileSystemError('ERR_RECEIPT_REVISION_OR_WAL_INVALID');
    }
  }

  /** Sau khi bridge commit, mở các cạnh chỉ định hợp đồng và phục hồi intent của consumer đã đủ điều kiện. */
  function wakeDependentsAfterIntegration(projectId, receipt) {
    if (!receipt.integration) return;
    const readinessUpdates = withImmediateTransaction(database, () => {
      const relatedEdges = database.prepare(`SELECT * FROM lane_dependency_edges WHERE project_id = ? AND
        (producer_lane_id = ? OR (producer_lane_id IS NULL AND contract_identifier IS NOT NULL)) AND
        (status = 'WAITING' OR (status = 'SATISFIED' AND satisfied_receipt_sha256 = ?))`
      ).all(projectId, receipt.laneId, receipt.physicalReceiptSha256);
      const timestamp = new Date(now()).toISOString();
      const satisfyEdge = database.prepare(`UPDATE lane_dependency_edges SET status = 'SATISFIED',
        satisfied_receipt_sha256 = ?, updated_at_utc = ? WHERE edge_id = ? AND status = 'WAITING'`);
      const consumers = new Set();
      const changedConsumers = new Set();
      for (const row of relatedEdges) {
        if (!receiptSatisfiesEdge(receipt, dependencyEdgeView(row))) continue;
        consumers.add(row.consumer_lane_id);
        if (satisfyEdge.run(receipt.physicalReceiptSha256, timestamp, row.edge_id).changes) {
          changedConsumers.add(row.consumer_lane_id);
        }
      }
      for (const consumerId of consumers) {
        const lane = requireLane(projectId, consumerId);
        if (lane.status !== 'WAIT_DEPENDENCY' || readEdges.all(projectId, consumerId).some((edge) => edge.status !== 'SATISFIED')) {
          continue;
        }
        const bundle = JSON.parse(lane.continuation_bundle_json ?? '{}');
        const checkpointRevision = bundle.checkpointRevision ?? bundle.checkpoint?.revision;
        const grantId = bundle.grantId ?? bundle.checkpoint?.grantId;
        const grant = isSafeId(grantId) && database.prepare('SELECT 1 FROM assignment_grants WHERE task_id = ? AND grant_id = ?')
          .get(lane.task_id, grantId);
        if (grant && isSafeId(checkpointRevision) && activateResumeIntent(projectId, lane, checkpointRevision, grantId, timestamp)) {
          updateLaneStatus.run('READY_TO_RESUME', timestamp, consumerId);
          changedConsumers.add(consumerId);
        }
      }
      return [...changedConsumers].map((consumerId) => readLaneReadiness(projectId, consumerId));
    });
    for (const readiness of readinessUpdates) publish({ projectId, type: 'lane-dependency-changed', data: readiness });
  }

  /** Hủy quyền chạy của consumer sau rollback, rồi yêu cầu dừng worker còn sống. */
  async function invalidateFromRollback(projectId, laneId) {
    const result = bridge.invalidateDependentLanesOnRollback(laneId, 'DEPENDENCY_INVALIDATED');
    withImmediateTransaction(database, () => {
      const timestamp = new Date(now()).toISOString();
      const contractConsumers = database.prepare(`UPDATE lane_dependency_edges SET status = 'STALE', updated_at_utc = ?
        WHERE project_id = ? AND producer_lane_id IS NULL AND status = 'SATISFIED' AND
          satisfied_receipt_sha256 = (SELECT physical_receipt_sha256 FROM lanes WHERE lane_id = ?)
        RETURNING consumer_lane_id`).all(timestamp, projectId, laneId);
      result.invalidatedEdges += contractConsumers.length;
      for (const consumerId of new Set(contractConsumers.map((row) => row.consumer_lane_id))) {
        result.cancelledIntents += cancelUnstartedIntents.run(timestamp, projectId, consumerId).changes;
      }
    });
    const consumers = database.prepare(`SELECT DISTINCT consumer_lane_id FROM lane_dependency_edges
      WHERE project_id = ? AND status IN ('STALE', 'INVALIDATED') AND (producer_lane_id = ? OR
        (producer_lane_id IS NULL AND satisfied_receipt_sha256 = (SELECT physical_receipt_sha256 FROM lanes WHERE lane_id = ?)))`
    ).all(projectId, laneId, laneId);
    for (const consumer of consumers) {
      const consumerId = consumer.consumer_lane_id;
      database.prepare("UPDATE lanes SET status = 'WAIT_DEPENDENCY', updated_at = ? WHERE lane_id = ? AND status IN ('OPEN','READY_TO_RESUME')")
        .run(new Date(now()).toISOString(), consumerId);
      const active = database.prepare(`SELECT run_id FROM worker_runs WHERE lane_id = ? AND state IN (${ACTIVE_WORKER_STATES})`).all(consumerId);
      await Promise.allSettled(active.map(({ run_id: runId }) => workers.verifyWorkerStopped({ runId })));
      publish({ projectId, type: 'lane-dependency-changed', data: readLaneReadiness(projectId, consumerId) });
    }
    return result;
  }

  /** Kiểm tra cả PID và thời điểm tạo để loại trừ trường hợp OS cấp PID cho tiến trình khác. */
  function isProcessGone(processId, processStartMs) {
    if (!Number.isSafeInteger(processId) || !Number.isSafeInteger(processStartMs)) return false;
    const identity = broker.inspectProcess(processId);
    return identity?.status === 'DEAD' || (identity?.status === 'ALIVE' && identity.startTimeMs !== processStartMs);
  }

  /** Đối soát lượt cũ cùng lease; giữ lane khóa khi còn thiếu bằng chứng dừng tiến trình. */
  async function reconcileWorkers() {
    const rows = database.prepare(`SELECT * FROM worker_runs WHERE state IN (${ACTIVE_WORKER_STATES}) ORDER BY rowid`).all();
    const report = { inspected: rows.length, failedToStart: 0, exited: 0, alive: 0, stopUnverified: 0 };
    const update = database.prepare('UPDATE worker_runs SET state = ?, updated_at_utc = ? WHERE run_id = ? AND state = ?');
    for (const row of rows) {
      const profile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?').get(row.profile_id);
      const lease = broker.listLeases().find((entry) => entry.physicalDirKey === profile?.physical_dir_key &&
        entry.ownerProjectId === row.project_id && entry.claims.some((claim) => claim.claimId === row.run_id));
      const claim = lease?.claims.find((entry) => entry.claimId === row.run_id);
      let state = row.state;
      if (!row.pid && row.state === 'RESERVED' && !claim) {
        state = 'FAILED_TO_START';
      } else if (isProcessGone(row.pid, row.process_start_ms) && (!claim || (claim.phase === 'RUNNING' &&
          claim.pid === row.pid && claim.startTimeMs === row.process_start_ms) ||
          (claim.phase === 'QUARANTINED' && claim.members?.length &&
            claim.members.every((member) => isProcessGone(member.pid, member.startTimeMs))))) {
        const stopped = !isWindowsSubsystemProfile(profile) ||
          (await stopRecoveredWindowsSubsystemWorker(profile, row.run_id).catch(() => null))?.stopped === true;
        if (stopped) {
          try {
            if (claim) broker.releaseLease({ physicalDirKey: lease.physicalDirKey, projectId: row.project_id,
              leaseVersion: lease.leaseVersion, ownerPid: lease.ownerPid, ownerProcessStartMs: lease.ownerProcessStartMs,
              claimId: row.run_id, cleanupVerified: true });
            state = 'EXITED';
          } catch { state = 'STOP_UNVERIFIED'; }
        } else state = 'STOP_UNVERIFIED';
      } else if (!row.pid || row.state === 'START_UNKNOWN' || row.state === 'STOP_UNVERIFIED') {
        state = 'STOP_UNVERIFIED';
      }
      if (state !== row.state) update.run(state, new Date(now()).toISOString(), row.run_id, row.state);
      if (state === 'EXITED') report.exited += 1;
      else if (state === 'FAILED_TO_START') report.failedToStart += 1;
      else if (state === 'STOP_UNVERIFIED') report.stopUnverified += 1;
      else report.alive += 1;
    }
    return report;
  }

  return { readLaneReadiness, readLaneDependencyProjection, registerDependencies, assertWorkerStopped, assertReceiptsCurrent, claimIntentAndDispatchWorker,
    wakeDependentsAfterIntegration, invalidateFromRollback, reconcileWorkers };
}
