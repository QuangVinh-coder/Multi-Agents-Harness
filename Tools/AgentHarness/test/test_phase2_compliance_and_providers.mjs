/**
 * Kiểm thử Phase 2 — Lát 2-2: Compliance Gate (POL-01..08), Codex Phương án A/B (ACC-02 / ACC-03 / RSK-07)
 * và cách ly Antigravity WSL không fallback Windows (POL-03 / RSK-09 / N12).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createHarnessServer } from '../src/server.mjs';
import { hashProjectRoot } from '../src/core/workspace_isolation.mjs';

import {
  COMPLIANCE_STATUS,
  classifyProviderRuntimeError,
  evaluateComplianceOperation,
  evaluateProfileTransitionPolicy,
} from '../src/core/provider_compliance_gate.mjs';
import {
  buildCanonicalAccountIdentityKey,
  discoverCodexWorkspacesSafe,
  parseCodexAccountSessionsResponse,
} from '../src/core/codex_workspace_discovery.mjs';
import {
  REPOSITORY_WSL_HELPER_SCRIPTS,
  assertNoAntigravityWindowsFallback,
  registerAntigravityWindowsSubsystemProfiles,
} from '../src/core/antigravity_windows_subsystem_transport.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createGlobalAccountPoolService } from '../src/models/orchestration/global_account_pool_service.mjs';
import { loadModelPolicy } from '../src/core/model_policy.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

test('POL-01..06 / N12 · Cổng Tuân thủ fail-closed, Owner không ghi đè PROHIBITED, giữ BR-011 POLICY_BLOCKED và chặn BUSINESS -> PERSONAL', () => {
  // POL-01: cặp chưa có metadata bị chặn fail-closed (UNKNOWN).
  const unknownDecision = evaluateComplianceOperation({
    provider: 'custom_unverified',
    transport: 'unofficial_proxy',
    planScope: 'PERSONAL',
    operation: 'interactive_chat',
    ownerApproved: true,
  });
  assert.equal(unknownDecision.allowed, false);
  assert.equal(unknownDecision.status, COMPLIANCE_STATUS.UNKNOWN);

  // POL-05 & BR-011: ngay cả khi ownerApproved=true, tự xoay consumer cùng hãng vẫn bị chặn cứng PROHIBITED.
  const consumerRotation = evaluateComplianceOperation({
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'PERSONAL',
    operation: 'same_provider_consumer_auto_rotation',
    ownerApproved: true,
  });
  assert.equal(consumerRotation.allowed, false);
  assert.equal(consumerRotation.errorCode, 'ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED');
  assert.equal(consumerRotation.ownerOverridePermitted, false);

  // POL-08: metadata hết hạn bị tạm dừng an toàn (EXPIRED).
  const expiredDecision = evaluateComplianceOperation({
    provider: 'codex',
    transport: 'official_cli',
    planScope: 'PERSONAL',
    operation: 'interactive_chat',
    nowMilliseconds: Date.parse('2030-01-01T00:00:00Z'),
  });
  assert.equal(expiredDecision.allowed, false);
  assert.equal(expiredDecision.status, COMPLIANCE_STATUS.EXPIRED);
  assert.equal(expiredDecision.errorCode, 'ERROR_COMPLIANCE_METADATA_EXPIRED');

  // POL-06: chặn cứng BUSINESS / WORK_CONFIDENTIAL -> PERSONAL.
  const businessToPersonal = evaluateProfileTransitionPolicy({
    sourceProfile: { profileId: 'biz-1', provider: 'codex', workspaceType: 'BUSINESS' },
    targetProfile: { profileId: 'pers-1', provider: 'antigravity', workspaceType: 'PERSONAL' },
    dataClassification: 'WORK_CONFIDENTIAL',
    crossProviderApproval: {
      status: 'APPROVED',
      fromProvider: 'codex',
      toProvider: 'antigravity',
      expiresAtUtc: '2027-01-01T00:00:00Z',
    },
  });
  assert.equal(businessToPersonal.allowed, false);
  assert.equal(businessToPersonal.errorCode, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED');

  // POL-06: chuyển khác hãng PERSONAL -> PERSONAL yêu cầu phê duyệt còn hạn và khớp phạm vi.
  const missingApproval = evaluateProfileTransitionPolicy({
    sourceProfile: { profileId: 'codex-p1', provider: 'codex', workspaceType: 'PERSONAL' },
    targetProfile: { profileId: 'agy-p1', provider: 'antigravity', workspaceType: 'PERSONAL' },
    expectedProjectId: 'proj-1',
    expectedSessionId: 'sess-1',
  });
  assert.equal(missingApproval.allowed, false);
  assert.equal(missingApproval.errorCode, 'ERROR_CROSS_PROVIDER_APPROVAL_REQUIRED');

  const mismatchedScopeApproval = evaluateProfileTransitionPolicy({
    sourceProfile: { profileId: 'codex-p1', provider: 'codex', workspaceType: 'PERSONAL' },
    targetProfile: { profileId: 'agy-p1', provider: 'antigravity', workspaceType: 'PERSONAL' },
    expectedProjectId: 'proj-1',
    expectedSessionId: 'sess-1',
    crossProviderApproval: {
      status: 'APPROVED',
      fromProvider: 'codex',
      toProvider: 'antigravity',
      projectId: 'proj-other',
      sessionId: 'sess-1',
      expiresAtUtc: '2027-01-01T00:00:00Z',
    },
  });
  assert.equal(mismatchedScopeApproval.allowed, false);
  assert.equal(mismatchedScopeApproval.errorCode, 'ERROR_CROSS_PROVIDER_APPROVAL_SCOPE_MISMATCH');

  const validApproval = evaluateProfileTransitionPolicy({
    sourceProfile: { profileId: 'codex-p1', provider: 'codex', workspaceType: 'PERSONAL' },
    targetProfile: { profileId: 'agy-p1', provider: 'antigravity', workspaceType: 'PERSONAL' },
    expectedProjectId: 'proj-1',
    expectedSessionId: 'sess-1',
    nowMilliseconds: Date.parse('2026-12-02T10:00:00Z'),
    crossProviderApproval: {
      status: 'APPROVED',
      fromProvider: 'codex',
      toProvider: 'antigravity',
      projectId: 'proj-1',
      sessionId: 'sess-1',
      expiresAtUtc: '2026-12-02T11:00:00Z',
    },
  });
  assert.equal(validApproval.allowed, true);

  // POL-04: phân loại chuẩn lỗi runtime.
  assert.equal(classifyProviderRuntimeError('Error: out of credits', 1).nextState, 'PAUSED_QUOTA');
  assert.equal(classifyProviderRuntimeError('usage_limit_exceeded', 1).nextState, 'WAIT_RESOURCE');
  assert.equal(classifyProviderRuntimeError('Account suspended due to policy_violation', 1).nextState, 'POLICY_BLOCKED');
});

test('POL-08 · Thu hồi tuân thủ lưu bền vững trong SQLite và không bị tự mở lại khi nạp lại dịch vụ', () => {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-revocation-'));
  const openedDatabase = openHarnessDatabase({ dataDir: temporaryDirectory });
  try {
    const policy = loadModelPolicy({ policyPath: filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json') });
    const service = createGlobalAccountPoolService({ database: openedDatabase.db, policy });
    service.revokeCompliancePolicy({
      policyKey: 'codex|official_cli|PERSONAL|interactive_chat',
      reason: 'Nhà cung cấp cập nhật điều khoản tạm dừng chờ xác minh.',
      minHarnessVersion: '2.6.0',
    });
    service.close();

    // Mở lại dịch vụ mới đọc từ SQLite -> đường chạy đã thu hồi vẫn bị chặn cứng.
    const reloadedService = createGlobalAccountPoolService({ database: openedDatabase.db, policy });
    const revocations = reloadedService.listComplianceRevocations();
    assert.equal(revocations.length, 1);
    const decision = evaluateComplianceOperation({
      provider: 'codex',
      transport: 'official_cli',
      planScope: 'PERSONAL',
      operation: 'interactive_chat',
      revocations,
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.errorCode, 'ERROR_COMPLIANCE_REVOKED');
    // Kiểm tra F-03: thu hồi ANY|ANY|ANY|cross_provider_handoff chặn cả evaluateProfileTransitionPolicy dù có approval APPROVED.
    reloadedService.revokeCompliancePolicy({
      policyKey: 'ANY|ANY|ANY|cross_provider_handoff',
      reason: 'Thu hồi chuyển khác hãng để kiểm định POL-05/POL-08.',
    });
    const handoffAfterRevoke = evaluateProfileTransitionPolicy({
      sourceProfile: { profileId: 'codex-p1', provider: 'codex', workspaceType: 'PERSONAL' },
      targetProfile: { profileId: 'agy-p1', provider: 'antigravity', workspaceType: 'PERSONAL' },
      nowMilliseconds: Date.parse('2026-12-02T10:00:00Z'),
      revocations: reloadedService.listComplianceRevocations(),
      crossProviderApproval: {
        status: 'APPROVED',
        fromProvider: 'codex',
        toProvider: 'antigravity',
        expiresAtUtc: '2026-12-02T11:00:00Z',
      },
    });
    assert.equal(handoffAfterRevoke.allowed, false);
    assert.equal(handoffAfterRevoke.errorCode, 'ERROR_COMPLIANCE_REVOKED');

    // Kiểm tra F-02 (CTO Escalation Cap): khóa cứng bất biến không cho thoát khỏi PROHIBITED / POLICY_BLOCKED / EXPIRED / UNKNOWN qua 1 hoặc 2 bước.
    openedDatabase.db.prepare(`
      INSERT INTO account_profiles (profile_id, project_id, provider, auth_dir, physical_dir_key, workspace_type, fast_mode, status, priority, created_at_utc, compliance_status)
      VALUES
        ('blocked-prof-f02', 'global-account-pool', 'codex', ?, 'k-f02-prohibited', 'BUSINESS', 'off', 'ACTIVE', 0, '2026-12-02T00:00:00Z', 'PROHIBITED'),
        ('policy-blocked-f02', 'global-account-pool', 'codex', ?, 'k-f02-policy', 'BUSINESS', 'off', 'ACTIVE', 0, '2026-12-02T00:00:00Z', 'POLICY_BLOCKED'),
        ('unknown-prof-f02', 'global-account-pool', 'codex', ?, 'k-f02-unknown', 'BUSINESS', 'off', 'ACTIVE', 0, '2026-12-02T00:00:00Z', 'UNKNOWN'),
        ('expired-prof-f02', 'global-account-pool', 'codex', ?, 'k-f02-expired', 'BUSINESS', 'off', 'ACTIVE', 0, '2026-12-02T00:00:00Z', 'EXPIRED')
    `).run(temporaryDirectory, temporaryDirectory, temporaryDirectory, temporaryDirectory);

    for (const forbiddenTargetState of ['UNKNOWN', 'EXPIRED', 'POLICY_BLOCKED', 'ALLOWED', 'CONDITIONAL']) {
      assert.throws(
        () => reloadedService.updateProfile('blocked-prof-f02', { complianceStatus: forbiddenTargetState }),
        { code: 'ERROR_COMPLIANCE_PROHIBITED' },
        `PROHIBITED must reject transition to ${forbiddenTargetState}`,
      );
    }
    for (const forbiddenTargetState of ['UNKNOWN', 'EXPIRED', 'PROHIBITED', 'ALLOWED', 'CONDITIONAL']) {
      assert.throws(
        () => reloadedService.updateProfile('policy-blocked-f02', { complianceStatus: forbiddenTargetState }),
        { code: 'ERROR_COMPLIANCE_PROHIBITED' },
        `POLICY_BLOCKED must reject transition to ${forbiddenTargetState}`,
      );
    }
    for (const blockedProfileId of ['unknown-prof-f02', 'expired-prof-f02']) {
      for (const permissiveTargetState of ['ALLOWED', 'CONDITIONAL']) {
        assert.throws(
          () => reloadedService.updateProfile(blockedProfileId, { complianceStatus: permissiveTargetState }),
          { code: 'ERROR_COMPLIANCE_PROHIBITED' },
          `${blockedProfileId} must reject elevation to ${permissiveTargetState}`,
        );
      }
    }

    // Cho phép cập nhật thuộc tính không liên quan (displayLabel, priority, status) trên hồ sơ bị chặn nhưng không làm thay đổi complianceStatus.
    const updatedMetadataView = reloadedService.updateProfile('blocked-prof-f02', {
      displayLabel: 'Hồ sơ bị cấm cần giữ nguyên nhãn',
      priority: 5,
    });
    assert.equal(updatedMetadataView.complianceStatus, 'POLICY_BLOCKED');
    assert.equal(updatedMetadataView.capable, false);
    assert.ok(updatedMetadataView.complianceReason, 'Blocked profile must expose non-null complianceReason');

    // Kiểm tra fail-closed trong formatGlobalProfileView và getPoolCapabilities với EXPIRED / UNKNOWN / POLICY_BLOCKED.
    const globalProfiles = reloadedService.listGlobalProfiles();
    const unknownView = globalProfiles.find((item) => item.profileId === 'unknown-prof-f02');
    const expiredView = globalProfiles.find((item) => item.profileId === 'expired-prof-f02');
    assert.equal(unknownView?.complianceStatus, 'UNKNOWN');
    assert.equal(unknownView?.capable, false);
    assert.ok(unknownView?.complianceReason);
    assert.equal(expiredView?.complianceStatus, 'EXPIRED');
    assert.equal(expiredView?.capable, false);
    assert.ok(expiredView?.complianceReason);

    const poolCapabilities = reloadedService.getPoolCapabilities();
    assert.equal(poolCapabilities.providers.codex.capableProfiles, 0);
    assert.equal(poolCapabilities.models.length, 0);
    assert.equal(poolCapabilities.hasCallableModel, false);
    reloadedService.close();
  } finally {
    openedDatabase.close();
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('ACC-02 / ACC-03 / RSK-07 · Codex Phương án A phân tách 2 workspace cùng email và Fallback Phương án B minh bạch khi CLI chưa hỗ trợ', async () => {
  const parsedWorkspaces = parseCodexAccountSessionsResponse({
    activeSessionId: 'session-1',
    sessions: [
      {
        sessionId: 'session-1',
        userId: 'user-openai-99',
        email: 'owner@example.invalid',
        isActive: true,
        selectedWorkspaceAccountId: 'ws-business-1',
        workspaces: [
          { accountId: 'ws-personal-1', kind: 'personal', name: 'Personal Plus' },
          { accountId: 'ws-business-1', kind: 'workspace', name: 'Acme Business' },
        ],
      },
    ],
  });
  assert.equal(parsedWorkspaces.length, 2);
  assert.equal(parsedWorkspaces[0].canonicalIdentityKey, buildCanonicalAccountIdentityKey({
    provider: 'codex', canonicalUserId: 'user-openai-99', workspaceId: 'ws-personal-1',
  }));
  assert.notEqual(parsedWorkspaces[0].canonicalIdentityKey, parsedWorkspaces[1].canonicalIdentityKey);
  assert.equal(parsedWorkspaces[0].workspaceType, 'PERSONAL');
  assert.equal(parsedWorkspaces[1].workspaceType, 'BUSINESS');
  assert.ok(parsedWorkspaces[0].sharedAllowanceWarning, 'Multi-workspace same account must carry honest shared-allowance warning');
  assert.equal(JSON.stringify(parsedWorkspaces).includes('owner@example.invalid'), false);

  // Fixture giả lập app-server hỗ trợ accountSession/list (Phương án A) và fixture từ chối (Phương án B).
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-codex-a-'));
  try {
    const mockCliPath = filePath.join(temporaryDirectory, 'mock_codex.mjs');
    fileSystem.writeFileSync(mockCliPath, `
      import readline from 'node:readline';
      const mode = process.argv[2];
      const lineReader = readline.createInterface({ input: process.stdin });
      lineReader.on('line', (line) => {
        if (!line.trim()) return;
        const message = JSON.parse(line);
        if (message.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { serverInfo: { name: 'mock' } } }) + '\\n');
        } else if (message.method === 'accountSession/list') {
          if (mode === 'supported') {
            process.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                activeSessionId: 'sess-a',
                sessions: [{
                  sessionId: 'sess-a',
                  userId: 'user-42',
                  email: 'dual@example.invalid',
                  isActive: true,
                  selectedWorkspaceAccountId: 'ws-personal',
                  workspaces: [
                    { accountId: 'ws-personal', kind: 'personal', name: 'Personal' },
                    { accountId: 'ws-team', kind: 'workspace', name: 'Team Corp' },
                  ],
                }],
              },
            }) + '\\n');
          } else {
            process.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              error: { code: -32601, message: 'unknown variant accountSession/list' },
            }) + '\\n');
          }
          process.exit(0);
        }
      });
    `, 'utf8');

    const optionAResult = await discoverCodexWorkspacesSafe({
      authDir: temporaryDirectory,
      executable: process.execPath,
      executableArgs: [mockCliPath, 'supported'],
    });
    assert.equal(optionAResult.methodSupported, true);
    assert.equal(optionAResult.workspaces.length, 2);
    assert.equal(optionAResult.isolatedAppServerRequired, true);
    assert.equal(optionAResult.optionASupportedForConcurrentSingleLogin, false);

    const optionBFallbackResult = await discoverCodexWorkspacesSafe({
      authDir: temporaryDirectory,
      executable: process.execPath,
      executableArgs: [mockCliPath, 'unsupported'],
    });
    assert.equal(optionBFallbackResult.methodSupported, false);
    assert.equal(optionBFallbackResult.mode, 'OPTION_B_SEPARATE_MANAGED_SIGN_IN');
  } finally {
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('POL-03 / RSK-09 · Helper WSL nằm trong repo, chặn binary /mnt/* và worker không bao giờ fallback sang agy.exe Windows', () => {
  const launcherPath = filePath.join(repositoryRoot, REPOSITORY_WSL_HELPER_SCRIPTS.launcherRelativePath);
  const probePath = filePath.join(repositoryRoot, REPOSITORY_WSL_HELPER_SCRIPTS.identityProbeRelativePath);
  assert.equal(fileSystem.existsSync(launcherPath), true);
  assert.equal(fileSystem.existsSync(probePath), true);
  assert.match(fileSystem.readFileSync(launcherPath, 'utf8'), /ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_FORBIDDEN/);
  assert.match(fileSystem.readFileSync(probePath, 'utf8'), /identity_digest/);

  if (process.platform === 'win32') {
    const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-wsl-'));
    try {
      const profiles = registerAntigravityWindowsSubsystemProfiles([{
        profileDirectory: temporaryDirectory,
        distributionName: 'Harness-Antigravity-Test-A',
        linuxUser: 'harness',
        accountDigest: 'a'.repeat(64),
      }]);
      // Thử truyền agy.exe Windows khi WSL đang bật -> bắt buộc chặn cứng.
      assert.throws(() => assertNoAntigravityWindowsFallback(profiles, {
        provider: 'antigravity',
        executablePath: 'C:\\Users\\Vinh\\AppData\\Local\\agy\\bin\\agy.exe',
        profileDirectory: temporaryDirectory,
      }), { code: 'ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_BLOCKED' });

      // Truyền đúng wsl.exe -> cho phép.
      assert.doesNotThrow(() => assertNoAntigravityWindowsFallback(profiles, {
        provider: 'antigravity',
        executablePath: 'C:\\Windows\\System32\\wsl.exe',
        profileDirectory: temporaryDirectory,
      }));
    } finally {
      fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

test('F-02 End-to-End HTTP · Chặn tuyệt đối chuỗi vượt cổng 2 bước PROHIBITED -> UNKNOWN -> ALLOWED và giữ chat bị khóa 403', async () => {
  const workspaceDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-f02-http-'));
  const dataDirectory = filePath.join(workspaceDirectory, 'data');
  const projectDirectory = filePath.join(workspaceDirectory, 'project');
  const profilesRootDirectory = filePath.join(dataDirectory, 'profiles');
  fileSystem.mkdirSync(profilesRootDirectory, { recursive: true });
  fileSystem.mkdirSync(projectDirectory, { recursive: true });

  const fixturePasscode = `Pass-${randomUUID()}`;
  const application = createHarnessServer({
    repoRoot: projectDirectory,
    dataDir: dataDirectory,
    expectedPassword: fixturePasscode,
    m32: {
      policyPath: filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json'),
      authRoots: [dataDirectory, profilesRootDirectory],
      executables: { codex: process.execPath, antigravity: process.execPath },
      workspaceAllowlist: ['SCOPED_PROJECT_ROOT'],
    },
  });

  try {
    const listening = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listening;
    const baseUrl = `http://127.0.0.1:${application.server.address().port}`;

    const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'owner', password: fixturePasscode }),
    });
    assert.equal(loginResponse.status, 200);
    const loginPayload = await loginResponse.json();
    const requestHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${loginPayload.token}`,
    };

    const openProjectResponse = await fetch(`${baseUrl}/api/projects/open`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ projectPath: projectDirectory }),
    });
    assert.equal(openProjectResponse.status, 200);
    const projectId = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
    const taskResponse = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({
        projectPath: projectDirectory,
        clientRequestId: 'f02-http-task',
        title: 'F02 Compliance Verification',
        prompt: 'Seed prompt',
        taskType: 'UI_ONLY',
      }),
    });
    assert.equal(taskResponse.status, 201);
    const taskId = (await taskResponse.json()).task.taskId;

    // Đăng ký hồ sơ qua HTTP API, khóa xuống PROHIBITED rồi thử vượt cổng 2 bước PROHIBITED -> UNKNOWN -> ALLOWED.
    const registerResponse = await fetch(`${baseUrl}/api/account-profiles`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({
        profileId: 'f02-http-blocked',
        provider: 'codex',
        workspaceType: 'PERSONAL',
        canonicalUserId: 'user-f02-http',
        workspaceId: 'ws-f02-http',
        displayLabel: 'F02 HTTP Probe',
        priority: 10,
        autoCreateAuthDir: true,
      }),
    });
    assert.equal(registerResponse.status, 201);

    const lockResponse = await fetch(`${baseUrl}/api/account-profiles/update`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ profileId: 'f02-http-blocked', complianceStatus: 'PROHIBITED' }),
    });
    assert.equal(lockResponse.status, 200);
    const lockedPayload = await lockResponse.json();
    assert.equal(lockedPayload.profile.complianceStatus, 'POLICY_BLOCKED');
    assert.equal(lockedPayload.profile.capable, false);
    assert.ok(lockedPayload.profile.complianceReason);

    const stepOneResponse = await fetch(`${baseUrl}/api/account-profiles/update`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ profileId: 'f02-http-blocked', complianceStatus: 'UNKNOWN' }),
    });
    assert.equal(stepOneResponse.status, 403);
    assert.equal((await stepOneResponse.json()).error, 'ERROR_COMPLIANCE_PROHIBITED');

    const stepTwoResponse = await fetch(`${baseUrl}/api/account-profiles/update`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ profileId: 'f02-http-blocked', complianceStatus: 'ALLOWED' }),
    });
    assert.equal(stepTwoResponse.status, 403);
    assert.equal((await stepTwoResponse.json()).error, 'ERROR_COMPLIANCE_PROHIBITED');

    const chatResponse = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({
        projectId,
        taskId,
        requestId: 'f02-http-chat-blocked',
        mode: 'plan_only',
        profileId: 'f02-http-blocked',
        model: 'gpt-5.4',
        effort: 'medium',
        fast: false,
        text: 'Kiểm thử chặn chat trên hồ sơ PROHIBITED',
      }),
    });
    assert.equal(chatResponse.status, 403);
    assert.equal((await chatResponse.json()).error, 'ERROR_COMPLIANCE_PROHIBITED');
  } finally {
    await application.close();
    fileSystem.rmSync(workspaceDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});
