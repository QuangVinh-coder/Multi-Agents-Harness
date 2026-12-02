/**
 * Kiểm thử Phase 2 — Lát 2-3: Multi-Session Authority, Task Ownership dừng writer vật lý (POL-07 / N10),
 * sửa lỗi updateSessionWorkspace thiếu WHERE, Hệ thống B remediation_attempt_ledger (ADV-01) và dọn ADV-04.
 */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';

import { DEFAULT_ACCOUNT_SLOTS, SCHEMA_VERSION, openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createHarnessEngine, normalizeVietnameseVoiceToTicketDraft } from '../src/models/harness_engine.mjs';
import { createSessionAuthorityManager } from '../src/core/session_authority_manager.mjs';

test('POL-07 / N10 · session_authority_leases chặn 2 Orchestrator và task_ownership_leases buộc dừng writer vật lý trước bàn giao', () => {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-authority-'));
  const openedDatabase = openHarnessDatabase({ dataDir: temporaryDirectory });
  try {
    assert.equal(openedDatabase.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    let writerAlive = true;
    const manager = createSessionAuthorityManager({
      database: openedDatabase.db,
      inspectProcess: (processIdentifier) => {
        if (processIdentifier === 41001) return { status: 'ALIVE', startTimeMs: 1_700_000_000_001 };
        if (processIdentifier === 41002) return { status: 'ALIVE', startTimeMs: 1_700_000_000_002 };
        if (processIdentifier === 42001) {
          return writerAlive
            ? { status: 'ALIVE', startTimeMs: 1_700_000_000_099 }
            : { status: 'DEAD' };
        }
        return { status: 'DEAD' };
      },
    });

    // 1. Phiên A giữ quyền Orchestrator -> Phiên/Orchestrator thứ 2 trên cùng session bị chặn cứng.
    const authorityA = manager.acquireSessionAuthority({
      sessionId: 'session-shared',
      projectId: 'project-alpha',
      orchestratorId: 'orch-primary',
      ownerPid: 41001,
      ownerProcessStartMs: 1_700_000_000_001,
    });
    assert.equal(authorityA.authorityGeneration, 1);
    assert.throws(() => manager.acquireSessionAuthority({
      sessionId: 'session-shared',
      projectId: 'project-alpha',
      orchestratorId: 'orch-rogue',
      ownerPid: 41002,
      ownerProcessStartMs: 1_700_000_000_002,
    }), { code: 'ERROR_DUPLICATE_ORCHESTRATOR_AUTHORITY_BLOCKED' });

    // Giải phóng đúng chủ -> Orchestrator mới nhận thế hệ 2.
    manager.releaseSessionAuthority({
      sessionId: 'session-shared',
      orchestratorId: 'orch-primary',
      authorityGeneration: 1,
    });
    const authorityB = manager.acquireSessionAuthority({
      sessionId: 'session-shared',
      projectId: 'project-alpha',
      orchestratorId: 'orch-next',
      ownerPid: 41002,
      ownerProcessStartMs: 1_700_000_000_002,
    });
    assert.equal(authorityB.authorityGeneration, 2);

    // 2. Bàn giao Task từ Session A -> Session B khi writer PID 42001 còn sống -> CHẶN CỨNG.
    const initialOwnership = manager.acquireTaskOwnership({
      taskId: 'task-continuity-1',
      sessionId: 'session-a',
      projectId: 'project-alpha',
      writerLaneId: 'lane-1',
      writerPid: 42001,
      writerProcessStartMs: 1_700_000_000_099,
    });
    assert.equal(initialOwnership.leaseVersion, 1);

    assert.throws(() => manager.transferTaskOwnership({
      taskId: 'task-continuity-1',
      fromSessionId: 'session-a',
      toSessionId: 'session-b',
      projectId: 'project-alpha',
      expectedLeaseVersion: 1,
    }), { code: 'ERROR_PHYSICAL_WRITER_STOP_REQUIRED_BEFORE_HANDOFF' });

    // 3. Khi writer vật lý đã xác minh DEAD -> bàn giao sang Session B thành công, tăng leaseVersion lên 2.
    writerAlive = false;
    const transferredOwnership = manager.transferTaskOwnership({
      taskId: 'task-continuity-1',
      fromSessionId: 'session-a',
      toSessionId: 'session-b',
      projectId: 'project-alpha',
      expectedLeaseVersion: 1,
      targetWriterLaneId: 'lane-2',
    });
    assert.equal(transferredOwnership.sessionId, 'session-b');
    assert.equal(transferredOwnership.leaseVersion, 2);
  } finally {
    openedDatabase.close();
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('ADV-01 / ADV-04 / Multi-Session Isolation · updateSessionWorkspace khóa WHERE token=?, sổ 5 chiến lược Hệ thống B không reset và sạch chuỗi cũ', () => {
  // Kiểm ADV-04: không còn chuỗi 70% Codex Allocation hay 3 Hard Pins M1.5.
  for (const defaultSlot of DEFAULT_ACCOUNT_SLOTS) {
    assert.equal(/70%\s*Codex/iu.test(defaultSlot.modelsDesc), false);
  }
  const voiceDraft = normalizeVietnameseVoiceToTicketDraft('Sửa bộ chọn tài khoản không chạm Assets.');
  assert.equal(/70%\s*Codex|Hard\s*Pins\s*M1\.5/iu.test(voiceDraft.constraints), false);

  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-engine-'));
  const engine = createHarnessEngine({
    repoRoot: temporaryDirectory,
    dataDir: temporaryDirectory,
    expectedPassword: 'test-phase2-password',
  });
  try {
    // 1. Tạo 2 phiên độc lập: Session A ở BUSINESS, Session B ở PERSONAL -> chuyển workspace ở Session A không ghi đè Session B.
    const loginA = engine.login({ username: 'owner', password: 'test-phase2-password', workspaceType: 'BUSINESS' });
    const loginB = engine.login({ username: 'owner', password: 'test-phase2-password', workspaceType: 'PERSONAL' });
    assert.equal(loginA.ok, true);
    assert.equal(loginB.ok, true);
    assert.equal(engine.requireAuth(loginA.token).session.activeWorkspace, 'BUSINESS');
    assert.equal(engine.requireAuth(loginB.token).session.activeWorkspace, 'PERSONAL');

    const switchedA = engine.switchWorkspace(loginA.token, 'PERSONAL');
    assert.equal(switchedA.ok, true);
    assert.equal(engine.requireAuth(loginA.token).session.activeWorkspace, 'PERSONAL');
    assert.equal(engine.requireAuth(loginB.token).session.activeWorkspace, 'PERSONAL');

    const switchedBackA = engine.switchWorkspace(loginA.token, 'BUSINESS');
    assert.equal(switchedBackA.ok, true);
    assert.equal(engine.requireAuth(loginA.token).session.activeWorkspace, 'BUSINESS');
    assert.equal(engine.requireAuth(loginB.token).session.activeWorkspace, 'PERSONAL', 'Switching workspace in Session A must NOT clobber Session B');

    // 2. Kiểm ADV-01 Hệ thống B: sổ 5 chiến lược trong SQLite chặn chiến lược trùng qua đổi model/agent, buộc RCA sau 2 QA_FAIL và chặn ở chiến lược thứ 6.
    const finding = {
      findingId: 'F-SYSB-01',
      rootCategory: 'RUNTIME_STATE',
      targetScope: 'orchestration_runtime',
      symptomKey: 'stale_lease_after_crash',
    };
    const strategy1 = {
      rootCauseHypothesis: 'Lease chưa thu hồi khi PID đã thoát',
      targetLayerOrComponent: 'profile_broker',
      changeMechanism: 'Thu hồi lease theo startTimeMs lúc khởi động',
      expectedDiscriminatingOutcome: 'Lease cũ được giải phóng sạch',
    };
    const attempt1 = engine.recordRemediationAttempt(loginA.token, {
      taskId: 'task-sysb-1',
      laneId: 'lane-sysb-1',
      finding,
      strategy: strategy1,
      model: 'gpt-6.2-sol',
      agent: 'codex',
      grantId: 'grant-1',
      outcome: 'QA_FAIL',
    });
    assert.equal(attempt1.status, 201);

    // Đổi model/agent/grant cùng chiến lược -> bắt buộc chặn ERROR_DUPLICATE_REMEDIATION_STRATEGY.
    const duplicateAcrossModel = engine.recordRemediationAttempt(loginA.token, {
      taskId: 'task-sysb-1',
      laneId: 'lane-sysb-1',
      finding: { ...finding, findingId: 'F-SYSB-RENAMED' },
      strategy: strategy1,
      model: 'gemini-4-neon',
      agent: 'antigravity',
      grantId: 'grant-2',
      outcome: 'QA_FAIL',
    });
    assert.equal(duplicateAcrossModel.status, 409);
    assert.equal(duplicateAcrossModel.error, 'ERROR_DUPLICATE_REMEDIATION_STRATEGY');

    // Chiến lược 2 cũng QA_FAIL -> chiến lược 3 chưa có RCA bị chặn ERROR_ROOT_CAUSE_ANALYSIS_CHECKPOINT_REQUIRED.
    const attempt2 = engine.recordRemediationAttempt(loginA.token, {
      taskId: 'task-sysb-1',
      laneId: 'lane-sysb-1',
      finding,
      strategy: { ...strategy1, changeMechanism: 'Kiểm tra thêm claims QUARANTINED' },
      outcome: 'QA_FAIL',
    });
    assert.equal(attempt2.status, 201);

    const blockedWithoutRca = engine.recordRemediationAttempt(loginA.token, {
      taskId: 'task-sysb-1',
      laneId: 'lane-sysb-1',
      finding,
      strategy: { ...strategy1, changeMechanism: 'Bổ sung đối soát WAL checkpoint' },
      outcome: 'QA_FAIL',
    });
    assert.equal(blockedWithoutRca.status, 409);
    assert.equal(blockedWithoutRca.error, 'ERROR_ROOT_CAUSE_ANALYSIS_CHECKPOINT_REQUIRED');

    // Hoàn tất RCA và dùng hết 5 chiến lược -> chiến lược thứ 6 bị chặn cứng ERROR_FINDING_STRATEGY_CAP_EXCEEDED.
    for (let strategyIndex = 3; strategyIndex <= 5; strategyIndex += 1) {
      const response = engine.recordRemediationAttempt(loginA.token, {
        taskId: 'task-sysb-1',
        laneId: 'lane-sysb-1',
        finding,
        strategy: { ...strategy1, changeMechanism: `Cơ chế khắc phục độc lập số ${strategyIndex}` },
        rootCauseAnalysisSummary: strategyIndex === 3 ? 'Đã hoàn tất phân tích nguyên nhân gốc sau 2 QA_FAIL.' : null,
        outcome: 'QA_FAIL',
      });
      assert.equal(response.status, 201);
    }

    const sixthStrategyBlocked = engine.recordRemediationAttempt(loginA.token, {
      taskId: 'task-sysb-1',
      laneId: 'lane-sysb-1',
      finding,
      strategy: { ...strategy1, changeMechanism: 'Cơ chế thứ 6 vượt trần BR-024' },
      outcome: 'QA_FAIL',
    });
    assert.equal(sixthStrategyBlocked.status, 409);
    assert.equal(sixthStrategyBlocked.error, 'ERROR_FINDING_STRATEGY_CAP_EXCEEDED');

    const ledgerSnapshot = engine.getRemediationLedger(loginA.token, { taskId: 'task-sysb-1', laneId: 'lane-sysb-1' });
    assert.equal(ledgerSnapshot.ok, true);
    assert.equal(ledgerSnapshot.attempts.length, 5);
  } finally {
    engine.close();
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});
