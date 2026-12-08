/** Gom toàn bộ cài đặt giao diện, tài khoản, phân vai, truy cập từ xa và luật/công cụ vào bố cục 2 cột chuẩn Orchestrator. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountModel, AccountProfile, OwnerRotationPolicy } from '../contracts/account_usage.ts';
import {
  SettingsPane,
  type SettingsNavigationItem,
} from '../orchestrator/settings/settings_pane.tsx';
import {
  SettingsRow,
  SettingsSection,
  type SettingsSavePhase,
} from '../orchestrator/settings/settings_primitives.tsx';
import { SettingsSearch } from '../orchestrator/settings/settings_search.tsx';
import { Button } from '../orchestrator/ui/button.tsx';
import { Switch } from '../orchestrator/ui/switch.tsx';
import type { DesktopPreferences, ProjectRouting, RoleRoute } from '../services/desktop_preferences.ts';
import type { HarnessClient } from '../services/harness_client.ts';
import { AccountsAndUsage } from './accounts_and_usage.tsx';
import type { PendingApproval } from './approvals_panel.tsx';
import { RemoteAccess } from './remote_access.tsx';
import { RoleRoutingMatrix } from './role_routing_matrix.tsx';
import {
  SETTINGS_CATEGORIES,
  buildAppearanceSettingsRows,
  filterSettingsCategories,
  type SettingsCategory,
} from './settings/settings_helpers.ts';
import { WorkspaceTools } from './workspace_tools.tsx';

export type { SettingsCategory };

export interface SettingsPanelProperties {
  activeCategory: SettingsCategory;
  onCategoryChange: (category: SettingsCategory) => void;
  preferences: DesktopPreferences;
  onUpdatePreferences: (update: Partial<DesktopPreferences>) => void;
  client: HarnessClient;
  projectId: string | null;
  projectPath: string | null;
  profiles: AccountProfile[];
  models: AccountModel[];
  rotationPolicy: OwnerRotationPolicy;
  onRotationPolicyChange: (policy: OwnerRotationPolicy) => void;
  onRefreshAccounts: (signal?: AbortSignal) => Promise<void>;
  quickAddVersion: number;
  policy: unknown;
  projectRouting: ProjectRouting | null;
  onChangeRouting: (preset: string, routes: Record<string, RoleRoute>) => void;
  onWorkspaceRefresh: () => Promise<void>;
  approvals?: PendingApproval[];
  onApprovalsChanged: () => Promise<void>;
  toolsView: 'rules' | 'doctor';
  onClose: () => void;
}

/** Màn hình Cài đặt tập trung: rail danh mục + tìm kiếm bên trái, nhóm thẻ Orchestrator bên phải. */
export function SettingsPanel({
  activeCategory,
  onCategoryChange,
  preferences,
  onUpdatePreferences,
  client,
  projectId,
  projectPath,
  profiles,
  models,
  rotationPolicy,
  onRotationPolicyChange,
  onRefreshAccounts,
  quickAddVersion,
  policy,
  projectRouting,
  onChangeRouting,
  onWorkspaceRefresh,
  approvals,
  onApprovalsChanged,
  toolsView,
  onClose,
}: SettingsPanelProperties) {
  const [searchQuery, setSearchQuery] = useState('');
  const [savePhase, setSavePhase] = useState<SettingsSavePhase>('idle');
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const saveTimerReference = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerReference.current !== null) {
        window.clearTimeout(saveTimerReference.current);
      }
    };
  }, []);

  const applyPreferenceUpdate = useCallback(
    (update: Partial<DesktopPreferences>) => {
      if (saveTimerReference.current !== null) {
        window.clearTimeout(saveTimerReference.current);
        saveTimerReference.current = null;
      }
      try {
        onUpdatePreferences(update);
        setSaveErrorMessage(null);
        setSavePhase('saved');
        saveTimerReference.current = window.setTimeout(() => {
          setSavePhase('idle');
          saveTimerReference.current = null;
        }, 2400);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Không thể lưu tùy chọn giao diện';
        setSaveErrorMessage(message);
        setSavePhase('failed');
      }
    },
    [onUpdatePreferences],
  );

  const filteredCategories = useMemo(
    () => filterSettingsCategories(searchQuery, SETTINGS_CATEGORIES),
    [searchQuery],
  );

  const navigationItems: SettingsNavigationItem[] = useMemo(
    () =>
      filteredCategories.map((category) => ({
        key: category.key,
        label: category.label,
        description: category.description,
        iconKey: category.iconKey,
        active: activeCategory === category.key,
        testId: `settings-nav-${category.key}`,
        onSelect: () => onCategoryChange(category.key),
      })),
    [activeCategory, filteredCategories, onCategoryChange],
  );

  const activeCategoryMetadata =
    SETTINGS_CATEGORIES.find((category) => category.key === activeCategory) ?? SETTINGS_CATEGORIES[0];

  const appearanceRows = useMemo(
    () => buildAppearanceSettingsRows(preferences),
    [preferences],
  );

  return (
    <SettingsPane
      railTitle="Cài đặt"
      activeTitle={activeCategoryMetadata?.label ?? 'Cài đặt'}
      activeDescription={activeCategoryMetadata?.description}
      navigationItems={navigationItems}
      searchQuery={searchQuery}
      onClearSearch={() => setSearchQuery('')}
      searchSlot={
        <SettingsSearch
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Tìm cài đặt..."
          ariaLabel="Tìm kiếm danh mục cài đặt"
        />
      }
      savePhase={savePhase}
      saveErrorMessage={saveErrorMessage}
      onClose={onClose}
      testId="settings-panel"
    >
      {activeCategory === 'appearance' && (
        <div className="flex flex-col gap-6" data-testid="settings-appearance-section" aria-label="Cài đặt giao diện">
          <SettingsSection
            title="Chế độ màu sắc"
            sectionId="appearance-theme"
            description="Lựa chọn được lưu tự động và giữ nguyên sau khi tải lại trang."
            grouped
          >
            <SettingsRow
              iconKey="SlidersHorizontal"
              label="Chủ đề hiển thị"
              description="Chuyển đổi giữa nền tối và nền sáng chuẩn Orchestrator."
            >
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={preferences.theme === 'dark' ? 'primary' : 'outline'}
                  data-testid="settings-theme-dark"
                  aria-pressed={preferences.theme === 'dark'}
                  onClick={() => applyPreferenceUpdate({ theme: 'dark' })}
                >
                  Tối (Dark)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={preferences.theme === 'light' ? 'primary' : 'outline'}
                  data-testid="settings-theme-light"
                  aria-pressed={preferences.theme === 'light'}
                  onClick={() => applyPreferenceUpdate({ theme: 'light' })}
                >
                  Sáng (Light)
                </Button>
              </div>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title="Bố cục khung làm việc"
            sectionId="appearance-layout"
            description="Điều chỉnh hiển thị thanh bên, Control Center và chế độ tập trung."
            grouped
          >
            {appearanceRows.map((row) => (
              <SettingsRow
                key={row.id}
                iconKey={row.iconKey}
                label={row.label}
                description={row.description}
              >
                <Switch
                  data-testid={row.testId}
                  aria-label={row.label}
                  checked={row.checked}
                  onCheckedChange={(nextChecked) =>
                    applyPreferenceUpdate(row.buildPreferencePatch(nextChecked))
                  }
                />
              </SettingsRow>
            ))}
          </SettingsSection>
        </div>
      )}

      {activeCategory === 'accounts' && (
        <SettingsSection
          title="Tài khoản và hạn mức"
          sectionId="accounts"
          titleHidden
        >
          <AccountsAndUsage
            key={quickAddVersion}
            quickAddVersion={quickAddVersion}
            client={client}
            profiles={profiles}
            rotationPolicy={rotationPolicy}
            onRotationPolicyChange={onRotationPolicyChange}
            onRefresh={onRefreshAccounts}
            onClose={onClose}
            approvals={approvals}
            onApprovalsChanged={onApprovalsChanged}
          />
        </SettingsSection>
      )}

      {activeCategory === 'routing' && (
        <SettingsSection
          title="Phân vai và model"
          sectionId="routing"
          titleHidden
        >
          <RoleRoutingMatrix
            key={projectId ?? 'standby'}
            policy={policy}
            models={models}
            profiles={profiles}
            routing={projectRouting}
            onChange={onChangeRouting}
            projectOpen={Boolean(projectId)}
            onClose={onClose}
          />
        </SettingsSection>
      )}

      {activeCategory === 'remote' && (
        <SettingsSection
          title="Truy cập từ xa"
          sectionId="remote"
          titleHidden
        >
          <RemoteAccess
            client={client}
            projectPath={projectPath}
            onWorkspaceRefresh={onWorkspaceRefresh}
            onClose={onClose}
            approvals={approvals}
            onApprovalsChanged={onApprovalsChanged}
          />
        </SettingsSection>
      )}

      {activeCategory === 'tools' && (
        <SettingsSection
          title="Luật và công cụ"
          sectionId="tools"
          titleHidden
        >
          <WorkspaceTools
            client={client}
            projectId={projectId}
            projectPath={projectPath}
            key={toolsView}
            initialView={toolsView}
            onClose={onClose}
          />
        </SettingsSection>
      )}
    </SettingsPane>
  );
}
