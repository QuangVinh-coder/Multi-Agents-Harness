import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, TriangleAlert, X } from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
import {
	effectiveReviewStage,
	harnessStatusLabel,
	isHarnessReviewLoopActive,
	isRedTeamFinding,
	missingPhase2Fields,
	studioGuildInfo,
	useHarnessBatchTrace,
	useHarnessGrant,
	useHarnessGrantMutations,
	useHarnessProjectPolicy,
	useHarnessReview,
	useHarnessReviewMutations,
	useHarnessRoleConfigs,
	useHarnessStudioDag,
	useHarnessStudioGuilds,
	useProjectHarnessUnifiedRuns,
	type HarnessApprovalStatus,
	type HarnessGrant,
	type HarnessReviewFinding,
	type HarnessReviewStage,
	type HarnessRoleConfig,
	type HarnessStudioGuild,
} from "../lib/harness-grant-api";
import { HarnessBatchTracePanel } from "./HarnessBatchTracePanel";
import {
	HarnessGrantEditForm,
	HarnessGrantViewTabs,
	HarnessProtectedWriteOverrideCheckbox,
} from "./HarnessGrantV2Controls";
import { HarnessReviewSection } from "./HarnessReviewSection";
import { HarnessStudioContractSection } from "./HarnessStudioContractSection";
import { HarnessStudioEvidenceSection } from "./HarnessStudioEvidenceSection";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const HARNESS_ROLES = [
	"ORCHESTRATOR",
	"RESEARCHER",
	"PLANNER",
	"EXECUTOR",
	"TESTER",
	"RED_TEAM",
	"CTO",
	"MAINTAINER",
] as const;

const OL_ID_PATTERN = /^OL-[A-Za-z0-9][A-Za-z0-9._-]*$/;

function buildDefaultOlId(sessionId: string, now = new Date()): string {
	const date = now.toISOString().slice(0, 10);
	const safeSession = sessionId.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "task";
	return `OL-${date}-${safeSession}`;
}

function resolveGuildRoleModel(
	guilds: HarnessStudioGuild[],
	guildId?: string,
	projectId?: string,
): string {
	const target = guildId?.trim();
	if (!target) return "";
	let projectModel = "";
	let appModel = "";
	let fallbackModel = "";
	for (const guild of guilds) {
		if (guild.guildId.trim() !== target) continue;
		const model = guild.model?.trim() ?? "";
		if (!model) continue;
		if (projectId && guild.scopeType === "PROJECT" && guild.scopeId === projectId) {
			projectModel = model;
		} else if (guild.scopeType === "APP" && !appModel) {
			appModel = model;
		} else if (!fallbackModel) {
			fallbackModel = model;
		}
	}
	return projectModel || appModel || fallbackModel;
}

function resolveExecutorRoleModel(configs: HarnessRoleConfig[], projectId?: string): string {
	let projectModel = "";
	let appModel = "";
	for (const cfg of configs) {
		if (cfg.role.trim().toUpperCase() !== "EXECUTOR") continue;
		const model = cfg.model?.trim() ?? "";
		if (!model) continue;
		if (projectId && cfg.scopeType === "PROJECT" && cfg.scopeId === projectId) {
			projectModel = model;
		} else if (cfg.scopeType === "APP" && !appModel) {
			appModel = model;
		}
	}
	return projectModel || appModel;
}

function statusBadgeClasses(status: HarnessApprovalStatus): string {
	switch (status) {
		case "PENDING_APPROVAL":
			return "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200";
		case "APPROVED_WAITING_RUN":
			return "border-sky-500/40 bg-sky-500/15 text-sky-900 dark:text-sky-200";
		case "RUNNING":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200";
		case "REJECTED":
			return "border-rose-500/40 bg-rose-500/15 text-rose-900 dark:text-rose-200";
	}
}

export function HarnessGrantBadge({ grant }: { grant: HarnessGrant }) {
	const guild = studioGuildInfo(grant.guildId);
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-900 dark:text-amber-200"
			data-harness-status={grant.approvalStatus}
			data-testid="harness-card-badge"
		>
			<span>Harness</span>
			{guild ? <span className="font-mono text-foreground">· {guild.code}</span> : null}
			{grant.role ? <span className="text-muted-foreground">· {grant.role}</span> : null}
		</span>
	);
}

export function HarnessGrantPanel({
	sessionId,
	defaultModel = "",
}: {
	sessionId: string;
	defaultModel?: string;
}) {
	const { data: grant, isLoading } = useHarnessGrant(sessionId);
	const { data: review } = useHarnessReview(sessionId);
	const workspaceQuery = useWorkspaceQuery();
	const roleConfigsQuery = useHarnessRoleConfigs();
	const { upsert, approve, reject, markRunning } = useHarnessGrantMutations(sessionId);
	const { runReview } = useHarnessReviewMutations(sessionId);

	const [editing, setEditing] = useState(false);
	const [runSubmitting, setRunSubmitting] = useState(false);
	const runInFlightRef = useRef(false);
	const [scope, setScope] = useState("");
	const [role, setRole] = useState("EXECUTOR");
	const [guildId, setGuildId] = useState("");
	const [model, setModel] = useState(defaultModel);
	const [ownerOlId, setOwnerOlId] = useState("");
	const [phase, setPhase] = useState("PHASE_2");
	const [note, setNote] = useState("");
	const [allowProtectedWrite, setAllowProtectedWrite] = useState(false);
	const [activeTab, setActiveTab] = useState<"overview" | "trace">("overview");
	const [actionError, setActionError] = useState<string | null>(null);
	const decisionNoteInputId = useId();

	const projectId = useMemo(() => {
		for (const ws of workspaceQuery.data ?? []) {
			if (ws.sessions?.some((s) => s.id === sessionId)) {
				return ws.id;
			}
		}
		return undefined;
	}, [workspaceQuery.data, sessionId]);

	const policyQuery = useHarnessProjectPolicy(projectId, Boolean(projectId));
	const studioDagQuery = useHarnessStudioDag(projectId, Boolean(projectId));
	const unifiedRunsQuery = useProjectHarnessUnifiedRuns(projectId, Boolean(projectId));
	const autoApproveActive =
		policyQuery.data?.autonomyMode === "ZERO_TOUCH_DEV_LEASE" ||
		Boolean(grant?.autonomyLeaseId?.trim());

	const linkedDagNode = useMemo(() => {
		const nodes = studioDagQuery.data ?? [];
		if (grant?.dagNodeId) {
			const exact = nodes.find((n) => n.id === grant.dagNodeId);
			if (exact) return exact;
		}
		return nodes.find((n) => n.sessionId === sessionId);
	}, [grant?.dagNodeId, sessionId, studioDagQuery.data]);

	const linkedBatchId = useMemo(() => {
		if (linkedDagNode?.batchId) return linkedDagNode.batchId;
		const runs = unifiedRunsQuery.data ?? [];
		const matched = runs.find(
			(r) =>
				r.selectedSessionIds?.includes(sessionId) || r.integrationSessionId === sessionId,
		);
		return matched?.batchId ?? "";
	}, [linkedDagNode?.batchId, sessionId, unifiedRunsQuery.data]);

	const activeGuildId = editing ? guildId.trim() : grant?.guildId?.trim() || guildId.trim();
	const projectGuildsQuery = useHarnessStudioGuilds({
		scopeType: projectId ? "PROJECT" : "APP",
		scopeId: projectId || "default",
		enabled: Boolean(activeGuildId),
	});
	const appGuildsQuery = useHarnessStudioGuilds({
		scopeType: "APP",
		scopeId: "default",
		enabled: Boolean(projectId && activeGuildId),
	});
	const configuredGuildModel = useMemo(
		() =>
			resolveGuildRoleModel(
				[...(projectGuildsQuery.data ?? []), ...(appGuildsQuery.data ?? [])],
				activeGuildId,
				projectId,
			),
		[projectGuildsQuery.data, appGuildsQuery.data, activeGuildId, projectId],
	);

	const configuredExecutorModel = useMemo(
		() => resolveExecutorRoleModel(roleConfigsQuery.data ?? [], projectId),
		[roleConfigsQuery.data, projectId],
	);
	const isExecutorRole = !grant?.role || grant.role.trim().toUpperCase() === "EXECUTOR";
	const grantModel = grant?.model?.trim() || "";
	const effectiveModel = configuredGuildModel
		? configuredGuildModel
		: activeGuildId && grantModel
			? grantModel
			: isExecutorRole && configuredExecutorModel
				? configuredExecutorModel
				: grantModel || defaultModel;
	const defaultOlId = useMemo(() => buildDefaultOlId(sessionId), [sessionId]);
	const hasValidGrantOl = Boolean(
		grant?.ownerOlId?.trim() && OL_ID_PATTERN.test(grant.ownerOlId.trim()),
	);
	const effectiveOlId = hasValidGrantOl ? grant!.ownerOlId.trim() : defaultOlId;

	useEffect(() => {
		setEditing(false);
		setActiveTab("overview");
	}, [sessionId]);

	useEffect(() => {
		if (autoApproveActive) {
			setAllowProtectedWrite(false);
		}
	}, [autoApproveActive]);

	useEffect(() => {
		if (editing) return;
		if (grant) {
			setScope(grant.scope);
			setRole(grant.role || "EXECUTOR");
			setGuildId(grant.guildId || "");
			setModel(
				grant.approvalStatus === "PENDING_APPROVAL"
					? effectiveModel
					: grant.model || effectiveModel,
			);
			setOwnerOlId(grant.ownerOlId?.trim() || defaultOlId);
			setPhase(grant.phase || "PHASE_2");
			setNote(grant.decisionNote || "");
			setAllowProtectedWrite(autoApproveActive ? false : Boolean(grant.allowProtectedVerificationWrite));
		} else {
			setScope("");
			setRole("EXECUTOR");
			setGuildId("");
			setModel(effectiveModel);
			setOwnerOlId(defaultOlId);
			setPhase("PHASE_2");
			setNote("");
			setAllowProtectedWrite(false);
		}
		setActionError(null);
	}, [autoApproveActive, editing, grant, effectiveModel, defaultOlId, sessionId]);

	const effectiveAllowProtectedWrite = autoApproveActive ? false : allowProtectedWrite;
	const draft = {
		scope,
		role,
		model,
		ownerOlId,
		phase,
		guildId: guildId.trim(),
		...(effectiveAllowProtectedWrite || grant?.allowProtectedVerificationWrite
			? { allowProtectedVerificationWrite: effectiveAllowProtectedWrite }
			: {}),
	};
	const effectiveGrant = grant
		? {
				...grant,
				model: grant.approvalStatus === "PENDING_APPROVAL" ? effectiveModel : grant.model,
				ownerOlId: effectiveOlId,
			}
		: draft;
	const missingFields = missingPhase2Fields(effectiveGrant);
	const canApprove = Boolean(grant) && missingFields.length === 0;
	const busy =
		upsert.isPending ||
		approve.isPending ||
		reject.isPending ||
		markRunning.isPending ||
		runReview.isPending ||
		runSubmitting;

	const handleSave = async () => {
		setActionError(null);
		try {
			await upsert.mutateAsync(draft);
			setEditing(false);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Không thể lưu Grant");
		}
	};

	const handleApprove = async () => {
		setActionError(null);
		try {
			if (grant) {
				const nextModel = effectiveModel || grant.model;
				const prevAllow = Boolean(grant.allowProtectedVerificationWrite);
				const needsSync =
					effectiveOlId !== grant.ownerOlId.trim() ||
					(Boolean(nextModel) && nextModel !== grant.model) ||
					effectiveAllowProtectedWrite !== prevAllow;
				if (needsSync) {
					await upsert.mutateAsync({
						scope: grant.scope,
						role: grant.role || "EXECUTOR",
						model: nextModel,
						ownerOlId: effectiveOlId,
						phase: grant.phase || "PHASE_2",
						...(grant.guildId ? { guildId: grant.guildId } : {}),
						...(effectiveAllowProtectedWrite || prevAllow
							? { allowProtectedVerificationWrite: effectiveAllowProtectedWrite }
							: {}),
					});
				}
			}
			await approve.mutateAsync(note);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Không thể duyệt Grant");
		}
	};

	const handleReject = async () => {
		setActionError(null);
		try {
			await reject.mutateAsync(note);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Không thể từ chối Grant");
		}
	};

	const handleRunHarness = async () => {
		if (
			runInFlightRef.current ||
			busy ||
			isHarnessReviewLoopActive(review?.state) ||
			review?.state?.escalationLocked ||
			effectiveReviewStage(review?.state) === "QUARANTINED"
		) {
			return;
		}
		runInFlightRef.current = true;
		setRunSubmitting(true);
		setActionError(null);
		try {
			if (grant?.approvalStatus === "APPROVED_WAITING_RUN") {
				await markRunning.mutateAsync();
			}
			await runReview.mutateAsync({});
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Không thể chạy Harness");
		} finally {
			runInFlightRef.current = false;
			setRunSubmitting(false);
		}
	};

	const reviewState = review?.state;
	const sortedRounds = useMemo(() => [...(review?.rounds ?? [])].reverse(), [review?.rounds]);
	const latestRound = sortedRounds[0];
	const activeStage: HarnessReviewStage = effectiveReviewStage(reviewState);
	const loopActive = isHarnessReviewLoopActive(reviewState);
	const isApprovedPhase2 =
		Boolean(grant) &&
		(grant?.approvalStatus === "APPROVED_WAITING_RUN" || grant?.approvalStatus === "RUNNING") &&
		(!grant?.phase || grant.phase.trim().toUpperCase() === "PHASE_2");
	const activeFindings: HarnessReviewFinding[] =
		activeStage === "QA_PASS" || activeStage === "STALE" ? [] : (latestRound?.findings ?? []);

	const { qaFindings, redTeamFindings } = useMemo(() => {
		const qa: HarnessReviewFinding[] = [];
		const redTeam: HarnessReviewFinding[] = [];
		for (const finding of activeFindings) {
			if (isRedTeamFinding(finding, latestRound)) {
				redTeam.push(finding);
			} else {
				qa.push(finding);
			}
		}
		return { qaFindings: qa, redTeamFindings: redTeam };
	}, [activeFindings, latestRound]);

	const failedAcIds = useMemo(() => {
		const set = new Set<string>();
		for (const finding of activeFindings) {
			const ac = finding.acId?.trim() || finding.id?.trim();
			if (ac) {
				set.add(ac.toUpperCase());
			}
		}
		return set;
	}, [activeFindings]);

	const grantGuildInfo = studioGuildInfo(grant?.guildId);
	const targetContractId = grant?.qualityContractId || reviewState?.qualityContractId;
	const escapeTracesQuery = useHarnessBatchTrace(
		projectId,
		linkedBatchId || undefined,
		{
			...(linkedDagNode?.id ? { nodeId: linkedDagNode.id } : {}),
			stepKind: "ESCAPE_HATCH",
		},
		Boolean(projectId && linkedBatchId && activeStage === "BLOCKED_WITH_EVIDENCE"),
	);

	if (isLoading) {
		return null;
	}

	return (
		<section
			className="mt-3 border-t border-(--color-border-settings-input) pt-3"
			data-testid="harness-grant-panel"
		>
			<div className="mb-2 flex items-center justify-between gap-2">
				<span className="text-xs font-semibold text-muted-foreground">
					Assignment Grant (Harness)
				</span>
				{grant ? (
					<span
						className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${statusBadgeClasses(grant.approvalStatus)}`}
						data-testid="harness-grant-status"
					>
						{harnessStatusLabel(grant.approvalStatus)}
					</span>
				) : null}
			</div>

			<HarnessGrantViewTabs
				activeTab={activeTab}
				onTabChange={setActiveTab}
				batchId={linkedBatchId || undefined}
			/>

			{activeTab === "trace" && projectId && linkedBatchId ? (
				<HarnessBatchTracePanel
					projectId={projectId}
					batchId={linkedBatchId}
					sessionId={sessionId}
					initialNodeId={linkedDagNode?.id || grant?.dagNodeId || ""}
					compact
				/>
			) : (
				<>

			{!grant && !editing ? (
				<Button
					className="w-full"
					data-testid="harness-grant-assign-btn"
					onClick={() => setEditing(true)}
					size="sm"
					type="button"
					variant="secondary"
				>
					Gán Assignment Grant
				</Button>
			) : editing || !grant ? (
				<HarnessGrantEditForm
					scope={scope}
					onScopeChange={setScope}
					role={role}
					onRoleChange={setRole}
					phase={phase}
					onPhaseChange={setPhase}
					guildId={guildId}
					onGuildIdChange={setGuildId}
					model={model}
					onModelChange={setModel}
					ownerOlId={ownerOlId}
					onOwnerOlIdChange={setOwnerOlId}
					allowProtectedWrite={allowProtectedWrite}
					onAllowProtectedWriteChange={setAllowProtectedWrite}
					autoApproveActive={autoApproveActive}
					busy={busy}
					roles={HARNESS_ROLES}
					onCancel={() => setEditing(false)}
					onSave={() => void handleSave()}
				/>
			) : (
				<div className="space-y-2.5 rounded-md border border-border bg-surface p-2.5 text-xs">
					<dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1.5">
						<dt className="text-muted-foreground">Phạm vi</dt>
						<dd
							className="break-all font-mono text-foreground"
							data-testid="harness-grant-scope-val"
						>
							{grant.scope || "—"}
						</dd>
						<dt className="text-muted-foreground">Vai</dt>
						<dd className="font-medium text-foreground" data-testid="harness-grant-role-val">
							{grant.role || "—"}
						</dd>
						{grantGuildInfo ? (
							<>
								<dt className="text-muted-foreground">Phòng ban</dt>
								<dd className="font-mono text-foreground" data-testid="harness-grant-guild-val">
									{grantGuildInfo.code} · {grantGuildInfo.label}
								</dd>
							</>
						) : null}
						<dt className="text-muted-foreground">Model</dt>
						<dd className="font-mono text-foreground" data-testid="harness-grant-model-val">
							{(grant.approvalStatus === "PENDING_APPROVAL"
								? effectiveModel
								: grant.model || effectiveModel) || "—"}
						</dd>
						<dt className="text-muted-foreground">Mã OL</dt>
						<dd className="font-mono text-foreground" data-testid="harness-grant-ol-val">
							{(grant.approvalStatus === "PENDING_APPROVAL" ? effectiveOlId : grant.ownerOlId) ||
								"—"}
						</dd>
						<dt className="text-muted-foreground">Pha</dt>
						<dd className="text-foreground">{grant.phase}</dd>
						{grant.allowProtectedVerificationWrite ? (
							<>
								<dt className="text-muted-foreground">Tệp kiểm định</dt>
								<dd
									className="font-medium text-amber-900 dark:text-amber-200"
									data-testid="harness-grant-protected-write-enabled"
								>
									Owner mở quyền sửa (phiên này)
								</dd>
							</>
						) : null}
						{grant.approvalStatus !== "PENDING_APPROVAL" && grant.decisionNote?.trim() ? (
							<>
								<dt className="text-muted-foreground">Ghi chú</dt>
								<dd
									className={`break-words ${
										grant.approvalStatus === "REJECTED"
											? "text-rose-900 dark:text-rose-200"
											: "text-foreground"
									}`}
									data-testid="harness-grant-decision-note"
								>
									{grant.decisionNote.trim()}
								</dd>
							</>
						) : null}
					</dl>

					{grant.approvalStatus === "PENDING_APPROVAL" ? (
						<div className="space-y-2">
							<HarnessProtectedWriteOverrideCheckbox
								checked={allowProtectedWrite}
								onChange={setAllowProtectedWrite}
								disabled={busy}
								autoApproveActive={autoApproveActive}
							/>
							<div className="space-y-1">
								<label
									className="block text-[11px] text-muted-foreground"
									htmlFor={decisionNoteInputId}
								>
									Ghi chú duyệt / từ chối (tùy chọn)
								</label>
								<Input
									id={decisionNoteInputId}
									data-testid="harness-grant-note-input"
									className="h-7 text-xs"
									disabled={busy}
									onChange={(e) => setNote(e.target.value)}
									placeholder="vd: Lý do từ chối hoặc lưu ý cho Executor"
									value={note}
								/>
							</div>
						</div>
					) : null}

					{grant.approvalStatus === "PENDING_APPROVAL" && missingFields.length > 0 ? (
						<div
							className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-900 dark:text-amber-200"
							data-testid="harness-grant-incomplete-warning"
							role="alert"
						>
							<TriangleAlert
								className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
								aria-hidden="true"
							/>
							<span>Thiếu trường Phase 2 bắt buộc: {missingFields.join(", ")}.</span>
						</div>
					) : null}

					{actionError ? (
						<p className="text-[11px] text-destructive" role="alert">
							{actionError}
						</p>
					) : null}

					<div className="flex flex-wrap items-center gap-1.5 pt-1">
						{grant.approvalStatus === "PENDING_APPROVAL" ? (
							<>
								<Button
									data-testid="harness-grant-approve-btn"
									disabled={busy || !canApprove}
									onClick={() => void handleApprove()}
									size="sm"
									type="button"
									variant="primary"
								>
									<Check className="size-3.5" aria-hidden="true" />
									Duyệt
								</Button>
								<Button
									data-testid="harness-grant-reject-btn"
									disabled={busy}
									onClick={() => void handleReject()}
									size="sm"
									type="button"
									variant="secondary"
								>
									<X className="size-3.5" aria-hidden="true" />
									Từ chối
								</Button>
							</>
						) : null}

						{isApprovedPhase2 ? (
							<Button
								data-testid="harness-run-btn"
								disabled={
									busy ||
									loopActive ||
									Boolean(reviewState?.escalationLocked) ||
									activeStage === "QUARANTINED"
								}
								onClick={() => void handleRunHarness()}
								size="sm"
								title={
									activeStage === "QUARANTINED"
										? "Phiên đã bị cách ly (QUARANTINED): cần Owner kiểm tra nguyên nhân trước khi chạy lại."
										: reviewState?.escalationLocked
											? "Đã khóa leo thang QA: cần CTO hoặc Owner chốt hướng xử lý trước khi chạy lại."
											: undefined
								}
								type="button"
								variant="primary"
							>
								{loopActive || runSubmitting ? "Đang chạy Harness…" : "Chạy Harness"}
							</Button>
						) : null}

						{grant.approvalStatus !== "RUNNING" ? (
							<Button
								disabled={busy}
								onClick={() => setEditing(true)}
								size="sm"
								type="button"
								variant="quiet"
							>
								Sửa
							</Button>
						) : null}
					</div>
				</div>
			)}

			<HarnessStudioContractSection
				projectId={projectId}
				sessionId={sessionId}
				targetContractId={targetContractId}
				activeStage={activeStage}
				failedAcIds={failedAcIds}
			/>

			{grant || review ? (
				<HarnessReviewSection
					grant={grant}
					review={review}
					effectiveModel={effectiveModel}
					sortedRounds={sortedRounds}
					latestRound={latestRound}
					activeStage={activeStage}
					qaFindings={qaFindings}
					redTeamFindings={redTeamFindings}
					traces={escapeTracesQuery.data}
					onOpenTrace={linkedBatchId ? () => setActiveTab("trace") : undefined}
				/>
			) : null}

			<HarnessStudioEvidenceSection
				projectId={projectId}
				sessionId={sessionId}
				guildId={grant?.guildId}
				currentRevision={reviewState?.currentRevision}
				reviewEvidenceArtifacts={reviewState?.evidenceArtifacts}
				sortedRounds={sortedRounds}
			/>
				</>
			)}
		</section>
	);
}
