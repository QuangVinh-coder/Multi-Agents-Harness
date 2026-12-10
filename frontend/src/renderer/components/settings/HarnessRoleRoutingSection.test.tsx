import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../lib/api-client";
import { setApiBaseUrl } from "../../lib/api-client";
import { HarnessRoleRoutingSection } from "./HarnessRoleRoutingSection";

const readinessMocks = vi.hoisted(() => ({
	agents: [
		{ id: "codex", label: "Codex" },
		{ id: "claude-code", label: "Claude Code" },
		{ id: "opencode", label: "OpenCode" },
		{ id: "cursor", label: "Cursor" },
		{ id: "goose", label: "Goose" },
		{ id: "cline", label: "Cline" },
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

const MODEL_CATALOGS: Record<string, { models: Array<{ id: string; label: string; isDefault?: boolean; efforts?: string[]; defaultEffort?: string }> }> = {
	codex: {
		models: [
			{ id: "gpt-5.3-codex", label: "GPT-5.3 Codex", isDefault: true, efforts: ["low", "medium", "high"] },
		],
	},
	"claude-code": {
		models: [
			{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", isDefault: true, efforts: ["medium", "high", "max"] },
		],
	},
	opencode: {
		models: [
			{ id: "opencode-pro", label: "OpenCode Pro", isDefault: true, efforts: ["low", "high"] },
		],
	},
	cursor: {
		models: [
			{ id: "cursor-fast", label: "Cursor Fast", isDefault: true, efforts: ["low", "medium"] },
		],
	},
};

function renderSection() {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false, gcTime: 0 },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<HarnessRoleRoutingSection />
		</QueryClientProvider>,
	);
}

describe("HarnessRoleRoutingSection", () => {
	const savedRequests: Array<{ scopeType: string; scopeId: string; role: string; provider: string; model: string; effort?: string }> = [];

	beforeEach(() => {
		savedRequests.length = 0;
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

		const storedConfigs = new Map<string, { scopeType: string; scopeId: string; role: string; provider: string; model: string; effort?: string }>();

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
				};
				storedConfigs.set(`${body.scopeType}:${body.scopeId}:${body.role}`, body);
				savedRequests.push(body);
				return new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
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

	it("excludes non-read-only providers from QA while keeping them for Executor", async () => {
		const user = userEvent.setup();
		renderSection();

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "QA Provider" })).toBeEnabled();
		});

		await user.click(screen.getByRole("button", { name: "QA Provider" }));
		expect(screen.getByRole("menuitem", { name: "Codex" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Claude Code" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "OpenCode" })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Cursor" })).not.toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Goose" })).not.toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Cline" })).not.toBeInTheDocument();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Executor Provider" }));
		expect(screen.getByRole("menuitem", { name: "Cursor" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Goose" })).toBeInTheDocument();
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
				providerLabel: "Cursor",
				providerId: "cursor",
				modelLabel: "Cursor Fast",
				modelId: "cursor-fast",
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
				providerLabel: "OpenCode",
				providerId: "opencode",
				modelLabel: "OpenCode Pro",
				modelId: "opencode-pro",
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

	it("supports saving role config at PROJECT scope", async () => {
		const user = userEvent.setup();
		renderSection();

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
	});
});
