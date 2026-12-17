import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Switch } from "../ui/switch";
import { useTranslation } from "react-i18next";
import { agentModelsQueryKey, agentModelsQueryOptions, refreshAgentModels, revalidateAgentModels, type AgentModelCatalog } from "../../hooks/useAgentModelsQuery";
import { useOfferedModels } from "../../hooks/useOfferedModels";
import { agentModelDisplayLabel, isConcreteModelID, modelChoiceLabel } from "../../lib/agent-model-choices";
import { agentLabel } from "../../lib/agent-options";
import { LOCAL_HOST } from "../../lib/hosts";
import { TaskModelSelection } from "../TaskModelControls";
import type { AgentSwitchProps } from "../chat/AgentSwitchPicker";
import { AgentModelCombobox } from "./AgentModelCombobox";
import { EffortPicker } from "./EffortPicker";
import { SettingsOptionMenu } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { MENU_TRIGGER_CHROME, OptionMenuItem } from "../ui/option-menu";
import { cn } from "../../lib/utils";

export function AgentModelField({
	role,
	variant = "settings",
	agentId,
	projectId,
	hostId,
	model,
	savedModel = "",
	mode,
	effort,
	onModelChange,
	onModeChange,
	onEffortChange,
	onEffortReset,
	onValidityChange,
	allowCustomFallback = false,
	supportedEfforts,
	followCatalogDefaults = true,
	emptyLabel,
	independentMode = false,
	warningClassName,
	agentSwitch,
	pinCatalogDefaults = false,
}: {
	role: "worker" | "orchestrator" | "reviewer";
	variant?: "settings" | "task";
	agentId: string;
	projectId: string;
	hostId?: string;
	model: string;
	/** The model the project has saved, offered until a replacement is saved. */
	savedModel?: string;
	mode: string;
	effort: string;
	onModelChange: (value: string) => void;
	onModeChange: (value: string) => void;
	onEffortChange: (value: string) => void;
	/** The task picker clearing an effort its model does not offer, apart from a person's pick. */
	onEffortReset?: (value: string) => void;
	onValidityChange: (valid: boolean) => void;
	allowCustomFallback?: boolean;
	supportedEfforts?: readonly string[];
	followCatalogDefaults?: boolean;
	emptyLabel?: string;
	independentMode?: boolean;
	/** Where the warning sits in the caller's layout (a row gives it its own line). */
	warningClassName?: string;
	/** The task variant's agent, chosen in the same picker as its model and effort. */
	agentSwitch?: AgentSwitchProps;
	/**
	 * Saves a pick of the agent's default model or effort as a pin instead of
	 * as "follow the agent" (#8008), and offers "Use agent model" to undo it.
	 */
	pinCatalogDefaults?: boolean;
}) {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const query = useQuery({ ...agentModelsQueryOptions(agentId, projectId, hostId), enabled: agentId !== "" });
	const catalog: AgentModelCatalog | undefined = query.data;
	const catalogFetching = query.isFetching && !catalog;
	// Settings → Harness → Models picks which local models are offered.
	const { models: offeredModels } = useOfferedModels(agentId, catalog?.models, { hostId, keep: [model, mode, savedModel], skip: !followCatalogDefaults });
	const revalidationQuery = useQuery({
		queryKey: ["agent-model-revalidation", hostId ?? LOCAL_HOST, agentId, projectId, catalog?.validatedAt ?? ""],
		queryFn: () => revalidateAgentModels(agentId, projectId, hostId),
		enabled: agentId !== "" && catalog?.refreshRecommended === true,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	useEffect(() => {
		if (revalidationQuery.data) {
			queryClient.setQueryData(agentModelsQueryKey(agentId, projectId, hostId), revalidationQuery.data);
		}
	}, [agentId, hostId, projectId, queryClient, revalidationQuery.data]);
	const isMode = !independentMode && catalog?.selectionMode === "mode";
	const label = t(`settings.models.${role}${isMode ? "Mode" : "Model"}`);
	const warning =
		(revalidationQuery.isError ? (revalidationQuery.error instanceof Error ? revalidationQuery.error.message : t("settings.models.validateFailed")) : undefined) ??
		catalog?.warning ??
		(query.isError ? (query.error instanceof Error ? query.error.message : t("settings.models.loadFailed")) : undefined);

	if (variant === "task") {
		return (
			<TaskModelSelection id="automation-model" fetching={query.isFetching} agentId={agentId} agentLabel={agentId} projectId={projectId}
				catalog={catalog ? { ...catalog, models: offeredModels } : undefined}
				value={model} mode={mode} effort={effort}
				disabled={agentId === "" || (query.isFetching && !catalog)}
				onModelChange={onModelChange} onModeChange={onModeChange} onEffortChange={onEffortChange} onEffortReset={onEffortReset}
				onValidityChange={onValidityChange}
				agentSwitch={agentSwitch ?? { projectId, hostId, agents: [], onPendingChange: () => {} }}
				warning={warning}
			/>
		);
	}

	if (isMode) {
		const defaultMode = followCatalogDefaults ? offeredModels.find((item) => item.isDefault && isConcreteModelID(item.id))?.id : "agent";
		const selectedMode = isConcreteModelID(mode) ? mode : "";
		const options = offeredModels.filter((item) => isConcreteModelID(item.id)).map((item) => ({
			value: item.id,
			label: agentModelDisplayLabel(agentId, modelChoiceLabel(item)),
		}));
		const defaultListed = options.some((option) => option.value === defaultMode);
		const shownMode = selectedMode || (defaultListed ? defaultMode : "") || "";
		const selectMode = (value: string) => {
			onModeChange(value === defaultMode ? "" : value);
			onModelChange("");
		};
		// The agent picks its own model for each mode, so its modes are the row's
		// effort levels and the model column reads "Auto".
		if (options.length > 0) {
			return (
				<>
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="text-settings-muted">{t("settings.models.autoRouteLabel")}</span>
						<EffortPicker label={label} value={shownMode} choices={options} triggerClassName="w-fit" onChange={selectMode}
							followLabel={defaultListed ? undefined : t("settings.models.agentDefaultMode")}
							footer={!defaultListed && selectedMode ? <OptionMenuItem onSelect={() => { onModeChange(""); onModelChange(""); }}>{t("settings.models.useAgentMode")}</OptionMenuItem> : undefined} />
					</div>
					{warning && <p className={cn("px-1 text-xs leading-row text-warning", warningClassName)}>{warning}</p>}
				</>
			);
		}
		return (
			<>
				<div className="min-w-0">
					<div className="flex min-w-0 items-center gap-2">
						<SettingsOptionMenu
							aria-label={label}
							value={selectedMode || defaultMode || ""}
							options={options}
							placeholder={t("settings.models.modeNotReported")}
							action={selectedMode && !defaultMode ? { label: t("settings.models.useAgentMode"), onSelect: () => onModeChange("") } : undefined}
							triggerClassName="w-fit"
							disabled={options.length === 0 && !(selectedMode && !defaultMode)}
							onChange={(value) => {
								onModeChange(value === defaultMode ? "" : value);
								onModelChange("");
							}}
						/>
					</div>
				</div>
				{warning && <p className={cn("px-1 text-xs leading-row text-warning", warningClassName)}>{warning}</p>}
			</>
		);
	}

	const models = offeredModels.map((item) => ({
		...item,
		label: item.id === "auto" ? t("settings.models.autoRouteLabel") : agentModelDisplayLabel(agentId, item.label),
		...(supportedEfforts ? { efforts: item.efforts ? item.efforts.filter((value) => supportedEfforts.includes(value)) : [...supportedEfforts] } : {}),
		...(!followCatalogDefaults ? { isDefault: false, defaultEffort: undefined, requiresVersion: undefined, unavailableReason: undefined } : {}),
	}));
	if (supportedEfforts && isConcreteModelID(model) && !models.some((item) => item.id === model)) {
		models.push({ id: model, label: model, efforts: [...supportedEfforts] });
	} else if (followCatalogDefaults && catalog) {
		// A pinned model the list lacks stays a row, noted, rather than
		// a bare id with nothing to re-pick (#5679). The saved pin stays too until
		// its replacement is saved, so a failed save can still return to it.
		for (const pin of [savedModel, model]) {
			if (!isConcreteModelID(pin) || models.some((item) => item.id === pin)) continue;
			const pinned = { id: pin, label: pin, note: t("settings.models.pinnedNotListed", { agent: agentLabel(agentId) }) };
			models.push(pinned);
		}
	}
	const catalogDefault = followCatalogDefaults ? undefined : catalog?.models?.find((item) => item.isDefault && isConcreteModelID(item.id));
	const unsetLabel = emptyLabel ?? (catalogDefault ? agentModelDisplayLabel(agentId, catalogDefault.label) : undefined);
	const customModelEntry = catalog?.customModelEntry ?? (catalog?.allowCustom || allowCustomFallback ? "direct" : "none");
	const refreshCatalog = async () => {
		const refreshed = await refreshAgentModels(agentId, projectId, hostId);
		queryClient.setQueryData(agentModelsQueryKey(agentId, projectId, hostId), refreshed);
	};
	const selectCatalogModel = (value: string) => {
		onModelChange(value);
		if (!independentMode) onModeChange("");
	};
	const selectCustomModel = (value: string) => {
		onModelChange(value);
		if (!independentMode) onModeChange("");
	};
	const pinDefaults = pinCatalogDefaults && followCatalogDefaults;
	const pinned = pinDefaults && (isConcreteModelID(model) || effort !== "");
	const followAgentDefault = () => {
		onModelChange("");
		onEffortChange("");
		if (!independentMode) onModeChange("");
	};
	// No wrapper: the pickers and the effort warning join the caller's row, so the
	// warning takes its own line there instead of widening the model's column.
	return (
		<>
			<AgentModelCombobox
				hostId={hostId}
				aria-label={label}
				value={model}
				models={models}
				emptyLabel={unsetLabel}
				allowCustom={catalog?.allowCustom}
				customModelEntry={customModelEntry}
				agentLabel={agentId}
				agentId={agentId}
				onRefresh={refreshCatalog}
				refreshing={catalog?.refreshState === "queued" || catalog?.refreshState === "refreshing"}
				refreshError={catalog?.refreshError}
				retryAt={catalog?.retryAt}
				disabled={catalogFetching || agentId === ""}
				onChange={selectCatalogModel}
				onCustom={selectCustomModel}
				preserveDefaultSelection={pinDefaults}
				onUseDefault={pinned ? followAgentDefault : undefined}
				useDefaultLabel={pinDefaults ? t("settings.models.useAgentModel") : undefined}
				triggerClassName={cn(MENU_TRIGGER_CHROME, "w-fit")}
				compact
				recentScope={agentId}
				menuAlign="start"
				effortPlacement="chip"
				warningClassName={warningClassName}
				tuning={{
					effort,
					effortsWithoutModel: supportedEfforts,
					onEffortChange,
					onValidityChange,
					roleLabel: t(`settings.models.${role}Role`),
				}}
			/>
			{warning && <p className={cn("px-1 text-xs leading-row text-warning", warningClassName)}>{warning}</p>}
		</>
	);
}

export function ProjectAutoReviewToggle({ checked, onCheckedChange, description }: { checked: boolean; onCheckedChange: (checked: boolean) => void; description?: string }) {
	const { t } = useTranslation();
	return <ProjectToggleRow id="project-auto-review" label={t("settings.project.autoReviewToggle")} description={description ?? t("settings.project.autoReviewDescription")} checked={checked} onCheckedChange={onCheckedChange} />;
}

export function ProjectWorkersRequestReviewToggle({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
	const { t } = useTranslation();
	return <ProjectToggleRow id="project-workers-request-review" label={t("settings.project.workersRequestReviewToggle")} description={t("settings.project.workersRequestReviewDescription")} checked={checked} onCheckedChange={onCheckedChange} />;
}

/** Where this project's sessions start: the default browser profile or a temporary browser. */
export function ProjectBrowserStartSelect({ temporary, onChange }: { temporary: boolean; onChange: (temporary: boolean) => void }) {
	const { t } = useTranslation();
	const label = t("settings.project.browserStartLabel");
	return (
		<SettingsRow label={label} description={t("settings.project.browserStartDescription")}>
			<SettingsOptionMenu
				aria-label={label}
				value={temporary ? "temporary" : "default"}
				options={[
					{ value: "default", label: t("settings.project.browserStartDefault") },
					{ value: "temporary", label: t("settings.project.browserStartTemporary") },
				]}
				onChange={(value) => onChange(value === "temporary")}
			/>
		</SettingsRow>
	);
}

export function ProjectCoAuthorCommitsToggle({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
	const { t } = useTranslation();
	return <ProjectToggleRow id="project-co-author-commits" label={t("settings.project.coAuthorCommitsToggle")} description={t("settings.project.coAuthorCommitsDescription")} checked={checked} onCheckedChange={onCheckedChange} />;
}

/** The Orchestrator attribution beta's per-project switches. Both are on by default. */
export function ProjectAttributionToggles({ commitTrailer, prFooter, onChange }: { commitTrailer: boolean; prFooter: boolean; onChange: (values: { attributionCommitTrailer?: boolean; attributionPRFooter?: boolean }) => void }) {
	const { t } = useTranslation();
	return <>
		<ProjectToggleRow id="project-attribution-commit-trailer" label={t("settings.project.attributionCommitTrailer")} description={t("settings.project.attributionCommitTrailerDescription")} checked={commitTrailer} onCheckedChange={(attributionCommitTrailer) => onChange({ attributionCommitTrailer })} />
		<ProjectToggleRow id="project-attribution-pr-footer" label={t("settings.project.attributionPRFooter")} description={t("settings.project.attributionPRFooterDescription")} checked={prFooter} onCheckedChange={(attributionPRFooter) => onChange({ attributionPRFooter })} />
	</>;
}

function ProjectToggleRow({ id, label, description, checked, onCheckedChange }: { id: string; label: string; description: string; checked: boolean; onCheckedChange: (checked: boolean) => void }) {
	return (
		<SettingsRow label={label} description={description}>
			<Switch
				aria-label={label}
				checked={checked}
				id={id}
				onCheckedChange={onCheckedChange}
			/>
		</SettingsRow>
	);
}
