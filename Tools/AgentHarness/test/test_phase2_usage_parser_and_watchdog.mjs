/**
 * Kiểm thử Phase 2 — Lát 2-1: Usage Parser động (1/2/N bucket, 20 PlanType, ordinaryUsageAllowed),
 * Capability Discovery (model/list, agy models) và Adaptive Usage Watchdog (Q5 / ACC-04 / ACC-05 / ACC-08 / POL-04 / POL-09 / N09).
 */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import filePath from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  classifyUsageProbeFailure,
  mapCodexPlanToWorkspaceType,
  parseCodexRateLimitsPayload,
  probeAgyUsageLive,
  quotaFloor,
  runBoundedCli,
} from '../src/core/usage_probes.mjs';
import {
  computeAdaptiveBackoffDelay,
  computeNextWatchdogSchedule,
  createAdaptiveUsageWatchdog,
} from '../src/core/adaptive_usage_watchdog.mjs';
import {
  parseAntigravityModelsOutput,
  parseCodexModelListPayload,
  synthesizeGlobalPoolCapabilities,
} from '../src/core/provider_capability_discovery.mjs';
import { readVerifiedChatUsage } from '../src/models/orchestration/orchestration_runtime.mjs';
import { selectAntigravityWindowsSubsystemUsage } from '../src/core/antigravity_windows_subsystem_transport.mjs';

test('D7 giữ riêng mã thoát 77 và 78 của cổng xác minh WSL', async (testContext) => {
  let reportedExitCode;
  /** Phát hai sự kiện tiến trình theo thứ tự của Node và giữ nội dung stderr chẩn đoán. */
  function simulateProcess() {
    const processHandle = new EventEmitter();
    processHandle.stdout = new PassThrough();
    processHandle.stderr = new PassThrough();
    queueMicrotask(() => {
      processHandle.emit('spawn');
      processHandle.stderr.write('fixture stderr');
      processHandle.emit('exit', reportedExitCode);
      processHandle.emit('close', reportedExitCode);
    });
    return processHandle;
  }
  testContext.mock.method(childProcess, 'spawn', simulateProcess);
  syncBuiltinESMExports();
  testContext.after(() => {
    testContext.mock.restoreAll();
    syncBuiltinESMExports();
  });
  // Kiểm cả hai mã tại sự kiện close của bộ chạy giới hạn.
  for (const exitCode of [77, 78]) {
    reportedExitCode = exitCode;
    const result = await runBoundedCli({
      executable: process.execPath,
      args: [],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      maxBytes: 1024,
    });
    assert.equal(result.reason, 'EXIT_NONZERO');
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stderr.toString(), 'fixture stderr');
  }
});

test('D7 xác minh digest và đọc quota trong một lệnh WSL cho cả hai loại binding', async () => {
  const profileDirectory = process.cwd();
  const accountDigest = 'a'.repeat(64);
  // Kiểm phiên bản đóng gói và phiên bản cũ cùng hợp đồng mã thoát.
  for (const usePackagedHelpers of [true, false]) {
    let launches = [];
    let exitCode = 0;
    const registration = { distributionName: 'Work-Alpha', linuxUser: 'pilot', accountDigest, usePackagedHelpers };
    const transport = selectAntigravityWindowsSubsystemUsage(
      new Map([[filePath.normalize(profileDirectory).toLowerCase(), registration]]), profileDirectory, null, {
        /** Ghi lại lệnh WSL dự kiến mà không mở distro thật. */
        async runCommand(options) {
          launches.push(options);
          return exitCode === 0 ? { value: Buffer.from('{}') } : { exitCode, reason: 'EXIT_NONZERO' };
        },
      },
    );
    // Mỗi kết quả phải đến từ đúng một lần gọi transport.
    for (const [expectedExitCode, reason] of [
      [0, undefined], [77, 'ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED'],
      [78, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED'],
    ]) {
      launches = [];
      exitCode = expectedExitCode;
      const result = await transport.collect({ timeoutMs: 20_000 });
      assert.equal(result.reason, reason);
      assert.equal(launches.length, 1);
      assert.match(launches[0].executable, /wsl\.exe$/iu);
      const commandArguments = launches[0].args;
      assert.deepEqual(commandArguments.slice(11, 14), ['-B', '-c', commandArguments[13]]);
      assert.match(commandArguments[13], /subprocess\.run[\s\S]+SystemExit\(78\)[\s\S]+SystemExit\(77\)[\s\S]+os\.execv/u);
      assert.equal(commandArguments[14], usePackagedHelpers ? 'packaged' : 'legacy');
      assert.equal(commandArguments[16], accountDigest);
      assert.deepEqual(commandArguments.slice(usePackagedHelpers ? -3 : -4),
        usePackagedHelpers ? ['usage', '--output-format', 'json'] : ['--print', '/usage', '--output-format', 'json']);
    }
  }
});

test('A23 · Usage của agy 1.5.22 giữ cửa sổ Gemini và chấp nhận epoch zero khi quota còn nguyên', async () => {
  const nowMilliseconds = Date.parse('2026-12-02T15:00:00Z');
  const unusedResetTime = '1970-01-01T00:00:00Z';
  const geminiBuckets = [
    { id: 'gemini-weekly', remaining_fraction: 0.22, reset_time: '2026-12-08T16:09:26Z' },
    { id: 'gemini-5h', remaining_fraction: 0.90, reset_time: '2026-12-02T16:34:39Z' },
  ];
  const unusedBuckets = [
    { id: '3p-weekly', remaining_fraction: 1, reset_time: unusedResetTime },
    { id: '3p-5h', remaining_fraction: 1, reset_time: unusedResetTime },
  ];

  /** Chạy phép dò với JSON theo hợp đồng agy 1.5.22 mà không mở tiến trình CLI. */
  const probeFixture = (cacheScope, ...groups) => probeAgyUsageLive({
    authDir: process.cwd(),
    policy: { routingPolicy: { usageProbeMinCacheSeconds: 60 } },
    now: () => nowMilliseconds,
    workspaceType: 'PERSONAL',
    antigravityUsageTransport: {
      cacheScope,
      /** Đưa các nhóm bucket giả lập qua cùng bước giải mã và kiểm hạn dùng của probe. */
      async collect() {
        const payload = { command: { data: { groups: groups.map((buckets) => ({ buckets })) } } };
        return { value: Buffer.from(JSON.stringify(payload)) };
      },
    },
  });

  const snapshot = await probeFixture('agy-1.5.22-mixed', geminiBuckets, unusedBuckets);
  assert.equal(snapshot.probeStatus, 'LIVE', snapshot.reason);
  assert.deepEqual(snapshot.windows, {
    '5h': { remainingPct: 90, resetAtUtc: '2026-12-02T16:34:39.000Z' },
    '7d': { remainingPct: 22, resetAtUtc: '2026-12-08T16:09:26.000Z' },
  });
  assert.deepEqual(snapshot.buckets.slice(2).map(({ remainingPct, resetAtUtc }) => ({ remainingPct, resetAtUtc })), [
    { remainingPct: 100, resetAtUtc: null },
    { remainingPct: 100, resetAtUtc: null },
  ]);
  assert.equal(quotaFloor(snapshot, nowMilliseconds), 22);

  const pristine = await probeFixture('agy-1.5.22-pristine', unusedBuckets);
  assert.equal(pristine.probeStatus, 'LIVE', pristine.reason);
  assert.equal(quotaFloor(pristine, nowMilliseconds), 100);
  const profile = { provider: 'antigravity', workspace_type: 'PERSONAL' };
  assert.equal(readVerifiedChatUsage(profile, pristine, nowMilliseconds).fiveHours.remainingPct, 100);

  // Thử lần lượt epoch có quota đã dùng và ngày quá khứ thông thường, dù các bucket Gemini vẫn hợp lệ.
  for (const resetTime of [unusedResetTime, '2026-12-01T00:00:00Z']) {
    const stale = await probeFixture('agy-1.5.22-invalid-' + resetTime, geminiBuckets, [
      { ...unusedBuckets[0], remaining_fraction: 0.5, reset_time: resetTime },
    ]);
    assert.equal(stale.probeStatus, 'UNKNOWN');
    assert.equal(stale.reason, 'INVALID_RESPONSE');
  }
});

test('ACC-04 · mapCodexPlanToWorkspaceType ánh xạ chuẩn đủ 20 PlanType của Codex 0.170', () => {
  const personalPlans = ['free', 'go', 'plus', 'pro', 'prolite', 'promax'];
  const businessPlans = [
    'team',
    'self_serve_business_prolite',
    'self_serve_business_usage_based',
    'business',
    'ent26',
    'enterprise_cbp_automation',
    'enterprise_cbp_usage_based',
    'enterprise',
    'edu',
    'edu_plus',
    'edu_pro',
    'sci',
    'sci_plus',
  ];
  for (const planName of personalPlans) {
    assert.equal(mapCodexPlanToWorkspaceType(planName), 'PERSONAL', `Plan ${planName} must map to PERSONAL`);
  }
  for (const planName of businessPlans) {
    assert.equal(mapCodexPlanToWorkspaceType(planName), 'BUSINESS', `Plan ${planName} must map to BUSINESS`);
  }
  assert.equal(mapCodexPlanToWorkspaceType('unknown'), null);
  assert.equal(mapCodexPlanToWorkspaceType('unrecognized_future_tier'), null);
});

test('ACC-04 / N09 · Usage Parser hỗ trợ 1 bucket Free tuần, 2 bucket Paid, N bucket rateLimitsByLimitId và khóa ordinaryUsageAllowed=false', () => {
  const fixedNow = Date.parse('2026-12-02T10:00:00Z');
  const futureResetSeconds = Math.floor(Date.parse('2026-12-09T10:00:00Z') / 1000);
  const fiveHourResetSeconds = Math.floor(Date.parse('2026-12-02T15:00:00Z') / 1000);

  // 1. Gói Free chỉ có đúng 1 cửa sổ tuần (7d) không có 5h.
  const freeSingleWindow = parseCodexRateLimitsPayload(
    { account: { type: 'chatgpt', email: 'free-user@example.invalid', planType: 'free' } },
    {
      accountId: 'acc-free-1',
      ordinaryUsageAllowed: true,
      rateLimits: {
        limitId: 'codex-weekly',
        planType: 'free',
        primary: { windowDurationMins: 10_080, usedPercent: 30, resetsAt: futureResetSeconds },
        secondary: null,
        spendControlReached: false,
      },
    },
  );
  assert.equal(freeSingleWindow.workspaceType, 'PERSONAL');
  assert.equal(freeSingleWindow.buckets.length, 1);
  assert.equal(freeSingleWindow.buckets[0].windowKey, '7d');
  assert.equal(freeSingleWindow.windows['5h'], null);
  assert.equal(freeSingleWindow.windows['7d'].remainingPct, 70);
  assert.equal(JSON.stringify(freeSingleWindow).includes('free-user@example.invalid'), false);
  const liveFreeSnapshot = {
    ...freeSingleWindow,
    provider: 'codex',
    probeStatus: 'LIVE',
    validUntilUtc: '2026-12-02T10:05:00Z',
  };
  assert.equal(quotaFloor(liveFreeSnapshot, fixedNow), 70);

  // 2. Gói Business có nhiều bucket trong rateLimitsByLimitId và ordinaryUsageAllowed = false -> bắt buộc trả quotaFloor = 0 và EXHAUSTED.
  const restrictedBusiness = parseCodexRateLimitsPayload(
    { account: { type: 'chatgpt', email: 'biz@example.invalid', planType: 'self_serve_business_usage_based', workspaceName: 'Acme Corp' } },
    {
      accountId: 'acc-biz-1',
      ordinaryUsageAllowed: false,
      rateLimits: {
        limitId: 'codex',
        planType: 'self_serve_business_usage_based',
        primary: { windowDurationMins: 300, usedPercent: 20, resetsAt: fiveHourResetSeconds },
        secondary: { windowDurationMins: 10_080, usedPercent: 10, resetsAt: futureResetSeconds },
        credits: { hasCredits: true, unlimited: false, balance: '12.50' },
        spendControlReached: false,
      },
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          limitName: 'Codex Primary',
          primary: { windowDurationMins: 300, usedPercent: 20, resetsAt: fiveHourResetSeconds },
          secondary: { windowDurationMins: 10_080, usedPercent: 10, resetsAt: futureResetSeconds },
        },
        codex_spark: {
          limitId: 'codex_spark',
          limitName: 'Codex Spark',
          primary: { windowDurationMins: 60, usedPercent: 5, resetsAt: fiveHourResetSeconds },
        },
      },
    },
  );
  assert.equal(restrictedBusiness.workspaceType, 'BUSINESS');
  assert.equal(restrictedBusiness.ordinaryUsageAllowed, false);
  assert.equal(restrictedBusiness.quotaState, 'EXHAUSTED');
  assert.equal(restrictedBusiness.credits.balance, '12.50');
  assert.equal(Object.keys(restrictedBusiness.rateLimitsByLimitId).length, 2);
  assert.equal(
    quotaFloor({ ...restrictedBusiness, provider: 'codex', probeStatus: 'LIVE', validUntilUtc: '2026-12-02T10:05:00Z' }, fixedNow),
    0,
  );
});

test('ACC-08 / POL-04 / POL-09 · Adaptive Watchdog gộp single-flight, giãn backoff + jitter, tôn trọng ordinaryUsageAllowed và không tự bật Credits', async () => {
  assert.equal(classifyUsageProbeFailure('EXIT_NONZERO', 'HTTP 429 Too Many Requests').errorCategory, 'RATE_LIMITED_429');
  assert.equal(classifyUsageProbeFailure('EXIT_NONZERO', '401 Unauthorized login required').errorCategory, 'AUTH_REQUIRED');
  assert.equal(classifyUsageProbeFailure('EXIT_NONZERO', 'Error: out of credits').errorCategory, 'OUT_OF_CREDITS');
  assert.equal(classifyUsageProbeFailure('EXIT_NONZERO', 'Account suspended for policy violation').errorCategory, 'POLICY_SUSPENDED');
  assert.equal(classifyUsageProbeFailure('EXIT_NONZERO', 'ENOTFOUND offline dns lookup failed').errorCategory, 'OFFLINE');

  const firstBackoff = computeAdaptiveBackoffDelay({ consecutiveFailures: 1, baseBackoffMilliseconds: 10_000, randomSource: () => 0.5 });
  const secondBackoff = computeAdaptiveBackoffDelay({ consecutiveFailures: 2, baseBackoffMilliseconds: 10_000, randomSource: () => 0.5 });
  assert.ok(secondBackoff > firstBackoff, 'Backoff must increase exponentially across consecutive failures');

  let clockMilliseconds = Date.parse('2026-12-02T10:00:00Z');
  let probeInvocationCount = 0;
  const scheduledDelays = [];
  const watchdog = createAdaptiveUsageWatchdog({
    clock: () => clockMilliseconds,
    randomSource: () => 0.2,
    scheduleTimer: (_handler, delayMilliseconds) => {
      scheduledDelays.push(delayMilliseconds);
      return { unref() {} };
    },
    cancelTimer: () => {},
    probeProfileSnapshot: async () => {
      probeInvocationCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return {
        probeStatus: 'LIVE',
        quotaState: 'EXHAUSTED',
        ordinaryUsageAllowed: false,
        validUntilUtc: new Date(clockMilliseconds + 60_000).toISOString(),
        buckets: [{ limitId: 'primary', windowKey: '5h', remainingPct: 0, resetAtUtc: new Date(clockMilliseconds + 300_000).toISOString() }],
      };
    },
  });

  try {
    // 5 yêu cầu đồng thời cho cùng 1 hồ sơ phải gộp thành đúng 1 phép đo (single-flight).
    const concurrentResults = await Promise.all([
      watchdog.refreshProfile('codex-profile-1'),
      watchdog.refreshProfile('codex-profile-1'),
      watchdog.refreshProfile('codex-profile-1'),
      watchdog.refreshProfile('codex-profile-1'),
      watchdog.refreshProfile('codex-profile-1'),
    ]);
    assert.equal(probeInvocationCount, 1);
    assert.equal(concurrentResults[0].schedule.recommendedAction, 'WAIT_RESOURCE');
    assert.equal(concurrentResults[0].schedule.autoEnableCreditsAllowed, false);
    assert.equal(concurrentResults[0].schedule.earlyCheckScheduled, true);
    assert.equal(scheduledDelays.length, 1);
    assert.ok(scheduledDelays[0] > 200_000, 'Watchdog must schedule near resetAtUtc instead of 30s fixed polling');

    // Kiểm tra trạng thái UNKNOWN không bao giờ suy diễn thành READY hay bật Credits.
    const unknownSchedule = computeNextWatchdogSchedule({
      snapshot: { probeStatus: 'UNKNOWN', errorCategory: 'OFFLINE' },
      currentTimeMilliseconds: clockMilliseconds,
      consecutiveFailures: 2,
      randomSource: () => 0.5,
    });
    assert.equal(unknownSchedule.recommendedAction, 'UNKNOWN_HOLD');
    assert.equal(unknownSchedule.autoEnableCreditsAllowed, false);
  } finally {
    watchdog.close();
  }
});

test('ACC-05 / ACC-10 · Discovery phân tích đúng đầu ra agy models và model/list, lọc sạch Claude/Custom CLI và Fast giả', () => {
  const antigravityModels = parseAntigravityModelsOutput([
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  ].join('\n'));
  assert.equal(antigravityModels.length, 2);
  assert.deepEqual(antigravityModels[0].supportedEfforts, ['low', 'high', 'xhigh']);
  assert.equal(antigravityModels[0].fastSupported, false);

  const codexModels = parseCodexModelListPayload({
    data: [
      {
        id: 'gpt-6.2-sol',
        model: 'gpt-6.2-sol',
        displayName: 'GPT-6.2 Sol',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'xhigh' }],
        serviceTiers: ['standard', 'fast'],
      },
      {
        id: 'hidden-internal',
        model: 'hidden-internal',
        hidden: true,
      },
    ],
  });
  assert.equal(codexModels.length, 1);
  assert.equal(codexModels[0].fastSupported, true);
  assert.deepEqual(codexModels[0].supportedEfforts, ['low', 'high', 'xhigh']);

  // Bể rỗng -> 0 model gọi được; có hồ sơ POLICY_BLOCKED -> vẫn 0 model gọi được.
  const emptyPool = synthesizeGlobalPoolCapabilities([]);
  assert.equal(emptyPool.hasCallableModel, false);
  assert.equal(emptyPool.providers.claude.status, 'DEFERRED');
  assert.equal(emptyPool.providers.custom_cli.status, 'UNSUPPORTED_FUTURE');

  const blockedOnlyPool = synthesizeGlobalPoolCapabilities([
    { profileId: 'blocked-codex', provider: 'codex', status: 'ACTIVE', complianceStatus: 'POLICY_BLOCKED', capabilities: { models: codexModels } },
  ]);
  assert.equal(blockedOnlyPool.hasCallableModel, false);
});
