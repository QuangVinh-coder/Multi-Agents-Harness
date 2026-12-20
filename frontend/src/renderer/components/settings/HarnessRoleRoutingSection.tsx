import { useEffect, useMemo, useState } from "react";
import { useAgentReadinessQuery } from "../../hooks/useAgentReadinessQuery";
import { useSettings } from "../../hooks/useSettings";
import { useWorkspaceQuery } from "../../hooks/useWorkspaceQuery";
import { AGENT_OPTIONS, agentLabel } from "../../lib/agent-options";
import {
	useHarnessRoleConfigs,
	useProjectHarnessCommands,
	useUpdateProjectHarnessCommands,
	useUpsertHarnessRoleConfig,
	type HarnessRoleConfig,
	type HarnessRoleName,
} from "../../lib/harness-grant-api";
import { useUiStore } from "../../stores/ui-store";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
	hasConfiguredRoutingFields,
	QA_READ_ONLY_PROVIDERS,
	RoutingEntryRow,
} from "./HarnessRoutingEntryRow";
import {
	HarnessStudioGuildsSection,
	HarnessStudioPolicySection,
} from "./HarnessStudioGuildsSection";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";

export { QA_READ_ONLY_PROVIDERS };

export const HARNESS_ROUTING_ROLES: ReadonlyArray<{
	role: HarnessRoleName;
	label: string;
	description?: string;
	readOnlyOnly?: boolean;
}> = [
	{ role: "ORCHESTRATOR", label: "Orchestrator" },
	{ role: "EXECUTOR", label: "Executor" },
	{
		role: "TESTER",
		label: "QA",
		description: "Chỉ cho phép adapter hỗ trợ chế độ chỉ đọc.",
		readOnlyOnly: true,
	},
	{
		role: "RED_TEAM",
		label: "Red-Team",
		description: "Black-Box Hacker độc lập, chỉ cho phép adapter hỗ trợ chế độ chỉ đọc.",
		readOnlyOnly: true,
	},
	{ role: "CTO", label: "CTO" },
];

const APP_SCOPE_ID = "default";

function ProjectHarnessCommandsSection({ projectId }: { projectId: string }) {
	const commandsQuery = useProjectHarnessCommands(projectId);
	const updateCommands = useUpdateProjectHarnessCommands(projectId);

	const [lintCmd, setLintCmd] = useState(commandsQuery.data?.lintCmd ?? "");
	const [testCmd, setTestCmd] = useState(commandsQuery.data?.testCmd ?? "");
	const [realAppTestCmd, setRealAppTestCmd] = useState(commandsQuery.data?.realAppTestCmd ?? "");
	const [saved, setSaved] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	useEffect(() => {
		if (!commandsQuery.data) return;
		setLintCmd(commandsQuery.data.lintCmd);
		setTestCmd(commandsQuery.data.testCmd);
		setRealAppTestCmd(commandsQuery.data.realAppTestCmd);
	}, [
		commandsQuery.data?.lintCmd,
		commandsQuery.data?.testCmd,
		commandsQuery.data?.realAppTestCmd,
	]);

	const busy = commandsQuery.isLoading || updateCommands.isPending;
	const errorMessage =
		saveError ?? (commandsQuery.error instanceof Error ? commandsQuery.error.message : undefined);

	const handleSave = async () => {
		setSaved(false);
		setSaveError(null);
		try {
			const updated = await updateCommands.mutateAsync({
				projectId,
				lintCmd: lintCmd.trim(),
				testCmd: testCmd.trim(),
				realAppTestCmd: realAppTestCmd.trim(),
			});
			setLintCmd(updated.lintCmd);
			setTestCmd(updated.testCmd);
			setRealAppTestCmd(updated.realAppTestCmd);
			setSaved(true);
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : "Không thể lưu lệnh dự án.");
		}
	};

	return (
		<SettingsSection
			title="Lệnh kiểm định dự án (Harness)"
			sectionId="projectHarnessCommands"
			grouped
			description="Lệnh lint, test và kiểm thử ứng dụng thật chạy trên worktree khi xác minh task."
		>
			<SettingsRow label={<label htmlFor="harness-project-lint-cmd">Lệnh lint (lintCmd)</label>}>
				<Input
					id="harness-project-lint-cmd"
					className="w-80 max-w-full font-mono text-xs"
					placeholder="vd: npm run lint"
					value={lintCmd}
					disabled={busy}
					onChange={(event) => {
						setLintCmd(event.target.value);
						setSaved(false);
						setSaveError(null);
					}}
				/>
			</SettingsRow>
			<SettingsRow label={<label htmlFor="harness-project-test-cmd">Lệnh test (testCmd)</label>}>
				<Input
					id="harness-project-test-cmd"
					className="w-80 max-w-full font-mono text-xs"
					placeholder="vd: npm test"
					value={testCmd}
					disabled={busy}
					onChange={(event) => {
						setTestCmd(event.target.value);
						setSaved(false);
						setSaveError(null);
					}}
				/>
			</SettingsRow>
			<SettingsRow
				label={
					<label htmlFor="harness-project-real-app-test-cmd">
						Lệnh kiểm thử app thật (realAppTestCmd)
					</label>
				}
			>
				<Input
					id="harness-project-real-app-test-cmd"
					className="w-80 max-w-full font-mono text-xs"
					placeholder="vd: node tests/e2e.mjs (tùy chọn)"
					value={realAppTestCmd}
					disabled={busy}
					onChange={(event) => {
						setRealAppTestCmd(event.target.value);
						setSaved(false);
						setSaveError(null);
					}}
				/>
			</SettingsRow>
			<div className="settings-content-row flex flex-wrap items-center justify-between gap-2">
				<div className="min-w-0 flex-1 text-xs">
					{commandsQuery.isLoading ? (
						<span className="text-settings-muted" role="status">
							Đang tải lệnh dự án…
						</span>
					) : errorMessage ? (
						<span className="text-error" role="alert">
							{errorMessage}
						</span>
					) : saved ? (
						<span className="text-success" role="status">
							Đã lưu lệnh dự án.
						</span>
					) : null}
				</div>
				<Button
					type="button"
					size="sm"
					variant="primary"
					disabled={busy}
					onClick={() => void handleSave()}
				>
					{updateCommands.isPending ? "Đang lưu…" : "Lưu lệnh dự án"}
				</Button>
			</div>
		</SettingsSection>
	);
}

export function HarnessRoleRoutingSection({ titleHidden = false }: { titleHidden?: boolean }) {
	const scopeType = useUiStore((state) => state.harnessRoleScopeType);
	const setScopeType = useUiStore((state) => state.setHarnessRoleScopeType);
	const selectedProjectId = useUiStore((state) => state.harnessRoleProjectId);
	const setSelectedProjectId = useUiStore((state) => state.setHarnessRoleProjectId);
	const [drafts, setDrafts] = useState<Record<string, HarnessRoleConfig>>({});

	const workspaces = useWorkspaceQuery();
	const projects = workspaces.data ?? [];
	const effectiveProject =
		(selectedProjectId ? projects.find((p) => p.id === selectedProjectId) : undefined) ??
		projects[0];
	const effectiveProjectId = effectiveProject?.id ?? "";
	const effectiveProjectName = effectiveProject?.name ?? effectiveProjectId;

	const scopeId = scopeType === "APP" ? APP_SCOPE_ID : effectiveProjectId;
	const scopeReady = scopeType === "APP" || Boolean(scopeId);

	const roleConfigs = useHarnessRoleConfigs({
		scopeType,
		scopeId: scopeReady ? scopeId : undefined,
		enabled: scopeReady,
	});
	const appRoleConfigs = useHarnessRoleConfigs({
		scopeType: "APP",
		scopeId: APP_SCOPE_ID,
		enabled: scopeType === "PROJECT",
	});
	const upsertRoleConfig = useUpsertHarnessRoleConfig();

	useEffect(() => {
		if (!roleConfigs.isFetching && roleConfigs.data) {
			setDrafts({});
		}
	}, [roleConfigs.data, roleConfigs.isFetching]);

	const readiness = useAgentReadinessQuery(true);
	const { settings } = useSettings();

	const allProviderOptions = useMemo<SettingsOption<string>[]>(() => {
		const agents = readiness.data?.agents;
		if (agents && agents.length > 0) {
			return agents.map((agent) => ({
				value: agent.id,
				label: agent.label || agentLabel(agent.id),
			}));
		}
		return AGENT_OPTIONS.map((id) => ({ value: id, label: agentLabel(id) }));
	}, [readiness.data?.agents]);

	const qaProviderOptions = useMemo(
		() => allProviderOptions.filter((option) => QA_READ_ONLY_PROVIDERS.has(option.value)),
		[allProviderOptions],
	);

	const configByRole = useMemo(() => {
		const map = new Map<string, HarnessRoleConfig>();
		for (const cfg of roleConfigs.data ?? []) {
			map.set(cfg.role.toUpperCase(), cfg);
		}
		for (const [key, draft] of Object.entries(drafts)) {
			if (draft.scopeType === scopeType && draft.scopeId === scopeId) {
				map.set(key.split(":").pop() ?? draft.role.toUpperCase(), draft);
			}
		}
		return map;
	}, [drafts, roleConfigs.data, scopeId, scopeType]);

	const appConfigByRole = useMemo(() => {
		const map = new Map<string, HarnessRoleConfig>();
		for (const cfg of appRoleConfigs.data ?? []) {
			map.set(cfg.role.toUpperCase(), cfg);
		}
		return map;
	}, [appRoleConfigs.data]);

	const errorMessage =
		(roleConfigs.error instanceof Error ? roleConfigs.error.message : undefined) ??
		(scopeType === "PROJECT" && appRoleConfigs.error instanceof Error
			? appRoleConfigs.error.message
			: undefined) ??
		(upsertRoleConfig.error instanceof Error ? upsertRoleConfig.error.message : undefined);

	const rowsLoading =
		roleConfigs.isLoading || (scopeType === "PROJECT" && appRoleConfigs.isLoading);

	return (
		<div className="flex w-full flex-col gap-(--size-settings-section-gap)">
			<SettingsSection
				title="Phân vai & Studio"
				titleHidden={titleHidden}
				sectionId="roleRouting"
				grouped
				description="Chọn Provider, Model, Effort và danh sách dự phòng (fallbacks) cho từng vai trò cốt lõi."
				toolbar={
					<p
						className="px-(--settings-row-inset) pb-2 text-pretty text-control leading-4 text-settings-muted"
						data-testid="harness-role-routing-note"
					>
						Lưu ý: Cấu hình vai Orchestrator áp dụng cho phiên mới tạo hoặc khi khởi động lại; các
						tab chat đang mở giữ nguyên model của lượt hiện tại cho đến khi đổi trực tiếp hoặc khởi
						động lại.
					</p>
				}
			>
				<SettingsRow label="Phạm vi cấu hình">
					<div className="flex flex-wrap items-center justify-end gap-1.5">
						<SettingsOptionMenu
							aria-label="Phạm vi cấu hình"
							value={scopeType}
							options={[
								{ value: "APP", label: "Toàn app (APP)" },
								{
									value: "PROJECT",
									label: "Theo dự án (PROJECT)",
									disabled: projects.length === 0,
								},
							]}
							onChange={(nextScope) => setScopeType(nextScope)}
						/>
						{scopeType === "PROJECT" ? (
							<SettingsOptionMenu
								aria-label="Dự án áp dụng"
								placeholder="Chọn dự án"
								value={effectiveProjectId}
								options={projects.map((project) => ({ value: project.id, label: project.name }))}
								disabled={projects.length === 0}
								onChange={setSelectedProjectId}
							/>
						) : null}
					</div>
				</SettingsRow>

				{HARNESS_ROUTING_ROLES.map(({ role, label, description, readOnlyOnly }) => {
					const baseOptions = readOnlyOnly ? qaProviderOptions : allProviderOptions;
					const ownConfig = configByRole.get(role);
					const hasOwn = hasConfiguredRoutingFields(ownConfig);
					const inheritedConfig = scopeType === "PROJECT" ? appConfigByRole.get(role) : undefined;
					const isInherited =
						scopeType === "PROJECT" && !hasOwn && hasConfiguredRoutingFields(inheritedConfig);
					const effectiveConfig = hasOwn ? ownConfig : isInherited ? inheritedConfig : ownConfig;
					const providerOptions =
						!readOnlyOnly &&
						effectiveConfig?.provider &&
						!baseOptions.some((option) => option.value === effectiveConfig.provider)
							? [
									{ value: effectiveConfig.provider, label: effectiveConfig.provider },
									...baseOptions,
								]
							: baseOptions;

					return (
						<RoutingEntryRow
							key={role}
							entryKey={role}
							label={label}
							description={description}
							readOnlyOnly={readOnlyOnly}
							inherited={isInherited}
							inheritedTestId={`harness-role-inherited-${role}`}
							scopeId={scopeId}
							config={effectiveConfig}
							providerOptions={providerOptions}
							disabledModelsByProvider={settings?.harnessDefaults ?? {}}
							disabled={!scopeReady || rowsLoading}
							onSave={(next) => {
								if (!scopeReady) return;
								const draftKey = `${scopeType}:${scopeId}:${role}`;
								const nextConfig: HarnessRoleConfig = {
									scopeType,
									scopeId,
									role,
									provider: next.provider,
									model: next.model,
									effort: next.effort,
									...(next.fallbacks !== undefined ? { fallbacks: next.fallbacks } : {}),
								};
								setDrafts((prev) => ({ ...prev, [draftKey]: nextConfig }));
								upsertRoleConfig.mutate(nextConfig, {
									onError: () => {
										setDrafts((prev) => {
											const copy = { ...prev };
											delete copy[draftKey];
											return copy;
										});
									},
								});
							}}
						/>
					);
				})}

				{errorMessage ? (
					<div className="settings-content-row">
						<p className="text-xs text-error" role="alert">
							{errorMessage}
						</p>
					</div>
				) : null}
			</SettingsSection>

			<HarnessStudioGuildsSection
				scopeType={scopeType}
				scopeId={scopeId}
				scopeReady={scopeReady}
				allProviderOptions={allProviderOptions}
				qaProviderOptions={qaProviderOptions}
				disabledModelsByProvider={settings?.harnessDefaults ?? {}}
			/>

			{effectiveProjectId ? (
				<HarnessStudioPolicySection
					key={`policy-${effectiveProjectId}`}
					projectId={effectiveProjectId}
					projectName={effectiveProjectName}
				/>
			) : null}

			{scopeType === "PROJECT" && effectiveProjectId ? (
				<ProjectHarnessCommandsSection key={effectiveProjectId} projectId={effectiveProjectId} />
			) : null}
		</div>
	);
}
