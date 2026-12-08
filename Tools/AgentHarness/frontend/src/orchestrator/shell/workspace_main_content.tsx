/**
 * Vùng hiển thị chính giữa của DesktopWorkspace: giữ ChatSession gắn liên tục và chuyển đổi Board/Usage/Settings.
 */
import type { WorkspaceView } from '../../application/project_sidebar.tsx';
import type { ControlCenterTab } from '../../application/control_center.tsx';
import { ChatSession } from '../../chat/chat_session.tsx';
import type { AccountModel, AccountProfile, OwnerRotationPolicy } from '../../contracts/account_usage.ts';
import type { WorkspaceLane, WorkspaceProject, WorkspaceTask } from '../../contracts/workspace_state.ts';
import { AccountsAndUsage } from '../../panels/accounts_and_usage.tsx';
import type { PendingApproval } from '../../panels/approvals_panel.tsx';
import { KanbanBoard } from '../../panels/kanban_board.tsx';
import { RemoteAccess } from '../../panels/remote_access.tsx';
import { RoleRoutingMatrix } from '../../panels/role_routing_matrix.tsx';
import { SettingsPanel, type SettingsCategory } from '../../panels/settings_panel.tsx';
import { UsageDashboard } from '../../panels/usage_dashboard.tsx';
import { WorkspaceTools } from '../../panels/workspace_tools.tsx';
import type { DesktopPreferences, ProjectRouting, RoleRoute } from '../../services/desktop_preferences.ts';
import type { HarnessClient } from '../../services/harness_client.ts';
import type { MobileScreen } from './workspace_layout_helpers.ts';

export interface WorkspaceMainContentProperties {
  client: HarnessClient;
  showMain: boolean;
  view: WorkspaceView;
  mobile: boolean;
  mobileScreen: MobileScreen;
  workspaceInitialized: boolean;
  accountsInitialized: boolean;
  projectId: string | null;
  projectPath: string | null;
  projectLabel: string;
  taskId: string | null;
  tasks: WorkspaceTask[];
  allTasks: WorkspaceTask[];
  lanes: WorkspaceLane[];
  allLanes: WorkspaceLane[];
  projects: WorkspaceProject[];
  workers: { laneId: string; state: string }[];
  approvals: PendingApproval[];
  showControl: boolean;
  controlTab: ControlCenterTab;
  models: AccountModel[];
  profiles: AccountProfile[];
  rotationPolicy: OwnerRotationPolicy;
  quickAddVersion: number;
  policy: unknown;
  projectRouting: ProjectRouting | null;
  fast: boolean;
  conflict: Record<string, unknown> | undefined;
  resolving: boolean;
  settingsCategory: SettingsCategory;
  preferences: DesktopPreferences;
  toolsView: 'rules' | 'doctor';
  boardSearchQuery: string;
  boardScrollTop: number;
  onFastChange: (enabled: boolean) => void;
  onAuthenticationLost: () => void;
  onWorkspaceRefresh: () => Promise<void>;
  onRefreshAccounts: (signal?: AbortSignal) => Promise<void>;
  onRotationPolicyChange: (policy: OwnerRotationPolicy) => void;
  onChangeRouting: (preset: string, routes: Record<string, RoleRoute>) => void;
  onUpdatePreferences: (update: Partial<DesktopPreferences>) => void;
  onCategoryChange: (category: SettingsCategory) => void;
  onNavigate: (target: WorkspaceView) => void;
  onSelectTask: (taskId: string | null) => void;
  onSessionCreated: (taskId: string) => void;
  onBoardSearchQueryChange: (query: string) => void;
  onBoardScrollTopChange: (scrollTop: number) => void;
  onOpenApprovals: () => void;
  onResolveConflict: (decision: 'STOP_AND_APPLY' | 'FINISH_THEN_PATCH') => void;
}

/** Hiển thị nội dung vùng giữa với đúng chữ ký thuộc tính cho Board, Chat, Settings và Usage. */
export function WorkspaceMainContent({
  client,
  showMain,
  view,
  mobile,
  mobileScreen,
  workspaceInitialized,
  accountsInitialized,
  projectId,
  projectPath,
  projectLabel,
  taskId,
  tasks,
  allTasks,
  lanes,
  allLanes,
  projects,
  workers,
  approvals,
  showControl,
  controlTab,
  models,
  profiles,
  rotationPolicy,
  quickAddVersion,
  policy,
  projectRouting,
  fast,
  conflict,
  resolving,
  settingsCategory,
  preferences,
  toolsView,
  boardSearchQuery,
  boardScrollTop,
  onFastChange,
  onAuthenticationLost,
  onWorkspaceRefresh,
  onRefreshAccounts,
  onRotationPolicyChange,
  onChangeRouting,
  onUpdatePreferences,
  onCategoryChange,
  onNavigate,
  onSelectTask,
  onSessionCreated,
  onBoardSearchQueryChange,
  onBoardScrollTopChange,
  onOpenApprovals,
  onResolveConflict,
}: WorkspaceMainContentProperties) {
  const defaultReturnView: WorkspaceView = projectId ? 'board' : 'chat';
  const hiddenControlApprovals = showControl && controlTab === 'approvals' ? undefined : approvals;

  return (
    <main className="desktop-main" hidden={!showMain}>
      {conflict && view === 'chat' && (
        <section className="desktop-card notice warning" data-testid="scope-conflict-banner">
          <p role="status">
            SCOPE_CONFLICT · {typeof conflict.warning === 'string' ? conflict.warning : 'Hướng mới xung đột với worker đang chạy.'}
          </p>
          <button
            type="button"
            disabled={resolving}
            data-testid="btn-conflict-stop"
            onClick={() => onResolveConflict('STOP_AND_APPLY')}
          >
            Dừng worker &amp; áp hướng mới
          </button>{' '}
          <button
            type="button"
            disabled={resolving}
            data-testid="btn-conflict-finish"
            onClick={() => onResolveConflict('FINISH_THEN_PATCH')}
          >
            Để chạy xong rồi vá
          </button>
        </section>
      )}

      <div className="chat-view" hidden={view !== 'chat'}>
        {workspaceInitialized && accountsInitialized ? (
          <ChatSession
            key={`${projectId ?? ''}/${taskId ?? ''}`}
            client={client}
            projectPath={projectPath}
            projectId={projectId}
            projectLabel={projectLabel}
            taskId={taskId}
            models={models}
            profiles={profiles}
            lanes={lanes.filter((lane) => lane.taskId === taskId)}
            policy={policy}
            preferredModel={projectRouting?.routes.ORCHESTRATOR}
            fast={fast}
            onFastChange={onFastChange}
            onOpenAccounts={() => onNavigate('accounts')}
            onAuthenticationLost={onAuthenticationLost}
            onWorkspaceRefresh={onWorkspaceRefresh}
            onSessionCreated={onSessionCreated}
          />
        ) : (
          <p role="status">Đang tải không gian làm việc…</p>
        )}
      </div>

      {view === 'board' && (
        <KanbanBoard
          projectLabel={projectLabel}
          projectOpen={Boolean(projectId)}
          tasks={tasks}
          lanes={lanes}
          workers={workers}
          approvals={approvals}
          conflictTaskIdentifier={conflict && typeof conflict.taskId === 'string' ? conflict.taskId : null}
          selectedTaskIdentifier={taskId}
          searchQuery={boardSearchQuery}
          onSearchQueryChange={onBoardSearchQueryChange}
          savedScrollTop={boardScrollTop}
          onSaveScrollTop={onBoardScrollTopChange}
          onSelectTask={(identifier) => {
            onSelectTask(identifier);
            onNavigate('chat');
          }}
          onCreateTask={() => {
            onSelectTask(null);
            onNavigate('chat');
          }}
          onOpenApprovals={onOpenApprovals}
        />
      )}

      {view === 'usage' && (
        <UsageDashboard
          tasks={allTasks}
          lanes={allLanes}
          profiles={profiles}
          projects={projects}
          activeProjectPath={projectPath}
          onRefreshAccounts={async () => {
            await onRefreshAccounts();
          }}
        />
      )}

      {view === 'settings' && (
        <SettingsPanel
          activeCategory={settingsCategory}
          onCategoryChange={onCategoryChange}
          preferences={preferences}
          onUpdatePreferences={onUpdatePreferences}
          client={client}
          projectId={projectId}
          projectPath={projectPath}
          profiles={profiles}
          models={models}
          rotationPolicy={rotationPolicy}
          onRotationPolicyChange={onRotationPolicyChange}
          onRefreshAccounts={onRefreshAccounts}
          quickAddVersion={quickAddVersion}
          policy={policy}
          projectRouting={projectRouting}
          onChangeRouting={onChangeRouting}
          onWorkspaceRefresh={onWorkspaceRefresh}
          approvals={hiddenControlApprovals}
          onApprovalsChanged={onWorkspaceRefresh}
          toolsView={toolsView}
          onClose={() => onNavigate(defaultReturnView)}
        />
      )}

      {mobile && mobileScreen === 'settings' && showMain && (
        <nav className="mobile-settings-navigation" aria-label="Cài đặt">
          <button type="button" onClick={() => onNavigate('board')} aria-pressed={view === 'board'}>Board</button>
          <button type="button" onClick={() => onNavigate('usage')} aria-pressed={view === 'usage'}>Usage</button>
          <button type="button" onClick={() => onNavigate('settings')} aria-pressed={view === 'settings'}>Cài đặt</button>
          <button type="button" onClick={() => onNavigate('remote')} aria-pressed={view === 'remote'}>Truy cập từ xa</button>
          <button type="button" onClick={() => onNavigate('tools')} aria-pressed={view === 'tools'}>Công cụ</button>
          <button type="button" onClick={() => onNavigate('routing')} aria-pressed={view === 'routing'}>Phân vai</button>
        </nav>
      )}

      {view === 'accounts' && (
        <AccountsAndUsage
          key={quickAddVersion}
          quickAddVersion={quickAddVersion}
          client={client}
          profiles={profiles}
          rotationPolicy={rotationPolicy}
          onRotationPolicyChange={onRotationPolicyChange}
          onRefresh={onRefreshAccounts}
          onClose={() => onNavigate(defaultReturnView)}
          approvals={hiddenControlApprovals}
          onApprovalsChanged={onWorkspaceRefresh}
        />
      )}

      {view === 'routing' && (
        <RoleRoutingMatrix
          key={projectId ?? 'standby'}
          policy={policy}
          models={models}
          profiles={profiles}
          routing={projectRouting}
          onChange={onChangeRouting}
          projectOpen={Boolean(projectId)}
          onClose={() => onNavigate(defaultReturnView)}
        />
      )}

      {view === 'remote' && (
        <RemoteAccess
          client={client}
          projectPath={projectPath}
          onWorkspaceRefresh={onWorkspaceRefresh}
          onClose={() => onNavigate(defaultReturnView)}
          approvals={hiddenControlApprovals}
          onApprovalsChanged={onWorkspaceRefresh}
        />
      )}

      {view === 'tools' && (
        <div data-testid={toolsView === 'doctor' ? 'dev-audit-drawer' : 'workspace-tools'}>
          <WorkspaceTools
            client={client}
            projectId={projectId}
            projectPath={projectPath}
            key={toolsView}
            initialView={toolsView}
            onClose={() => onNavigate(defaultReturnView)}
          />
        </div>
      )}
    </main>
  );
}
