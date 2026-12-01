/**
 * Kiểm thử đối kháng Phase 1A — Slice 1A-2:
 * Xác minh N05 (hợp nhất QA/Grant, cấm re-issue reset lượt, fail-closed resume)
 * và N06 (Sổ nhật ký Finding & 5 phương pháp khắc phục + 10 cấp độ chống vòng lặp BR-024 + watchdog cap).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkAssignmentGrantSlot,
  consumeAssignmentGrantSlot,
  issueAssignmentGrant,
  recordInfraAbort,
} from '../../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs';
import {
  buildCodexCheckpointRecord,
  codexTurn,
} from '../../../.agents/skills/agent-orchestrate/scripts/codex_turn.mjs';
import {
  MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING,
  MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
  MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS,
  MAXIMUM_WORKER_RESTARTS_PER_TASK,
  createRemediationAttemptLedger,
  detectWaitForGraphCycle,
} from '../../AIControlPlane/remediation_attempt_ledger.mjs';
import {
  MAXIMUM_WATCHDOG_STALL_RESTARTS,
  parseWatchdogOptions,
} from '../../../.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const manageVirtualBranchScriptPath = filePath.join(
  repositoryRoot,
  '.agents',
  'skills',
  'agent-orchestrate',
  'scripts',
  'manage_virtual_branch.mjs',
);
const resumeCodexThreadScriptPath = filePath.join(
  repositoryRoot,
  '.agents',
  'skills',
  'agent-orchestrate',
  'scripts',
  'resume_codex_thread.mjs',
);

/** Tạo thư mục tạm cô lập cho từng ca kiểm thử và dọn sạch sau khi kết thúc. */
function createTemporaryWorkspace(prefix) {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  return {
    temporaryDirectory,
    cleanup() {
      fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

test('N05 · Re-issue Assignment Grant tuyệt đối không được reset consumedTurns, infraAborts (kể cả đổi tên hoặc xóa rồi thêm lại slot), lịch sử QA fail hay khóa escalation', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-grant-reset-');
  try {
    const initialSpecification = {
      taskId: 'phase1a-non-reset-grant',
      phase: 'PHASE_2_EXECUTION',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'executor-slot', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3 },
      ],
    };
    issueAssignmentGrant(workspace.temporaryDirectory, initialSpecification);
    const firstTurn = consumeAssignmentGrantSlot(workspace.temporaryDirectory, 'phase1a-non-reset-grant', 'executor-slot', {
      provider: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      attemptId: 'attempt-turn-1',
    });
    assert.equal(firstTurn.slot.consumedTurns, 1);

    // Ghi nhận 2 lỗi hạ tầng để kích hoạt cầu chì slot.
    recordInfraAbort(workspace.temporaryDirectory, 'phase1a-non-reset-grant', 'executor-slot', { reason: 'CLI_FLAG_ERROR_1' });
    recordInfraAbort(workspace.temporaryDirectory, 'phase1a-non-reset-grant', 'executor-slot', { reason: 'CLI_FLAG_ERROR_2' });

    // 1. Cấp lại grant cho cùng slot với consumedTurns: 0 phải BẢO TOÀN consumedTurns = 1 và infraAborts = 2.
    const reissuedGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
      ],
    });
    assert.equal(reissuedGrant.slots[0].consumedTurns, 1);
    assert.equal(reissuedGrant.slots[0].infraAborts, 2);
    assert.ok(reissuedGrant.slots[0].consumedAttemptIds.includes('attempt-turn-1'));

    // 2. F-02: Xóa slot khỏi danh sách ở lượt re-issue trung gian rồi thêm lại slot đó KHÔNG được xóa infraAborts hay consumedAttemptIds.
    issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'tester-slot', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });
    const readdedGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
        { slotId: 'tester-slot', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });
    const readdedExecutor = readdedGrant.slots.find((slot) => slot.slotId === 'executor-slot');
    assert.equal(readdedExecutor.consumedTurns, 1);
    assert.equal(readdedExecutor.infraAborts, 2);
    assert.ok(readdedExecutor.consumedAttemptIds.includes('attempt-turn-1'));

    // 3. F-02: Đổi tên slot (executor-slot -> executor-slot-renamed cùng role EXECUTOR) KHÔNG được reset lượt đã tiêu hay infraAborts!
    const renamedGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot-renamed', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
        { slotId: 'tester-slot', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });
    const renamedExecutor = renamedGrant.slots.find((slot) => slot.slotId === 'executor-slot-renamed');
    assert.equal(renamedExecutor.consumedTurns, 1);
    assert.equal(renamedExecutor.infraAborts, 2);
    assert.ok(renamedExecutor.consumedAttemptIds.includes('attempt-turn-1'));
    assert.throws(() => checkAssignmentGrantSlot(workspace.temporaryDirectory, 'phase1a-non-reset-grant', 'executor-slot-renamed', {
      provider: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
    }), /ERR_INFRA_CIRCUIT_BREAKER_TRIPPED/);

    // 4. F-09: Đổi tên nối tiếp (exec-renamed -> exec-chain-3) KHÔNG được cộng dồn kép lượt đã tiêu (giữ nguyên 1, không thành 2),
    //    và thêm slot song song mới (exec-parallel-4) bên cạnh slot hiện hành KHÔNG bị nhiễm infraAborts hay turns từ lịch sử đã chuyển giao!
    const chainedRenameGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot-chain-3', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
        { slotId: 'tester-slot', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });
    const chainedExecutor = chainedRenameGrant.slots.find((slot) => slot.slotId === 'executor-slot-chain-3');
    assert.equal(chainedExecutor.consumedTurns, 1);
    assert.equal(chainedExecutor.infraAborts, 2);

    const parallelScaleUpGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot-chain-3', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
        { slotId: 'executor-slot-parallel-4', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3, consumedTurns: 0 },
        { slotId: 'tester-slot', role: 'TESTER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });
    const survivingExecutor = parallelScaleUpGrant.slots.find((slot) => slot.slotId === 'executor-slot-chain-3');
    const brandNewParallelExecutor = parallelScaleUpGrant.slots.find((slot) => slot.slotId === 'executor-slot-parallel-4');
    assert.equal(survivingExecutor.consumedTurns, 1);
    assert.equal(survivingExecutor.infraAborts, 2);
    assert.equal(brandNewParallelExecutor.consumedTurns, 0);
    assert.equal(brandNewParallelExecutor.infraAborts ?? 0, 0);

    // 5. Cố tình hạ maxTurns xuống thấp hơn số lượt đã tiêu phải bị chặn.
    assert.throws(() => issueAssignmentGrant(workspace.temporaryDirectory, {
      ...initialSpecification,
      slots: [
        { slotId: 'executor-slot-chain-3', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 0 },
      ],
    }), /ERR_GRANT_BUDGET_INVALID/);
  } finally {
    workspace.cleanup();
  }
});

test('N05 · Hợp nhất QA verdict với Assignment Grant (không split-brain) và fail-closed khi resume thiếu grant', async () => {
  const workspace = createTemporaryWorkspace('harness-p1a-split-brain-');
  const rootDirectory = workspace.temporaryDirectory;
  try {
    // Dựng tối thiểu cấu trúc tệp nguồn để chạy manage_virtual_branch.mjs company-init/qa trong thư mục tạm.
    const sourceFilePath = filePath.join(rootDirectory, 'sample.txt');
    fileSystem.writeFileSync(sourceFilePath, 'baseline-v1\n', 'utf8');

    const taskIdentifier = 'ticket-split-brain-01';
    issueAssignmentGrant(rootDirectory, {
      taskId: taskIdentifier,
      phase: 'PHASE_2_EXECUTION',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'executor-1', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 5 },
      ],
    });

    const externalDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p1a-ext-'));
    try {
      const companyGrantPath = filePath.join(externalDirectory, 'company-grant.json');
      fileSystem.writeFileSync(companyGrantPath, JSON.stringify({
        ticket: taskIdentifier,
        author: 'executor-account',
        qa: 'qa-account',
        ctos: { core: 'cto-account' },
        mergeCto: 'core',
        allowedFiles: ['sample.txt'],
        requiredAcceptanceCriteria: [{ id: 'AC-SPLIT-BRAIN-01', requireRealInteraction: false }],
      }), 'utf8');

      const branchRelativePath = 'agents/branches/fix/lane1-split-brain/codex-gpt-6.2-sol-high';
      const initializeResult = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-init', branchRelativePath, companyGrantPath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
      assert.equal(initializeResult.status, 0, initializeResult.stderr);
      const initialized = JSON.parse(initializeResult.stdout);

      // Sửa ứng viên vòng 1 và ghi company-qa FAIL lần 1.
      const branchFilePath = filePath.join(rootDirectory, branchRelativePath, 'sample.txt');
      fileSystem.writeFileSync(branchFilePath, 'candidate-round-1\n', 'utf8');
      const revisionOneResult = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-revision', branchRelativePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
      assert.equal(revisionOneResult.status, 0, revisionOneResult.stderr);
      const revisionOne = JSON.parse(revisionOneResult.stdout).revision;

      const qaCredentialToken = fileSystem.readFileSync(initialized.credentials.qa, 'utf8').trim();
      const qaEvidenceOnePath = filePath.join(externalDirectory, 'qa-fail-1.md');
      fileSystem.writeFileSync(qaEvidenceOnePath, '# QA FAIL Round 1\nVERIFIED_FAIL: lỗi mẫu 1\n', 'utf8');
      const qaFailOne = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, revisionOne, 'FAIL', qaEvidenceOnePath,
      ], {
        cwd: rootDirectory,
        encoding: 'utf8',
        shell: false,
        input: qaCredentialToken,
      });
      assert.equal(qaFailOne.status, 0, qaFailOne.stderr);

      // Sửa ứng viên vòng 2 và ghi company-qa FAIL lần 2 liên tiếp -> Grant phải tự động khóa escalation!
      fileSystem.writeFileSync(branchFilePath, 'candidate-round-2\n', 'utf8');
      const revisionTwoResult = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-revision', branchRelativePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
      const revisionTwo = JSON.parse(revisionTwoResult.stdout).revision;

      const qaEvidenceTwoPath = filePath.join(externalDirectory, 'qa-fail-2.md');
      fileSystem.writeFileSync(qaEvidenceTwoPath, '# QA FAIL Round 2\nVERIFIED_FAIL: lỗi mẫu 2\n', 'utf8');
      const qaFailTwo = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, revisionTwo, 'FAIL', qaEvidenceTwoPath,
      ], {
        cwd: rootDirectory,
        encoding: 'utf8',
        shell: false,
        input: qaCredentialToken,
      });
      assert.equal(qaFailTwo.status, 0, qaFailTwo.stderr);

      // Không được split-brain: checkAssignmentGrantSlot cho EXECUTOR phải lập tức bị khóa ERR_ESCALATION_CAP_LOCKED.
      assert.throws(() => checkAssignmentGrantSlot(rootDirectory, taskIdentifier, 'executor-1', {
        provider: 'codex',
        model: 'gpt-6.2-sol',
        effort: 'high',
      }), /ERR_ESCALATION_CAP_LOCKED/);

      // Re-issue grant cũng KHÔNG được xóa trạng thái consecutiveQaFails / escalationLocked!
      const reissuedAfterFail = issueAssignmentGrant(rootDirectory, {
        taskId: taskIdentifier,
        phase: 'PHASE_2_EXECUTION',
        ownerApprovalOlId: 'OL-2026-12-01-A04',
        slots: [
          { slotId: 'executor-1', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 6 },
        ],
      });
      assert.equal(reissuedAfterFail.consecutiveQaFails, 2);
      assert.equal(reissuedAfterFail.escalationLocked, true);
    } finally {
      fileSystem.rmSync(externalDirectory, { recursive: true, force: true, maxRetries: 3 });
    }

    // Fail-closed khi resume_codex_thread (codexTurn(true, ...)) thiếu --grant-task / --grant-slot.
    const promptFilePath = filePath.join(rootDirectory, 'resume-prompt.md');
    fileSystem.writeFileSync(promptFilePath, 'Tiếp tục sửa lỗi\n', 'utf8');
    await assert.rejects(
      () => codexTurn(true, [
        '11111111-1111-4111-8111-111111111111',
        'gpt-6.2-sol',
        'high',
        promptFilePath,
      ]),
      /ERROR_RESUME_GRANT_REQUIRED/,
    );

    // F-01: Checkpoint trên lane không thuộc X23 phải lưu taskId/grantId/slotId và chặn tráo grant khi resume.
    const boundBranchRelativePath = 'agents/branches/fix/lane2-resume-binding/codex-gpt-6.2-sol-high';
    const initializeBoundBranch = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'init', boundBranchRelativePath, 'sample.txt',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(initializeBoundBranch.status, 0, initializeBoundBranch.stderr);

    const originalGrant = issueAssignmentGrant(rootDirectory, {
      taskId: 'resume-task-alpha',
      phase: 'PHASE_2_EXECUTION',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'slot-alpha', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3 },
        { slotId: 'slot-beta', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3 },
      ],
    });
    issueAssignmentGrant(rootDirectory, {
      taskId: 'resume-task-other',
      phase: 'PHASE_2_EXECUTION',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'slot-alpha', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 3 },
      ],
    });

    const threadIdentifier = '22222222-2222-4222-8222-222222222222';
    const checkpointRecord = buildCodexCheckpointRecord({
      attemptId: 'attempt-alpha-1',
      branch: boundBranchRelativePath,
      threadId: threadIdentifier,
      status: 'PAUSED_QUOTA',
      reasonCode: 'USAGE_LIMIT_EXCEEDED',
      sandbox: 'workspace-write',
      model: 'gpt-6.2-sol',
      effort: 'high',
      accountProfile: null,
      grantPreflight: { taskId: originalGrant.taskId, grantId: originalGrant.grantId, slot: originalGrant.slots[0] },
      grantSlot: 'slot-alpha',
      finalSha256: null,
    });
    assert.equal(checkpointRecord.taskId, 'resume-task-alpha');
    assert.equal(checkpointRecord.grantId, originalGrant.grantId);
    assert.equal(checkpointRecord.slotId, 'slot-alpha');

    const launchDirectory = filePath.join(rootDirectory, 'agents', 'branches', '.control', 'launch');
    fileSystem.mkdirSync(launchDirectory, { recursive: true });
    const bindingFilePath = filePath.join(launchDirectory, 'fix_lane2-resume-binding_codex-gpt-6.2-sol-high.json');
    fileSystem.writeFileSync(bindingFilePath, JSON.stringify(checkpointRecord, null, 2), 'utf8');

    // Tráo sang task khác -> chặn ERROR_RESUME_GRANT_MISMATCH trước khi tiêu lượt.
    const wrongTaskResume = spawnSync(process.execPath, [
      resumeCodexThreadScriptPath,
      threadIdentifier, 'gpt-6.2-sol', 'high', promptFilePath,
      '--branch', boundBranchRelativePath,
      '--grant-task', 'resume-task-other',
      '--grant-slot', 'slot-alpha',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(wrongTaskResume.status, 0);
    assert.match(wrongTaskResume.stderr, /ERROR_RESUME_GRANT_MISMATCH/);

    // Tráo sang slot khác trong cùng task -> chặn ERROR_RESUME_GRANT_MISMATCH trước khi tiêu lượt.
    const wrongSlotResume = spawnSync(process.execPath, [
      resumeCodexThreadScriptPath,
      threadIdentifier, 'gpt-6.2-sol', 'high', promptFilePath,
      '--branch', boundBranchRelativePath,
      '--grant-task', 'resume-task-alpha',
      '--grant-slot', 'slot-beta',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(wrongSlotResume.status, 0);
    assert.match(wrongSlotResume.stderr, /ERROR_RESUME_GRANT_MISMATCH/);

    // Checkpoint cũ thiếu taskId/slotId cũng phải bị chặn fail-closed.
    const legacyCheckpointRecord = { ...checkpointRecord };
    delete legacyCheckpointRecord.taskId;
    delete legacyCheckpointRecord.slotId;
    fileSystem.writeFileSync(bindingFilePath, JSON.stringify(legacyCheckpointRecord, null, 2), 'utf8');
    const missingBindingResume = spawnSync(process.execPath, [
      resumeCodexThreadScriptPath,
      threadIdentifier, 'gpt-6.2-sol', 'high', promptFilePath,
      '--branch', boundBranchRelativePath,
      '--grant-task', 'resume-task-alpha',
      '--grant-slot', 'slot-alpha',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(missingBindingResume.status, 0);
    assert.match(missingBindingResume.stderr, /ERROR_RESUME_GRANT_MISMATCH/);

    // Xác minh không có lượt nào bị tiêu oan trong các lần chặn resume.
    assert.equal(checkAssignmentGrantSlot(rootDirectory, 'resume-task-alpha', 'slot-alpha', {
      provider: 'codex', model: 'gpt-6.2-sol', effort: 'high',
    }).slot.consumedTurns, 0);
    assert.equal(checkAssignmentGrantSlot(rootDirectory, 'resume-task-other', 'slot-alpha', {
      provider: 'codex', model: 'gpt-6.2-sol', effort: 'high',
    }).slot.consumedTurns, 0);

    // F-05: Ticket Company chứa ký tự đặc biệt hợp lệ (':', '/') không được làm company-qa sập giữa chừng.
    fileSystem.writeFileSync(filePath.join(rootDirectory, 'special.txt'), 'special-baseline\n', 'utf8');
    const specialTicketDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p1a-special-ticket-'));
    try {
      const specialGrantPath = filePath.join(specialTicketDirectory, 'special-grant.json');
      fileSystem.writeFileSync(specialGrantPath, JSON.stringify({
        ticket: 'company:ticket/01',
        author: 'executor-account',
        qa: 'qa-account',
        ctos: { core: 'cto-account' },
        mergeCto: 'core',
        allowedFiles: ['special.txt'],
        requiredAcceptanceCriteria: [{ id: 'AC-SPECIAL-01', requireRealInteraction: false }],
      }), 'utf8');
      const specialBranchRelativePath = 'agents/branches/fix/lane3-special-ticket/codex-gpt-6.2-sol-high';
      const initializeSpecial = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-init', specialBranchRelativePath, specialGrantPath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
      assert.equal(initializeSpecial.status, 0, initializeSpecial.stderr);
      const specialInitialized = JSON.parse(initializeSpecial.stdout);
      fileSystem.writeFileSync(filePath.join(rootDirectory, specialBranchRelativePath, 'special.txt'), 'special-candidate\n', 'utf8');
      const specialRevision = JSON.parse(spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-revision', specialBranchRelativePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false }).stdout).revision;
      const specialQaToken = fileSystem.readFileSync(specialInitialized.credentials.qa, 'utf8').trim();
      const specialQaEvidencePath = filePath.join(specialTicketDirectory, 'qa-special.md');
      fileSystem.writeFileSync(specialQaEvidencePath, [
        '# QA PASS special ticket',
        '```json acceptance-evidence',
        JSON.stringify({
          candidateRevision: specialRevision,
          acceptanceResults: [{
            id: 'AC-SPECIAL-01',
            status: 'FIX_VERIFIED',
            evidenceLevel: 'INTEGRATION',
            command: 'node --test test_phase1a_grant_and_antiloop.mjs',
            exitCode: 0,
            rawOutputSha256: 'a'.repeat(64),
          }],
        }),
        '```',
        '',
      ].join('\n'), 'utf8');
      const specialQaResult = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-qa', specialBranchRelativePath, specialRevision, 'PASS', specialQaEvidencePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: specialQaToken });
      assert.equal(specialQaResult.status, 0, specialQaResult.stderr);
    } finally {
      fileSystem.rmSync(specialTicketDirectory, { recursive: true, force: true, maxRetries: 3 });
    }
  } finally {
    workspace.cleanup();
  }
});

test('N06 · Sổ nhật ký 5 phương pháp khác nhau & 10 cấp độ chống vòng lặp (BR-024) + giới hạn watchdog', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-ledger-');
  const ledgerFilePath = filePath.join(workspace.temporaryDirectory, 'attempt-ledger.json');
  try {
    const ledger = createRemediationAttemptLedger({ ledgerFilePath, taskIdentifier: 'task-antiloop-01' });

    // Cấp 1 (Workflow): phát hiện chu trình phụ thuộc wait-for-graph.
    const cycleResult = detectWaitForGraphCycle([
      { from: 'lane-alpha', to: 'lane-beta' },
      { from: 'lane-beta', to: 'lane-gamma' },
      { from: 'lane-gamma', to: 'lane-alpha' },
    ]);
    assert.equal(cycleResult.hasCycle, true);
    assert.equal(cycleResult.errorCode, 'ERROR_WORKFLOW_DEPENDENCY_CYCLE');

    // Cấp 2 (Task): phát hiện dao động chéo A <-> B theo tập lỗi failingAcceptanceSetHash.
    const stepOne = ledger.recordCandidateAcceptanceResult({ candidateHash: 'cand-1', failingAcceptanceIds: ['AC-A'] });
    assert.equal(stepOne.oscillationDetected, false);
    const stepTwo = ledger.recordCandidateAcceptanceResult({ candidateHash: 'cand-2', failingAcceptanceIds: ['AC-B'] });
    assert.equal(stepTwo.oscillationDetected, false);
    assert.throws(() => ledger.recordCandidateAcceptanceResult({
      candidateHash: 'cand-3',
      failingAcceptanceIds: ['AC-A'],
    }), /ERROR_ACCEPTANCE_OSCILLATION_DETECTED/);

    // Cấp 3 (Finding): danh tính bất biến, chống lặp chiến lược dù đổi alias/model/agent, RCA tại 2 QA_FAIL, trần cứng 5.
    assert.equal(MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES, 5);
    const baseFinding = {
      findingId: 'F-AUTH-01',
      rootCategory: 'authentication',
      targetScope: 'remote_access',
      symptomKey: 'token-not-revoked-on-disable',
    };
    const strategyOne = {
      rootCauseHypothesis: 'Danh sách token remote không bị xóa khi tắt remote',
      targetLayerOrComponent: 'controllers/remote_access.mjs',
      changeMechanism: 'Thu hồi toàn bộ token theo cờ remote trong hàm disable',
      expectedDiscriminatingOutcome: 'Token remote trả 401 ngay sau khi disable',
    };

    const firstAttempt = ledger.registerRemediationAttempt({
      finding: baseFinding,
      strategy: strategyOne,
      candidateHash: 'hash-r1',
      actorContext: { model: 'gpt-6.2-sol', agent: 'executor-a', grantId: 'grant-1' },
    });
    assert.equal(firstAttempt.distinctStrategyCount, 1);
    ledger.recordAttemptOutcome({
      findingId: baseFinding.findingId,
      attemptIdentifier: firstAttempt.attemptIdentifier,
      outcome: 'QA_FAIL',
      candidateHash: 'hash-r1',
    });

    // Đổi tên finding (alias khác) + đổi model/agent/grant nhưng LẶP CÙNG CHIẾN LƯỢC -> phải bị chặn ngay!
    assert.throws(() => ledger.registerRemediationAttempt({
      finding: { ...baseFinding, findingId: 'F-AUTH-ALIAS-99' },
      strategy: { ...strategyOne },
      candidateHash: 'hash-r2',
      actorContext: { model: 'gemini-4-neon', agent: 'executor-b', grantId: 'grant-2' },
    }), /ERROR_DUPLICATE_REMEDIATION_STRATEGY/);

    // Regression Rerun hợp lệ sau khi candidateHash đổi KHÔNG tiêu thêm slot chiến lược mới.
    const validRerun = ledger.registerRegressionRerun({
      finding: baseFinding,
      candidateHash: 'hash-r1-rebuilt',
      reason: 'Chạy lại hồi quy sau khi cập nhật bản dựng mới',
    });
    assert.equal(validRerun.distinctStrategyCount, 1);

    // Chiến lược 2 cũng QA_FAIL -> tổng 2 QA_FAIL liên tiếp -> bắt buộc RCA Checkpoint trước chiến lược 3!
    const secondAttempt = ledger.registerRemediationAttempt({
      finding: baseFinding,
      strategy: {
        rootCauseHypothesis: 'Token vẫn còn hiệu lực ở middleware HTTP',
        targetLayerOrComponent: 'controllers/hypertext_transfer_protocol_controller.mjs',
        changeMechanism: 'Kiểm tra trạng thái phiên remote trước khi gọi requireOwner',
        expectedDiscriminatingOutcome: 'Middleware trả 401 cho phiên remote đã thu hồi',
      },
      candidateHash: 'hash-r2',
    });
    ledger.recordAttemptOutcome({
      findingId: baseFinding.findingId,
      attemptIdentifier: secondAttempt.attemptIdentifier,
      outcome: 'QA_FAIL',
      candidateHash: 'hash-r2',
    });

    const strategyThree = {
      rootCauseHypothesis: 'Phiên remote chưa gắn nhãn nguồn trong bảng sessions',
      targetLayerOrComponent: 'models/harness_engine.mjs',
      changeMechanism: 'Lưu tập token remote trong engine và xóa hàng loạt trong transaction',
      expectedDiscriminatingOutcome: 'Bảng sessions không còn dòng token remote sau disable',
    };
    assert.throws(() => ledger.registerRemediationAttempt({
      finding: baseFinding,
      strategy: strategyThree,
      candidateHash: 'hash-r3',
    }), /ERROR_ROOT_CAUSE_ANALYSIS_CHECKPOINT_REQUIRED/);

    // Hoàn tất RCA Checkpoint -> mở khóa các chiến lược 3, 4, 5; chiến lược thứ 6 phải chạm trần cứng!
    ledger.recordRootCauseAnalysisCheckpoint({
      findingId: baseFinding.findingId,
      rootCauseSummary: 'Đã đọc log và mã gốc xác định điểm rò ở engine.',
      evidenceReference: 'docs/reviews/rca-f-auth-01.md',
    });
    for (const [index, strategy] of [
      strategyThree,
      {
        rootCauseHypothesis: 'Socket SSE vẫn giữ kết nối sau thu hồi',
        targetLayerOrComponent: 'controllers/event_stream.mjs',
        changeMechanism: 'Đóng chủ động toàn bộ luồng SSE gắn với token remote bị thu hồi',
        expectedDiscriminatingOutcome: 'SSE đóng ngay khi disable Remote Access',
      },
      {
        rootCauseHypothesis: 'Companion server tiếp tục nhận request trước khi đóng hẳn',
        targetLayerOrComponent: 'controllers/remote_access.mjs',
        changeMechanism: 'Gọi closeAllConnections trước khi phát phản hồi tắt Remote',
        expectedDiscriminatingOutcome: 'Không còn socket mở nào trên máy chủ phụ',
      },
    ].entries()) {
      const registered = ledger.registerRemediationAttempt({
        finding: baseFinding,
        strategy,
        candidateHash: `hash-r${index + 3}`,
      });
      assert.equal(registered.distinctStrategyCount, index + 3);
      ledger.recordAttemptOutcome({
        findingId: baseFinding.findingId,
        attemptIdentifier: registered.attemptIdentifier,
        outcome: 'QA_FAIL',
        candidateHash: `hash-r${index + 3}`,
      });
    }

    assert.throws(() => ledger.registerRemediationAttempt({
      finding: baseFinding,
      strategy: {
        rootCauseHypothesis: 'Giả thuyết thứ 6 vượt trần BR-024',
        targetLayerOrComponent: 'src/server.mjs',
        changeMechanism: 'Khởi động lại toàn bộ tiến trình HTTP',
        expectedDiscriminatingOutcome: 'Không được phép vượt quá 5 chiến lược',
      },
      candidateHash: 'hash-r6',
    }), /ERROR_FINDING_STRATEGY_CAP_EXCEEDED/);

    // Cấp 5 (Diagnostic): tối đa 2 lượt/finding.
    assert.equal(MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING, 2);
    ledger.registerDiagnosticAttempt({
      findingId: baseFinding.findingId,
      hypothesisToEliminate: 'Kiểm tra header Authorization',
      discriminatingEvidenceNeeded: 'Log header của yêu cầu 401',
    });
    ledger.registerDiagnosticAttempt({
      findingId: baseFinding.findingId,
      hypothesisToEliminate: 'Kiểm tra trạng thái SQLite sessions',
      discriminatingEvidenceNeeded: 'Số dòng còn lại sau revoke',
    });
    assert.throws(() => ledger.registerDiagnosticAttempt({
      findingId: baseFinding.findingId,
      hypothesisToEliminate: 'Lượt thứ 3 vượt trần',
      discriminatingEvidenceNeeded: 'Phải bị chặn',
    }), /ERROR_DIAGNOSTIC_BUDGET_EXCEEDED/);

    // Cấp 6 (Transient Retry): chặn gắn nhãn transient cho lỗi tất định, giới hạn tối đa 2 lượt.
    assert.throws(() => ledger.registerTransientRetry({
      reasonCode: 'ASSERTION_FAILURE',
    }), /ERROR_NON_TRANSIENT_RETRY_FORBIDDEN/);
    ledger.registerTransientRetry({ reasonCode: 'NETWORK' });
    ledger.registerTransientRetry({ reasonCode: 'TRANSIENT_429' });
    assert.throws(() => ledger.registerTransientRetry({
      reasonCode: 'LOCK_BUSY',
    }), /ERROR_TRANSIENT_RETRY_CAP_EXCEEDED/);

    // Cấp 7 (Worker Restart): tối đa 2 lượt/task + watchdog_runner khóa --max-retries <= 2 & chặn traversal.
    assert.equal(MAXIMUM_WORKER_RESTARTS_PER_TASK, 2);
    assert.equal(MAXIMUM_WATCHDOG_STALL_RESTARTS, 2);
    ledger.registerWorkerRestart({ workerIdentifier: 'worker-1', reason: 'unexpected-exit' });
    ledger.registerWorkerRestart({ workerIdentifier: 'worker-1', reason: 'unexpected-exit' });
    assert.throws(() => ledger.registerWorkerRestart({
      workerIdentifier: 'worker-1',
      reason: 'crash-loop',
    }), /ERROR_WORKER_RESTART_CAP_EXCEEDED/);
    assert.throws(() => parseWatchdogOptions(['run', '--max-retries', '5', '--', 'node', '-v']), /ERROR_WATCHDOG_MAX_RETRIES_EXCEEDED/);
    assert.throws(() => parseWatchdogOptions(['run', '--branch', '../../outside', '--', 'node', '-v']), /ERROR_WATCHDOG_BRANCH_PATH_INVALID/);

    // Cấp 8 (Handoff): chặn ping-pong A -> B -> A khi không có tiến độ mới.
    ledger.registerHandoffHop({ fromIdentifier: 'profile-a', toIdentifier: 'profile-b', hasNewProgress: false });
    assert.throws(() => ledger.registerHandoffHop({
      fromIdentifier: 'profile-b',
      toIdentifier: 'profile-a',
      hasNewProgress: false,
    }), /ERROR_HANDOFF_PING_PONG_BLOCKED/);

    // Cấp 9 (Approval): khử trùng lặp báo cáo theo (blockerId, stateVersion).
    const firstEscalation = ledger.registerApprovalEscalation({ blockerId: 'F-AUTH-01', stateVersion: 5, summary: 'Đã thử đủ 5 cách' });
    assert.equal(firstEscalation.deduplicated, false);
    assert.throws(() => ledger.registerApprovalEscalation({
      blockerId: 'F-AUTH-01',
      stateVersion: 5,
      summary: 'Gửi lặp spam Owner',
    }), /ERROR_APPROVAL_DUPLICATE_BLOCKED/);

    // Cấp 10 (Research & Plan): tối đa 2 vòng phản biện cho cùng 1 planVersion.
    assert.equal(MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS, 2);
    ledger.registerResearchPlanDebateRound({ planVersion: 'v1', summary: 'Vòng 1' });
    ledger.registerResearchPlanDebateRound({ planVersion: 'v1', summary: 'Vòng 2' });
    assert.throws(() => ledger.registerResearchPlanDebateRound({
      planVersion: 'v1',
      summary: 'Vòng 3 vô tận',
    }), /ERROR_RESEARCH_PLAN_DEBATE_CAP_REACHED/);
  } finally {
    workspace.cleanup();
  }
});

test('ADV-01 · Cưỡng chế chống vòng lặp Lõi 1 ngay trong đường thực thi production (company_merge CLI và watchdog_runner)', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-adv01-runtime-');
  const rootDirectory = workspace.temporaryDirectory;
  const externalDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p1a-adv01-ext-'));
  const watchdogScriptPath = filePath.join(
    repositoryRoot,
    '.agents',
    'skills',
    'agent-orchestrate',
    'scripts',
    'watchdog_runner.mjs',
  );
  try {
    fileSystem.writeFileSync(filePath.join(rootDirectory, 'runtime.txt'), 'baseline\n', 'utf8');

    // 1. Cấp 1 trên production CLI: company-init phải chặn đồ thị phụ thuộc có chu trình.
    const cyclicGrantPath = filePath.join(externalDirectory, 'cyclic-grant.json');
    fileSystem.writeFileSync(cyclicGrantPath, JSON.stringify({
      ticket: 'ticket-cyclic-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['runtime.txt'],
      requiredAcceptanceCriteria: [{ id: 'AC-A', requireRealInteraction: false }],
      dependencyEdges: [
        { from: 'lane-a', to: 'lane-b' },
        { from: 'lane-b', to: 'lane-a' },
      ],
    }), 'utf8');
    const cyclicInitializeResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-init', 'agents/branches/fix/lane1-cyclic/codex-gpt-6.2-sol-high', cyclicGrantPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(cyclicInitializeResult.status, 0);
    assert.match(cyclicInitializeResult.stderr, /ERROR_WORKFLOW_DEPENDENCY_CYCLE/);

    // 2. Cấp 2 & Cấp 3 trên production CLI: company-remediation + company-qa + company-rca chặn lặp chiến lược, RCA sau 2 FAIL, trần 5 chiến lược và dao động A<->B.
    const runtimeGrantPath = filePath.join(externalDirectory, 'runtime-grant.json');
    fileSystem.writeFileSync(runtimeGrantPath, JSON.stringify({
      ticket: 'ticket-runtime-antiloop-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['runtime.txt'],
      requiredAcceptanceCriteria: [
        { id: 'AC-A', requireRealInteraction: false },
        { id: 'AC-B', requireRealInteraction: false },
      ],
    }), 'utf8');
    const branchRelativePath = 'agents/branches/fix/lane2-runtime-antiloop/codex-gpt-6.2-sol-high';
    const initializedResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-init', branchRelativePath, runtimeGrantPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(initializedResult.status, 0, initializedResult.stderr);
    const initialized = JSON.parse(initializedResult.stdout);
    const qaCredentialToken = fileSystem.readFileSync(initialized.credentials.qa, 'utf8').trim();
    const branchFilePath = filePath.join(rootDirectory, branchRelativePath, 'runtime.txt');

    /** Ghi nội dung mới cho ứng viên và trả mã revision hiện hành từ CLI. */
    function bumpCandidateRevision(contentText) {
      fileSystem.writeFileSync(branchFilePath, contentText, 'utf8');
      const revisionRun = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-revision', branchRelativePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
      assert.equal(revisionRun.status, 0, revisionRun.stderr);
      return JSON.parse(revisionRun.stdout).revision;
    }

    /** Đăng ký chiến lược khắc phục qua lệnh CLI production company-remediation. */
    function runRemediationRegistration(fileName, payload) {
      const attemptFilePath = filePath.join(externalDirectory, fileName);
      fileSystem.writeFileSync(attemptFilePath, JSON.stringify(payload), 'utf8');
      return spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-remediation', branchRelativePath, attemptFilePath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    }

    const baseFinding = {
      findingId: 'F-RT-01',
      rootCategory: 'state',
      targetScope: 'runtime.txt',
      symptomKey: 'broken-sync',
    };
    const firstStrategy = {
      rootCauseHypothesis: 'Giả thuyết gốc 1',
      targetLayerOrComponent: 'module-a',
      changeMechanism: 'Cơ chế sửa 1',
      expectedDiscriminatingOutcome: 'AC-A đạt',
    };

    // Đăng ký chiến lược 1 -> QA FAIL với AC-A.
    assert.equal(
      runRemediationRegistration('attempt-1.json', { finding: baseFinding, strategy: firstStrategy }).status,
      0,
    );
    const revisionOne = bumpCandidateRevision('round-1\n');
    const qaEvidenceOnePath = filePath.join(externalDirectory, 'qa-fail-a.md');
    fileSystem.writeFileSync(qaEvidenceOnePath, [
      '# QA FAIL 1',
      '```json acceptance-evidence',
      JSON.stringify({ candidateRevision: revisionOne, failingAcceptanceIds: ['AC-A'] }),
      '```',
      '',
    ].join('\n'), 'utf8');
    const qaFailOne = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, revisionOne, 'FAIL', qaEvidenceOnePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.equal(qaFailOne.status, 0, qaFailOne.stderr);

    // Đổi alias finding nhưng lặp cùng chiến lược 1 -> CLI chặn cứng ERROR_DUPLICATE_REMEDIATION_STRATEGY!
    const duplicateRegistration = runRemediationRegistration('attempt-dup.json', {
      finding: { ...baseFinding, findingId: 'F-RT-ALIAS-NEW' },
      strategy: { ...firstStrategy },
    });
    assert.notEqual(duplicateRegistration.status, 0);
    assert.match(duplicateRegistration.stderr, /ERROR_DUPLICATE_REMEDIATION_STRATEGY/);

    // Chiến lược 2 -> QA FAIL lần 2 với AC-B -> chạm cổng RCA Checkpoint.
    assert.equal(
      runRemediationRegistration('attempt-2.json', {
        finding: baseFinding,
        strategy: {
          rootCauseHypothesis: 'Giả thuyết gốc 2',
          targetLayerOrComponent: 'module-b',
          changeMechanism: 'Cơ chế sửa 2',
          expectedDiscriminatingOutcome: 'AC-B đạt',
        },
      }).status,
      0,
    );
    const revisionTwo = bumpCandidateRevision('round-2\n');
    const qaEvidenceTwoPath = filePath.join(externalDirectory, 'qa-fail-b.md');
    fileSystem.writeFileSync(qaEvidenceTwoPath, [
      '# QA FAIL 2',
      '```json acceptance-evidence',
      JSON.stringify({ candidateRevision: revisionTwo, failingAcceptanceIds: ['AC-B'] }),
      '```',
      '',
    ].join('\n'), 'utf8');
    const qaFailTwo = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, revisionTwo, 'FAIL', qaEvidenceTwoPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.equal(qaFailTwo.status, 0, qaFailTwo.stderr);

    // Chiến lược 3 khi chưa chạy company-rca -> bị chặn cứng!
    const blockedBeforeRca = runRemediationRegistration('attempt-3.json', {
      finding: baseFinding,
      strategy: {
        rootCauseHypothesis: 'Giả thuyết gốc 3',
        targetLayerOrComponent: 'module-c',
        changeMechanism: 'Cơ chế sửa 3',
        expectedDiscriminatingOutcome: 'Cả hai AC đạt',
      },
    });
    assert.notEqual(blockedBeforeRca.status, 0);
    assert.match(blockedBeforeRca.stderr, /ERROR_ROOT_CAUSE_ANALYSIS_CHECKPOINT_REQUIRED/);

    // Chạy company-rca -> mở khóa chiến lược 3, 4, 5; chiến lược 6 chạm trần BR-024!
    const rcaRun = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-rca', branchRelativePath, 'F-RT-01',
      'Đã đọc mã gốc và log để xác định điểm nghẽn', 'docs/reviews/rca-runtime.md',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(rcaRun.status, 0, rcaRun.stderr);

    for (const strategyNumber of [3, 4, 5]) {
      const registration = runRemediationRegistration(`attempt-${strategyNumber}.json`, {
        finding: baseFinding,
        strategy: {
          rootCauseHypothesis: `Giả thuyết gốc ${strategyNumber}`,
          targetLayerOrComponent: `module-${strategyNumber}`,
          changeMechanism: `Cơ chế sửa ${strategyNumber}`,
          expectedDiscriminatingOutcome: `Kết quả ${strategyNumber}`,
        },
      });
      assert.equal(registration.status, 0, registration.stderr);
    }
    const sixthRegistration = runRemediationRegistration('attempt-6.json', {
      finding: baseFinding,
      strategy: {
        rootCauseHypothesis: 'Giả thuyết gốc 6 vượt trần',
        targetLayerOrComponent: 'module-6',
        changeMechanism: 'Cơ chế sửa 6',
        expectedDiscriminatingOutcome: 'Phải bị chặn',
      },
    });
    assert.notEqual(sixthRegistration.status, 0);
    assert.match(sixthRegistration.stderr, /ERROR_FINDING_STRATEGY_CAP_EXCEEDED/);

    // Dao động A -> B -> A trên company-qa -> CLI chặn cứng ERROR_ACCEPTANCE_OSCILLATION_DETECTED!
    const revisionThree = bumpCandidateRevision('round-3\n');
    const qaEvidenceThreePath = filePath.join(externalDirectory, 'qa-fail-a-again.md');
    fileSystem.writeFileSync(qaEvidenceThreePath, [
      '# QA FAIL 3 oscillation',
      '```json acceptance-evidence',
      JSON.stringify({ candidateRevision: revisionThree, failingAcceptanceIds: ['AC-A'] }),
      '```',
      '',
    ].join('\n'), 'utf8');
    const oscillationRun = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, revisionThree, 'FAIL', qaEvidenceThreePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.notEqual(oscillationRun.status, 0);
    assert.match(oscillationRun.stderr, /ERROR_ACCEPTANCE_OSCILLATION_DETECTED/);

    // 3. watchdog_runner.mjs tôn trọng autoRestartOnStall=false ở hồ sơ llm ngay cả khi truyền --max-retries 2.
    const stalledWatchdogRun = spawnSync(process.execPath, [
      watchdogScriptPath, 'run',
      '--profile', 'llm',
      '--interval-ms', '150',
      '--max-retries', '2',
      '--',
      process.execPath, '-e', 'setTimeout(() => {}, 10000);',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, timeout: 10_000 });
    assert.equal(stalledWatchdogRun.status, 124);
    const summaryMatch = /\[WATCHDOG_SUMMARY\]\s+(\{.*\})/u.exec(stalledWatchdogRun.stdout);
    assert.ok(summaryMatch, `Missing watchdog summary: ${stalledWatchdogRun.stdout}`);
    const parsedSummary = JSON.parse(summaryMatch[1]);
    assert.equal(parsedSummary.finalStatus, 'STALLED_MID_TASK');
    assert.equal(parsedSummary.attemptsUsed, 1);
    assert.equal(parsedSummary.restartedFromStall.length, 0);
  } finally {
    fileSystem.rmSync(externalDirectory, { recursive: true, force: true, maxRetries: 3 });
    workspace.cleanup();
  }
});
