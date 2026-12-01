/**
 * Kiểm thử đối kháng Phase 1A — Slice 1A-1:
 * Xác minh nguồn Policy thống nhất (N11), xóa luật 70/30 và đinh ghim Researcher/EXECUTOR cũ,
 * khóa submitRemoteApproval qua cùng cổng kiểm tra slot, và sửa danh mục Rules & Skills (F-15).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BUNDLED_DEFAULT_POLICY,
  loadModelPolicy,
  validateSlotWithPolicy,
} from '../src/core/model_policy.mjs';
import {
  GLOBAL_CORE_RULES,
  mergeRulesAndSkills,
} from '../src/core/rules_and_skills_catalog.mjs';
import {
  createHarnessEngine,
  setLiveCodexProbeCacheForTest,
} from '../src/models/harness_engine.mjs';
import { issueAssignmentGrant } from '../../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const modelPolicyFilePath = filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json');

/** Tạo thư mục tạm cô lập cho mỗi ca kiểm thử và trả hàm dọn sạch an toàn trên Windows. */
function createTemporaryWorkspace(prefix) {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  return {
    temporaryDirectory,
    cleanup() {
      fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

test('N11 · Unified Policy & Assignment Grant: xóa 70/30, cho phép all-codex RESEARCHER và MAINTAINER, vẫn chặn model/effort bị cấm', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-policy-');
  try {
    const loadedPolicy = loadModelPolicy({ policyPath: modelPolicyFilePath });
    const evaluationTimestamp = Date.parse('2026-12-01T12:00:00Z');

    // 1. Vai MAINTAINER và RESEARCHER trên Codex phải hợp lệ theo Policy thống nhất.
    const codexResearcherSlot = validateSlotWithPolicy({
      policy: loadedPolicy,
      presetId: 'all-codex',
      slot: { role: 'RESEARCHER', provider: 'codex', model: 'gpt-6.2-astra', effort: 'medium', workerCount: 1 },
      nowUtcMs: evaluationTimestamp,
    });
    assert.equal(codexResearcherSlot.role, 'RESEARCHER');
    assert.equal(codexResearcherSlot.provider, 'codex');

    const codexResearcherHighSlot = validateSlotWithPolicy({
      policy: loadedPolicy,
      presetId: 'harness-default',
      slot: { role: 'RESEARCHER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
      nowUtcMs: evaluationTimestamp,
    });
    assert.equal(codexResearcherHighSlot.role, 'RESEARCHER');
    assert.equal(codexResearcherHighSlot.model, 'gpt-6.2-sol');

    const maintainerSlot = validateSlotWithPolicy({
      policy: loadedPolicy,
      presetId: 'harness-default',
      slot: { role: 'MAINTAINER', provider: 'antigravity', model: 'gemini-4-neon', effort: 'high', workerCount: 1 },
      nowUtcMs: evaluationTimestamp,
    });
    assert.equal(maintainerSlot.role, 'MAINTAINER');
    assert.ok(BUNDLED_DEFAULT_POLICY.presets['harness-default'].roles.MAINTAINER);

    // 2. assignment_grant.mjs phải chấp nhận RESEARCHER chạy Codex và vai MAINTAINER mà không ném ERR_INVARIANT_RESEARCHER.
    const issuedGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      taskId: 'phase1a-unified-policy-task',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { slotId: 'researcher-codex', role: 'RESEARCHER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', maxTurns: 2 },
        { slotId: 'maintainer-gemini', role: 'MAINTAINER', provider: 'antigravity', model: 'Gemini 4 Neon (High)', effort: 'high', maxTurns: 1 },
        { slotId: 'planner-codex', role: 'PLANNER', provider: 'codex', model: 'gpt-6.2-astra', effort: 'medium', maxTurns: 1 },
      ],
    });
    assert.equal(issuedGrant.slots.length, 3);
    assert.equal(issuedGrant.slots[0].role, 'RESEARCHER');
    assert.equal(issuedGrant.slots[0].provider, 'codex');
    assert.equal(issuedGrant.slots[1].role, 'MAINTAINER');

    // 3. Gemini 4 Carbon đã được mở khóa theo OL-2026-11-30-X12 (không còn OWNER-LOCKED); lệnh cấm cứng Flash vẫn chặn.
    const unlockedCarbonSlot = validateSlotWithPolicy({
      policy: loadedPolicy,
      presetId: 'harness-default',
      slot: { role: 'ORCHESTRATOR', provider: 'antigravity', model: 'gemini-4-carbon', effort: 'high', workerCount: 1 },
      nowUtcMs: evaluationTimestamp,
    });
    assert.equal(unlockedCarbonSlot.model, 'gemini-4-carbon');
    const carbonGrant = issueAssignmentGrant(workspace.temporaryDirectory, {
      taskId: 'phase1a-unlocked-carbon',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [{ slotId: 'orchestrator-carbon', role: 'ORCHESTRATOR', provider: 'antigravity', model: 'Gemini 4 Carbon', effort: 'high', maxTurns: 1 }],
    });
    assert.equal(carbonGrant.slots[0].model, 'Gemini 4 Carbon');

    assert.throws(() => issueAssignmentGrant(workspace.temporaryDirectory, {
      taskId: 'phase1a-banned-flash',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [{ slotId: 'bad-flash', role: 'RESEARCHER', provider: 'gemini', model: 'gemini-3.8-flash', effort: 'high', maxTurns: 1 }],
    }), /ERR_FORBIDDEN_MODEL/);
  } finally {
    workspace.cleanup();
  }
});

test('N11 · Harness Engine & submitRemoteApproval: bỏ 70/30, cho phép RESEARCHER Codex, chặn model cấm ở duyệt từ xa', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-engine-');
  const dataDirectory = filePath.join(workspace.temporaryDirectory, 'data');
  const projectDirectory = filePath.join(workspace.temporaryDirectory, 'project');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(projectDirectory, { recursive: true });

  const fixturePasscode = `fixture-passcode-${randomUUID()}`;
  const engine = createHarnessEngine({
    repoRoot: projectDirectory,
    dataDir: dataDirectory,
    expectedPassword: fixturePasscode,
  });
  try {
    const loginResult = engine.login({ username: 'owner', password: fixturePasscode });
    assert.equal(loginResult.ok, true);
    const sessionToken = loginResult.token;

    const createdTask = engine.createTask(sessionToken, {
      clientRequestId: 'phase1a-policy-drift-check',
      title: 'Kiểm tra xóa 70/30 và đinh ghim Researcher',
      prompt: 'Xác minh phân bổ động và vai trò mới.',
      taskType: 'UI_ONLY',
    });
    assert.equal(createdTask.ok, true);
    const taskIdentifier = createdTask.task.taskId;

    // 1. Tỷ lệ 50% Gemini / 50% Codex không còn bị chặn bằng ERR_ALLOCATION_70_30_VIOLATION.
    const balancedGrant = engine.approveGrant(sessionToken, {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { role: 'RESEARCHER', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
        { role: 'MAINTAINER', provider: 'antigravity', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
      ],
    });
    assert.equal(balancedGrant.ok, true, `Expected dynamic grant approval, got ${JSON.stringify(balancedGrant)}`);
    assert.equal(balancedGrant.grant.allocationSummary.mode, 'live_usage_dynamic');

    // 2. Model cấm (Flash) vẫn bị chặn ở approveGrant.
    const bannedGrant = engine.approveGrant(sessionToken, {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { role: 'RESEARCHER', provider: 'antigravity', model: 'gemini-3.8-flash', effort: 'high', workerCount: 1 },
      ],
    });
    assert.equal(bannedGrant.ok, false);
    assert.equal(bannedGrant.status, 403);

    // 3. submitRemoteApproval phải đi qua cùng bước kiểm tra slot, không được bỏ qua slot chứa model bị cấm.
    const poisonedTask = engine.createTask(sessionToken, {
      clientRequestId: 'phase1a-remote-grant-poisoned',
      title: 'Kiểm tra submitRemoteApproval',
      prompt: 'Chặn duyệt grant từ xa nếu slot sai chính sách.',
      taskType: 'UI_ONLY',
    });
    assert.equal(poisonedTask.ok, true);
    const inspectionDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    try {
      inspectionDatabase.prepare('UPDATE tasks SET recommended_slots_json = ? WHERE task_id = ?').run(
        JSON.stringify([{ role: 'RESEARCHER', provider: 'antigravity', model: 'gemini-3.8-flash', effort: 'high', workerCount: 1 }]),
        poisonedTask.task.taskId,
      );
    } finally {
      inspectionDatabase.close();
    }
    const remoteApproval = engine.submitRemoteApproval(sessionToken, {
      idempotencyKey: 'remote-approval-banned-slot',
      targetType: 'GRANT',
      targetId: poisonedTask.task.taskId,
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      decision: 'APPROVE',
      sourceDevice: 'phone-remote',
    });
    assert.equal(remoteApproval.ok, false);
    assert.equal(remoteApproval.status, 403);

    // 4. runWindowsGrantCheck kiểm tra bất biến thật còn hiệu lực (model Flash bị cấm), không kiểm ERR_INVARIANT_RESEARCHER lỗi thời.
    const grantCheckResult = engine.runWindowsGrantCheck(sessionToken, { mode: 'FORBIDDEN_FLASH_MODEL' });
    assert.equal(grantCheckResult.ok, false);
    assert.equal(grantCheckResult.status, 403);
    assert.equal(grantCheckResult.error, 'ERR_FORBIDDEN_MODEL');

    // 5. F-04: Chặn Claude effort=max ngay cả khi bỏ trống trường provider, và chặn effort bịa trên Codex.
    const claudeWithoutProvider = engine.approveGrant(sessionToken, {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { role: 'CTO', model: 'claude-opus-5.5', effort: 'max', workerCount: 1 },
      ],
    });
    assert.equal(claudeWithoutProvider.ok, false);
    assert.equal(claudeWithoutProvider.status, 403);
    assert.equal(claudeWithoutProvider.error, 'ERR_FORBIDDEN_EFFORT');

    const bogusCodexEffort = engine.approveGrant(sessionToken, {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [
        { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'ultra-fake-effort', workerCount: 1 },
      ],
    });
    assert.equal(bogusCodexEffort.ok, false);
    assert.equal(bogusCodexEffort.status, 403);
    assert.equal(bogusCodexEffort.error, 'ERR_POLICY_EFFORT_FORBIDDEN');

    // 6. F-04: Circuit breaker phân loại Codex RESEARCHER theo model (gpt-6.2-sol), không ép cứng role RESEARCHER là Gemini.
    setLiveCodexProbeCacheForTest({
      liveVerified: true,
      source: 'CODEX_APP_SERVER_LIVE',
      mappedWorkspaceType: 'BUSINESS',
      primaryWindow: { usedPct: 20, remainingPct: 80 },
      secondaryWindow: { usedPct: 10, remainingPct: 90 },
    });
    try {
      const codexResearcherCircuitBreaker = engine.evaluateCircuitBreaker(sessionToken, {
        role: 'RESEARCHER',
        model: 'gpt-6.2-sol',
        effort: 'high',
        useLiveCodexProbe: true,
        safeRemainingThresholdPct: 15,
      });
      assert.equal(
        codexResearcherCircuitBreaker.ok,
        true,
        `Codex RESEARCHER must evaluate against Codex live probe, got ${JSON.stringify(codexResearcherCircuitBreaker)}`,
      );
      assert.equal(codexResearcherCircuitBreaker.circuitBreaker.action, 'ALLOW');
    } finally {
      setLiveCodexProbeCacheForTest(null, 0);
    }
  } finally {
    engine.close();
    workspace.cleanup();
  }
});

test('F-15 · Rules & Skills Catalog: nạp động đủ toàn bộ luật .agents/rules và giữ skill Unity cho dự án Unity', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-catalog-');
  const userSkillsDirectory = filePath.join(workspace.temporaryDirectory, 'user-skills');
  const unitySkillDirectory = filePath.join(userSkillsDirectory, 'unity-developer');
  const genericSkillDirectory = filePath.join(userSkillsDirectory, 'backend-testing');
  fileSystem.mkdirSync(unitySkillDirectory, { recursive: true });
  fileSystem.mkdirSync(genericSkillDirectory, { recursive: true });
  fileSystem.writeFileSync(filePath.join(unitySkillDirectory, 'SKILL.md'), '# Unity Developer\n', 'utf8');
  fileSystem.writeFileSync(filePath.join(genericSkillDirectory, 'SKILL.md'), '# Backend Testing\n', 'utf8');

  try {
    // 1. GLOBAL_CORE_RULES phải phản ánh đủ 17 luật hiện hành trong .agents/rules (không còn dừng ở 8 luật cứng).
    const diskRules = fileSystem.readdirSync(filePath.join(repositoryRoot, '.agents', 'rules'))
      .filter((fileName) => fileName.endsWith('.md'))
      .sort();
    assert.ok(diskRules.length >= 16);
    assert.ok(GLOBAL_CORE_RULES.length >= diskRules.length,
      `Expected GLOBAL_CORE_RULES (${GLOBAL_CORE_RULES.length}) to cover all ${diskRules.length} repository rules`);
    const coreRuleNames = new Set(GLOBAL_CORE_RULES.map((entry) => entry.name));
    for (const ruleFileName of diskRules) {
      assert.ok(coreRuleNames.has(ruleFileName), `Missing rule ${ruleFileName} in GLOBAL_CORE_RULES`);
    }

    // 2. Dự án Node không liên quan Unity vẫn lọc skill chuyên biệt Unity khỏi danh mục người dùng.
    const nodeCatalog = mergeRulesAndSkills({
      projectRules: [],
      projectSkills: [],
      inheritGlobalCore: true,
      userGlobalSkillsDir: userSkillsDirectory,
      projectStacks: ['node'],
    });
    const nodeSkillNames = nodeCatalog.merged.skills.map((entry) => entry.name);
    assert.ok(nodeSkillNames.includes('backend-testing'));
    assert.ok(!nodeSkillNames.includes('unity-developer'));

    // 3. Dự án Unity phải GIỮ lại skill Unity từ thư mục cá nhân.
    const unityCatalog = mergeRulesAndSkills({
      projectRules: [],
      projectSkills: [],
      inheritGlobalCore: true,
      userGlobalSkillsDir: userSkillsDirectory,
      projectStacks: ['unity'],
    });
    const unitySkillNames = unityCatalog.merged.skills.map((entry) => entry.name);
    assert.ok(unitySkillNames.includes('backend-testing'));
    assert.ok(unitySkillNames.includes('unity-developer'), 'Unity projects must keep Unity skills from userGlobalSkillsDir');
  } finally {
    workspace.cleanup();
  }
});

test('N11 · validateChatInput: chế độ plan_only với Codex gpt-6.2-astra dùng vai PLANNER, không bị ép cứng vào EXECUTOR', async () => {
  const workspace = createTemporaryWorkspace('harness-p1a-chat-role-');
  const dataDirectory = filePath.join(workspace.temporaryDirectory, 'data');
  const projectDirectory = filePath.join(workspace.temporaryDirectory, 'project');
  const profileAuthenticationDirectory = filePath.join(workspace.temporaryDirectory, 'profiles', 'codex-business');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(projectDirectory, { recursive: true });
  fileSystem.mkdirSync(profileAuthenticationDirectory, { recursive: true });

  let resolveExecutorCompleted;
  const executorCompletedPromise = new Promise((resolve) => {
    resolveExecutorCompleted = resolve;
  });

  const fixturePasscode = `fixture-passcode-${randomUUID()}`;
  const engine = createHarnessEngine({
    repoRoot: projectDirectory,
    dataDir: dataDirectory,
    expectedPassword: fixturePasscode,
    m32: {
      policyPath: modelPolicyFilePath,
      brokerDir: filePath.join(dataDirectory, 'broker'),
      authRoots: [filePath.join(workspace.temporaryDirectory, 'profiles')],
      chatExecutor: async (executionInput) => {
        await executionInput.onOutput?.('Đã phản hồi ở vai PLANNER bằng Codex gpt-6.2-astra.');
        resolveExecutorCompleted();
        return {
          exitCode: 0,
          processExited: true,
          outputDrained: true,
          stopConfirmed: false,
          quotaFailure: null,
        };
      },
    },
  });
  try {
    const loginResult = engine.login({ username: 'owner', password: fixturePasscode });
    assert.equal(loginResult.ok, true);
    const sessionToken = loginResult.token;
    const openedProject = engine.openProject(sessionToken, { projectPath: projectDirectory });
    assert.equal(openedProject.ok, true);
    const projectIdentifier = openedProject.orchestrationProjectId;

    const registeredProfile = await engine.orchestrationRequest('registerProfile', sessionToken, {
      projectId: projectIdentifier,
      profileId: 'codex-planner-profile',
      provider: 'codex',
      displayName: 'Codex Planner Profile',
      workspaceType: 'BUSINESS',
      authDir: profileAuthenticationDirectory,
    });
    assert.equal(registeredProfile.status, 201);

    const chatResponse = await engine.sendChatMessage(sessionToken, {
      projectId: projectIdentifier,
      requestId: 'chat-plan-only-astra-01',
      text: 'Lập kế hoạch kiến trúc cho mô-đun mới',
      mode: 'plan_only',
      model: 'gpt-6.2-astra',
      effort: 'medium',
      profileId: 'codex-planner-profile',
      fast: false,
    });
    assert.equal(chatResponse.ok, true, `Expected plan_only Codex gpt-6.2-astra to succeed, got ${JSON.stringify(chatResponse)}`);
    await executorCompletedPromise;
    await new Promise((resolve) => setTimeout(resolve, 60));
  } finally {
    await engine.close();
    workspace.cleanup();
  }
});
