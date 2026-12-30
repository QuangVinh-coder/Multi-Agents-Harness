import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient, setApiBaseUrl } from "../../lib/api-client";
import { useUiStore } from "../../stores/ui-store";
import {
	STUDIO_GUILD_CATALOG,
	type HarnessExperienceMemory,
	type HarnessRoleFallback,
	type ProjectHarnessCommands,
} from "../../lib/harness-grant-api";
import { HarnessRoleRoutingSection, QA_READ_ONLY_PROVIDERS } from "./HarnessRoleRoutingSection";

const readinessMocks = vi.hoisted(() => ({
	agents: [
		{ id: "agy", label: "Antigravity" },
		{ id: "codex", label: "Codex" },
		{ id: "claude-code", label: "Claude Code" },
		{ id: "custom-non-ro", label: "Custom Non-RO" },
	],
}));

vi.mock("../../hooks/useAgentReadinessQuery", () => ({
	useAgentReadinessQuery: () => ({
		data: { agents: readinessMocks.agents },
		isLoading: false,
	}),
}));

vi.mock("../../hooks/useSettings", () => ({
	useSettings: () => ({
		settings: { harnessDefaults: {} },
		isLoading: false,
		error: null,
	}),
}));

vi.mock("../../hooks/useWorkspaceQuery", () => ({
	useWorkspaceQuery: () => ({
		data: [
			{ id: "proj-1", name: "Alpha Project", sessions: [] },
			{ id: "proj-2", name: "Beta Project", sessions: [] },
		],
		isLoading: false,
	}),
}));

const MODEL_CATALOGS: Record<
	string,
	{ models: Array<{ id: string; label: string; isDefault?: boolean; efforts?: string[]; defaultEffort?: string }> }
> = {
	agy: {
		models: [
			{
				id: "gemini-4-neon-medium",
				label: "Gemini 4 Neon",
				isDefault: true,
				efforts: ["low", "medium", "high"],
			},
		],
	},
	codex: {
		models: [
			{ id: "gpt-5.3-codex", label: "GPT-5.3 Codex", isDefault: true, efforts: ["low", "medium", "high"] },
			{ id: "gpt-5.4", label: "GPT-5.4", efforts: ["low", "medium", "high"] },
		],
	},
	"claude-code": {
		models: [
			{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", isDefault: true, efforts: ["medium", "high", "max"] },
		],
	},
};

function renderSection(props?: { titleHidden?: boolean }) {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false, gcTime: 0 },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<HarnessRoleRoutingSection {...props} />
		</QueryClientProvider>,
	);
}

describe("HarnessRoleRoutingSection", () => {
	const savedRequests: Array<{
		scopeType: string;
		scopeId: string;
		role: string;
		provider: string;
		model: string;
		effort?: string;
		fallbacks?: HarnessRoleFallback[];
	}> = [];
	const storedConfigs = new Map<
		string,
		{
			scopeType: string;
			scopeId: string;
			role: string;
			provider: string;
			model: string;
			effort?: string;
			fallbacks?: HarnessRoleFallback[];
		}
	>();
	const storedCommands = new Map<string, ProjectHarnessCommands>();
	const savedCommandRequests: Array<{
		projectId: string;
		body: { lintCmd: string; testCmd: string; realAppTestCmd?: string };
	}> = [];
	const storedGuilds = new Map<
		string,
		{
			scopeType: string;
			scopeId: string;
			guildId: string;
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
	>();
	const savedGuildRequests: Array<{
		url: string;
		body: {
			scopeType: string;
			scopeId: string;
			guildId: string;
			allowedWriteGlobs?: string[];
			allowedMcpServers?: string[];
			requiredEvidenceKinds?: string[];
			defaultMutexKeys?: string[];
			antiMockRules?: string[];
			provider: string;
			model: string;
			effort?: string;
			fallbacks?: HarnessRoleFallback[];
		};
	}> = [];
	const storedPolicies = new Map<
		string,
		{
			projectId: string;
			autonomyMode: string;
			workspaceMode: string;
			verificationProfile: string;
			protectedBranches: string[];
		}
	>();
	const savedPolicyRequests: Array<{
		projectId: string;
		body: {
			autonomyMode: string;
			workspaceMode: string;
			verificationProfile: string;
			protectedBranches?: string[];
		};
	}> = [];
	const storedMemories = new Map<string, HarnessExperienceMemory[]>();
	const seedRequests: string[] = [];
	let failCommandSave = false;
	let failPolicyLoad = false;
	let failMemoriesLoad = false;
	let failProjectGuildPutStatus: number | null = null;

	beforeEach(() => {
		savedRequests.length = 0;
		storedConfigs.clear();
		storedCommands.clear();
		savedCommandRequests.length = 0;
		storedGuilds.clear();
		savedGuildRequests.length = 0;
		storedPolicies.clear();
		savedPolicyRequests.length = 0;
		storedMemories.clear();
		seedRequests.length = 0;
		failCommandSave = false;
		failPolicyLoad = false;
		failMemoriesLoad = false;
		failProjectGuildPutStatus = null;
		useUiStore.setState({ harnessRoleScopeType: "APP", harnessRoleProjectId: "" });
		setApiBaseUrl("http://127.0.0.1:3001");

		vi.spyOn(apiClient, "GET").mockImplementation(async (path, init) => {
			const agent = (init as { params?: { path?: { agent?: string } } } | undefined)?.params?.path?.agent ?? "";
			if (path === "/api/v1/agents/{agent}/models") {
				return {
					data: {
						models: MODEL_CATALOGS[agent]?.models ?? [],
						configuredProviders: [],
					},
					error: undefined,
				} as never;
			}
			return { data: {}, error: undefined } as never;
		});

		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const url = typeof input === "string" ? input : input.toString();
			const method = init?.method ?? "GET";
			if (url.includes("/api/v1/harness/role-configs") && method === "GET") {
				const parsed = new URL(url);
				const st = parsed.searchParams.get("scopeType") ?? "";
				const sid = parsed.searchParams.get("scopeId") ?? "";
				const configs = Array.from(storedConfigs.values()).filter(
					(c) => (!st || c.scopeType === st) && (!sid || c.scopeId === sid),
				);
				return new Response(JSON.stringify({ configs }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/v1/harness/role-configs") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					scopeType: string;
					scopeId: string;
					role: string;
					provider: string;
					model: string;
					effort?: string;
					fallbacks?: HarnessRoleFallback[];
				};
				storedConfigs.set(`${body.scopeType}:${body.scopeId}:${body.role}`, body);
				savedRequests.push(body);
				return new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const commandsMatch = url.match(/\/api\/v1\/projects\/([^/]+)\/harness-commands$/);
			if (commandsMatch && method === "GET") {
				const projectId = decodeURIComponent(commandsMatch[1] ?? "");
				const commands = storedCommands.get(projectId) ?? {
					lintCmd: "",
					testCmd: "",
					realAppTestCmd: "",
				};
				return new Response(JSON.stringify(commands), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (commandsMatch && method === "PUT") {
				const projectId = decodeURIComponent(commandsMatch[1] ?? "");
				if (failCommandSave) {
					return new Response(JSON.stringify({ message: "Không lưu được lệnh" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					});
				}
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					lintCmd: string;
					testCmd: string;
					realAppTestCmd?: string;
				};
				const next = {
					lintCmd: body.lintCmd ?? "",
					testCmd: body.testCmd ?? "",
					realAppTestCmd: body.realAppTestCmd ?? storedCommands.get(projectId)?.realAppTestCmd ?? "",
				};
				storedCommands.set(projectId, next);
				savedCommandRequests.push({ projectId, body });
				return new Response(JSON.stringify(next), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/v1/harness/guilds") && method === "GET") {
				const parsed = new URL(url);
				const st = parsed.searchParams.get("scopeType") ?? "";
				const sid = parsed.searchParams.get("scopeId") ?? "";
				const guilds = Array.from(storedGuilds.values()).filter(
					(g) => (!st || g.scopeType === st) && (!sid || g.scopeId === sid),
				);
				return new Response(JSON.stringify({ guilds }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/api/v1/harness/guilds") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					scopeType: string;
					scopeId: string;
					guildId: string;
					departmentNo?: number;
					displayName?: string;
					provider: string;
					model: string;
					effort?: string;
					fallbacks?: HarnessRoleFallback[];
				};
				storedGuilds.set(`${body.scopeType}:${body.scopeId}:${body.guildId}`, body);
				savedGuildRequests.push({ url, body });
				return new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const projectGuildsMatch = url.match(/\/api\/v1\/projects\/([^/]+)\/harness-guilds$/);
			if (projectGuildsMatch && method === "GET") {
				const projectId = decodeURIComponent(projectGuildsMatch[1] ?? "");
				const effectiveById = new Map<string, Record<string, unknown>>();
				for (const g of storedGuilds.values()) {
					if (g.scopeType === "APP") effectiveById.set(g.guildId, g);
				}
				for (const g of storedGuilds.values()) {
					if (g.scopeType === "PROJECT" && g.scopeId === projectId) {
						effectiveById.set(g.guildId, g);
					}
				}
				return new Response(
					JSON.stringify({ projectId, guilds: Array.from(effectiveById.values()) }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (projectGuildsMatch && method === "PUT") {
				if (failProjectGuildPutStatus !== null) {
					return new Response(
						JSON.stringify({
							error: { message: "4-polar independence conflict: Guild model matches QA" },
						}),
						{
							status: failProjectGuildPutStatus,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				const projectId = decodeURIComponent(projectGuildsMatch[1] ?? "");
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					scopeType: string;
					scopeId: string;
					guildId: string;
					departmentNo?: number;
					displayName?: string;
					provider: string;
					model: string;
					effort?: string;
					fallbacks?: HarnessRoleFallback[];
				};
				const next = { ...body, scopeType: "PROJECT", scopeId: projectId };
				storedGuilds.set(`PROJECT:${projectId}:${body.guildId}`, next);
				savedGuildRequests.push({ url, body: next });
				return new Response(JSON.stringify(next), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const policyMatch = url.match(/\/api\/v1\/projects\/([^/]+)\/harness-policy$/);
			if (policyMatch && method === "GET") {
				if (failPolicyLoad) {
					return new Response(
						JSON.stringify({ error: { message: "Database policy read error" } }),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					);
				}
				const projectId = decodeURIComponent(policyMatch[1] ?? "");
				const current = storedPolicies.get(projectId) ?? {
					projectId,
					autonomyMode: "MANUAL_GRANTS",
					workspaceMode: "WORKTREE",
					verificationProfile: "generic",
					protectedBranches: ["main", "master"],
				};
				return new Response(JSON.stringify(current), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (policyMatch && method === "PUT") {
				const projectId = decodeURIComponent(policyMatch[1] ?? "");
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					autonomyMode: string;
					workspaceMode: string;
					verificationProfile: string;
					protectedBranches?: string[];
				};
				const next = {
					projectId,
					autonomyMode: body.autonomyMode,
					workspaceMode: body.workspaceMode,
					verificationProfile: body.verificationProfile,
					protectedBranches: body.protectedBranches ?? ["main", "master"],
				};
				storedPolicies.set(projectId, next);
				savedPolicyRequests.push({ projectId, body });
				return new Response(JSON.stringify(next), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const seedMatch = url.match(/\/api\/v1\/projects\/([^/]+)\/harness-experience\/seed$/);
			if (seedMatch && method === "POST") {
				const projectId = decodeURIComponent(seedMatch[1] ?? "");
				seedRequests.push(projectId);
				const existing = storedMemories.get(projectId) ?? [];
				const seededItem: HarnessExperienceMemory = {
					id: "mem-seed-1",
					projectId,
					guildId: "guild.vfx_rendering",
					defectFingerprint: "urp-pink-shader",
					severity: "CRITICAL",
					symptom: "URP material renders magenta in PlayMode",
					rootCause: "Built-in Standard shader referenced inside URP asset",
					guardrailRule: "Always assign Universal Render Pipeline/Lit shader",
					hitCount: 2,
					status: "PROMOTED",
					promotedGateCmd: "unity-urp-shader-audit",
				};
				const updated = [...existing, seededItem];
				storedMemories.set(projectId, updated);
				return new Response(
					JSON.stringify({ projectId, seededCount: 1, memories: updated }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			const expMatch = url.match(/\/api\/v1\/projects\/([^/]+)\/harness-experience(?:\?.*)?$/);
			if (expMatch && method === "GET") {
				if (failMemoriesLoad) {
					return new Response(
						JSON.stringify({ error: { message: "Experience store unavailable" } }),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					);
				}
				const parsed = new URL(url);
				const projectId = decodeURIComponent(expMatch[1] ?? "");
				const guildFilter = parsed.searchParams.get("guildId") ?? "";
				const list = (storedMemories.get(projectId) ?? []).filter(
					(m) => !guildFilter || m.guildId === guildFilter,
				);
				return new Response(
					JSON.stringify({ projectId, guildId: guildFilter || "all", memories: list }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("allows only the 3 core read-only providers for QA while excluding non-read-only providers", async () => {
		expect(Array.from(QA_READ_ONLY_PROVIDERS).sort()).toEqual(["agy", "claude-code", "codex"]);
		const user = userEvent.setup();
		renderSection({ titleHidden: true });

		expect(screen.getByTestId("harness-role-routing-note")).toHaveTextContent(/Orchestrator/);

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "QA Provider" })).toBeEnabled();
		});

		await user.click(screen.getByRole("button", { name: "QA Provider" }));
		expect(screen.getByRole("menuitem", { name: "Antigravity" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Codex" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Claude Code" })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Custom Non-RO" })).not.toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Executor Provider" }));
		expect(screen.getByRole("menuitem", { name: "Custom Non-RO" })).toBeInTheDocument();
	});

	it("selects Provider -> Model -> Effort and saves all 4 roles via PUT /api/v1/harness/role-configs", async () => {
		const user = userEvent.setup();
		renderSection();

		const cases = [
			{
				role: "ORCHESTRATOR",
				label: "Orchestrator",
				providerLabel: "Claude Code",
				providerId: "claude-code",
				modelLabel: "Claude Sonnet 4.5",
				modelId: "claude-sonnet-4-5",
				effortLabel: "High",
				effortId: "high",
			},
			{
				role: "EXECUTOR",
				label: "Executor",
				providerLabel: "Codex",
				providerId: "codex",
				modelLabel: "GPT-5.4",
				modelId: "gpt-5.4",
				effortLabel: "Medium",
				effortId: "medium",
			},
			{
				role: "TESTER",
				label: "QA",
				providerLabel: "Codex",
				providerId: "codex",
				modelLabel: "GPT-5.3 Codex",
				modelId: "gpt-5.3-codex",
				effortLabel: "Medium",
				effortId: "medium",
			},
			{
				role: "CTO",
				label: "CTO",
				providerLabel: "Antigravity",
				providerId: "agy",
				modelLabel: "Gemini 4 Neon",
				modelId: "gemini-4-neon-medium",
				effortLabel: "High",
				effortId: "high",
			},
		] as const;

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "Orchestrator Provider" })).toBeEnabled();
		});

		for (const item of cases) {
			await user.click(screen.getByRole("button", { name: `${item.label} Provider` }));
			await user.click(await screen.findByRole("menuitem", { name: item.providerLabel }));

			const modelButton = screen.getByRole("button", { name: `${item.label} Model` });
			await waitFor(() => expect(modelButton).toBeEnabled());
			await user.click(modelButton);
			await user.click(await screen.findByRole("menuitem", { name: item.modelLabel }));

			const effortButton = await screen.findByRole("button", { name: `${item.label} Effort` });
			await waitFor(() => expect(effortButton).toBeEnabled());
			await user.click(effortButton);
			await user.click(await screen.findByRole("menuitemradio", { name: item.effortLabel }));

			await waitFor(() => {
				expect(savedRequests).toContainEqual({
					scopeType: "APP",
					scopeId: "default",
					role: item.role,
					provider: item.providerId,
					model: item.modelId,
					effort: item.effortId,
				});
			});
		}
	});

	it("supports saving role config at PROJECT scope and persists scope/project across Back navigation", async () => {
		const user = userEvent.setup();
		const firstRender = renderSection();

		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		await user.click(screen.getByRole("button", { name: "Dự án áp dụng" }));
		await user.click(await screen.findByRole("menuitem", { name: "Beta Project" }));

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "QA Provider" })).toBeEnabled();
		});
		await user.click(screen.getByRole("button", { name: "QA Provider" }));
		await user.click(await screen.findByRole("menuitem", { name: "Codex" }));

		await waitFor(() => {
			expect(savedRequests).toContainEqual({
				scopeType: "PROJECT",
				scopeId: "proj-2",
				role: "TESTER",
				provider: "codex",
				model: "",
				effort: "",
			});
		});

		// Simulate navigating Back and reopening Settings -> Phân vai.
		firstRender.unmount();
		renderSection();

		expect(screen.getByRole("button", { name: "Phạm vi cấu hình" })).toHaveTextContent("Theo dự án (PROJECT)");
		expect(screen.getByRole("button", { name: "Dự án áp dụng" })).toHaveTextContent("Beta Project");
		expect(useUiStore.getState().harnessRoleScopeType).toBe("PROJECT");
		expect(useUiStore.getState().harnessRoleProjectId).toBe("proj-2");
	});

	it("shows inherited APP config in PROJECT scope and writes PROJECT override cleanly on edit", async () => {
		storedConfigs.set("APP:default:EXECUTOR", {
			scopeType: "APP",
			scopeId: "default",
			role: "EXECUTOR",
			provider: "codex",
			model: "gpt-5.3-codex",
			effort: "high",
		});
		storedConfigs.set("APP:default:TESTER", {
			scopeType: "APP",
			scopeId: "default",
			role: "TESTER",
			provider: "agy",
			model: "gemini-4-neon-medium",
			effort: "medium",
		});

		const user = userEvent.setup();
		renderSection();

		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "Executor Provider" })).toHaveTextContent("Codex");
			expect(screen.getByRole("button", { name: "Executor Model" })).toHaveTextContent("GPT-5.3 Codex");
			expect(screen.getByRole("button", { name: "Executor Effort" })).toHaveTextContent("High");
			expect(screen.getByTestId("harness-role-inherited-EXECUTOR")).toHaveTextContent("Kế thừa từ Toàn app");
			expect(screen.getByRole("button", { name: "QA Provider" })).toHaveTextContent("Antigravity");
			expect(screen.getByTestId("harness-role-inherited-TESTER")).toHaveTextContent("Kế thừa từ Toàn app");
		});

		// Override Executor model at PROJECT scope without re-picking provider.
		await user.click(screen.getByRole("button", { name: "Executor Model" }));
		await user.click(await screen.findByRole("menuitem", { name: "GPT-5.4" }));

		await waitFor(() => {
			expect(savedRequests).toContainEqual({
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "EXECUTOR",
				provider: "codex",
				model: "gpt-5.4",
				effort: "high",
			});
		});

		await waitFor(() => {
			expect(screen.queryByTestId("harness-role-inherited-EXECUTOR")).not.toBeInTheDocument();
			// QA still inherits from APP.
			expect(screen.getByTestId("harness-role-inherited-TESTER")).toHaveTextContent("Kế thừa từ Toàn app");
		});
	});

	it("loads, saves, and reports errors for Project Harness Commands in PROJECT scope", async () => {
		storedCommands.set("proj-1", {
			lintCmd: "npm run lint",
			testCmd: "npm test",
			realAppTestCmd: "node tests/alpha.mjs",
		});
		storedCommands.set("proj-2", {
			lintCmd: "go vet ./...",
			testCmd: "go test ./...",
			realAppTestCmd: "",
		});

		const user = userEvent.setup();
		renderSection();

		// Hidden in APP scope.
		expect(screen.queryByLabelText(/Lệnh lint/)).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		const lintInput = await screen.findByLabelText(/Lệnh lint/);
		const testInput = screen.getByLabelText(/Lệnh test/);
		const realAppInput = screen.getByLabelText(/Lệnh kiểm thử app thật/);

		await waitFor(() => {
			expect(lintInput).toHaveValue("npm run lint");
			expect(testInput).toHaveValue("npm test");
			expect(realAppInput).toHaveValue("node tests/alpha.mjs");
		});

		// Switch project -> loads proj-2 commands.
		await user.click(screen.getByRole("button", { name: "Dự án áp dụng" }));
		await user.click(await screen.findByRole("menuitem", { name: "Beta Project" }));

		await waitFor(() => {
			expect(screen.getByLabelText(/Lệnh lint/)).toHaveValue("go vet ./...");
			expect(screen.getByLabelText(/Lệnh test/)).toHaveValue("go test ./...");
			expect(screen.getByLabelText(/Lệnh kiểm thử app thật/)).toHaveValue("");
		});

		// Edit and save.
		await user.clear(screen.getByLabelText(/Lệnh test/));
		await user.type(screen.getByLabelText(/Lệnh test/), "go test -race ./...");
		expect(screen.queryByTestId("harness-commands-pack-shell")).not.toBeInTheDocument();
		await user.type(screen.getByLabelText(/Lệnh kiểm thử app thật/), "node tests/beta.mjs");

		await user.click(screen.getByRole("button", { name: "Lưu lệnh dự án" }));

		await waitFor(() => {
			expect(savedCommandRequests).toContainEqual({
				projectId: "proj-2",
				body: {
					lintCmd: "go vet ./...",
					testCmd: "go test -race ./...",
					realAppTestCmd: "node tests/beta.mjs",
				},
			});
			expect(screen.getByRole("status")).toHaveTextContent("Đã lưu lệnh dự án.");
		});

		// Error feedback when save fails.
		failCommandSave = true;
		await user.click(screen.getByRole("button", { name: "Lưu lệnh dự án" }));
		await waitFor(() => {
			expect(screen.getByRole("alert")).toHaveTextContent("Không lưu được lệnh");
		});
	});

	it("renders all 12 Studio Guilds (01..12), enforces read-only providers on Guild 10, edits fallbacks[], and saves APP & PROJECT overrides", async () => {
		storedGuilds.set("APP:default:guild.3d_techart", {
			scopeType: "APP",
			scopeId: "default",
			guildId: "guild.3d_techart",
			departmentNo: 3,
			displayName: "3D Modeling & TechArt",
			provider: "codex",
			model: "gpt-5.3-codex",
			effort: "high",
		});

		const user = userEvent.setup();
		renderSection();

		expect(STUDIO_GUILD_CATALOG).toHaveLength(12);
		for (const guild of STUDIO_GUILD_CATALOG) {
			expect(screen.getByTestId(`routing-row-${guild.id}`)).toBeInTheDocument();
		}

		// Guild 10 (QA, Hiệu năng & Red-Team) restricts providers to read-only adapters only.
		const guild10ProviderBtn = screen.getByRole("button", {
			name: "10 QA, Hiệu năng & Red-Team Provider",
		});
		await waitFor(() => expect(guild10ProviderBtn).toBeEnabled());
		await user.click(guild10ProviderBtn);
		expect(screen.getByRole("menuitem", { name: "Codex" })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Custom Non-RO" })).not.toBeInTheDocument();
		await user.keyboard("{Escape}");

		// Add a fallback to Guild 03 in APP scope via PUT /api/v1/harness/guilds.
		await user.click(
			screen.getByRole("button", { name: "Thêm dự phòng cho 03 3D Modeling & TechArt" }),
		);
		await waitFor(() => {
			expect(savedGuildRequests.some((req) => req.url.endsWith("/api/v1/harness/guilds"))).toBe(
				true,
			);
		});
		expect(screen.getByTestId("routing-fallbacks-guild.3d_techart")).toBeInTheDocument();

		// Switch to PROJECT scope -> shows inherited APP badge until overridden at PROJECT scope.
		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		await waitFor(() => {
			expect(
				screen.getByTestId("studio-guild-inherited-guild.3d_techart"),
			).toHaveTextContent("Kế thừa từ Toàn app");
		});

		await user.click(
			screen.getByRole("button", { name: "03 3D Modeling & TechArt Model" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "GPT-5.4" }));

		await waitFor(() => {
			expect(
				savedGuildRequests.some(
					(req) =>
						req.url.endsWith("/api/v1/projects/proj-1/harness-guilds") &&
						req.body.guildId === "guild.3d_techart" &&
						req.body.model === "gpt-5.4",
				),
			).toBe(true);
			expect(
				screen.queryByTestId("studio-guild-inherited-guild.3d_techart"),
			).not.toBeInTheDocument();
		});
	});

	it("toggles Zero-Touch Autonomy Lease, updates Verification Profile, and filters/seeds Experience Memory drawer", async () => {
		storedMemories.set("proj-1", [
			{
				id: "mem-3d-1",
				projectId: "proj-1",
				guildId: "guild.3d_techart",
				defectFingerprint: "fbx-scale",
				severity: "MAJOR",
				symptom: "FBX imported at 100x scale in Unity",
				rootCause: "Blender unit scale mismatch",
				guardrailRule: "Export FBX with Apply Transform and 1.0 meter scale",
				hitCount: 5,
				status: "ACTIVE",
			},
		]);

		const user = userEvent.setup();
		renderSection();

		// Toggle Zero-Touch Autonomy Lease (nhánh dev) -> PUT /api/v1/projects/proj-1/harness-policy
		const zeroTouchSwitch = await screen.findByTestId("studio-zero-touch-switch");
		expect(zeroTouchSwitch).toHaveAttribute("aria-checked", "false");
		await user.click(zeroTouchSwitch);

		await waitFor(() => {
			expect(savedPolicyRequests).toContainEqual({
				projectId: "proj-1",
				body: expect.objectContaining({
					autonomyMode: "ZERO_TOUCH_DEV_LEASE",
					workspaceMode: "IN_PLACE_BRANCH_LEASE",
				}),
			});
			expect(screen.getByTestId("studio-autonomy-mode-summary")).toHaveTextContent(
				"ZERO_TOUCH_DEV_LEASE",
			);
		});

		// Change Verification Profile -> unity-3d-studio
		await user.click(screen.getByRole("button", { name: "Verification Profile" }));
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Unity 6 & Blender 5.2 Studio (unity-3d-studio)",
			}),
		);
		await waitFor(() => {
			expect(savedPolicyRequests).toContainEqual({
				projectId: "proj-1",
				body: expect.objectContaining({
					verificationProfile: "unity-3d-studio",
				}),
			});
		});

		// Open Experience Memory drawer, inspect existing memory, seed pitfalls, and filter by guild.
		await user.click(screen.getByTestId("studio-experience-drawer-trigger"));
		expect(await screen.findByTestId("studio-experience-drawer")).toBeInTheDocument();
		expect(await screen.findByTestId("experience-memory-card-mem-3d-1")).toHaveTextContent(
			"FBX imported at 100x scale in Unity",
		);
		expect(screen.getByTestId("experience-hit-count-mem-3d-1")).toHaveTextContent("Hit ×5");
		expect(screen.getByTestId("experience-status-mem-3d-1")).toHaveTextContent("ACTIVE");

		// Seed canonical pitfalls via POST /api/v1/projects/proj-1/harness-experience/seed
		await user.click(screen.getByTestId("studio-experience-seed-btn"));
		await waitFor(() => {
			expect(seedRequests).toContain("proj-1");
			expect(screen.getByTestId("experience-memory-card-mem-seed-1")).toHaveTextContent(
				"Always assign Universal Render Pipeline/Lit shader",
			);
			expect(screen.getByTestId("experience-status-mem-seed-1")).toHaveTextContent("PROMOTED");
		});

		// Filter by Guild 05 (VFX, Shader & Rendering)
		await user.click(screen.getByRole("button", { name: "Lọc theo phòng ban" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "05 · VFX, Shader & Rendering" }),
		);
		await waitFor(() => {
			expect(screen.getByTestId("experience-memory-card-mem-seed-1")).toBeInTheDocument();
			expect(screen.queryByTestId("experience-memory-card-mem-3d-1")).not.toBeInTheDocument();
		});
	});

	it("H6: preserves all 5 custom Studio Guild security arrays when changing a guild model", async () => {
		storedGuilds.set("APP:default:guild.3d_techart", {
			scopeType: "APP",
			scopeId: "default",
			guildId: "guild.3d_techart",
			departmentNo: 3,
			displayName: "3D Modeling & TechArt",
			allowedWriteGlobs: ["Assets/CustomArt/**"],
			allowedMcpServers: ["blender-custom-mcp"],
			requiredEvidenceKinds: ["contact_sheet_6view", "uv_checker"],
			defaultMutexKeys: ["blender:host", "gpu:0"],
			antiMockRules: ["no_primitive_cube"],
			provider: "codex",
			model: "gpt-5.3-codex",
			effort: "high",
		});

		const user = userEvent.setup();
		renderSection();

		const modelBtn = await screen.findByRole("button", {
			name: "03 3D Modeling & TechArt Model",
		});
		await waitFor(() => expect(modelBtn).toBeEnabled());
		await user.click(modelBtn);
		await user.click(await screen.findByRole("menuitem", { name: "GPT-5.4" }));

		await waitFor(() => {
			expect(savedGuildRequests).toContainEqual(
				expect.objectContaining({
					body: expect.objectContaining({
						guildId: "guild.3d_techart",
						model: "gpt-5.4",
						allowedWriteGlobs: ["Assets/CustomArt/**"],
						allowedMcpServers: ["blender-custom-mcp"],
						requiredEvidenceKinds: ["contact_sheet_6view", "uv_checker"],
						defaultMutexKeys: ["blender:host", "gpu:0"],
						antiMockRules: ["no_primitive_cube"],
					}),
				}),
			);
		});
	});

	it("Auto-Fill Commands & C8: pre-populates suggestions, supports Tự điền theo dự án, and removes misleading optional hint", async () => {
		storedPolicies.set("proj-1", {
			projectId: "proj-1",
			autonomyMode: "ZERO_TOUCH_DEV_LEASE",
			workspaceMode: "IN_PLACE_BRANCH_LEASE",
			verificationProfile: "unity-3d-studio",
			protectedBranches: ["main", "master"],
		});
		storedCommands.set("proj-1", {
			shell: "powershell",
			lintCmd: "dotnet format --verify-no-changes",
			testCmd: "dotnet test",
			realAppTestCmd: "powershell -File scripts/run-unity-uat.ps1",
			savedLintCmd: "",
			savedTestCmd: "",
			savedRealAppTestCmd: "",
			suggestedLintCmd: "dotnet format --verify-no-changes",
			suggestedTestCmd: "dotnet test",
			suggestedRealAppTestCmd: "powershell -File scripts/run-unity-uat.ps1",
			detectedProfile: "unity-3d-studio",
			detectedSource: "ProjectSettings/ProjectVersion.txt",
			autoFilled: { lintCmd: true, testCmd: true, realAppTestCmd: true },
		});

		const user = userEvent.setup();
		renderSection();

		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		const lintInput = await screen.findByLabelText(/Lệnh lint/);
		const realAppInput = screen.getByLabelText(/Lệnh kiểm thử app thật/);
		await waitFor(() => {
			expect(lintInput).toHaveValue("dotnet format --verify-no-changes");
			expect(realAppInput).toHaveValue("powershell -File scripts/run-unity-uat.ps1");
		});
		expect(screen.getByTestId("harness-commands-pack-shell")).toHaveTextContent("shell: powershell");
		expect(screen.queryByRole("combobox", { name: /shell/i })).not.toBeInTheDocument();
		expect(screen.getByTestId("harness-commands-autofill-hint")).toHaveTextContent(
			"ProjectSettings/ProjectVersion.txt",
		);
		expect(screen.getByTestId("harness-real-app-cmd-description")).toHaveTextContent("UAT 2 lớp");
		expect(realAppInput.getAttribute("placeholder") ?? "").not.toContain("(tùy chọn)");

		// Edit value, then re-apply suggestions via "Tự điền theo dự án".
		await user.clear(lintInput);
		await user.type(lintInput, "custom-lint");
		expect(lintInput).toHaveValue("custom-lint");

		await user.click(screen.getByTestId("harness-commands-autofill-btn"));
		expect(lintInput).toHaveValue("dotnet format --verify-no-changes");
	});

	it("keeps fallback Model and Effort controls enabled for provider-only entry {provider: 'agy', model: ''} and normalizes role aliases", async () => {
		storedConfigs.set("APP:default:EXECUTOR", {
			scopeType: "APP",
			scopeId: "default",
			role: "EXECUTOR",
			provider: "codex",
			model: "gpt-5.4",
			effort: "high",
			// Simulate both canonical provider-only and corrupted legacy {provider: "", model: "agy"} forms.
			fallbacks: [{ provider: "", model: "agy" }],
		});
		storedConfigs.set("APP:default:BLACKBOX_HACKER", {
			scopeType: "APP",
			scopeId: "default",
			role: "BLACKBOX_HACKER",
			provider: "claude-code",
			model: "claude-sonnet-4-5",
			effort: "high",
		});

		const user = userEvent.setup();
		renderSection();

		// BLACKBOX_HACKER alias maps to Red-Team row.
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "Red-Team Provider" })).toHaveTextContent(
				"Claude Code",
			);
		});

		// Fallback #1 normalized to provider="agy", model="" -> BOTH Model and Effort controls are enabled!
		const fbModelBtn = await screen.findByRole("button", { name: "Executor Dự phòng 1 Model" });
		const fbEffortBtn = await screen.findByRole("button", { name: "Executor Dự phòng 1 Effort" });
		await waitFor(() => {
			expect(fbModelBtn).toBeEnabled();
			expect(fbEffortBtn).toBeEnabled();
		});

		await user.click(fbModelBtn);
		await user.click(await screen.findByRole("menuitem", { name: "Gemini 4 Neon" }));
		await waitFor(() => {
			expect(savedRequests).toContainEqual(
				expect.objectContaining({
					role: "EXECUTOR",
					fallbacks: [{ provider: "agy", model: "gemini-4-neon-medium" }],
				}),
			);
		});

		await user.click(screen.getByRole("button", { name: "Executor Dự phòng 1 Effort" }));
		await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
		await waitFor(() => {
			expect(savedRequests).toContainEqual(
				expect.objectContaining({
					role: "EXECUTOR",
					fallbacks: [{ provider: "agy", model: "gemini-4-neon-medium", effort: "high" }],
				}),
			);
		});
	});

	it("M-01: shows explicit project selector for Studio Policy in APP scope, preserves workspaceMode on Zero-Touch OFF, and surfaces policy/memory load errors", async () => {
		storedPolicies.set("proj-2", {
			projectId: "proj-2",
			autonomyMode: "ZERO_TOUCH_DEV_LEASE",
			workspaceMode: "IN_PLACE_BRANCH_LEASE",
			verificationProfile: "unity-3d-studio",
			protectedBranches: ["main", "master"],
		});

		const user = userEvent.setup();
		renderSection();

		// Under APP scope, Studio Policy renders an explicit project selector so Beta Project can be chosen directly.
		const policyProjectBtn = await screen.findByRole("button", {
			name: "Dự án áp dụng Studio Policy",
		});
		expect(policyProjectBtn).toHaveTextContent("Alpha Project");
		await user.click(policyProjectBtn);
		await user.click(await screen.findByRole("menuitem", { name: "Beta Project" }));

		const zeroTouchSwitch = await screen.findByTestId("studio-zero-touch-switch");
		await waitFor(() => expect(zeroTouchSwitch).toHaveAttribute("aria-checked", "true"));

		// Toggling Zero-Touch OFF must preserve IN_PLACE_BRANCH_LEASE instead of overwriting to WORKTREE.
		await user.click(zeroTouchSwitch);
		await waitFor(() => {
			expect(savedPolicyRequests).toContainEqual({
				projectId: "proj-2",
				body: expect.objectContaining({
					autonomyMode: "MANUAL_GRANTS",
					workspaceMode: "IN_PLACE_BRANCH_LEASE",
				}),
			});
		});

		// Experience Memory drawer load error must render alert instead of misleading empty copy.
		failMemoriesLoad = true;
		await user.click(screen.getByTestId("studio-experience-drawer-trigger"));
		expect(await screen.findByTestId("studio-experience-error")).toHaveTextContent(
			"Experience store unavailable",
		);
		expect(screen.queryByTestId("studio-experience-empty")).not.toBeInTheDocument();

		cleanup();

		// Policy load error must render alert and disable mutations so defaults cannot overwrite live DB.
		failPolicyLoad = true;
		failMemoriesLoad = false;
		renderSection();
		expect(await screen.findByTestId("studio-policy-error")).toHaveTextContent(
			"Database policy read error",
		);
		expect(screen.getByTestId("studio-zero-touch-switch")).toBeDisabled();
	});

	it("M-06: does not fall back to global /api/v1/harness/guilds on 400 validation errors", async () => {
		storedGuilds.set("APP:default:guild.3d_techart", {
			scopeType: "APP",
			scopeId: "default",
			guildId: "guild.3d_techart",
			departmentNo: 3,
			displayName: "3D Modeling & TechArt",
			provider: "codex",
			model: "gpt-5.3-codex",
			effort: "high",
		});

		const user = userEvent.setup();
		renderSection();

		await user.click(screen.getByRole("button", { name: "Phạm vi cấu hình" }));
		await user.click(await screen.findByRole("menuitem", { name: "Theo dự án (PROJECT)" }));

		failProjectGuildPutStatus = 400;
		const modelBtn = await screen.findByRole("button", {
			name: "03 3D Modeling & TechArt Model",
		});
		await waitFor(() => expect(modelBtn).toBeEnabled());
		await user.click(modelBtn);
		await user.click(await screen.findByRole("menuitem", { name: "GPT-5.4" }));

		await waitFor(() => {
			expect(screen.getByRole("alert")).toHaveTextContent(
				"4-polar independence conflict: Guild model matches QA",
			);
		});
		expect(savedGuildRequests.some((req) => req.url.endsWith("/api/v1/harness/guilds"))).toBe(
			false,
		);
	});
});
