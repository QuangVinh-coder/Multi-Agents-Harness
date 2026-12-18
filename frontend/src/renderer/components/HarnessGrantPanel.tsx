import { useEffect, useMemo, useRef, useState } from "react";
import { Check, TriangleAlert, X } from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
import {
	effectiveReviewStage,
	harnessStatusLabel,
	isHarnessQABlocked,
	isHarnessReviewLoopActive,
	missingPhase2Fields,
	useHarnessGrant,
	useHarnessGrantMutations,
	useHarnessReview,
	useHarnessReviewMutations,
	useHarnessRoleConfigs,
	type HarnessApprovalStatus,
	type HarnessGrant,
	type HarnessReviewFinding,
	type HarnessReviewStage,
	type HarnessRoleConfig,
} from "../lib/harness-grant-api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const HARNESS_ROLES = [
	"ORCHESTRATOR",
	"RESEARCHER",
	"PLANNER",
	"EXECUTOR",
	"TESTER",
	"CTO",
	"MAINTAINER",
] as const;

const OL_ID_PATTERN = /^OL-[A-Za-z0-9][A-Za-z0-9._-]*$/;

function buildDefaultOlId(sessionId: string, now = new Date()): string {
	const date = now.toISOString().slice(0, 10);
	const safeSession = sessionId.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "task";
	return `OL-${date}-${safeSession}`;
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
			return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
		case "APPROVED_WAITING_RUN":
			return "border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-300";
		case "RUNNING":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300";
		case "REJECTED":
			return "border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-300";
	}
}

function reviewStageBadgeClasses(stage: HarnessReviewStage): string {
	switch (stage) {
		case "LINT_TEST":
		case "QA_REVIEW":
		case "CTO_RUNNING":
			return "border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-300";
		case "EXECUTOR_FIX":
		case "STALE":
			return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
		case "QA_PASS":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300";
		case "QA_FAIL":
		case "CTO_ARBITRATION":
		case "NEEDS_YOU":
			return "border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-300";
		default:
			return "border-border bg-background/60 text-muted-foreground";
	}
}

function reviewStageLabel(stage: HarnessReviewStage): string {
	switch (stage) {
		case "INIT":
		case "INITIAL_EXEC":
			return "Executor làm task";
		case "LINT":
		case "LINT_TEST":
			return "Lint / test";
		case "QA":
		case "REVIEW":
		case "QA_REVIEW":
			return "QA độc lập";
		case "FIX":
		case "EXECUTOR_FIX":
			return "Executor sửa lỗi";
		case "CTO":
		case "CTO_RUNNING":
			return "CTO đang phân xử";
		case "CTO_ARBITRATION":
			return "Chờ CTO phân xử";
		case "QA_PASS":
			return "Ready";
		case "STALE":
			return "Cần kiểm lại";
		case "NEEDS_YOU":
			return "Needs you";
		default:
			return stage;
	}
}

function formatProviderModel(provider?: string, model?: string): string {
	const p = provider?.trim() ?? "";
	const m = model?.trim() ?? "";
	if (p && m) return `${p} / ${m}`;
	return p || m || "—";
}

function formatRevision(revision?: string): string {
	const rev = revision?.trim() ?? "";
	if (!rev) return "—";
	if (rev.startsWith("snap:")) return rev;
	return rev.length > 12 ? rev.slice(0, 12) : rev;
}

function isMissingProjectCommandsReason(reason?: string): boolean {
	const trimmed = reason?.trim().toLowerCase() ?? "";
	if (!trimmed) return false;
	const mentionsCommand =
		trimmed.includes("lintcmd") ||
		trimmed.includes("testcmd") ||
		trimmed.includes("real_app_test_cmd") ||
		trimmed.includes("realapptestcmd");
	if (!mentionsCommand) return false;
	return (
		trimmed.includes("missing") ||
		trimmed.includes("thiếu") ||
		trimmed.includes("not configured") ||
		trimmed.includes("chưa cấu hình")
	);
}

export function HarnessGrantBadge({ grant }: { grant: HarnessGrant }) {
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-800 dark:text-amber-300"
			data-harness-status={grant.approvalStatus}
			data-testid="harness-card-badge"
		>
			<span>Harness</span>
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
	const [showReviewDetails, setShowReviewDetails] = useState(false);
	const [showHistory, setShowHistory] = useState(false);
	const [runSubmitting, setRunSubmitting] = useState(false);
	const runInFlightRef = useRef(false);
	const [scope, setScope] = useState("");
	const [role, setRole] = useState("EXECUTOR");
	const [model, setModel] = useState(defaultModel);
	const [ownerOlId, setOwnerOlId] = useState("");
	const [phase, setPhase] = useState("PHASE_2");
	const [note, setNote] = useState("");
	const [actionError, setActionError] = useState<string | null>(null);

	const projectId = useMemo(() => {
		for (const ws of workspaceQuery.data ?? []) {
			if (ws.sessions?.some((s) => s.id === sessionId)) {
				return ws.id;
			}
		}
		return undefined;
	}, [workspaceQuery.data, sessionId]);

	const configuredExecutorModel = useMemo(
		() => resolveExecutorRoleModel(roleConfigsQuery.data ?? [], projectId),
		[roleConfigsQuery.data, projectId],
	);
	const isExecutorRole = !grant?.role || grant.role.trim().toUpperCase() === "EXECUTOR";
	const effectiveModel =
		isExecutorRole && configuredExecutorModel ? configuredExecutorModel : (grant?.model?.trim() || defaultModel);
	const defaultOlId = useMemo(() => buildDefaultOlId(sessionId), [sessionId]);
	const hasValidGrantOl = Boolean(grant?.ownerOlId?.trim() && OL_ID_PATTERN.test(grant.ownerOlId.trim()));
	const effectiveOlId = hasValidGrantOl ? grant!.ownerOlId.trim() : defaultOlId;

	useEffect(() => {
		if (grant) {
			setScope(grant.scope);
			setRole(grant.role || "EXECUTOR");
			setModel(grant.approvalStatus === "PENDING_APPROVAL" ? effectiveModel : (grant.model || effectiveModel));
			setOwnerOlId(grant.ownerOlId?.trim() || defaultOlId);
			setPhase(grant.phase || "PHASE_2");
			setNote(grant.decisionNote || "");
		} else {
			setScope("");
			setRole("EXECUTOR");
			setModel(effectiveModel);
			setOwnerOlId(defaultOlId);
			setPhase("PHASE_2");
			setNote("");
		}
		setActionError(null);
	}, [grant, effectiveModel, defaultOlId, sessionId]);

	const draft = { scope, role, model, ownerOlId, phase };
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
		if (runInFlightRef.current || busy || isHarnessReviewLoopActive(review?.state) || review?.state?.escalationLocked) {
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
	const sortedRounds = useMemo(
		() => [...(review?.rounds ?? [])].reverse(),
		[review?.rounds],
	);
	const latestRound = sortedRounds[0];
	const activeStage: HarnessReviewStage = effectiveReviewStage(reviewState);
	const loopActive = isHarnessReviewLoopActive(reviewState);
	const isApprovedPhase2 =
		Boolean(grant) &&
		(grant?.approvalStatus === "APPROVED_WAITING_RUN" || grant?.approvalStatus === "RUNNING") &&
		(!grant?.phase || grant.phase.trim().toUpperCase() === "PHASE_2");
	const executorDisplay = formatProviderModel(
		latestRound?.executorProvider || reviewState?.executorProvider,
		latestRound?.executorModel ||
			reviewState?.executorModel ||
			(grant?.approvalStatus === "PENDING_APPROVAL" ? effectiveModel : grant?.model),
	);
	const qaDisplay = formatProviderModel(
		latestRound?.reviewerProvider || reviewState?.reviewerProvider,
		latestRound?.reviewerModel || reviewState?.reviewerModel,
	);
	const activeFindings: HarnessReviewFinding[] =
		activeStage === "QA_PASS" || activeStage === "STALE"
			? []
			: (latestRound?.findings ?? []);
	const historyRounds = useMemo(() => {
		const pool =
			activeStage === "QA_PASS" || activeStage === "STALE"
				? sortedRounds
				: sortedRounds.slice(1);
		return pool.filter((round) => round.findings && round.findings.length > 0);
	}, [activeStage, sortedRounds]);
	const historyFindingsCount = useMemo(
		() => historyRounds.reduce((sum, round) => sum + round.findings.length, 0),
		[historyRounds],
	);
	const violatingFiles = reviewState?.violatingFiles ?? [];
	const showMissingCommandsHint = isMissingProjectCommandsReason(reviewState?.needsYouReason);
	const showNeedsYou =
		activeStage === "NEEDS_YOU" ||
		activeStage === "CTO_ARBITRATION" ||
		Boolean(reviewState?.escalationLocked) ||
		Boolean(reviewState?.needsYouReason?.trim()) ||
		violatingFiles.length > 0;
	const showStale =
		activeStage === "STALE" || Boolean(reviewState?.staleReason?.trim());
	const qaBlocked = isHarnessQABlocked(review);
	const lastCheck = latestRound ? reviewStageLabel(latestRound.stage) : "Chưa ghi nhận lượt kiểm";

	if (isLoading) {
		return null;
	}

	return (
		<section
			className="mt-3 border-t border-(--color-border-settings-input) pt-3"
			data-testid="harness-grant-panel"
		>
			<div className="mb-2 flex items-center justify-between gap-2">
				<span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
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
						<dd className="break-all font-mono text-foreground" data-testid="harness-grant-scope-val">
							{grant.scope || "—"}
						</dd>
						<dt className="text-muted-foreground">Vai</dt>
						<dd className="font-medium text-foreground" data-testid="harness-grant-role-val">
							{grant.role || "—"}
						</dd>
						<dt className="text-muted-foreground">Model</dt>
						<dd className="font-mono text-foreground" data-testid="harness-grant-model-val">
							{(grant.approvalStatus === "PENDING_APPROVAL" ? effectiveModel : grant.model || effectiveModel) || "—"}
						</dd>
						<dt className="text-muted-foreground">Mã OL</dt>
						<dd className="font-mono text-foreground" data-testid="harness-grant-ol-val">
							{(grant.approvalStatus === "PENDING_APPROVAL" ? effectiveOlId : grant.ownerOlId) || "—"}
						</dd>
						<dt className="text-muted-foreground">Pha</dt>
						<dd className="text-foreground">{grant.phase}</dd>
					</dl>

					{grant.approvalStatus === "PENDING_APPROVAL" && missingFields.length > 0 ? (
						<div
							className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-900 dark:text-amber-200"
							data-testid="harness-grant-incomplete-warning"
							role="alert"
						>
							<TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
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
								disabled={busy || loopActive || Boolean(reviewState?.escalationLocked)}
								onClick={() => void handleRunHarness()}
								size="sm"
								title={
									reviewState?.escalationLocked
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

			{grant || review ? (
				<div
					className="mt-2.5 space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs"
					data-testid="harness-review-section"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
							Kiểm thử &amp; QA
						</span>
						<span
							className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${reviewStageBadgeClasses(activeStage)}`}
							data-testid="harness-review-stage-badge"
						>
							{reviewStageLabel(activeStage)}
						</span>
					</div>

					<dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1">
						<dt className="text-muted-foreground">Executor</dt>
						<dd className="truncate font-mono text-foreground" data-testid="harness-review-executor">
							{executorDisplay}
						</dd>
						<dt className="text-muted-foreground">QA</dt>
						<dd className="truncate font-mono text-foreground" data-testid="harness-review-qa">
							{qaDisplay}
						</dd>
						<dt className="text-muted-foreground">Revision</dt>
						<dd
							className="truncate font-mono text-foreground"
							data-testid="harness-review-revision"
							title={reviewState?.currentRevision || undefined}
						>
							{formatRevision(reviewState?.currentRevision)}
						</dd>
						<dt className="text-muted-foreground">Lint</dt>
						<dd className="font-mono tabular-nums text-foreground" data-testid="harness-review-lint-count">
							{reviewState?.lintAttempts ?? 0}/2
						</dd>
						<dt className="text-muted-foreground">QA Fail</dt>
						<dd className="font-mono tabular-nums text-foreground" data-testid="harness-review-qa-fail-count">
							{reviewState?.qaFailCount ?? 0}/2
						</dd>
					</dl>

					{showNeedsYou ? (
						<div
							className="space-y-1.5 rounded border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-900 dark:text-rose-200"
							data-testid="harness-needs-you-alert"
							role="alert"
						>
							<div className="flex items-center gap-1.5 font-semibold text-rose-900 dark:text-rose-100">
								<TriangleAlert className="size-3.5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
								<span>
									{qaBlocked
										? "QA chưa kiểm xong"
										: activeStage === "CTO_ARBITRATION"
											? "Chờ CTO phân xử"
											: "Needs you"}
								</span>
							</div>
							<p className="text-muted-foreground">
								{qaBlocked ? "Bước đang vướng" : "Bước gần nhất"} · {lastCheck}
							</p>
							<p className="break-words text-foreground">
								{reviewState?.needsYouReason?.trim() ||
									(reviewState?.escalationLocked
										? "Phiên đã tạm khóa sau khi chạm ngưỡng leo thang QA."
										: "Cần can thiệp thủ công trước khi tiếp tục.")}
							</p>
							{showMissingCommandsHint ? (
								<p className="text-rose-900 dark:text-rose-100" data-testid="harness-missing-commands-hint">
									Gợi ý: Mở Settings -&gt; Phân vai -&gt; Theo dự án để cấu hình lệnh kiểm định dự án (lintCmd / testCmd / realAppTestCmd) rồi chạy lại.
								</p>
							) : null}
							{reviewState?.escalationLocked ? (
								<p data-testid="harness-cto-escalation-hint">
									Đã khóa chạy tự động (QA Fail {reviewState.qaFailCount}/2). CTO cần xem kết quả các lượt QA và chốt hướng xử lý (hoặc kiểm tra vai CTO trong Settings -&gt; Phân vai) trước khi chạy tiếp.
								</p>
							) : null}
							{violatingFiles.length > 0 ? (
								<div>
									<p className="text-[10px] font-medium text-rose-800 dark:text-rose-200">Tệp vi phạm AllowedFiles:</p>
									<ul className="mt-1 space-y-0.5 font-mono text-[10px] text-rose-950 dark:text-rose-100" data-testid="harness-violating-files">
										{violatingFiles.map((file) => (
											<li className="break-all" key={file}>
												{file}
											</li>
										))}
									</ul>
								</div>
							) : null}
						</div>
					) : null}

					{showStale ? (
						<div
							className="space-y-1 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-900 dark:text-amber-200"
							data-testid="harness-stale-alert"
							role="status"
						>
							<div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-100">
								<TriangleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
								<span>Cần kiểm lại</span>
							</div>
							<p className="break-words text-foreground">
								{reviewState?.staleReason?.trim() ||
									"Worktree đã thay đổi trong lúc QA hoặc sau QA_PASS. Trạng thái Ready đã bị hủy."}
							</p>
						</div>
					) : null}

					<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
						{latestRound?.summary || latestRound?.lintOutput ? (
							<Button
								data-testid="harness-review-inspect-btn"
								onClick={() => setShowReviewDetails((prev) => !prev)}
								size="sm"
								type="button"
								variant="quiet"
							>
								{showReviewDetails ? "Ẩn chi tiết" : "Chi tiết"}
							</Button>
						) : null}
						{historyFindingsCount > 0 ? (
							<Button
								data-testid="harness-review-history-btn"
								onClick={() => setShowHistory((prev) => !prev)}
								size="sm"
								type="button"
								variant="quiet"
							>
								{showHistory ? "Ẩn lịch sử" : `History (${historyFindingsCount})`}
							</Button>
						) : null}
					</div>

					{showReviewDetails && (latestRound?.summary || latestRound?.lintOutput) ? (
						<div className="space-y-1 rounded border border-border bg-background/60 p-2 text-[11px] text-muted-foreground">
							{latestRound.summary ? <p className="text-foreground">{latestRound.summary}</p> : null}
							{latestRound.lintOutput ? (
								<pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px]">
									{latestRound.lintOutput}
								</pre>
							) : null}
						</div>
					) : null}

					{activeFindings.length > 0 ? (
						<ul className="space-y-1.5 pt-1" data-testid="harness-review-findings">
							{activeFindings.map((finding, idx) => (
								<li
									className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px]"
									key={`${finding.acId}-${idx}`}
								>
									<div className="flex items-center justify-between gap-2 font-mono">
										<span className="font-semibold text-rose-800 dark:text-rose-200">{finding.acId || "FINDING"}</span>
										<span className="truncate text-muted-foreground">{finding.scope || "—"}</span>
									</div>
									<p className="mt-0.5 break-words text-foreground">{finding.evidence || finding.message || "—"}</p>
								</li>
							))}
						</ul>
					) : null}

					{showHistory && historyRounds.length > 0 ? (
						<div className="space-y-1.5 border-t border-border pt-2" data-testid="harness-review-history">
							<span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
								History (QA_FAIL cũ)
							</span>
							{historyRounds.map((round) => (
								<div className="space-y-1 rounded border border-border bg-background/40 p-2 text-[11px]" key={round.id}>
									<div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
										<span>Round #{round.roundNo}</span>
										<span>{round.status}</span>
									</div>
									<ul className="space-y-1">
										{round.findings.map((finding, idx) => (
											<li className="text-muted-foreground" key={`${round.id}-${finding.acId}-${idx}`}>
												<span className="font-mono font-semibold text-foreground">{finding.acId || "FINDING"}</span>
												{finding.scope ? <span className="font-mono"> · {finding.scope}</span> : null}
												{": "}
												<span>{finding.evidence || finding.message || "—"}</span>
											</li>
										))}
									</ul>
								</div>
							))}
						</div>
					) : null}
				</div>
			) : null}
		</section>
	);
}
