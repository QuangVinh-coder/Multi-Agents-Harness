import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { harnessFetch, parseErrorMessage, resolveApiBaseUrl } from "./harness-http";
import { useHarnessEventsSubscription } from "./harness-sse-sync";
import type { HarnessEvidenceArtifact } from "./harness-studio-types";
import {
	HARNESS_GRANTS_QUERY_KEY,
	HARNESS_REVIEWS_QUERY_KEY,
	HARNESS_ROLE_CONFIGS_QUERY_KEY,
	harnessFullAutoQueryKey,
	harnessGrantQueryKey,
	harnessReviewQueryKey,
	harnessRoleConfigsQueryKey,
	normalizeHarnessRoleFallback,
	projectHarnessCommandsQueryKey,
	type HarnessFullAutoSnapshot,
	type HarnessGrant,
	type HarnessReviewSnapshot,
	type HarnessRoleConfig,
	type ProjectHarnessCommands,
	type ProjectHarnessCommandsAutoFilled,
	type RunHarnessReviewPayload,
	type StartHarnessFullAutoPayload,
	type SubmitHarnessQaPayload,
	type UpdateProjectHarnessCommandsPayload,
	type UpsertHarnessGrantPayload,
	type UpsertHarnessRoleConfigPayload,
} from "./harness-types";

export async function fetchHarnessGrants(): Promise<Map<string, HarnessGrant>> {
	const data = await harnessFetch<{ grants?: HarnessGrant[] }>("/api/v1/harness/grants");
	const map = new Map<string, HarnessGrant>();
	for (const grant of data.grants ?? []) {
		map.set(grant.sessionId, grant);
	}
	return map;
}

export async function fetchHarnessGrant(sessionId: string): Promise<HarnessGrant | null> {
	const url = `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessGrant> | null;
	if (!body || typeof body.sessionId !== "string" || !body.sessionId) return null;
	return body as HarnessGrant;
}

export function useHarnessGrants(enabled = true) {
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: HARNESS_GRANTS_QUERY_KEY,
		queryFn: fetchHarnessGrants,
		enabled,
	});
}

export function useHarnessGrant(sessionId?: string) {
	useHarnessEventsSubscription(Boolean(sessionId));
	return useQuery({
		queryKey: sessionId ? harnessGrantQueryKey(sessionId) : ["harness", "grant", "none"],
		queryFn: () => (sessionId ? fetchHarnessGrant(sessionId) : Promise.resolve(null)),
		enabled: Boolean(sessionId),
	});
}

export async function fetchHarnessRoleConfigs(params?: {
	scopeType?: string;
	scopeId?: string;
}): Promise<HarnessRoleConfig[]> {
	const search = new URLSearchParams();
	if (params?.scopeType) search.set("scopeType", params.scopeType);
	if (params?.scopeId) search.set("scopeId", params.scopeId);
	const qs = search.toString();
	const path = qs ? `/api/v1/harness/role-configs?${qs}` : "/api/v1/harness/role-configs";
	const data = await harnessFetch<
		HarnessRoleConfig[] | { configs?: HarnessRoleConfig[]; roleConfigs?: HarnessRoleConfig[] }
	>(path);
	const list = Array.isArray(data) ? data : (data.configs ?? data.roleConfigs ?? []);
	return list.map((cfg) => ({
		...cfg,
		...(cfg.fallbacks ? { fallbacks: cfg.fallbacks.map(normalizeHarnessRoleFallback) } : {}),
	}));
}

export function useHarnessRoleConfigs(params?: {
	scopeType?: string;
	scopeId?: string;
	enabled?: boolean;
}) {
	const enabled = params?.enabled ?? true;
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessRoleConfigsQueryKey(params?.scopeType, params?.scopeId),
		queryFn: () => fetchHarnessRoleConfigs({ scopeType: params?.scopeType, scopeId: params?.scopeId }),
		enabled,
	});
}

export function useUpsertHarnessRoleConfig() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: UpsertHarnessRoleConfigPayload) =>
			harnessFetch<HarnessRoleConfig>("/api/v1/harness/role-configs", {
				method: "PUT",
				body: JSON.stringify(payload),
			}),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY }),
	});
}

type RawProjectHarnessCommandsResponse = {
	shell?: string;
	lintCmd?: string;
	testCmd?: string;
	realAppTestCmd?: string;
	savedLintCmd?: string;
	savedTestCmd?: string;
	savedRealAppTestCmd?: string;
	suggestedLintCmd?: string;
	suggestedTestCmd?: string;
	suggestedRealAppTestCmd?: string;
	detectedProfile?: string;
	detectedSource?: string;
	autoFilled?: Partial<ProjectHarnessCommandsAutoFilled>;
};

/**
 * Normalizes GET/PUT /projects/{id}/harness-commands responses for Settings, preserving the
 * active pack's read-only shell label without ever sending shell back in PUT requests.
 */
function normalizeProjectHarnessCommands(
	data: RawProjectHarnessCommandsResponse,
): ProjectHarnessCommands {
	const result: ProjectHarnessCommands = {
		lintCmd: data.lintCmd ?? "",
		testCmd: data.testCmd ?? "",
		realAppTestCmd: data.realAppTestCmd ?? "",
	};
	if (typeof data.shell === "string" && data.shell.trim() !== "") result.shell = data.shell;
	if (typeof data.savedLintCmd === "string") result.savedLintCmd = data.savedLintCmd;
	if (typeof data.savedTestCmd === "string") result.savedTestCmd = data.savedTestCmd;
	if (typeof data.savedRealAppTestCmd === "string") result.savedRealAppTestCmd = data.savedRealAppTestCmd;
	if (typeof data.suggestedLintCmd === "string") result.suggestedLintCmd = data.suggestedLintCmd;
	if (typeof data.suggestedTestCmd === "string") result.suggestedTestCmd = data.suggestedTestCmd;
	if (typeof data.suggestedRealAppTestCmd === "string") result.suggestedRealAppTestCmd = data.suggestedRealAppTestCmd;
	if (typeof data.detectedProfile === "string") result.detectedProfile = data.detectedProfile;
	if (typeof data.detectedSource === "string") result.detectedSource = data.detectedSource;
	if (data.autoFilled && typeof data.autoFilled === "object") {
		result.autoFilled = {
			lintCmd: Boolean(data.autoFilled.lintCmd),
			testCmd: Boolean(data.autoFilled.testCmd),
			realAppTestCmd: Boolean(data.autoFilled.realAppTestCmd),
		};
	}
	return result;
}

export async function fetchProjectHarnessCommands(projectId: string): Promise<ProjectHarnessCommands> {
	const data = await harnessFetch<RawProjectHarnessCommandsResponse>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-commands`,
	);
	return normalizeProjectHarnessCommands(data);
}

export async function updateProjectHarnessCommands(
	projectId: string,
	payload: UpdateProjectHarnessCommandsPayload,
): Promise<ProjectHarnessCommands> {
	const body: { lintCmd: string; testCmd: string; realAppTestCmd?: string } = {
		lintCmd: payload.lintCmd,
		testCmd: payload.testCmd,
		...(payload.realAppTestCmd !== undefined ? { realAppTestCmd: payload.realAppTestCmd } : {}),
	};
	const data = await harnessFetch<RawProjectHarnessCommandsResponse>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-commands`,
		{
			method: "PUT",
			body: JSON.stringify(body),
		},
	);
	return normalizeProjectHarnessCommands(data);
}

export function useProjectHarnessCommands(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery<ProjectHarnessCommands>({
		queryKey: projectId ? projectHarnessCommandsQueryKey(projectId) : ["harness", "project-commands", "none"],
		queryFn: (): Promise<ProjectHarnessCommands> =>
			projectId
				? fetchProjectHarnessCommands(projectId)
				: Promise.resolve({ lintCmd: "", testCmd: "", realAppTestCmd: "" }),
		enabled: active,
	});
}

export function useUpdateProjectHarnessCommands(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: UpdateProjectHarnessCommandsPayload & { projectId?: string }) => {
			const targetProjectId = payload.projectId ?? projectId ?? "";
			if (!targetProjectId) {
				return Promise.reject(new Error("projectId is required"));
			}
			const { projectId: _ignored, ...body } = payload;
			return updateProjectHarnessCommands(targetProjectId, body);
		},
		onSuccess: (updated, variables) => {
			const targetProjectId = variables.projectId ?? projectId ?? "";
			if (!targetProjectId) return;
			queryClient.setQueryData(projectHarnessCommandsQueryKey(targetProjectId), updated);
			return queryClient.invalidateQueries({ queryKey: projectHarnessCommandsQueryKey(targetProjectId) });
		},
	});
}

/**
 * Normalizes evidence artifacts embedded inside review snapshots so every artifact exposes a plain
 * `metrics` object before reaching Inspector components.
 *
 * WARNING: `/harness-review` and `/harness/reviews` serialize empty Go `Metrics` maps with
 * `omitempty`, omitting `"metrics"` in JSON. Leaving `metrics` as `undefined` or `null` breaks
 * downstream object iteration in `HarnessStudioEvidenceSection`.
 */
function normalizeReviewEvidenceArtifacts(
	artifacts: HarnessEvidenceArtifact[] | undefined,
): HarnessEvidenceArtifact[] | undefined {
	if (!Array.isArray(artifacts)) {
		return artifacts;
	}
	const normalizedArtifacts: HarnessEvidenceArtifact[] = [];
	for (const artifact of artifacts) {
		const rawMetrics: unknown = artifact.metrics;
		const validMetrics =
			rawMetrics !== null &&
			rawMetrics !== undefined &&
			typeof rawMetrics === "object" &&
			!Array.isArray(rawMetrics);
		if (validMetrics) {
			normalizedArtifacts.push(artifact);
		} else {
			normalizedArtifacts.push({
				...artifact,
				metrics: {},
			});
		}
	}
	return normalizedArtifacts;
}

/**
 * Ensures a Harness review snapshot fetched or returned by a mutation has a valid `rounds` array
 * and normalized `evidenceArtifacts` on both `state` and each round.
 */
function normalizeHarnessReviewSnapshot(
	snapshot: Partial<HarnessReviewSnapshot> & { state: HarnessReviewSnapshot["state"] },
): HarnessReviewSnapshot {
	const rawRounds = Array.isArray(snapshot.rounds) ? snapshot.rounds : [];
	const normalizedRounds = rawRounds.map((round) => {
		if (!Array.isArray(round.evidenceArtifacts)) {
			return round;
		}
		return {
			...round,
			evidenceArtifacts: normalizeReviewEvidenceArtifacts(round.evidenceArtifacts),
		};
	});
	let normalizedState = snapshot.state;
	if (Array.isArray(snapshot.state.evidenceArtifacts)) {
		normalizedState = {
			...snapshot.state,
			evidenceArtifacts: normalizeReviewEvidenceArtifacts(snapshot.state.evidenceArtifacts),
		};
	}
	return {
		state: normalizedState,
		rounds: normalizedRounds,
	};
}

export async function fetchHarnessReview(sessionId: string): Promise<HarnessReviewSnapshot | null> {
	const url = `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessReviewSnapshot> | null;
	if (!body || !body.state || typeof body.state !== "object") return null;
	return normalizeHarnessReviewSnapshot({
		state: body.state,
		rounds: body.rounds,
	});
}

export function useHarnessReview(sessionId?: string) {
	useHarnessEventsSubscription(Boolean(sessionId));
	return useQuery({
		queryKey: sessionId ? harnessReviewQueryKey(sessionId) : ["harness", "review", "none"],
		queryFn: () => (sessionId ? fetchHarnessReview(sessionId) : Promise.resolve(null)),
		enabled: Boolean(sessionId),
	});
}

const EMPTY_HARNESS_REVIEWS_MAP = new Map<string, HarnessReviewSnapshot>();

export async function fetchHarnessReviews(): Promise<Map<string, HarnessReviewSnapshot>> {
	const data = await harnessFetch<{ reviews?: HarnessReviewSnapshot[] }>("/api/v1/harness/reviews");
	const reviewMap = new Map<string, HarnessReviewSnapshot>();
	for (const review of data.reviews ?? []) {
		const sessionId = review?.state?.sessionId;
		if (sessionId) {
			reviewMap.set(sessionId, normalizeHarnessReviewSnapshot(review));
		}
	}
	return reviewMap;
}

export function useHarnessReviews(sessionIds: string[], enabled = true): Map<string, HarnessReviewSnapshot> {
	const queryEnabled = enabled && sessionIds.length > 0;
	useHarnessEventsSubscription(queryEnabled);
	const query = useQuery({
		queryKey: HARNESS_REVIEWS_QUERY_KEY,
		queryFn: fetchHarnessReviews,
		enabled: queryEnabled,
		staleTime: 15_000,
	});
	return query.data ?? EMPTY_HARNESS_REVIEWS_MAP;
}

export function useHarnessReviewMutations(sessionId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (snapshot?: HarnessReviewSnapshot) => {
		if (snapshot) {
			queryClient.setQueryData(harnessReviewQueryKey(sessionId), snapshot);
			queryClient.setQueryData<Map<string, HarnessReviewSnapshot>>(HARNESS_REVIEWS_QUERY_KEY, (prev) => {
				if (!prev) return prev;
				const next = new Map(prev);
				next.set(sessionId, snapshot);
				return next;
			});
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) }),
			queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
		]);
	};

	const runReview = useMutation({
		mutationFn: async (payload?: RunHarnessReviewPayload) => {
			const snapshot = await harnessFetch<HarnessReviewSnapshot>(
				`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review/run`,
				{
					method: "POST",
					body: JSON.stringify(payload ?? {}),
				},
			);
			return normalizeHarnessReviewSnapshot(snapshot);
		},
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	const submitQa = useMutation({
		mutationFn: async (payload: SubmitHarnessQaPayload) => {
			const snapshot = await harnessFetch<HarnessReviewSnapshot>(
				`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review/qa-submit`,
				{
					method: "POST",
					body: JSON.stringify(payload),
				},
			);
			return normalizeHarnessReviewSnapshot(snapshot);
		},
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	return { runReview, submitQa };
}

export async function putHarnessGrant(
	sessionId: string,
	payload: UpsertHarnessGrantPayload,
): Promise<HarnessGrant> {
	return harnessFetch<HarnessGrant>(
		`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant`,
		{
			method: "PUT",
			body: JSON.stringify(payload),
		},
	);
}

export function useHarnessGrantMutations(sessionId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (updatedGrant?: HarnessGrant) => {
		if (updatedGrant) {
			queryClient.setQueryData(harnessGrantQueryKey(sessionId), updatedGrant);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
			queryClient.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) }),
		]);
	};

	const upsert = useMutation({
		mutationFn: (payload: UpsertHarnessGrantPayload) => putHarnessGrant(sessionId, payload),
		onSuccess: (grant) => invalidate(grant),
	});

	const approve = useMutation({
		mutationFn: (note?: string) =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/approve`, {
				method: "POST",
				body: JSON.stringify({ note: note ?? "" }),
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const reject = useMutation({
		mutationFn: (note?: string) =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/reject`, {
				method: "POST",
				body: JSON.stringify({ note: note ?? "" }),
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const markRunning = useMutation({
		mutationFn: () =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/mark-running`, {
				method: "POST",
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const sendRunPrompt = useMutation({
		mutationFn: (message: string) =>
			harnessFetch<{ ok: boolean }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/send`, {
				method: "POST",
				body: JSON.stringify({ message, userAuthored: true }),
			}),
		onSuccess: () => invalidate(),
	});

	return { upsert, approve, reject, markRunning, sendRunPrompt };
}

export async function fetchHarnessFullAuto(projectId: string): Promise<HarnessFullAutoSnapshot> {
	const url = `${resolveApiBaseUrl()}/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto`;
	const response = await fetch(url);
	if (response.status === 404) {
		return { run: null, items: [] };
	}
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessFullAutoSnapshot> | null;
	return {
		run: body?.run ?? null,
		items: Array.isArray(body?.items) ? body.items : [],
	};
}

export async function startHarnessFullAuto(
	projectId: string,
	payload: StartHarnessFullAutoPayload,
): Promise<HarnessFullAutoSnapshot> {
	// A daemon from before task selection must fail rather than start the entire project.
	const endpoint = payload.sessionIds === undefined ? "start" : "start-selected";
	return harnessFetch<HarnessFullAutoSnapshot>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto/${endpoint}`,
		{
			method: "POST",
			body: JSON.stringify(payload),
		},
	);
}

export async function stopHarnessFullAuto(projectId: string): Promise<HarnessFullAutoSnapshot> {
	return harnessFetch<HarnessFullAutoSnapshot>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto/stop`,
		{
			method: "POST",
		},
	);
}

export function useHarnessFullAuto(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessFullAutoQueryKey(projectId) : ["harness", "full-auto", "none"],
		queryFn: () =>
			projectId ? fetchHarnessFullAuto(projectId) : Promise.resolve({ run: null, items: [] }),
		enabled: active,
	});
}

export function useHarnessFullAutoMutations(projectId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (snapshot?: HarnessFullAutoSnapshot) => {
		if (snapshot) {
			queryClient.setQueryData(harnessFullAutoQueryKey(projectId), snapshot);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: harnessFullAutoQueryKey(projectId) }),
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
		]);
	};

	const start = useMutation({
		mutationFn: (payload: StartHarnessFullAutoPayload) => startHarnessFullAuto(projectId, payload),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	const stop = useMutation({
		mutationFn: () => stopHarnessFullAuto(projectId),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	return { start, stop };
}
