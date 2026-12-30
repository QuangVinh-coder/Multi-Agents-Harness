import { useEffect, useMemo, useState } from "react";
import { useAgentReadinessQuery } from "../../hooks/useAgentReadinessQuery";
import { useSettings } from "../../hooks/useSettings";
import { useWorkspaceQuery } from "../../hooks/useWorkspaceQuery";
import { AGENT_OPTIONS, agentLabel } from "../../lib/agent-options";
import {
	normalizeHarnessRoleName,
	useHarnessProjectPolicy,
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

function resolveCommandField(value?: string, suggested?: string, autoFilled?: boolean): string {
	if (value && value.trim()) return value;
	if (autoFilled !== false && suggested && suggested.trim()) return suggested;
	return value ?? "";
}

function realAppCommandPlaceholder(profile: string): string {
	switch (profile) {
		case "unity-3d-studio":
			return "vd: powershell -File scripts/run-unity-playmode-uat.ps1";
		case "web":
			return "vd: npm run test:e2e";
		case "go-daemon":
			return "vd: go test -count=1 ./internal/daemon/...";
		default:
			return "vd: node tests/e2e.mjs";
	}
}

/** Lets the owner edit project commands and see the shell controlled by the pack. */
function ProjectHarnessCommandsSection({ projectId }: { projectId: string }) {
	const commandsQuery = useProjectHarnessCommands(projectId);
	const policyQuery = useHarnessProjectPolicy(projectId, Boolean(projectId));
	const updateCommands = useUpdateProjectHarnessCommands(projectId);

	const data = commandsQuery.data;
	const [lintCmd, setLintCmd] = useState(() =>
		resolveCommandField(data?.lintCmd, data?.suggestedLintCmd, data?.autoFilled?.lintCmd),
	);
	const [testCmd, setTestCmd] = useState(() =>
		resolveCommandField(data?.testCmd, data?.suggestedTestCmd, data?.autoFilled?.testCmd),
	);
	const [realAppTestCmd, setRealAppTestCmd] = useState(() =>
		resolveCommandField(
			data?.realAppTestCmd,
			data?.suggestedRealAppTestCmd,
			data?.autoFilled?.realAppTestCmd,
		),
	);
	const [saved, setSaved] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	useEffect(() => {
		if (!data) return;
		setLintCmd(resolveCommandField(data.lintCmd, data.suggestedLintCmd, data.autoFilled?.lintCmd));
		setTestCmd(resolveCommandField(data.testCmd, data.suggestedTestCmd, data.autoFilled?.testCmd));
		setRealAppTestCmd(
			resolveCommandField(
				data.realAppTestCmd,
				data.suggestedRealAppTestCmd,
				data.autoFilled?.realAppTestCmd,
			),
		);
	}, [
		data?.lintCmd,
		data?.testCmd,
		data?.realAppTestCmd,
		data?.suggestedLintCmd,
		data?.suggestedTestCmd,
		data?.suggestedRealAppTestCmd,
		data?.autoFilled?.lintCmd,
		data?.autoFilled?.testCmd,
		data?.autoFilled?.realAppTestCmd,
	]);

	const activeProfile = (
		policyQuery.data?.verificationProfile ||
		data?.detectedProfile ||
		"generic"
	)
		.trim()
		.toLowerCase();
	const requiresRealAppUat =
		activeProfile === "unity-3d-studio" || activeProfile === "web" || activeProfile === "go-daemon";
	const commandShell = data?.shell?.trim();
	const hasSuggestions = Boolean(
		data?.suggestedLintCmd?.trim() ||
			data?.suggestedTestCmd?.trim() ||
			data?.suggestedRealAppTestCmd?.trim(),
	);
	const hasAnyAutoFilled = Boolean(
		data?.autoFilled?.lintCmd || data?.autoFilled?.testCmd || data?.autoFilled?.realAppTestCmd,
	);
	const detectedSourceLabel = [data?.detectedSource?.trim(), data?.detectedProfile?.trim()]
		.filter((part, idx, arr) => Boolean(part) && arr.indexOf(part) === idx)
		.join(" · ");

	const busy = commandsQuery.isLoading || updateCommands.isPending;
	const errorMessage =
		saveError ?? (commandsQuery.error instanceof Error ? commandsQuery.error.message : undefined);

	const handleApplySuggestions = () => {
		if (!data) return;
		if (data.suggestedLintCmd?.trim()) setLintCmd(data.suggestedLintCmd);
		if (data.suggestedTestCmd?.trim()) setTestCmd(data.suggestedTestCmd);
		if (data.suggestedRealAppTestCmd?.trim()) setRealAppTestCmd(data.suggestedRealAppTestCmd);
		setSaved(false);
		setSaveError(null);
	};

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
			toolbar={
				commandShell || hasAnyAutoFilled || (hasSuggestions && detectedSourceLabel) ? (
					<>
						{commandShell ? (
							<p className="px-(--settings-row-inset) pb-2 font-mono text-control text-settings-muted" data-testid="harness-commands-pack-shell">
								shell: {commandShell}
							</p>
						) : null}
						{hasAnyAutoFilled || (hasSuggestions && detectedSourceLabel) ? (
							<p
								className="px-(--settings-row-inset) pb-2 text-pretty text-control leading-4 text-settings-muted"
								data-testid="harness-commands-autofill-hint"
							>
								{hasAnyAutoFilled
									? `Đã tự điền lệnh gợi ý từ cấu trúc dự án${detectedSourceLabel ? ` (${detectedSourceLabel})` : ""}. Bấm Lưu lệnh dự án để chốt cấu hình.`
									: `Phát hiện cấu trúc dự án (${detectedSourceLabel}). Bấm Tự điền theo dự án để áp dụng lệnh gợi ý.`}
							</p>
						) : null}
					</>
				) : undefined
			}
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
				description={
					<span data-testid="harness-real-app-cmd-description">
						{requiresRealAppUat
							? `Bắt buộc cho hồ sơ ${activeProfile}: chạy UAT 2 lớp (Lớp 1 Executor + Lớp 2 QA chỉ đọc độc lập trên app/engine thật).`
							: "Chạy UAT 2 lớp (Lớp 1 Executor + Lớp 2 QA chỉ đọc độc lập xác minh app thật)."}
					</span>
				}
			>
				<Input
					id="harness-project-real-app-test-cmd"
					className="w-80 max-w-full font-mono text-xs"
					placeholder={realAppCommandPlaceholder(activeProfile)}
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
				<div className="flex flex-wrap items-center justify-end gap-2">
					{hasSuggestions ? (
						<Button
							type="button"
							size="sm"
							variant="secondary"
							data-testid="harness-commands-autofill-btn"
							disabled={busy}
							onClick={handleApplySuggestions}
						>
							Tự điền theo dự án
						</Button>
					) : null}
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
			map.set(normalizeHarnessRoleName(cfg.role), cfg);
		}
		for (const [key, draft] of Object.entries(drafts)) {
			if (draft.scopeType === scopeType && draft.scopeId === scopeId) {
				map.set(normalizeHarnessRoleName(key.split(":").pop() ?? draft.role), draft);
			}
		}
		return map;
	}, [drafts, roleConfigs.data, scopeId, scopeType]);

	const appConfigByRole = useMemo(() => {
		const map = new Map<string, HarnessRoleConfig>();
		for (const cfg of appRoleConfigs.data ?? []) {
			map.set(normalizeHarnessRoleName(cfg.role), cfg);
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
					scopeType={scopeType}
					projects={projects.map((project) => ({ id: project.id, name: project.name }))}
					onSelectProject={setSelectedProjectId}
				/>
			) : null}

			{scopeType === "PROJECT" && effectiveProjectId ? (
				<ProjectHarnessCommandsSection key={effectiveProjectId} projectId={effectiveProjectId} />
			) : null}
		</div>
	);
}
