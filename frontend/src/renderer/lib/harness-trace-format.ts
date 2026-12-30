import { useEffect, useMemo, useState } from "react";
import {
	normalizeHarnessRoleName,
	type EscapeHatchDetails,
	type HarnessBatchTrace,
	type HarnessBlockedCode,
	type HarnessResourceLease,
	type HarnessReviewSnapshot,
	type HarnessRoleConfig,
} from "./harness-grant-api";
import { QUARANTINED_BADGE_CLASSES } from "../components/HarnessStudioSharedBadges";

/** The kinds of lines that the filter over the timeline offers, with the names the daemon writes (`batch_trace.go`). */
export const TRACE_STEP_KINDS = [
	"BATCH_START", "PHASE_START", "PHASE_COMPLETE", "PHASE_PAUSED_STEP", "NODE_START",
	"SPEC_QA", "EXECUTOR_TURN", "PROTECTED_PATH_GATE", "SCOPE_GATE", "SLICE_LIMIT_GATE",
	"LINT_TEST", "ANTIMOCK_GATE", "EVIDENCE_CHECK", "QA_VERDICT", "REAL_APP_UAT",
	"CTO_ARBITRATION", "ESCAPE_HATCH", "RED_TEAM_ROUND", "RELEASE_DISTILL",
	"NODE_QUARANTINED", "TASK_RESTORED", "NODE_REPLAY", "BATCH_END",
] as const;

export type GateHighlightKind =
	| "protected_path"
	| "antimock_producer"
	| "escape_hatch"
	| "slice_limit"
	| "quarantined"
	| null;

export function formatDurationMs(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0ms";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function traceStatusPillClasses(status: string): string {
	switch (status.trim().toUpperCase()) {
		case "PASS":
		case "COMPLETED":
			return "border-emerald-600/40 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400/40 dark:text-emerald-200";
		case "FAIL":
			return "border-rose-600/45 bg-rose-500/15 text-rose-950 dark:border-rose-400/45 dark:text-rose-200";
		case "WARN":
		case "PAUSED":
		case "TIMED_OUT":
		case "BUDGET_EXCEEDED":
			return "border-amber-600/45 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:text-amber-200";
		case "BLOCKED":
			return "border-indigo-500/45 bg-indigo-500/12 text-indigo-950 dark:border-indigo-400/45 dark:text-indigo-200";
		case "QUARANTINED":
			return QUARANTINED_BADGE_CLASSES;
		case "STARTED":
			return "border-sky-600/40 bg-sky-500/15 text-sky-950 dark:border-sky-400/40 dark:text-sky-200";
		default:
			return "border-border bg-background/70 text-muted-foreground";
	}
}

export function detectTraceGateHighlight(trace: HarnessBatchTrace): GateHighlightKind {
	const step = trace.stepKind.trim().toUpperCase();
	const st = trace.status.trim().toUpperCase();
	const raw = JSON.stringify(trace.payload ?? trace.payloadJson ?? "");
	if (step === "PROTECTED_PATH_GATE" || raw.includes("PROTECTED_VERIFICATION_MODIFIED")) {
		return "protected_path";
	}
	if (
		raw.includes("ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER") ||
		((step === "ANTIMOCK_GATE" || step === "EVIDENCE_CHECK") && (st === "FAIL" || st === "BLOCKED"))
	) {
		return "antimock_producer";
	}
	if (step === "ESCAPE_HATCH") return "escape_hatch";
	if (step === "SLICE_LIMIT_GATE") return "slice_limit";
	if (step === "NODE_QUARANTINED" || st === "QUARANTINED") return "quarantined";
	return null;
}

export function traceGateContainerClasses(kind: GateHighlightKind): string {
	switch (kind) {
		case "protected_path":
		case "antimock_producer":
			return "border-rose-600/45 bg-rose-500/8 dark:border-rose-400/45";
		case "escape_hatch":
			return "border-indigo-500/45 bg-indigo-500/8 dark:border-indigo-400/45";
		case "slice_limit":
			return "border-amber-600/45 bg-amber-500/8 dark:border-amber-400/45";
		case "quarantined":
			return "border-rose-600/45 bg-amber-500/10 dark:border-amber-400/45";
		default:
			return "border-border bg-background/70";
	}
}

/**
 * The details below a line of the timeline, in words for the Owner: code, reason, names of files, size of the change. Fields
 * that are not listed here are not shown.
 */
export function summarizeTracePayload(payload?: Record<string, unknown>): string[] {
	if (!payload) return [];
	const lines: string[] = [];
	const strKeys = [
		["code", "Mã"], ["errorCode", "Mã lỗi"], ["summary", "Tóm tắt"], ["reason", "Lý do"],
		["error", "Lỗi"], ["missingPrerequisite", "Điều kiện còn thiếu"],
		["producer", "Nguồn bằng chứng"], ["note", "Ghi chú"],
	] as const;
	for (const [key, label] of strKeys) {
		const val = payload[key];
		if (typeof val === "string" && val.trim()) lines.push(`${label}: ${val.trim()}`);
	}
	const listKeys = [
		["protectedFiles", "Tệp kiểm định bị chạm"], ["violatingFiles", "Tệp vi phạm"],
		["attemptedSteps", "Các bước đã thử"], ["evidencePaths", "Bằng chứng đính kèm"],
		["filesUnfinished", "Tệp đang bị khóa"], ["filesNotPutBack", "Không trả lại được, vì không có bản sao"],
		["filesLeft", "Tệp mới để nguyên, vì tên giống tệp bí mật"], ["filesRemoved", "Tệp đã xóa"],
		["filesPutBack", "Tệp đã trả lại"], ["commitsLeftBehind", "Commit còn lại trong Git"],
	] as const;
	for (const [key, label] of listKeys) {
		const val = payload[key];
		if (Array.isArray(val) && val.length > 0) lines.push(`${label}: ${val.map(String).join(", ")}`);
	}
	if (typeof payload.filesChanged === "number" || typeof payload.diffLines === "number") {
		const parts: string[] = [];
		if (typeof payload.filesChanged === "number") parts.push(`${payload.filesChanged} tệp`);
		if (typeof payload.diffLines === "number") parts.push(`${payload.diffLines} dòng diff`);
		if (typeof payload.enforcement === "string" && payload.enforcement) {
			parts.push(`chế độ ${payload.enforcement}`);
		}
		lines.push(`Kích thước lát cắt: ${parts.join(" · ")}`);
	}
	return lines;
}

export function isReplayableTrace(trace: HarnessBatchTrace): boolean {
	if (!trace.nodeId && trace.phaseNo <= 0) return false;
	const status = trace.status.trim().toUpperCase();
	const step = trace.stepKind.trim().toUpperCase();
	return (
		status === "FAIL" || status === "BLOCKED" || status === "QUARANTINED" || status === "PAUSED" ||
		step === "NODE_QUARANTINED" || step === "ESCAPE_HATCH" || step === "PHASE_PAUSED_STEP"
	);
}

const MAX_LEASE_TIMEOUT_MS = 2_147_483_000;
const ROLE_SLOTS = [
	{ key: "ORCHESTRATOR", label: "Orchestrator" },
	{ key: "EXECUTOR", label: "Executor" },
	{ key: "TESTER", label: "QA" },
	{ key: "RED_TEAM", label: "Red-Team" },
	{ key: "CTO", label: "CTO" },
] as const;

export function useLeaseExpiryNow(leases: ReadonlyArray<HarnessResourceLease>): number {
	const [nowMs, setNowMs] = useState(() => Date.now());
	const nextExpiryMs = useMemo(() => {
		let earliest = Number.POSITIVE_INFINITY;
		for (const lease of leases) {
			if (!lease.holderSessionId?.trim() || !lease.expiresAt) continue;
			const exp = Date.parse(lease.expiresAt);
			if (!Number.isNaN(exp) && exp > nowMs && exp < earliest) earliest = exp;
		}
		return Number.isFinite(earliest) ? earliest : null;
	}, [leases, nowMs]);

	useEffect(() => {
		if (nextExpiryMs === null) return;
		const delay = nextExpiryMs - Date.now();
		if (delay <= 0) {
			setNowMs(Date.now());
			return;
		}
		if (delay > MAX_LEASE_TIMEOUT_MS) return;
		const timer = setTimeout(() => setNowMs(Date.now()), delay + 50);
		return () => clearTimeout(timer);
	}, [nextExpiryMs]);
	return nowMs;
}

export function formatRemainingCountdown(deadlineAt: string, nowMs: number): string | null {
	const deadlineMs = Date.parse(deadlineAt);
	if (Number.isNaN(deadlineMs)) return null;
	const diffSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${pad(Math.floor(diffSeconds / 3600))}:${pad(Math.floor((diffSeconds % 3600) / 60))}:${pad(diffSeconds % 60)}`;
}

export function resolveUnifiedRoleSummary(projectId: string, configs: HarnessRoleConfig[]) {
	const byRole = new Map<string, HarnessRoleConfig>();
	for (const cfg of configs) {
		const roleKey = normalizeHarnessRoleName(cfg.role);
		if (cfg.scopeType === "PROJECT" && cfg.scopeId === projectId) byRole.set(roleKey, cfg);
		else if (cfg.scopeType === "APP" && !byRole.has(roleKey)) byRole.set(roleKey, cfg);
		else if (!byRole.has(roleKey)) byRole.set(roleKey, cfg);
	}
	return ROLE_SLOTS.filter((slot) => slot.key !== "RED_TEAM" || byRole.has("RED_TEAM")).map(
		(slot) => {
			const cfg = byRole.get(slot.key);
			const base = cfg ? [cfg.provider, cfg.model].filter(Boolean).join(" / ") : "";
			return {
				label: slot.label,
				value: !base ? "Mặc định" : cfg?.effort ? `${base} (${cfg.effort})` : base,
			};
		},
	);
}

const ESCAPE_CODE_REGEX = /^\[(ENV_BLOCKED|SPEC_AMBIGUOUS|NEEDS_CLARIFICATION)\]\s*(.*)$/i;
const MISSING_SUFFIX_REGEX = /\(missing:\s*([^)]+)\)/i;

export function extractEscapeHatchDetails(
	review?: HarnessReviewSnapshot | null,
	traces?: ReadonlyArray<HarnessBatchTrace>,
): EscapeHatchDetails | null {
	const tr = traces?.slice().reverse().find((item) => item.stepKind.toUpperCase() === "ESCAPE_HATCH");
	const summaryVal = tr?.payload?.summary;
	if (tr?.payload && typeof summaryVal === "string" && summaryVal.trim()) {
		const p = tr.payload;
		const cleanList = (v: unknown) =>
			Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && Boolean(s.trim())) : [];
		return {
			code: (typeof p.code === "string" && p.code.trim() ? p.code.trim().toUpperCase() : "ENV_BLOCKED") as HarnessBlockedCode,
			summary: summaryVal.trim(),
			...(typeof p.missingPrerequisite === "string" && p.missingPrerequisite.trim()
				? { missingPrerequisite: p.missingPrerequisite.trim() }
				: {}),
			attemptedSteps: cleanList(p.attemptedSteps),
			evidencePaths: cleanList(p.evidencePaths),
		};
	}
	const raw = review?.state?.needsYouReason?.trim() || review?.rounds?.at(-1)?.summary?.trim() || "";
	if (!raw) return null;
	const match = raw.match(ESCAPE_CODE_REGEX);
	const code = (match?.[1]?.toUpperCase() ?? "ENV_BLOCKED") as HarnessBlockedCode;
	let body = (match?.[2] ?? raw).replace(/\s*·\s*Xử lý:.*$/i, "").trim();
	const missingMatch = body.match(MISSING_SUFFIX_REGEX);
	const missingPrerequisite = missingMatch?.[1]?.trim();
	if (missingMatch) body = body.replace(MISSING_SUFFIX_REGEX, "").trim();
	return {
		code,
		summary: body || raw,
		...(missingPrerequisite ? { missingPrerequisite } : {}),
		attemptedSteps: [],
		evidencePaths: [],
	};
}
