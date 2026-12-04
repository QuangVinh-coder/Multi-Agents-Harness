/** Hàm thuần hỗ trợ lưu cấu hình, lọc quyền theo vai trò và tính effort cho ChatComposer. */
import {
  isModelHiddenFromDropdown, readProfileModelChoices,
  type AccountModel, type AccountProfile, type ModelChoice,
} from '../contracts/account_usage.ts';
import { isNonemptyText, isRecord } from '../contracts/workspace_state.ts';

export type ComposerMode = 'plan_only' | 'workspace_write' | 'auto_orchestrate';
export type ComposerAccessLevel = 'safe' | 'full';

export interface StoredComposerSelection {
  profileId: string;
  model: string;
  effort: string;
  mode: ComposerMode;
  accessLevel?: ComposerAccessLevel;
  fast: boolean;
}

const composerSelectionStoragePrefix = 'harness.desktop.composerSelection.v1';

/** Đọc lựa chọn gần nhất của composer theo projectId để giữ qua F5. */
export function readStoredComposerSelection(projectId: string | null): StoredComposerSelection | null {
  if (!projectId) return null;
  try {
    const serialized = window.localStorage.getItem(`${composerSelectionStoragePrefix}.${projectId}`);
    const parsed: unknown = serialized === null ? null : JSON.parse(serialized);
    if (!isRecord(parsed)) return null;
    const { profileId, model, effort, mode, accessLevel, fast } = parsed;
    if (typeof profileId !== 'string' ||
      typeof model !== 'string' ||
      typeof effort !== 'string' ||
      (mode !== 'plan_only' && mode !== 'workspace_write' && mode !== 'auto_orchestrate') ||
      (accessLevel !== undefined && accessLevel !== 'safe' && accessLevel !== 'full') ||
      (fast !== undefined && typeof fast !== 'boolean')) {
      return null;
    }
    return {
      profileId,
      model,
      effort,
      mode,
      accessLevel: accessLevel === 'full' ? 'full' : 'safe',
      fast: fast === true,
    };
  } catch {
    return null;
  }
}

/** Lưu lựa chọn composer theo projectId; bỏ qua an toàn khi trình duyệt chặn storage. */
export function writeStoredComposerSelection(projectId: string | null, selection: StoredComposerSelection) {
  if (!projectId) return;
  try {
    window.localStorage.setItem(`${composerSelectionStoragePrefix}.${projectId}`, JSON.stringify(selection));
  } catch {
    // Trình duyệt có thể chặn localStorage hoặc đã hết dung lượng.
  }
}

/** Kiểm một lựa chọn model và mức suy luận cụ thể có hỗ trợ Fast 1.5x hay không. */
export function isChoiceFastAvailable(choice: ModelChoice | undefined, effortValue?: string): boolean {
  if (!choice || choice.status !== 'AVAILABLE') return false;
  if (effortValue) {
    const effortChoice = choice.efforts.find((entry) => entry.value === effortValue);
    if (effortChoice) return effortChoice.fastStatus === 'AVAILABLE';
  }
  return choice.fastStatus === 'AVAILABLE';
}

/** Lấy danh sách effort khả dụng thực sự cho một ModelChoice cụ thể. */
export function availableEffortsForChoice(choice: ModelChoice | undefined): string[] {
  if (!choice || choice.status !== 'AVAILABLE') return [];
  return choice.efforts
    .filter((effortEntry) => effortEntry.status === 'AVAILABLE')
    .map((effortEntry) => effortEntry.value);
}

/** Chọn mức effort hợp lệ theo lựa chọn hiện tại hoặc mặc định của danh mục. */
export function resolveEffortForChoice(choice: ModelChoice | undefined, requestedEffort: string): string {
  const efforts = availableEffortsForChoice(choice);
  if (efforts.length === 0) return '';
  if (efforts.includes(requestedEffort)) return requestedEffort;
  if (choice?.defaultEffort && efforts.includes(choice.defaultEffort)) return choice.defaultEffort;
  return efforts[0] ?? '';
}

/** Chọn mức suy luận hợp lệ khi tự duyệt Grant EXECUTOR cho model đang chọn. */
export function resolveWriteLaneEffort(modelIdentifier: string, currentEffort: string): string {
  if (modelIdentifier.toLowerCase() === 'gpt-6.2-sol' && currentEffort !== 'high' && currentEffort !== 'xhigh') {
    return 'high';
  }
  return currentEffort;
}

/** Tổng hợp danh sách ModelChoice theo từng hồ sơ từ dữ liệu v2 và fallback fixture cũ. */
export function buildChoicesByProfileId(
  candidateProfiles: AccountProfile[],
  models: AccountModel[],
): Map<string, ModelChoice[]> {
  const legacyCapabilitiesPayload = {
    capabilities: {
      models: models.map((model) => ({
        id: model.value,
        provider: model.provider,
        displayName: model.label,
        supportedEfforts: model.efforts,
        fastSupported: model.fastAvailable,
        profileIds: model.profileIds,
      })),
    },
  };
  const fallbackMap = readProfileModelChoices(legacyCapabilitiesPayload, candidateProfiles);
  const result = new Map<string, ModelChoice[]>();

  for (const candidateProfile of candidateProfiles) {
    const choiceMap = new Map<string, ModelChoice>();
    for (const choice of candidateProfile.modelChoices ?? []) {
      if (!isModelHiddenFromDropdown(choice) && !choiceMap.has(choice.modelId)) {
        choiceMap.set(choice.modelId, choice);
      }
    }
    for (const model of models) {
      const modelChoice = model.choicesByProfile?.[candidateProfile.profileId];
      if (modelChoice && !isModelHiddenFromDropdown(modelChoice) && !choiceMap.has(modelChoice.modelId)) {
        choiceMap.set(modelChoice.modelId, modelChoice);
      }
    }
    if (choiceMap.size === 0) {
      for (const fallbackChoice of fallbackMap[candidateProfile.profileId] ?? []) {
        if (!isModelHiddenFromDropdown(fallbackChoice) && !choiceMap.has(fallbackChoice.modelId)) {
          choiceMap.set(fallbackChoice.modelId, fallbackChoice);
        }
      }
    }
    result.set(candidateProfile.profileId, [...choiceMap.values()]);
  }

  return result;
}

/** Đọc danh sách vai được phép của một model theo chính sách đang hiệu lực của dự án. */
function readAllowedRolesForModel(policy: unknown, provider: string, modelIdentifier: string): string[] | null {
  if (!isRecord(policy) || !isRecord(policy.providers)) return null;
  const providerPolicy = policy.providers[provider];
  if (!isRecord(providerPolicy) || !isRecord(providerPolicy.models)) return null;
  const modelPolicy = providerPolicy.models[modelIdentifier];
  if (!isRecord(modelPolicy) || !Array.isArray(modelPolicy.roles)) return null;
  const allowedRoles = modelPolicy.roles.filter((roleItem): roleItem is string => isNonemptyText(roleItem));
  return allowedRoles.length > 0 ? allowedRoles : null;
}

/** Áp ràng buộc vai của chế độ chat đang chọn để không cho bấm gửi model sẽ bị từ chối ROLE_FORBIDDEN. */
export function applyComposerModeRolePolicy(
  choicesByProfile: Map<string, ModelChoice[]>,
  mode: ComposerMode,
  policy: unknown,
): Map<string, ModelChoice[]> {
  if (!isRecord(policy)) return choicesByProfile;
  const composerRole = mode === 'auto_orchestrate'
    ? 'ORCHESTRATOR'
    : mode === 'plan_only'
      ? 'PLANNER'
      : 'EXECUTOR';
  const filtered = new Map<string, ModelChoice[]>();
  for (const [profileIdentifier, profileChoices] of choicesByProfile.entries()) {
    filtered.set(profileIdentifier, profileChoices.map((choice) => {
      if (choice.status !== 'AVAILABLE') return choice;
      const allowedRoles = readAllowedRolesForModel(policy, choice.provider, choice.modelId);
      if (!allowedRoles || allowedRoles.includes(composerRole)) return choice;
      return {
        ...choice,
        status: 'POLICY_BLOCKED',
        reasonCode: 'ROLE_FORBIDDEN',
        reasonMessage: `Chỉ dùng cho vai ${allowedRoles.join('/')}`,
      };
    }));
  }
  return filtered;
}
