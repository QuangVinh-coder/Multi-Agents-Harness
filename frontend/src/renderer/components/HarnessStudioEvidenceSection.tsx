import { useMemo, useState } from "react";
import { BookOpen, Image, Maximize2, Minimize2 } from "@/components/app-icons";
import {
	evidenceKindLabel,
	isVisualEvidenceArtifact,
	resolveEvidencePreviewUrl,
	studioGuildInfo,
	useHarnessEvidenceArtifacts,
	useHarnessExperienceMemories,
	type HarnessEvidenceArtifact,
	type HarnessReviewRound,
} from "../lib/harness-grant-api";
import { EvidenceProducerBadge } from "./HarnessStudioSharedBadges";
import { Button } from "./ui/button";

export function formatRevision(revision?: string): string {
	const rev = revision?.trim() ?? "";
	if (!rev) return "—";
	if (rev.startsWith("snap:")) return rev;
	return rev.length > 12 ? rev.slice(0, 12) : rev;
}

function formatSha256Short(sha256?: string): string {
	const clean = sha256?.trim() ?? "";
	if (!clean) return "—";
	return clean.length > 12 ? `${clean.slice(0, 12)}…` : clean;
}

/**
 * Converts evidence artifact metrics into display pills (FPS, VRAM, audio sync offset, or scalar
 * key/value pairs) shown below an evidence card in the session Inspector.
 *
 * WARNING: Daemon review endpoints serialize empty Go metric maps with `omitempty`, so `metrics`
 * arrives as `undefined` or `null` for artifacts registered without metrics. Removing the object
 * guard causes `Object.entries` to throw and crash `SessionView` into its error boundary.
 */
function formatEvidenceMetrics(
	metrics: Record<string, unknown> | null | undefined,
): Array<{ key: string; text: string }> {
	if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
		return [];
	}
	const pills: Array<{ key: string; text: string }> = [];
	for (const [rawKey, rawVal] of Object.entries(metrics)) {
		if (rawVal === null || rawVal === undefined || rawVal === "") continue;
		const lower = rawKey.toLowerCase();
		if (lower === "fps" || lower === "avgfps") {
			pills.push({ key: rawKey, text: `${String(rawVal)} FPS` });
		} else if (lower === "vrammb" || lower === "vram_mb" || lower === "vram") {
			pills.push({ key: rawKey, text: `VRAM ${String(rawVal)} MB` });
		} else if (
			lower === "audiooffsetms" ||
			lower === "audio_offset_ms" ||
			lower === "syncoffsetms" ||
			lower === "offsetms"
		) {
			const num = Number(rawVal);
			const prefix = Number.isFinite(num) && num > 0 ? `+${num}` : String(rawVal);
			pills.push({ key: rawKey, text: `Audio ${prefix} ms` });
		} else if (
			typeof rawVal === "number" ||
			typeof rawVal === "string" ||
			typeof rawVal === "boolean"
		) {
			pills.push({ key: rawKey, text: `${rawKey}: ${String(rawVal)}` });
		}
	}
	return pills;
}

function isPhase4Or5ProjectArtifact(artifact: HarnessEvidenceArtifact): boolean {
	const sid = (artifact.sessionId ?? "").trim().toLowerCase();
	if (sid.startsWith("studio-uat-") || sid.startsWith("studio-redteam-")) return true;
	const runId = (artifact.runId ?? "").trim().toLowerCase();
	if (runId.startsWith("studio-uat-") || runId.startsWith("studio-redteam-")) return true;
	return artifact.kind === "redteam_poc";
}

function artifactPhaseBadgeLabel(artifact: HarnessEvidenceArtifact): string | null {
	const sid = (artifact.sessionId ?? "").trim().toLowerCase();
	const runId = (artifact.runId ?? "").trim().toLowerCase();
	if (
		sid.startsWith("studio-redteam-") ||
		runId.startsWith("studio-redteam-") ||
		artifact.kind === "redteam_poc"
	) {
		return "Phase 5 Red-Team";
	}
	if (sid.startsWith("studio-uat-") || runId.startsWith("studio-uat-")) {
		return "Phase 4 UAT";
	}
	return null;
}

function EvidenceArtifactCard({
	artifact,
	projectId,
	currentRevision,
}: {
	artifact: HarnessEvidenceArtifact;
	projectId?: string;
	currentRevision?: string;
}) {
	const [imageFailed, setImageFailed] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const visual = isVisualEvidenceArtifact(artifact);
	const previewUrl = useMemo(
		() =>
			resolveEvidencePreviewUrl(
				artifact.projectId || !projectId ? artifact : { ...artifact, projectId },
			),
		[artifact, projectId],
	);
	const phaseBadge = useMemo(() => artifactPhaseBadgeLabel(artifact), [artifact]);
	const metricPills = useMemo(() => formatEvidenceMetrics(artifact.metrics), [artifact.metrics]);
	const guildInfo = useMemo(() => studioGuildInfo(artifact.guildId), [artifact.guildId]);
	const fileName = artifact.filePath.split(/[/\\]/).pop() || artifact.filePath;
	const revisionMatches =
		Boolean(currentRevision?.trim()) &&
		Boolean(artifact.verifiedRevision?.trim()) &&
		currentRevision!.trim() === artifact.verifiedRevision.trim();
	const revisionMismatch =
		Boolean(currentRevision?.trim()) &&
		Boolean(artifact.verifiedRevision?.trim()) &&
		currentRevision!.trim() !== artifact.verifiedRevision.trim();

	const isExecutorOnlyProducer =
		!artifact.producer || artifact.producer.trim().toLowerCase() === "executor";

	return (
		<li
			className="space-y-1.5 rounded border border-border bg-background/70 p-2 text-[11px]"
			data-testid={`evidence-artifact-card-${artifact.id}`}
		>
			<div className="flex flex-wrap items-center justify-between gap-1.5">
				<span className="inline-flex items-center gap-1 font-medium text-foreground">
					<Image className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span data-testid={`evidence-kind-${artifact.id}`}>
						{evidenceKindLabel(artifact.kind)}
					</span>
				</span>
				<div className="flex flex-wrap items-center gap-1">
					<EvidenceProducerBadge
						producer={artifact.producer}
						testId={`evidence-producer-${artifact.id}`}
					/>
					{phaseBadge ? (
						<span
							className="rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 font-mono text-[10px] font-medium text-amber-900 dark:text-amber-200"
							data-testid={`evidence-phase-${artifact.id}`}
						>
							{phaseBadge}
						</span>
					) : null}
					{guildInfo ? (
						<span className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
							{guildInfo.code}
						</span>
					) : null}
					{artifact.acId ? (
						<span className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] font-medium text-foreground">
							{artifact.acId}
						</span>
					) : null}
					{visual && previewUrl && !imageFailed ? (
						<Button
							type="button"
							size="icon-xs"
							variant="quiet"
							aria-label={expanded ? "Thu nhỏ ảnh bằng chứng" : "Phóng to ảnh bằng chứng"}
							onClick={() => setExpanded((prev) => !prev)}
						>
							{expanded ? (
								<Minimize2 className="size-3" aria-hidden="true" />
							) : (
								<Maximize2 className="size-3" aria-hidden="true" />
							)}
						</Button>
					) : null}
				</div>
			</div>

			{visual ? (
				previewUrl && !imageFailed ? (
					<div className="overflow-hidden rounded border border-border bg-surface">
						<img
							src={previewUrl}
							alt={`${evidenceKindLabel(artifact.kind)} - ${fileName}`}
							loading="lazy"
							onError={() => setImageFailed(true)}
							className={`w-full object-contain ${expanded ? "max-h-80" : "max-h-32"}`}
							data-testid={`evidence-preview-img-${artifact.id}`}
						/>
					</div>
				) : (
					<div
						className="flex items-center justify-between gap-2 rounded border border-dashed border-border bg-surface px-2 py-1.5 font-mono text-[10px] text-muted-foreground"
						data-testid={`evidence-preview-fallback-${artifact.id}`}
					>
						<span className="truncate" title={artifact.filePath}>
							{fileName}
						</span>
						<span className="shrink-0">{artifact.kind}</span>
					</div>
				)
			) : (
				<div
					className="truncate font-mono text-[10px] text-muted-foreground"
					title={artifact.filePath}
				>
					{fileName}
				</div>
			)}

			<div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
				<span
					className="rounded border border-border bg-surface px-1.5 py-0.5 text-foreground"
					title={artifact.sha256 ? `SHA-256: ${artifact.sha256}` : undefined}
					data-testid={`evidence-sha256-${artifact.id}`}
				>
					sha256:{formatSha256Short(artifact.sha256)}
				</span>
				<span
					className={`rounded border px-1.5 py-0.5 ${
						revisionMatches
							? "border-emerald-500/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200"
							: revisionMismatch
								? "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200"
								: "border-border bg-surface text-foreground"
					}`}
					title={artifact.verifiedRevision || undefined}
					data-testid={`evidence-revision-${artifact.id}`}
				>
					rev:{formatRevision(artifact.verifiedRevision)}
				</span>
			</div>

			{isExecutorOnlyProducer ? (
				<p
					className="text-[10px] text-amber-950 dark:text-amber-200"
					data-testid={`evidence-trust-hint-${artifact.id}`}
				>
					Tự khai báo bởi Executor (chỉ chấp nhận ở Lớp 1). Cổng Lớp 2 yêu cầu bằng chứng do Runner
					Verified hoặc Independent QA tạo.
				</p>
			) : null}

			{metricPills.length > 0 ? (
				<div
					className="flex flex-wrap items-center gap-1 pt-0.5"
					data-testid={`evidence-metrics-${artifact.id}`}
				>
					{metricPills.map((pill) => (
						<span
							key={pill.key}
							className="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-900 tabular-nums dark:text-sky-200"
						>
							{pill.text}
						</span>
					))}
				</div>
			) : null}
		</li>
	);
}

export function HarnessStudioEvidenceSection({
	projectId,
	sessionId,
	guildId,
	currentRevision,
	reviewEvidenceArtifacts,
	sortedRounds,
}: {
	projectId?: string;
	sessionId: string;
	guildId?: string;
	currentRevision?: string;
	reviewEvidenceArtifacts?: HarnessEvidenceArtifact[];
	sortedRounds: HarnessReviewRound[];
}) {
	const evidenceQuery = useHarnessEvidenceArtifacts({
		projectId,
		sessionId,
		enabled: Boolean(projectId || sessionId),
	});
	const projectEvidenceQuery = useHarnessEvidenceArtifacts({
		projectId,
		enabled: Boolean(projectId),
	});
	const memoriesQuery = useHarnessExperienceMemories({
		projectId,
		enabled: Boolean(projectId),
	});

	const allEvidenceArtifacts = useMemo(() => {
		const byKey = new Map<string, HarnessEvidenceArtifact>();
		const pushArtifact = (item: HarnessEvidenceArtifact) => {
			if (item.sessionId && item.sessionId !== sessionId && !isPhase4Or5ProjectArtifact(item)) {
				return;
			}
			const key = item.id || `${item.filePath}:${item.sha256}`;
			if (!byKey.has(key)) byKey.set(key, item);
		};
		for (const item of evidenceQuery.data ?? []) pushArtifact(item);
		for (const item of projectEvidenceQuery.data ?? []) pushArtifact(item);
		for (const item of reviewEvidenceArtifacts ?? []) pushArtifact(item);
		for (const round of sortedRounds) {
			for (const item of round.evidenceArtifacts ?? []) pushArtifact(item);
		}
		return Array.from(byKey.values());
	}, [
		evidenceQuery.data,
		projectEvidenceQuery.data,
		reviewEvidenceArtifacts,
		sessionId,
		sortedRounds,
	]);

	const learnedMemories = useMemo(() => {
		const list = memoriesQuery.data ?? [];
		if (list.length === 0) return [];
		const roundIds = new Set(sortedRounds.map((r) => r.id));
		return list.filter(
			(memory) =>
				memory.sourceSessionId === sessionId ||
				(memory.sourceRoundId && roundIds.has(memory.sourceRoundId)) ||
				(guildId && memory.guildId === guildId),
		);
	}, [guildId, memoriesQuery.data, sessionId, sortedRounds]);

	return (
		<>
			{allEvidenceArtifacts.length > 0 ? (
				<div
					className="mt-2.5 space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs"
					data-testid="harness-evidence-gallery"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-[11px] font-semibold text-foreground">
							Multimodal Evidence Gallery ({allEvidenceArtifacts.length})
						</span>
					</div>
					<ul className="space-y-2" data-testid="harness-evidence-list">
						{allEvidenceArtifacts.map((artifact) => (
							<EvidenceArtifactCard
								key={artifact.id}
								artifact={artifact}
								projectId={projectId}
								currentRevision={currentRevision}
							/>
						))}
					</ul>
				</div>
			) : null}

			{learnedMemories.length > 0 ? (
				<div
					className="mt-2.5 space-y-1.5 rounded-md border border-border bg-surface p-2.5 text-xs"
					data-testid="harness-learned-memories"
				>
					<div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
						<BookOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span>Learned Experience Memory ({learnedMemories.length})</span>
					</div>
					<ul className="space-y-1.5">
						{learnedMemories.map((memory) => {
							const memGuild = studioGuildInfo(memory.guildId);
							const promoted = memory.status.toUpperCase() === "PROMOTED";
							return (
								<li
									key={memory.id}
									className="space-y-1 rounded border border-border bg-background/70 p-2 text-[11px]"
									data-testid={`learned-memory-badge-${memory.id}`}
								>
									<div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[10px]">
										<span className="font-medium text-foreground">
											{memGuild ? `${memGuild.code} · ${memGuild.id}` : memory.guildId}
										</span>
										<div className="flex items-center gap-1">
											<span className="rounded border border-border bg-surface px-1 py-0.5 text-foreground tabular-nums">
												Hit ×{memory.hitCount}
											</span>
											<span
												className={`rounded border px-1 py-0.5 font-semibold ${
													promoted
														? "border-emerald-600/45 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400/45 dark:text-emerald-200"
														: "border-amber-600/45 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:text-amber-200"
												}`}
											>
												{memory.status}
											</span>
										</div>
									</div>
									{memory.symptom && memory.symptom !== memory.guardrailRule ? (
										<p className="text-muted-foreground">{memory.symptom}</p>
									) : null}
									<p className="text-foreground">{memory.guardrailRule}</p>
									{memory.promotedGateCmd ? (
										<p className="font-mono text-[10px] text-muted-foreground">
											Gate: {memory.promotedGateCmd}
										</p>
									) : null}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}
		</>
	);
}
