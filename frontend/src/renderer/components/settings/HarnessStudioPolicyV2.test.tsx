import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient, setApiBaseUrl } from "../../lib/api-client";
import { useUiStore } from "../../stores/ui-store";
import { HarnessRoleRoutingSection } from "./HarnessRoleRoutingSection";

vi.mock("../../hooks/useAgentReadinessQuery", () => ({
	useAgentReadinessQuery: () => ({
		data: {
			agents: [
				{ id: "agy", label: "Antigravity" },
				{ id: "codex", label: "Codex" },
				{ id: "claude-code", label: "Claude Code" },
			],
		},
		isLoading: false,
	}),
}));

vi.mock("../../hooks/useSettings", () => ({
	useSettings: () => ({ settings: { harnessDefaults: {} }, isLoading: false, error: null }),
}));

vi.mock("../../hooks/useWorkspaceQuery", () => ({
	useWorkspaceQuery: () => ({
		data: [{ id: "proj-1", name: "Alpha Project", sessions: [] }],
		isLoading: false,
	}),
}));

describe("HarnessStudioPolicySection V2 & Owner Security Decision #6", () => {
	let savedPolicyBodies: Record<string, unknown>[];
	let storedPolicy: Record<string, unknown>;

	beforeEach(() => {
		savedPolicyBodies = [];
		storedPolicy = {
			projectId: "proj-1",
			autonomyMode: "MANUAL_GRANTS",
			workspaceMode: "WORKTREE",
			verificationProfile: "web",
			protectedBranches: ["main", "master"],
			packId: "",
			protectedVerificationGlobs: ["e2e/**"],
			holdoutVerificationDir: "",
			holdoutVerificationCmd: "",
			maxFilesPerNode: 12,
			maxDiffLines: 600,
			sliceEnforcement: "warn",
		};
		useUiStore.setState({ harnessRoleScopeType: "PROJECT", harnessRoleProjectId: "proj-1" });
		setApiBaseUrl("http://127.0.0.1:3001");
		vi.spyOn(apiClient, "GET").mockResolvedValue({ data: { models: [], configuredProviders: [] }, error: undefined } as never);
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "GET") {
				return new Response(JSON.stringify(storedPolicy), { status: 200, headers: { "Content-Type": "application/json" } });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				savedPolicyBodies.push(body);
				storedPolicy = { ...storedPolicy, ...body };
				return new Response(JSON.stringify(storedPolicy), { status: 200, headers: { "Content-Type": "application/json" } });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-packs") && method === "GET") {
				return new Response(
					JSON.stringify({
						projectId: "proj-1",
						activePackId: "web-fullstack",
						detectedPackId: "web-fullstack",
						packs: [
							{ id: "web-fullstack", displayName: "Web Fullstack", legacyVerificationProfile: "web", guildCount: 4, guilds: [] },
							{ id: "go-daemon", displayName: "Go Daemon", legacyVerificationProfile: "go-daemon", guildCount: 3, guilds: [] },
						],
						resolvedCommands: { lintCmd: "", testCmd: "", realAppTestCmd: "" },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ configs: [], guilds: [], memories: [], lintCmd: "", testCmd: "", realAppTestCmd: "" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("edits and persists V2 policy fields and NEVER renders any guild-level allowProtectedVerificationWrite toggle", async () => {
		const user = userEvent.setup();
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
		const { container } = render(
			<QueryClientProvider client={qc}>
				<HarnessRoleRoutingSection />
			</QueryClientProvider>,
		);

		// Security Decision #6: Zero guild-level allowProtectedVerificationWrite anywhere in Settings/Studio UI!
		expect(container.textContent).not.toContain("allowProtectedVerificationWrite");

		// Select Domain Pack
		const packBtn = await screen.findByRole("button", { name: "Domain Pack" });
		await waitFor(() => expect(packBtn).toBeEnabled());
		await user.click(packBtn);
		await user.click(await screen.findByRole("menuitem", { name: "Go Daemon (go-daemon)" }));
		await waitFor(() => {
			expect(savedPolicyBodies).toContainEqual(expect.objectContaining({ packId: "go-daemon" }));
		});

		// Edit protectedVerificationGlobs, holdoutVerificationDir/Cmd, slice limits, and save
		const globsField = screen.getByTestId("studio-policy-protected-globs");
		await user.clear(globsField);
		await user.type(globsField, "tests/e2e/**, scripts/*uat*");
		await user.type(screen.getByTestId("studio-policy-holdout-dir"), "D:\\holdout\\proj-1");
		await user.type(screen.getByTestId("studio-policy-holdout-cmd"), "npm run verify:holdout");
		await user.clear(screen.getByTestId("studio-policy-max-files"));
		await user.type(screen.getByTestId("studio-policy-max-files"), "8");
		await user.clear(screen.getByTestId("studio-policy-max-diff-lines"));
		await user.type(screen.getByTestId("studio-policy-max-diff-lines"), "400");

		await user.click(screen.getByRole("button", { name: "Chế độ cưỡng chế lát cắt" }));
		await user.click(await screen.findByRole("menuitem", { name: "Chặn cứng (enforce)" }));

		await user.click(screen.getByTestId("studio-policy-save-v2-btn"));
		await waitFor(() => {
			expect(savedPolicyBodies).toContainEqual(
				expect.objectContaining({
					protectedVerificationGlobs: ["tests/e2e/**", "scripts/*uat*"],
					holdoutVerificationDir: "D:\\holdout\\proj-1",
					holdoutVerificationCmd: "npm run verify:holdout",
					maxFilesPerNode: 8,
					maxDiffLines: 400,
					sliceEnforcement: "enforce",
				}),
			);
			expect(screen.getByTestId("studio-policy-v2-saved")).toBeInTheDocument();
		});
		for (const body of savedPolicyBodies) {
			expect(body).not.toHaveProperty("allowProtectedVerificationWrite");
		}
	});
});
