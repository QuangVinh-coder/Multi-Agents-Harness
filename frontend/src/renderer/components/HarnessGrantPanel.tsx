import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, TriangleAlert, X } from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
import {
	effectiveReviewStage,
	harnessStatusLabel,
	isHarnessReviewLoopActive,
	isRedTeamFinding,
	missingPhase2Fields,
	STUDIO_GUILD_CATALOG,
	studioGuildInfo,
	useHarnessGrant,
	useHarnessGrantMutations,
	useHarnessReview,
	useHarnessReviewMutations,
	useHarnessRoleConfigs,
	useHarnessStudioGuilds,
	type HarnessApprovalStatus,
	type HarnessGrant,
	type HarnessReviewFinding,
	type HarnessReviewStage,
	type HarnessRoleConfig,
	type HarnessStudioGuild,
} from "../lib/harness-grant-api";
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
	}, [sessionId]);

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
		} else {
			setScope("");
			setRole("EXECUTOR");
			setGuildId("");
			setModel(effectiveModel);
			setOwnerOlId(defaultOlId);
			setPhase("PHASE_2");
			setNote("");
		}
		setActionError(null);
	}, [editing, grant, effectiveModel, defaultOlId, sessionId]);

	const draft = {
		scope,
		role,
		model,
		ownerOlId,
		phase,
		guildId: guildId.trim(),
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
				const needsSync =
					effectiveOlId !== grant.ownerOlId.trim() ||
					(Boolean(nextModel) && nextModel !== grant.model);
				if (needsSync) {
					await upsert.mutateAsync({
						scope: grant.scope,
						role: grant.role || "EXECUTOR",
						model: nextModel,
						ownerOlId: effectiveOlId,
						phase: grant.phase || "PHASE_2",
						...(grant.guildId ? { guildId: grant.guildId } : {}),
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
				<div className="space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs">
					<div>
						<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-scope">
							Phạm vi (Scope)
						</label>
						<Input
							id="harness-grant-scope"
							onChange={(e) => setScope(e.target.value)}
							placeholder="vd: backend/internal/httpd/controllers/harness_grants.go"
							value={scope}
						/>
					</div>
					<div className="grid grid-cols-2 gap-2">
						<div>
							<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-role">
								Vai (Role)
							</label>
							<select
								className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
								id="harness-grant-role"
								onChange={(e) => setRole(e.target.value)}
								value={role}
							>
								{HARNESS_ROLES.map((item) => (
									<option key={item} value={item}>
										{item}
									</option>
								))}
							</select>
						</div>
						<div>
							<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-phase">
								Pha
							</label>
							<select
								className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
								id="harness-grant-phase"
								onChange={(e) => setPhase(e.target.value)}
								value={phase}
							>
								<option value="PHASE_2">PHASE_2</option>
								<option value="PHASE_1">PHASE_1</option>
							</select>
						</div>
					</div>
					<div>
						<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-guild">
							Phòng ban Studio (Guild)
						</label>
						<select
							className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
							id="harness-grant-guild"
							onChange={(e) => setGuildId(e.target.value)}
							value={guildId}
						>
							<option value="">Không gán phòng ban</option>
							{STUDIO_GUILD_CATALOG.map((g) => (
								<option key={g.id} value={g.id}>
									{g.code} · {g.label} ({g.id})
								</option>
							))}
						</select>
					</div>
					<div className="grid grid-cols-2 gap-2">
						<div>
							<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-model">
								Model
							</label>
							<Input
								id="harness-grant-model"
								onChange={(e) => setModel(e.target.value)}
								placeholder="vd: gpt-5.4"
								value={model}
							/>
						</div>
						<div>
							<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-ol">
								Mã OL
							</label>
							<Input
								id="harness-grant-ol"
								onChange={(e) => setOwnerOlId(e.target.value)}
								placeholder="OL-2026-12-08-C09"
								value={ownerOlId}
							/>
						</div>
					</div>
					<div className="flex items-center justify-end gap-2 pt-1">
						<Button
							disabled={busy}
							onClick={() => setEditing(false)}
							size="sm"
							type="button"
							variant="quiet"
						>
							Hủy
						</Button>
						<Button
							data-testid="harness-grant-save-btn"
							disabled={busy}
							onClick={() => void handleSave()}
							size="sm"
							type="button"
							variant="primary"
						>
							Lưu Grant
						</Button>
					</div>
				</div>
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
		</section>
	);
}
