/**
 * Khám phá năng lực model, mức effort và chế độ Fast 1.5x thực tế từ từng hồ sơ tài khoản (ACC-05).
 * Không gửi lượt suy luận đốt quota; chỉ đọc metadata từ model/list (Codex) và agy models (Antigravity).
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { createFileSystemError } from './safe_file_system_operation.mjs';
import { isolatedCliEnv, nativeExecutable } from './model_policy.mjs';
import { runBoundedCli } from './usage_probes.mjs';

const DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS = 8_000;
const MAXIMUM_CAPABILITY_OUTPUT_BYTES = 524_288;
const EFFORT_SUFFIX_PATTERN = /^(.*?)-(low|medium|high|xhigh|max)$/iu;
const CANONICAL_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Chuẩn hóa danh sách mức effort và sắp theo thứ tự tăng dần chuẩn. */
function normalizeEffortList(rawEfforts) {
  const uniqueEfforts = new Set();
  for (const rawItem of rawEfforts ?? []) {
    const effortValue = typeof rawItem === 'string'
      ? rawItem
      : typeof rawItem?.reasoningEffort === 'string'
        ? rawItem.reasoningEffort
        : typeof rawItem?.effort === 'string'
          ? rawItem.effort
          : '';
    const normalized = effortValue.trim().toLowerCase();
    if (normalized) uniqueEfforts.add(normalized);
  }
  return [...uniqueEfforts].sort((left, right) => {
    const leftOrder = CANONICAL_EFFORT_ORDER.indexOf(left);
    const rightOrder = CANONICAL_EFFORT_ORDER.indexOf(right);
    if (leftOrder !== -1 && rightOrder !== -1) return leftOrder - rightOrder;
    if (leftOrder !== -1) return -1;
    if (rightOrder !== -1) return 1;
    return left.localeCompare(right);
  });
}

/**
 * Phân tích đầu ra của lệnh `agy models` (dạng `<model-id>\t<Display Name>`).
 * Gom các biến thể hậu tố `-low/-medium/-high/-xhigh/-max` về đúng model gốc kèm danh sách effort khả dụng.
 */
export function parseAntigravityModelsOutput(stdoutText) {
  const modelsByBaseIdentifier = new Map();
  const lines = String(stdoutText ?? '').split(/\r?\n/u);
  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine || /^fetching\b/iu.test(trimmedLine)) continue;
    const columns = trimmedLine.split('\t');
    const rawIdentifier = columns[0]?.trim();
    if (!rawIdentifier || !/^[a-z0-9][a-z0-9._-]{1,127}$/iu.test(rawIdentifier)) continue;
    const rawDisplayName = (columns[1] ?? rawIdentifier).trim();
    const effortMatch = EFFORT_SUFFIX_PATTERN.exec(rawIdentifier);
    const baseModelIdentifier = effortMatch ? effortMatch[1] : rawIdentifier;
    const effortLevel = effortMatch ? effortMatch[2].toLowerCase() : null;
    const cleanDisplayName = effortMatch
      ? rawDisplayName.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/iu, '').trim() || baseModelIdentifier
      : rawDisplayName;

    let modelEntry = modelsByBaseIdentifier.get(baseModelIdentifier);
    if (!modelEntry) {
      modelEntry = {
        id: baseModelIdentifier,
        model: baseModelIdentifier,
        displayName: cleanDisplayName,
        supportedEfforts: new Set(),
        rawVariants: new Set(),
        defaultEffort: null,
        fastSupported: false,
      };
      modelsByBaseIdentifier.set(baseModelIdentifier, modelEntry);
    }
    modelEntry.rawVariants.add(rawIdentifier);
    if (effortLevel) modelEntry.supportedEfforts.add(effortLevel);
  }

  return [...modelsByBaseIdentifier.values()].map((entry) => {
    const supportedEfforts = normalizeEffortList([...entry.supportedEfforts]);
    const defaultEffort = supportedEfforts.includes('high')
      ? 'high'
      : supportedEfforts.includes('medium')
        ? 'medium'
        : supportedEfforts[0] ?? 'medium';
    return {
      id: entry.id,
      model: entry.model,
      displayName: entry.displayName,
      supportedEfforts: supportedEfforts.length > 0 ? supportedEfforts : ['medium'],
      defaultEffort,
      fastSupported: false,
      rawVariants: [...entry.rawVariants],
    };
  });
}

/** Chuẩn hóa danh sách model từ phản hồi JSON-RPC `model/list` của Codex CLI 0.170. */
export function parseCodexModelListPayload(modelListResult) {
  const rawModels = Array.isArray(modelListResult?.data)
    ? modelListResult.data
    : Array.isArray(modelListResult?.models)
      ? modelListResult.models
      : [];
  const normalizedModels = [];
  for (const rawModel of rawModels) {
    if (!rawModel || typeof rawModel !== 'object' || rawModel.hidden === true) continue;
    const modelIdentifier = String(rawModel.model ?? rawModel.id ?? '').trim();
    if (!modelIdentifier) continue;
    const supportedEfforts = normalizeEffortList(rawModel.supportedReasoningEfforts);
    const defaultEffort = typeof rawModel.defaultReasoningEffort === 'string' && rawModel.defaultReasoningEffort.trim()
      ? rawModel.defaultReasoningEffort.trim().toLowerCase()
      : supportedEfforts[0] ?? 'high';
    const rawTiers = [
      ...(Array.isArray(rawModel.serviceTiers) ? rawModel.serviceTiers : []),
      ...(Array.isArray(rawModel.additionalSpeedTiers) ? rawModel.additionalSpeedTiers : []),
    ].map((tierItem) => {
      if (typeof tierItem === 'string') return tierItem.trim().toLowerCase();
      return String(tierItem?.tier ?? tierItem?.id ?? tierItem?.name ?? '').trim().toLowerCase();
    }).filter(Boolean);
    const fastSupported = rawTiers.includes('fast') ||
      String(rawModel.defaultServiceTier ?? '').trim().toLowerCase() === 'fast';

    normalizedModels.push({
      id: modelIdentifier,
      model: modelIdentifier,
      displayName: typeof rawModel.displayName === 'string' && rawModel.displayName.trim()
        ? rawModel.displayName.trim()
        : modelIdentifier,
      supportedEfforts: supportedEfforts.length > 0 ? supportedEfforts : [defaultEffort],
      defaultEffort,
      isDefault: Boolean(rawModel.isDefault),
      fastSupported,
      serviceTiers: [...new Set(rawTiers)],
    });
  }
  return normalizedModels;
}

/** Tạo giao thức JSON-RPC hỏi `account/read` và `model/list` trên `codex app-server` (không gửi inference). */
function createCodexCapabilitiesProtocol() {
  const decoder = new StringDecoder('utf8');
  const replies = new Map();
  let pendingLine = '';
  let parsedCapabilityResult = null;
  const writeMessage = (stream, method, identifier, parameters = {}) => {
    stream.write(JSON.stringify({ jsonrpc: '2.0', id: identifier, method, params: parameters }) + '\n');
  };
  const handleLine = (line, stream) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (![1, 2, 3].includes(message.id)) return;
    if (message.method || replies.has(message.id) || message.error || !message.result || (message.id !== 1 && !replies.has(1))) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    replies.set(message.id, message.result);
    if (message.id === 1) {
      writeMessage(stream, 'initialized');
      writeMessage(stream, 'account/read', 2);
      writeMessage(stream, 'model/list', 3, { includeHidden: false });
    } else if (replies.has(2) && replies.has(3)) {
      const account = replies.get(2)?.account ?? null;
      const models = parseCodexModelListPayload(replies.get(3));
      parsedCapabilityResult = {
        provider: 'codex',
        capable: models.length > 0,
        planType: account?.planType ?? null,
        workspaceName: account?.workspaceName ?? null,
        fastSupported: models.some((modelItem) => modelItem.fastSupported),
        models,
      };
      stream.end();
    }
  };
  return {
    start: (stream) => writeMessage(stream, 'initialize', 1, {
      clientInfo: { name: 'agent-harness-capabilities', version: '2.5.0' },
    }),
    receive(chunk, stream) {
      pendingLine += decoder.write(chunk);
      const lines = pendingLine.split(/\r?\n/u);
      pendingLine = lines.pop();
      for (const line of lines) handleLine(line, stream);
    },
    result() {
      if ((pendingLine + decoder.end()).trim()) throw createFileSystemError('INVALID_RESPONSE');
      return parsedCapabilityResult;
    },
  };
}

/** Đo danh sách model, effort và khả năng Fast 1.5x thực tế của một hồ sơ Codex. */
export async function probeCodexCapabilitiesLive({
  authDir,
  executable,
  executableArgs = [],
  timeoutMs = DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS,
  now = Date.now,
} = {}) {
  const resolvedExecutable = nativeExecutable(executable);
  if (typeof authDir !== 'string' || !filePath.isAbsolute(authDir) || !resolvedExecutable) {
    return {
      provider: 'codex',
      capable: false,
      discoveredAtUtc: new Date(now()).toISOString(),
      reason: 'CAPABILITY_PROBE_INVALID_OPTIONS',
      fastSupported: false,
      models: [],
    };
  }
  const canonicalDirectory = fileSystem.realpathSync.native(authDir);
  const execution = await runBoundedCli({
    executable: resolvedExecutable,
    args: [...executableArgs, 'app-server'],
    cwd: canonicalDirectory,
    env: isolatedCliEnv('CODEX_HOME', canonicalDirectory),
    timeoutMs,
    maxBytes: MAXIMUM_CAPABILITY_OUTPUT_BYTES,
    protocol: createCodexCapabilitiesProtocol(),
  });
  if (execution.reason || !execution.value) {
    return {
      provider: 'codex',
      capable: false,
      discoveredAtUtc: new Date(now()).toISOString(),
      reason: execution.reason ?? 'CAPABILITY_PROBE_FAILED',
      fastSupported: false,
      models: [],
    };
  }
  return {
    ...execution.value,
    discoveredAtUtc: new Date(now()).toISOString(),
    reason: null,
  };
}

/** Đo danh sách model và effort thực tế của hồ sơ Antigravity qua lệnh `agy models`. */
export async function probeAntigravityCapabilitiesLive({
  authDir,
  executable,
  executableArgs = [],
  timeoutMs = DEFAULT_CAPABILITY_TIMEOUT_MILLISECONDS,
  now = Date.now,
  antigravityUsageTransport = null,
} = {}) {
  const resolvedExecutable = nativeExecutable(executable);
  if (typeof authDir !== 'string' || !filePath.isAbsolute(authDir)) {
    return {
      provider: 'antigravity',
      capable: false,
      discoveredAtUtc: new Date(now()).toISOString(),
      reason: 'CAPABILITY_PROBE_INVALID_OPTIONS',
      fastSupported: false,
      models: [],
    };
  }
  const canonicalDirectory = fileSystem.realpathSync.native(authDir);
  const commandOptions = {
    executable: resolvedExecutable,
    args: [...executableArgs, 'models'],
    cwd: canonicalDirectory,
    env: isolatedCliEnv(null, canonicalDirectory),
    timeoutMs,
    maxBytes: MAXIMUM_CAPABILITY_OUTPUT_BYTES,
    protocol: null,
  };
  let execution;
  if (antigravityUsageTransport && typeof antigravityUsageTransport.listModels === 'function') {
    execution = await antigravityUsageTransport.listModels(commandOptions);
  } else if (antigravityUsageTransport) {
    return {
      provider: 'antigravity',
      capable: false,
      discoveredAtUtc: new Date(now()).toISOString(),
      reason: 'ERROR_ANTIGRAVITY_WSL_MODELS_UNSUPPORTED',
      fastSupported: false,
      models: [],
    };
  } else if (resolvedExecutable) {
    execution = await runBoundedCli(commandOptions);
  } else {
    execution = { reason: 'SPAWN_FAILED' };
  }
  if (execution.reason || !execution.value) {
    return {
      provider: 'antigravity',
      capable: false,
      discoveredAtUtc: new Date(now()).toISOString(),
      reason: execution.reason ?? 'CAPABILITY_PROBE_FAILED',
      fastSupported: false,
      models: [],
    };
  }
  const models = parseAntigravityModelsOutput(Buffer.from(execution.value).toString('utf8'));
  return {
    provider: 'antigravity',
    capable: models.length > 0,
    discoveredAtUtc: new Date(now()).toISOString(),
    reason: models.length > 0 ? null : 'NO_MODELS_DISCOVERED',
    fastSupported: false,
    models,
  };
}

/**
 * Tổng hợp năng lực model, effort và Fast 1.5x khả dụng trên toàn Global Account Pool.
 * Chỉ đưa vào danh sách gửi được những hồ sơ ACTIVE, đã xác thực, không bị POLICY_BLOCKED và thực sự có năng lực.
 */
export function synthesizeGlobalPoolCapabilities(profiles, policy = null) {
  const providerBuckets = {
    codex: { provider: 'codex', status: 'NO_ACCOUNT', capableProfiles: 0, fastSupported: false, models: new Map() },
    antigravity: { provider: 'antigravity', status: 'NO_ACCOUNT', capableProfiles: 0, fastSupported: false, models: new Map() },
    claude: {
      provider: 'claude',
      status: 'DEFERRED',
      reason: 'Tạm gác đăng nhập Claude Code.',
      capableProfiles: 0,
      fastSupported: false,
      models: new Map(),
    },
    custom_cli: {
      provider: 'custom_cli',
      status: 'UNSUPPORTED_FUTURE',
      reason: 'Custom CLI đang ở trạng thái mở rộng tương lai, chưa hỗ trợ chạy trực tiếp.',
      capableProfiles: 0,
      fastSupported: false,
      models: new Map(),
    },
  };

  for (const profile of profiles ?? []) {
    if (!profile || profile.status !== 'ACTIVE') continue;
    if (profile.complianceStatus === 'PROHIBITED' || profile.complianceStatus === 'POLICY_BLOCKED' ||
      profile.complianceStatus === 'EXPIRED' || profile.complianceStatus === 'UNKNOWN') {
      continue;
    }
    if (profile.authState === 'AUTH_REQUIRED' || profile.authState === 'UNAUTHENTICATED') continue;
    const providerBucket = providerBuckets[profile.provider];
    if (!providerBucket || providerBucket.status === 'DEFERRED' || providerBucket.status === 'UNSUPPORTED_FUTURE') continue;

    let discoveredModels = Array.isArray(profile.capabilities?.models) && profile.capabilities.models.length > 0
      ? profile.capabilities.models
      : [];

    // Nếu hồ sơ vừa đăng ký chưa kịp probe model/list nhưng đã đăng nhập hợp lệ, chỉ suy ra tối thiểu từ policy của đúng hãng đang có tài khoản.
    if (discoveredModels.length === 0 && policy?.providers?.[profile.provider]?.models) {
      const policyModels = policy.providers[profile.provider].models;
      const fallbackEfforts = policy.providers[profile.provider].efforts ?? ['low', 'medium', 'high'];
      const fastPolicyConfigured = policy.fastModePolicy?.provider === profile.provider &&
        policy.fastModePolicy?.configValue === 'fast';
      const promoWorkspaces = Array.isArray(policy.fastModePolicy?.promoFreeWorkspaces)
        ? policy.fastModePolicy.promoFreeWorkspaces
        : ['BUSINESS'];
      const profileAllowsFast = profile.fastMode !== 'off' &&
        (profile.fastMode === 'always_on' || promoWorkspaces.includes(profile.workspaceType));
      const fastEligible = Boolean(fastPolicyConfigured && profileAllowsFast);
      discoveredModels = Object.entries(policyModels)
        .filter(([, modelMetadata]) => modelMetadata?.retired !== true)
        .map(([modelIdentifier, modelMetadata]) => ({
          id: modelIdentifier,
          model: modelIdentifier,
          displayName: modelMetadata.displayName ?? modelIdentifier,
          supportedEfforts: Array.isArray(modelMetadata.efforts) && modelMetadata.efforts.length > 0
            ? modelMetadata.efforts
            : fallbackEfforts,
          defaultEffort: fallbackEfforts.includes('high') ? 'high' : fallbackEfforts[0] ?? 'medium',
          fastSupported: fastEligible,
          source: 'POLICY_FALLBACK_FOR_AUTHENTICATED_PROFILE',
        }));
    }

    if (discoveredModels.length === 0) continue;
    providerBucket.capableProfiles += 1;
    providerBucket.status = 'CAPABLE';

    for (const modelItem of discoveredModels) {
      const existingModel = providerBucket.models.get(modelItem.id);
      const modelFastSupported = Boolean(modelItem.fastSupported) &&
        !(profile.provider === 'codex' && profile.workspaceType === 'PERSONAL' && !modelItem.serviceTiers?.includes('fast'));
      if (modelFastSupported) providerBucket.fastSupported = true;
      if (!existingModel) {
        providerBucket.models.set(modelItem.id, {
          id: modelItem.id,
          model: modelItem.model ?? modelItem.id,
          label: modelItem.displayName ?? modelItem.label ?? modelItem.id,
          displayName: modelItem.displayName ?? modelItem.label ?? modelItem.id,
          provider: profile.provider,
          supportedEfforts: normalizeEffortList(modelItem.supportedEfforts),
          defaultEffort: modelItem.defaultEffort ?? 'high',
          fastSupported: modelFastSupported,
          profileIds: [profile.profileId],
        });
      } else {
        existingModel.supportedEfforts = normalizeEffortList([
          ...existingModel.supportedEfforts,
          ...(modelItem.supportedEfforts ?? []),
        ]);
        existingModel.fastSupported = existingModel.fastSupported || modelFastSupported;
        if (!existingModel.profileIds.includes(profile.profileId)) {
          existingModel.profileIds.push(profile.profileId);
        }
      }
    }
  }

  const callableModels = [];
  const providers = {};
  for (const [providerKey, bucket] of Object.entries(providerBuckets)) {
    const modelList = [...bucket.models.values()];
    providers[providerKey] = {
      provider: providerKey,
      status: bucket.status,
      reason: bucket.reason ?? (bucket.capableProfiles > 0 ? null : 'Chưa có tài khoản khả dụng.'),
      capableProfiles: bucket.capableProfiles,
      fastSupported: bucket.fastSupported,
      models: modelList,
    };
    callableModels.push(...modelList);
  }

  return {
    hasCallableModel: callableModels.length > 0,
    totalCallableModels: callableModels.length,
    providers,
    models: callableModels,
  };
}
