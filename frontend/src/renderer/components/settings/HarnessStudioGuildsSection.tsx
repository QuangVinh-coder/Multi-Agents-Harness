import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { BookOpen, ShieldCheck } from "@/components/app-icons";
import {
	HARNESS_VERIFICATION_PROFILES,
	projectHarnessCommandsQueryKey,
	STUDIO_GUILD_CATALOG,
	useHarnessExperienceMemories,
	useHarnessProjectPolicy,
	useHarnessStudioGuilds,
	useUpdateHarnessProjectPolicy,
	useUpsertHarnessStudioGuild,
	type HarnessRoleScopeType,
	type HarnessStudioGuild,
	type HarnessVerificationProfile,
	type HarnessWorkspaceMode,
} from "../../lib/harness-grant-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { HarnessExperienceMemoryDrawer } from "./HarnessExperienceMemoryDrawer";
import { hasConfiguredRoutingFields, RoutingEntryRow } from "./HarnessRoutingEntryRow";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";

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

export function HarnessStudioPolicySection({
	projectId,
	projectName,
	scopeType,
	projects,
	onSelectProject,
}: {
	projectId: string;
	projectName: string;
	scopeType?: HarnessRoleScopeType;
	projects?: ReadonlyArray<{ id: string; name: string }>;
	onSelectProject?: (projectId: string) => void;
}) {
	const queryClient = useQueryClient();
	const policyQuery = useHarnessProjectPolicy(projectId, Boolean(projectId));
	const updatePolicy = useUpdateHarnessProjectPolicy(projectId);
	const memoriesQuery = useHarnessExperienceMemories({
		projectId,
		enabled: Boolean(projectId),
	});
	const [drawerOpen, setDrawerOpen] = useState(false);

	const policy = policyQuery.data;
	const isZeroTouch = policy?.autonomyMode === "ZERO_TOUCH_DEV_LEASE";
	const workspaceMode: HarnessWorkspaceMode = policy?.workspaceMode ?? "WORKTREE";
	const verificationProfile: HarnessVerificationProfile = policy?.verificationProfile ?? "generic";
	const protectedBranches = policy?.protectedBranches?.length
		? policy.protectedBranches
		: ["main", "master"];
	const policyLoadError =
		policyQuery.error instanceof Error ? policyQuery.error.message : null;
	const busy = policyQuery.isLoading || policyQuery.isError || updatePolicy.isPending;

	const policyError =
		policyLoadError ?? (updatePolicy.error instanceof Error ? updatePolicy.error.message : null);

	const handleToggleZeroTouch = (checked: boolean) => {
		updatePolicy.mutate({
			projectId,
			autonomyMode: checked ? "ZERO_TOUCH_DEV_LEASE" : "MANUAL_GRANTS",
			workspaceMode: checked ? "IN_PLACE_BRANCH_LEASE" : workspaceMode,
			verificationProfile,
			protectedBranches,
		});
	};

	const handleWorkspaceModeChange = (nextWorkspaceMode: string) => {
		updatePolicy.mutate({
			projectId,
			autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
			workspaceMode: nextWorkspaceMode as HarnessWorkspaceMode,
			verificationProfile,
			protectedBranches,
		});
	};

	const handleVerificationProfileChange = (nextProfile: string) => {
		updatePolicy.mutate(
			{
				projectId,
				autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
				workspaceMode,
				verificationProfile: nextProfile as HarnessVerificationProfile,
				protectedBranches,
			},
			{
				onSuccess: () => {
					void queryClient.invalidateQueries({
						queryKey: projectHarnessCommandsQueryKey(projectId),
					});
				},
			},
		);
	};

	const totalMemories = memoriesQuery.data?.length ?? 0;
	const promotedCount = (memoriesQuery.data ?? []).filter(
		(item) => item.status.toUpperCase() === "PROMOTED",
	).length;

	return (
		<>
			<SettingsSection
				title="Chính sách Studio & Tự hành (Studio Policy)"
				sectionId="studioProjectPolicy"
				grouped
				description={`Áp dụng cho dự án ${projectName || projectId}: cấu hình quyền tự hành nhánh dev, hồ sơ kiểm chứng và sổ tay kinh nghiệm.`}
			>
				{scopeType === "APP" && projects && projects.length > 0 && onSelectProject ? (
					<SettingsRow
						label="Dự án áp dụng"
						description="Chính sách Studio được cấu hình riêng theo từng dự án."
					>
						<SettingsOptionMenu
							aria-label="Dự án áp dụng Studio Policy"
							placeholder="Chọn dự án"
							value={projectId}
							options={projects.map((project) => ({ value: project.id, label: project.name }))}
							onChange={onSelectProject}
						/>
					</SettingsRow>
				) : null}
				<SettingsRow
					label="Zero-Touch Autonomy Lease (nhánh dev)"
					description={
						isZeroTouch ? (
							<span
								className="inline-flex flex-wrap items-center gap-1.5 text-emerald-800 dark:text-emerald-300"
								data-testid="studio-autonomy-mode-summary"
							>
								<ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
								<span>
									Đang bật <code className="font-mono">ZERO_TOUCH_DEV_LEASE</code> +{" "}
									<code className="font-mono">{workspaceMode}</code> (khóa nhánh{" "}
									<code className="font-mono">{protectedBranches.join(", ")}</code>).
								</span>
							</span>
						) : (
							<span data-testid="studio-autonomy-mode-summary">
								Chế độ <code className="font-mono">MANUAL_GRANTS</code> (Owner duyệt Grant trước khi
								chạy; nhánh bảo vệ:{" "}
								<code className="font-mono">{protectedBranches.join(", ")}</code>).
							</span>
						)
					}
				>
					<div className="flex flex-wrap items-center justify-end gap-2">
						<SettingsOptionMenu
							aria-label="Chế độ Workspace Studio"
							value={workspaceMode}
							disabled={busy}
							options={[
								{ value: "WORKTREE", label: "Worktree cô lập (WORKTREE)" },
								{
									value: "IN_PLACE_BRANCH_LEASE",
									label: "Trực tiếp nhánh dev (IN_PLACE_BRANCH_LEASE)",
								},
							]}
							onChange={handleWorkspaceModeChange}
						/>
						<Switch
							aria-label="Zero-Touch Autonomy Lease (nhánh dev)"
							data-testid="studio-zero-touch-switch"
							checked={isZeroTouch}
							disabled={busy}
							onCheckedChange={handleToggleZeroTouch}
						/>
					</div>
				</SettingsRow>

				<SettingsRow
					label="Verification Profile"
					description="Hồ sơ kiểm chứng thực tế cho watchdog, anti-mock gate và bộ đuôi tệp bắt buộc kiểm tra engine thật."
				>
					<SettingsOptionMenu
						aria-label="Verification Profile"
						value={verificationProfile}
						disabled={busy}
						options={HARNESS_VERIFICATION_PROFILES.map((item) => ({
							value: item.value,
							label: item.label,
						}))}
						onChange={handleVerificationProfileChange}
					/>
				</SettingsRow>

				<SettingsRow
					label="Experience Memory (Sổ tay Kinh nghiệm)"
					description={
						promotedCount > 0
							? `${totalMemories} bài học đã ghi nhận (${promotedCount} đã nâng cấp thành cổng kiểm tự động).`
							: `${totalMemories} bài học phòng vệ theo 12 phòng ban Studio.`
					}
				>
					<Button
						type="button"
						size="sm"
						variant="secondary"
						data-testid="studio-experience-drawer-trigger"
						onClick={() => setDrawerOpen(true)}
					>
						<BookOpen className="size-3.5" aria-hidden="true" />
						<span>Sổ tay Kinh nghiệm ({totalMemories})</span>
					</Button>
				</SettingsRow>

				{policyError ? (
					<div className="settings-content-row">
						<p className="text-xs text-error" data-testid="studio-policy-error" role="alert">
							{policyError}
						</p>
					</div>
				) : null}
			</SettingsSection>

			{drawerOpen ? (
				<HarnessExperienceMemoryDrawer
					projectId={projectId}
					projectName={projectName}
					open={drawerOpen}
					onOpenChange={setDrawerOpen}
				/>
			) : null}
		</>
	);
}
