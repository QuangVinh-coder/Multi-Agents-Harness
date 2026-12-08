/** Cho phép chọn model theo vai từ chính sách và capability của workspace. */
import { useState } from 'react';
import {
  formatDisabledModelOptionLabel,
  isDisallowedModel,
  isModelHiddenFromDropdown,
  providerDisplayLabel,
  readCapabilitySnapshotSummary,
  readProfileModelChoices,
  type AccountModel,
  type AccountProfile,
  type ModelAvailabilityStatus,
  type ModelChoice,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import type { ProjectRouting, RoleRoute } from '../services/desktop_preferences.ts';

const supportedRoles = ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'LEAD', 'EXECUTOR', 'TESTER', 'CTO', 'COMMENTER'];

interface RoutingModelOption {
  value: string;
  label: string;
  disabled: boolean;
  title: string;
}

/** Bỏ trường không xác thực được của preset và loại model đã khai tử hoặc chéo hệ sinh thái. */
function readRoutes(value: unknown): Record<string, RoleRoute> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([role, route]) => {
    if (!supportedRoles.includes(role) || !isRecord(route) ||
      typeof route.provider !== 'string' || typeof route.model !== 'string' || typeof route.effort !== 'string') {
      return [];
    }
    const sanitizedModel = route.model && isDisallowedModel(route.provider, route.model) ? '' : route.model;
    return [[role, { provider: route.provider, model: sanitizedModel, effort: route.effort }]];
  }));
}

/** Tìm toàn bộ ModelChoice của một hồ sơ (gồm cả POLICY_BLOCKED và MODEL_SUNSET) từ hồ sơ hoặc danh sách model tổng hợp. */
function allChoicesForProfile(profile: AccountProfile, models: AccountModel[]): ModelChoice[] {
  const map = new Map<string, ModelChoice>();
  for (const choice of profile.modelChoices ?? []) {
    if (!map.has(choice.modelId)) map.set(choice.modelId, choice);
  }
  for (const model of models) {
    const choice = model.choicesByProfile?.[profile.profileId];
    if (choice && !map.has(choice.modelId)) {
      map.set(choice.modelId, choice);
    }
  }
  const fallbackChoices = readProfileModelChoices({ profiles: [profile] }, [profile])[profile.profileId] ?? [];
  for (const choice of fallbackChoices) {
    if (!map.has(choice.modelId)) {
      map.set(choice.modelId, choice);
    }
  }
  return [...map.values()];
}

/** Hiển thị đủ vai và giữ preset cho phiên giao diện đang mở. Assignment Grant được quyết định riêng. */
export function RoleRoutingMatrix({ policy, models, profiles = [], onClose, routing, onChange, projectOpen }: {
  policy: unknown;
  models: AccountModel[];
  profiles?: AccountProfile[];
  onClose: () => void;
  routing: ProjectRouting | null;
  onChange: (preset: string, routes: Record<string, RoleRoute>) => void;
  projectOpen: boolean;
}) {
  const presets = isRecord(policy) && isRecord(policy.presets) ? Object.entries(policy.presets).flatMap(([key, value]) =>
    isRecord(value) ? [{ key, label: typeof value.label === 'string' ? value.label : key, roles: readRoutes(value.roles) }] : []) : [];
  const initialPreset = isRecord(policy) && typeof policy.defaultPreset === 'string' ? policy.defaultPreset : presets[0]?.key ?? '';
  const [preset, setPreset] = useState(routing?.preset ?? '');
  const [customRoutes, setCustomRoutes] = useState<Record<string, RoleRoute>>(() => readRoutes(routing?.routes ?? {}));
  const activePreset = preset === 'custom' || presets.some((entry) => entry.key === preset) ? preset : initialPreset;
  const selectedRoutes = activePreset === 'custom' ? customRoutes : presets.find((entry) => entry.key === activePreset)?.roles ?? {};
  const providers = isRecord(policy) && isRecord(policy.providers) ? policy.providers : {};

  /** Kiểm trạng thái khả dụng tổng hợp của một model trên toàn bộ hồ sơ đang bật của nhà cung cấp. */
  function evaluateProviderModelAvailability(provider: string, modelId: string): {
    disabled: boolean;
    status: ModelAvailabilityStatus | null;
    reasonMessage: string | null;
    hidden: boolean;
  } {
    const activeProviderProfiles = profiles.filter((profile) => profile.status === 'ACTIVE' && profile.provider === provider);
    if (activeProviderProfiles.length === 0) return { disabled: false, status: null, reasonMessage: null, hidden: false };

    const statuses: Array<{ status: ModelAvailabilityStatus; reasonMessage: string | null; hidden: boolean }> = [];
    for (const profile of activeProviderProfiles) {
      const profileChoices = allChoicesForProfile(profile, models);
      const exactChoice = profileChoices.find((choice) => choice.modelId === modelId);
      if (exactChoice) {
        statuses.push({
          status: exactChoice.status,
          reasonMessage: exactChoice.reasonMessage,
          hidden: isModelHiddenFromDropdown(exactChoice),
        });
        continue;
      }
      const snapshotSummary = readCapabilitySnapshotSummary(profile);
      if ((snapshotSummary.entitlementStatus === 'UNVERIFIED' || snapshotSummary.entitlementStatus === 'FAILED') &&
        profileChoices.length === 0) {
        statuses.push({ status: 'ENTITLEMENT_UNVERIFIED', reasonMessage: null, hidden: false });
      }
    }

    if (statuses.length === 0) {
      return { disabled: false, status: null, reasonMessage: null, hidden: false };
    }
    if (statuses.some((entry) => entry.status === 'AVAILABLE')) {
      return { disabled: false, status: 'AVAILABLE', reasonMessage: null, hidden: false };
    }
    const allHidden = statuses.every((entry) => entry.hidden);
    const unverifiedEntry = statuses.find((entry) => entry.status === 'ENTITLEMENT_UNVERIFIED');
    if (unverifiedEntry) {
      return { disabled: true, status: 'ENTITLEMENT_UNVERIFIED', reasonMessage: unverifiedEntry.reasonMessage, hidden: allHidden };
    }
    const unsupportedEntry = statuses.find((entry) => entry.status === 'UNSUPPORTED_BY_ACCOUNT');
    if (unsupportedEntry) {
      return { disabled: true, status: 'UNSUPPORTED_BY_ACCOUNT', reasonMessage: unsupportedEntry.reasonMessage, hidden: allHidden };
    }
    const policyBlockedEntry = statuses.find((entry) => entry.status === 'POLICY_BLOCKED');
    if (policyBlockedEntry) {
      return { disabled: true, status: 'POLICY_BLOCKED', reasonMessage: policyBlockedEntry.reasonMessage, hidden: allHidden };
    }
    return { disabled: false, status: null, reasonMessage: null, hidden: false };
  }

  /** Kết hợp model được policy hỗ trợ cho vai với model có trong bể tài khoản, loại model đã khai tử và chéo hệ sinh thái. */
  function modelsFor(role: string, provider: string, selectedModel: string): RoutingModelOption[] {
    if (!provider || provider === 'claude' || provider === 'custom_cli') return [];
    const definition = providers[provider];
    const declared = isRecord(definition) && isRecord(definition.models) ? Object.entries(definition.models) : [];
    const baseChoices = new Map<string, string>();
    // Loại model chỉ dành cho Owner, model dành cho vai khác và mọi model bị cấm/khai tử.
    for (const [identifier, entry] of declared) {
      if (!isRecord(entry) || entry.ownerLocked === true) continue;
      if (Array.isArray(entry.roles) && !entry.roles.includes(role)) continue;
      if (isDisallowedModel(provider, identifier)) continue;
      baseChoices.set(identifier, typeof entry.label === 'string' ? entry.label : identifier);
    }
    // Capability có thể nhận thêm model ngoài các mục khai báo tĩnh.
    for (const model of models) {
      if (model.provider === provider && !isDisallowedModel(provider, model.value) && !baseChoices.has(model.value)) {
        baseChoices.set(model.value, model.label);
      }
    }
    if (provider === 'antigravity' && role === 'ORCHESTRATOR' && !baseChoices.has('gemini-4-carbon')) {
      baseChoices.set('gemini-4-carbon', 'Gemini 4 Carbon');
    }
    if (selectedModel && !isDisallowedModel(provider, selectedModel) && !baseChoices.has(selectedModel)) {
      baseChoices.set(selectedModel, selectedModel);
    }

    return [...baseChoices.entries()].flatMap(([modelId, baseLabel]): RoutingModelOption[] => {
      const availability = evaluateProviderModelAvailability(provider, modelId);
      if (availability.hidden) return [];
      if (availability.disabled && availability.status) {
        const disabledLabel = formatDisabledModelOptionLabel(baseLabel, availability.status, availability.reasonMessage);
        return [{ value: modelId, label: disabledLabel, disabled: true, title: disabledLabel }];
      }
      return [{ value: modelId, label: baseLabel, disabled: false, title: baseLabel }];
    });
  }

  /** Lọc mức suy luận đúng theo supportedEfforts của model đã chọn từ capability và policy. */
  function effortsFor(provider: string, modelId: string): string[] {
    if (!provider || !modelId || isDisallowedModel(provider, modelId)) return [];
    const poolModel = models.find((entry) => entry.provider === provider && entry.value === modelId);
    const activeProviderProfiles = profiles.filter((profile) => profile.status === 'ACTIVE' && profile.provider === provider);
    const matchingChoices: ModelChoice[] = [
      ...Object.values(poolModel?.choicesByProfile ?? {}),
      ...activeProviderProfiles.flatMap((profile) =>
        allChoicesForProfile(profile, models).filter((choice) => choice.modelId === modelId)),
    ];
    if (matchingChoices.length > 0) {
      const availableChoiceEfforts = matchingChoices
        .filter((choice) => choice.status === 'AVAILABLE')
        .flatMap((choice) => choice.efforts
          .filter((effortEntry) => effortEntry.status === 'AVAILABLE')
          .map((effortEntry) => effortEntry.value));
      return [...new Set(availableChoiceEfforts)];
    }
    if (poolModel && poolModel.efforts.length > 0) return [...new Set(poolModel.efforts)];
    const providerDefinition = providers[provider];
    const modelDefinition = isRecord(providerDefinition) && isRecord(providerDefinition.models)
      ? providerDefinition.models[modelId]
      : undefined;
    if (isRecord(modelDefinition)) {
      if (isList(modelDefinition.supportedEfforts, isNonemptyText)) {
        return [...new Set(modelDefinition.supportedEfforts)];
      }
      if (isList(modelDefinition.efforts, isNonemptyText)) {
        return [...new Set(modelDefinition.efforts)];
      }
    }
    return [];
  }

  /** Chọn mức suy luận hợp lệ đầu tiên khi người dùng đổi nhà cung cấp hoặc đổi model. */
  function resolveDefaultEffort(provider: string, modelId: string, previousEffort: string): string {
    const supportedEfforts = effortsFor(provider, modelId);
    if (supportedEfforts.length === 0) return '';
    if (previousEffort && supportedEfforts.includes(previousEffort)) return previousEffort;
    return supportedEfforts.includes('high') ? 'high' : (supportedEfforts[0] ?? '');
  }

  /** Giữ các vai còn lại của preset khi người dùng đổi một dòng sang cấu hình tùy chỉnh. */
  function updateRole(role: string, route: RoleRoute) {
    const updatedRoutes = { ...selectedRoutes, [role]: route };
    setCustomRoutes(updatedRoutes);
    setPreset('custom');
    onChange('custom', updatedRoutes);
  }

  return <section className="management-view page-body">
    <header className="panel-heading"><h2>Phân vai và model</h2><button type="button" onClick={onClose}>Đóng</button></header>
    <div className="card panel-heading"><label>Preset <select data-testid="preset-selector" value={activePreset} onChange={(event) => {
      const value = event.currentTarget.value;
      if (value === 'custom') setCustomRoutes(selectedRoutes);
      setPreset(value);
      onChange(value, value === 'custom' ? selectedRoutes : presets.find((entry) => entry.key === value)?.roles ?? {});
    }}>
      {presets.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
      <option value="custom">Tùy chỉnh</option>
    </select></label>{projectOpen && <small className="muted">Tự động lưu cho dự án này trên trình duyệt</small>}</div>
    {activePreset ? <div className="card table-scroll"><table className="role-routing-table">
      <thead><tr><th>Vai</th><th>Nhà cung cấp</th><th>Model</th><th>Mức suy luận</th></tr></thead>
      <tbody>{supportedRoles.map((role) => {
        const route = selectedRoutes[role] ?? { provider: '', model: '', effort: '' };
        const roleLabel = role === 'CTO' ? role : role.charAt(0) + role.slice(1).toLowerCase();
        const roleModelOptions = modelsFor(role, route.provider, route.model);
        const supportedEfforts = effortsFor(route.provider, route.model);
        const displayedEffort = supportedEfforts.includes(route.effort) ? route.effort : (supportedEfforts[0] ?? '');
        const providerOptions = [...new Set([
          ...Object.keys(providers),
          ...models.map((model) => model.provider),
          route.provider,
        ])].filter((provider) => provider && provider !== 'claude' && provider !== 'custom_cli');
        return <tr key={role}>
          <th scope="row" data-role={role}>{role}</th>
          <td><select aria-label={`${role} Provider`} value={route.provider} onChange={(event) => {
            const provider = event.currentTarget.value;
            const candidateOptions = modelsFor(role, provider, '');
            const firstEnabledOption = candidateOptions.find((option) => !option.disabled);
            const nextModel = firstEnabledOption?.value ?? '';
            if (provider && candidateOptions.length > 0 && !firstEnabledOption) {
              setCustomRoutes({ ...selectedRoutes, [role]: { provider, model: '', effort: '' } });
              setPreset('custom');
              return;
            }
            updateRole(role, {
              provider,
              model: nextModel,
              effort: nextModel ? resolveDefaultEffort(provider, nextModel, route.effort) : '',
            });
          }}>
            <option value="">Chưa gán</option>
            {providerOptions.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
          </select></td>
          <td><select aria-label={`${role} Model`} data-testid={`routing-model-${role}`} value={route.model} disabled={!route.provider}
            onChange={(event) => {
              const nextModel = event.currentTarget.value;
              const selectedOption = roleModelOptions.find((option) => option.value === nextModel);
              if (selectedOption?.disabled) return;
              updateRole(role, {
                ...route,
                model: nextModel,
                effort: nextModel ? resolveDefaultEffort(route.provider, nextModel, route.effort) : '',
              });
            }}>
            <option value="">Chưa gán</option>
            {route.provider && roleModelOptions.length > 0 && <optgroup label={providerDisplayLabel(route.provider)}>
              {roleModelOptions.map((option) => <option key={option.value} value={option.value}
                disabled={option.disabled} title={option.title}>{option.label}</option>)}
            </optgroup>}
          </select></td>
          <td><select aria-label={`${roleLabel} Effort`} disabled={!route.provider || supportedEfforts.length === 0} value={displayedEffort}
            onChange={(event) => updateRole(role, { ...route, effort: event.currentTarget.value })}>
            {supportedEfforts.length === 0
              ? <option value="" disabled>Không có mức suy luận</option>
              : <>
                <option value="">Chưa gán</option>
                {supportedEfforts.map((effort) => <option value={effort} key={effort}>{effort}</option>)}
              </>}
          </select></td>
        </tr>;
      })}</tbody>
    </table></div> : <p role="status">Đang tải chính sách model…</p>}
  </section>;
}
