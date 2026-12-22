import type { HarnessEvidenceProducer, HarnessRoleFallback, HarnessRoleScopeType } from "./harness-types";
import type { HarnessSliceEnforcement } from "./harness-unified-types";

export const HARNESS_STUDIO_POLICY_QUERY_ROOT = ["harness", "studio-policy"] as const;
export const harnessStudioPolicyQueryKey = (projectId: string) =>
	["harness", "studio-policy", projectId] as const;
export const HARNESS_STUDIO_GUILDS_QUERY_ROOT = ["harness", "studio-guilds"] as const;
export const harnessStudioGuildsQueryKey = (scopeType?: string, scopeId?: string) =>
	["harness", "studio-guilds", scopeType ?? "all", scopeId ?? "all"] as const;
export const HARNESS_DAG_QUERY_ROOT = ["harness", "dag"] as const;
export const harnessStudioDagQueryKey = (projectId: string, batchId?: string) =>
	["harness", "dag", projectId, batchId ?? "latest"] as const;
export const harnessStudioDagSnapshotQueryKey = (projectId: string, batchId?: string) =>
	["harness", "dag", "snapshot", projectId, batchId ?? "latest"] as const;
export const HARNESS_CONTRACTS_QUERY_ROOT = ["harness", "contracts"] as const;
export const harnessQualityContractsQueryKey = (projectId: string, sessionId?: string) =>
	["harness", "contracts", projectId || "all", sessionId ?? "all"] as const;
export const HARNESS_EVIDENCE_QUERY_ROOT = ["harness", "evidence"] as const;
export const harnessEvidenceQueryKey = (projectId?: string, sessionId?: string) =>
	["harness", "evidence", projectId ?? "all", sessionId ?? "all"] as const;
export const HARNESS_LEASES_QUERY_ROOT = ["harness", "leases"] as const;
export const harnessResourceLeasesQueryKey = (projectId: string) =>
	["harness", "leases", projectId] as const;
export const HARNESS_MEMORIES_QUERY_ROOT = ["harness", "memories"] as const;
export const harnessExperienceMemoriesQueryKey = (projectId: string, guildId?: string) =>
	["harness", "memories", projectId, guildId ?? "all"] as const;

export type HarnessAutonomyMode = "MANUAL_GRANTS" | "ZERO_TOUCH_DEV_LEASE" | (string & {});
export type HarnessWorkspaceMode = "WORKTREE" | "IN_PLACE_BRANCH_LEASE" | (string & {});
export type HarnessVerificationProfile =
	| "generic"
	| "web"
	| "go-daemon"
	| "unity-3d-studio"
	| (string & {});

export const HARNESS_VERIFICATION_PROFILES: ReadonlyArray<{
	value: HarnessVerificationProfile;
	label: string;
}> = [
	{ value: "generic", label: "Generic (Mặc định)" },
	{ value: "web", label: "Web / Frontend (web)" },
	{ value: "go-daemon", label: "Go Daemon / CLI (go-daemon)" },
	{ value: "unity-3d-studio", label: "Unity 6 & Blender 5.2 Studio (unity-3d-studio)" },
];

export const STUDIO_GUILD_CATALOG = [
	{ id: "guild.design_economy", departmentNo: 1, code: "01", label: "Thiết kế & Kinh tế", readOnlyOnly: false },
	{ id: "guild.concept_art", departmentNo: 2, code: "02", label: "Concept Art & Mỹ thuật", readOnlyOnly: false },
	{ id: "guild.3d_techart", departmentNo: 3, code: "03", label: "3D Modeling & TechArt", readOnlyOnly: false },
	{ id: "guild.rig_anim", departmentNo: 4, code: "04", label: "Rigging & Animation", readOnlyOnly: false },
	{ id: "guild.vfx_rendering", departmentNo: 5, code: "05", label: "VFX, Shader & Rendering", readOnlyOnly: false },
	{ id: "guild.audio", departmentNo: 6, code: "06", label: "Âm thanh & SFX", readOnlyOnly: false },
	{ id: "guild.gameplay_ui", departmentNo: 7, code: "07", label: "Gameplay & Giao diện", readOnlyOnly: false },
	{ id: "guild.netcode_backend", departmentNo: 8, code: "08", label: "Netcode & Backend", readOnlyOnly: false },
	{ id: "guild.pipeline_tooling", departmentNo: 9, code: "09", label: "Pipeline & Công cụ", readOnlyOnly: false },
	{ id: "guild.qa_perf_redteam", departmentNo: 10, code: "10", label: "QA, Hiệu năng & Red-Team", readOnlyOnly: true },
	{ id: "guild.l10n_liveops", departmentNo: 11, code: "11", label: "Bản địa hóa & LiveOps", readOnlyOnly: false },
	{ id: "guild.harness_meta", departmentNo: 12, code: "12", label: "Harness Meta & Kiến trúc", readOnlyOnly: false },
] as const;

export type StudioGuildCatalogItem = (typeof STUDIO_GUILD_CATALOG)[number];
export type StudioGuildId = StudioGuildCatalogItem["id"] | (string & {});

export function studioGuildInfo(guildId?: string): {
	id: string;
	code: string;
	departmentNo: number;
	label: string;
	readOnlyOnly: boolean;
} | null {
	const trimmed = guildId?.trim() ?? "";
	if (!trimmed) return null;
	const found = STUDIO_GUILD_CATALOG.find(
		(item) => item.id === trimmed || item.code === trimmed || String(item.departmentNo) === trimmed,
	);
	if (found) return found;
	return {
		id: trimmed,
		code: "--",
		departmentNo: 0,
		label: trimmed,
		readOnlyOnly: false,
	};
}

export const STUDIO_DAG_PHASES = [
	{ phaseNo: 1, kind: "INTAKE_DAG", label: "1. Intake DAG" },
	{ phaseNo: 2, kind: "QUALITY_CONTRACT", label: "2. Quality Contract" },
	{ phaseNo: 3, kind: "SPECIALIST_EXEC", label: "3. Specialist Exec" },
	{ phaseNo: 4, kind: "INTEGRATED_UAT", label: "4. Integrated UAT" },
	{ phaseNo: 5, kind: "BLACKBOX_REDTEAM", label: "5. Black-Box RedTeam" },
	{ phaseNo: 6, kind: "RELEASE_DISTILL", label: "6. Release & Distill" },
] as const;

export type StudioDagPhaseKind = (typeof STUDIO_DAG_PHASES)[number]["kind"] | (string & {});

export interface HarnessProjectPolicy {
	projectId: string;
	autonomyMode: HarnessAutonomyMode;
	workspaceMode: HarnessWorkspaceMode;
	protectedBranches: string[];
	verificationProfile: HarnessVerificationProfile;
	packId?: string;
	protectedVerificationGlobs?: string[];
	holdoutVerificationDir?: string;
	holdoutVerificationCmd?: string;
	maxFilesPerNode?: number;
	maxDiffLines?: number;
	sliceEnforcement?: HarnessSliceEnforcement;
	ignoreGlobs: string[];
	autoPairSidecarExts: string[];
	activeProcessNames: string[];
	maxRedteamRounds: number;
	maxRepairIterations: number;
	updatedAt?: string;
	workspacePath?: string;
	defaultBranch?: string;
	currentBranch?: string;
	detachedHead?: boolean;
	currentBranchProtected?: boolean;
	orchestratorWorkspaceMode?: string;
	orchestratorWorkspaceMismatch?: boolean;
}

export interface UpdateHarnessProjectPolicyPayload {
	autonomyMode?: HarnessAutonomyMode;
	workspaceMode?: HarnessWorkspaceMode;
	protectedBranches?: string[];
	verificationProfile?: HarnessVerificationProfile;
	packId?: string;
	protectedVerificationGlobs?: string[];
	holdoutVerificationDir?: string;
	holdoutVerificationCmd?: string;
	maxFilesPerNode?: number;
	maxDiffLines?: number;
	sliceEnforcement?: HarnessSliceEnforcement;
	ignoreGlobs?: string[];
	autoPairSidecarExts?: string[];
	activeProcessNames?: string[];
	maxRedteamRounds?: number;
	maxRepairIterations?: number;
}

export interface HarnessStudioGuild {
	scopeType: HarnessRoleScopeType;
	scopeId: string;
	guildId: StudioGuildId;
	departmentNo: number;
	displayName: string;
	allowedWriteGlobs?: string[];
	allowedMcpServers?: string[];
	requiredEvidenceKinds?: string[];
	defaultMutexKeys?: string[];
	antiMockRules?: string[];
	provider: string;
	model: string;
	effort: string;
	fallbacks?: HarnessRoleFallback[];
	updatedAt?: string;
}

export interface UpsertHarnessStudioGuildPayload {
	scopeType: HarnessRoleScopeType;
	scopeId: string;
	guildId: StudioGuildId;
	departmentNo?: number;
	displayName?: string;
	allowedWriteGlobs?: string[];
	allowedMcpServers?: string[];
	requiredEvidenceKinds?: string[];
	defaultMutexKeys?: string[];
	antiMockRules?: string[];
	provider: string;
	model: string;
	effort?: string;
	fallbacks?: HarnessRoleFallback[];
}

export interface HarnessAcceptanceCriterion {
	id: string;
	title?: string;
	description?: string;
	guildId?: string;
	mandatory: boolean;
	verificationMethod?: string;
	antiMockRule?: string;
	requiredEvidenceKind?: string;
	status?: "PASS" | "FAIL" | "PENDING" | (string & {});
}

export interface HarnessQualityContract {
	id: string;
	projectId: string;
	batchId?: string;
	rootSessionId?: string;
	normalizedBrief: string;
	acceptanceCriteria: HarnessAcceptanceCriterion[];
	rubric?: Record<string, unknown>;
	interfaceContracts?: Record<string, unknown>;
	architectProvider: string;
	architectModel: string;
	lockedAt?: string;
	updatedAt?: string;
}

export type HarnessDagNodeStatus =
	| "PENDING"
	| "WAITING"
	| "READY"
	| "RUNNING"
	| "DONE"
	| "COMPLETED"
	| "QUARANTINED"
	| "BLOCKED"
	| "FAILED"
	| "SKIPPED"
	| (string & {});

export interface HarnessDagNode {
	id: string;
	batchId: string;
	projectId: string;
	sessionId: string;
	phaseNo: number;
	phaseKind: StudioDagPhaseKind;
	guildId: string;
	title: string;
	taskPrompt?: string;
	dependsOnNodeIds: string[];
	allowedFilesScope: string;
	requiredMutexKeys: string[];
	status: HarnessDagNodeStatus;
	checkpointRevision?: string;
	handoffRevision?: string;
	handoffPayload?: Record<string, unknown>;
	blockReason?: string;
	seqOrder: number;
	updatedAt?: string;
}

export type HarnessEvidenceKind =
	| "contact_sheet_6view"
	| "wireframe"
	| "uv_checker"
	| "blender_viewport_8view"
	| "urp_filmstrip_8frame"
	| "playmode_screenshot"
	| "browser_screenshot"
	| "http_transcript"
	| "test_report"
	| "audio_sync_report"
	| "acid_race_report"
	| "vram_fps_profile"
	| "redteam_poc"
	| (string & {});

export interface HarnessEvidenceArtifact {
	id: string;
	projectId: string;
	sessionId: string;
	runId: string;
	roundId?: string;
	acId?: string;
	guildId?: string;
	kind: HarnessEvidenceKind;
	producer?: HarnessEvidenceProducer;
	filePath: string;
	sha256: string;
	mimeType?: string;
	metrics: Record<string, unknown>;
	verifiedRevision: string;
	previewUrl?: string;
	createdAt?: string;
}

export interface HarnessResourceLease {
	resourceKey: string;
	projectId: string;
	holderSessionId: string;
	holderRunId: string;
	holderPid?: number;
	branchName?: string;
	preLeaseHeadSha?: string;
	preLeaseTreeSha?: string;
	acquiredAt: string;
	expiresAt: string;
	updatedAt?: string;
}

export type HarnessExperienceStatus = "ACTIVE" | "PROMOTED" | "ARCHIVED" | (string & {});

export interface HarnessExperienceMemory {
	id: string;
	projectId: string;
	guildId: string;
	sourceSessionId?: string;
	sourceRoundId?: string;
	defectFingerprint: string;
	severity: string;
	symptom: string;
	rootCause: string;
	guardrailRule: string;
	reproCheck?: string;
	promotedGateCmd?: string;
	hitCount: number;
	status: HarnessExperienceStatus;
	createdAt?: string;
	updatedAt?: string;
}

export interface HarnessStudioDagSnapshot {
	nodes: HarnessDagNode[];
	leases: HarnessResourceLease[];
	currentPhase?: number;
	batchId?: string;
	batchRunStatus?: HarnessStudioDagBatchRunStatus;
	quarantinedNodes?: string[];
	blockedNodes?: string[];
	batchRun?: HarnessStudioDagBatchRunState;
}

export interface RunHarnessStudioDagPayload {
	quarantineOnStuck?: boolean;
	maxParallel?: number;
}

export type HarnessStudioDagBatchRunStatus =
	| "IDLE"
	| "RUNNING"
	| "COMPLETED"
	| "COMPLETED_WITH_QUARANTINE"
	| "FAILED"
	| (string & {});

export interface HarnessStudioDagBatchRunState {
	batchId: string;
	projectId: string;
	status: HarnessStudioDagBatchRunStatus;
	currentPhase?: number;
	completedPhase?: number;
	doneNodes?: number;
	quarantinedNodes?: number;
	blockedNodes?: number;
	totalNodes?: number;
	finalRevision?: string;
	error?: string;
	startedAt?: string;
	finishedAt?: string;
	updatedAt?: string;
}

export type StudioDagPhaseState =
	| "IDLE"
	| "PENDING"
	| "RUNNING"
	| "DONE"
	| "QUARANTINED"
	| "BLOCKED";

export interface StudioDagPhaseSummary {
	phaseNo: number;
	kind: string;
	label: string;
	state: StudioDagPhaseState;
	doneCount: number;
	quarantinedCount: number;
	totalCount: number;
}

export interface HardwareMutexPillSummary {
	slotId: "gpu" | "blender" | "unity" | "branch";
	label: string;
	held: boolean;
	lease?: HarnessResourceLease;
	detail?: string;
}

export interface StudioDagQueueEntry {
	nodeId: string;
	sessionId?: string;
	title: string;
	guildId: string;
	phaseNo: number;
	status: HarnessDagNodeStatus;
	waitingReason?: string;
	blockReason?: string;
}

export const HARNESS_STUDIO_ROUTES = {
	projectPolicy: (projectId: string) =>
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-policy`,
	studioGuilds: "/api/v1/harness/guilds",
	projectGuilds: (projectId: string) =>
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-guilds`,
	projectDag: (projectId: string, batchId?: string) => {
		const targetBatch = batchId?.trim() || "latest";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-dag/${encodeURIComponent(targetBatch)}`;
	},
	projectDagQueryFallback: (projectId: string, batchId?: string) => {
		const qs = batchId ? `?batchId=${encodeURIComponent(batchId)}` : "";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-dag${qs}`;
	},
	runProjectDag: (projectId: string, batchId?: string) => {
		const targetBatch = batchId?.trim() || "latest";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-dag/${encodeURIComponent(targetBatch)}/run`;
	},
	projectContracts: (
		projectId: string,
		params?: { sessionId?: string; batchId?: string; contractId?: string },
	) => {
		const search = new URLSearchParams();
		if (params?.sessionId) search.set("sessionId", params.sessionId);
		if (params?.batchId) search.set("batchId", params.batchId);
		if (params?.contractId) search.set("contractId", params.contractId);
		const qs = search.toString();
		const suffix = qs ? `?${qs}` : "";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-contracts${suffix}`;
	},
	sessionContract: (sessionId: string) =>
		`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-contract`,
	sessionEvidence: (sessionId: string) =>
		`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-evidence`,
	sessionEvidenceRaw: (sessionId: string, evidenceId: string) =>
		`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-evidence/${encodeURIComponent(evidenceId)}/raw`,
	projectEvidence: (projectId: string, sessionId?: string) => {
		const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-evidence${qs}`;
	},
	projectEvidenceRaw: (projectId: string, evidenceId: string) =>
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-evidence/${encodeURIComponent(evidenceId)}/raw`,
	projectLeases: (projectId: string) =>
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-leases`,
	projectExperienceQuery: (projectId: string, guildId?: string, limit?: number) => {
		const search = new URLSearchParams();
		const trimmedGuild = guildId?.trim();
		if (trimmedGuild && trimmedGuild.toLowerCase() !== "all") {
			search.set("guildId", trimmedGuild);
		}
		if (limit && limit > 0) {
			search.set("limit", String(limit));
		}
		const qs = search.toString();
		const suffix = qs ? `?${qs}` : "";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-experience${suffix}`;
	},
	projectExperience: (projectId: string, guildId?: string, limit?: number) => {
		const targetGuild = guildId?.trim() || "all";
		const qs = limit ? `?limit=${encodeURIComponent(String(limit))}` : "";
		return `/api/v1/projects/${encodeURIComponent(projectId)}/harness-experience/${encodeURIComponent(targetGuild)}${qs}`;
	},
	seedProjectExperience: (projectId: string) =>
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-experience/seed`,
} as const;
