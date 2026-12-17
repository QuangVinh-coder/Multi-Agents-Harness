import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceSummary } from "../types/workspace";

const GET = vi.hoisted(() => vi.fn());
const hostGET = vi.hoisted(() => vi.fn());
vi.mock("../lib/api-client", () => ({ apiClient: { GET } }));
vi.mock("../lib/host-clients", () => ({ clientForHost: () => ({ GET: hostGET }) }));

import { projectAvatarKey, useProjectAvatars } from "./useProjectAvatars";

const idAvatar = "https://avatars.githubusercontent.com/u/310302959?v=4";

function localProject(id: string, extra: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
	return { id, name: id, path: `/src/${id}`, sessions: [], ...extra };
}

function renderAvatars(workspaces: WorkspaceSummary[]) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
	return { client, ...renderHook(() => useProjectAvatars(workspaces), { wrapper }) };
}

describe("useProjectAvatars", () => {
	beforeEach(() => {
		GET.mockReset();
		hostGET.mockReset();
		window.localStorage.clear();
	});

	it("draws a github.com owner with the canonical avatar the daemon resolves", async () => {
		GET.mockResolvedValue({
			data: {
				status: "ok",
				project: {
					id: "p-1",
					repo: "https://github.com/Untrivial-ai/agent-orchestrator",
					canonicalRepo: "OrchestratorInc/agent-orchestrator",
					canonicalOwnerAvatarUrl: idAvatar,
				},
			},
		});
		const { result } = renderAvatars([localProject("p-1")]);
		await waitFor(() => expect(result.current.get("p-1")).toBe("https://avatars.githubusercontent.com/u/310302959?v=4&s=64"));
		expect(GET).toHaveBeenCalledWith("/api/v1/projects/{id}", { params: { path: { id: "p-1" } } });
	});

	it("falls back to a workspace's first repository when the project detail has no repo", async () => {
		GET.mockResolvedValue({ data: { status: "ok", project: { id: "p-2" } } });
		const workspace = localProject("p-2", { workspaceRepos: [{ name: "app", relativePath: "app", repo: "https://gitlab.com/acme/app" }] });
		const { result } = renderAvatars([workspace]);
		await waitFor(() => expect(result.current.get("p-2")).toBe("https://gitlab.com/-/avatar?username=acme"));
	});

	it("keeps the last avatar while the daemon cannot be reached", async () => {
		window.localStorage.setItem("ao.projectAvatarUrls", JSON.stringify({ "p-3": "https://avatars.githubusercontent.com/u/1?s=64" }));
		GET.mockResolvedValue({ error: { code: "UNAVAILABLE", message: "offline" } });
		const { result } = renderAvatars([localProject("p-3")]);
		await waitFor(() => expect(GET).toHaveBeenCalled());
		expect(result.current.get("p-3")).toBe("https://avatars.githubusercontent.com/u/1?s=64");
	});

	it("leaves a project without a repository to the letter tile or folder", async () => {
		GET.mockResolvedValue({ data: { status: "ok", project: { id: "p-4" } } });
		const { result } = renderAvatars([localProject("p-4")]);
		await waitFor(() => expect(GET).toHaveBeenCalled());
		expect(result.current.has("p-4")).toBe(false);
	});

	it("keeps a remote host's project apart from a local project with the same id", async () => {
		GET.mockResolvedValue({ data: { status: "ok", project: { id: "app", repo: "https://gitlab.com/local-team/app" } } });
		hostGET.mockResolvedValue({ data: { status: "ok", project: { id: "app", repo: "https://gitlab.com/remote-team/app" } } });
		const local: WorkspaceSummary = { id: "app", name: "app", path: "/src/app", sessions: [] };
		const remote: WorkspaceSummary = { ...local, hostId: "host-2" };
		const { result } = renderAvatars([local, remote]);
		await waitFor(() => expect(result.current.get(projectAvatarKey(remote))).toBe("https://gitlab.com/-/avatar?username=remote-team"));
		expect(result.current.get(projectAvatarKey(local))).toBe("https://gitlab.com/-/avatar?username=local-team");
	});
});
