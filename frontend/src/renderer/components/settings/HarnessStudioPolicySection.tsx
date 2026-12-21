import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { BookOpen, ShieldCheck } from "@/components/app-icons";
import {
	HARNESS_VERIFICATION_PROFILES,
	harnessProjectPacksQueryKey,
	projectHarnessCommandsQueryKey,
	useHarnessExperienceMemories,
	useHarnessProjectPolicy,
	useProjectHarnessPacks,
	useUpdateHarnessProjectPolicy,
	type HarnessRoleScopeType,
	type HarnessSliceEnforcement,
	type HarnessVerificationProfile,
	type HarnessWorkspaceMode,
} from "../../lib/harness-grant-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { HarnessExperienceMemoryDrawer } from "./HarnessExperienceMemoryDrawer";
import { SettingsOptionMenu } from "./SettingsOptionMenu";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";

function parseGlobsInput(raw: string): string[] {
	return raw
		.split(/[\r\n,]+/)
		.map((s) => s.trim())
		.filter(Boolean);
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
	const packsQuery = useProjectHarnessPacks(projectId, Boolean(projectId));
	const updatePolicy = useUpdateHarnessProjectPolicy(projectId);
	const memoriesQuery = useHarnessExperienceMemories({
		projectId,
		enabled: Boolean(projectId),
	});
	const [drawerOpen, setDrawerOpen] = useState(false);

	const policy = policyQuery.data;
	const [globsInput, setGlobsInput] = useState("");
	const [holdoutDir, setHoldoutDir] = useState("");
	const [holdoutCmd, setHoldoutCmd] = useState("");
	const [maxFilesInput, setMaxFilesInput] = useState("0");
	const [maxDiffLinesInput, setMaxDiffLinesInput] = useState("0");
	const [v2Saved, setV2Saved] = useState(false);

	useEffect(() => {
		if (!policy) return;
		setGlobsInput((policy.protectedVerificationGlobs ?? []).join("\n"));
		setHoldoutDir(policy.holdoutVerificationDir ?? "");
		setHoldoutCmd(policy.holdoutVerificationCmd ?? "");
		setMaxFilesInput(String(policy.maxFilesPerNode ?? 0));
		setMaxDiffLinesInput(String(policy.maxDiffLines ?? 0));
	}, [
		policy?.projectId,
		policy?.updatedAt,
		policy?.holdoutVerificationDir,
		policy?.holdoutVerificationCmd,
		policy?.maxFilesPerNode,
		policy?.maxDiffLines,
	]);

	const isZeroTouch = policy?.autonomyMode === "ZERO_TOUCH_DEV_LEASE";
	const workspaceMode: HarnessWorkspaceMode = policy?.workspaceMode ?? "WORKTREE";
	const verificationProfile: HarnessVerificationProfile = policy?.verificationProfile ?? "generic";
	const protectedBranches = policy?.protectedBranches?.length
		? policy.protectedBranches
		: ["main", "master"];
	const activePackId = policy?.packId ?? "";
	const sliceEnforcement: HarnessSliceEnforcement = policy?.sliceEnforcement ?? "warn";
	const policyLoadError =
		policyQuery.error instanceof Error ? policyQuery.error.message : null;
	const busy = policyQuery.isLoading || policyQuery.isError || updatePolicy.isPending;
	const policyError =
		policyLoadError ?? (updatePolicy.error instanceof Error ? updatePolicy.error.message : null);

	const packOptions = useMemo(() => {
		const detected = packsQuery.data?.detectedPackId;
		const list = packsQuery.data?.packs ?? [];
		return [
			{
				value: "",
				label: detected ? `Tự động phát hiện (${detected})` : "Tự động phát hiện",
			},
			...list.map((pack) => ({
				value: pack.id,
				label: `${pack.displayName} (${pack.id})`,
			})),
		];
	}, [packsQuery.data]);

	const invalidateRelated = () => {
		void queryClient.invalidateQueries({ queryKey: projectHarnessCommandsQueryKey(projectId) });
		void queryClient.invalidateQueries({ queryKey: harnessProjectPacksQueryKey(projectId) });
	};

	const handleToggleZeroTouch = (checked: boolean) => {
		setV2Saved(false);
		updatePolicy.mutate({
			projectId,
			autonomyMode: checked ? "ZERO_TOUCH_DEV_LEASE" : "MANUAL_GRANTS",
			workspaceMode: checked ? "IN_PLACE_BRANCH_LEASE" : workspaceMode,
			verificationProfile,
			protectedBranches,
		});
	};

	const handleWorkspaceModeChange = (nextWorkspaceMode: string) => {
		setV2Saved(false);
		updatePolicy.mutate({
			projectId,
			autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
			workspaceMode: nextWorkspaceMode as HarnessWorkspaceMode,
			verificationProfile,
			protectedBranches,
		});
	};

	const handleVerificationProfileChange = (nextProfile: string) => {
		setV2Saved(false);
		updatePolicy.mutate(
			{
				projectId,
				autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
				workspaceMode,
				verificationProfile: nextProfile as HarnessVerificationProfile,
				protectedBranches,
			},
			{ onSuccess: invalidateRelated },
		);
	};

	const handlePackChange = (nextPackId: string) => {
		setV2Saved(false);
		updatePolicy.mutate(
			{
				projectId,
				autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
				workspaceMode,
				verificationProfile,
				protectedBranches,
				packId: nextPackId,
			},
			{ onSuccess: invalidateRelated },
		);
	};

	const handleSliceEnforcementChange = (nextMode: string) => {
		setV2Saved(false);
		updatePolicy.mutate({
			projectId,
			autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
			workspaceMode,
			verificationProfile,
			protectedBranches,
			sliceEnforcement: nextMode as HarnessSliceEnforcement,
		});
	};

	const handleSaveV2Guardrails = () => {
		setV2Saved(false);
		const parsedMaxFiles = Math.max(0, Math.floor(Number(maxFilesInput) || 0));
		const parsedMaxLines = Math.max(0, Math.floor(Number(maxDiffLinesInput) || 0));
		updatePolicy.mutate(
			{
				projectId,
				autonomyMode: policy?.autonomyMode ?? "MANUAL_GRANTS",
				workspaceMode,
				verificationProfile,
				protectedBranches,
				...(activePackId ? { packId: activePackId } : {}),
				protectedVerificationGlobs: parseGlobsInput(globsInput),
				holdoutVerificationDir: holdoutDir.trim(),
				holdoutVerificationCmd: holdoutCmd.trim(),
				maxFilesPerNode: parsedMaxFiles,
				maxDiffLines: parsedMaxLines,
				sliceEnforcement,
			},
			{
				onSuccess: () => {
					setV2Saved(true);
					invalidateRelated();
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
				description={`Áp dụng cho dự án ${projectName || projectId}: quyền tự hành nhánh dev, Domain Pack, khóa tệp kiểm định, Holdout Suite và giới hạn lát cắt.`}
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
					label="Domain Pack (V2)"
					description="Chọn bộ quy tắc kiểm chứng & phòng ban khai báo bằng YAML (ghi đè từ .agents/packs/*.yaml)."
				>
					<SettingsOptionMenu
						aria-label="Domain Pack"
						value={activePackId}
						disabled={busy}
						options={packOptions}
						onChange={handlePackChange}
					/>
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
					label={
						<label htmlFor="studio-policy-protected-globs">
							Tệp kiểm định khóa cứng (protectedVerificationGlobs)
						</label>
					}
					description="Mỗi dòng hoặc dấu phẩy một glob cấm Executor chạm vào. .agents/packs/** và .harness/policy/** luôn khóa vĩnh viễn."
				>
					<textarea
						id="studio-policy-protected-globs"
						data-testid="studio-policy-protected-globs"
						rows={2}
						disabled={busy}
						placeholder="tests/e2e/**&#10;scripts/*verify*"
						value={globsInput}
						onChange={(e) => {
							setGlobsInput(e.target.value);
							setV2Saved(false);
						}}
						className="w-80 max-w-full rounded-(--radius-control) border border-border bg-background px-2 py-1.5 font-mono text-xs text-foreground"
					/>
				</SettingsRow>

				<SettingsRow
					label={
						<label htmlFor="studio-policy-holdout-dir">
							Thư mục Holdout ngoài repo (holdoutVerificationDir)
						</label>
					}
					description="Đường dẫn tuyệt đối nằm hoàn toàn ngoài thư mục dự án (Executor không thể đọc hay sửa)."
				>
					<Input
						id="studio-policy-holdout-dir"
						data-testid="studio-policy-holdout-dir"
						className="w-80 max-w-full font-mono text-xs"
						placeholder="vd: D:\\holdout-suites\\project"
						disabled={busy}
						value={holdoutDir}
						onChange={(e) => {
							setHoldoutDir(e.target.value);
							setV2Saved(false);
						}}
					/>
				</SettingsRow>

				<SettingsRow
					label={
						<label htmlFor="studio-policy-holdout-cmd">
							Lệnh Holdout Suite (holdoutVerificationCmd)
						</label>
					}
					description="Lệnh Go Daemon chạy trên thư mục Holdout và đóng dấu producer=harness_runner."
				>
					<Input
						id="studio-policy-holdout-cmd"
						data-testid="studio-policy-holdout-cmd"
						className="w-80 max-w-full font-mono text-xs"
						placeholder="vd: npm run verify:holdout"
						disabled={busy}
						value={holdoutCmd}
						onChange={(e) => {
							setHoldoutCmd(e.target.value);
							setV2Saved(false);
						}}
					/>
				</SettingsRow>

				<SettingsRow
					label="Giới hạn lát cắt mỗi node (Slice Limits)"
					description="Trần số tệp & số dòng diff cho mỗi node DAG (0 = dùng mặc định của Domain Pack)."
				>
					<div className="flex flex-wrap items-center justify-end gap-2">
						<label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
							<span>Max tệp</span>
							<Input
								type="number"
								min={0}
								aria-label="Số tệp tối đa mỗi node"
								data-testid="studio-policy-max-files"
								className="h-7 w-20 px-2 font-mono text-xs tabular-nums"
								disabled={busy}
								value={maxFilesInput}
								onChange={(e) => {
									setMaxFilesInput(e.target.value);
									setV2Saved(false);
								}}
							/>
						</label>
						<label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
							<span>Max dòng</span>
							<Input
								type="number"
								min={0}
								aria-label="Số dòng diff tối đa mỗi node"
								data-testid="studio-policy-max-diff-lines"
								className="h-7 w-24 px-2 font-mono text-xs tabular-nums"
								disabled={busy}
								value={maxDiffLinesInput}
								onChange={(e) => {
									setMaxDiffLinesInput(e.target.value);
									setV2Saved(false);
								}}
							/>
						</label>
						<SettingsOptionMenu
							aria-label="Chế độ cưỡng chế lát cắt"
							value={sliceEnforcement}
							disabled={busy}
							options={[
								{ value: "warn", label: "Cảnh báo (warn)" },
								{ value: "enforce", label: "Chặn cứng (enforce)" },
							]}
							onChange={handleSliceEnforcementChange}
						/>
					</div>
				</SettingsRow>

				<div className="settings-content-row flex flex-wrap items-center justify-between gap-2">
					<div className="min-w-0 flex-1 text-xs">
						{v2Saved ? (
							<span className="text-success" data-testid="studio-policy-v2-saved" role="status">
								Đã lưu chính sách V2.
							</span>
						) : null}
					</div>
					<Button
						type="button"
						size="sm"
						variant="primary"
						data-testid="studio-policy-save-v2-btn"
						disabled={busy}
						onClick={handleSaveV2Guardrails}
					>
						{updatePolicy.isPending ? "Đang lưu…" : "Lưu chính sách V2"}
					</Button>
				</div>

				<SettingsRow
					label="Experience Memory (Sổ tay Kinh nghiệm)"
					description={
						promotedCount > 0
							? `${totalMemories} bài học đã ghi nhận (${promotedCount} đã nâng cấp thành cổng kiểm tự động).`
							: `${totalMemories} bài học phòng vệ theo phòng ban Studio.`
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
