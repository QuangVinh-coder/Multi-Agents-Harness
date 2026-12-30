import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
	scmUserAvatarUrl,
	SessionCardView,
	type BoardPullRequestLabels,
	type BoardPullRequestProgress,
	type BoardSessionPresentation,
	type BoardColumnLabels,
	type BoardUsagePresentation,
	type ProductUITranslator,
} from "@aoagents/product-ui";
import { Archive, Check, Copy, File, GitBranch, LoaderCircle, RotateCcw, Trash2 } from "@/components/app-icons";
import type { MessageKey } from "../i18n";
import { apiClient, apiErrorMessage } from "../lib/api-client";
import { aoBridge } from "../lib/bridge";
import { clientForHost } from "../lib/host-clients";
import { commitSessionRename } from "../lib/commit-session-rename";
import { MAX_SESSION_DISPLAY_NAME_LEN } from "../hooks/useSessionRename";
import { workspaceQueryKeyForHost } from "../hooks/useWorkspaceQuery";
import { keptArtifactsQueryKey } from "../hooks/useKeptArtifacts";
import { sessionBranchPresentation } from "../lib/session-branch";
import { BranchNamingLabel } from "./BranchNamingLabel";
import { formatTimeCompact } from "../lib/format-time";
import { prBrowserUrl, sessionPRDisplaySummaries } from "../lib/pr-display";
import type { PRTabSection } from "../lib/pr-tabs";
import { sessionPRMix } from "../lib/session-pr-mix";
import { agentLabel } from "../lib/agent-options";
import type { SessionArtifact, WorkspaceSession } from "../types/workspace";
import { sessionDeliverables, trackerIssueLink } from "../types/workspace";
import { formatCPU, formatMemory, type SessionMemoryReading } from "../hooks/useSessionMemory";
import type { ChipTone } from "@aoagents/product-ui";
import { useSessionScmSummary } from "../hooks/useSessionScmSummary";
import { useSessionIssueLink } from "../hooks/useSessionIssueLink";
import {
	clearTerminateSessionState,
	useTerminateSessionState,
} from "../hooks/useTerminateSession";
import { cn } from "../lib/utils";
import { appI18n } from "../i18n";
import { AgentAvatar } from "./AgentAvatar";
import { ProductExternalLink } from "./ProductExternalLink";
import { CardPRLinkContext, SessionCardLink } from "./PRCardLink";
import { SessionArchiveDialog, type SessionArchiveChoice } from "./SessionArchiveDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { SessionContextMenuItems } from "./SessionContextMenuItems";
import { prefetchEditorHandoffState } from "../hooks/useEditorHandoff";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "./ui/context-menu";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Pressable } from "./ui/pressable";
import { ArtifactPreviewCard } from "./SessionLinkPreviewCard";
import { Checkbox } from "./ui/checkbox";
import { HoverCard, HoverCardTrigger } from "./ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { EASE_OUT, MOTION_S } from "@/lib/motion";
import {
	applyHarnessGrantToSession,
	effectiveReviewStage,
	folderWaitOf,
	folderWaitText,
	formatBlockedWithEvidenceDisplayStatus,
	formatHarnessQaFailStatus,
	formatHarnessReviewBlocker,
	formatQuarantinedDisplayStatus,
	HARNESS_GRANTS_QUERY_KEY,
	HARNESS_REVIEWS_QUERY_KEY,
	harnessGrantQueryKey,
	harnessReviewQueryKey,
	harnessStudioDagQueryKey,
	harnessStudioDagSnapshotQueryKey,
	isBlockedWithEvidenceDisplayStatus,
	isHarnessBlockerDisplayStatus,
	placeOfSession,
	qaFailReason,
	useHarnessWorkplace,
	type HarnessDagNode,
	type HarnessGrant,
	type HarnessReviewSnapshot,
	type HarnessStudioDagSnapshot,
} from "../lib/harness-grant-api";
import { StudioQuarantinedBadge } from "./HarnessStudioSharedBadges";
import { HarnessGrantBadge } from "./HarnessGrantPanel";
import { HarnessCardPlaceLabel } from "./HarnessPlaceLabel";

function isWaitingOnTaskDisplayStatus(displayStatus?: string): boolean {
	return Boolean(
		displayStatus?.startsWith("Chờ ") &&
			!displayStatus.startsWith("Chờ duyệt") &&
			!displayStatus.startsWith("Chờ thao tác"),
	);
}

function harnessCardStatusPresentation(grant?: HarnessGrant, review?: HarnessReviewSnapshot, displayStatus?: string, activityState?: string) {
	if (
		displayStatus === "Chờ thao tác trong chat" ||
		displayStatus === "Chờ duyệt (Accept)" ||
		((grant || review) && (activityState === "waiting_input" || activityState === "blocked"))
	) {
		return {
			className: "text-status-needs-you",
			indicatorClassName: "bg-status-needs-you",
			label:
				displayStatus === "Chờ duyệt (Accept)" || displayStatus === "Chờ thao tác trong chat"
					? displayStatus
					: "Chờ thao tác trong chat",
			needsAttention: true,
			tone: "var(--color-status-needs-you)",
		};
	}
	const stage = effectiveReviewStage(review?.state);
	const stagePresentation = (() => {
		switch (stage) {
			case "SPEC_QA":
			case "LINT_TEST":
			case "ANTIMOCK":
			case "QA_REVIEW":
			case "INTEGRATED_UAT":
			case "BLACKBOX_REDTEAM":
			case "RED_TEAM":
			case "CTO_RUNNING":
				return {
					className: "text-status-validating",
					indicatorClassName: "bg-status-validating animate-status-pulse",
					label: "Verifying",
					needsAttention: false,
					tone: "var(--color-status-validating)",
				};
			case "EXECUTOR_FIX":
				return {
					className: "text-status-working",
					indicatorClassName: "bg-status-working animate-status-pulse",
					label: "Working",
					needsAttention: false,
					tone: "var(--color-status-working)",
				};
			case "BLOCKED_WITH_EVIDENCE":
				return {
					className: "text-status-validating",
					indicatorClassName: "bg-status-validating",
					label: displayStatus?.trim() || formatBlockedWithEvidenceDisplayStatus(review),
					needsAttention: true,
					tone: "var(--color-status-validating)",
				};
			case "NEEDS_YOU":
				return {
					className: "text-status-in-review",
					indicatorClassName: "bg-status-in-review",
					label: formatHarnessReviewBlocker(review),
					needsAttention: true,
					tone: "var(--color-status-in-review)",
				};
			case "QUARANTINED":
				return {
					className: "text-status-in-review",
					indicatorClassName: "bg-status-in-review",
					label: displayStatus?.startsWith("QUARANTINED")
						? displayStatus.trim()
						: formatQuarantinedDisplayStatus(review?.state?.needsYouReason),
					needsAttention: true,
					tone: "var(--color-status-in-review)",
				};
			case "STALE":
				return {
					className: "text-status-in-review",
					indicatorClassName: "bg-status-in-review",
					label: "Cần kiểm lại · mã thay đổi",
					needsAttention: true,
					tone: "var(--color-status-in-review)",
				};
			case "CTO_ARBITRATION":
			case "REDTEAM_FAIL":
			case "QA_FAIL":
				return {
					className: "text-status-in-review",
					indicatorClassName: "bg-status-in-review",
					label: displayStatus?.trim() || formatHarnessQaFailStatus(qaFailReason(review, stage)),
					needsAttention: true,
					tone: "var(--color-status-in-review)",
				};
			case "QA_PASS":
				return {
					className: "text-status-ready",
					indicatorClassName: "bg-status-ready",
					label: "Ready",
					needsAttention: false,
					tone: "var(--color-status-ready)",
				};
			default:
				return undefined;
		}
	})();
	if (displayStatus?.startsWith("QUARANTINED")) {
		return {
			className: "text-status-in-review",
			indicatorClassName: "bg-status-in-review",
			label: displayStatus.trim(),
			needsAttention: true,
			tone: "var(--color-status-in-review)",
		};
	}
	if (isBlockedWithEvidenceDisplayStatus(displayStatus)) {
		return {
			className: "text-status-validating",
			indicatorClassName: "bg-status-validating",
			label: displayStatus!.trim(),
			needsAttention: true,
			tone: "var(--color-status-validating)",
		};
	}
	const blockerPresentation = isHarnessBlockerDisplayStatus(displayStatus)
		? {
				className: "text-status-in-review",
				indicatorClassName: "bg-status-in-review",
				label: displayStatus!.trim(),
				needsAttention: true,
				tone: "var(--color-status-in-review)",
			}
		: undefined;
	const waitingTaskPresentation = isWaitingOnTaskDisplayStatus(displayStatus)
		? {
				className: "text-status-idle",
				indicatorClassName: "bg-status-idle",
				label: displayStatus!.trim(),
				needsAttention: false,
				tone: "var(--color-status-idle)",
			}
		: undefined;
	if (!grant) {
		if (stagePresentation) return stagePresentation;
		if (blockerPresentation) return blockerPresentation;
		if (waitingTaskPresentation) return waitingTaskPresentation;
		if (displayStatus?.startsWith("Chờ ")) {
			return {
				className: "text-status-in-review",
				indicatorClassName: "bg-status-in-review",
				label: displayStatus,
				needsAttention: true,
				tone: "var(--color-status-in-review)",
			};
		}
		return undefined;
	}
	switch (grant.approvalStatus) {
		case "PENDING_APPROVAL":
			if (stage === "NEEDS_YOU") {
				return stagePresentation;
			}
			if (blockerPresentation) return blockerPresentation;
			if (activityState === "active") {
				return {
					className: "text-status-working",
					indicatorClassName: "bg-status-working animate-status-pulse",
					label: "Working",
					needsAttention: false,
					tone: "var(--color-status-working)",
				};
			}
			return {
				className: "text-status-in-review",
				indicatorClassName: "bg-status-in-review",
				label: "Chờ duyệt Harness · Owner",
				needsAttention: true,
				tone: "var(--color-status-in-review)",
			};
		case "REJECTED":
			return {
				className: "text-status-exited",
				indicatorClassName: "bg-status-exited",
				label: "Từ chối Grant",
				needsAttention: false,
				tone: "var(--color-status-exited)",
			};
		case "APPROVED_WAITING_RUN":
		case "RUNNING": {
			if (stagePresentation) return stagePresentation;
			if (blockerPresentation) return blockerPresentation;
			if (waitingTaskPresentation) return waitingTaskPresentation;
			if (displayStatus?.startsWith("Chờ ")) {
				return {
					className: "text-status-in-review",
					indicatorClassName: "bg-status-in-review",
					label: displayStatus,
					needsAttention: true,
					tone: "var(--color-status-in-review)",
				};
			}
			if (grant.approvalStatus === "APPROVED_WAITING_RUN" && activityState !== "active") {
				return {
					className: "text-status-validating",
					indicatorClassName: "bg-status-validating",
					label: "Đã duyệt · Chờ chạy",
					needsAttention: false,
					tone: "var(--color-status-validating)",
				};
			}
			return {
				className: "text-status-working",
				indicatorClassName: "bg-status-working animate-status-pulse",
				label: "Working",
				needsAttention: false,
				tone: "var(--color-status-working)",
			};
		}
	}
}

export function toBoardSessionPresentation(
	session: WorkspaceSession,
	issue = trackerIssueLink(session.issueId),
	harnessGrant?: HarnessGrant,
	harnessReview?: HarnessReviewSnapshot,
): BoardSessionPresentation {
	const waitsForWriter = folderWaitOf(session);
	const folderWaitStatus = waitsForWriter
		? {
				className: "text-status-idle",
				indicatorClassName: "bg-status-idle",
				label: folderWaitText(waitsForWriter),
				tone: "var(--color-status-idle)",
			}
		: undefined;
	const provisioningStatus =
		session.provisionState === "provisioning"
			? {
					className: "text-status-working",
					indicatorClassName: "bg-status-working animate-status-pulse",
					label: `Starting ${agentLabel(session.provider)}…`,
					tone: "var(--color-status-working)",
				}
			: undefined;
	const failedStartStatus =
		session.provisionState === "failed"
			? {
					className: "text-status-exited",
					indicatorClassName: "bg-status-exited",
					label: "Start failed",
					tone: "var(--color-status-exited)",
				}
			: undefined;
	const importStatus = session.needsResume && !session.isTerminated
		? {
				className: "text-status-idle",
				indicatorClassName: "bg-status-idle",
				label: appI18n.t("session.importedNotOpened"),
				tone: "var(--color-status-idle)",
			}
		: undefined;
	return {
		activity: session.activity,
		branch: sessionBranchPresentation(session).branch,
		id: session.id,
		isTerminated: session.isTerminated,
		kanbanColumn: session.kanbanColumn,
		displayStatus: session.displayStatus,
		prMix: sessionPRMix(session),
		provider: session.provider,
		status: session.status,
		statusReadiness: session.statusReadiness,
		statusPresentation: folderWaitStatus ?? provisioningStatus ?? failedStartStatus ?? importStatus ?? harnessCardStatusPresentation(harnessGrant, harnessReview, session.displayStatus, session.activity?.state),
		title: session.title,
		trackerIssue: issue,
		updatedAt: session.updatedAt,
		lastUserMessageAt: session.lastUserMessageAt,
	};
}

export function sessionsBoardLabels(t: TFunction): BoardColumnLabels {
	return {
		columnAria: (label) => t("shell.sessionsAria", { label }),
	};
}

export function BoardSessionCardAdapter({
	backgroundTasks,
	harnessDagNode,
	harnessGrant,
	harnessReview,
	memory,
	memoryTone,
	onOpen,
	onOpenArtifact,
	onOpenArtifacts,
	onTerminate,
	session,
}: {
	backgroundTasks?: ReactNode;
	harnessDagNode?: HarnessDagNode;
	harnessGrant?: HarnessGrant;
	harnessReview?: HarnessReviewSnapshot;
	/** Live reading of the session's process tree, for the card's resource chip. */
	memory?: SessionMemoryReading;
	/** Colour for the chip; neutral unless this card is part of the fix. */
	memoryTone?: ChipTone;
	onOpen: () => void;
	/** Opens the session with this artifact (by path) shown in the inspector. */
	onOpenArtifact?: (path: string) => void;
	onOpenArtifacts?: () => void;
	onTerminate?: (choice: SessionArchiveChoice) => void;
	session: WorkspaceSession;
}) {
	return (
		<DesktopSessionCard
			footer={backgroundTasks}
			harnessDagNode={harnessDagNode}
			harnessGrant={harnessGrant}
			harnessReview={harnessReview}
			memory={memory}
			memoryTone={memoryTone}
			onOpen={onOpen}
			onOpenArtifact={onOpenArtifact}
			onOpenArtifacts={onOpenArtifacts}
			onTerminate={onTerminate}
			session={session}
		/>
	);
}

/** The board card for a session, rendered static for a sidebar hover preview. */
export function SessionPreviewCardAdapter({
	harnessDagNode,
	harnessGrant,
	harnessReview,
	onOpenPR,
	session,
}: {
	harnessDagNode?: HarnessDagNode;
	harnessGrant?: HarnessGrant;
	harnessReview?: HarnessReviewSnapshot;
	/** Opens one of the session's PRs in the app's PR view instead of the browser. */
	onOpenPR?: (url: string, section?: PRTabSection) => void;
	session: WorkspaceSession;
}) {
	const queryClient = useQueryClient();
	const isLocal = !session.hostId;
	const cachedGrant =
		harnessGrant ??
		(isLocal
			? queryClient.getQueryData<Map<string, HarnessGrant>>(HARNESS_GRANTS_QUERY_KEY)?.get(session.id) ??
				queryClient.getQueryData<HarnessGrant | null>(harnessGrantQueryKey(session.id)) ??
				undefined
			: undefined);
	const cachedReview =
		harnessReview ??
		(isLocal
			? queryClient.getQueryData<Map<string, HarnessReviewSnapshot>>(HARNESS_REVIEWS_QUERY_KEY)?.get(session.id) ??
				queryClient.getQueryData<HarnessReviewSnapshot | null>(harnessReviewQueryKey(session.id)) ??
				undefined
			: undefined);
	const cachedDagNode =
		harnessDagNode ??
		(isLocal
			? (
					queryClient.getQueryData<HarnessDagNode[]>(harnessStudioDagQueryKey(session.workspaceId)) ??
					queryClient.getQueryData<HarnessStudioDagSnapshot>(harnessStudioDagSnapshotQueryKey(session.workspaceId))?.nodes
				)?.find((node) => node.sessionId === session.id)
			: undefined);
	const effectiveSession =
		isLocal && (cachedGrant || cachedReview || cachedDagNode)
			? applyHarnessGrantToSession(session, cachedGrant, cachedReview, undefined, undefined, cachedDagNode)
			: session;
	return (
		<DesktopSessionCard
			harnessDagNode={cachedDagNode}
			harnessGrant={cachedGrant}
			harnessReview={cachedReview}
			interactive={false}
			onOpenPR={onOpenPR}
			session={effectiveSession}
			still
		/>
	);
}


export function ArchivedSessionCardAdapter({
	compact = false,
	hidePullRequestProgress = false,
	hideTerminatedStatus = false,
	isRestoreDisabled,
	onDelete,
	onOpen,
	isRestoring,
	restoreAction,
	restoreError,
	selected,
	session,
}: {
	/** The archive grid's dense card: branch, PRs and time on one line. */
	compact?: boolean;
	/** Drops the "1 of 1 PR merged" line; the PR links already say it. */
	hidePullRequestProgress?: boolean;
	hideTerminatedStatus?: boolean;
	isRestoreDisabled: boolean;
	/** Asks the host to confirm the delete, for a card inside a list that owns its keys. */
	onDelete?: () => void;
	/** Opens the session on click, making this a live board card (hover, menu). */
	onOpen?: () => void;
	isRestoring: boolean;
	restoreAction: (event: MouseEvent<HTMLButtonElement>) => void;
	restoreError?: string;
	/** The list's selection, which then replaces the card's own hover fill. */
	selected?: boolean;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const branch = sessionBranchPresentation(session).branch ?? "";
	return (
		<DesktopSessionCard
			compact={compact}
			// A grid of many archived cards shows the PRs each session recorded
			// (and any summary already cached) instead of fetching and polling
			// one SCM summary per card.
			live={!compact}
			selected={selected}
			hidePullRequestProgress={hidePullRequestProgress}
			hideTerminatedStatus={hideTerminatedStatus}
			action={
				<div className="flex items-center">
					<ArchiveRestoreButton
						isDisabled={isRestoreDisabled}
						isRestoring={isRestoring}
						label={t("shell.restoreNamed", { title: session.title })}
						onClick={restoreAction}
					/>
					<ArchiveDeleteButton isDisabled={isRestoreDisabled || isRestoring} onRequest={onDelete} session={session} />
				</div>
			}
			branchAction={
				branch ? (
					<CopyActionButton
						copiedLabel={t("shell.copiedBranchNamed", { branch })}
						copyLabel={t("shell.copyBranchNamed", { branch })}
						value={branch}
					/>
				) : undefined
			}
			footer={<ArchiveRestoreError message={restoreError} />}
			interactive={Boolean(onOpen)}
			onOpen={onOpen}
			session={session}
		/>
	);
}

function DesktopSessionCard({
	action,
	branchAction,
	compact = false,
	footer,
	harnessDagNode,
	harnessGrant,
	harnessReview,
	hidePullRequestProgress = false,
	hideTerminatedStatus = false,
	interactive = true,
	live = true,
	memory,
	memoryTone,
	onOpen,
	onOpenArtifact,
	onOpenArtifacts,
	onOpenPR,
	onTerminate,
	selected,
	session,
	still = false,
}: {
	action?: ReactNode;
	branchAction?: ReactNode;
	compact?: boolean;
	footer?: ReactNode;
	harnessDagNode?: HarnessDagNode;
	harnessGrant?: HarnessGrant;
	harnessReview?: HarnessReviewSnapshot;
	hidePullRequestProgress?: boolean;
	hideTerminatedStatus?: boolean;
	interactive?: boolean;
	/** Fetch and follow the session's PRs and archive state (on by default). */
	live?: boolean;
	memory?: SessionMemoryReading;
	memoryTone?: ChipTone;
	onOpen?: () => void;
	onOpenArtifact?: (path: string) => void;
	onOpenArtifacts?: () => void;
	/** Opens a PR in the app's PR view; without it the card's PR links open in the browser. */
	onOpenPR?: (url: string, section?: PRTabSection) => void;
	onTerminate?: (choice: SessionArchiveChoice) => void;
	selected?: boolean;
	session: WorkspaceSession;
	still?: boolean;
}) {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const issue = useSessionIssueLink(session);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [renameOpen, setRenameOpen] = useState(false);
	const menuPrefetchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(menuPrefetchTimer.current), []);
	const summaries = sessionPRDisplaySummaries(
		session,
		useSessionScmSummary(session.id, live, session.hostId).data?.prs,
	);
	const termination = useTerminateSessionState(session.id, session.hostId, live);
	const isLivingLocalTask = live && !session.hostId && !session.isTerminated && session.kind === "worker";
	const workplace = useHarnessWorkplace(session.workspaceId, isLivingLocalTask).data;
	const branchPresentation = sessionBranchPresentation(session);
	const place = placeOfSession(session, workplace);
	const placeLabel = place ? <HarnessCardPlaceLabel place={place} /> : undefined;
	// The card links PRs by their browser URL; the PR view keys them by the session's PR URL.
	const openPRFor = onOpenPR
		? (href: string) => {
			const pr = summaries.find((candidate) => prBrowserUrl(candidate) === href);
			return pr ? (section?: PRTabSection) => onOpenPR(pr.url, section) : undefined;
		}
		: null;
	const showTerminate = interactive && session.isTerminated !== true && onTerminate;
	const keepTerminateVisible = session.status === "merged";
	const resourcePresentation = toResourcePresentation(memory, session.activity?.state === "active", memoryTone, t);
	const translate: ProductUITranslator = (key, values) => t(key as MessageKey, values);

	const terminationOverlay = showTerminate ? (
		<SessionArchiveDialog
			onConfirm={(choice) => {
				setConfirmOpen(false);
				onTerminate(choice);
			}}
			onOpenChange={setConfirmOpen}
			open={confirmOpen}
			session={session}
			trigger={
				<Tooltip>
					<TooltipTrigger asChild>
						<span className="inline-flex">
							<Button
								aria-label={
									termination.isPending
										? t("shell.archivingNamedAria", { title: session.title })
										: t("shell.archiveNamed", { title: session.title })
								}
								className={cn(
									"rounded-sm",
									keepTerminateVisible || termination.isPending
										? "opacity-100 disabled:opacity-100"
										: "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
								)}
								onClick={(event) => {
									event.stopPropagation();
									clearTerminateSessionState(queryClient, session.id, session.hostId);
									// Always open the confirm; the modal owns its own dismissal.
									setConfirmOpen(true);
								}}
								disabled={termination.isPending}
								size="icon-sm"
								type="button"
								variant="quiet"
							>
								{termination.isPending ? (
									<LoaderCircle className="size-icon-sm animate-spin" aria-hidden="true" />
								) : (
									<Archive className="size-icon-sm" aria-hidden="true" />
								)}
							</Button>
						</span>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{termination.isPending ? t("shell.archivingSession") : t("shell.archiveSession")}
					</TooltipContent>
				</Tooltip>
			}
		/>
	) : undefined;

	const sessionCard = (
		<SessionCardView
			action={action}
			artifacts={
				interactive && onOpenArtifact ? (
					<BoardArtifactLinks artifacts={sessionDeliverables(session)} onOpen={onOpenArtifact} onOpenInspector={onOpenArtifacts} session={session} />
				) : undefined
			}
			branchAction={branchAction}
			branchLabel={branchPresentation.naming ? <BranchNamingLabel /> : placeLabel}
			branchIcon={<GitBranch aria-hidden="true" className="size-icon-2xs shrink-0" />}
			compact={compact}
			error={termination.error ?? undefined}
			externalLink={openPRFor ? SessionCardLink : ProductExternalLink}
			footer={
				<>
					{footer}
				</>
			}
			interactive={interactive}
			labels={{
				formatTime: formatTimeCompact,
				intakeIssue: (id) => t("shell.intakeIssue", { id }),
				issue: (id) => t("shell.issueLink", { id }),
				pr: hidePullRequestProgress ? { ...pullRequestLabels(t), progress: undefined } : pullRequestLabels(t),
				updatedAt: (timestamp: string) =>
					t("shell.lastMessageAt", { time: formatTimeCompact(timestamp) }),
			}}
			onOpen={onOpen}
			resource={resourcePresentation}
			overlay={terminationOverlay}
			prs={summaries.map((pr) => ({
				commentCount: pr.review.unresolvedBy.reduce((count, reviewer) => count + reviewer.count, 0),
				number: pr.number,
				reviewers: Array.from(
					new Map(
						pr.review.unresolvedBy.map((reviewer) => [reviewer.reviewerId, reviewer]),
					).values(),
				).map((reviewer) => ({
					avatarUrl: scmUserAvatarUrl(pr.provider, prBrowserUrl(pr), reviewer.reviewerId),
					id: reviewer.reviewerId,
				})),
				state: pr.state,
				url: prBrowserUrl(pr),
			}))}
			renderAvatar={(provider) => <AgentAvatar provider={provider} />}
			tag={
				harnessGrant || harnessDagNode?.status === "QUARANTINED" ? (
					<span className="inline-flex flex-wrap items-center gap-1">
						{harnessGrant ? <HarnessGrantBadge grant={harnessGrant} /> : null}
						{harnessDagNode?.status === "QUARANTINED" ? (
							<StudioQuarantinedBadge
								reason={harnessDagNode.blockReason}
								testId="board-card-quarantined-badge"
							/>
						) : null}
					</span>
				) : undefined
			}
			session={
				hideTerminatedStatus
					? hideTerminatedCardStatus(toBoardSessionPresentation(session, issue, harnessGrant, harnessReview))
					: toBoardSessionPresentation(session, issue, harnessGrant, harnessReview)
			}
			selected={selected}
			still={still}
			translate={translate}
		/>
	);
	const card = openPRFor ? <CardPRLinkContext.Provider value={openPRFor}>{sessionCard}</CardPRLinkContext.Provider> : sessionCard;
	if (!interactive) return card;
	return (
		<>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					{/* The menu opens on its final rows: its data is read when the pointer
					    rests on the card, or at once on a press or focus. */}
					<div
						onFocusCapture={() => prefetchEditorHandoffState(queryClient, session)}
						onPointerDownCapture={() => prefetchEditorHandoffState(queryClient, session)}
						onPointerEnter={() => {
							clearTimeout(menuPrefetchTimer.current);
							menuPrefetchTimer.current = setTimeout(() => prefetchEditorHandoffState(queryClient, session), 100);
						}}
						onPointerLeave={() => clearTimeout(menuPrefetchTimer.current)}
					>
						{card}
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent className="w-48">
					<SessionContextMenuItems
						onArchive={showTerminate ? () => {
							clearTerminateSessionState(queryClient, session.id, session.hostId);
							setConfirmOpen(true);
						} : undefined}
						onRename={() => setRenameOpen(true)}
						session={session}
					/>
				</ContextMenuContent>
			</ContextMenu>
			<SessionRenameDialog onOpenChange={setRenameOpen} open={renameOpen} session={session} />
		</>
	);
}

/** A card has no title to edit in place, so the board renames through a small dialog. */
function SessionRenameDialog({
	onOpenChange,
	open,
	session,
}: {
	onOpenChange: (open: boolean) => void;
	open: boolean;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const inputRef = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState(session.title);
	// Start each opening from the current title, but keep what is typed if the
	// title changes while the dialog is open.
	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) setDraft(session.title);
	}
	useEffect(() => {
		if (!open) return;
		// The confirm dialog focuses its button on open; the name field should win.
		const frame = requestAnimationFrame(() => inputRef.current?.select());
		return () => cancelAnimationFrame(frame);
	}, [open]);
	const name = draft.trim();
	// The card shows the new title as the dialog closes; a failure rolls it back
	// and says so in a toast.
	const save = () => {
		onOpenChange(false);
		void commitSessionRename(queryClient, session, name);
	};
	return (
		<ConfirmDialog
			confirmDisabled={!name}
			confirmLabel={t("shell.rename")}
			description={null}
			onConfirm={save}
			onOpenChange={onOpenChange}
			open={open}
			title={t("shell.renameSession", { title: session.title })}
		>
			<Input
				aria-label={t("shell.renameSession", { title: session.title })}
				maxLength={MAX_SESSION_DISPLAY_NAME_LEN}
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.nativeEvent.isComposing || !name) return;
					event.preventDefault();
					save();
				}}
				ref={inputRef}
				value={draft}
			/>
		</ConfirmDialog>
	);
}

export const BOARD_ARTIFACT_LIMIT = 2;
export const BOARD_ARTIFACT_EXPANDED_LIMIT = 10;
const BOARD_ARTIFACT_HOVER_DELAY = 300;

/** The session's most recently updated artifacts, newest first. */
export function latestSessionArtifacts(artifacts: SessionArtifact[], limit = BOARD_ARTIFACT_LIMIT): SessionArtifact[] {
	return [...artifacts]
		.sort(
			(a, b) =>
				(Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.path.localeCompare(b.path),
		)
		.slice(0, limit);
}

function BoardArtifactLinks({
	artifacts,
	onOpen,
	onOpenInspector,
	session,
}: {
	artifacts: SessionArtifact[];
	onOpen: (path: string) => void;
	onOpenInspector?: () => void;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	const [previewPath, setPreviewPath] = useState<string | null>(null);
	const suppressedPointer = useRef<{ x: number; y: number } | null>(null);
	const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const listId = useId();
	const reduceMotion = useReducedMotion();
	const cancelPendingPreview = () => {
		if (previewTimer.current !== null) clearTimeout(previewTimer.current);
		previewTimer.current = null;
	};
	useEffect(() => () => {
		if (previewTimer.current !== null) clearTimeout(previewTimer.current);
	}, []);
	if (artifacts.length === 0) return null;
	const sorted = latestSessionArtifacts(artifacts, BOARD_ARTIFACT_EXPANDED_LIMIT);
	const latest = sorted.slice(0, expanded ? BOARD_ARTIFACT_EXPANDED_LIMIT : BOARD_ARTIFACT_LIMIT);
	return (
		<div
			className="flex min-w-0 flex-col gap-0.5 font-sans text-2xs"
			data-testid="board-session-artifacts"
			onPointerLeave={() => {
				cancelPendingPreview();
				suppressedPointer.current = null;
			}}
		>
			<div className="flex min-w-0 flex-col" id={listId}>
				<AnimatePresence initial={false}>
					{latest.map((artifact) => (
						<motion.div
							key={artifact.path}
							initial={{ height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1 }}
							exit={{ height: 0, opacity: 0 }}
							transition={{ duration: reduceMotion ? 0 : MOTION_S.moderate, ease: EASE_OUT }}
							className="flex min-w-0 flex-col overflow-hidden"
						>
							<HoverCard
								openDelay={BOARD_ARTIFACT_HOVER_DELAY}
								open={previewPath === artifact.path}
								onOpenChange={(open) => {
									if (open && !suppressedPointer.current) setPreviewPath(artifact.path);
									else if (!open) setPreviewPath((current) => current === artifact.path ? null : current);
								}}
							>
								<HoverCardTrigger asChild>
									<Pressable
										aria-label={t("shell.openArtifactNamed", { name: artifact.name })}
										data-telemetry-id="board.artifact_link"
										className="flex min-w-0 max-w-full items-center gap-1.5 self-start rounded-sm py-0.5 text-foreground hover:underline"
										onFocus={() => {
											cancelPendingPreview();
											suppressedPointer.current = null;
										}}
										onPointerLeave={cancelPendingPreview}
										onPointerMove={(event) => {
											const pointer = suppressedPointer.current;
											if (!pointer) return;
											cancelPendingPreview();
											if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 4) return;
											previewTimer.current = setTimeout(() => {
												previewTimer.current = null;
												suppressedPointer.current = null;
												setPreviewPath(artifact.path);
											}, BOARD_ARTIFACT_HOVER_DELAY);
										}}
										onClick={(event) => {
											event.stopPropagation();
											onOpen(artifact.path);
										}}
										type="button"
									>
										<File aria-hidden="true" className="size-icon-2xs shrink-0 text-muted-foreground" />
										<span className="-my-[0.15em] truncate py-[0.15em] leading-none">{artifact.name}</span>
									</Pressable>
								</HoverCardTrigger>
								<ArtifactPreviewCard artifact={artifact} session={session} />
							</HoverCard>
						</motion.div>
					))}
				</AnimatePresence>
			</div>
			{artifacts.length > BOARD_ARTIFACT_LIMIT ? (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
					<Pressable
						data-telemetry-id="board.artifact_list_toggle"
						aria-controls={listId}
						aria-expanded={expanded}
						className="self-start rounded-sm py-0.5 text-muted-foreground hover:text-foreground hover:underline"
						onClick={(event) => {
							event.stopPropagation();
							cancelPendingPreview();
							suppressedPointer.current = { x: event.clientX, y: event.clientY };
							setPreviewPath(null);
							setExpanded(!expanded);
						}}
						type="button"
					>
						{expanded ? t("shell.showLess") : t("shell.moreArtifacts", { count: artifacts.length - BOARD_ARTIFACT_LIMIT })}
					</Pressable>
					{expanded && artifacts.length > BOARD_ARTIFACT_EXPANDED_LIMIT && onOpenInspector ? (
						<Pressable
							data-telemetry-id="board.open_artifacts"
							className="rounded-sm py-0.5 text-muted-foreground hover:text-foreground hover:underline"
							onClick={(event) => {
								event.stopPropagation();
								onOpenInspector();
							}}
							type="button"
						>
							{t("shell.openArtifactsInInspector")}
						</Pressable>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function hideTerminatedCardStatus(session: BoardSessionPresentation): BoardSessionPresentation {
	const terminated =
		session.displayStatus === "Terminated" ||
		(session.status === "terminated" && !session.displayStatus);
	if (!terminated) return session;
	return {
		...session,
		displayStatus: undefined,
		// No red tint either: the card reads like every other ended session.
		plainSurface: true,
		statusPresentation: {
			className: "hidden",
			indicatorClassName: "hidden",
			label: "",
			tone: "transparent",
		},
	};
}

function pullRequestLabels(t: TFunction): BoardPullRequestLabels {
	return {
		more: (count) => t("pr.checks.more", { count }),
		progress: (progress) => pullRequestProgressLabel(progress, t),
		short: t("pr.short"),
		showLess: t("shell.showLess"),
		states: {
			closed: t("pr.state.closed"),
			draft: t("pr.state.draft"),
			merged: t("pr.state.merged"),
			open: t("pr.state.open"),
		},
	};
}

function pullRequestProgressLabel(
	{ closed, draft, merged, open, total }: BoardPullRequestProgress,
	t: TFunction,
): string {
	return [
		t("pr.progress.merged", { count: total, merged }),
		open > 0 ? t("pr.progress.open", { count: open }) : undefined,
		draft > 0 ? t("pr.progress.draft", { count: draft }) : undefined,
		closed > 0 ? t("pr.progress.closed", { count: closed }) : undefined,
	]
		.filter((part): part is string => part !== undefined)
		.join(" · ");
}

/** "1.4 GB · 82%" while working, just "240 MB" while idle: an idle agent is
 * always at 0% and printing it is noise. */
function toResourcePresentation(
	memory: SessionMemoryReading | undefined,
	working: boolean,
	tone: ChipTone | undefined,
	t: TFunction,
): (BoardUsagePresentation & { tone?: ChipTone }) | undefined {
	if (!memory || memory.rssBytes <= 0) return undefined;
	const size = formatMemory(memory.rssBytes);
	if (!working) {
		return { accessibleLabel: t("shell.sessionMemoryAria", { size }), compactLabel: size, tone };
	}
	const cpu = formatCPU(memory.cpuPercent);
	return {
		accessibleLabel: t("shell.sessionResourceAria", { size, cpu }),
		compactLabel: `${size} · ${cpu}`,
		tone,
	};
}

/**
 * Permanently deletes an archived session. A worktree still on disk is cleaned
 * up first the way session cleanup does it, never forced: uncommitted work
 * refuses the delete, and the dialog says why.
 */
function ArchiveDeleteButton({
	isDisabled,
	onRequest,
	session,
}: {
	isDisabled: boolean;
	/** When set, the host shows the confirm instead of this button. */
	onRequest?: () => void;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	return (
		<>
			<Tooltip>
				<TooltipTrigger asChild>
					<span className="inline-flex">
						<Button
							aria-label={t("shell.deleteSessionNamed", { title: session.title })}
							className="size-control-board-sm"
							size="none"
							variant="destructive-ghost"
							disabled={isDisabled}
							onClick={(event) => {
								event.stopPropagation();
								if (onRequest) onRequest();
								else setOpen(true);
							}}
							type="button"
						>
							<Trash2 className="size-icon-md" aria-hidden="true" />
						</Button>
					</span>
				</TooltipTrigger>
				<TooltipContent side="top">{t("shell.deleteSession")}</TooltipContent>
			</Tooltip>
			{onRequest ? null : <DeleteArchivedSessionDialog onOpenChange={setOpen} open={open} session={session} />}
		</>
	);
}

/** The confirm behind every "delete permanently" on an archived session. */
export function DeleteArchivedSessionDialog({
	onDeleted,
	onOpenChange,
	open,
	session,
}: {
	onDeleted?: () => void;
	onOpenChange: (open: boolean) => void;
	open: boolean;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const [deleting, setDeleting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [deleteArtifacts, setDeleteArtifacts] = useState(false);
	// Each opening starts without the last attempt's error, keeping the artifacts.
	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) {
			setError(null);
			setDeleteArtifacts(false);
		}
	}
	const released = session.workspaceCleanup === "removed" || session.workspaceCleanup === "not_applicable";
	// This computer's session keeps its artifacts unless the box is checked;
	// they stay on the Artifacts page. A remote host's are deleted with it.
	const keepable = !session.hostId;
	const artifactCount = sessionDeliverables(session).length;
	const checkboxId = useId();
	// An empty or stale list is no proof the folder is empty; the daemon deletes
	// a session without files plainly.
	const keeping = keepable && !deleteArtifacts;
	const confirmDelete = async () => {
		setDeleting(true);
		setError(null);
		try {
			const { error: deleteError } = await (session.hostId ? clientForHost(session.hostId) : apiClient).DELETE("/api/v1/sessions/{sessionId}", {
				params: { path: { sessionId: session.id }, query: { cleanup: true, ...(keeping ? { keepArtifacts: true } : {}) } },
			});
			if (deleteError) {
				setError(apiErrorMessage(deleteError, t("deleteSession.failed")));
				return;
			}
			onOpenChange(false);
			onDeleted?.();
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: workspaceQueryKeyForHost(session.hostId) }),
				...(keepable ? [queryClient.invalidateQueries({ queryKey: keptArtifactsQueryKey })] : []),
			]);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("deleteSession.failed"));
		} finally {
			setDeleting(false);
		}
	};
	const body = keepable
		? released ? t("deleteSession.bodyKeep") : t("deleteSession.bodyKeepCleanup")
		: released ? t("deleteSession.body") : t("deleteSession.bodyCleanup");
	return (
		<ConfirmDialog
			busy={deleting}
			confirmAriaLabel={t("deleteSession.confirmAria")}
			confirmLabel={deleting ? t("deleteSession.deleting") : t("deleteSession.confirm")}
			description={body}
			destructive
			error={error}
			onConfirm={() => void confirmDelete()}
			onOpenChange={onOpenChange}
			open={open}
			title={t("deleteSession.dialog")}
		>
			{keepable && artifactCount > 0 ? (
				<div className="flex items-start gap-2">
					<Checkbox
						id={checkboxId}
						className="mt-0.5"
						checked={deleteArtifacts}
						onCheckedChange={(next) => setDeleteArtifacts(next === true)}
					/>
					<div className="min-w-0 text-control leading-5">
						<label htmlFor={checkboxId} className="text-foreground">
							{t("deleteSession.deleteArtifacts", { count: artifactCount })}
						</label>
						<p className="text-settings-muted">
							{deleteArtifacts
								? t("deleteSession.deleteArtifactsHint", { count: artifactCount })
								: t("deleteSession.keepArtifactsHint", { count: artifactCount })}
						</p>
					</div>
				</div>
			) : null}
		</ConfirmDialog>
	);
}

function ArchiveRestoreButton({
	label,
	onClick,
	isRestoring,
	isDisabled,
}: {
	label: string;
	onClick: (event: MouseEvent<HTMLButtonElement>) => void;
	isRestoring: boolean;
	isDisabled: boolean;
}) {
	const { t } = useTranslation();
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="inline-flex">
					<Button
						aria-label={label}
						className="size-control-board-sm"
						size="none"
						variant="quiet"
						disabled={isDisabled}
						onClick={onClick}
						type="button"
					>
						<RotateCcw className={cn("size-icon-md", isRestoring && "animate-spin")} aria-hidden="true" />
					</Button>
				</span>
			</TooltipTrigger>
			<TooltipContent side="top">
				{isRestoring ? t("shell.restoringSession") : t("shell.restoreSession")}
			</TooltipContent>
		</Tooltip>
	);
}

function ArchiveRestoreError({ message }: { message?: string }) {
	return message ? (
		<div className="border-t border-border px-2 py-1.5 text-2xs text-destructive" role="alert">
			{message}
		</div>
	) : null;
}

function CopyActionButton({
	copiedLabel,
	copyLabel,
	value,
}: {
	copiedLabel: string;
	copyLabel: string;
	value: string;
}) {
	const [copied, setCopied] = useState(false);
	const copiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (copiedTimeoutRef.current !== null) clearTimeout(copiedTimeoutRef.current);
		},
		[],
	);
	const buttonLabel = copied ? copiedLabel : copyLabel;
	const copyValue = async (event: MouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		try {
			await aoBridge.clipboard.writeText(value);
		} catch {
			return;
		}
		setCopied(true);
		if (copiedTimeoutRef.current !== null) clearTimeout(copiedTimeoutRef.current);
		copiedTimeoutRef.current = setTimeout(() => {
			setCopied(false);
			copiedTimeoutRef.current = null;
		}, 1_500);
	};
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					aria-label={buttonLabel}
					className="size-4 rounded-sm"
					size="none"
					variant="quiet"
					onClick={(event) => void copyValue(event)}
					type="button"
				>
					{copied ? (
						<Check className="size-icon-2xs text-success" aria-hidden="true" />
					) : (
						<Copy className="size-icon-2xs" aria-hidden="true" />
					)}
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom">{buttonLabel}</TooltipContent>
		</Tooltip>
	);
}
