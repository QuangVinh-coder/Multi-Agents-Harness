import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	harnessFetch,
	resolveApiBaseUrl,
	useHarnessEventsSubscription,
	type HarnessReviewFinding,
	type HarnessReviewRound,
} from "./harness-grant-api";
import { harnessFetchOptional, parseJsonRecord } from "./harness-studio-api";
import {
	HARNESS_MEMORIES_QUERY_ROOT,
	HARNESS_STUDIO_ROUTES,
	harnessEvidenceQueryKey,
	harnessExperienceMemoriesQueryKey,
	type HarnessEvidenceArtifact,
	type HarnessEvidenceKind,
	type HarnessExperienceMemory,
	type HarnessExperienceStatus,
} from "./harness-studio-types";

function normalizeEvidenceArtifact(raw: Record<string, unknown>): HarnessEvidenceArtifact | null {
	const id = typeof raw.id === "string" ? raw.id : "";
	const filePath = typeof raw.filePath === "string" ? raw.filePath : "";
	if (!id && !filePath) return null;
	return {
		id: id || filePath,
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		sessionId: typeof raw.sessionId === "string" ? raw.sessionId : "",
		runId: typeof raw.runId === "string" ? raw.runId : "",
		...(typeof raw.roundId === "string" ? { roundId: raw.roundId } : {}),
		...(typeof raw.acId === "string" ? { acId: raw.acId } : {}),
		...(typeof raw.guildId === "string" ? { guildId: raw.guildId } : {}),
		kind: (typeof raw.kind === "string" ? raw.kind : "playmode_screenshot") as HarnessEvidenceKind,
		...(typeof raw.producer === "string" && raw.producer.trim()
			? { producer: raw.producer.trim().toLowerCase() }
			: {}),
		filePath,
		sha256: typeof raw.sha256 === "string" ? raw.sha256 : "",
		...(typeof raw.mimeType === "string" ? { mimeType: raw.mimeType } : {}),
		metrics: parseJsonRecord(raw.metrics ?? raw.metricsJson),
		verifiedRevision: typeof raw.verifiedRevision === "string" ? raw.verifiedRevision : "",
		...(typeof raw.previewUrl === "string" ? { previewUrl: raw.previewUrl } : {}),
		...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
	};
}

export async function fetchHarnessEvidenceArtifacts(params: {
	projectId?: string;
	sessionId?: string;
}): Promise<HarnessEvidenceArtifact[]> {
	let raw: unknown = null;
	if (params.sessionId) {
		raw = await harnessFetchOptional<unknown>(
			HARNESS_STUDIO_ROUTES.sessionEvidence(params.sessionId),
		);
		if (!raw && params.projectId) {
			raw = await harnessFetchOptional<unknown>(
				HARNESS_STUDIO_ROUTES.projectEvidence(params.projectId, params.sessionId),
			);
		}
	} else if (params.projectId) {
		raw = await harnessFetchOptional<unknown>(
			HARNESS_STUDIO_ROUTES.projectEvidence(params.projectId),
		);
	}
	if (!raw) return [];
	const items = Array.isArray(raw)
		? raw
		: ((raw as { artifacts?: unknown[]; evidence?: unknown[]; items?: unknown[] }).artifacts ??
			(raw as { evidence?: unknown[] }).evidence ??
			(raw as { items?: unknown[] }).items ??
			[]);
	return items
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map(normalizeEvidenceArtifact)
		.filter((item): item is HarnessEvidenceArtifact => item !== null);
}

export function useHarnessEvidenceArtifacts(params: {
	projectId?: string;
	sessionId?: string;
	enabled?: boolean;
}) {
	const enabled = (params.enabled ?? true) && Boolean(params.projectId || params.sessionId);
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessEvidenceQueryKey(params.projectId, params.sessionId),
		queryFn: () => fetchHarnessEvidenceArtifacts(params),
		enabled,
	});
}

function normalizeExperienceMemory(raw: Record<string, unknown>): HarnessExperienceMemory | null {
	const id = typeof raw.id === "string" ? raw.id : "";
	const symptom = typeof raw.symptom === "string" ? raw.symptom : "";
	const guardrailRule = typeof raw.guardrailRule === "string" ? raw.guardrailRule : "";
	if (!id && !symptom && !guardrailRule) return null;
	return {
		id: id || `${String(raw.guildId ?? "guild")}:${String(raw.defectFingerprint ?? symptom)}`,
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		guildId: typeof raw.guildId === "string" ? raw.guildId : "",
		...(typeof raw.sourceSessionId === "string" ? { sourceSessionId: raw.sourceSessionId } : {}),
		...(typeof raw.sourceRoundId === "string" ? { sourceRoundId: raw.sourceRoundId } : {}),
		defectFingerprint: typeof raw.defectFingerprint === "string" ? raw.defectFingerprint : "",
		severity: typeof raw.severity === "string" ? raw.severity : "MAJOR",
		symptom,
		rootCause: typeof raw.rootCause === "string" ? raw.rootCause : "",
		guardrailRule,
		...(typeof raw.reproCheck === "string" ? { reproCheck: raw.reproCheck } : {}),
		...(typeof raw.promotedGateCmd === "string" ? { promotedGateCmd: raw.promotedGateCmd } : {}),
		hitCount: typeof raw.hitCount === "number" ? raw.hitCount : 1,
		status: (typeof raw.status === "string" ? raw.status : "ACTIVE") as HarnessExperienceStatus,
		...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
	};
}

export async function fetchHarnessExperienceMemories(params: {
	projectId: string;
	guildId?: string;
	limit?: number;
}): Promise<HarnessExperienceMemory[]> {
	let raw = await harnessFetchOptional<
		unknown[] | { memories?: unknown[]; experiences?: unknown[]; items?: unknown[] }
	>(HARNESS_STUDIO_ROUTES.projectExperienceQuery(params.projectId, params.guildId, params.limit));
	if (!raw) {
		raw = await harnessFetchOptional(
			HARNESS_STUDIO_ROUTES.projectExperience(params.projectId, params.guildId, params.limit),
		);
	}
	if (!raw) return [];
	const items = Array.isArray(raw) ? raw : (raw.memories ?? raw.experiences ?? raw.items ?? []);
	return items
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map(normalizeExperienceMemory)
		.filter((item): item is HarnessExperienceMemory => item !== null);
}

export function useHarnessExperienceMemories(params: {
	projectId?: string;
	guildId?: string;
	enabled?: boolean;
}) {
	const active = (params.enabled ?? true) && Boolean(params.projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: params.projectId
			? harnessExperienceMemoriesQueryKey(params.projectId, params.guildId)
			: ["harness", "memories", "none"],
		queryFn: () =>
			params.projectId
				? fetchHarnessExperienceMemories({
						projectId: params.projectId,
						guildId: params.guildId,
					})
				: Promise.resolve([]),
		enabled: active,
	});
}

export function useSeedHarnessExperienceMemories(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (targetProjectId?: string) => {
			const pid = targetProjectId ?? projectId ?? "";
			if (!pid) throw new Error("projectId is required");
			return harnessFetch<unknown>(HARNESS_STUDIO_ROUTES.seedProjectExperience(pid), {
				method: "POST",
				body: JSON.stringify({}),
			});
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: HARNESS_MEMORIES_QUERY_ROOT }),
	});
}

export function isRedTeamFinding(
	finding: HarnessReviewFinding,
	round?: Pick<HarnessReviewRound, "reviewerRole" | "stage" | "status">,
): boolean {
	if (Boolean(finding.attackVector?.trim())) return true;
	if (parsePoCSteps(finding.pocSteps).length > 0) return true;
	const findingRole = (finding.reviewerRole ?? "").trim().toUpperCase();
	if (
		findingRole === "RED_TEAM" ||
		findingRole === "BLACKBOX_HACKER" ||
		findingRole === "BLACKBOX_REDTEAM"
	) {
		return true;
	}
	if (findingRole) return false;
	const roundRole = (round?.reviewerRole ?? "").trim().toUpperCase();
	return (
		roundRole === "RED_TEAM" ||
		roundRole === "BLACKBOX_HACKER" ||
		roundRole === "BLACKBOX_REDTEAM"
	);
}

export function parsePoCSteps(pocSteps?: string[] | string): string[] {
	if (!pocSteps) return [];
	if (Array.isArray(pocSteps)) {
		return pocSteps.map((s) => String(s).trim()).filter(Boolean);
	}
	const trimmed = pocSteps.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith("[")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) {
				return parsed.map((s) => String(s).trim()).filter(Boolean);
			}
		} catch {
			// Fall back to line splitting.
		}
	}
	return trimmed
		.split(/\r?\n/)
		.map((line) => line.replace(/^\s*\d+[.)]\s*/, "").trim())
		.filter(Boolean);
}

export function evidenceKindLabel(kind: HarnessEvidenceKind): string {
	switch (kind) {
		case "contact_sheet_6view":
			return "6-view Contact Sheet";
		case "wireframe":
			return "Wireframe Overlay";
		case "uv_checker":
			return "UV Checker";
		case "blender_viewport_8view":
			return "8-view Blender Viewport";
		case "urp_filmstrip_8frame":
			return "URP 8-frame Filmstrip";
		case "playmode_screenshot":
			return "PlayMode Screenshot";
		case "browser_screenshot":
			return "Browser Screenshot";
		case "http_transcript":
			return "HTTP Transcript";
		case "test_report":
			return "Test Report";
		case "audio_sync_report":
			return "Audio Sync Report";
		case "acid_race_report":
			return "ACID / Race Report";
		case "vram_fps_profile":
			return "VRAM & FPS Profile";
		case "redteam_poc":
			return "Red-Team PoC";
		default:
			return kind;
	}
}

const VISUAL_EVIDENCE_KINDS = new Set<string>([
	"contact_sheet_6view",
	"wireframe",
	"uv_checker",
	"blender_viewport_8view",
	"urp_filmstrip_8frame",
	"playmode_screenshot",
	"browser_screenshot",
]);

export function isVisualEvidenceArtifact(artifact: HarnessEvidenceArtifact): boolean {
	if (artifact.mimeType?.toLowerCase().startsWith("image/")) return true;
	if (/\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(artifact.filePath)) return true;
	return VISUAL_EVIDENCE_KINDS.has(artifact.kind);
}

export function buildHarnessEvidenceRawUrl(artifact: HarnessEvidenceArtifact): string | null {
	if (artifact.previewUrl?.trim()) return artifact.previewUrl.trim();
	const fp = artifact.filePath?.trim() ?? "";
	if (/^(https?:|data:|blob:|file:)/i.test(fp)) return fp;
	const evidenceId = artifact.id?.trim() ?? "";
	const hasRegisteredEvidenceId = Boolean(evidenceId) && evidenceId !== fp;
	const projectId = artifact.projectId?.trim() ?? "";
	const sessionId = artifact.sessionId?.trim() ?? "";
	if (hasRegisteredEvidenceId && projectId) {
		return `${resolveApiBaseUrl()}${HARNESS_STUDIO_ROUTES.projectEvidenceRaw(projectId, evidenceId)}`;
	}
	if (hasRegisteredEvidenceId && sessionId) {
		return `${resolveApiBaseUrl()}${HARNESS_STUDIO_ROUTES.sessionEvidenceRaw(sessionId, evidenceId)}`;
	}
	if (sessionId && fp) {
		return `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/workspace/file/blob?path=${encodeURIComponent(fp)}`;
	}
	return null;
}

export function resolveEvidencePreviewUrl(artifact: HarnessEvidenceArtifact): string | null {
	return buildHarnessEvidenceRawUrl(artifact);
}
