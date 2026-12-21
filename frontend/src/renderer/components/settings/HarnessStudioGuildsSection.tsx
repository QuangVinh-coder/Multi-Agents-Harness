import { useEffect, useMemo, useState } from "react";
import {
	STUDIO_GUILD_CATALOG,
	useHarnessStudioGuilds,
	useUpsertHarnessStudioGuild,
	type HarnessRoleScopeType,
	type HarnessStudioGuild,
} from "../../lib/harness-grant-api";
import { Input } from "../ui/input";
import { hasConfiguredRoutingFields, RoutingEntryRow } from "./HarnessRoutingEntryRow";
import { type SettingsOption } from "./SettingsOptionMenu";
import { SettingsSection } from "./SettingsSection";

export { HarnessStudioPolicySection } from "./HarnessStudioPolicySection";

const APP_SCOPE_ID = "default";

export function HarnessStudioGuildsSection({
	scopeType,
	scopeId,
	scopeReady,
	allProviderOptions,
	qaProviderOptions,
	disabledModelsByProvider,
}: {
	scopeType: HarnessRoleScopeType;
	scopeId: string;
	scopeReady: boolean;
	allProviderOptions: SettingsOption<string>[];
	qaProviderOptions: SettingsOption<string>[];
	disabledModelsByProvider: Record<string, { disabledModels?: string[] } | undefined>;
}) {
	const [guildDrafts, setGuildDrafts] = useState<Record<string, HarnessStudioGuild>>({});
	const [guildSearch, setGuildSearch] = useState("");

	const studioGuilds = useHarnessStudioGuilds({
		scopeType,
		scopeId: scopeReady ? scopeId : undefined,
		enabled: scopeReady,
	});
	const appStudioGuilds = useHarnessStudioGuilds({
		scopeType: "APP",
		scopeId: APP_SCOPE_ID,
		enabled: scopeType === "PROJECT",
	});
	const upsertStudioGuild = useUpsertHarnessStudioGuild();

	useEffect(() => {
		if (!studioGuilds.isFetching && studioGuilds.data) {
			setGuildDrafts({});
		}
	}, [studioGuilds.data, studioGuilds.isFetching]);

	const guildConfigById = useMemo(() => {
		const map = new Map<string, HarnessStudioGuild>();
		for (const guild of studioGuilds.data ?? []) {
			map.set(guild.guildId, guild);
		}
		for (const draft of Object.values(guildDrafts)) {
			if (draft.scopeType === scopeType && draft.scopeId === scopeId) {
				map.set(draft.guildId, draft);
			}
		}
		return map;
	}, [guildDrafts, scopeId, scopeType, studioGuilds.data]);

	const appGuildConfigById = useMemo(() => {
		const map = new Map<string, HarnessStudioGuild>();
		for (const guild of appStudioGuilds.data ?? []) {
			map.set(guild.guildId, guild);
		}
		return map;
	}, [appStudioGuilds.data]);

	const visibleStudioGuilds = useMemo(() => {
		const query = guildSearch.trim().toLowerCase();
		if (!query) return STUDIO_GUILD_CATALOG;
		return STUDIO_GUILD_CATALOG.filter(
			(guild) =>
				guild.code.includes(query) ||
				guild.id.toLowerCase().includes(query) ||
				guild.label.toLowerCase().includes(query),
		);
	}, [guildSearch]);

	const guildRowsLoading =
		studioGuilds.isLoading || (scopeType === "PROJECT" && appStudioGuilds.isLoading);
	const guildErrorMessage =
		(upsertStudioGuild.error instanceof Error ? upsertStudioGuild.error.message : undefined) ??
		(studioGuilds.error instanceof Error ? studioGuilds.error.message : undefined) ??
		(scopeType === "PROJECT" && appStudioGuilds.error instanceof Error
			? appStudioGuilds.error.message
			: undefined);

	return (
		<SettingsSection
			title="12 Phòng ban Studio (Guilds 01–12)"
			sectionId="studioGuilds"
			grouped
			description="Định tuyến model chuyên môn và chuỗi dự phòng (fallbacks) cho 12 phòng ban sản xuất Studio."
			toolbar={
				<div className="px-(--settings-row-inset) pb-2">
					<Input
						aria-label="Tìm kiếm phòng ban Studio"
						data-testid="studio-guild-search"
						className="h-8 w-80 max-w-full text-xs"
						placeholder="Tìm phòng ban (01..12, 3D, VFX, Audio, QA)"
						value={guildSearch}
						onChange={(event) => setGuildSearch(event.target.value)}
					/>
				</div>
			}
		>
			{visibleStudioGuilds.map((guild) => {
				const baseOptions = guild.readOnlyOnly ? qaProviderOptions : allProviderOptions;
				const rawGuild = guildConfigById.get(guild.id);
				const ownGuild =
					scopeType === "PROJECT"
						? rawGuild?.scopeType === "PROJECT"
							? rawGuild
							: undefined
						: rawGuild;
				const hasOwn = hasConfiguredRoutingFields(ownGuild);
				const inheritedGuild =
					scopeType === "PROJECT"
						? (appGuildConfigById.get(guild.id) ??
							(rawGuild?.scopeType === "APP" ? rawGuild : undefined))
						: undefined;
				const isInherited =
					scopeType === "PROJECT" && !hasOwn && hasConfiguredRoutingFields(inheritedGuild);
				const effectiveGuild = hasOwn ? ownGuild : isInherited ? inheritedGuild : ownGuild;
				const providerOptions =
					!guild.readOnlyOnly &&
					effectiveGuild?.provider &&
					!baseOptions.some((option) => option.value === effectiveGuild.provider)
						? [{ value: effectiveGuild.provider, label: effectiveGuild.provider }, ...baseOptions]
						: baseOptions;
				const guildRowLabel = `${guild.code} ${guild.label}`;

				return (
					<RoutingEntryRow
						key={guild.id}
						entryKey={guild.id}
						badgeCode={guild.code}
						label={guildRowLabel}
						subLabel={guild.id}
						description={
							guild.readOnlyOnly ? "Chỉ cho phép adapter hỗ trợ chế độ chỉ đọc." : undefined
						}
						readOnlyOnly={guild.readOnlyOnly}
						inherited={isInherited}
						inheritedTestId={`studio-guild-inherited-${guild.id}`}
						scopeId={scopeId}
						config={effectiveGuild}
						providerOptions={providerOptions}
						disabledModelsByProvider={disabledModelsByProvider}
						disabled={!scopeReady || guildRowsLoading}
						onSave={(next) => {
							if (!scopeReady) return;
							const draftKey = `${scopeType}:${scopeId}:${guild.id}`;
							const securitySource = ownGuild ?? effectiveGuild ?? rawGuild;
							const nextGuild: HarnessStudioGuild = {
								scopeType,
								scopeId,
								guildId: guild.id,
								departmentNo: guild.departmentNo,
								displayName: effectiveGuild?.displayName || guild.label,
								...(securitySource?.allowedWriteGlobs !== undefined
									? { allowedWriteGlobs: securitySource.allowedWriteGlobs }
									: {}),
								...(securitySource?.allowedMcpServers !== undefined
									? { allowedMcpServers: securitySource.allowedMcpServers }
									: {}),
								...(securitySource?.requiredEvidenceKinds !== undefined
									? { requiredEvidenceKinds: securitySource.requiredEvidenceKinds }
									: {}),
								...(securitySource?.defaultMutexKeys !== undefined
									? { defaultMutexKeys: securitySource.defaultMutexKeys }
									: {}),
								...(securitySource?.antiMockRules !== undefined
									? { antiMockRules: securitySource.antiMockRules }
									: {}),
								provider: next.provider,
								model: next.model,
								effort: next.effort,
								...(next.fallbacks !== undefined ? { fallbacks: next.fallbacks } : {}),
							};
							setGuildDrafts((prev) => ({ ...prev, [draftKey]: nextGuild }));
							upsertStudioGuild.mutate(nextGuild, {
								onError: () => {
									setGuildDrafts((prev) => {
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

			{guildErrorMessage ? (
				<div className="settings-content-row">
					<p className="text-xs text-error" role="alert">
						{guildErrorMessage}
					</p>
				</div>
			) : null}
		</SettingsSection>
	);
}
