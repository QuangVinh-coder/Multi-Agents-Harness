import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useAgentReadinessQuery } from "../../hooks/useAgentReadinessQuery";
import { agentModelsQueryOptions } from "../../hooks/useAgentModelsQuery";
import { useSettings } from "../../hooks/useSettings";
import { useWorkspaceQuery } from "../../hooks/useWorkspaceQuery";
import { isConcreteModelID, modelChoiceLabel } from "../../lib/agent-model-choices";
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
import { EffortPicker } from "./EffortPicker";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";

/** Matches backend/internal/adapters/reviewer/registry_test.go (GuaranteesReadOnly). */
export const QA_READ_ONLY_PROVIDERS = new Set([
	"agy",
	"codex",
	"claude-code",
	"opencode",
	"opencode-v2",
	"aider",
]);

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
	{ role: "CTO", label: "CTO" },
];

const APP_SCOPE_ID = "default";

function hasConfiguredRoleFields(config?: HarnessRoleConfig): boolean {
	return Boolean(config && (config.provider?.trim() || config.model?.trim() || config.effort?.trim()));
}

function RoleRoutingRow({
	role,
	label,
	description,
	readOnlyOnly,
	inherited,
	scopeId,
	config,
	providerOptions,
	disabledModelsByProvider,
	disabled,
	onSave,
}: {
	role: HarnessRoleName;
	label: string;
	description?: string;
	readOnlyOnly?: boolean;
	inherited?: boolean;
	scopeId: string;
	config?: HarnessRoleConfig;
	providerOptions: SettingsOption<string>[];
	disabledModelsByProvider: Record<string, { disabledModels?: string[] } | undefined>;
	disabled?: boolean;
	onSave: (next: { provider: string; model: string; effort: string }) => void;
}) {
	const provider = config?.provider ?? "";
	const model = config?.model ?? "";
	const effort = config?.effort ?? "";
	const nonReadOnlySaved = Boolean(readOnlyOnly && provider && !QA_READ_ONLY_PROVIDERS.has(provider));

	const modelsQuery = useQuery({
		...agentModelsQueryOptions(provider, scopeId, undefined, true),
		enabled: Boolean(provider),
	});

	const disabledSet = useMemo(
		() => new Set(disabledModelsByProvider[provider]?.disabledModels ?? []),
		[disabledModelsByProvider, provider],
	);

	const availableModels = useMemo(
		() =>
			(modelsQuery.data?.models ?? []).filter(
				(item) => isConcreteModelID(item.id) && (!disabledSet.has(item.id) || item.id === model),
			),
		[disabledSet, model, modelsQuery.data?.models],
	);

	const modelOptions = useMemo<SettingsOption<string>[]>(() => {
		const options = availableModels.map((item) => ({
			value: item.id,
			label: modelChoiceLabel(item),
		}));
		if (model && !options.some((item) => item.value === model)) {
			options.unshift({ value: model, label: model });
		}
		return options;
	}, [availableModels, model]);

	const selectedModelObj = useMemo(
		() =>
			(model ? availableModels.find((item) => item.id === model) : undefined) ??
			availableModels.find((item) => item.isDefault),
		[availableModels, model],
	);

	const effortChoices = useMemo(
		() =>
			(selectedModelObj?.efforts ?? [])
				.filter((value) => value && value.toLowerCase() !== "default")
				.map((value) => ({ value })),
		[selectedModelObj?.efforts],
	);

	const rowDescription = nonReadOnlySaved ? (
		<span className="text-error" role="alert">
			Provider hiện tại ({provider}) không hỗ trợ chế độ chỉ đọc cho QA. Hãy chọn lại provider hợp lệ.
		</span>
	) : inherited ? (
		description ? (
			<>
				<span>{description}</span>
				{" · "}
				<span data-testid={`harness-role-inherited-${role}`}>Kế thừa từ Toàn app</span>
			</>
		) : (
			<span data-testid={`harness-role-inherited-${role}`}>Kế thừa từ Toàn app</span>
		)
	) : (
		description
	);

	return (
		<SettingsRow label={label} description={rowDescription}>
			<div className="flex flex-wrap items-center justify-end gap-1.5">
				<SettingsOptionMenu
					aria-label={`${label} Provider`}
					placeholder="Chọn provider"
					value={nonReadOnlySaved ? "" : provider}
					options={providerOptions}
					disabled={disabled}
					onChange={(nextProvider) => onSave({ provider: nextProvider, model: "", effort: "" })}
				/>
				<SettingsOptionMenu
					aria-label={`${label} Model`}
					placeholder={provider ? "Chọn model" : "Model"}
					value={model}
					options={modelOptions}
					searchable
					emptyLabel={provider ? "Chưa có model" : "Chọn provider trước"}
					disabled={disabled || !provider || nonReadOnlySaved}
					onChange={(nextModel) => {
						const nextModelObj = availableModels.find((item) => item.id === nextModel);
						const supportsCurrentEffort = Boolean(
							effort && nextModelObj?.efforts?.includes(effort),
						);
						onSave({
							provider,
							model: nextModel,
							effort: supportsCurrentEffort ? effort : "",
						});
					}}
				/>
				<EffortPicker
					label={`${label} Effort`}
					value={effort.toLowerCase() === "default" ? "" : effort}
					choices={effortChoices}
					defaultEffort={selectedModelObj?.defaultEffort}
					availability={
						!selectedModelObj || selectedModelObj.efforts === undefined
							? "unknown"
							: effortChoices.length > 0
								? "supported"
								: "unsupported"
					}
					disabled={disabled || !provider || !model || nonReadOnlySaved}
					onChange={(nextEffort) => onSave({ provider, model, effort: nextEffort })}
				/>
			</div>
		</SettingsRow>
	);
}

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
		saveError ??
		(commandsQuery.error instanceof Error ? commandsQuery.error.message : undefined);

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

	const workspaces = useWorkspaceQuery({ includeCloud: false });
	const projects = workspaces.data ?? [];
	const effectiveProjectId =
		selectedProjectId && projects.some((p) => p.id === selectedProjectId)
			? selectedProjectId
			: (projects[0]?.id ?? "");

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

	const rowsLoading = roleConfigs.isLoading || (scopeType === "PROJECT" && appRoleConfigs.isLoading);

	return (
		<div className="flex w-full flex-col gap-(--size-settings-section-gap)">
			<SettingsSection
				title="Phân vai"
				titleHidden={titleHidden}
				sectionId="roleRouting"
				grouped
				description="Chọn Provider, Model và Effort cho từng vai trong luồng Harness."
				toolbar={
					<p
						className="px-(--settings-row-inset) pb-2 text-pretty text-control leading-4 text-settings-muted"
						data-testid="harness-role-routing-note"
					>
						Lưu ý: Cấu hình vai Orchestrator áp dụng cho phiên mới tạo hoặc khi khởi động lại; các tab chat đang mở giữ nguyên model của lượt hiện tại cho đến khi đổi trực tiếp hoặc khởi động lại.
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
								{ value: "PROJECT", label: "Theo dự án (PROJECT)", disabled: projects.length === 0 },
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
					const hasOwn = hasConfiguredRoleFields(ownConfig);
					const inheritedConfig = scopeType === "PROJECT" ? appConfigByRole.get(role) : undefined;
					const isInherited =
						scopeType === "PROJECT" && !hasOwn && hasConfiguredRoleFields(inheritedConfig);
					const effectiveConfig = hasOwn ? ownConfig : isInherited ? inheritedConfig : ownConfig;
					const providerOptions =
						!readOnlyOnly &&
						effectiveConfig?.provider &&
						!baseOptions.some((option) => option.value === effectiveConfig.provider)
							? [{ value: effectiveConfig.provider, label: effectiveConfig.provider }, ...baseOptions]
							: baseOptions;

					return (
						<RoleRoutingRow
							key={role}
							role={role}
							label={label}
							description={description}
							readOnlyOnly={readOnlyOnly}
							inherited={isInherited}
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

			{scopeType === "PROJECT" && effectiveProjectId ? (
				<ProjectHarnessCommandsSection key={effectiveProjectId} projectId={effectiveProjectId} />
			) : null}
		</div>
	);
}
