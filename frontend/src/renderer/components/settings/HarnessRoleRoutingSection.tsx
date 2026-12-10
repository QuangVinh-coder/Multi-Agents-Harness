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
	useUpsertHarnessRoleConfig,
	type HarnessRoleConfig,
	type HarnessRoleName,
	type HarnessRoleScopeType,
} from "../../lib/harness-grant-api";
import { EffortPicker } from "./EffortPicker";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";

/** Matches backend/internal/adapters/reviewer/registry_test.go (GuaranteesReadOnly). */
export const QA_READ_ONLY_PROVIDERS = new Set([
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

function RoleRoutingRow({
	label,
	description,
	readOnlyOnly,
	scopeId,
	config,
	providerOptions,
	disabledModelsByProvider,
	disabled,
	onSave,
}: {
	label: string;
	description?: string;
	readOnlyOnly?: boolean;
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

export function HarnessRoleRoutingSection({ titleHidden = false }: { titleHidden?: boolean }) {
	const [scopeType, setScopeType] = useState<HarnessRoleScopeType>("APP");
	const [selectedProjectId, setSelectedProjectId] = useState<string>("");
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

	const errorMessage =
		(roleConfigs.error instanceof Error ? roleConfigs.error.message : undefined) ??
		(upsertRoleConfig.error instanceof Error ? upsertRoleConfig.error.message : undefined);

	return (
		<SettingsSection
			title="Phân vai"
			titleHidden={titleHidden}
			sectionId="roleRouting"
			grouped
			description="Chọn Provider, Model và Effort cho từng vai trong luồng Harness."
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
				const currentConfig = configByRole.get(role);
				const providerOptions =
					!readOnlyOnly &&
					currentConfig?.provider &&
					!baseOptions.some((option) => option.value === currentConfig.provider)
						? [{ value: currentConfig.provider, label: currentConfig.provider }, ...baseOptions]
						: baseOptions;

				return (
					<RoleRoutingRow
						key={role}
						label={label}
						description={description}
						readOnlyOnly={readOnlyOnly}
						scopeId={scopeId}
						config={currentConfig}
						providerOptions={providerOptions}
						disabledModelsByProvider={settings?.harnessDefaults ?? {}}
						disabled={!scopeReady || roleConfigs.isLoading}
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
	);
}
