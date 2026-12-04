/**
 * Kiểm thử đối kháng Phase 1A — Slice 1A-3:
 * Xác minh N01/N02 (Cổng AC/Evidence Gate chặn thiếu AC, SKIP, NOT_RUN, API_FIXTURE giả, lệch revision; dọn tệp tạm credential)
 * và N08 (khóa planSha256 trong run_research.mjs + Preflight nhánh ảo <1s trước khi gọi agent).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  normalizeRequiredAcceptanceCriteria,
  runAcceptanceEvidenceGate,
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
const acceptanceGateScriptPath = filePath.join(repositoryRoot, 'Tools', 'AIControlPlane', 'acceptance_evidence_gate.mjs');
const stageAcceptanceCriteria = [
  { id: 'STAGE31-CODEX-ADD', requiredVerifierKinds: ['CLI_PROCESS_E2E'] },
  { id: 'STAGE31-DOCTOR-GIT', requiredVerifierKinds: ['CLI_PROCESS_E2E'] },
  { id: 'STAGE31-LOCAL-ACCOUNTS', requiredVerifierKinds: ['WEB_REAL_SERVER_SMOKE'] },
  { id: 'STAGE31-ANTIGRAVITY-LINK-USAGE', requiredVerifierKinds: ['WEB_REAL_SERVER_SMOKE'] },
  { id: 'STAGE31-ROLE-ROUTING-F5', requiredVerifierKinds: ['WEB_REAL_SERVER_SMOKE'] },
  { id: 'STAGE31-FAVICON-REMOTE', requiredVerifierKinds: ['VISUAL_PARITY', 'WEB_REAL_SERVER_SMOKE'] },
].map((criterion) => ({ ...criterion, requiredEnvironment: 'REAL_RUNTIME', requireRealInteraction: true }));
const dedicatedServerCriterion = {
  id: 'UNITY-SERVER-START', requiredEnvironment: 'REAL_RUNTIME', requireRealInteraction: true,
  requiredVerifierKinds: ['UNITY_DEDICATED_SERVER'],
};

// Mọi dòng AC vẫn PASS khi thay đổi khai báo cấp gói để kiểm riêng lỗi R6-01.
const rejectedPacketDeclarations = [
  [{ status: ' mock_verified ' }, 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME'],
  [{ status: 'ENV_UNAVAILABLE' }, 'ERROR_ENVIRONMENT_UNAVAILABLE_CANNOT_PASS'],
  [{ status: 'ADVISORY' }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ status: 'PARTIAL' }, 'ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS'],
  [{ status: 'FAIL' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: 'NOT_RUN' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: 'UAT_PENDING' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: '' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: ['PASS'] }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: null }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: 'FIX_VERIFIED' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ status: 'FULL_ACCEPTED' }, 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED'],
  [{ bypassRequested: true }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
  [{ executionContext: { bypassRequested: true } }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
  [{ waivedCriteria: true }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ waivedCriteria: {} }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ waivedCriteria: null }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ downgradedToAdvisory: true }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ downgradedToAdvisory: 'invalid' }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
  [{ downgradedToAdvisory: null }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
];

/**
 * Dựng dữ liệu hồi quy cổng theo sáu hành vi đã kiểm ở Chặng 3.1.
 * @param {string} candidateRevision Mã ứng viên của fixture, cũng dùng làm hash đầu ra mẫu.
 * @returns {object} Gói dữ liệu mô phỏng để kiểm cổng. Các lệnh bên trong chỉ là nhãn fixture.
 */
function buildStageAcceptancePacket(candidateRevision) {
  return {
    candidateRevision,
    acceptanceResults: stageAcceptanceCriteria.map(({ id, requiredVerifierKinds: [verifierKind] }) => ({
      id, status: 'PASS', verifierKind, environmentKind: 'REAL_SERVER_UNMOCKED',
      evidenceLevel: verifierKind === 'VISUAL_PARITY' ? 'VISUAL_PARITY_REAL' : 'E2E_REAL',
      command: 'fixture: ' + id, exitCode: 0, rawOutputSha256: candidateRevision,
    })),
  };
}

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

test('A23 · Hệ thống chặn sáu dạng nghiệm thu sai và chấp nhận verifier đúng dự án', () => {
  const candidateRevision = 'c'.repeat(64);
  const packet = buildStageAcceptancePacket(candidateRevision);
  const verify = (changes = {}) => verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: stageAcceptanceCriteria, expectedCandidateRevision: candidateRevision,
    packet: { ...packet, ...changes },
  });
  const patchResult = (identifier, resultChanges) => packet.acceptanceResults.map((entry) =>
    entry.id === identifier ? { ...entry, ...resultChanges } : entry);
  const downgradeError = 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN';
  const partialError = 'ERROR_PARTIAL_EVIDENCE_CANNOT_CLAIM_FULL_PASS';
  const mockError = 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME';
  const bypassError = 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN';
  const unsatisfiedError = 'ERROR_ACCEPTANCE_CRITERIA_UNSATISFIED';

  const rejectedCases = [
    [{ acceptanceResults: patchResult('STAGE31-CODEX-ADD', { status: 'ENV_UNAVAILABLE' }) }, 'ERROR_ENVIRONMENT_UNAVAILABLE_CANNOT_PASS'],
    [{ acceptanceResults: patchResult('STAGE31-CODEX-ADD', { status: 'MOCK_VERIFIED' }) }, mockError],
    [{ acceptanceResults: patchResult('STAGE31-LOCAL-ACCOUNTS', { status: 'PARTIAL' }) }, partialError],
    [{ partialMerge: true }, partialError],
    [{ scopeSummary: { isPartial: true } }, partialError],
    [{ acceptanceResults: patchResult('STAGE31-ROLE-ROUTING-F5', { status: 'FAIL' }) }, unsatisfiedError],
    [{ acceptanceResults: patchResult('STAGE31-ROLE-ROUTING-F5', { status: 'ADVISORY' }) }, downgradeError],
    [{ acceptanceResults: patchResult('STAGE31-ROLE-ROUTING-F5', { status: 'DOWNGRADED' }) }, downgradeError],
    [{ acceptanceResults: patchResult('STAGE31-ROLE-ROUTING-F5', { status: 'WAIVED' }) }, downgradeError],
    [{ waivedCriteria: ['stage31-role-routing-f5'] }, downgradeError],
    [{ downgradedToAdvisory: [{ id: 'STAGE31-ROLE-ROUTING-F5' }] }, downgradeError],
    [{ acceptanceResults: patchResult('STAGE31-LOCAL-ACCOUNTS', { environmentKind: 'MOCKED_FIXTURE' }) }, mockError],
    [{ acceptanceResults: patchResult('STAGE31-LOCAL-ACCOUNTS', { environmentKind: 'API_FIXTURE' }) }, mockError],
    [{ acceptanceResults: patchResult('STAGE31-LOCAL-ACCOUNTS', { environmentKind: undefined }) }, mockError],
    [{ acceptanceResults: patchResult('STAGE31-LOCAL-ACCOUNTS', { evidenceLevel: 'API_FIXTURE' }) }, mockError],
    [{ track: 'fast', bypassMandatoryGates: true }, bypassError],
    [{ customRole: 'REVIEW_CUSTOM', skipGate: true }, bypassError],
    [{ providerSwitched: true, trackBypass: true }, bypassError],
    [{ resumed: true, executionContext: { bypassReason: 'reused report' } }, bypassError],
    [{ track: 'fast', acceptanceResults: packet.acceptanceResults.slice(1) }, bypassError],
    [{ acceptanceResults: patchResult('STAGE31-ROLE-ROUTING-F5', { status: 'UAT_PENDING' }) }, unsatisfiedError],
  ];
  // Giữ các mục còn lại ở trạng thái đạt để mỗi ca chỉ kiểm điều kiện bị thay đổi.
  for (const [packetChanges, errorCode] of rejectedCases) {
    assert.throws(() => verify(packetChanges), { code: errorCode });
  }

  const accepted = verify({ track: 'fast', customRole: 'REVIEW_CUSTOM', providerSwitched: true, resumed: true });
  assert.equal(accepted.verified, true);
  assert.deepEqual(accepted.verifiedCriteriaIds, stageAcceptanceCriteria.map(({ id }) => id));
  assert.equal(accepted.scopeSummary.isPartial, false);

  const serverResult = {
    id: dedicatedServerCriterion.id, status: 'PASS', environmentKind: 'REAL_UNITY_DEDICATED_SERVER',
    verifierKind: 'UNITY_DEDICATED_SERVER', evidenceLevel: 'UNITY_DEDICATED_SERVER_REAL',
    command: 'fixture: start Dedicated Server', exitCode: 0, rawOutputSha256: candidateRevision,
  };
  const optionalCriterion = { id: 'UNITY-OPTIONAL', mandatory: false };
  const verifyServer = (verifierKind) => verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: [dedicatedServerCriterion, optionalCriterion], expectedCandidateRevision: candidateRevision,
    packet: { candidateRevision, acceptanceResults: [{ ...serverResult, verifierKind }],
      downgradedToAdvisory: [optionalCriterion.id] },
  });
  assert.throws(() => verifyServer('WEB_BROWSER_E2E'), { code: 'ERROR_VERIFIER_KIND_MISMATCH' });
  assert.throws(() => verifyServer('UNIT_TEST'), { code: 'ERROR_VERIFIER_KIND_MISMATCH' });
  const verifiedServer = verifyServer('UNITY_DEDICATED_SERVER');
  assert.deepEqual(verifiedServer.verifiedCriteriaIds, [dedicatedServerCriterion.id]);
  assert.deepEqual(verifiedServer.scopeSummary.optionalCriteriaIds, [optionalCriterion.id]);

  // Mỗi cấu hình sai phải bị phát hiện trước khi xem gói kết quả.
  for (const invalidCriterion of [
    { id: 1 }, { id: 'WRONG-ENV', requiredEnvironment: 'EMULATED' },
    { id: 'WRONG-VERIFIER', requiredVerifierKinds: ['PLAYWRIGHT'] }, { id: 'WRONG-ARRAY', requiredVerifierKinds: 'UNIT_TEST' },
  ]) {
    assert.throws(() => normalizeRequiredAcceptanceCriteria([invalidCriterion]), { code: 'ERROR_INVALID_ACCEPTANCE_CRITERIA_SPEC' });
  }
});

test('R6-01 · Cổng và CLI từ chối khai báo cấp gói hoặc AC dù mọi kết quả đều PASS', async (testContext) => {
  const workspace = createTemporaryWorkspace('harness-r8-packet-');
  const candidateRevision = 'd'.repeat(64);
  const stagePacket = buildStageAcceptancePacket(candidateRevision);
  const criteriaPath = filePath.join(workspace.temporaryDirectory, 'criteria.json');
  const evidencePath = filePath.join(workspace.temporaryDirectory, 'evidence.json');
  const rawOutputPath = filePath.join(workspace.temporaryDirectory, 'artifact.log');
  const rawOutputBytes = Buffer.from('Dữ liệu kiểm SHA-256 cho R6-01\n');
  const rawOutputSha256 = createHash('sha256').update(rawOutputBytes).digest('hex');
  const basePacket = {
    ...stagePacket,
    acceptanceResults: stagePacket.acceptanceResults.map((result) => ({ ...result, rawOutputPath, rawOutputSha256 })),
  };
  const output = testContext.mock.method(console, 'log', () => {});
  const commandArguments = ['--criteria', criteriaPath, '--evidence', evidencePath, '--revision', candidateRevision,
    '--verify-artifacts'];
  /** Buộc cổng lõi đối chiếu tệp đầu ra cho mọi tiêu chí, giống cờ của CLI. */
  const verify = (packet) => verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: stageAcceptanceCriteria, expectedCandidateRevision: candidateRevision, packet,
    verifyRawOutputArtifacts: true,
  });
  try {
    fileSystem.writeFileSync(criteriaPath, JSON.stringify(stageAcceptanceCriteria));
    fileSystem.writeFileSync(rawOutputPath, rawOutputBytes);
    // Kiểm trên cả gói và từng dòng bắt buộc. Mỗi ca tự báo lỗi để một ca RED không che các ca còn lại.
    for (const [changes, errorCode] of [
      ...rejectedPacketDeclarations,
      [{ acceptanceResults: [{ ...basePacket.acceptanceResults[0], bypassRequested: true },
        ...basePacket.acceptanceResults.slice(1)] }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
      [{ acceptanceResults: [{ ...basePacket.acceptanceResults[0], skipGate: true },
        ...basePacket.acceptanceResults.slice(1)] }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
      [{ acceptanceResults: [{ ...basePacket.acceptanceResults[0], downgradedToAdvisory: true },
        ...basePacket.acceptanceResults.slice(1)] }, 'ERROR_MANDATORY_CRITERION_DOWNGRADE_FORBIDDEN'],
    ]) {
      const description = changes.acceptanceResults
        ? Object.keys(changes.acceptanceResults[0]).at(-1)
        : JSON.stringify(changes);
      await testContext.test(description, () => {
        const packet = { ...basePacket, ...changes };
        fileSystem.writeFileSync(evidencePath, JSON.stringify(packet));
        const exitStatus = runAcceptanceEvidenceGate(commandArguments);
        assert.throws(() => verify(packet), { code: errorCode });
        assert.equal(exitStatus, 1);
        assert.equal(JSON.parse(output.mock.calls.at(-1).arguments[0]).errorCode, errorCode);
      });
    }

    const uatPendingItems = ['F-05 · native dialog', 'OAuth thật'];
    // Mỗi gói đạt phải xác minh đủ tệp và giữ thứ tự các mục UAT cần Owner kiểm tiếp.
    for (const [description, changes] of [
      ['Gói PASS', { status: 'PASS' }],
      ['Gói bỏ trống cả ba trường', {}],
      ['Gói có cả ba trường mang giá trị undefined', {
        status: undefined, waivedCriteria: undefined, downgradedToAdvisory: undefined,
      }],
      ['Gói chuẩn hóa PASS và chấp nhận trạng thái Phase 1A ở dòng AC', {
        status: ' pass ', waivedCriteria: [], downgradedToAdvisory: [],
        acceptanceResults: basePacket.acceptanceResults.map((result, index) => ({
          ...result, status: ['FIX_VERIFIED', 'FULL_ACCEPTED'][index] ?? result.status,
        })),
      }],
    ]) {
      await testContext.test(description, () => {
        const packet = { ...basePacket, ...changes,
          scopeSummary: { uatPendingItems: [uatPendingItems[0], '', null, '   ', uatPendingItems[1]] } };
        fileSystem.writeFileSync(evidencePath, JSON.stringify(packet));
        assert.equal(runAcceptanceEvidenceGate(commandArguments), 0);
        const result = verify(packet);
        const response = JSON.parse(output.mock.calls.at(-1).arguments[0]);
        assert.equal(result.verified, true);
        assert.equal(response.verified, true);
        assert.equal(result.verifiedArtifactsCount, stageAcceptanceCriteria.length);
        assert.equal(response.verifiedArtifactsCount, stageAcceptanceCriteria.length);
        assert.deepEqual(result.scopeSummary.uatPendingItems, uatPendingItems);
        assert.deepEqual(response.scopeSummary.uatPendingItems, uatPendingItems);
      });
    }
  } finally {
    workspace.cleanup();
  }
});

test('R6-03 · Cổng và CLI đối chiếu SHA-256 của byte đầu ra và đếm số AC đã kiểm tệp', async (testContext) => {
  const workspace = createTemporaryWorkspace('harness-r7-artifact-');
  const candidateRevision = 'e'.repeat(64);
  const basePacket = buildStageAcceptancePacket(candidateRevision);
  const criteriaPath = filePath.join(workspace.temporaryDirectory, 'criteria.json');
  const evidencePath = filePath.join(workspace.temporaryDirectory, 'evidence.json');
  const artifactPath = filePath.join(workspace.temporaryDirectory, 'artifact.bin');
  const commandArguments = ['--criteria', criteriaPath, '--evidence', evidencePath, '--revision', candidateRevision];
  const output = testContext.mock.method(console, 'log', () => {});
  const originalBytes = Buffer.from([0x00, 0xfe, 0x41, 0x0d, 0x0a]);
  const rawOutputSha256 = createHash('sha256').update(originalBytes).digest('hex').toUpperCase();

  /** Dùng một đầu ra chung và có thể chỉ khai đường dẫn cho một phần các AC. */
  const buildPacket = (rawOutputPath, artifactCount = stageAcceptanceCriteria.length) => ({
    ...basePacket,
    acceptanceResults: basePacket.acceptanceResults.map((result, index) => index < artifactCount
      ? { ...result, rawOutputPath, rawOutputSha256 } : result),
  });
  /** Chạy cùng dữ liệu qua hàm dòng lệnh rồi kiểm trực tiếp chính sách của cổng lõi. */
  function checkArtifacts(packet, verifyRawOutputArtifacts, { expectedError, expectedCount } = {}) {
    fileSystem.writeFileSync(evidencePath, JSON.stringify(packet));
    const cliArguments = verifyRawOutputArtifacts ? [...commandArguments, '--verify-artifacts'] : commandArguments;
    const exitStatus = runAcceptanceEvidenceGate(cliArguments);
    const response = JSON.parse(output.mock.calls.at(-1).arguments[0]);
    const options = { requiredAcceptanceCriteria: stageAcceptanceCriteria, expectedCandidateRevision: candidateRevision,
      packet, verifyRawOutputArtifacts };
    if (expectedError) {
      assert.throws(() => verifyAcceptanceEvidencePacket(options), { code: expectedError });
      assert.equal(exitStatus, 1);
      assert.equal(response.errorCode, expectedError);
      return;
    }
    const result = verifyAcceptanceEvidencePacket(options);
    assert.equal(result.verified, true);
    assert.equal(result.verifiedArtifactsCount, expectedCount);
    assert.equal(exitStatus, 0);
    assert.equal(response.verified, true);
    assert.equal(response.verifiedArtifactsCount, expectedCount);
  }

  try {
    fileSystem.writeFileSync(criteriaPath, JSON.stringify(stageAcceptanceCriteria));
    const missingArtifact = { expectedError: 'ERROR_RAW_OUTPUT_ARTIFACT_MISSING' };
    await testContext.test('Cờ xác minh yêu cầu mỗi AC có đường dẫn', () => checkArtifacts(basePacket, true, missingArtifact));
    await testContext.test('Đường dẫn được khai nhưng tệp không tồn tại', () => checkArtifacts(buildPacket(artifactPath), false, missingArtifact));
    await testContext.test('Đường dẫn trống hoặc là thư mục', () => {
      checkArtifacts(buildPacket('   '), false, missingArtifact);
      checkArtifacts(buildPacket(workspace.temporaryDirectory), true, missingArtifact);
    });
    await testContext.test('Tệp bị sửa đúng một byte', () => {
      const changedBytes = Buffer.from(originalBytes);
      changedBytes[2] = 0x42;
      fileSystem.writeFileSync(artifactPath, changedBytes);
      const mismatch = { expectedError: 'ERROR_RAW_OUTPUT_SHA256_MISMATCH' };
      checkArtifacts(buildPacket(artifactPath), true, mismatch);
      checkArtifacts(buildPacket(artifactPath), false, mismatch);
    });
    await testContext.test('Tệp khớp và số đếm theo AC, kể cả khi dùng chung tệp', () => {
      fileSystem.writeFileSync(artifactPath, originalBytes);
      checkArtifacts(buildPacket(` ${artifactPath} `), true, { expectedCount: stageAcceptanceCriteria.length });
      checkArtifacts(buildPacket(artifactPath, 1), false, { expectedCount: 1 });
      checkArtifacts(basePacket, false, { expectedCount: 0 });
      checkArtifacts(buildPacket(null), false, { expectedCount: 0 });
    });
  } finally {
    workspace.cleanup();
  }
});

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

    const companyRequiredCriteria = [...requiredCriteria, ...stageAcceptanceCriteria];
    const grantSpecificationPath = filePath.join(externalDirectory, 'company-grant.json');
    fileSystem.writeFileSync(grantSpecificationPath, JSON.stringify({
      ticket: 'ticket-ac-gate-01',
      author: 'executor-account',
      qa: 'qa-account',
      ctos: { core: 'cto-account' },
      mergeCto: 'core',
      allowedFiles: ['module.txt'],
      requiredAcceptanceCriteria: companyRequiredCriteria,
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

    // Đưa đủ kết quả fixture của hợp đồng cũ và sáu tiêu chí mới qua cùng luồng chữ ký và tích hợp.
    const validQaEvidencePath = filePath.join(externalDirectory, 'valid-qa-pass.md');
    const stagePacket = buildStageAcceptancePacket(candidateRevision);
    const fullPacket = {
      candidateRevision,
      scopeSummary: { uatPendingItems: ['F-05 · native dialog', 'OAuth thật'] },
      acceptanceResults: [
        { id: 'AC-01', status: 'FIX_VERIFIED', evidenceLevel: 'USER_JOURNEY', command: 'playwright test', exitCode: 0, rawOutputSha256: validSha256 },
        { id: 'AC-02', status: 'FIX_VERIFIED', evidenceLevel: 'INTEGRATION', command: 'node --test', exitCode: 0, rawOutputSha256: validSha256 },
        ...stagePacket.acceptanceResults,
      ],
    };
    fileSystem.writeFileSync(validQaEvidencePath, buildQaEvidenceMarkdown(fullPacket), 'utf8');
    const criteriaPath = filePath.join(externalDirectory, 'criteria.json');
    fileSystem.writeFileSync(criteriaPath, JSON.stringify(companyRequiredCriteria), 'utf8');
    const directVerification = spawnSync(process.execPath, [
      acceptanceGateScriptPath, '--criteria', criteriaPath, '--evidence', validQaEvidencePath, '--revision', candidateRevision,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(directVerification.status, 0, directVerification.stderr || directVerification.stdout);
    assert.deepEqual(JSON.parse(directVerification.stdout), {
      verified: true, candidateRevision, verifiedCriteriaIds: companyRequiredCriteria.map(({ id }) => id),
      verifiedArtifactsCount: 0,
      scopeSummary: { isPartial: false, mandatoryCriteriaIds: companyRequiredCriteria.map(({ id }) => id),
        optionalCriteriaIds: [], uatPendingItems: fullPacket.scopeSummary.uatPendingItems },
    });

    const mockRuntimePacket = {
      ...fullPacket,
      acceptanceResults: fullPacket.acceptanceResults.map((entry) =>
        entry.id === 'STAGE31-LOCAL-ACCOUNTS' ? { ...entry, environmentKind: 'API_FIXTURE' } : entry),
    };
    const mockRuntimeEvidencePath = filePath.join(externalDirectory, 'mock-runtime.json');
    fileSystem.writeFileSync(mockRuntimeEvidencePath, JSON.stringify(mockRuntimePacket), 'utf8');
    const directRejection = spawnSync(process.execPath, [
      acceptanceGateScriptPath, '--criteria', criteriaPath, '--evidence', mockRuntimeEvidencePath, '--revision', candidateRevision,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false });
    assert.equal(directRejection.status, 1);
    assert.equal(JSON.parse(directRejection.stdout).errorCode, 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME');
    const companyRejection = spawnSync(process.execPath, [
      manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, candidateRevision, 'PASS', mockRuntimeEvidencePath,
    ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
    assert.notEqual(companyRejection.status, 0);
    assert.match(companyRejection.stderr, /ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME/);

    const passingPacket = { ...fullPacket,
      acceptanceResults: fullPacket.acceptanceResults.map((result) => ({ ...result, status: 'PASS' })) };
    const rejectedPacketPath = filePath.join(externalDirectory, 'r7-invalid-packet.json');
    // Hệ thống A phải bác từng gói có khai báo mâu thuẫn trước khi ký QA PASS và tích hợp.
    for (const [changes, errorCode] of rejectedPacketDeclarations) {
      fileSystem.writeFileSync(rejectedPacketPath, JSON.stringify({ ...passingPacket, ...changes }));
      const rejected = spawnSync(process.execPath, [
        manageVirtualBranchScriptPath, 'company-qa', branchRelativePath, candidateRevision, 'PASS', rejectedPacketPath,
      ], { cwd: rootDirectory, encoding: 'utf8', shell: false, input: qaCredentialToken });
      assert.equal(rejected.status, 2, JSON.stringify(changes));
      assert.match(rejected.stderr, new RegExp(errorCode));
    }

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
    assert.deepEqual(receipt.requiredAcceptanceCriteria, companyRequiredCriteria);
    assert.equal(receipt.acceptanceEvidence?.candidateRevision, candidateRevision);
    assert.deepEqual(receipt.acceptanceEvidence?.scopeSummary?.uatPendingItems, fullPacket.scopeSummary.uatPendingItems);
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

      // Giữ nguyên cấu hình đã ký và đổi verifier trong biên nhận để kiểm Hệ thống B gọi lại cổng.
      servedReceipt = {
        ...receipt,
        acceptanceEvidence: {
          ...fullPacket,
          acceptanceResults: fullPacket.acceptanceResults.map((entry) =>
            entry.id === 'STAGE31-DOCTOR-GIT' ? { ...entry, verifierKind: 'WEB_BROWSER_E2E' } : entry),
        },
      };
      assert.throws(() => bridge.recordIntegration({
        sessionId: 'session-bridge-01',
        orchestratorGeneration: 1,
        laneId: 'lane-bridge-01',
        expectedRevision: staged.merkleRevision,
      }), (error) => error.code === 'ERR_COMPANY_RECEIPT_MISMATCH' && error.cause?.code === 'ERROR_VERIFIER_KIND_MISMATCH');

      // Hệ thống B kiểm lại từng khai báo cấp gói khi nhận biên lai có chữ ký và revision hợp lệ.
      for (const [changes, errorCode] of rejectedPacketDeclarations) {
        servedReceipt = { ...receipt, acceptanceEvidence: { ...passingPacket, ...changes } };
        assert.throws(() => bridge.recordIntegration({
          sessionId: 'session-bridge-01',
          orchestratorGeneration: 1,
          laneId: 'lane-bridge-01',
          expectedRevision: staged.merkleRevision,
        }), (error) => error.code === 'ERR_COMPANY_RECEIPT_MISMATCH' && error.cause?.code === errorCode, JSON.stringify(changes));
      }
      delete servedReceipt.requiredAcceptanceCriteria;
      delete servedReceipt.acceptanceEvidence;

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

test('OL-2026-12-04-A14 · Real User Journey Verification chặn fixture bypass, né kiểm thử tiết kiệm quota và hỗ trợ đa stack', () => {
  const candidateRevision = 'f'.repeat(64);
  const journeyCriteria = [
    {
      id: 'RUJ-CHAT-SEND',
      requireRealUserJourney: true,
      requiredVerifierKinds: ['WEB_BROWSER_E2E'],
    },
    {
      id: 'RUJ-MULTI-STACK-CLOUD',
      requireRealUserJourney: true,
      requiredVerifierKinds: ['DATABASE_INTEGRATION', 'CLOUD_RUNTIME_VERIFICATION'],
      requireAllVerifierKinds: true,
    },
  ];
  const validResults = [
    {
      id: 'RUJ-CHAT-SEND',
      status: 'PASS',
      environmentKind: 'REAL_BROWSER_UNMOCKED',
      verifierKind: 'WEB_BROWSER_E2E',
      evidenceLevel: 'USER_JOURNEY',
      userAction: 'Nhấp nút Gửi trên Chat Composer Microsoft Edge với tài khoản thật',
      beforeState: 'Chưa có phản hồi trợ lý trong phiên',
      afterState: 'Hiển thị phản hồi thật từ CLI và bền vững sau F5/restart',
      realComponents: ['GUI', 'HTTP', 'NativeRuntime', 'AgentCLI', 'SQLite'],
      mockedComponents: [],
      command: 'node real-journey-chat.mjs',
      exitCode: 0,
      rawOutputSha256: candidateRevision,
    },
    {
      id: 'RUJ-MULTI-STACK-CLOUD',
      status: 'PASS',
      environmentKind: 'REAL_CLOUD_STAGING',
      verifierKind: 'DATABASE_INTEGRATION',
      verifierKinds: ['DATABASE_INTEGRATION', 'CLOUD_RUNTIME_VERIFICATION'],
      evidenceLevel: 'CLOUD_REAL_RUNTIME',
      userAction: 'Ghi bản ghi thật từ dịch vụ API vào cơ sở dữ liệu staging',
      beforeState: 'Bản ghi chưa tồn tại',
      afterState: 'Bản ghi tồn tại và đọc lại khớp dữ liệu trên staging',
      realComponents: ['BackendAPI', 'Database', 'CloudStaging'],
      mockedComponents: [],
      command: 'node verify-staging-db.mjs',
      exitCode: 0,
      rawOutputSha256: candidateRevision,
    },
  ];

  // Các ca RED: đi vòng fixture/mock, né kiểm thử tiết kiệm quota, thiếu ngữ cảnh hành trình thật đều phải bị chặn.
  const rejectedVariants = [
    [{ acceptanceResults: [{ ...validResults[0], mockedComponents: ['chatExecutor'] }, validResults[1]] }, 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME'],
    [{ acceptanceResults: [{ ...validResults[0], bypassedBoundaries: ['windowsM4GuardPath'] }, validResults[1]] }, 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME'],
    [{ acceptanceResults: [{ ...validResults[0], usedFixtureBypass: true }, validResults[1]] }, 'ERROR_MOCK_CANNOT_SATISFY_REAL_RUNTIME'],
    [{ acceptanceResults: [{ ...validResults[0], quotaSavingSkip: true }, validResults[1]] }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
    [{ skippedForQuota: true, acceptanceResults: validResults }, 'ERROR_MANDATORY_GATE_BYPASS_FORBIDDEN'],
    [{ acceptanceResults: [{ ...validResults[0], userAction: '' }, validResults[1]] }, 'ERROR_REAL_USER_JOURNEY_EVIDENCE_INCOMPLETE'],
    [{ acceptanceResults: [{ ...validResults[0], beforeState: '  ' }, validResults[1]] }, 'ERROR_REAL_USER_JOURNEY_EVIDENCE_INCOMPLETE'],
    [{ acceptanceResults: [{ ...validResults[0], realComponents: [] }, validResults[1]] }, 'ERROR_REAL_USER_JOURNEY_EVIDENCE_INCOMPLETE'],
  ];
  for (const [packetPatch, expectedErrorCode] of rejectedVariants) {
    assert.throws(() => verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: journeyCriteria,
      expectedCandidateRevision: candidateRevision,
      packet: { candidateRevision, ...packetPatch },
    }), { code: expectedErrorCode });
  }

  // Ca GREEN: đủ bằng chứng hành trình người dùng thật, không mock ranh giới bắt buộc, hỗ trợ đa stack.
  const verified = verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: journeyCriteria,
    expectedCandidateRevision: candidateRevision,
    packet: { candidateRevision, acceptanceResults: validResults },
  });
  assert.equal(verified.verified, true);
  assert.deepEqual(verified.verifiedCriteriaIds, ['RUJ-CHAT-SEND', 'RUJ-MULTI-STACK-CLOUD']);
});
