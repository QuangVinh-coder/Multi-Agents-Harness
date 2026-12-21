import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Plus, Trash2 } from "@/components/app-icons";
import { agentModelsQueryOptions } from "../../hooks/useAgentModelsQuery";
import { isConcreteModelID, modelChoiceLabel } from "../../lib/agent-model-choices";
import {
	normalizeHarnessRoleFallback,
	type HarnessRoleFallback,
} from "../../lib/harness-grant-api";
import { Button } from "../ui/button";
import { EffortPicker } from "./EffortPicker";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";

/** Matches backend/internal/adapters/reviewer/registry_test.go (GuaranteesReadOnly). */
export const QA_READ_ONLY_PROVIDERS = new Set(["agy", "codex", "claude-code"]);

export function hasConfiguredRoutingFields(config?: {
	provider?: string;
	model?: string;
	effort?: string;
	fallbacks?: HarnessRoleFallback[];
}): boolean {
	return Boolean(
		config &&
			(config.provider?.trim() ||
				config.model?.trim() ||
				config.effort?.trim() ||
				(config.fallbacks && config.fallbacks.length > 0)),
	);
}

function FallbackPickerRow({
	parentLabel,
	index,
	entry,
	scopeId,
	providerOptions,
	disabledModelsByProvider,
	disabled,
	onChange,
	onRemove,
}: {
	parentLabel: string;
	index: number;
	entry: HarnessRoleFallback;
	scopeId: string;
	providerOptions: SettingsOption<string>[];
	disabledModelsByProvider: Record<string, { disabledModels?: string[] } | undefined>;
	disabled?: boolean;
	onChange: (next: HarnessRoleFallback) => void;
	onRemove: () => void;
}) {
	const normalizedEntry = useMemo(() => normalizeHarnessRoleFallback(entry), [entry]);
	const provider = normalizedEntry.provider;
	const model = normalizedEntry.model;
	const effort = normalizedEntry.effort ?? "";

	const effectiveProviderOptions = useMemo(() => {
		if (provider && !providerOptions.some((option) => option.value === provider)) {
			return [{ value: provider, label: provider }, ...providerOptions];
		}
		return providerOptions;
	}, [provider, providerOptions]);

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

	const slotPrefix = `${parentLabel} Dự phòng ${index + 1}`;

	return (
		<div
			className="flex flex-wrap items-center justify-end gap-1.5"
			data-testid={`fallback-row-${index}`}
		>
			<span className="font-mono text-[11px] text-settings-muted tabular-nums">#{index + 1}</span>
			<SettingsOptionMenu
				aria-label={`${slotPrefix} Provider`}
				placeholder="Provider dự phòng"
				value={provider}
				options={effectiveProviderOptions}
				disabled={disabled}
				onChange={(nextProvider) => onChange({ provider: nextProvider, model: "", effort: "" })}
			/>
			<SettingsOptionMenu
				aria-label={`${slotPrefix} Model`}
				placeholder={provider ? "Chọn model" : "Model"}
				value={model}
				options={modelOptions}
				searchable
				emptyLabel={provider ? "Chưa có model" : "Chọn provider trước"}
				disabled={disabled || !provider}
				onChange={(nextModel) => {
					const nextModelObj = availableModels.find((item) => item.id === nextModel);
					const supportsCurrentEffort = Boolean(effort && nextModelObj?.efforts?.includes(effort));
					onChange({
						provider,
						model: nextModel,
						...(supportsCurrentEffort ? { effort } : {}),
					});
				}}
			/>
			<EffortPicker
				label={`${slotPrefix} Effort`}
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
				disabled={disabled || !provider || (!model && effortChoices.length === 0)}
				onChange={(nextEffort) =>
					onChange({
						provider,
						model,
						...(nextEffort ? { effort: nextEffort } : {}),
					})
				}
			/>
			<Button
				type="button"
				size="icon-xs"
				variant="destructive-ghost"
				aria-label={`Xóa dự phòng ${index + 1} của ${parentLabel}`}
				disabled={disabled}
				onClick={onRemove}
			>
				<Trash2 className="size-3.5" aria-hidden="true" />
			</Button>
		</div>
	);
}

export function RoutingEntryRow({
	entryKey,
	label,
	badgeCode,
	subLabel,
	description,
	readOnlyOnly,
	inherited,
	inheritedTestId,
	scopeId,
	config,
	providerOptions,
	disabledModelsByProvider,
	disabled,
	onSave,
}: {
	entryKey: string;
	label: string;
	badgeCode?: string;
	subLabel?: string;
	description?: string;
	readOnlyOnly?: boolean;
	inherited?: boolean;
	inheritedTestId: string;
	scopeId: string;
	config?: {
		provider?: string;
		model?: string;
		effort?: string;
		fallbacks?: HarnessRoleFallback[];
	};
	providerOptions: SettingsOption<string>[];
	disabledModelsByProvider: Record<string, { disabledModels?: string[] } | undefined>;
	disabled?: boolean;
	onSave: (next: {
		provider: string;
		model: string;
		effort: string;
		fallbacks?: HarnessRoleFallback[];
	}) => void;
}) {
	const provider = config?.provider ?? "";
	const model = config?.model ?? "";
	const effort = config?.effort ?? "";
	const fallbacks = useMemo(
		() => (config?.fallbacks ?? []).map((item) => normalizeHarnessRoleFallback(item)),
		[config?.fallbacks],
	);
	const [fallbacksOpen, setFallbacksOpen] = useState(false);
	const nonReadOnlySaved = Boolean(
		readOnlyOnly && provider && !QA_READ_ONLY_PROVIDERS.has(provider),
	);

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

	const preserveFallbacks = (nextPrimary: { provider: string; model: string; effort: string }) => ({
		...nextPrimary,
		...(fallbacks.length > 0 ? { fallbacks } : {}),
	});

	const rowDescription = nonReadOnlySaved ? (
		<span className="text-error" role="alert">
			Provider hiện tại ({provider}) không hỗ trợ chế độ chỉ đọc cho QA. Hãy chọn lại provider hợp
			lệ.
		</span>
	) : (
		<>
			{subLabel ? <span className="font-mono text-[11px]">{subLabel}</span> : null}
			{subLabel && (description || inherited) ? " · " : null}
			{description ? <span>{description}</span> : null}
			{description && inherited ? " · " : null}
			{inherited ? <span data-testid={inheritedTestId}>Kế thừa từ Toàn app</span> : null}
		</>
	);

	const hasDescriptionContent = Boolean(nonReadOnlySaved || subLabel || description || inherited);
	const showFallbacksPanel = fallbacksOpen || fallbacks.length > 0;

	const headerLabel = badgeCode ? (
		<span className="inline-flex items-center gap-2">
			<span className="inline-flex h-5 min-w-6 items-center justify-center rounded bg-surface px-1.5 font-mono text-[11px] font-medium text-foreground tabular-nums">
				{badgeCode}
			</span>
			<span>{label}</span>
		</span>
	) : (
		label
	);

	return (
		<SettingsRow
			label={headerLabel}
			description={hasDescriptionContent ? rowDescription : undefined}
		>
			<div className="flex flex-col items-end gap-1.5" data-testid={`routing-row-${entryKey}`}>
				<div className="flex flex-wrap items-center justify-end gap-1.5">
					<SettingsOptionMenu
						aria-label={`${label} Provider`}
						placeholder="Chọn provider"
						value={nonReadOnlySaved ? "" : provider}
						options={
							provider
								? [{ value: "", label: "Mặc định (kế thừa)" }, ...providerOptions]
								: providerOptions
						}
						disabled={disabled}
						onChange={(nextProvider) =>
							onSave(
								nextProvider
									? preserveFallbacks({ provider: nextProvider, model: "", effort: "" })
									: { provider: "", model: "", effort: "", fallbacks: [] },
							)
						}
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
							onSave(
								preserveFallbacks({
									provider,
									model: nextModel,
									effort: supportsCurrentEffort ? effort : "",
								}),
							);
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
						onChange={(nextEffort) =>
							onSave(preserveFallbacks({ provider, model, effort: nextEffort }))
						}
					/>
					<Button
						type="button"
						size="xs"
						variant="quiet"
						aria-label={`Thêm dự phòng cho ${label}`}
						disabled={disabled}
						onClick={() => {
							setFallbacksOpen(true);
							const defaultFallbackProvider = providerOptions[0]?.value ?? "";
							onSave({
								provider,
								model,
								effort,
								fallbacks: [...fallbacks, { provider: defaultFallbackProvider, model: "" }],
							});
						}}
					>
						<Plus className="size-3" aria-hidden="true" />
						<span>{fallbacks.length > 0 ? `Dự phòng (${fallbacks.length})` : "Dự phòng"}</span>
					</Button>
				</div>

				{showFallbacksPanel && fallbacks.length > 0 ? (
					<div
						className="flex flex-col items-end gap-1 border-t border-(--color-border-settings-input) pt-1.5"
						data-testid={`routing-fallbacks-${entryKey}`}
					>
						{fallbacks.map((fb, idx) => (
							<FallbackPickerRow
								key={`${entryKey}-fb-${idx}`}
								parentLabel={label}
								index={idx}
								entry={fb}
								scopeId={scopeId}
								providerOptions={providerOptions}
								disabledModelsByProvider={disabledModelsByProvider}
								disabled={disabled}
								onChange={(updatedFb) => {
									const nextFallbacks = fallbacks.map((item, i) => (i === idx ? updatedFb : item));
									onSave({
										provider,
										model,
										effort,
										fallbacks: nextFallbacks,
									});
								}}
								onRemove={() => {
									const nextFallbacks = fallbacks.filter((_, i) => i !== idx);
									if (nextFallbacks.length === 0) setFallbacksOpen(false);
									onSave({
										provider,
										model,
										effort,
										fallbacks: nextFallbacks,
									});
								}}
							/>
						))}
					</div>
				) : null}
			</div>
		</SettingsRow>
	);
}
