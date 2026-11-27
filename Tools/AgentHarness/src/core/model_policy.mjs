import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fsError, isSafeId, pathKey, windows } from './fs_safe.mjs';

const builtins = ['antigravity', 'codex', 'claude'];
const presets = ['do-an-3-default', 'claude-codex-hybrid', 'all-codex', 'all-claude'];
const roles = ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'LEAD', 'EXECUTOR', 'TESTER', 'CTO', 'COMMENTER', 'REVIEWER'];
const modes = ['auto_promo', 'always_on', 'off'];
const workspaces = ['BUSINESS', 'PERSONAL', 'UNKNOWN'];
const cutoff = '2026-12-31T17:00:00Z';
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const string = (value) => typeof value === 'string' && value.length > 0;
const strings = (value) => Array.isArray(value) && value.every(string) && new Set(value).size === value.length;
const instant = (value) => string(value) && /T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value));
const has = (value, key) => Object.hasOwn(value, key);
const roleKey = (role) => ['LEAD_UI', 'LEAD_BACKEND'].includes(role) ? 'LEAD' : role;
const pct = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
export const isModelId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);

function requirePolicy(condition) {
  if (!condition) throw fsError('ERR_MODEL_POLICY_INVALID');
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

export function nativeExecutable(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /[\0\r\n]/.test(file)) return null;
  try {
    const physical = fs.realpathSync.native(file);
    if (/\.(?:cmd|bat|ps1|sh)$/i.test(file) || /\.(?:cmd|bat|ps1|sh)$/i.test(physical) ||
      (windows && path.extname(physical).toLowerCase() !== '.exe') ||
      /^(?:cmd|powershell|pwsh|bash|sh|wscript|cscript)(?:\.exe)?$/i.test(path.basename(physical))) return null;
    if (!fs.statSync(physical).isFile()) return null;
    fs.accessSync(physical, fs.constants.X_OK);
    return physical;
  } catch {
    return null;
  }
}

export function resolveNativeTool(name, configured) {
  if (configured !== undefined) return nativeExecutable(configured);
  const suffix = windows ? '.exe' : '';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const executable = nativeExecutable(path.join(dir, name + suffix));
    if (executable) return executable;
  }
  return null;
}

function validTuple(providers, tuple) {
  if (!record(tuple) || !has(providers, tuple.provider)) return false;
  const provider = providers[tuple.provider];
  return has(provider.models, tuple.model) && provider.efforts.includes(tuple.effort) &&
    (tuple.userSelectableEffort === undefined || typeof tuple.userSelectableEffort === 'boolean');
}

function validateBuiltinPolicy(policy) {
  requirePolicy(record(policy) && policy.schemaVersion === 2 && instant(policy.updatedAt) && string(policy.ownerApprovalOlId));
  const { routingPolicy: routing, fastModePolicy: fast, banned, providers, customProviderSchema: schema } = policy;
  requirePolicy(record(routing) && routing.mode === 'live_usage_dynamic' && routing.orchestratorQuotaFloorPct === 20 &&
    pct(routing.circuitBreakerThresholdPct) && Number.isSafeInteger(routing.usageProbeMinCacheSeconds) &&
    routing.usageProbeMinCacheSeconds > 0 && typeof routing.preferCrossProviderReview === 'boolean');
  requirePolicy(record(fast) && fast.provider === 'codex' && fast.configKey === 'service_tier' && fast.configValue === 'fast' &&
    fast.promoCutoffUtc === cutoff && instant(fast.promoFreeUntilLocal) && fast.speedMultiplier === 1.5 &&
    fast.evaluateAtDispatchTime === true && strings(fast.promoFreeWorkspaces) &&
    fast.promoFreeWorkspaces.every((item) => workspaces.includes(item)) && strings(fast.allowedProfileModes) &&
    modes.every((mode) => fast.allowedProfileModes.includes(mode)) && fast.allowedProfileModes.length === modes.length &&
    modes.includes(fast.defaultProfileMode));
  requirePolicy(record(providers) && Object.keys(providers).length === builtins.length && builtins.every((id) => has(providers, id)));
  requirePolicy(record(banned) && strings(banned.models) && strings(banned.crossEcosystem) && record(banned.efforts) &&
    Object.entries(banned.efforts).every(([id, entries]) => builtins.includes(id) && strings(entries)));
  for (const [id, provider] of Object.entries(providers)) {
    requirePolicy(record(provider) && string(provider.displayName) && string(provider.cli) && strings(provider.efforts) &&
      provider.efforts.length > 0 && record(provider.models) && Object.keys(provider.models).length > 0);
    requirePolicy(id === 'antigravity'
      ? provider.cli === 'agy' && provider.profileFlag === '--app-data-dir' &&
        isDeepStrictEqual(provider.usageCommand, ['agy', '--print', '/usage', '--output-format', 'json'])
      : provider.cli === id && provider.profileEnv === (id === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'));
    for (const [modelId, model] of Object.entries(provider.models)) {
      requirePolicy(isModelId(modelId) && record(model) && string(model.label) &&
        (model.ownerLocked === true || strings(model.roles)) &&
        (model.roles === undefined || strings(model.roles) && model.roles.every((role) => roles.includes(role))) &&
        (model.ownerLocked === undefined || typeof model.ownerLocked === 'boolean') &&
        (model.minEffort === undefined || provider.efforts.includes(model.minEffort)));
      if (model.sunsetAt !== undefined) {
        requirePolicy(instant(model.sunsetAt) && has(provider.models, model.fallbackModel) && model.fallbackModel !== modelId &&
          provider.models[model.fallbackModel]?.sunsetAt === undefined &&
          (model.fallbackEffort === undefined || provider.efforts.includes(model.fallbackEffort)));
      } else requirePolicy(model.fallbackModel === undefined && model.fallbackEffort === undefined);
    }
  }
  requirePolicy(record(schema) &&
    isDeepStrictEqual(schema.requiredFields, ['id', 'displayName', 'cli', 'modelFlag', 'effortFlag', 'models']) &&
    isDeepStrictEqual(schema.optionalFields, ['profileEnv', 'profileFlag', 'usageCommand', 'supportsFastMode']));
  requirePolicy(record(policy.presets) && presets.includes(policy.defaultPreset) &&
    Object.keys(policy.presets).length === presets.length && presets.every((id) => has(policy.presets, id)));
  for (const preset of Object.values(policy.presets)) {
    requirePolicy(record(preset) && string(preset.label) && string(preset.description) && record(preset.roles) &&
      Object.entries(preset.roles).every(([role, tuple]) => roles.includes(role) && validTuple(providers, tuple)));
    if (preset.hardPins !== undefined) {
      requirePolicy(record(preset.hardPins) && Object.entries(preset.hardPins).every(([role, tuple]) =>
        roles.includes(role) && validTuple(providers, tuple) &&
        (tuple.appliesTo === undefined || role === 'COMMENTER' && tuple.appliesTo === 'unity-csharp-only')));
    }
  }
}

function validateCustom(custom, schema, templates, providers) {
  const reject = () => { throw fsError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED'); };
  if (!record(custom) || !isSafeId(custom.id) || has(providers, custom.id) ||
    !schema.requiredFields.every((key) => has(custom, key)) ||
    Object.keys(custom).some((key) => ![...schema.requiredFields, ...schema.optionalFields].includes(key))) reject();
  const template = templates.find((item) => item?.id === custom.id);
  const executable = nativeExecutable(custom.cli);
  if (!template || !executable || pathKey(executable) !== pathKey(nativeExecutable(template.cli)) ||
    !string(custom.displayName) || !record(custom.models) || !Object.keys(custom.models).length ||
    !record(template.models) || !strings(template.efforts) || !template.efforts.length ||
    !['modelFlag', 'effortFlag', 'profileEnv', 'profileFlag', 'usageCommand', 'supportsFastMode']
      .every((key) => isDeepStrictEqual(custom[key], template[key]))) reject();
  const flags = [custom.modelFlag, custom.effortFlag, custom.profileFlag].filter((flag) => flag !== undefined);
  if (!flags.every((flag) => typeof flag === 'string' && /^--?[a-zA-Z][\w-]*$/.test(flag)) ||
    new Set(flags).size !== flags.length || Boolean(custom.profileFlag) === Boolean(custom.profileEnv) ||
    (custom.profileEnv && !/^[A-Z][A-Z0-9_]*_(?:HOME|DIR|PATH)$/.test(custom.profileEnv)) ||
    custom.supportsFastMode === true ||
    (custom.usageCommand !== undefined && (!Array.isArray(custom.usageCommand) ||
      custom.usageCommand.some((arg) => !string(arg) || arg === custom.profileFlag || arg.startsWith(custom.profileFlag + '='))))) reject();
  for (const [key, value] of Object.entries(custom.models)) {
    if (!isModelId(key) || !has(template.models, key) || !isDeepStrictEqual(value, template.models[key]) ||
      !record(value) || !strings(value.roles) || !value.roles.every((role) => roles.includes(role)) ||
      (value.efforts !== undefined && (!strings(value.efforts) || !value.efforts.every((effort) => template.efforts.includes(effort))))) reject();
  }
  const { dev, ino } = fs.lstatSync(executable, { bigint: true });
  return { ...structuredClone(custom), cli: executable, launchExecutable: custom.cli, approvedRealExecutable: executable,
    approvedExecutableIdentity: { dev, ino }, efforts: [...template.efforts], custom: true };
}

export function loadModelPolicy({ policyPath, customProviders = [], customAllowlist = [] } = {}) {
  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8').replace(/^\uFEFF/, ''));
    validateBuiltinPolicy(policy);
  } catch (cause) {
    throw fsError('ERR_MODEL_POLICY_INVALID', {}, cause);
  }
  if (!Array.isArray(customProviders) || !Array.isArray(customAllowlist)) throw fsError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED');
  for (const custom of customProviders) {
    const validated = validateCustom(custom, policy.customProviderSchema, customAllowlist, policy.providers);
    Object.defineProperty(policy.providers, custom.id, { value: validated, enumerable: true });
  }
  return freeze(policy);
}

export function validateSlotWithPolicy({ policy, presetId = policy?.defaultPreset, slot, nowUtcMs,
  autoFallbackSunset = false, scope = 'unity-csharp-only' } = {}) {
  if (!record(slot) || !has(policy?.presets ?? {}, presetId) || !roles.includes(roleKey(slot.role)) ||
    ![slot.provider, slot.model, slot.effort].every(string) || !Number.isFinite(nowUtcMs) ||
    typeof autoFallbackSunset !== 'boolean') throw fsError('ERR_INVALID_POLICY_SLOT');
  const { role, provider, model, effort, workerCount = 1 } = slot;
  if (!Number.isSafeInteger(workerCount) || workerCount < 1) throw fsError('ERR_INVALID_POLICY_SLOT');
  const normalized = { role, provider, model, effort, workerCount };
  const configured = has(policy.providers, provider) ? policy.providers[provider] : null;
  const banned = policy.banned;
  if (banned.models.includes(model) || banned.crossEcosystem.includes(model) ||
    (provider === 'antigravity' && model.startsWith('claude-') && banned.crossEcosystem.includes('claude-inside-antigravity')) ||
    (has(banned.efforts, provider) && banned.efforts[provider].includes(effort))) throw fsError('ERR_POLICY_BANNED');
  const definition = configured && has(configured.models, model) ? configured.models[model] : null;
  if (!definition) throw fsError('ERR_PROVIDER_MODEL_MISMATCH');
  if (definition.ownerLocked) throw fsError('ERR_POLICY_OWNER_LOCKED');
  if (definition.sunsetAt && nowUtcMs >= Date.parse(definition.sunsetAt)) {
    if (!autoFallbackSunset) throw fsError('ERR_POLICY_MODEL_SUNSET');
    return {
      ...validateSlotWithPolicy({ policy, presetId, nowUtcMs, scope,
        slot: { ...normalized, model: definition.fallbackModel, effort: definition.fallbackEffort ?? effort } }),
      sunsetFallbackApplied: true,
    };
  }
  const preset = policy.presets[presetId];
  const roleName = roleKey(role);
  const preferred = preset.roles[roleName];
  const presetModel = preferred?.provider === provider && preferred?.model === model;
  const allowedEfforts = definition.efforts ?? configured.efforts;
  if (!(presetModel && (preferred.effort === effort || preferred.userSelectableEffort === true)) &&
    !definition.roles?.includes(roleName)) throw fsError('ERR_POLICY_ROLE_FORBIDDEN');
  if (!allowedEfforts.includes(effort) ||
    (definition.minEffort && configured.efforts.indexOf(effort) < configured.efforts.indexOf(definition.minEffort))) {
    throw fsError('ERR_POLICY_EFFORT_FORBIDDEN');
  }
  const pin = preset.hardPins?.[roleName];
  if (pin && (!pin.appliesTo || pin.appliesTo === scope) &&
    (pin.provider !== provider || pin.model !== model || pin.effort !== effort)) throw fsError('ERR_POLICY_HARD_PIN');
  if (provider === 'codex' && workerCount > 1 && (model !== 'gpt-6.2-sol' || effort !== 'high')) {
    throw fsError('ERR_FANOUT_REQUIRES_SOL_HIGH');
  }
  return normalized;
}

export function resolveDispatchFastMode({ provider, workspaceType = 'UNKNOWN', profileFastMode, policy, nowUtcMs } = {}) {
  const config = policy?.fastModePolicy;
  const mode = profileFastMode ?? config?.defaultProfileMode;
  if (!config || !modes.includes(mode) || !workspaces.includes(workspaceType) ||
    !Number.isFinite(nowUtcMs) || !Number.isFinite(new Date(nowUtcMs).getTime())) throw fsError('ERR_INVALID_FAST_MODE_INPUT');
  let reason = 'PROVIDER_UNSUPPORTED';
  if (provider === 'codex') {
    if (mode === 'always_on') reason = 'PROFILE_ALWAYS_ON';
    else if (mode === 'off') reason = 'PROFILE_OFF';
    else if (!config.promoFreeWorkspaces.includes(workspaceType)) reason = 'NON_PROMO_WORKSPACE';
    else if (nowUtcMs >= Date.parse(config.promoCutoffUtc)) reason = 'PROMO_EXPIRED';
    else reason = 'PROMO_ACTIVE_BUSINESS';
  }
  const enabled = reason === 'PROFILE_ALWAYS_ON' || reason === 'PROMO_ACTIVE_BUSINESS';
  return { enabled, reason, configKey: enabled ? config.configKey : null,
    configValue: enabled ? config.configValue : null, evaluatedAtUtc: new Date(nowUtcMs).toISOString() };
}

export function isolatedCliEnv(profileEnv, authDir) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (profileEnv) env[profileEnv] = authDir;
  return env;
}
