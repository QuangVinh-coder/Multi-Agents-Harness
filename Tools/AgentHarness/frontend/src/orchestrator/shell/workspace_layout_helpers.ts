/**
 * Tiện ích khôi phục lựa chọn phiên, chế độ Fast và điều hướng di động cho DesktopWorkspace.
 */
import { buildChoicesByProfileId, isChoiceFastAvailable, readStoredComposerSelection } from '../../chat/chat_composer.tsx';
import type { AccountModel, AccountProfile } from '../../contracts/account_usage.ts';
import { isProjectSelection } from '../../contracts/workspace_state.ts';

export const ACTIVE_SESSION_STORAGE_KEY = 'harness.desktop.activeSession.v1';
export const MOBILE_VIEWPORT_QUERY = '(max-width: 768px)';

export const MOBILE_NAVIGATION_ITEMS = [
  { screen: 'chat', label: 'Chat', icon: 'chat' },
  { screen: 'control', label: 'Điều khiển', icon: 'control' },
  { screen: 'accounts', label: 'Tài khoản', icon: 'accounts' },
  { screen: 'settings', label: 'Cài đặt', icon: 'tools' },
] as const;

export type MobileScreen = (typeof MOBILE_NAVIGATION_ITEMS)[number]['screen'];

export const browserLayoutStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
};

/** Khôi phục lựa chọn task theo đúng projectId, hoặc lấy fallback khi tab chưa lưu. */
export function restoreTaskSelection(projectId: string | null, fallback: string | null): string | null {
  if (!projectId) return null;
  try {
    const serialized = window.sessionStorage.getItem(`${ACTIVE_SESSION_STORAGE_KEY}.${projectId}`);
    const parsedValue: unknown = serialized === null ? null : JSON.parse(serialized);
    return isProjectSelection(parsedValue) && parsedValue.projectId === projectId ? parsedValue.taskId : fallback;
  } catch {
    return fallback;
  }
}

/** Khôi phục trạng thái Fast theo dự án sau F5 nếu cặp hồ sơ và model vẫn hỗ trợ Fast. */
export function resolveRestoredFastMode(
  projectId: string | null,
  profiles: AccountProfile[],
  models: AccountModel[],
): boolean {
  const storedSelection = readStoredComposerSelection(projectId);
  if (!storedSelection?.fast) return false;
  const activePoolProfiles = profiles.filter(
    (entry) =>
      entry.status === 'ACTIVE' &&
      (entry.provider === 'codex' || entry.provider === 'antigravity') &&
      entry.policyStatus !== 'BLOCKED' &&
      entry.policyStatus !== 'DENIED',
  );
  const scopedProfiles = activePoolProfiles.filter(
    (entry) =>
      !entry.projectId ||
      entry.projectId === 'global-account-pool' ||
      entry.projectId === projectId ||
      (entry.provider === 'antigravity' && entry.profileId.startsWith('antigravity-wsl-')),
  );
  const candidateProfiles = scopedProfiles.length > 0 ? scopedProfiles : activePoolProfiles;
  if (candidateProfiles.length === 0) return false;
  const choicesByProfileId = buildChoicesByProfileId(candidateProfiles, models);
  const targetProfile = storedSelection.profileId
    ? candidateProfiles.find((entry) => entry.profileId === storedSelection.profileId)
    : (candidateProfiles.find((entry) =>
        (choicesByProfileId.get(entry.profileId) ?? []).some(
          (choice) => choice.modelId === storedSelection.model && choice.status === 'AVAILABLE',
        ),
      ) ?? candidateProfiles[0]);
  if (!targetProfile) return false;
  const profileChoices = choicesByProfileId.get(targetProfile.profileId) ?? [];
  const matchedChoice = storedSelection.model
    ? profileChoices.find((choice) => choice.modelId === storedSelection.model)
    : profileChoices.find((choice) => choice.status === 'AVAILABLE');
  return isChoiceFastAvailable(matchedChoice, storedSelection.effort || undefined);
}
