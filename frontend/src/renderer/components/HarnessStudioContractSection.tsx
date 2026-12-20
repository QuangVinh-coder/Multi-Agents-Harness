import { useMemo } from "react";
import { Check, CircleDashed, ListChecks, ShieldAlert, X } from "@/components/app-icons";
import {
	evidenceKindLabel,
	parsePoCSteps,
	studioGuildInfo,
	useHarnessQualityContracts,
	type HarnessAcceptanceCriterion,
	type HarnessReviewFinding,
	type HarnessReviewStage,
} from "../lib/harness-grant-api";

export function formatProviderModel(provider?: string, model?: string): string {
	const p = provider?.trim() ?? "";
	const m = model?.trim() ?? "";
	if (p && m) return `${p} / ${m}`;
	return p || m || "—";
}

function deriveCriterionStatus(
	ac: HarnessAcceptanceCriterion,
	activeStage: HarnessReviewStage,
	failedAcIds: Set<string>,
): "PASS" | "FAIL" | "PENDING" {
	const explicit = (ac.status ?? "").trim().toUpperCase();
	if (explicit === "PASS" || explicit === "PASSED") return "PASS";
	if (explicit === "FAIL" || explicit === "FAILED") return "FAIL";
	if (failedAcIds.has(ac.id.trim().toUpperCase())) return "FAIL";
	if (activeStage === "QA_PASS" || activeStage === "RELEASE_DISTILL") return "PASS";
	return "PENDING";
}

export function HarnessStudioContractSection({
	projectId,
	sessionId,
	targetContractId,
	activeStage,
	failedAcIds,
}: {
	projectId?: string;
	sessionId: string;
	targetContractId?: string;
	activeStage: HarnessReviewStage;
	failedAcIds: Set<string>;
}) {
	const contractsQuery = useHarnessQualityContracts({
		projectId,
		sessionId,
		enabled: Boolean(projectId || sessionId),
	});

	const activeContract = useMemo(() => {
		const list = contractsQuery.data ?? [];
		if (list.length === 0) return null;
		const normalizedTarget = targetContractId?.trim();
		if (normalizedTarget) {
			const exact = list.find((c) => c.id === normalizedTarget);
			if (exact) return exact;
		}
		return list.find((c) => c.rootSessionId === sessionId) ?? list[0] ?? null;
	}, [contractsQuery.data, sessionId, targetContractId]);

	if (!activeContract || activeContract.acceptanceCriteria.length === 0) {
		return null;
	}

	return (
		<div
			className="mt-2.5 space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs"
			data-testid="harness-quality-contract"
		>
			<div className="flex items-center justify-between gap-2">
				<span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
					<ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span>Quality Contract ({activeContract.acceptanceCriteria.length} AC)</span>
				</span>
				{activeContract.architectProvider || activeContract.architectModel ? (
					<span className="truncate font-mono text-[10px] text-muted-foreground">
						{formatProviderModel(activeContract.architectProvider, activeContract.architectModel)}
					</span>
				) : null}
			</div>

			{activeContract.normalizedBrief ? (
				<p className="text-[11px] text-muted-foreground">{activeContract.normalizedBrief}</p>
			) : null}

			<ul className="space-y-1.5" data-testid="harness-quality-contract-list">
				{activeContract.acceptanceCriteria.map((ac) => {
					const acStatus = deriveCriterionStatus(ac, activeStage, failedAcIds);
					const acGuild = studioGuildInfo(ac.guildId);
					return (
						<li
							key={ac.id}
							className="space-y-1 rounded border border-border bg-background/70 p-2 text-[11px]"
							data-testid={`quality-contract-ac-${ac.id}`}
						>
							<div className="flex flex-wrap items-center justify-between gap-1.5">
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="font-mono font-semibold text-foreground">{ac.id}</span>
									{acGuild ? (
										<span
											className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-foreground"
											data-testid={`quality-ac-guild-${ac.id}`}
										>
											{acGuild.code} · {acGuild.id}
										</span>
									) : null}
									<span
										className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
											ac.mandatory
												? "border-sky-500/40 bg-sky-500/15 text-sky-900 dark:text-sky-200"
												: "border-border bg-surface text-muted-foreground"
										}`}
										data-testid={`quality-ac-mandatory-${ac.id}`}
									>
										{ac.mandatory ? "Bắt buộc" : "Tùy chọn"}
									</span>
								</div>

								<span
									className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
										acStatus === "PASS"
											? "border-emerald-500/45 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200"
											: acStatus === "FAIL"
												? "border-rose-500/45 bg-rose-500/15 text-rose-900 dark:text-rose-200"
												: "border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200"
									}`}
									data-testid={`quality-ac-status-${ac.id}`}
								>
									{acStatus === "PASS" ? (
										<Check className="size-2.5 shrink-0" aria-hidden="true" />
									) : acStatus === "FAIL" ? (
										<X className="size-2.5 shrink-0" aria-hidden="true" />
									) : (
										<CircleDashed className="size-2.5 shrink-0" aria-hidden="true" />
									)}
									<span>{acStatus}</span>
								</span>
							</div>

							{ac.title ? <p className="font-medium text-foreground">{ac.title}</p> : null}
							{ac.description && ac.description !== ac.title ? (
								<p className="text-muted-foreground">{ac.description}</p>
							) : null}

							{ac.antiMockRule ? (
								<p
									className="text-[10px] text-amber-950 dark:text-amber-200"
									data-testid={`quality-ac-antimock-${ac.id}`}
								>
									Anti-Mock: {ac.antiMockRule}
								</p>
							) : null}

							{ac.requiredEvidenceKind ? (
								<p className="font-mono text-[10px] text-muted-foreground">
									Bằng chứng: {evidenceKindLabel(ac.requiredEvidenceKind)}
								</p>
							) : null}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

export function HarnessStudioRedTeamFindings({
	findings,
}: {
	findings: HarnessReviewFinding[];
}) {
	if (findings.length === 0) {
		return null;
	}

	return (
		<div className="space-y-1.5 pt-1" data-testid="harness-redteam-findings">
			<div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-950 dark:text-violet-200">
				<ShieldAlert
					className="size-3.5 shrink-0 text-violet-700 dark:text-violet-300"
					aria-hidden="true"
				/>
				<span>Black-Box Hacker Findings (PoC)</span>
			</div>
			<ul className="space-y-1.5">
				{findings.map((finding, idx) => {
					const pocSteps = parsePoCSteps(finding.pocSteps);
					const code = finding.acId || finding.id || "POC";
					const surface = finding.scope || finding.file || "SurfaceManifest";
					const detail =
						finding.evidence || finding.description || finding.title || finding.message;
					return (
						<li
							key={`redteam-${code}-${idx}`}
							className="space-y-1.5 rounded border border-violet-600/45 bg-violet-500/12 p-2 text-[11px] text-violet-950 dark:border-violet-400/45 dark:bg-violet-500/15 dark:text-violet-100"
							data-testid={`harness-redteam-card-${idx}`}
						>
							<div className="flex flex-wrap items-center justify-between gap-1.5 font-mono">
								<span className="inline-flex items-center gap-1.5 font-semibold text-violet-950 dark:text-violet-200">
									<span className="rounded border border-violet-600/45 bg-violet-500/15 px-1 py-0.5 text-[10px] dark:border-violet-400/45">
										Black-Box PoC
									</span>
									<span>{code}</span>
									{finding.severity ? <span>· {finding.severity}</span> : null}
								</span>
								<span className="truncate text-[10px] text-muted-foreground">
									{surface}
									{finding.line ? `:${finding.line}` : ""}
								</span>
							</div>

							{finding.attackVector ? (
								<div data-testid={`redteam-attack-vector-${idx}`}>
									<span className="font-semibold text-violet-950 dark:text-violet-200">
										Attack Vector:{" "}
									</span>
									<span className="text-foreground">{finding.attackVector}</span>
								</div>
							) : null}

							{pocSteps.length > 0 ? (
								<div className="space-y-0.5">
									<span className="font-semibold text-violet-950 dark:text-violet-200">
										PoC Steps:
									</span>
									<ol
										className="list-decimal space-y-0.5 pl-4 text-foreground"
										data-testid={`redteam-poc-steps-${idx}`}
									>
										{pocSteps.map((step, stepIdx) => (
											<li key={`${idx}-step-${stepIdx}`}>{step}</li>
										))}
									</ol>
								</div>
							) : null}

							{detail ? <p className="break-words text-muted-foreground">{detail}</p> : null}

							{finding.suggestion ? (
								<p className="text-[10px] text-muted-foreground">
									Phòng vệ: <span className="text-foreground">{finding.suggestion}</span>
								</p>
							) : null}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
