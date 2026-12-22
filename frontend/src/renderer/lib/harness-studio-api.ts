import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { workspaceQueryKeyForHost } from "../hooks/useWorkspaceQuery";
import {
	HarnessHttpError,
	harnessFetch,
	normalizeHarnessRoleFallback,
	parseErrorMessage,
	resolveApiBaseUrl,
	useHarnessEventsSubscription,
	type HarnessRoleFallback,
	type HarnessRoleScopeType,
} from "./harness-grant-api";
import {
	HARNESS_STUDIO_GUILDS_QUERY_ROOT,
	HARNESS_STUDIO_POLICY_QUERY_ROOT,
	HARNESS_STUDIO_ROUTES,
	harnessQualityContractsQueryKey,
	harnessStudioGuildsQueryKey,
	harnessStudioPolicyQueryKey,
	studioGuildInfo,
	type HarnessAcceptanceCriterion,
	type HarnessAutonomyMode,
	type HarnessProjectPolicy,
	type HarnessQualityContract,
	type HarnessStudioGuild,
	type HarnessVerificationProfile,
	type HarnessWorkspaceMode,
	type UpdateHarnessProjectPolicyPayload,
	type UpsertHarnessStudioGuildPayload,
} from "./harness-studio-types";
import { HARNESS_PACKS_QUERY_ROOT } from "./harness-unified-types";

export function parseJsonArray<T>(raw: unknown): T[] {
	if (Array.isArray(raw)) return raw as T[];
	if (typeof raw === "string" && raw.trim()) {
		try {
			const parsed = JSON.parse(raw);
			if (Array.isArray(parsed)) return parsed as T[];
		} catch {
			// Ignore invalid JSON string.
		}
	}
	return [];
}

export function parseJsonRecord(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === "string" && raw.trim()) {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Ignore invalid JSON string.
		}
	}
	return {};
}

export async function harnessFetchOptional<T>(path: string): Promise<T | null> {
	const url = `${resolveApiBaseUrl()}${path}`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	return (await response.json()) as T;
}

export function defaultHarnessProjectPolicy(projectId: string): HarnessProjectPolicy {
	return {
		projectId,
		autonomyMode: "MANUAL_GRANTS",
		workspaceMode: "WORKTREE",
		protectedBranches: ["main", "master"],
		verificationProfile: "generic",
		packId: "",
		protectedVerificationGlobs: [],
		holdoutVerificationDir: "",
		holdoutVerificationCmd: "",
		maxFilesPerNode: 0,
		maxDiffLines: 0,
		sliceEnforcement: "warn",
		ignoreGlobs: [],
		autoPairSidecarExts: [".meta"],
		activeProcessNames: [],
		maxRedteamRounds: 2,
		maxRepairIterations: 3,
	};
}

function normalizeHarnessProjectPolicy(projectId: string, raw: unknown): HarnessProjectPolicy {
	const base = defaultHarnessProjectPolicy(projectId);
	if (!raw || typeof raw !== "object") return base;
	const source =
		"policy" in (raw as Record<string, unknown>) &&
		typeof (raw as { policy?: unknown }).policy === "object" &&
		(raw as { policy?: unknown }).policy !== null
			? (raw as { policy: Record<string, unknown> }).policy
			: (raw as Record<string, unknown>);
	return {
		projectId: typeof source.projectId === "string" && source.projectId ? source.projectId : projectId,
		autonomyMode:
			typeof source.autonomyMode === "string" && source.autonomyMode
				? (source.autonomyMode as HarnessAutonomyMode)
				: base.autonomyMode,
		workspaceMode:
			typeof source.workspaceMode === "string" && source.workspaceMode
				? (source.workspaceMode as HarnessWorkspaceMode)
				: base.workspaceMode,
		protectedBranches:
			parseJsonArray<string>(source.protectedBranches ?? source.protectedBranchesJson).length > 0
				? parseJsonArray<string>(source.protectedBranches ?? source.protectedBranchesJson)
				: base.protectedBranches,
		verificationProfile:
			typeof source.verificationProfile === "string" && source.verificationProfile
				? (source.verificationProfile as HarnessVerificationProfile)
				: base.verificationProfile,
		packId: typeof source.packId === "string" ? source.packId : base.packId,
		protectedVerificationGlobs: parseJsonArray<string>(
			source.protectedVerificationGlobs ?? source.protectedVerificationGlobsJson,
		),
		holdoutVerificationDir:
			typeof source.holdoutVerificationDir === "string"
				? source.holdoutVerificationDir
				: base.holdoutVerificationDir,
		holdoutVerificationCmd:
			typeof source.holdoutVerificationCmd === "string"
				? source.holdoutVerificationCmd
				: base.holdoutVerificationCmd,
		maxFilesPerNode:
			typeof source.maxFilesPerNode === "number" ? source.maxFilesPerNode : base.maxFilesPerNode,
		maxDiffLines:
			typeof source.maxDiffLines === "number" ? source.maxDiffLines : base.maxDiffLines,
		sliceEnforcement:
			typeof source.sliceEnforcement === "string" && source.sliceEnforcement.trim()
				? source.sliceEnforcement.trim().toLowerCase()
				: base.sliceEnforcement,
		ignoreGlobs: parseJsonArray<string>(source.ignoreGlobs ?? source.ignoreGlobsJson),
		autoPairSidecarExts:
			parseJsonArray<string>(source.autoPairSidecarExts ?? source.autoPairSidecarExtsJson).length > 0
				? parseJsonArray<string>(source.autoPairSidecarExts ?? source.autoPairSidecarExtsJson)
				: base.autoPairSidecarExts,
		activeProcessNames: parseJsonArray<string>(
			source.activeProcessNames ?? source.activeProcessNamesJson,
		),
		maxRedteamRounds:
			typeof source.maxRedteamRounds === "number" ? source.maxRedteamRounds : base.maxRedteamRounds,
		maxRepairIterations:
			typeof source.maxRepairIterations === "number"
				? source.maxRepairIterations
				: base.maxRepairIterations,
		...(typeof source.updatedAt === "string" ? { updatedAt: source.updatedAt } : {}),
		...(typeof source.workspacePath === "string" && source.workspacePath.trim()
			? { workspacePath: source.workspacePath.trim() }
			: {}),
		...(typeof source.defaultBranch === "string" && source.defaultBranch.trim()
			? { defaultBranch: source.defaultBranch.trim() }
			: {}),
		...(typeof source.currentBranch === "string" && source.currentBranch.trim()
			? { currentBranch: source.currentBranch.trim() }
			: {}),
		...(typeof source.detachedHead === "boolean" ? { detachedHead: source.detachedHead } : {}),
		...(typeof source.currentBranchProtected === "boolean"
			? { currentBranchProtected: source.currentBranchProtected }
			: {}),
		...(typeof source.orchestratorWorkspaceMode === "string" && source.orchestratorWorkspaceMode.trim()
			? { orchestratorWorkspaceMode: source.orchestratorWorkspaceMode.trim() }
			: {}),
		...(typeof source.orchestratorWorkspaceMismatch === "boolean"
			? { orchestratorWorkspaceMismatch: source.orchestratorWorkspaceMismatch }
			: {}),
	};
}

export async function fetchHarnessProjectPolicy(projectId: string): Promise<HarnessProjectPolicy> {
	const raw = await harnessFetchOptional<unknown>(HARNESS_STUDIO_ROUTES.projectPolicy(projectId));
	return normalizeHarnessProjectPolicy(projectId, raw);
}

export async function updateHarnessProjectPolicy(
	projectId: string,
	payload: UpdateHarnessProjectPolicyPayload,
): Promise<HarnessProjectPolicy> {
	const raw = await harnessFetch<unknown>(HARNESS_STUDIO_ROUTES.projectPolicy(projectId), {
		method: "PUT",
		body: JSON.stringify(payload),
	});
	return normalizeHarnessProjectPolicy(projectId, raw);
}

export function useHarnessProjectPolicy(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessStudioPolicyQueryKey(projectId) : ["harness", "studio-policy", "none"],
		queryFn: () =>
			projectId
				? fetchHarnessProjectPolicy(projectId)
				: Promise.resolve(defaultHarnessProjectPolicy("")),
		enabled: active,
		refetchOnWindowFocus: true,
	});
}

export function useUpdateHarnessProjectPolicy(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: UpdateHarnessProjectPolicyPayload & { projectId?: string }) => {
			const targetId = payload.projectId ?? projectId ?? "";
			if (!targetId) return Promise.reject(new Error("projectId is required"));
			const { projectId: _ignored, ...body } = payload;
			return updateHarnessProjectPolicy(targetId, body);
		},
		onSuccess: async (updated, variables) => {
			const targetId = variables.projectId ?? projectId ?? "";
			if (!targetId) return;
			queryClient.setQueryData(harnessStudioPolicyQueryKey(targetId), updated);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_PACKS_QUERY_ROOT }),
			]);
		},
	});
}

interface ProjectDetailEnvelope {
	status?: string;
	project?: {
		id?: string;
		name?: string;
		kind?: string;
		config?: Record<string, unknown>;
	};
}

export async function updateProjectDefaultBranch(
	projectId: string,
	nextBranch: string,
): Promise<void> {
	const trimmedProjectId = projectId.trim();
	const trimmedBranch = nextBranch.trim();
	if (!trimmedProjectId) throw new Error("projectId is required");
	if (!trimmedBranch) throw new Error("Nhánh gốc mới không hợp lệ");

	const path = `/api/v1/projects/${encodeURIComponent(trimmedProjectId)}`;
	const current = await harnessFetch<ProjectDetailEnvelope>(path, { method: "GET" });
	if (current?.status !== "ok" || !current.project) {
		throw new Error("Không thể đọc cấu hình dự án hiện tại để cập nhật nhánh gốc");
	}
	if (current.project.kind === "scratch") {
		throw new Error("Không thể đặt nhánh gốc cho không gian Scratchpad");
	}
	const nextConfig = {
		...(current.project.config ?? {}),
		defaultBranch: trimmedBranch,
	};
	await harnessFetch<unknown>(path, {
		method: "PUT",
		body: JSON.stringify({
			displayName: current.project.name ?? "",
			config: nextConfig,
		}),
	});
}

export function useUpdateProjectDefaultBranch(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: string | { projectId?: string; defaultBranch: string }) => {
			const targetId = typeof input === "string" ? (projectId ?? "") : (input.projectId ?? projectId ?? "");
			const nextBranch = typeof input === "string" ? input : input.defaultBranch;
			return updateProjectDefaultBranch(targetId, nextBranch);
		},
		onSuccess: async (_data, variables) => {
			const targetId =
				typeof variables === "string" ? (projectId ?? "") : (variables.projectId ?? projectId ?? "");
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT }),
				...(targetId
					? [
							queryClient.invalidateQueries({ queryKey: ["project", targetId] }),
							queryClient.invalidateQueries({ queryKey: ["project-config", targetId] }),
						]
					: []),
				queryClient.invalidateQueries({ queryKey: workspaceQueryKeyForHost() }),
			]);
		},
	});
}

function normalizeStudioGuild(raw: Record<string, unknown>): HarnessStudioGuild | null {
	const guildId = typeof raw.guildId === "string" ? raw.guildId : "";
	if (!guildId) return null;
	const catalog = studioGuildInfo(guildId);
	const fallbacks = parseJsonArray<HarnessRoleFallback | string>(
		raw.fallbacks ?? raw.fallbacksJson,
	)
		.map(normalizeHarnessRoleFallback)
		.filter((item) => Boolean(item.provider || item.model));
	return {
		scopeType: (typeof raw.scopeType === "string" ? raw.scopeType : "APP") as HarnessRoleScopeType,
		scopeId: typeof raw.scopeId === "string" ? raw.scopeId : "default",
		guildId,
		departmentNo:
			typeof raw.departmentNo === "number" && raw.departmentNo > 0
				? raw.departmentNo
				: (catalog?.departmentNo ?? 0),
		displayName:
			typeof raw.displayName === "string" && raw.displayName
				? raw.displayName
				: (catalog?.label ?? guildId),
		allowedWriteGlobs: parseJsonArray<string>(raw.allowedWriteGlobs ?? raw.allowedWriteGlobsJson),
		allowedMcpServers: parseJsonArray<string>(raw.allowedMcpServers ?? raw.allowedMcpServersJson),
		requiredEvidenceKinds: parseJsonArray<string>(
			raw.requiredEvidenceKinds ?? raw.requiredEvidenceKindsJson,
		),
		defaultMutexKeys: parseJsonArray<string>(raw.defaultMutexKeys ?? raw.defaultMutexKeysJson),
		antiMockRules: parseJsonArray<string>(raw.antiMockRules ?? raw.antiMockRulesJson),
		provider: typeof raw.provider === "string" ? raw.provider : "",
		model: typeof raw.model === "string" ? raw.model : "",
		effort: typeof raw.effort === "string" ? raw.effort : "",
		...(fallbacks.length > 0 ? { fallbacks } : {}),
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
	};
}

export async function fetchHarnessStudioGuilds(params?: {
	scopeType?: string;
	scopeId?: string;
}): Promise<HarnessStudioGuild[]> {
	const isProjectScope = params?.scopeType === "PROJECT" && Boolean(params.scopeId?.trim());
	let raw:
		| unknown[]
		| { guilds?: unknown[]; studioGuilds?: unknown[]; configs?: unknown[] }
		| null = null;
	if (isProjectScope && params?.scopeId) {
		raw = await harnessFetchOptional(HARNESS_STUDIO_ROUTES.projectGuilds(params.scopeId));
	}
	if (!raw) {
		const search = new URLSearchParams();
		if (params?.scopeType) search.set("scopeType", params.scopeType);
		if (params?.scopeId) search.set("scopeId", params.scopeId);
		const qs = search.toString();
		const path = qs
			? `${HARNESS_STUDIO_ROUTES.studioGuilds}?${qs}`
			: HARNESS_STUDIO_ROUTES.studioGuilds;
		raw = await harnessFetchOptional(path);
	}
	if (!raw) return [];
	const items = Array.isArray(raw) ? raw : (raw.guilds ?? raw.studioGuilds ?? raw.configs ?? []);
	const result: HarnessStudioGuild[] = [];
	for (const item of items) {
		if (item && typeof item === "object") {
			const normalized = normalizeStudioGuild(item as Record<string, unknown>);
			if (normalized) result.push(normalized);
		}
	}
	return result;
}

export function useHarnessStudioGuilds(params?: {
	scopeType?: string;
	scopeId?: string;
	enabled?: boolean;
}) {
	const enabled = params?.enabled ?? true;
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessStudioGuildsQueryKey(params?.scopeType, params?.scopeId),
		queryFn: () =>
			fetchHarnessStudioGuilds({ scopeType: params?.scopeType, scopeId: params?.scopeId }),
		enabled,
	});
}

export function useUpsertHarnessStudioGuild() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (payload: UpsertHarnessStudioGuildPayload) => {
			const path =
				payload.scopeType === "PROJECT" && payload.scopeId
					? HARNESS_STUDIO_ROUTES.projectGuilds(payload.scopeId)
					: HARNESS_STUDIO_ROUTES.studioGuilds;
			let raw: Record<string, unknown>;
			try {
				raw = await harnessFetch<Record<string, unknown>>(path, {
					method: "PUT",
					body: JSON.stringify(payload),
				});
			} catch (err) {
				const status = err instanceof HarnessHttpError ? err.status : undefined;
				if (
					path !== HARNESS_STUDIO_ROUTES.studioGuilds &&
					(status === 404 || status === 405)
				) {
					raw = await harnessFetch<Record<string, unknown>>(HARNESS_STUDIO_ROUTES.studioGuilds, {
						method: "PUT",
						body: JSON.stringify(payload),
					});
				} else {
					throw err;
				}
			}
			return (
				normalizeStudioGuild(raw) ?? {
					scopeType: payload.scopeType,
					scopeId: payload.scopeId,
					guildId: payload.guildId,
					departmentNo: payload.departmentNo ?? studioGuildInfo(payload.guildId)?.departmentNo ?? 0,
					displayName:
						payload.displayName ?? studioGuildInfo(payload.guildId)?.label ?? payload.guildId,
					provider: payload.provider,
					model: payload.model,
					effort: payload.effort ?? "",
					...(payload.fallbacks ? { fallbacks: payload.fallbacks } : {}),
				}
			);
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: HARNESS_STUDIO_GUILDS_QUERY_ROOT }),
	});
}

function normalizeAcceptanceCriterion(
	raw: Record<string, unknown>,
	index: number,
): HarnessAcceptanceCriterion {
	const id =
		typeof raw.id === "string" && raw.id
			? raw.id
			: typeof raw.acId === "string" && raw.acId
				? raw.acId
				: `AC-${index + 1}`;
	return {
		id,
		...(typeof raw.title === "string" ? { title: raw.title } : {}),
		...(typeof raw.description === "string"
			? { description: raw.description }
			: typeof raw.criterion === "string"
				? { description: raw.criterion }
				: {}),
		...(typeof raw.guildId === "string" ? { guildId: raw.guildId } : {}),
		mandatory: raw.mandatory === undefined ? true : Boolean(raw.mandatory),
		...(typeof raw.verificationMethod === "string"
			? { verificationMethod: raw.verificationMethod }
			: {}),
		...(typeof raw.antiMockRule === "string" ? { antiMockRule: raw.antiMockRule } : {}),
		...(typeof raw.requiredEvidenceKind === "string"
			? { requiredEvidenceKind: raw.requiredEvidenceKind }
			: {}),
		...(typeof raw.status === "string" ? { status: raw.status } : {}),
	};
}

function normalizeQualityContract(raw: Record<string, unknown>): HarnessQualityContract | null {
	const id = typeof raw.id === "string" ? raw.id : "";
	const rawCriteria = parseJsonArray<Record<string, unknown>>(
		raw.acceptanceCriteria ?? raw.acceptanceCriteriaJson,
	);
	if (!id && rawCriteria.length === 0) return null;
	return {
		id: id || "contract-latest",
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		...(typeof raw.batchId === "string" ? { batchId: raw.batchId } : {}),
		...(typeof raw.rootSessionId === "string" ? { rootSessionId: raw.rootSessionId } : {}),
		normalizedBrief: typeof raw.normalizedBrief === "string" ? raw.normalizedBrief : "",
		acceptanceCriteria: rawCriteria.map((item, idx) => normalizeAcceptanceCriterion(item, idx)),
		rubric: parseJsonRecord(raw.rubric ?? raw.rubricJson),
		interfaceContracts: parseJsonRecord(raw.interfaceContracts ?? raw.interfaceContractsJson),
		architectProvider: typeof raw.architectProvider === "string" ? raw.architectProvider : "",
		architectModel: typeof raw.architectModel === "string" ? raw.architectModel : "",
		...(typeof raw.lockedAt === "string" ? { lockedAt: raw.lockedAt } : {}),
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
	};
}

function extractNormalizedContracts(raw: unknown): HarnessQualityContract[] {
	if (!raw) return [];
	if (Array.isArray(raw)) {
		return raw
			.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
			.map(normalizeQualityContract)
			.filter((item): item is HarnessQualityContract => item !== null);
	}
	if (typeof raw === "object") {
		const obj = raw as {
			contracts?: unknown[];
			contract?: Record<string, unknown> | null;
		} & Record<string, unknown>;
		if (Array.isArray(obj.contracts)) {
			return obj.contracts
				.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
				.map(normalizeQualityContract)
				.filter((item): item is HarnessQualityContract => item !== null);
		}
		if (obj.contract && typeof obj.contract === "object") {
			const single = normalizeQualityContract(obj.contract);
			return single ? [single] : [];
		}
		const direct = normalizeQualityContract(obj);
		return direct ? [direct] : [];
	}
	return [];
}

export async function fetchHarnessQualityContracts(params: {
	projectId?: string;
	sessionId?: string;
	batchId?: string;
	contractId?: string;
}): Promise<HarnessQualityContract[]> {
	if (params.sessionId && !params.batchId && !params.contractId) {
		const sessionRaw = await harnessFetchOptional<unknown>(
			HARNESS_STUDIO_ROUTES.sessionContract(params.sessionId),
		);
		const sessionContracts = extractNormalizedContracts(sessionRaw);
		if (sessionContracts.length > 0) {
			return sessionContracts;
		}
	}
	if (params.projectId) {
		const projectRaw = await harnessFetchOptional<unknown>(
			HARNESS_STUDIO_ROUTES.projectContracts(params.projectId, {
				sessionId: params.sessionId,
				batchId: params.batchId,
				contractId: params.contractId,
			}),
		);
		return extractNormalizedContracts(projectRaw);
	}
	if (params.sessionId) {
		const fallbackRaw = await harnessFetchOptional<unknown>(
			HARNESS_STUDIO_ROUTES.sessionContract(params.sessionId),
		);
		return extractNormalizedContracts(fallbackRaw);
	}
	return [];
}

export function useHarnessQualityContracts(params: {
	projectId?: string;
	sessionId?: string;
	batchId?: string;
	enabled?: boolean;
}) {
	const enabled = (params.enabled ?? true) && Boolean(params.projectId || params.sessionId);
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessQualityContractsQueryKey(params.projectId ?? "", params.sessionId),
		queryFn: () => fetchHarnessQualityContracts(params),
		enabled,
	});
}
