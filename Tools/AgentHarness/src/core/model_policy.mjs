/**
 * Core đọc chính sách model và effort để runtime kiểm phân công trước khi mở CLI.
 * Bản Portable có dữ liệu chính sách dự phòng khi dự án chưa có cấu hình.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createFileSystemError, isSafeId, pathKey, windows } from './safe_file_system_operation.mjs';

/** Policy dự phòng khi bản Portable khởi động ở thư mục chưa có policy của dự án. */
export const BUNDLED_DEFAULT_POLICY = {
  "schemaVersion": 2,
  "updatedAt": "2026-12-03T09:20:00+07:00",
  "ownerApprovalOlId": "OL-2026-12-03-A12",
  "routingPolicy": {
    "mode": "live_usage_dynamic",
    "replacesFixedRatio": "70_30_removed_per_outsider_audit",
    "orchestratorQuotaFloorPct": 20,
    "circuitBreakerThresholdPct": 15,
    "usageProbeMinCacheSeconds": 60,
    "preferCrossProviderReview": true
  },
  "fastModePolicy": {
    "provider": "codex",
    "configKey": "service_tier",
    "configValue": "fast",
    "speedMultiplier": 1.5,
    "promoFreeWorkspaces": ["BUSINESS"],
    "promoFreeUntilLocal": "2026-12-31T23:59:59+07:00",
    "promoCutoffUtc": "2026-12-31T17:00:00Z",
    "allowedProfileModes": ["auto_promo", "always_on", "off"],
    "defaultProfileMode": "auto_promo",
    "evaluateAtDispatchTime": true
  },
  "banned": {
    "models": ["gemini-3.8-flash", "gemini-flash", "gemini-flash-lite"],
    "crossEcosystem": ["claude-inside-antigravity"],
    "efforts": {
      "claude": ["max"]
    }
  },
  "providers": {
    "antigravity": {
      "displayName": "Google Antigravity (Gemini 4)",
      "cli": "agy",
      "profileFlag": "--app-data-dir",
      "usageCommand": ["agy", "--print", "/usage", "--output-format", "json"],
      "modelsCommand": ["agy", "models"],
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "gemini-pro-orchestrator-neon": { "label": "Orchestrator (Neon)", "roles": ["ORCHESTRATOR"] },
        "gemini-pro-orchestrator-argon": { "label": "Orchestrator (Argon)", "roles": ["ORCHESTRATOR"], "sunsetAt": "2026-11-30T00:00:00+07:00", "fallbackModel": "gemini-pro-orchestrator-neon" },
        "gemini-4-neon": { "label": "Gemini 4 Neon", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "MAINTAINER", "LEAD", "EXECUTOR", "TESTER", "CTO", "REVIEWER"] },
        "gemini-4-argon": { "label": "Gemini 4 Argon", "roles": ["ORCHESTRATOR", "PLANNER", "CTO"], "sunsetAt": "2026-11-30T00:00:00+07:00", "fallbackModel": "gemini-4-neon", "fallbackEffort": "xhigh" },
        "gemini-4-hydrogen": { "label": "Gemini 4 Hydrogen", "roles": ["COMMENTER"], "minEffort": "high" },
        "gemini-4-carbon": { "label": "Gemini 4 Carbon", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "MAINTAINER", "CTO"] }
      }
    },
    "codex": {
      "displayName": "OpenAI Codex CLI (GPT-6.2)",
      "cli": "codex",
      "profileEnv": "CODEX_HOME",
      "supportsMultiWorkspaceDiscovery": true,
      "supportsFastMode": true,
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "gpt-6.2-sol": { "label": "GPT-6.2 Sol", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "MAINTAINER", "LEAD", "EXECUTOR", "TESTER", "CTO", "REVIEWER"] },
        "gpt-6.2-astra": { "label": "GPT-6.2 Astra", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "MAINTAINER", "LEAD", "CTO", "TESTER", "REVIEWER"] }
      }
    },
    "claude": {
      "displayName": "Anthropic Claude Code",
      "cli": "claude",
      "profileEnv": "CLAUDE_CONFIG_DIR",
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "claude-opus-5.5": { "label": "Claude Opus 5.5", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "MAINTAINER", "CTO", "REVIEWER"] },
        "claude-sonnet-5.5": { "label": "Claude Sonnet 5.5", "roles": ["PLANNER", "RESEARCHER", "MAINTAINER", "EXECUTOR", "TESTER", "LEAD"] }
      }
    }
  },
  "customProviderSchema": {
    "requiredFields": ["id", "displayName", "cli", "modelFlag", "effortFlag", "models"],
    "optionalFields": ["profileEnv", "profileFlag", "usageCommand", "supportsFastMode"]
  },
  "defaultPreset": "harness-default",
  "presets": {
    "harness-default": {
      "label": "Harness Default (Gemini + Codex)",
      "description": "Gemini điều phối và khảo sát. Codex thực thi và kiểm định. Harness định tuyến theo hạn mức còn lại.",
      "roles": {
        "ORCHESTRATOR": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "RESEARCHER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "MAINTAINER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "COMMENTER": { "provider": "antigravity", "model": "gemini-4-hydrogen", "effort": "high" }
      }
    },
    "claude-codex-hybrid": {
      "label": "Claude Code + Codex Hybrid",
      "description": "Dành cho người dùng kết hợp Claude Code điều phối/review với Codex thực thi tốc độ cao.",
      "roles": {
        "ORCHESTRATOR": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high" },
        "RESEARCHER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "MAINTAINER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" }
      }
    },
    "all-codex": {
      "label": "All-Codex Team",
      "description": "Dành cho người dùng chỉ sử dụng gói Codex Subscription.",
      "roles": {
        "ORCHESTRATOR": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium", "userSelectableEffort": true },
        "PLANNER": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "RESEARCHER": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "MAINTAINER": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" }
      }
    },
    "all-claude": {
      "label": "All-Claude Code Team",
      "description": "Dành cho người dùng chỉ sử dụng Claude Code.",
      "roles": {
        "ORCHESTRATOR": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high" },
        "RESEARCHER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "MAINTAINER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "LEAD": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "EXECUTOR": { "provider": "claude", "model": "claude-sonnet-5.5", "effort": "high" },
        "TESTER": { "provider": "claude", "model": "claude-sonnet-5.5", "effort": "high" },
        "CTO": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" }
      }
    }
  }
};

const builtins = ['antigravity', 'codex', 'claude'];
const presets = ['harness-default', 'claude-codex-hybrid', 'all-codex', 'all-claude'];
// Dữ liệu cũ có thể chứa tên preset và phạm vi từ trước khi Harness tách thành dự án dùng chung.
const legacyPresetId = 'do-an-3-default';
const legacyCommentScope = 'unity-csharp-only';
const roles = ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'LEAD', 'EXECUTOR', 'TESTER', 'CTO', 'COMMENTER', 'REVIEWER'];
const modes = ['auto_promo', 'always_on', 'off'];
const workspaces = ['BUSINESS', 'PERSONAL', 'UNKNOWN'];
const cutoff = '2026-12-31T17:00:00Z';
const antigravityArgonSunset = Date.parse('2026-11-30T00:00:00+07:00');
// Nhận object thường, không nhận null hoặc mảng.
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
// Chỉ nhận chuỗi không rỗng.
const string = (value) => typeof value === 'string' && value.length > 0;
// Nhận danh sách chuỗi không rỗng và không có phần tử lặp.
const strings = (value) => Array.isArray(value) && value.every(string) && new Set(value).size === value.length;
// Nhận thời điểm có múi giờ và có thể phân tích thành ngày hợp lệ.
const instant = (value) => string(value) && /T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value));
// Kiểm tra thuộc tính riêng của object, không tra chuỗi prototype.
const has = (value, key) => Object.hasOwn(value, key);

/** Đổi mã preset cũ thành mã hiện tại khi đọc cấu hình, yêu cầu hoặc lượt đã lưu. */
export function normalizePresetId(presetId) {
  return presetId === legacyPresetId ? BUNDLED_DEFAULT_POLICY.defaultPreset : presetId;
}

/** Giữ hiệu lực của pin cũ trên stack đúng phạm vi khi đọc lượt đã lưu. */
function normalizePolicyScope(scope) {
  return scope === legacyCommentScope ? 'unity' : scope;
}

/** Chuyển bản cấu hình cũ trong bộ nhớ trước khi kiểm schema, giữ các vai trò do dự án khai báo. */
function normalizeLegacyPolicy(policy) {
  if (!record(policy?.presets) || !has(policy.presets, legacyPresetId)) return;
  const defaultPresetId = BUNDLED_DEFAULT_POLICY.defaultPreset;
  requirePolicy(!has(policy.presets, defaultPresetId));
  const previousPreset = policy.presets[legacyPresetId];
  if (record(previousPreset) && previousPreset.label === 'Do an 3 Default (Gemini + Codex)') {
    previousPreset.label = BUNDLED_DEFAULT_POLICY.presets[defaultPresetId].label;
    previousPreset.description = BUNDLED_DEFAULT_POLICY.presets[defaultPresetId].description;
  }
  policy.presets = Object.fromEntries(Object.entries(policy.presets)
    .map(([presetId, preset]) => [normalizePresetId(presetId), preset]));
  policy.defaultPreset = normalizePresetId(policy.defaultPreset);
}
// Gộp hai vai con của LEAD để tra preset bằng cùng một khóa.
const roleKey = (role) => ['LEAD_UI', 'LEAD_BACKEND'].includes(role) ? 'LEAD' : role;
// Giới hạn phần trăm trong khoảng hữu hạn từ 0 đến 100.
const isValidPercentageValue = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
/** Kiểm ID model bắt đầu bằng chữ hoặc số, dùng ký tự cho phép và dài tối đa 128 ký tự. */
export const isModelId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);

// Dừng nạp policy bằng một mã lỗi chung khi điều kiện bắt buộc sai.
function requirePolicy(condition) {
  if (!condition) throw createFileSystemError('ERR_MODEL_POLICY_INVALID');
}

/**
 * Khóa cả object lồng nhau để các nơi dùng chung không sửa policy đã nạp.
 * @param value Giá trị policy cần khóa.
 * @returns Chính giá trị đó sau khi các object bên trong đã được khóa.
 */
function freeze(value) {
  if (value && typeof value === 'object') {
    // Đóng băng các giá trị con trước để bên gọi không thể sửa cấu hình model sau khi nạp.
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

/** Trả đường dẫn thật của tệp CLI có quyền chạy hoặc `null` nếu đường dẫn hay loại tệp bị từ chối. */
export function nativeExecutable(file) {
  if (typeof file !== 'string' || !filePath.isAbsolute(file) || /[\0\r\n]/.test(file)) return null;
  try {
    const physical = fileSystem.realpathSync.native(file);
    if (/\.(?:cmd|bat|ps1|sh)$/i.test(file) || /\.(?:cmd|bat|ps1|sh)$/i.test(physical) ||
      (windows && filePath.extname(physical).toLowerCase() !== '.exe') ||
      /^(?:cmd|powershell|pwsh|bash|sh|wscript|cscript)(?:\.exe)?$/i.test(filePath.basename(physical))) return null;
    if (!fileSystem.statSync(physical).isFile()) return null;
    fileSystem.accessSync(physical, fileSystem.constants.X_OK);
    return physical;
  } catch {
    return null;
  }
}

/** Tìm bản Codex native do npm cài; các shim chỉ đánh dấu vị trí gói. */
function resolveWindowsCodexPackage(pathDirectories) {
  const packageDirectories = pathDirectories.filter((directory) => filePath.isAbsolute(directory) &&
    ['codex.cmd', 'codex.ps1'].some((shimName) => fileSystem.existsSync(filePath.join(directory, shimName))));
  const roamingDirectory = process.env.APPDATA;
  if (roamingDirectory && filePath.isAbsolute(roamingDirectory)) {
    packageDirectories.push(filePath.join(roamingDirectory, 'npm'));
  }
  const targets = [
    ['x64', 'x86_64-pc-windows-msvc'],
    ['arm64', 'aarch64-pc-windows-msvc'],
  ];
  if (process.arch === 'arm64') targets.reverse();
  // Ưu tiên kiến trúc của Node trong từng thư mục npm theo thứ tự PATH.
  for (const directory of new Set(packageDirectories)) {
    for (const [architecture, target] of targets) {
      const executable = nativeExecutable(filePath.join(directory, 'node_modules', '@openai', 'codex',
        'node_modules', '@openai', `codex-win32-${architecture}`, 'vendor', target, 'bin', 'codex.exe'));
      if (executable) return executable;
    }
  }
  return null;
}

/** Tìm CLI theo PATH rồi thử gói npm Codex trên Windows khi không có đường dẫn cấu hình. */
export function resolveNativeTool(name, configured) {
  if (configured !== undefined) return nativeExecutable(configured);
  const suffix = windows ? '.exe' : '';
  const pathDirectories = (process.env.PATH ?? '').split(filePath.delimiter);
  // Thử các thư mục theo thứ tự PATH; bỏ đường dẫn tương đối và trả CLI hợp lệ đầu tiên.
  for (const directory of pathDirectories) {
    if (!filePath.isAbsolute(directory)) continue;
    const executable = nativeExecutable(filePath.join(directory, name + suffix));
    if (executable) return executable;
  }
  return windows && name === 'codex' ? resolveWindowsCodexPackage(pathDirectories) : null;
}

// Kiểm tuple có trỏ tới provider, model và effort đã khai báo hay không.
function validTuple(providers, tuple) {
  if (!record(tuple) || !has(providers, tuple.provider)) return false;
  const provider = providers[tuple.provider];
  return has(provider.models, tuple.model) && provider.efforts.includes(tuple.effort) &&
    (tuple.userSelectableEffort === undefined || typeof tuple.userSelectableEffort === 'boolean');
}

/**
 * Kiểm schema, provider, model, giới hạn và preset của policy tích hợp sẵn.
 * @param policy Cấu hình đã phân tích từ tệp JSON.
 * @throws ERR_MODEL_POLICY_INVALID nếu một trường bắt buộc hoặc tổ hợp cấu hình sai.
 */
function validateBuiltinPolicy(policy) {
  requirePolicy(record(policy) && policy.schemaVersion === 2 && instant(policy.updatedAt) && string(policy.ownerApprovalOlId));
  const { routingPolicy: routing, fastModePolicy: fast, banned, providers, customProviderSchema: schema } = policy;
  requirePolicy(record(routing) && routing.mode === 'live_usage_dynamic' && routing.orchestratorQuotaFloorPct === 20 &&
    isValidPercentageValue(routing.circuitBreakerThresholdPct) && Number.isSafeInteger(routing.usageProbeMinCacheSeconds) &&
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
  // Kiểm tra từng provider để chặn cấu hình thiếu CLI, effort hoặc model trước khi dùng policy.
  for (const [id, provider] of Object.entries(providers)) {
    requirePolicy(record(provider) && string(provider.displayName) && string(provider.cli) && strings(provider.efforts) &&
      provider.efforts.length > 0 && record(provider.models) && Object.keys(provider.models).length > 0);
    if (id === 'antigravity') {
      requirePolicy(provider.cli === 'agy' && provider.profileFlag === '--app-data-dir' &&
        isDeepStrictEqual(provider.usageCommand, ['agy', '--print', '/usage', '--output-format', 'json']));
    } else {
      const profileEnv = id === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
      requirePolicy(provider.cli === id && provider.profileEnv === profileEnv);
    }
    // Kiểm tra ID, nhãn và các giới hạn role, khóa Owner, effort mà model khai báo.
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
  // Đối chiếu từng preset với role và model đã khai báo; cấu hình sai sẽ dừng bằng lỗi policy.
  for (const preset of Object.values(policy.presets)) {
    requirePolicy(record(preset) && string(preset.label) && string(preset.description) && record(preset.roles) &&
      Object.entries(preset.roles).every(([role, tuple]) => roles.includes(role) && validTuple(providers, tuple)));
    if (preset.hardPins !== undefined) {
      requirePolicy(record(preset.hardPins) && Object.entries(preset.hardPins).every(([role, tuple]) =>
        roles.includes(role) && validTuple(providers, tuple) &&
        (tuple.appliesTo === undefined || role === 'COMMENTER' && isSafeId(tuple.appliesTo))));
    }
  }
}

/**
 * So khớp provider tùy chỉnh với template được duyệt trước khi cho phép chạy CLI.
 * @param custom Provider do cấu hình yêu cầu.
 * @param schema Danh sách trường bắt buộc và tùy chọn của provider.
 * @param templates Allowlist các provider và model đã được duyệt.
 * @param providers Provider tích hợp sẵn để tránh trùng ID.
 * @returns Provider đã chuẩn hóa, kèm đường dẫn và danh tính tệp CLI.
 * @throws ERR_CUSTOM_PROVIDER_NOT_ALLOWED nếu cấu hình lệch schema hoặc template.
 */
function validateCustom(custom, schema, templates, providers) {
  // Dùng cùng mã lỗi cho mọi provider không vượt qua allowlist.
  const reject = () => { throw createFileSystemError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED'); };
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
  // Model tùy chỉnh chỉ hợp lệ khi khớp template và dùng role, effort mà template cho phép.
  for (const [key, value] of Object.entries(custom.models)) {
    if (!isModelId(key) || !has(template.models, key) || !isDeepStrictEqual(value, template.models[key]) ||
      !record(value) || !strings(value.roles) || !value.roles.every((role) => roles.includes(role)) ||
      (value.efforts !== undefined && (!strings(value.efforts) || !value.efforts.every((effort) => template.efforts.includes(effort))))) reject();
  }
  // Ghi mã thiết bị (dev) và số nhận diện tệp (ino) để Worker phát hiện CLI bị thay sau lúc duyệt.
  const { dev, ino } = fileSystem.lstatSync(executable, { bigint: true });
  return { ...structuredClone(custom), cli: executable, launchExecutable: custom.cli, approvedRealExecutable: executable,
    approvedExecutableIdentity: { dev, ino }, efforts: [...template.efforts], custom: true };
}

/**
 * Đọc chính sách từ JSON, kiểm cấu hình mặc định rồi thêm các CLI tùy chỉnh đã được cho phép.
 * @param options.policyPath Đường dẫn tới tệp chính sách.
 * @param [options.customAllowlist] Mẫu CLI đã được Owner cho phép, gồm đường dẫn và cấu hình.
 * @returns Chính sách đã khóa sửa để dùng chung khi kiểm phân công.
 * @throws `ERR_MODEL_POLICY_INVALID` nếu không đọc hoặc kiểm được phần chính sách có sẵn.
 */
export function loadModelPolicy({ policyPath, customProviders = [], customAllowlist = [] } = {}) {
  let policy;
  try {
    policy = JSON.parse(fileSystem.readFileSync(policyPath, 'utf8').replace(/^\uFEFF/, ''));
    normalizeLegacyPolicy(policy);
    validateBuiltinPolicy(policy);
  } catch (cause) {
    throw createFileSystemError('ERR_MODEL_POLICY_INVALID', {}, cause);
  }
  if (!Array.isArray(customProviders) || !Array.isArray(customAllowlist)) throw createFileSystemError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED');
  // Xác thực từng provider bổ sung bằng schema và allowlist trước khi đưa vào policy.
  for (const custom of customProviders) {
    const validated = validateCustom(custom, policy.customProviderSchema, customAllowlist, policy.providers);
    Object.defineProperty(policy.providers, custom.id, { value: validated, enumerable: true });
  }
  return freeze(policy);
}

/**
 * Kiểm phân công một vai theo chính sách đang dùng.
 * @param options.slot Vai, provider, model, effort và số Worker cần chạy.
 * @param options.nowUtcMs Thời điểm kiểm, tính bằng mili giây Unix.
 * @param [options.autoFallbackSunset] Cho phép dùng model thay thế đã khai báo sau khi model cũ hết hạn.
 * @param [options.liveModelObservation] Bằng chứng từ danh mục, quyền và effort của model mới trên tài khoản đang dùng.
 * @returns Phân công chuẩn hóa, có dấu `sunsetFallbackApplied` nếu đã dùng model thay thế.
 */
export function validateSlotWithPolicy({ policy, presetId = policy?.defaultPreset, slot, nowUtcMs,
  autoFallbackSunset = false, scope = null, liveModelObservation = null } = {}) {
  const resolvedPresetId = normalizePresetId(presetId);
  if (!record(slot) || !has(policy?.presets ?? {}, resolvedPresetId) || !roles.includes(roleKey(slot.role)) ||
    ![slot.provider, slot.model, slot.effort].every(string) || !Number.isFinite(nowUtcMs) ||
    typeof autoFallbackSunset !== 'boolean') throw createFileSystemError('ERR_INVALID_POLICY_SLOT');
  const { role, provider, model, effort, workerCount = 1 } = slot;
  if (!Number.isSafeInteger(workerCount) || workerCount < 1) throw createFileSystemError('ERR_INVALID_POLICY_SLOT');
  const normalized = { role, provider, model, effort, workerCount };
  const configured = has(policy.providers, provider) ? policy.providers[provider] : null;
  const banned = policy.banned;
  if (banned.models.includes(model) || banned.crossEcosystem.includes(model) ||
    (provider === 'antigravity' && model.startsWith('claude-') && banned.crossEcosystem.includes('claude-inside-antigravity')) ||
    (has(banned.efforts, provider) && banned.efforts[provider].includes(effort))) throw createFileSystemError('ERR_POLICY_BANNED');
  const staticDefinition = configured && has(configured.models, model) ? configured.models[model] : null;
  let definition = staticDefinition;
  if (!staticDefinition && liveModelObservation?.verifiedInCatalog === true && liveModelObservation.entitlementStatus === 'AVAILABLE') {
    if (/flash/i.test(model) || provider === 'antigravity' && /^claude-/i.test(model)) {
      throw createFileSystemError('ERR_POLICY_BANNED');
    }
    if (provider === 'antigravity' && /argon/i.test(model) && nowUtcMs >= antigravityArgonSunset) {
      throw createFileSystemError('ERR_POLICY_MODEL_SUNSET');
    }
    if (configured && builtins.includes(provider) && isModelId(model)) {
      definition = { roles: liveModelRoles(provider, model), efforts: liveModelObservation.supportedEfforts };
      if (!strings(definition.efforts)) throw createFileSystemError('ERR_POLICY_EFFORT_FORBIDDEN');
    }
  }
  if (!definition) throw createFileSystemError('ERR_PROVIDER_MODEL_MISMATCH');
  if (definition.ownerLocked) throw createFileSystemError('ERR_POLICY_OWNER_LOCKED');
  if (definition.sunsetAt && nowUtcMs >= Date.parse(definition.sunsetAt)) {
    if (!autoFallbackSunset) throw createFileSystemError('ERR_POLICY_MODEL_SUNSET');
    return {
      ...validateSlotWithPolicy({ policy, presetId, nowUtcMs, scope,
        slot: { ...normalized, model: definition.fallbackModel, effort: definition.fallbackEffort ?? effort } }),
      sunsetFallbackApplied: true,
    };
  }
  const preset = policy.presets[resolvedPresetId];
  const roleName = roleKey(role);
  const preferred = preset.roles[roleName];
  const presetModel = preferred?.provider === provider && preferred?.model === model;
  const allowedEfforts = definition.efforts ?? configured.efforts;
  if (!(presetModel && (preferred.effort === effort || preferred.userSelectableEffort === true)) &&
    !definition.roles?.includes(roleName)) throw createFileSystemError('ERR_POLICY_ROLE_FORBIDDEN');
  if (!allowedEfforts.includes(effort) ||
    (definition.minEffort && configured.efforts.indexOf(effort) < configured.efforts.indexOf(definition.minEffort))) {
    throw createFileSystemError('ERR_POLICY_EFFORT_FORBIDDEN');
  }
  const pin = preset.hardPins?.[roleName];
  if (pin && (!pin.appliesTo || normalizePolicyScope(pin.appliesTo) === normalizePolicyScope(scope)) &&
    (pin.provider !== provider || pin.model !== model || pin.effort !== effort)) throw createFileSystemError('ERR_POLICY_HARD_PIN');
  if (provider === 'codex' && workerCount > 1 && (model !== 'gpt-6.2-sol' || effort !== 'high')) {
    throw createFileSystemError('ERR_FANOUT_REQUIRES_SOL_HIGH');
  }
  return normalized;
}

/** Giới hạn riêng model điều phối của Antigravity khi policy chưa khai báo vai trò theo model. */
function liveModelRoles(provider, model) {
  return provider === 'antigravity' && /orchestrator/i.test(model) ? ['ORCHESTRATOR'] : roles;
}

/**
 * Kiểm chính sách trước khi dùng snapshot của hồ sơ để kết luận quyền chọn model.
 * @param evaluationInput Provider, model, vai, effort, cấu hình Fast và snapshot cần đối chiếu tại thời điểm chọn.
 * @returns ModelChoice có lý do theo từng model và effort để API dùng chung với trình chọn model.
 */
export function evaluateModelAvailability(evaluationInput = {}) {
  const { policy = BUNDLED_DEFAULT_POLICY, provider, modelId: modelIdentifier, modelLabel = null, role = null, effort = null,
    fastRequested = false, workspaceType = 'UNKNOWN', profileFastMode, projectSecurityClassification = 'STANDARD',
    capabilitySnapshot = null, nowUtcMs = Date.now() } = evaluationInput;
  const configured = has(policy.providers, provider) ? policy.providers[provider] : null;
  const definition = configured && has(configured.models, modelIdentifier) ? configured.models[modelIdentifier] : null;
  const { catalog, entitlement } = capabilitySnapshot ?? {};
  const catalogModel = Array.isArray(catalog?.models) && catalog.models.find((candidate) =>
    (candidate?.modelId ?? candidate?.id ?? candidate) === modelIdentifier);
  const effortList = Array.isArray(catalogModel?.supportedEfforts) ? catalogModel.supportedEfforts : [];
  const allowedRoles = definition?.roles ?? (builtins.includes(provider) ? liveModelRoles(provider, modelIdentifier) : []);
  const banned = policy.banned;
  /** Áp giới hạn effort tường minh và chỉ dùng danh sách CLI để xác nhận effort mở thêm. */
  function effortAllowed(value) {
    return !(banned.efforts[provider]?.includes(value)) && (definition?.efforts?.includes(value) ?? true) &&
      (!definition?.minEffort || configured.efforts.indexOf(value) >= configured.efforts.indexOf(definition.minEffort));
  }
  const choice = {
    profileId: capabilitySnapshot?.profileId ?? null, provider, providerLabel: configured?.displayName ?? provider,
    modelId: modelIdentifier, label: modelLabel ?? catalogModel?.label ?? catalogModel?.displayName ?? definition?.label ?? modelIdentifier,
    efforts: [], defaultEffort: null, policyRevision: policy.updatedAt, snapshotRevision: capabilitySnapshot?.snapshotRevision ?? null,
  };
  /** Giữ cùng mã từ chối khi giao diện hiển thị model và lựa chọn Fast của model đó. */
  function unavailable(status, reasonCode, reasonMessage = 'Chưa xác minh được quyền, hãy làm mới hồ sơ') {
    return { ...choice, status, reasonCode, reasonMessage, fastStatus: status, fastReasonCode: reasonCode };
  }
  const blocked = 'POLICY_BLOCKED', unverified = 'ENTITLEMENT_UNVERIFIED', unsupported = 'UNSUPPORTED_BY_ACCOUNT';
  const accountMessage = 'Tài khoản này chưa được mở model';
  if (banned.models.includes(modelIdentifier) || /flash/i.test(modelIdentifier)) return unavailable(blocked, 'MODEL_BANNED', 'Chính sách cấm model này');
  if (banned.crossEcosystem.includes(modelIdentifier) || provider === 'antigravity' && /^claude-/i.test(modelIdentifier) &&
    banned.crossEcosystem.includes('claude-inside-antigravity')) return unavailable(blocked, 'CROSS_ECOSYSTEM_BLOCKED', 'Chính sách cấm chạy model này trên nhà cung cấp đã chọn');
  if (nowUtcMs >= Date.parse(definition?.sunsetAt) || provider === 'antigravity' && /argon/i.test(modelIdentifier) &&
    nowUtcMs >= antigravityArgonSunset) return unavailable(blocked, 'MODEL_SUNSET', 'Model đã ngừng sử dụng');
  if (projectSecurityClassification === 'WORK_CONFIDENTIAL' && workspaceType === 'PERSONAL') return unavailable(blocked, 'WORK_CONFIDENTIAL_BLOCKED', 'Dự án mật cần không gian làm việc được phép');
  if (!configured || definition?.ownerLocked) return unavailable(blocked, 'MODEL_POLICY_LOCKED', 'Model chưa được chính sách cho phép');
  if (role !== null && !allowedRoles.includes(roleKey(role))) return unavailable(blocked, 'ROLE_FORBIDDEN', 'Vai này không được dùng model');
  if (effort !== null && (!effortAllowed(effort) || catalogModel && !effortList.includes(effort))) return unavailable(blocked, 'EFFORT_FORBIDDEN', 'Model không hỗ trợ mức effort đã chọn');

  if (!capabilitySnapshot) return unavailable(unverified, 'CAPABILITY_SNAPSHOT_MISSING');
  if (capabilitySnapshot.provider && capabilitySnapshot.provider !== provider) return unavailable(unverified, 'CAPABILITY_SNAPSHOT_PROVIDER_MISMATCH');
  if (!instant(capabilitySnapshot.validUntilUtc) || nowUtcMs >= Date.parse(capabilitySnapshot.validUntilUtc)) {
    return unavailable(unverified, 'SNAPSHOT_STALE', 'Dữ liệu quyền model đã quá hạn, hãy làm mới hồ sơ');
  }
  if (catalog?.completeness !== 'COMPLETE' || !Array.isArray(catalog.models)) {
    return unavailable(unverified, 'PARTIAL_CATALOG', 'Danh mục model chưa tải trọn vẹn, hãy làm mới hồ sơ');
  }
  if (!catalogModel) return provider === 'codex' && catalog.scope === 'PROFILE_WORKSPACE' && catalog.source === 'CODEX_MODEL_LIST'
    ? unavailable(unsupported, 'NOT_IN_AUTHENTICATED_CATALOG', accountMessage) : unavailable(unverified, 'NOT_IN_CATALOG');
  if (Array.isArray(entitlement?.explicitlyRejectedModels) && entitlement.explicitlyRejectedModels.includes(modelIdentifier)) return unavailable(unsupported, 'EXPLICIT_ENTITLEMENT_REJECTED', accountMessage);
  if (entitlement?.status !== 'VERIFIED') return unavailable(unverified, 'ENTITLEMENT_SOURCE_UNVERIFIED');
  if (provider === 'antigravity' && !(Array.isArray(entitlement.verifiedModelIdentifiers) &&
    entitlement.verifiedModelIdentifiers.includes(modelIdentifier))) {
    return unavailable(unverified, 'MISSING_FROM_USAGE_QUOTA_GROUP', 'Chưa xác minh được quyền trên nhóm hạn mức, hãy kiểm tra hoặc làm mới hồ sơ');
  }

  const fast = resolveDispatchFastMode({ provider, workspaceType, profileFastMode, policy, nowUtcMs });
  const fastStatus = fast.enabled && catalogModel.fastSupported === true ? 'AVAILABLE' : blocked;
  const fastReasonCode = fast.enabled && catalogModel.fastSupported !== true ? 'MODEL_FAST_UNSUPPORTED' : fast.reason;
  const values = [...new Set(effortList.filter((value) => string(value) && effortAllowed(value)))];
  const defaultEffort = values.includes(catalogModel.defaultEffort) ? catalogModel.defaultEffort : values[0] ?? null;
  const efforts = values.map((value) => ({ value, status: 'AVAILABLE', reasonCode: 'VERIFIED_AVAILABLE', fastStatus, fastReasonCode }));
  return { ...choice, status: 'AVAILABLE', reasonCode: 'VERIFIED_AVAILABLE', reasonMessage: null, efforts, defaultEffort,
    fastStatus, fastReasonCode, ...(fastRequested && fastStatus !== 'AVAILABLE' ? { reasonMessage: 'Không thể bật Fast cho lựa chọn này' } : {}) };
}

/** Xét lại Fast Mode tại lúc giao việc và trả cấu hình cùng lý do áp dụng hoặc bỏ qua. */
export function resolveDispatchFastMode({ provider, workspaceType = 'UNKNOWN', profileFastMode, policy, nowUtcMs } = {}) {
  const config = policy?.fastModePolicy;
  const mode = profileFastMode ?? config?.defaultProfileMode;
  if (!config || !modes.includes(mode) || !workspaces.includes(workspaceType) ||
    !Number.isFinite(nowUtcMs) || !Number.isFinite(new Date(nowUtcMs).getTime())) throw createFileSystemError('ERR_INVALID_FAST_MODE_INPUT');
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

/** Tạo tập biến môi trường giới hạn cho CLI, thêm đúng biến trỏ tới thư mục xác thực nếu được chỉ định. */
export function isolatedCliEnv(profileEnv, authDir) {
  const env = {};
  // Chỉ sao chép các biến hệ thống CLI cần; profile riêng được thêm sau vòng lặp này.
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (profileEnv) env[profileEnv] = authDir;
  return env;
}
