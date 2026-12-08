import { useEffect, useState } from "react";
import { Check, TriangleAlert, X } from "@/components/app-icons";
import {
	harnessStatusLabel,
	missingPhase2Fields,
	useHarnessGrant,
	useHarnessGrantMutations,
	useHarnessReview,
	useHarnessReviewMutations,
	type HarnessApprovalStatus,
	type HarnessGrant,
	type HarnessReviewFinding,
	type HarnessReviewStage,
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

function statusBadgeClasses(status: HarnessApprovalStatus): string {
	switch (status) {
		case "PENDING_APPROVAL":
			return "border-amber-500/40 bg-amber-500/15 text-amber-300";
		case "APPROVED_WAITING_RUN":
			return "border-sky-500/40 bg-sky-500/15 text-sky-300";
		case "RUNNING":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
		case "REJECTED":
			return "border-rose-500/40 bg-rose-500/15 text-rose-300";
	}
}

function reviewStageBadgeClasses(stage: HarnessReviewStage): string {
	switch (stage) {
		case "LINT_TEST":
		case "QA_REVIEW":
			return "border-sky-500/40 bg-sky-500/15 text-sky-300";
		case "EXECUTOR_FIX":
			return "border-amber-500/40 bg-amber-500/15 text-amber-300";
		case "QA_PASS":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
		case "QA_FAIL":
		case "CTO_ARBITRATION":
			return "border-rose-500/40 bg-rose-500/15 text-rose-300";
		default:
			return "border-border bg-background/60 text-muted-foreground";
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

export function HarnessGrantBadge({ grant }: { grant: HarnessGrant }) {
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-300"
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
	const { upsert, approve, reject, markRunning, sendRunPrompt } = useHarnessGrantMutations(sessionId);
	const { runReview } = useHarnessReviewMutations(sessionId);

	const [editing, setEditing] = useState(false);
	const [showReviewDetails, setShowReviewDetails] = useState(false);
	const [scope, setScope] = useState("");
	const [role, setRole] = useState("EXECUTOR");
	const [model, setModel] = useState(defaultModel);
	const [ownerOlId, setOwnerOlId] = useState("");
	const [phase, setPhase] = useState("PHASE_2");
	const [note, setNote] = useState("");
	const [actionError, setActionError] = useState<string | null>(null);

	useEffect(() => {
		if (grant) {
			setScope(grant.scope);
			setRole(grant.role || "EXECUTOR");
			setModel(grant.model || defaultModel);
			setOwnerOlId(grant.ownerOlId);
			setPhase(grant.phase || "PHASE_2");
			setNote(grant.decisionNote || "");
		} else {
			setScope("");
			setRole("EXECUTOR");
			setModel(defaultModel);
			setOwnerOlId("");
			setPhase("PHASE_2");
			setNote("");
		}
		setActionError(null);
	}, [grant, defaultModel, sessionId]);

	const draft = { scope, role, model, ownerOlId, phase };
	const missingFields = grant ? missingPhase2Fields(grant) : missingPhase2Fields(draft);
	const canApprove = Boolean(grant) && missingFields.length === 0;
	const busy =
		upsert.isPending ||
		approve.isPending ||
		reject.isPending ||
		markRunning.isPending ||
		sendRunPrompt.isPending ||
		runReview.isPending;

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

	const handleStartRun = async () => {
		setActionError(null);
		try {
			await sendRunPrompt.mutateAsync("Bắt đầu thực thi theo Assignment Grant đã duyệt.");
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Agent chưa sẵn sàng nhận lệnh chạy");
		}
	};

	const handleRunReview = async () => {
		setActionError(null);
		try {
			await runReview.mutateAsync({});
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Không thể chạy kiểm thử & QA");
		}
	};

	const reviewState = review?.state;
	const latestRound = review?.rounds?.[0];
	const activeStage: HarnessReviewStage = reviewState?.activeStage ?? "IDLE";
	const executorDisplay = formatProviderModel(
		latestRound?.executorProvider || reviewState?.executorProvider,
		latestRound?.executorModel || reviewState?.executorModel || grant?.model,
	);
	const qaDisplay = formatProviderModel(
		latestRound?.reviewerProvider || reviewState?.reviewerProvider,
		latestRound?.reviewerModel || reviewState?.reviewerModel,
	);
	const findings: HarnessReviewFinding[] =
		latestRound?.findings && latestRound.findings.length > 0
			? latestRound.findings
			: (review?.rounds?.find((round) => round.findings?.length > 0)?.findings ?? []);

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
							{grant.model || "—"}
						</dd>
						<dt className="text-muted-foreground">Mã OL</dt>
						<dd className="font-mono text-foreground" data-testid="harness-grant-ol-val">
							{grant.ownerOlId || "—"}
						</dd>
						<dt className="text-muted-foreground">Pha</dt>
						<dd className="text-foreground">{grant.phase}</dd>
					</dl>

					{grant.approvalStatus === "PENDING_APPROVAL" && missingFields.length > 0 ? (
						<div
							className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-200"
							data-testid="harness-grant-incomplete-warning"
							role="alert"
						>
							<TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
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

						{grant.approvalStatus === "APPROVED_WAITING_RUN" ? (
							<Button
								data-testid="harness-grant-run-btn"
								disabled={busy}
								onClick={() => void handleStartRun()}
								size="sm"
								type="button"
								variant="primary"
							>
								Bắt đầu chạy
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
							{activeStage}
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

					<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
						<Button
							data-testid="harness-review-run-btn"
							disabled={busy || Boolean(reviewState?.activeRunId) || Boolean(reviewState?.escalationLocked)}
							onClick={() => void handleRunReview()}
							size="sm"
							type="button"
							variant="secondary"
						>
							Chạy kiểm thử &amp; QA
						</Button>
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

					{findings.length > 0 ? (
						<ul className="space-y-1.5 pt-1" data-testid="harness-review-findings">
							{findings.map((finding, idx) => (
								<li
									className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px]"
									key={`${finding.acId}-${idx}`}
								>
									<div className="flex items-center justify-between gap-2 font-mono">
										<span className="font-semibold text-rose-200">{finding.acId || "FINDING"}</span>
										<span className="truncate text-muted-foreground">{finding.scope || "—"}</span>
									</div>
									<p className="mt-0.5 break-words text-foreground">{finding.evidence || finding.message || "—"}</p>
								</li>
							))}
						</ul>
					) : null}
				</div>
			) : null}
		</section>
	);
}
