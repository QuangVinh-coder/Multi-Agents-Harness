import type { WorkspaceSession } from "../types/workspace";
import type { HarnessDagNode } from "./harness-studio-types";
import {
	effectiveReviewStage,
	isHarnessQABlocked,
	isHarnessReviewLoopActive,
	type HarnessApprovalStatus,
	type HarnessFullAutoItem,
	type HarnessGrant,
	type HarnessReviewSnapshot,
} from "./harness-types";

export function harnessStatusLabel(status: HarnessApprovalStatus): string {
	switch (status) {
		case "PENDING_APPROVAL":
			return "Chờ duyệt Harness · Owner";
		case "APPROVED_WAITING_RUN":
			return "Đã duyệt · Chờ chạy";
		case "RUNNING":
			return "Working";
		case "REJECTED":
			return "Từ chối Grant";
	}
}

export function isStructuredBlockerReason(reason?: string): boolean {
	const trimmed = reason?.trim() ?? "";
	if (!trimmed) return false;
	return /^\[[^\]]+\]/.test(trimmed) || trimmed.includes("Xử lý:");
}

export function isMissingConfigOrPermissionReason(reason?: string): boolean {
	const trimmed = reason?.trim().toLowerCase() ?? "";
	if (!trimmed) return false;
	return (
		trimmed.includes("thiếu cấu hình") ||
		trimmed.includes("thiếu quyền") ||
		trimmed.includes("missing connector") ||
		trimmed.includes("missing config") ||
		trimmed.includes("missing credential") ||
		trimmed.includes("missing permission") ||
		trimmed.includes("missing token") ||
		trimmed.includes("missing key") ||
		trimmed.includes("missing api") ||
		trimmed.includes("permission denied") ||
		trimmed.includes("unauthorized") ||
		trimmed.includes("forbidden") ||
		trimmed.includes("not configured") ||
		trimmed.includes("role config")
	);
}

export function isHarnessBlockerDisplayStatus(displayStatus?: string): boolean {
	const trimmed = displayStatus?.trim() ?? "";
	if (!trimmed) return false;
	return (
		trimmed.startsWith("QUARANTINED") ||
		trimmed.startsWith("Needs you") ||
		trimmed.startsWith("Thiếu cấu hình/quyền") ||
		trimmed.startsWith("QA lỗi") ||
		trimmed.startsWith("Cần kiểm lại") ||
		isStructuredBlockerReason(trimmed)
	);
}

export function isBlockedWithEvidenceDisplayStatus(displayStatus?: string): boolean {
	const trimmed = displayStatus?.trim() ?? "";
	return (
		trimmed.startsWith("Cần quyết định") ||
		/^\[(ENV_BLOCKED|SPEC_AMBIGUOUS|NEEDS_CLARIFICATION)\]/i.test(trimmed)
	);
}

export function formatBlockedWithEvidenceDisplayStatus(review?: HarnessReviewSnapshot): string {
	const raw =
		review?.state?.needsYouReason?.trim() ||
		review?.rounds?.at(-1)?.summary?.trim() ||
		"";
	if (!raw) return "Cần quyết định · Blocked with evidence";
	const clean = raw.replace(/\s+/g, " ");
	return clean.startsWith("Cần quyết định") ? clean : `Cần quyết định · ${clean}`;
}

export function formatQuarantinedDisplayStatus(reason?: string): string {
	const trimmed = reason?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) return "QUARANTINED";
	return trimmed.startsWith("QUARANTINED") ? trimmed : `QUARANTINED · ${trimmed}`;
}

export function formatNeedsYouDisplayStatus(reason?: string): string {
	const trimmed = reason?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) {
		return "Needs you";
	}
	if (isStructuredBlockerReason(trimmed)) {
		return trimmed;
	}
	if (isMissingConfigOrPermissionReason(trimmed)) {
		return trimmed.startsWith("Thiếu cấu hình/quyền")
			? trimmed
			: `Thiếu cấu hình/quyền · Owner · ${trimmed}`;
	}
	return `Needs you · ${trimmed}`;
}

export function formatHarnessQaFailStatus(summary?: string): string {
	const trimmed = summary?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) {
		return "QA lỗi";
	}
	if (isStructuredBlockerReason(trimmed)) {
		return trimmed;
	}
	return trimmed.startsWith("QA lỗi") ? trimmed : `QA lỗi · ${trimmed}`;
}

export function formatHarnessReviewBlocker(review?: HarnessReviewSnapshot): string {
	const reason = review?.state?.needsYouReason?.trim() ?? "";
	if (isStructuredBlockerReason(reason)) {
		return formatNeedsYouDisplayStatus(reason);
	}
	if (isMissingConfigOrPermissionReason(reason)) {
		return formatNeedsYouDisplayStatus(reason);
	}
	return formatNeedsYouDisplayStatus(isHarnessQABlocked(review) ? `QA chưa kiểm xong · ${reason}` : reason);
}

function hasPendingAccept(session: WorkspaceSession): boolean {
	return session.activity?.state === "waiting_input" || session.activity?.state === "blocked";
}

export function qaFailReason(review: HarnessReviewSnapshot | undefined, stage: string): string {
	const explicit = review?.state?.needsYouReason?.trim();
	if (explicit) return explicit;
	const rounds = review?.rounds ?? [];
	for (let i = rounds.length - 1; i >= 0; i -= 1) {
		const round = rounds[i];
		if (
			round &&
			(round.status === "QA_FAIL" || round.status === "REDTEAM_FAIL" || round.status === "FAIL")
		) {
			if (round.summary?.trim()) return round.summary.trim();
			const firstFinding = round.findings?.[0];
			const findingText =
				firstFinding?.attackVector?.trim() ||
				firstFinding?.message?.trim() ||
				firstFinding?.evidence?.trim() ||
				firstFinding?.acId?.trim();
			if (findingText) return findingText;
		}
	}
	return stage === "QA_FAIL" || stage === "REDTEAM_FAIL" || stage === "CTO_ARBITRATION" ? "" : stage;
}

function applyReviewStageToSession(
	session: WorkspaceSession,
	stage: string,
	review?: HarnessReviewSnapshot,
	waitingOn?: string,
	approvalStatus?: HarnessApprovalStatus,
): WorkspaceSession | undefined {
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
				...session,
				kanbanColumn: "validating",
				status: "working",
				displayStatus: "Verifying",
			};
		case "EXECUTOR_FIX":
			return {
				...session,
				kanbanColumn: "building",
				status: "working",
				displayStatus: "Working",
			};
		case "BLOCKED_WITH_EVIDENCE":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatBlockedWithEvidenceDisplayStatus(review),
			};
		case "NEEDS_YOU":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatHarnessReviewBlocker(review),
			};
		case "QUARANTINED": {
			const qReason =
				review?.state?.needsYouReason?.trim() ||
				review?.rounds?.at(-1)?.summary?.trim() ||
				"";
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatQuarantinedDisplayStatus(qReason),
			};
		}
		case "STALE":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: "Cần kiểm lại · mã thay đổi",
			};
		case "CTO_ARBITRATION":
		case "REDTEAM_FAIL":
		case "QA_FAIL":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatHarnessQaFailStatus(qaFailReason(review, stage)),
			};
		case "QA_PASS":
			return {
				...session,
				kanbanColumn: "ready",
				status: "idle",
				displayStatus: "Ready",
			};
		default:
			if (waitingOn?.trim()) {
				return {
					...session,
					kanbanColumn: "building",
					status: "idle",
					displayStatus: `Chờ ${waitingOn.trim()}`,
				};
			}
			if (approvalStatus === "APPROVED_WAITING_RUN") {
				return {
					...session,
					kanbanColumn: "building",
					status: "idle",
					displayStatus: "Đã duyệt · Chờ chạy",
				};
			}
			return undefined;
	}
}

export function applyHarnessGrantToSession(
	session: WorkspaceSession,
	grant?: HarnessGrant,
	review?: HarnessReviewSnapshot,
	waitingOn?: string,
	batchItem?: HarnessFullAutoItem,
	dagNode?: Pick<HarnessDagNode, "id" | "status" | "blockReason" | "updatedAt">,
): WorkspaceSession {
	if (session.isTerminated) {
		return session;
	}
	const stage = effectiveReviewStage(review?.state);
	if (hasPendingAccept(session)) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: "Chờ thao tác trong chat",
		};
	}
	const hasActiveReviewRun = Boolean(review?.state?.activeRunId?.trim()) || isHarnessReviewLoopActive(review?.state);
	const isReviewPassed = stage === "QA_PASS" || review?.state?.reviewStatus === "QA_PASS";
	if (dagNode?.status === "QUARANTINED" && !hasActiveReviewRun && !isReviewPassed) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: formatQuarantinedDisplayStatus(dagNode.blockReason),
		};
	}
	if (
		dagNode?.status === "BLOCKED" &&
		dagNode.blockReason?.trim() &&
		!hasActiveReviewRun &&
		!isReviewPassed &&
		grant?.approvalStatus !== "PENDING_APPROVAL" &&
		grant?.approvalStatus !== "REJECTED"
	) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: isHarnessQABlocked(review)
				? formatHarnessReviewBlocker(review)
				: formatNeedsYouDisplayStatus(dagNode.blockReason),
		};
	}
	if (
		(batchItem?.status === "QUARANTINED" ||
			(batchItem?.status === "BLOCKED" && batchItem.blockReason?.trim())) &&
		!hasActiveReviewRun &&
		!isReviewPassed &&
		grant?.approvalStatus !== "PENDING_APPROVAL" &&
		grant?.approvalStatus !== "REJECTED" &&
		(!review?.state?.updatedAt || Date.parse(batchItem.updatedAt) >= Date.parse(review.state.updatedAt))
	) {
		const rawBlockReason = batchItem.blockReason?.trim() ?? "";
		const isBatchQuarantined =
			batchItem.status === "QUARANTINED" || /^\[QUARANTINED\]/i.test(rawBlockReason);
		if (isBatchQuarantined) {
			const cleaned = rawBlockReason.replace(/^\[QUARANTINED\]\s*/i, "");
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatQuarantinedDisplayStatus(cleaned),
			};
		}
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: isHarnessQABlocked(review)
				? formatHarnessReviewBlocker(review)
				: formatNeedsYouDisplayStatus(rawBlockReason),
		};
	}
	if (!grant) {
		const mapped = applyReviewStageToSession(session, stage, review, waitingOn);
		return mapped ?? session;
	}
	switch (grant.approvalStatus) {
		case "PENDING_APPROVAL":
			if (stage === "BLOCKED_WITH_EVIDENCE") {
				return {
					...session,
					kanbanColumn: "needs_review",
					status: "needs_input",
					displayStatus: formatBlockedWithEvidenceDisplayStatus(review),
				};
			}
			if (stage === "NEEDS_YOU") {
				return {
					...session,
					kanbanColumn: "needs_review",
					status: "needs_input",
					displayStatus: formatHarnessReviewBlocker(review),
				};
			}
			if (session.activity?.state === "active" || session.status === "working") {
				return {
					...session,
					kanbanColumn: "building",
					status: "working",
					displayStatus: "Working",
				};
			}
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: "Chờ duyệt Harness · Owner",
			};
		case "REJECTED":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "exited",
				displayStatus: "Từ chối Grant",
			};
		case "APPROVED_WAITING_RUN":
		case "RUNNING": {
			const mapped = applyReviewStageToSession(session, stage, review, waitingOn, grant.approvalStatus);
			if (mapped) return mapped;
			return {
				...session,
				kanbanColumn: "building",
				status: "working",
				displayStatus: "Working",
			};
		}
	}
}
