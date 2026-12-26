import { useMemo, useState } from "react";
import { ShieldAlert, TriangleAlert } from "@/components/app-icons";
import {
	isHarnessQABlocked,
	type HarnessBatchTrace,
	type HarnessGrant,
	type HarnessReviewFinding,
	type HarnessReviewRound,
	type HarnessReviewSnapshot,
	type HarnessReviewStage,
} from "../lib/harness-grant-api";
import { HarnessEscapeHatchCard } from "./HarnessGrantV2Controls";
import {
	formatProviderModel,
	HarnessStudioRedTeamFindings,
} from "./HarnessStudioContractSection";
import { formatRevision } from "./HarnessStudioEvidenceSection";
import { Button } from "./ui/button";

function reviewStageBadgeClasses(stage: HarnessReviewStage): string {
	switch (stage) {
		case "SPEC_QA":
		case "LINT_TEST":
		case "ANTIMOCK":
		case "QA_REVIEW":
		case "INTEGRATED_UAT":
		case "CTO_RUNNING":
			return "border-sky-500/40 bg-sky-500/15 text-sky-900 dark:text-sky-200";
		case "BLACKBOX_REDTEAM":
		case "RED_TEAM":
			return "border-violet-500/45 bg-violet-500/15 text-violet-950 dark:text-violet-200";
		case "EXECUTOR_FIX":
		case "STALE":
			return "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200";
		case "QA_PASS":
		case "RELEASE_DISTILL":
			return "border-emerald-500/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200";
		case "BLOCKED_WITH_EVIDENCE":
			return "border-indigo-500/45 bg-indigo-500/12 text-indigo-950 dark:border-indigo-400/45 dark:text-indigo-200";
		case "QA_FAIL":
		case "REDTEAM_FAIL":
		case "CTO_ARBITRATION":
		case "BLOCKED_WITH_EVIDENCE":
			return "Cần quyết định (Blocked with evidence)";
		case "NEEDS_YOU":
			return "border-rose-500/40 bg-rose-500/15 text-rose-900 dark:text-rose-200";
		case "QUARANTINED":
			return "border-rose-600/50 bg-amber-500/15 text-rose-950 dark:border-amber-400/55 dark:bg-rose-500/20 dark:text-amber-100";
		default:
			return "border-border bg-background/60 text-muted-foreground";
	}
}

function reviewStageLabel(stage: HarnessReviewStage): string {
	switch (stage) {
		case "INIT":
		case "INITIAL_EXEC":
			return "Executor làm task";
		case "SPEC_QA":
			return "Khóa Quality Contract";
		case "LINT":
		case "LINT_TEST":
			return "Lint / test";
		case "ANTIMOCK":
			return "Cổng Anti-Mock";
		case "QA":
		case "REVIEW":
		case "QA_REVIEW":
			return "QA độc lập";
		case "INTEGRATED_UAT":
			return "Integrated UAT";
		case "BLACKBOX_REDTEAM":
		case "RED_TEAM":
			return "Black-Box RedTeam";
		case "REDTEAM_FAIL":
			return "RedTeam phát hiện lỗ hổng";
		case "RELEASE_DISTILL":
			return "Release & Distill";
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
		case "BLOCKED_WITH_EVIDENCE":
			return "Cần quyết định (Blocked with evidence)";
		case "NEEDS_YOU":
			return "Needs you";
		case "QUARANTINED":
			return "Đã cách ly (QUARANTINED)";
		default:
			return stage;
	}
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

export function HarnessReviewSection({
	grant,
	review,
	effectiveModel,
	sortedRounds,
	latestRound,
	activeStage,
	qaFindings,
	redTeamFindings,
	traces,
	onOpenTrace,
}: {
	grant?: HarnessGrant | null;
	review?: HarnessReviewSnapshot | null;
	effectiveModel: string;
	sortedRounds: HarnessReviewRound[];
	latestRound?: HarnessReviewRound;
	activeStage: HarnessReviewStage;
	qaFindings: HarnessReviewFinding[];
	redTeamFindings: HarnessReviewFinding[];
	traces?: ReadonlyArray<HarnessBatchTrace>;
	onOpenTrace?: () => void;
}) {
	const [showReviewDetails, setShowReviewDetails] = useState(false);
	const [showHistory, setShowHistory] = useState(false);

	const reviewState = review?.state;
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

	const historyRounds = useMemo(() => {
		const pool =
			activeStage === "QA_PASS" || activeStage === "STALE" ? sortedRounds : sortedRounds.slice(1);
		return pool.filter((round) => round.findings && round.findings.length > 0);
	}, [activeStage, sortedRounds]);
	const historyFindingsCount = useMemo(
		() => historyRounds.reduce((sum, round) => sum + round.findings.length, 0),
		[historyRounds],
	);

	const violatingFiles = reviewState?.violatingFiles ?? [];
	const showMissingCommandsHint = isMissingProjectCommandsReason(reviewState?.needsYouReason);
	const isBlockedWithEvidence = activeStage === "BLOCKED_WITH_EVIDENCE";
	const isQuarantined = activeStage === "QUARANTINED";
	const showNeedsYou =
		!isBlockedWithEvidence &&
		(isQuarantined ||
			activeStage === "NEEDS_YOU" ||
			activeStage === "CTO_ARBITRATION" ||
			Boolean(reviewState?.escalationLocked) ||
			Boolean(reviewState?.needsYouReason?.trim()) ||
			violatingFiles.length > 0);
	const showStale = activeStage === "STALE" || Boolean(reviewState?.staleReason?.trim());
	const qaBlocked = isHarnessQABlocked(review);
	const lastCheck = latestRound ? reviewStageLabel(latestRound.stage) : "Chưa ghi nhận lượt kiểm";

	return (
		<div
			className="mt-2.5 space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs"
			data-testid="harness-review-section"
		>
			<div className="flex items-center justify-between gap-2">
				<span className="text-[11px] font-semibold text-muted-foreground">Kiểm thử &amp; QA</span>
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
				{reviewState?.realAppVerifiedRevision ? (
					<>
						<dt className="text-muted-foreground">Engine UAT</dt>
						<dd
							className="truncate font-mono text-emerald-800 dark:text-emerald-300"
							data-testid="harness-review-real-app-revision"
						>
							{formatRevision(reviewState.realAppVerifiedRevision)}
						</dd>
					</>
				) : null}
				<dt className="text-muted-foreground">Lint</dt>
				<dd
					className="font-mono tabular-nums text-foreground"
					data-testid="harness-review-lint-count"
				>
					{reviewState?.lintAttempts ?? 0}/2
				</dd>
				<dt className="text-muted-foreground">QA Fail</dt>
				<dd
					className="font-mono tabular-nums text-foreground"
					data-testid="harness-review-qa-fail-count"
				>
					{reviewState?.qaFailCount ?? 0}/2
				</dd>
				{typeof reviewState?.redteamFailCount === "number" && reviewState.redteamFailCount > 0 ? (
					<>
						<dt className="text-muted-foreground">RedTeam</dt>
						<dd
							className="font-mono tabular-nums text-violet-900 dark:text-violet-300"
							data-testid="harness-review-redteam-fail-count"
						>
							{reviewState.redteamFailCount}/2
						</dd>
					</>
				) : null}
			</dl>

			{isBlockedWithEvidence ? (
				<HarnessEscapeHatchCard review={review} traces={traces} onOpenTrace={onOpenTrace} />
			) : null}

			{showNeedsYou ? (
				<div
					className={`space-y-1.5 rounded border p-2 text-[11px] ${
						isQuarantined
							? "border-rose-600/50 bg-amber-500/15 text-rose-950 dark:border-amber-400/55 dark:bg-rose-500/20 dark:text-amber-100"
							: "border-rose-500/40 bg-rose-500/10 text-rose-900 dark:text-rose-200"
					}`}
					data-testid="harness-needs-you-alert"
					role="alert"
				>
					<div className="flex items-center gap-1.5 font-semibold text-rose-900 dark:text-rose-100">
						{isQuarantined ? (
							<ShieldAlert
								className="size-3.5 shrink-0 text-rose-600 dark:text-amber-300"
								aria-hidden="true"
							/>
						) : (
							<TriangleAlert
								className="size-3.5 shrink-0 text-rose-600 dark:text-rose-400"
								aria-hidden="true"
							/>
						)}
						<span>
							{isQuarantined
								? "Đã cách ly (QUARANTINED)"
								: qaBlocked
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
							(isQuarantined
								? latestRound?.summary?.trim() ||
									"Phiên đã bị cách ly sau khi hết ngưỡng phục hồi tự động. Cần Owner xem lại trước khi chạy tiếp."
								: reviewState?.escalationLocked
									? "Phiên đã tạm khóa sau khi chạm ngưỡng leo thang QA."
									: "Cần can thiệp thủ công trước khi tiếp tục.")}
					</p>
					{showMissingCommandsHint ? (
						<p
							className="text-rose-900 dark:text-rose-100"
							data-testid="harness-missing-commands-hint"
						>
							Gợi ý: Mở Settings -&gt; Phân vai -&gt; Theo dự án để cấu hình lệnh kiểm định dự án
							(lintCmd / testCmd / realAppTestCmd) rồi chạy lại.
						</p>
					) : null}
					{reviewState?.escalationLocked ? (
						<p data-testid="harness-cto-escalation-hint">
							Đã khóa chạy tự động (QA Fail {reviewState.qaFailCount}/2). CTO cần xem kết quả các
							lượt QA và chốt hướng xử lý (hoặc kiểm tra vai CTO trong Settings -&gt; Phân vai)
							trước khi chạy tiếp.
						</p>
					) : null}
					{violatingFiles.length > 0 ? (
						<div>
							<p className="text-[10px] font-medium text-rose-800 dark:text-rose-200">
								Tệp vi phạm AllowedFiles:
							</p>
							<ul
								className="mt-1 space-y-0.5 font-mono text-[10px] text-rose-950 dark:text-rose-100"
								data-testid="harness-violating-files"
							>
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
						<TriangleAlert
							className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
							aria-hidden="true"
						/>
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

			{qaFindings.length > 0 ? (
				<ul className="space-y-1.5 pt-1" data-testid="harness-review-findings">
					{qaFindings.map((finding, idx) => {
						const code = finding.acId || finding.id || "FINDING";
						const targetFile = finding.scope || finding.file || "—";
						const headline = finding.title || finding.message;
						const detail = finding.evidence || finding.description;
						return (
							<li
								className="rounded border border-rose-600/35 bg-rose-500/10 p-2 text-[11px] dark:border-rose-400/35"
								key={`${code}-${idx}`}
							>
								<div className="flex items-center justify-between gap-2 font-mono">
									<span className="font-semibold text-rose-950 dark:text-rose-200">
										{code}
										{finding.severity ? ` · ${finding.severity}` : ""}
									</span>
									<span className="truncate text-muted-foreground">
										{targetFile}
										{finding.line ? `:${finding.line}` : ""}
									</span>
								</div>
								{headline ? (
									<p className="mt-0.5 break-words font-medium text-foreground">{headline}</p>
								) : null}
								{detail && detail !== headline ? (
									<p className="mt-0.5 break-words text-foreground">{detail}</p>
								) : !headline ? (
									<p className="mt-0.5 break-words text-foreground">—</p>
								) : null}
								{finding.suggestion ? (
									<p className="mt-1 text-[10px] text-muted-foreground">
										Gợi ý sửa: <span className="text-foreground">{finding.suggestion}</span>
									</p>
								) : null}
							</li>
						);
					})}
				</ul>
			) : null}

			<HarnessStudioRedTeamFindings findings={redTeamFindings} />

			{showHistory && historyRounds.length > 0 ? (
				<div
					className="space-y-1.5 border-t border-border pt-2"
					data-testid="harness-review-history"
				>
					<span className="text-[10px] font-semibold text-muted-foreground">
						History (Các vòng kiểm trước)
					</span>
					{historyRounds.map((round) => (
						<div
							className="space-y-1 rounded border border-border bg-background/40 p-2 text-[11px]"
							key={round.id}
						>
							<div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
								<span>Round #{round.roundNo}</span>
								<span>{round.status}</span>
							</div>
							<ul className="space-y-1">
								{round.findings.map((finding, idx) => (
									<li
										className="text-muted-foreground"
										key={`${round.id}-${finding.acId}-${idx}`}
									>
										<span className="font-mono font-semibold text-foreground">
											{finding.acId || "FINDING"}
										</span>
										{finding.scope ? (
											<span className="font-mono"> · {finding.scope}</span>
										) : null}
										{": "}
										<span>
											{finding.attackVector || finding.evidence || finding.message || "—"}
										</span>
									</li>
								))}
							</ul>
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}
