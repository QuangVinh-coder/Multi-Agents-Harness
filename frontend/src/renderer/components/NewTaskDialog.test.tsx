import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { STANDALONE_PROJECT_KIND, STANDALONE_WORKSPACE_ID, type WorkspaceSummary } from "../types/workspace";
import { NewTaskDialog } from "./NewTaskDialog";

const workspaces: WorkspaceSummary[] = [
	{ id: "proj-1", name: "storefront", kind: "single_repo", path: "/repos/storefront", sessions: [] },
	{ id: STANDALONE_WORKSPACE_ID, name: "Scratchpad", kind: STANDALONE_PROJECT_KIND, path: "", sessions: [] },
];

vi.mock("../hooks/useWorkspaceQuery", () => ({
	useWorkspaceQuery: () => ({ data: workspaces }),
	useRemoteWorkspaces: () => ({ data: [] }),
}));
vi.mock("./TaskComposer", () => ({ TaskComposer: () => <div data-testid="composer" /> }));

describe("NewTaskDialog", () => {
	it("offers projects in the picker and excludes the Scratchpad workspace", async () => {
		const user = userEvent.setup();
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<NewTaskDialog open projectId="proj-1" onCreated={() => undefined} onOpenChange={() => undefined} />
			</QueryClientProvider>,
		);
		await user.click(screen.getByRole("button", { name: "Project" }));
		expect(await screen.findByRole("menuitem", { name: /storefront/ })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: /Scratchpad/ })).not.toBeInTheDocument();
	});
});
