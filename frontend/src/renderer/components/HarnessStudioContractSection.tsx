import { useMemo, type ReactNode } from "react";
import { AlertTriangle, Ban, Check, CircleDashed, FlaskConical, ListChecks, ShieldAlert, X } from "@/components/app-icons";
import {
	evidenceKindLabel, parsePoCSteps, studioGuildInfo, useHarnessQualityContracts,
	type HarnessAcceptanceCriterion, type HarnessReviewFinding, type HarnessReviewStage,
} from "../lib/harness-grant-api";

interface NormalizedImpactAudit {
	blastRadiusCallers: string[];
	hazards: string[];
	forbiddenTouches: string[];
	regressionTests: string[];
	harnessPrecedenceNote: string;
}

function extractImpactAuditText(item: unknown): string {
	if (typeof item === "string") return item.trim();
	if (!item || typeof item !== "object" || Array.isArray(item)) return "";
	const rec = item as Record<string, unknown>;
	const pick = (keys: readonly string[]) =>
		keys.map((k) => rec[k]).find((v): v is string => typeof v === "string" && Boolean(v.trim()))?.trim() ?? "";
	const loc = pick(["path", "file", "symbol", "target", "scope"]);
	const detail = pick(["summary", "title", "description", "command", "rule", "reason", "message"]);
	if (loc && detail && loc !== detail) return `${loc} — ${detail}`;
	if (detail || loc) return detail || loc;
	try {
		const s = JSON.stringify(rec);
		return s && s !== "{}" ? s : "";
	} catch { return ""; }
}

function extractImpactAuditList(raw: unknown): string[] {
	const items = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? [raw] : [];
	const seen = new Set<string>();
	return items.reduce<string[]>((acc, item) => {
		const text = extractImpactAuditText(item);
		if (text && !seen.has(text)) { seen.add(text); acc.push(text); }
		return acc;
	}, []);
}

function normalizeImpactAudit(raw: unknown): NormalizedImpactAudit | null {
	let source: Record<string, unknown> | null = null;
	if (typeof raw === "string" && raw.trim()) {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) source = parsed as Record<string, unknown>;
		} catch { return null; }
	} else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		source = raw as Record<string, unknown>;
	}
	if (!source) return null;
	const audit: NormalizedImpactAudit = {
		blastRadiusCallers: extractImpactAuditList(source.blastRadiusCallers),
		hazards: extractImpactAuditList(source.hazards),
		forbiddenTouches: extractImpactAuditList(source.forbiddenTouches),
		regressionTests: extractImpactAuditList(source.regressionTests),
		harnessPrecedenceNote: extractImpactAuditText(source.harnessPrecedenceNote),
	};
	return audit.blastRadiusCallers.length || audit.hazards.length || audit.forbiddenTouches.length ||
		audit.regressionTests.length || audit.harnessPrecedenceNote
		? audit : null;
}

function ImpactAuditListBox({
	title, items, testId, boxClassName, listClassName, icon,
}: {
	title: string; items: string[]; testId: string; boxClassName: string; listClassName: string; icon?: ReactNode;
}) {
	if (items.length === 0) return null;
	return (
		<div className={`space-y-1 rounded border p-2 ${boxClassName}`} data-testid={testId}>
			<div className="inline-flex items-center gap-1 text-[10.5px] font-semibold">
				{icon}<span>{title}</span>
			</div>
			<ul className={`list-disc space-y-0.5 pl-4 text-[10.5px] ${listClassName}`}>
				{items.map((item, idx) => <li key={`${testId}-${idx}`} className="break-words">{item}</li>)}
			</ul>
		</div>
	);
}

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

/** Shows the locked requirements and verification instructions for the selected session. */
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
			const exact = list.find((contract) => contract.id === normalizedTarget);
			if (exact) return exact;
		}
		const rootedContract = list.find((contract) => contract.rootSessionId === sessionId);
		if (rootedContract) return rootedContract;
		// A worker can receive its batch contract before the grant carries its ID.
		// WARNING: Never substitute a different contract for an explicit selection.
		if (!normalizedTarget && sessionId && list.length === 1) return list[0];
		return null;
	}, [contractsQuery.data, sessionId, targetContractId]);

	const impactAudit = useMemo(
		() => normalizeImpactAudit(activeContract?.interfaceContracts?.impactAudit),
		[activeContract],
	);

	if (!activeContract || activeContract.acceptanceCriteria.length === 0) {
		return null;
	}

	const impactSummaryParts = impactAudit
		? [
				impactAudit.hazards.length > 0 ? `${impactAudit.hazards.length} hazards` : "",
				impactAudit.blastRadiusCallers.length > 0 ? `${impactAudit.blastRadiusCallers.length} callers` : "",
				impactAudit.forbiddenTouches.length > 0 ? `${impactAudit.forbiddenTouches.length} forbidden` : "",
				impactAudit.regressionTests.length > 0 ? `${impactAudit.regressionTests.length} tests` : "",
			].filter(Boolean)
		: [];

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
				{activeContract.acceptanceCriteria.map((criterion) => {
					const criterionStatus = deriveCriterionStatus(criterion, activeStage, failedAcIds);
					const criterionGuild = studioGuildInfo(criterion.guildId);
					return (
						<li
							key={criterion.id}
							className="space-y-1 rounded border border-border bg-background/70 p-2 text-[11px]"
							data-testid={`quality-contract-ac-${criterion.id}`}
						>
							<div className="flex flex-wrap items-center justify-between gap-1.5">
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="font-mono font-semibold text-foreground">{criterion.id}</span>
									{criterionGuild ? (
										<span
											className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-foreground"
											data-testid={`quality-ac-guild-${criterion.id}`}
										>
											{criterionGuild.code} · {criterionGuild.id}
										</span>
									) : null}
									<span
										className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
											criterion.mandatory
												? "border-sky-500/40 bg-sky-500/15 text-sky-900 dark:text-sky-200"
												: "border-border bg-surface text-muted-foreground"
										}`}
										data-testid={`quality-ac-mandatory-${criterion.id}`}
									>
										{criterion.mandatory ? "Bắt buộc" : "Tùy chọn"}
									</span>
								</div>

								<span
									className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
										criterionStatus === "PASS"
											? "border-emerald-500/45 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200"
											: criterionStatus === "FAIL"
												? "border-rose-500/45 bg-rose-500/15 text-rose-900 dark:text-rose-200"
												: "border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200"
									}`}
									data-testid={`quality-ac-status-${criterion.id}`}
								>
									{criterionStatus === "PASS" ? (
										<Check className="size-2.5 shrink-0" aria-hidden="true" />
									) : criterionStatus === "FAIL" ? (
										<X className="size-2.5 shrink-0" aria-hidden="true" />
									) : (
										<CircleDashed className="size-2.5 shrink-0" aria-hidden="true" />
									)}
									<span>{criterionStatus}</span>
								</span>
							</div>

							{criterion.title ? <p className="font-medium text-foreground">{criterion.title}</p> : null}
							{criterion.description && criterion.description !== criterion.title ? (
								<p className="text-muted-foreground">{criterion.description}</p>
							) : null}

							{criterion.verificationMethod?.trim() ? (
								<p
									className="whitespace-pre-wrap break-words text-muted-foreground"
									data-testid={`quality-ac-verification-${criterion.id}`}
								>
									Cách kiểm tra: {criterion.verificationMethod}
								</p>
							) : null}

							{criterion.antiMockRule ? (
								<p
									className="text-[10px] text-amber-950 dark:text-amber-200"
									data-testid={`quality-ac-antimock-${criterion.id}`}
								>
									Anti-Mock: {criterion.antiMockRule}
								</p>
							) : null}

							{criterion.requiredEvidenceKind ? (
								<p className="font-mono text-[10px] text-muted-foreground">
									Bằng chứng: {evidenceKindLabel(criterion.requiredEvidenceKind)}
								</p>
							) : null}
						</li>
					);
				})}
			</ul>

			{impactAudit ? (
				<details
					open
					className="rounded border border-amber-600/35 bg-amber-500/8 p-2 text-[11px] dark:border-amber-400/35 dark:bg-amber-500/10"
					data-testid="harness-quality-contract-impact-audit"
				>
					<summary className="flex cursor-pointer flex-wrap items-center justify-between gap-1.5 font-semibold text-amber-950 dark:text-amber-200">
						<span className="inline-flex items-center gap-1.5">
							<AlertTriangle
								className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300"
								aria-hidden="true"
							/>
							<span>Pre-Execution Impact &amp; Hazard Audit</span>
						</span>
						{impactSummaryParts.length > 0 ? (
							<span className="font-mono text-[10px] font-medium text-amber-900/90 dark:text-amber-200/90">
								{impactSummaryParts.join(" · ")}
							</span>
						) : null}
					</summary>

					<div className="mt-2 space-y-2">
						<ImpactAuditListBox
							title="Hazards (Bắt buộc phòng tránh)"
							items={impactAudit.hazards}
							testId="impact-audit-hazards"
							boxClassName="border-amber-600/40 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-100"
							listClassName=""
							icon={<AlertTriangle className="size-3 shrink-0" aria-hidden="true" />}
						/>
						<ImpactAuditListBox
							title="Forbidden Touches (Cấm chạm)"
							items={impactAudit.forbiddenTouches}
							testId="impact-audit-forbidden"
							boxClassName="border-rose-600/40 bg-rose-500/12 text-rose-950 dark:border-rose-400/45 dark:bg-rose-500/18 dark:text-rose-100"
							listClassName="font-mono"
							icon={<Ban className="size-3 shrink-0" aria-hidden="true" />}
						/>
						<ImpactAuditListBox
							title="Blast Radius (Callers / Callees 1-hop)"
							items={impactAudit.blastRadiusCallers}
							testId="impact-audit-callers"
							boxClassName="border-border bg-background/80 text-muted-foreground"
							listClassName="font-mono text-foreground"
						/>
						<ImpactAuditListBox
							title="Regression Tests bắt buộc"
							items={impactAudit.regressionTests}
							testId="impact-audit-regression-tests"
							boxClassName="border-border bg-background/80 text-muted-foreground"
							listClassName="font-mono text-foreground"
							icon={<FlaskConical className="size-3 shrink-0" aria-hidden="true" />}
						/>
						{impactAudit.harnessPrecedenceNote ? (
							<p
								className="rounded border border-sky-600/30 bg-sky-500/10 px-2 py-1.5 text-[10.5px] text-sky-950 dark:border-sky-400/35 dark:bg-sky-500/15 dark:text-sky-100"
								data-testid="impact-audit-precedence-note"
							>
								<span className="font-semibold">Harness V2 Precedence: </span>
								<span>{impactAudit.harnessPrecedenceNote}</span>
							</p>
						) : null}
					</div>
				</details>
			) : null}
		</div>
	);
}

export function HarnessStudioRedTeamFindings({ findings }: { findings: HarnessReviewFinding[] }) {
	if (findings.length === 0) return null;
	return (
		<div className="space-y-1.5 pt-1" data-testid="harness-redteam-findings">
			<div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-950 dark:text-violet-200">
				<ShieldAlert className="size-3.5 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden="true" />
				<span>Black-Box Hacker Findings (PoC)</span>
			</div>
			<ul className="space-y-1.5">
				{findings.map((finding, idx) => {
					const pocSteps = parsePoCSteps(finding.pocSteps);
					const code = finding.acId || finding.id || "POC";
					const surface = finding.scope || finding.file || "SurfaceManifest";
					const detail = finding.evidence || finding.description || finding.title || finding.message;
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
									{surface}{finding.line ? `:${finding.line}` : ""}
								</span>
							</div>
							{finding.attackVector ? (
								<div data-testid={`redteam-attack-vector-${idx}`}>
									<span className="font-semibold text-violet-950 dark:text-violet-200">Attack Vector: </span>
									<span className="text-foreground">{finding.attackVector}</span>
								</div>
							) : null}
							{pocSteps.length > 0 ? (
								<div className="space-y-0.5">
									<span className="font-semibold text-violet-950 dark:text-violet-200">PoC Steps:</span>
									<ol className="list-decimal space-y-0.5 pl-4 text-foreground" data-testid={`redteam-poc-steps-${idx}`}>
										{pocSteps.map((step, stepIdx) => <li key={`${idx}-step-${stepIdx}`}>{step}</li>)}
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
