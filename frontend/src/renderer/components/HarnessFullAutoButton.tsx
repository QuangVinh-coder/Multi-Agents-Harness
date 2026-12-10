import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Clock, Loader2, Play, Square, Zap } from "@/components/app-icons";
import {
	useHarnessFullAuto,
	useHarnessFullAutoMutations,
	useHarnessRoleConfigs,
	type HarnessFullAutoRun,
	type HarnessRoleConfig,
} from "../lib/harness-grant-api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const DEFAULT_TIMED_HOURS = 8;

const ROLE_SLOTS = [
	{ key: "ORCHESTRATOR", label: "Orchestrator" },
	{ key: "EXECUTOR", label: "Executor" },
	{ key: "QA", altKey: "TESTER", label: "QA" },
	{ key: "CTO", label: "CTO" },
] as const;

function formatRemainingTime(deadlineAt: string, nowMs: number): string | null {
	const deadlineMs = Date.parse(deadlineAt);
	if (Number.isNaN(deadlineMs)) return null;
	const diffSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
	const hours = Math.floor(diffSeconds / 3600);
	const minutes = Math.floor((diffSeconds % 3600) / 60);
	const seconds = diffSeconds % 60;
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function formatRoleConfig(config?: HarnessRoleConfig): string {
	if (!config || (!config.provider && !config.model)) {
		return "Mặc định";
	}
	const base = [config.provider, config.model].filter(Boolean).join(" / ");
	return config.effort ? `${base} (${config.effort})` : base;
}

function resolveRoleSummary(
	projectId: string,
	configs: HarnessRoleConfig[],
	runSummary?: Record<string, HarnessRoleConfig>,
): Array<{ label: string; value: string }> {
	const byRole = new Map<string, HarnessRoleConfig>();
	for (const cfg of configs) {
		const roleKey = cfg.role.toUpperCase();
		const isProjectMatch = cfg.scopeType === "PROJECT" && cfg.scopeId === projectId;
		const isAppMatch = cfg.scopeType === "APP";
		if (isProjectMatch) {
			byRole.set(roleKey, cfg);
		} else if (isAppMatch && !byRole.has(roleKey)) {
			byRole.set(roleKey, cfg);
		} else if (!byRole.has(roleKey)) {
			byRole.set(roleKey, cfg);
		}
	}

	return ROLE_SLOTS.map((slot) => {
		const fromRun =
			runSummary?.[slot.key] ??
			("altKey" in slot && slot.altKey ? runSummary?.[slot.altKey] : undefined);
		const fromConfig =
			byRole.get(slot.key) ??
			("altKey" in slot && slot.altKey ? byRole.get(slot.altKey) : undefined);
		return {
			label: slot.label,
			value: formatRoleConfig(fromRun ?? fromConfig),
		};
	});
}

function isBatchActive(run?: HarnessFullAutoRun | null): run is HarnessFullAutoRun {
	return Boolean(run && (run.status === "RUNNING" || run.status === "STOPPING"));
}

export function HarnessFullAutoButton({ projectId }: { projectId: string }) {
	const [open, setOpen] = useState(false);
	const [hoursInput, setHoursInput] = useState(String(DEFAULT_TIMED_HOURS));
	const [nowMs, setNowMs] = useState(() => Date.now());

	const fullAutoQuery = useHarnessFullAuto(projectId);
	const { start, stop } = useHarnessFullAutoMutations(projectId);
	const roleConfigsQuery = useHarnessRoleConfigs({ enabled: Boolean(projectId) });

	const run = fullAutoQuery.data?.run ?? null;
	const active = isBatchActive(run);
	const stopping = run?.status === "STOPPING" || stop.isPending;
	const hasDeadline = Boolean(active && run?.mode === "timed" && run?.deadlineAt);

	useEffect(() => {
		if (!hasDeadline) return;
		setNowMs(Date.now());
		const timer = setInterval(() => {
			setNowMs(Date.now());
		}, 1000);
		return () => clearInterval(timer);
	}, [hasDeadline, run?.deadlineAt]);

	const remainingText = useMemo(() => {
		if (!hasDeadline || !run?.deadlineAt) return null;
		return formatRemainingTime(run.deadlineAt, nowMs);
	}, [hasDeadline, run?.deadlineAt, nowMs]);

	const roleRows = useMemo(
		() => resolveRoleSummary(projectId, roleConfigsQuery.data ?? [], run?.roleSummary),
		[projectId, roleConfigsQuery.data, run?.roleSummary],
	);

	const parsedHours = Number(hoursInput);
	const validHours = Number.isFinite(parsedHours) && parsedHours > 0;

	const handleStartUntilDone = () => {
		start.mutate(
			{ mode: "until_done" },
			{
				onSuccess: () => setOpen(false),
			},
		);
	};

	const handleStartTimed = () => {
		if (!validHours) return;
		start.mutate(
			{ mode: "timed", durationHours: parsedHours },
			{
				onSuccess: () => setOpen(false),
			},
		);
	};

	if (active && run) {
		return (
			<div
				className="inline-flex items-center gap-1.5 rounded-(--radius-control) border border-border bg-surface px-2 py-0.5 text-xs text-foreground"
				data-testid="harness-full-auto-running"
			>
				<Loader2 className="size-3.5 shrink-0 animate-spin text-primary" aria-hidden="true" />
				<span className="font-medium tabular-nums" data-testid="harness-full-auto-progress">
					{run.doneCount}/{run.totalCount}
				</span>
				{remainingText ? (
					<span
						className="inline-flex items-center gap-1 text-muted-foreground tabular-nums"
						data-testid="harness-full-auto-remaining"
					>
						<Clock className="size-3 shrink-0" aria-hidden="true" />
						{remainingText}
					</span>
				) : null}
				<Button
					type="button"
					size="xs"
					variant="secondary"
					disabled={stopping}
					onClick={() => stop.mutate()}
					data-testid="harness-full-auto-stop"
				>
					<Square className="size-3" aria-hidden="true" />
					{stopping ? "Đang dừng" : "Dừng"}
				</Button>
			</div>
		);
	}

	const mutationError = start.error instanceof Error ? start.error.message : null;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					size="sm"
					variant="secondary"
					data-testid="harness-full-auto-trigger"
				>
					<Zap className="size-3.5" aria-hidden="true" />
					<span>Full Auto</span>
					<ChevronDown className="size-3 text-muted-foreground" aria-hidden="true" />
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80 p-3" data-testid="harness-full-auto-popover">
				<div className="flex flex-col gap-2.5">
					<div className="text-xs font-medium text-foreground">Chế độ Full Auto</div>

					<Button
						type="button"
						size="sm"
						variant="secondary"
						className="w-full justify-start"
						disabled={start.isPending}
						onClick={handleStartUntilDone}
						data-testid="harness-full-auto-until-done"
					>
						<Play className="size-3.5" aria-hidden="true" />
						<span>Đến khi xong</span>
					</Button>

					<div className="flex items-center gap-1.5 rounded-(--radius-control) border border-border bg-surface/60 p-1.5">
						<Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span className="text-xs text-foreground whitespace-nowrap">Chạy trong</span>
						<Input
							type="number"
							min={0.5}
							step="any"
							value={hoursInput}
							onChange={(event) => setHoursInput(event.target.value)}
							aria-label="Số giờ chạy Full Auto"
							data-testid="harness-full-auto-hours-input"
							className="h-7 w-16 px-2 text-center text-xs tabular-nums"
						/>
						<span className="text-xs text-muted-foreground">giờ</span>
						<Button
							type="button"
							size="xs"
							variant="secondary"
							className="ml-auto"
							disabled={start.isPending || !validHours}
							onClick={handleStartTimed}
							data-testid="harness-full-auto-timed-start"
						>
							Bắt đầu
						</Button>
					</div>

					{mutationError ? (
						<p role="alert" className="text-xs text-destructive" data-testid="harness-full-auto-error">
							{mutationError}
						</p>
					) : null}

					<div
						className="border-t border-border pt-2 text-xs"
						data-testid="harness-full-auto-roles"
					>
						<div className="mb-1 font-medium text-muted-foreground">Phân vai đã cấu hình</div>
						<div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
							{roleRows.map((row) => (
								<div key={row.label} className="contents">
									<span className="text-muted-foreground">{row.label}:</span>
									<span className="truncate text-right text-foreground">{row.value}</span>
								</div>
							))}
						</div>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
