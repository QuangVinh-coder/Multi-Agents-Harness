/**
 * Kiểm thử Phase 2 — Lát 2-1: Usage Parser động (1/2/N bucket, 20 PlanType, ordinaryUsageAllowed),
 * Capability Discovery (model/list, agy models) và Adaptive Usage Watchdog (Q5 / ACC-04 / ACC-05 / ACC-08 / POL-04 / POL-09 / N09).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyUsageProbeFailure,
  mapCodexPlanToWorkspaceType,
  parseCodexRateLimitsPayload,
  quotaFloor,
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
