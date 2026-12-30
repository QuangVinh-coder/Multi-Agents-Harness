import {
	CheckCircle2, CircleHelp, Clock, Layers, Pause, Play, ShieldAlert, ShieldCheck, User, Zap,
} from "@/components/app-icons";
import type {
	HarnessBlockedCode, HarnessEvidenceProducer, HarnessUnifiedRunMode,
	HarnessUnifiedRunPreset, HarnessUnifiedRunStatus,
} from "../lib/harness-grant-api";

export const QUARANTINED_BADGE_CLASSES =
	"border-rose-600/50 bg-amber-500/15 text-rose-950 dark:border-amber-400/55 dark:bg-rose-500/20 dark:text-amber-100";

export function StudioQuarantinedBadge({
	count,
	reason,
	testId,
	title,
}: {
	count?: number;
	reason?: string;
	testId?: string;
	title?: string;
}) {
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none ${QUARANTINED_BADGE_CLASSES}`}
			data-testid={testId}
			data-node-status="QUARANTINED"
			title={title ?? reason}
		>
			<ShieldAlert className="size-2.5 shrink-0" aria-hidden="true" />
			<span>{typeof count === "number" ? `QUARANTINED · ${count}` : "QUARANTINED"}</span>
		</span>
	);
}

export function EvidenceProducerBadge({
	producer,
	testId,
}: {
	producer?: HarnessEvidenceProducer;
	testId?: string;
}) {
	const norm = (producer ?? "executor").trim().toLowerCase();
	if (norm === "harness_runner") {
		return (
			<span
				className="inline-flex items-center gap-1 rounded border border-emerald-600/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-950 dark:border-emerald-400/45 dark:text-emerald-200"
				data-testid={testId}
				data-evidence-producer="harness_runner"
				title="Bằng chứng do Go Daemon Harness Runner trực tiếp sinh và hash SHA-256 (tin cậy Lớp 2)."
			>
				<ShieldCheck className="size-2.5 shrink-0" aria-hidden="true" />
				<span>Runner Verified</span>
			</span>
		);
	}
	if (norm === "independent_qa") {
		return (
			<span
				className="inline-flex items-center gap-1 rounded border border-sky-600/45 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-sky-950 dark:border-sky-400/45 dark:text-sky-200"
				data-testid={testId}
				data-evidence-producer="independent_qa"
				title="Bằng chứng do phiên QA / Red-Team chỉ đọc độc lập chụp và ký nhận (tin cậy Lớp 2)."
			>
				<CheckCircle2 className="size-2.5 shrink-0" aria-hidden="true" />
				<span>Independent QA</span>
			</span>
		);
	}
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-amber-600/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-950 dark:border-amber-400/45 dark:text-amber-200"
			data-testid={testId}
			data-evidence-producer="executor"
			title="Bằng chứng do Executor tự khai báo (chỉ chấp nhận ở Lớp 1; Lớp 2 yêu cầu Runner hoặc Independent QA)."
		>
			<User className="size-2.5 shrink-0" aria-hidden="true" />
			<span>Self-reported (Executor)</span>
		</span>
	);
}

export function EscapeHatchBadge({
	code,
	testId,
}: {
	code?: HarnessBlockedCode;
	testId?: string;
}) {
	const norm = (code ?? "ENV_BLOCKED").trim().toUpperCase();
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-indigo-500/45 bg-indigo-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-indigo-950 dark:border-indigo-400/45 dark:text-indigo-200"
			data-testid={testId}
			data-escape-code={norm}
			title={`Lối thoát danh dự BLOCKED_WITH_EVIDENCE (${norm}) — không phạt bộ đếm lỗi`}
		>
			<CircleHelp className="size-2.5 shrink-0" aria-hidden="true" />
			<span>Blocked with evidence · {norm}</span>
		</span>
	);
}

export function UnifiedPresetBadge({
	preset,
	testId,
}: {
	preset: HarnessUnifiedRunPreset;
	testId?: string;
}) {
	const norm = preset.trim().toLowerCase();
	const label =
		norm === "quick" ? "Quick" : norm === "standard" ? "Standard" : "Full Studio";
	return (
		<span
			className="inline-flex items-center gap-1 rounded border border-border bg-background/80 px-1.5 py-0.5 text-[10px] font-medium leading-none text-foreground"
			data-testid={testId}
			data-unified-preset={norm}
		>
			{norm === "quick" ? (
				<Zap className="size-2.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			) : (
				<Layers className="size-2.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			)}
			<span>{label}</span>
		</span>
	);
}

export function UnifiedRunModeBadge({
	runMode,
	testId,
}: {
	runMode: HarnessUnifiedRunMode;
	testId?: string;
}) {
	const norm = runMode.trim().toLowerCase();
	const isOvernight = norm === "unattended";
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
				isOvernight
					? "border-violet-500/40 bg-violet-500/12 text-violet-950 dark:border-violet-400/40 dark:text-violet-200"
					: "border-sky-500/40 bg-sky-500/12 text-sky-950 dark:border-sky-400/40 dark:text-sky-200"
			}`}
			data-testid={testId}
			data-unified-mode={norm}
		>
			{isOvernight ? (
				<Clock className="size-2.5 shrink-0" aria-hidden="true" />
			) : (
				<Pause className="size-2.5 shrink-0" aria-hidden="true" />
			)}
			<span>{isOvernight ? "Overnight" : "Step"}</span>
		</span>
	);
}

export function UnifiedRunStatusBadge({
	status,
	pausedAtPhase,
	testId,
}: {
	status: HarnessUnifiedRunStatus;
	pausedAtPhase?: number;
	testId?: string;
}) {
	const norm = status.trim().toUpperCase();
	let classes = "border-border bg-background/70 text-muted-foreground";
	let label = norm;
	if (norm === "RUNNING") {
		classes = "border-sky-600/45 bg-sky-500/15 text-sky-950 dark:border-sky-400/45 dark:text-sky-200";
		label = "Đang chạy";
	} else if (norm === "AWAITING_STEP_APPROVAL") {
		classes = "border-amber-600/45 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:text-amber-200";
		label = pausedAtPhase && pausedAtPhase > 0 ? `Chờ duyệt · Pha ${pausedAtPhase}` : "Chờ duyệt bước";
	} else if (norm === "STOPPING") {
		classes = "border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200";
		label = "Đang dừng";
	} else if (norm === "STOPPED") {
		label = "Đã dừng";
	} else if (norm === "COMPLETED" || norm === "DONE") {
		classes = "border-emerald-600/45 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400/45 dark:text-emerald-200";
		label = "Hoàn tất";
	} else if (norm === "COMPLETED_WITH_QUARANTINE") {
		classes = QUARANTINED_BADGE_CLASSES;
		label = "Hoàn tất · có cách ly";
	} else if (norm === "BLOCKED") {
		classes = "border-indigo-500/45 bg-indigo-500/12 text-indigo-950 dark:border-indigo-400/45 dark:text-indigo-200";
		label = "Cần quyết định";
	} else if (norm === "TIMED_OUT" || norm === "BUDGET_EXCEEDED") {
		classes = "border-amber-600/45 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:text-amber-200";
		label = norm === "TIMED_OUT" ? "Hết thời gian" : "Chạm trần token";
	} else if (norm === "FAILED") {
		classes = "border-rose-600/45 bg-rose-500/15 text-rose-950 dark:border-rose-400/45 dark:text-rose-200";
		label = "Thất bại";
	}
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${classes}`}
			data-testid={testId}
			data-unified-status={norm}
		>
			{norm === "RUNNING" ? (
				<Play className="size-2.5 shrink-0" aria-hidden="true" />
			) : null}
			<span>{label}</span>
		</span>
	);
}
