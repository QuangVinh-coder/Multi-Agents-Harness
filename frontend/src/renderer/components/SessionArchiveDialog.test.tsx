import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { WorkspaceSession } from "../types/workspace";
import { SessionArchiveDialog } from "./SessionArchiveDialog";

const baseSession = {
	id: "session-1",
	workspaceId: "project-1",
	workspaceName: "Project",
	title: "Worker",
	provider: "claude-code",
	status: "working",
	updatedAt: "2026-10-01T00:00:00Z",
	prs: [],
	outputType: "artifact",
	artifactFiles: [{ kind: "html", name: "report.html", path: "report.html", size: 1, updatedAt: "2026-10-01T00:00:00Z" }],
} as WorkspaceSession;

test("offers to delete a session's artifacts", async () => {
	const onConfirm = vi.fn();
	render(<SessionArchiveDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} session={baseSession} trigger={<span />} />);

	const dialog = screen.getByRole("dialog", { name: "Are you sure you want to archive this session?" });
	await userEvent.click(within(dialog).getByRole("checkbox", { name: "Also delete 1 artifact" }));
	await userEvent.click(within(dialog).getByRole("button", { name: "Confirm, archive session" }));

	expect(onConfirm).toHaveBeenCalledWith({ deleteArtifacts: true });
});

test("counts artifacts as the lists show them, and says the delete takes their other files too", () => {
	const file = (path: string, registered = false) => ({ kind: "generic", name: path.split("/").pop(), path, size: 1, updatedAt: "2026-10-01T00:00:00Z", ...(registered ? { registered: true } : {}) });
	const local = {
		...baseSession,
		// One registered page, the images it uses, and an icon bundle of two files.
		artifactFiles: [file("report.html", true), file("img/a.png"), file("img/b.png"), file("App.icon/icon.json", true), file("App.icon/Assets/a.png", true)],
	} as WorkspaceSession;
	render(<SessionArchiveDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} session={local} trigger={<span />} />);

	expect(screen.getByRole("checkbox", { name: "Also delete 2 artifacts" })).toBeInTheDocument();
	expect(screen.getByText(/Other files in their folder go too\./)).toBeInTheDocument();
});
