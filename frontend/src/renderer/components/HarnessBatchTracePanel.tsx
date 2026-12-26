import { useState } from "react";
import { Clock, Filter, RotateCcw, ShieldAlert, TriangleAlert } from "@/components/app-icons";
import {
	useHarnessBatchTrace,
	useHarnessUnifiedRunMutations,
	useHarnessWorkplace,
	type HarnessBatchTrace,
	type HarnessBlockedCode,
	type HarnessUnifiedRun,
} from "../lib/harness-grant-api";
import {
	detectTraceGateHighlight,
	formatDurationMs,
	isReplayableTrace,
	summarizeTracePayload,
	TRACE_STEP_KINDS,
	traceGateContainerClasses,
	traceStatusPillClasses,
} from "../lib/harness-trace-format";
import { formatRevision } from "./HarnessStudioEvidenceSection";
import {
	EscapeHatchBadge,
	StudioQuarantinedBadge,
	UnifiedPresetBadge,
	UnifiedRunModeBadge,
	UnifiedRunStatusBadge,
} from "./HarnessStudioSharedBadges";
import { HarnessPlaceLabel } from "./HarnessPlaceLabel";
import { HarnessTaskUndoCard } from "./HarnessTaskUndoCard";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";

/** Which run the timeline is about. Without `batchId` it is `run`, and without that the first of `runs`. */
export interface HarnessBatchTracePanelProps {
	projectId: string;
	batchId?: string;
	sessionId?: string;
	initialNodeId?: string;
	run?: HarnessUnifiedRun | null;
	runs?: HarnessUnifiedRun[];
	onSelectBatchId?: (batchId: string) => void;
	compact?: boolean;
	/** Shows above the timeline what the chosen run undid, with the buttons for it. Only the orchestrator's screen does. */
	showTaskUndos?: boolean;
}

/**
 * The timeline of one run: every turn, gate, and verdict as the daemon recorded it, with filters. From a step at which the
 * run stopped or a task was rejected, the Owner can start it again.
 */
export function HarnessBatchTracePanel({
	projectId,
	batchId,
	initialNodeId = "",
	run,
	runs,
	onSelectBatchId,
	compact = false,
	showTaskUndos = false,
}: HarnessBatchTracePanelProps) {
	const [phaseFilter, setPhaseFilter] = useState<number>(0);
	const [nodeFilter, setNodeFilter] = useState<string>(initialNodeId);
	const [stepKindFilter, setStepKindFilter] = useState<string>("");
	const [replaySeq, setReplaySeq] = useState<number | null>(null);
	const [resetDownstream, setResetDownstream] = useState(true);
	const [replayStepMode, setReplayStepMode] = useState(true);
	const [replayNote, setReplayNote] = useState("");
	const [replayFeedback, setReplayFeedback] = useState<string | null>(null);

	const activeBatchId = batchId?.trim() || run?.batchId?.trim() || runs?.[0]?.batchId?.trim() || "";
	const traceQuery = useHarnessBatchTrace(
		projectId,
		activeBatchId,
		{
			...(nodeFilter.trim() ? { nodeId: nodeFilter.trim() } : {}),
			...(phaseFilter > 0 ? { phaseNo: phaseFilter } : {}),
			...(stepKindFilter ? { stepKind: stepKindFilter } : {}),
		},
		Boolean(projectId && activeBatchId),
	);
	const { replay } = useHarnessUnifiedRunMutations(projectId);
	const traces = traceQuery.data ?? [];
	const workplace = useHarnessWorkplace(projectId).data;

	const handleConfirmReplay = (trace: HarnessBatchTrace) => {
		if (!activeBatchId) return;
		setReplayFeedback(null);
		replay.mutate(
			{
				batchId: activeBatchId,
				payload: {
					...(trace.nodeId ? { fromNodeId: trace.nodeId } : { fromPhase: trace.phaseNo }),
					resetDownstream,
					...(replayStepMode ? { runMode: "step" } : {}),
					...(replayNote.trim() ? { note: replayNote.trim() } : {}),
				},
			},
			{
				onSuccess: () => {
					setReplaySeq(null);
					setReplayNote("");
					setReplayFeedback(
						`Đã khởi chạy Replay từ ${trace.nodeId ? `node ${trace.nodeId}` : `Pha ${trace.phaseNo}`}.`,
					);
				},
			},
		);
	};

	const replayError = replay.error instanceof Error ? replay.error.message : null;
	const loadError = traceQuery.error instanceof Error ? traceQuery.error.message : null;

	return (
		<div
			className={compact ? "space-y-2 text-xs" : "flex h-full min-h-0 flex-col gap-2.5 text-xs"}
			data-testid="harness-batch-trace-panel"
		>
			{run ? (
				<div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2">
					<span className="font-mono text-[11px] font-semibold text-foreground" data-testid="trace-batch-id">
						{run.batchId}
					</span>
					<UnifiedPresetBadge preset={run.preset} />
					<UnifiedRunModeBadge runMode={run.runMode} />
					<UnifiedRunStatusBadge status={run.status} pausedAtPhase={run.pausedAtPhase} />
				</div>
			) : null}

			{workplace ? <HarnessPlaceLabel place={workplace} testId="trace-place" /> : null}

			{showTaskUndos && activeBatchId ? (
				<HarnessTaskUndoCard projectId={projectId} batchId={activeBatchId} run={run} />
			) : null}

			<div className="flex flex-wrap items-center gap-1.5" data-testid="trace-filter-bar">
				<Filter className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				{runs && runs.length > 1 && onSelectBatchId ? (
					<select
						aria-label="Chọn batch trace"
						data-testid="trace-batch-select"
						value={activeBatchId}
						onChange={(e) => onSelectBatchId(e.target.value)}
						className="h-7 max-w-44 rounded-(--radius-control) border border-border bg-background px-2 font-mono text-[11px] text-foreground"
					>
						{runs.map((item) => (
							<option key={item.batchId} value={item.batchId}>
								{item.batchId} · {item.preset} ({item.status})
							</option>
						))}
					</select>
				) : null}
				<select
					aria-label="Lọc theo pha"
					data-testid="trace-filter-phase"
					value={phaseFilter}
					onChange={(e) => setPhaseFilter(Number(e.target.value))}
					className="h-7 rounded-(--radius-control) border border-border bg-background px-2 text-[11px] text-foreground"
				>
					<option value={0}>Tất cả pha</option>
					{[1, 2, 3, 4, 5, 6].map((p) => (
						<option key={p} value={p}>
							Pha {p}
						</option>
					))}
				</select>
				<select
					aria-label="Lọc theo loại bước"
					data-testid="trace-filter-step-kind"
					value={stepKindFilter}
					onChange={(e) => setStepKindFilter(e.target.value)}
					className="h-7 rounded-(--radius-control) border border-border bg-background px-2 font-mono text-[11px] text-foreground"
				>
					<option value="">Tất cả bước</option>
					{TRACE_STEP_KINDS.map((kind) => (
						<option key={kind} value={kind}>
							{kind}
						</option>
					))}
				</select>
				<Input
					aria-label="Lọc theo nodeId"
					data-testid="trace-filter-node"
					className="h-7 w-36 px-2 font-mono text-[11px]"
					placeholder="Lọc nodeId…"
					value={nodeFilter}
					onChange={(e) => setNodeFilter(e.target.value)}
				/>
			</div>

			{replayError ? (
				<p className="text-[11px] text-destructive" data-testid="trace-replay-error" role="alert">
					{replayError}
				</p>
			) : null}
			{replayFeedback ? (
				<p className="text-[11px] text-emerald-800 dark:text-emerald-300" data-testid="trace-replay-success" role="status">
					{replayFeedback}
				</p>
			) : null}

			{!activeBatchId ? (
				<p className="py-4 text-center text-xs text-muted-foreground" data-testid="trace-no-batch">
					Chưa có lượt Unified Run nào cho dự án này.
				</p>
			) : traceQuery.isLoading ? (
				<p className="py-4 text-center text-xs text-muted-foreground">Đang tải dấu vết batch…</p>
			) : loadError ? (
				<p className="text-xs text-destructive" role="alert">{loadError}</p>
			) : traces.length === 0 ? (
				<p className="py-4 text-center text-xs text-muted-foreground" data-testid="trace-empty">
					Chưa có bản ghi trace phù hợp với bộ lọc hiện tại.
				</p>
			) : (
				<ol
					className={compact ? "max-h-80 space-y-1.5 overflow-y-auto" : "min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1"}
					data-testid="trace-timeline-list"
				>
					{traces.map((trace) => {
						const gateKind = detectTraceGateHighlight(trace);
						const payloadLines = summarizeTracePayload(trace.payload);
						const canReplay = isReplayableTrace(trace);
						const isReplayingThis = replaySeq === trace.seq;
						const copyOfTask = workplace?.copies.find((copy) => copy.sessionId === trace.sessionId);
						const escapeCode =
							typeof trace.payload?.code === "string"
								? (trace.payload.code as HarnessBlockedCode)
								: undefined;
						return (
							<li
								key={`${trace.seq}-${trace.id}`}
								className={`space-y-1 rounded border p-2 text-[11px] ${traceGateContainerClasses(gateKind)}`}
								data-testid={`trace-row-${trace.seq}`}
								data-step-kind={trace.stepKind}
								data-gate-highlight={gateKind ?? "none"}
							>
								<div className="flex flex-wrap items-center justify-between gap-1.5">
									<div className="flex flex-wrap items-center gap-1.5">
										<span className="font-mono text-[10px] text-muted-foreground tabular-nums">#{trace.seq}</span>
										<span className="font-mono font-semibold text-foreground">{trace.stepKind}</span>
										<span className={`rounded border px-1 py-0.5 font-mono text-[10px] font-medium leading-none ${traceStatusPillClasses(trace.status)}`}>
											{trace.status}
										</span>
										{gateKind === "protected_path" ? (
											<span className="inline-flex items-center gap-1 font-medium text-rose-900 dark:text-rose-200">
												<ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
												Khóa tệp kiểm định
											</span>
										) : gateKind === "antimock_producer" ? (
											<span className="inline-flex items-center gap-1 font-medium text-rose-900 dark:text-rose-200">
												<TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
												Cổng nguồn bằng chứng
											</span>
										) : gateKind === "escape_hatch" ? (
											<EscapeHatchBadge code={escapeCode} />
										) : gateKind === "quarantined" ? (
											<StudioQuarantinedBadge />
										) : null}
									</div>
									<div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
										{trace.durationMs > 0 ? (
											<span className="inline-flex items-center gap-0.5">
												<Clock className="size-2.5 shrink-0" aria-hidden="true" />
												{formatDurationMs(trace.durationMs)}
											</span>
										) : null}
										{trace.revision ? <span title={trace.revision}>{formatRevision(trace.revision)}</span> : null}
										{canReplay ? (
											<Button
												type="button"
												size="xs"
												variant="secondary"
												data-testid={`trace-replay-open-${trace.seq}`}
												disabled={replay.isPending}
												onClick={() => setReplaySeq(isReplayingThis ? null : trace.seq)}
											>
												<RotateCcw className="size-2.5" aria-hidden="true" />
												<span>Replay</span>
											</Button>
										) : null}
									</div>
								</div>

								{copyOfTask ? <HarnessPlaceLabel place={copyOfTask} testId={`trace-place-${trace.seq}`} /> : null}

								<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
									{trace.phaseNo > 0 ? <span>Pha {trace.phaseNo}</span> : null}
									{trace.nodeId ? <span>node:{trace.nodeId}</span> : null}
									{trace.actorRole ? <span>{trace.actorRole}</span> : null}
									{trace.provider || trace.model ? (
										<span>{[trace.provider, trace.model].filter(Boolean).join(" / ")}</span>
									) : null}
								</div>

								{payloadLines.length > 0 ? (
									<ul className="space-y-0.5 text-[11px] text-foreground">
										{payloadLines.map((line, idx) => (
											<li key={`${trace.seq}-pl-${idx}`} className="break-words">{line}</li>
										))}
									</ul>
								) : null}

								{isReplayingThis ? (
									<div
										className="mt-1.5 space-y-1.5 rounded border border-border bg-surface p-2 text-[11px]"
										data-testid={`trace-replay-form-${trace.seq}`}
									>
										<div className="font-medium text-foreground">
											Replay từ {trace.nodeId ? `node ${trace.nodeId}` : `Pha ${trace.phaseNo}`}
										</div>
										<div className="flex flex-wrap items-center gap-3">
											<label className="inline-flex items-center gap-1.5 text-foreground">
												<Checkbox
													checked={resetDownstream}
													onCheckedChange={(v) => setResetDownstream(v === true)}
													data-testid="trace-replay-reset-downstream"
												/>
												<span>Reset node phụ thuộc phía sau</span>
											</label>
											<label className="inline-flex items-center gap-1.5 text-foreground">
												<Checkbox
													checked={replayStepMode}
													onCheckedChange={(v) => setReplayStepMode(v === true)}
													data-testid="trace-replay-step-mode"
												/>
												<span>Chạy chế độ Step</span>
											</label>
										</div>
										<Input
											aria-label="Ghi chú replay"
											data-testid="trace-replay-note"
											className="h-7 text-xs"
											placeholder="Ghi chú lý do replay (tùy chọn)…"
											value={replayNote}
											onChange={(e) => setReplayNote(e.target.value)}
										/>
										<div className="flex items-center justify-end gap-1.5">
											<Button type="button" size="xs" variant="quiet" disabled={replay.isPending} onClick={() => setReplaySeq(null)}>
												Hủy
											</Button>
											<Button
												type="button"
												size="xs"
												variant="primary"
												data-testid="trace-replay-confirm-btn"
												disabled={replay.isPending}
												onClick={() => handleConfirmReplay(trace)}
											>
												{replay.isPending ? "Đang gửi…" : "Xác nhận Replay"}
											</Button>
										</div>
									</div>
								) : null}
							</li>
						);
					})}
				</ol>
			)}
		</div>
	);
}
