import type {
	HarnessBlockedCode,
	HarnessUnifiedRunMode,
	HarnessUnifiedRunPreset,
	HarnessUnifiedRunStatus,
} from "./harness-types";

export const HARNESS_PACKS_QUERY_ROOT = ["harness", "packs"] as const;
export const harnessBuiltinPacksQueryKey = () => ["harness", "packs", "builtin"] as const;
export const harnessProjectPacksQueryKey = (projectId: string) =>
	["harness", "packs", "project", projectId] as const;

export interface HarnessBatchTraceFilter {
	nodeId?: string;
	phaseNo?: number;
	stepKind?: string;
	afterSeq?: number;
	limit?: number;
}

export const harnessBatchTraceFilteredQueryKey = (
	projectId: string,
	batchId: string,
	filters?: HarnessBatchTraceFilter,
) =>
	[
		"harness", "batch-trace", projectId, batchId,
		filters?.nodeId?.trim() ?? "", filters?.phaseNo ?? 0,
		filters?.stepKind?.trim().toUpperCase() ?? "", filters?.afterSeq ?? 0, filters?.limit ?? 200,
	] as const;

/** Refreshing this key refreshes the lists of undone tasks of all runs. */
export const HARNESS_TASK_UNDOS_QUERY_ROOT = ["harness", "task-undos"] as const;
/** The list of undone tasks of one run. */
export const harnessTaskUndosQueryKey = (projectId: string, batchId: string) =>
	["harness", "task-undos", projectId, batchId] as const;

/** Refreshing this key reads again where the tasks of every project on the screen work. */
export const HARNESS_WORKPLACE_QUERY_ROOT = ["harness", "workplace"] as const;
/** Where the tasks of one project work now. */
export const harnessWorkplaceQueryKey = (projectId: string) => ["harness", "workplace", projectId] as const;

export type HarnessSliceEnforcement = "warn" | "enforce" | (string & {});

export interface HarnessPackDetectSpec {
	weight: number;
	allFiles?: string[];
	anyFiles?: string[];
	anyPackageJsonDeps?: string[];
}

export interface HarnessPackWorkspaceSpec {
	defaultMode: string;
	protectedBranches: string[];
	ignoreGlobs: string[];
	autoPairSidecarExts: string[];
	activeProcessNames: string[];
}

/** The pack supplies an optional shell for every verification command. */
export interface HarnessPackDefaultCommandsSpec {
	shell?: string;
	lintCmd?: string;
	testCmd?: string;
	realAppCmd?: string;
	lintScripts?: string[];
	testScripts?: string[];
	realAppScripts?: string[];
	fallbackRealAppCmd?: string;
}

export interface HarnessPackEvidenceKindSpec {
	/** The daemon runs this pack command and collects fresh files before review. */
	readonly command?: string;
	readonly outputGlobs?: string[];
	id: string;
	visual: boolean;
	requireTrustedProducerLayer2: boolean;
	carryForwardInvalidatedByExts?: string[];
}

export interface HarnessPackSliceLimitsSpec {
	maxFilesPerNode: number;
	maxDiffLines: number;
	enforcement: HarnessSliceEnforcement;
}

export interface HarnessPackVerificationSpec {
	protectedVerificationGlobs: string[];
	defaultCommands: HarnessPackDefaultCommandsSpec;
	evidenceKinds: HarnessPackEvidenceKindSpec[];
	sliceLimits: HarnessPackSliceLimitsSpec;
}

export interface HarnessPackRedTeamPolicySpec {
	mode: string;
	allowedMcpServers: string[];
	allowCodexLoopbackHttpProbe: boolean;
	promptRules: string[];
}

export interface HarnessPackGuildSpec {
	id: string;
	aliases?: string[];
	departmentNo: number;
	displayName: string;
	defaultRoleTier?: string;
	allowedWriteGlobs: string[];
	allowedMcpServers: string[];
	requiredEvidenceKinds: string[];
	defaultMutexKeys: string[];
	antiMockRules: string[];
}

export interface HarnessPackSummary {
	apiVersion: string;
	id: string;
	displayName: string;
	description?: string;
	legacyVerificationProfile: string;
	source?: string;
	guildCount: number;
	detect: HarnessPackDetectSpec;
	workspace: HarnessPackWorkspaceSpec;
	verification: HarnessPackVerificationSpec;
	redTeamPolicy: HarnessPackRedTeamPolicySpec;
	guilds: HarnessPackGuildSpec[];
}

export interface ListHarnessPacksResponse { packs: HarnessPackSummary[]; }

/** Effective project checks include the shell even for commands saved in Settings. */
export interface ResolvedHarnessPackCommands {
	shell?: string;
	lintCmd: string;
	testCmd: string;
	realAppTestCmd: string;
	holdoutVerificationCmd?: string;
	savedLintCmd?: string;
	savedTestCmd?: string;
	savedRealAppTestCmd?: string;
	suggestedLintCmd?: string;
	suggestedTestCmd?: string;
	suggestedRealAppTestCmd?: string;
	detectedProfile?: string;
	detectedSource?: string;
}

/** Shows the selected pack's interpreter before launch. Choosing a pack that
 * uses host defaults must also clear the previous pack's shell label.
 */
export function selectedVerificationShell(packsData: ProjectHarnessPacksResponse | undefined, packId: string) {
	if (!packsData) return undefined;
	if (!packId || packId === packsData.activePackId) return packsData.resolvedCommands?.shell;
	const selectedPack = packsData.packs.find((pack) => pack.id === packId);
	return selectedPack?.verification.defaultCommands.shell;
}

export interface ProjectHarnessPacksResponse {
	projectId: string;
	activePackId: string;
	detectedPackId: string;
	packs: HarnessPackSummary[];
	resolvedCommands: ResolvedHarnessPackCommands;
}

export interface StartHarnessUnifiedRunPayload {
	batchId?: string;
	packId?: string;
	preset?: HarnessUnifiedRunPreset;
	runMode?: HarnessUnifiedRunMode;
	brief?: string;
	rootSessionId?: string;
	sessionIds?: string[];
	integrationSessionId?: string;
	durationHours?: number;
	maxParallel?: number;
	maxRepairIterations?: number;
	maxTokenBudget?: number;
	quarantineOnStuck?: boolean;
	lintCmd?: string;
	testCmd?: string;
	wait?: boolean;
}

export interface HarnessUnifiedRun {
	batchId: string;
	projectId: string;
	packId: string;
	preset: HarnessUnifiedRunPreset;
	runMode: HarnessUnifiedRunMode;
	status: HarnessUnifiedRunStatus;
	currentPhase: number;
	completedPhase: number;
	pausedAtPhase?: number;
	selectedSessionIds?: string[];
	integrationSessionId?: string;
	deadlineAt?: string;
	maxRepairIterations: number;
	maxTokenBudget?: number;
	tokensUsed?: number;
	quarantineOnStuck?: boolean;
	finalRevision?: string;
	errorMessage?: string;
	totalNodes: number;
	doneNodes: string[];
	quarantinedNodes: string[];
	blockedNodes: string[];
	runningNodes?: string[];
	pendingNodes?: string[];
	/** Who writes in the project folder while this run waits for it. Undefined when the run does not wait. */
	waitingFor?: string;
	startedAt: string;
	stoppedAt?: string;
	finishedAt?: string;
	updatedAt: string;
}

export interface ListHarnessUnifiedRunsResponse { projectId: string; runs: HarnessUnifiedRun[]; }

export interface ReplayHarnessUnifiedRunPayload {
	fromNodeId?: string;
	fromPhase?: number;
	resetDownstream?: boolean;
	runMode?: HarnessUnifiedRunMode;
	note?: string;
	wait?: boolean;
}

export interface HarnessBatchTrace {
	seq: number;
	id: string;
	projectId: string;
	batchId: string;
	nodeId?: string;
	sessionId?: string;
	runId?: string;
	roundId?: string;
	phaseNo: number;
	stepKind: string;
	status: string;
	actorRole?: string;
	provider?: string;
	model?: string;
	revision?: string;
	durationMs: number;
	payload?: Record<string, unknown>;
	payloadJson?: string;
	createdAt: string;
}

export interface ListHarnessBatchTraceResponse { projectId: string; batchId: string; traces: HarnessBatchTrace[]; }

export interface ReportHarnessBlockedPayload {
	runId?: string;
	batchId?: string;
	nodeId?: string;
	phaseNo?: number;
	code: HarnessBlockedCode;
	summary: string;
	attemptedSteps?: string[];
	missingPrerequisite?: string;
	evidencePaths?: string[];
}

export interface EscapeHatchDetails {
	code: HarnessBlockedCode;
	summary: string;
	missingPrerequisite?: string;
	attemptedSteps: string[];
	evidencePaths: string[];
}

const enc = encodeURIComponent;
/** The daemon's addresses for packs, runs, their timeline, undone tasks, and the workplace. */
export const HARNESS_V2_ROUTES = {
	builtinPacks: "/api/v1/harness/packs",
	projectPacks: (projectId: string) => `/api/v1/projects/${enc(projectId)}/harness-packs`,
	projectRuns: (projectId: string, limit?: number) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs${limit && limit > 0 ? `?limit=${enc(String(limit))}` : ""}`,
	projectRun: (projectId: string, batchId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}`,
	continueRun: (projectId: string, batchId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}/continue`,
	stopRun: (projectId: string, batchId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}/stop`,
	replayRun: (projectId: string, batchId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}/replay`,
	taskUndos: (projectId: string, batchId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-task-undos?batchId=${enc(batchId)}`,
	workplace: (projectId: string) => `/api/v1/projects/${enc(projectId)}/harness-workplace`,
	restoreTask: (projectId: string, batchId: string, nodeId: string) =>
		`/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}/nodes/${enc(nodeId)}/restore`,
	batchTrace: (projectId: string, batchId: string, filter?: HarnessBatchTraceFilter) => {
		const s = new URLSearchParams();
		if (filter?.nodeId?.trim()) s.set("nodeId", filter.nodeId.trim());
		if (filter?.phaseNo && filter.phaseNo > 0) s.set("phaseNo", String(filter.phaseNo));
		if (filter?.stepKind?.trim()) s.set("stepKind", filter.stepKind.trim().toUpperCase());
		if (filter?.afterSeq && filter.afterSeq > 0) s.set("afterSeq", String(filter.afterSeq));
		if (filter?.limit && filter.limit > 0) s.set("limit", String(filter.limit));
		const qs = s.toString();
		return `/api/v1/projects/${enc(projectId)}/harness-runs/${enc(batchId)}/trace${qs ? `?${qs}` : ""}`;
	},
	reportBlocked: (sessionId: string) => `/api/v1/sessions/${enc(sessionId)}/harness-review/report-blocked`,
} as const;

export function isHarnessUnifiedRunActive(run?: Pick<HarnessUnifiedRun, "status"> | null): boolean {
	const status = (run?.status ?? "").trim().toUpperCase();
	return status === "RUNNING" || status === "AWAITING_STEP_APPROVAL" || status === "STOPPING";
}
