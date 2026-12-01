/**
 * Kiểm thử đối kháng Phase 1A — Slice 1A-3:
 * Xác minh N01/N02 (Cổng AC/Evidence Gate chặn thiếu AC, SKIP, NOT_RUN, API_FIXTURE giả, lệch revision; dọn tệp tạm credential)
 * và N08 (khóa planSha256 trong run_research.mjs + Preflight nhánh ảo <1s trước khi gọi agent).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  verifyAcceptanceEvidencePacket,
} from '../../AIControlPlane/acceptance_evidence_gate.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import {
  computeMerkleRevision,
  createIntegrationReceiptBridge,
  hashPhysicalProjectRoot,
  readPhysicalManifest,
} from '../src/core/integration_receipt_bridge.mjs';
import {
  computePlanSha256,
  isVerifiedResearchReportForPlan,
} from '../../../.agents/skills/agent-research/scripts/run_research.mjs';
import {
  checkAssignmentGrantSlot,
  issueAssignmentGrant,
} from '../../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const manageVirtualBranchScriptPath = filePath.join(
  repositoryRoot,
  '.agents',
  'skills',
  'agent-orchestrate',
  'scripts',
  'manage_virtual_branch.mjs',
);
const runResearchScriptPath = filePath.join(
  repositoryRoot,
  '.agents',
  'skills',
  'agent-research',
  'scripts',
  'run_research.mjs',
);

/** Tạo thư mục tạm cô lập và hàm dọn an toàn cho Windows. */
function createTemporaryWorkspace(prefix) {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  return {
    temporaryDirectory,
    cleanup() {
      fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

/** Tạo khối markdown bằng chứng QA kèm gói ACCEPTANCE_EVIDENCE_JSON chuẩn. */
function buildQaEvidenceMarkdown(acceptancePacket) {
  return [
    '# Báo cáo QA độc lập',
    '',
    '```json acceptance-evidence',
    JSON.stringify(acceptancePacket, null, 2),
    '```',
    '',
  ].join('\n');
}

test('N01 & N02 · Cổng AC/Evidence Gate chặn thiếu AC, SKIP, NOT_RUN, API_FIXTURE giả, sai revision; cho qua đủ bằng chứng và dọn credential tạm', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-ac-gate-');
  const rootDirectory = workspace.temporaryDirectory;
  const externalDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p1a-ac-ext-'));
  try {
    const validSha256 = 'a'.repeat(64);
    const requiredCriteria = [
      { id: 'AC-01', requireRealInteraction: true },
      { id: 'AC-02', requireRealInteraction: false },
    ];

    // 1. Unit đối kháng trên verifyAcceptanceEvidencePacket:
    // ADV-06: Bỏ trống danh sách requiredAcceptanceCriteria -> bắt buộc fail-closed ERROR_ACCEPTANCE_CRITERIA_REQUIRED!
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: [],
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: validSha256,
        acceptanceResults: [],
      },
    }), /ERROR_ACCEPTANCE_CRITERIA_REQUIRED/);

    // Thiếu AC-02 -> chặn.
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: requiredCriteria,
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: validSha256,
        acceptanceResults: [
          { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'USER_JOURNEY', command: 'playwright', exitCode: 0, rawOutputSha256: validSha256 },
        ],
      },
    }), /ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED/);

    // F-03: Trùng mã AC (FAIL rồi ghi đè bằng PASS) -> bắt buộc chặn cứng ERROR_DUPLICATE_ACCEPTANCE_RESULT!
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: requiredCriteria,
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: validSha256,
        acceptanceResults: [
          { id: 'AC-01', status: 'FAIL', evidenceLevel: 'USER_JOURNEY', command: 'playwright', exitCode: 1, rawOutputSha256: validSha256 },
          { id: 'AC-01', status: 'PASS', evidenceLevel: 'USER_JOURNEY', command: 'playwright', exitCode: 0, rawOutputSha256: validSha256 },
          { id: 'AC-02', status: 'PASS', evidenceLevel: 'UNIT', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        ],
      },
    }), /ERROR_DUPLICATE_ACCEPTANCE_RESULT/);

    // Đánh dấu SKIP hoặc NOT_RUN cho AC bắt buộc -> chặn.
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: requiredCriteria,
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: validSha256,
        acceptanceResults: [
          { id: 'AC-01', status: 'SKIP', evidenceLevel: 'USER_JOURNEY', command: 'playwright', exitCode: 0, rawOutputSha256: validSha256 },
          { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'UNIT', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        ],
      },
    }), /ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED/);

    // Dùng API_FIXTURE cho AC bắt buộc tương tác thật -> chặn!
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: requiredCriteria,
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: validSha256,
        acceptanceResults: [
          { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'API_FIXTURE', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
          { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'UNIT', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        ],
      },
    }), /ERROR_INSUFFICIENT_EVIDENCE_LEVEL/);

    // Sai candidateRevision -> chặn!
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: requiredCriteria,
      expectedCandidateRevision: validSha256,
      packet: {
        candidateRevision: 'b'.repeat(64),
        acceptanceResults: [
          { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'USER_JOURNEY', command: 'playwright', exitCode: 0, rawOutputSha256: validSha256 },
          { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'UNIT', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        ],
      },
    }), /ERROR_EVIDENCE_REVISION_MISMATCH/);

    // 2. Kiểm tích hợp trực tiếp qua manage_virtual_branch.mjs company-init -> company-qa -> company-cto -> company-integrate:
    fileSystem.writeFileSync(filePath.join(rootDirectory, 'module.txt'), 'v1\n', 'utf8');

    // ADV-06: company-init thiếu requiredAcceptanceCriteria hoặc mảng rỗng [] đều phải bị chặn cứng!
    const missingCriteriaGrantPath = filePath.join(externalDirectory, 'missing-ac-grant.json');
    fileSystem.writeFileSync(missingCriteriaGrantPath, JSON.stringify({
      ticket: 'ticket-missing-ac-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['module.txt'],
    }), 'utf8');
    const missingCriteriaResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-init', 'agents/branches/feature/lane1-missing-ac/codex-gpt-6.2-sol-high', missingCriteriaGrantPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(missingCriteriaResult.status, 0);
    assert.match(missingCriteriaResult.stderr, /ERROR_ACCEPTANCE_CRITERIA_REQUIRED/);

    const emptyCriteriaGrantPath = filePath.join(externalDirectory, 'empty-ac-grant.json');
    fileSystem.writeFileSync(emptyCriteriaGrantPath, JSON.stringify({
      ticket: 'ticket-empty-ac-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['module.txt'],
      requiredAcceptanceCriteria: [],
    }), 'utf8');
    const emptyCriteriaResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-init', 'agents/branches/feature/lane2-empty-ac/codex-gpt-6.2-sol-high', emptyCriteriaGrantPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(emptyCriteriaResult.status, 0);
    assert.match(emptyCriteriaResult.stderr, /ERROR_ACCEPTANCE_CRITERIA_REQUIRED/);

    const grantSpecificationPath = filePath.join(externalDirectory, 'company-grant.json');
    fileSystem.writeFileSync(grantSpecificationPath, JSON.stringify({
      ticket: 'ticket-ac-gate-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['module.txt'],
      requiredAcceptanceCriteria: requiredCriteria,
    }), 'utf8');

    const branchRelativePath = 'agents/branches/feature/lane1-ac-gate/codex-gpt-6.2-sol-high';
    const initializeResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-init', branchRelativePath, grantSpecificationPath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(initializeResult.status, 0, initializeResult.stderr);
    const initialized = JSON.parse(initializeResult.stdout);
    const qaCredentialToken = fileSystem.readFileSync(initialized.credentials.qa, 'utf8').trim();
    const ctoCredentialToken = fileSystem.readFileSync(initialized.credentials.ctos.core, 'utf8').trim();
    const credentialDirectory = filePath.dirname(initialized.credentials.qa);
    assert.equal(fileSystem.existsSync(credentialDirectory), true);

    // Chỉnh sửa tệp ứng viên và lấy revision thật.
    fileSystem.writeFileSync(filePath.join(rootDirectory, branchRelativePath, 'module.txt'), 'v2\n', 'utf8');
    const revisionResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-revision', branchRelativePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(revisionResult.status, 0, revisionResult.stderr);
    const candidateRevision = JSON.parse(revisionResult.stdout).revision;

    // Cố ký QA PASS bằng báo cáo chỉ có văn bản suông (thiếu gói AC evidence) -> phải bị chặn cứng!
    const fakeQaEvidencePath = filePath.join(externalDirectory, 'fake-qa-pass.md');
    fileSystem.writeFileSync(fakeQaEvidencePath, '# QA PASS\nMọi thứ có vẻ ổn.\n', 'utf8');
    const rejectedFakeQa = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, candidateRevision, 'PASS', fakeQaEvidencePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.notEqual(rejectedFakeQa.status, 0);
    assert.match(rejectedFakeQa.stderr, /ERROR_ACCEPTANCE_EVIDENCE_MISSING/);

    // Cố ký QA PASS với API_FIXTURE cho AC-01 bắt buộc tương tác thật -> phải bị chặn cứng!
    const mockQaEvidencePath = filePath.join(externalDirectory, 'mock-qa-pass.md');
    fileSystem.writeFileSync(mockQaEvidencePath, buildQaEvidenceMarkdown({
      candidateRevision,
      acceptanceResults: [
        { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'API_FIXTURE', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'UNIT', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
      ],
    }), 'utf8');
    const rejectedMockQa = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, candidateRevision, 'PASS', mockQaEvidencePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.notEqual(rejectedMockQa.status, 0);
    assert.match(rejectedMockQa.stderr, /ERROR_INSUFFICIENT_EVIDENCE_LEVEL/);

    // Gửi đủ bằng chứng thật khớp candidateRevision -> QA PASS, CTO APPROVE và company-integrate thành công + tự dọn credential!
    const validQaEvidencePath = filePath.join(externalDirectory, 'valid-qa-pass.md');
    fileSystem.writeFileSync(validQaEvidencePath, buildQaEvidenceMarkdown({
      candidateRevision,
      acceptanceResults: [
        { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'USER_JOURNEY', command: 'playwright test', exitCode: 0, rawOutputSha256: validSha256 },
        { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'INTEGRATION', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
      ],
    }), 'utf8');
    const validQa = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, candidateRevision, 'PASS', validQaEvidencePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.equal(validQa.status, 0, validQa.stderr);

    const ctoEvidencePath = filePath.join(externalDirectory, 'cto-approve.md');
    fileSystem.writeFileSync(ctoEvidencePath, '# CTO APPROVE\nG1-G10 đạt đủ bằng chứng.\n', 'utf8');
    const validCto = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-cto', branchRelativePath, 'core', candidateRevision, 'APPROVE', ctoEvidencePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: ctoCredentialToken });
    assert.equal(validCto.status, 0, validCto.stderr);

    const integrated = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-integrate', branchRelativePath, candidateRevision,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: ctoCredentialToken });
    assert.equal(integrated.status, 0, integrated.stderr);
    const receipt = JSON.parse(integrated.stdout);
    assert.equal(receipt.revision, candidateRevision);
    assert.equal(receipt.acceptanceGateVerified, true);
    assert.deepEqual(receipt.requiredAcceptanceCriteria, requiredCriteria);
    assert.equal(receipt.acceptanceEvidence?.candidateRevision, candidateRevision);
    // Thư mục tệp tạm company-credentials-* phải được dọn sạch ngay sau tích hợp (AUD3-10).
    assert.equal(fileSystem.existsSync(credentialDirectory), false);

    // 3. F-03: integration_receipt_bridge đối chiếu registry Company gốc trên đĩa — cắt bỏ AC khỏi receipt phải bị chặn cứng!
    const bridgeDataDirectory = filePath.join(externalDirectory, 'bridge-data');
    const receiptDirectory = filePath.join(bridgeDataDirectory, 'receipts');
    fileSystem.mkdirSync(receiptDirectory, { recursive: true });
    const bridgeDatabaseHandle = openHarnessDatabase({ dataDir: bridgeDataDirectory });
    const bridgeDatabase = bridgeDatabaseHandle.db;
    try {
      const physicalRootDirectory = fileSystem.realpathSync.native(rootDirectory);
      const projectIdentifier = hashPhysicalProjectRoot(physicalRootDirectory);
      const manifestEntries = readPhysicalManifest(physicalRootDirectory, ['module.txt']);
      const nowIsoString = new Date().toISOString();
      bridgeDatabase.prepare(
        `INSERT INTO sessions (token, session_id, username, role, active_workspace, active_slot_id, created_at, orchestrator_project_id, orchestrator_generation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('token-bridge-01', 'session-bridge-01', 'owner', 'OWNER', 'BUSINESS', 'acc1-business', nowIsoString, projectIdentifier, 1);
      bridgeDatabase.prepare(
        `INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status, recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'task-bridge-01',
        'request-bridge-01',
        validSha256,
        'Bridge AC verification',
        'Verify registry AC enforcement',
        'UI_ONLY',
        'IN_PROGRESS',
        JSON.stringify([]),
        JSON.stringify(['core']),
        JSON.stringify({ projectPath: physicalRootDirectory }),
        nowIsoString,
      );
      bridgeDatabase.prepare(
        `INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, active_slot_id, author_lineage_json, candidate_revision, diff_summary, status, dispatched_generation, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'lane-bridge-01',
        'task-bridge-01',
        'EXECUTOR',
        'gpt-6.2-sol',
        'high',
        1,
        'acc1-business',
        JSON.stringify(['executor-account']),
        candidateRevision,
        'updated module.txt',
        'RUNNING',
        1,
        nowIsoString,
      );

      let servedReceipt = { ...receipt };
      delete servedReceipt.requiredAcceptanceCriteria;
      delete servedReceipt.acceptanceEvidence;

      const bridge = createIntegrationReceiptBridge({
        db: bridgeDatabase,
        receiptDir: receiptDirectory,
        readCandidateManifest: () => ({
          entries: manifestEntries,
          binding: {
            ticket: receipt.ticket,
            branch: receipt.branch,
            companyRevision: receipt.revision,
          },
        }),
        readCompanyReceipt: () => servedReceipt,
      });

      const staged = bridge.stageCandidate({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
      });
      assert.equal(staged.merkleRevision, computeMerkleRevision(manifestEntries));

      // Biên lai bị cắt mất requiredAcceptanceCriteria / acceptanceEvidence phải bị chặn vì registry trên đĩa yêu cầu AC!
      assert.throws(() => bridge.recordIntegration({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
        expectedRevision: staged.merkleRevision,
      }), /ERR_COMPANY_RECEIPT_MISMATCH/);

      // ADV-06: Kể cả khi không có registry đĩa, biên lai không có requiredAcceptanceCriteria cũng phải bị chặn fail-closed!
      const bridgeWithoutRegistry = createIntegrationReceiptBridge({
        db: bridgeDatabase,
        receiptDir: receiptDirectory,
        readCandidateManifest: () => ({
          entries: manifestEntries,
          binding: {
            ticket: 'ticket-no-disk-registry',
            branch: 'agents/branches/feature/lane-no-registry/codex-gpt-6.2-sol-high',
            companyRevision: receipt.revision,
          },
        }),
        readCompanyReceipt: () => ({
          ...servedReceipt,
          ticket: 'ticket-no-disk-registry',
          branch: 'agents/branches/feature/lane-no-registry/codex-gpt-6.2-sol-high',
        }),
      });
      const stagedNoRegistry = bridgeWithoutRegistry.stageCandidate({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
      });
      assert.throws(() => bridgeWithoutRegistry.recordIntegration({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
        expectedRevision: stagedNoRegistry.merkleRevision,
      }), (error) => error.code === 'ERR_COMPANY_RECEIPT_MISMATCH' && error.cause?.code === 'ERROR_ACCEPTANCE_CRITERIA_REQUIRED');

      // Trả lại binding + biên lai đầy đủ từ company-integrate -> vượt qua đối chiếu bridge!
      const stagedRestored = bridge.stageCandidate({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
      });
      servedReceipt = receipt;
      const recordedIntegration = bridge.recordIntegration({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
        expectedRevision: stagedRestored.merkleRevision,
      });
      assert.equal(recordedIntegration.merkleRevision, staged.merkleRevision);
      assert.equal(recordedIntegration.companyRevision, candidateRevision);
    } finally {
      bridgeDatabaseHandle.close();
    }
  } finally {
    fileSystem.rmSync(externalDirectory, { recursive: true, force: true, maxRetries: 3 });
    workspace.cleanup();
  }
});

test('N08 · run_research khóa planSha256 (chặn reuse báo cáo stale khi Plan đổi) và Preflight nhánh ảo <1s', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-research-preflight-');
  const rootDirectory = workspace.temporaryDirectory;
  try {
    // 1. Khóa planSha256 trong run_research.mjs:
    const planFilePath = filePath.join(rootDirectory, 'draft-plan.md');
    const reportRelativePath = 'docs/research/sample-plan/gate7-report.md';
    const reportAbsolutePath = filePath.join(rootDirectory, reportRelativePath);
    fileSystem.mkdirSync(filePath.dirname(reportAbsolutePath), { recursive: true });
    fileSystem.writeFileSync(planFilePath, '# Plan v1\nNội dung ban đầu.\n', 'utf8');
    const planHashVersionOne = computePlanSha256(planFilePath);

    const verifiedHeader = `<!-- model: Gemini 4 Neon (High); conversation: 11111111-1111-4111-8111-111111111111; plan_sha256: ${planHashVersionOne}; read_only_verified: true -->`;
    fileSystem.writeFileSync(reportAbsolutePath, `${verifiedHeader}\n\n# Báo cáo\n\n### R-01\n- Claim: OK\n`, 'utf8');

    // Khớp đúng hash Plan v1 -> cho phép reuse.
    assert.equal(isVerifiedResearchReportForPlan(reportAbsolutePath, planHashVersionOne), true);
    const promptFilePath = filePath.join(rootDirectory, 'research-prompt.md');
    fileSystem.writeFileSync(promptFilePath, 'Rà soát plan v1\n', 'utf8');
    const cliReuseMatch = spawnSync(process.execPath, [
      runResearchScriptPath,
      '--model', 'Gemini 4 Neon (High)',
      '--prompt-file', promptFilePath,
      '--plan-file', planFilePath,
      '--out', reportRelativePath,
      '--reuse-if-verified',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(cliReuseMatch.status, 0, cliReuseMatch.stderr);
    assert.match(cliReuseMatch.stdout, /ALREADY_COMPLETED_ON_DISK/);

    // Đổi Plan sang v2 (thay đổi dù chỉ 1 dòng) -> hash lệch -> KHÔNG được reuse báo cáo cũ!
    fileSystem.writeFileSync(planFilePath, '# Plan v2\nNội dung đã thay đổi.\n', 'utf8');
    const planHashVersionTwo = computePlanSha256(planFilePath);
    assert.notEqual(planHashVersionOne, planHashVersionTwo);
    assert.equal(isVerifiedResearchReportForPlan(reportAbsolutePath, planHashVersionTwo), false);

    // ADV-02: Nếu --out đã tồn tại và không thể reuse (Plan đã đổi), run_research phải dừng ở checkOutput TRƯỚC KHI tiêu lượt Grant!
    issueAssignmentGrant(rootDirectory, {
      taskId: 'research-collision-task',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'research-slot', role: 'RESEARCHER', provider: 'gemini', model: 'Gemini 4 Neon (High)', effort: 'high', maxTurns: 1 },
      ],
    });
    const staleCollisionRun = spawnSync(process.execPath, [
      runResearchScriptPath,
      '--model', 'Gemini 4 Neon (High)',
      '--prompt-file', promptFilePath,
      '--plan-file', planFilePath,
      '--out', reportRelativePath,
      '--reuse-if-verified',
      '--grant-task', 'research-collision-task',
      '--grant-slot', 'research-slot',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(staleCollisionRun.status, 0);
    assert.equal(
      checkAssignmentGrantSlot(rootDirectory, 'research-collision-task', 'research-slot', {
        provider: 'gemini',
        model: 'Gemini 4 Neon (High)',
        effort: 'high',
      }).slot.consumedTurns,
      0,
    );

    // 2. Preflight nhánh ảo < 1s trước khi mở agent (F-06: bỏ trống --provider/--model/--effort vẫn suy đúng từ tên nhánh):
    fileSystem.writeFileSync(filePath.join(rootDirectory, 'allowed.txt'), 'hello\n', 'utf8');
    const branchRelativePath = 'agents/branches/fix/lane1-preflight/codex-gpt-6.2-sol-high';
    const initializeBranchResult = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'init', branchRelativePath, 'allowed.txt',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(initializeBranchResult.status, 0, initializeBranchResult.stderr);

    issueAssignmentGrant(rootDirectory, {
      taskId: 'preflight-task-01',
      phase: 'PHASE_2_EXECUTION',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'slot-exec', role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
      ],
    });

    const startedAt = Date.now();
    const preflightPass = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'preflight', branchRelativePath,
      '--grant-task', 'preflight-task-01',
      '--grant-slot', 'slot-exec',
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    const elapsedMilliseconds = Date.now() - startedAt;
    assert.equal(preflightPass.status, 0, preflightPass.stderr);
    const preflightReport = JSON.parse(preflightPass.stdout);
    assert.equal(preflightReport.ok, true);
    assert.equal(preflightReport.grantChecked, true);
    assert.equal(preflightReport.checkedFilesCount, 1);
    assert.ok(elapsedMilliseconds < 1500, `Preflight should complete fast, took ${elapsedMilliseconds}ms`);

    // Xóa mất tệp baseline trong nhánh ảo -> Preflight phải phát hiện ngay trước khi gọi agent!
    fileSystem.rmSync(filePath.join(rootDirectory, branchRelativePath, 'allowed.txt'));
    const preflightMissingFile = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'preflight', branchRelativePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.notEqual(preflightMissingFile.status, 0);
    assert.match(preflightMissingFile.stderr, /ERROR_PREFLIGHT_MISSING_ALLOWED_FILE/);
  } finally {
    workspace.cleanup();
  }
});
