// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	STANDALONE_WORKSPACE_ID,
	type SessionArtifact,
	type WorkspaceSession,
	type WorkspaceSummary,
} from "../types/workspace";
import { artifactContext, artifactCount, artifactKey, artifactLocationCounts, NO_PROJECT_GROUP_ID, withKeptArtifacts, artifactLocation, artifactType, filterArtifactGroups, groupArtifactsByProject, hostArtifactLocation } from "./artifacts";

function artifact(name: string, updatedAt: string, kind: SessionArtifact["kind"] = "markdown"): SessionArtifact {
	return { kind, name, path: name, size: 10, updatedAt, ...(kind === "html" ? { previewUrl: `http://preview/${name}` } : {}) };
}

function session(id: string, artifacts: SessionArtifact[], overrides: Partial<WorkspaceSession> = {}): WorkspaceSession {
	return {
		id,
		title: `Session ${id}`,
		workspaceId: "ws",
		workspaceName: "ws",
		provider: "claude-code",
		kind: "worker",
		status: "idle",
		updatedAt: "2026-10-01T00:00:00Z",
		prs: [],
		outputType: artifacts.length > 0 ? "artifact" : "none",
		artifactFiles: artifacts,
		...overrides,
	} as WorkspaceSession;
}

function workspace(id: string, name: string, sessions: WorkspaceSession[], overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
	return { id, name, path: `/code/${id}`, sessions, ...overrides };
}

describe("groupArtifactsByProject", () => {
	it("groups by project, newest row first and groups by their newest row", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-1", [artifact("plan.md", "2026-10-09T10:00:00Z"), artifact("flow.html", "2026-10-11T10:00:00Z", "html")]),
				session("ao-2", [artifact("notes.md", "2026-10-10T10:00:00Z")]),
			]),
			workspace("px0", "px0", [session("px0-1", [artifact("metrics.html", "2026-10-11T12:00:00Z", "html")])]),
		]);

		expect(groups.map((group) => group.id)).toEqual(["px0", "ao"]);
		expect(groups[1].rows.map((row) => row.name)).toEqual(["flow.html", "notes.md", "plan.md"]);
		expect(groups[1].rows[0]).toMatchObject({
			sessionId: "ao-1",
			sessionTitle: "Session ao-1",
			projectId: "ao",
			kind: "html",
			previewUrl: "http://preview/flow.html",
		});
		expect(artifactCount(groups)).toBe(4);
	});

	it("leaves out files the session did not register", () => {
		const registered = { ...artifact("brand.html", "2026-10-09T10:00:00Z", "html"), registered: true };
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [session("ao-1", [registered, artifact("draft.md", "2026-10-11T10:00:00Z")])]),
		]);

		expect(groups[0].rows.map((row) => row.name)).toEqual(["brand.html"]);
		expect(artifactCount(groups)).toBe(1);
	});

	it("keeps archived and terminated sessions' artifacts, marked archived, and drops projects left empty", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-1", [artifact("kept.md", "2026-10-09T10:00:00Z")]),
				session("ao-2", [artifact("archived.md", "2026-10-11T10:00:00Z")], { kanbanColumn: "archive" }),
				session("ao-3", [artifact("killed.md", "2026-10-10T10:00:00Z")], { isTerminated: true }),
			]),
			workspace("old", "old-project", [session("old-1", [artifact("ended.md", "2026-10-08T10:00:00Z")], { status: "terminated" })]),
			workspace("empty", "empty-project", [session("empty-1", [])]),
		]);

		expect(groups.map((group) => group.id)).toEqual(["ao", "old"]);
		expect(groups[0].rows.map((row) => [row.name, row.archived ?? false])).toEqual([
			["archived.md", true],
			["killed.md", true],
			["kept.md", false],
		]);
		expect(groups[1].rows.map((row) => [row.name, row.archived])).toEqual([["ended.md", true]]);
	});

	it("labels the standalone workspace as the Scratchpad without a project id", () => {
		const [group] = groupArtifactsByProject([
			workspace(STANDALONE_WORKSPACE_ID, "Standalone", [session("standalone-1", [artifact("caching.md", "2026-10-08T10:00:00Z")])]),
		]);

		expect(group.isScratchpad).toBe(true);
		expect(group.rows[0].projectId).toBeUndefined();
	});

	it("skips PR-only output", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-1", [artifact("pr-only.md", "2026-10-09T10:00:00Z")], { outputType: "pr" }),
			]),
		]);

		expect(groups).toEqual([]);
	});

	it("lists a remote host's projects apart from this computer's project with the same ID", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [session("ao-1", [artifact("local.md", "2026-10-09T10:00:00Z")])]),
			workspace("ao", "agent-orchestrator", [session("ao-1", [artifact("remote.md", "2026-10-09T11:00:00Z")])], { hostId: "host-2" }),
		]);

		expect(groups.map((group) => [group.id, group.hostId, group.rows.map((row) => [row.name, row.hostId, row.projectId])])).toEqual([
			["remote:host-2:ao", "host-2", [["remote.md", "host-2", "ao"]]],
			["ao", undefined, [["local.md", undefined, "ao"]]],
		]);
	});

	it("lists an orchestrator's artifacts beside its workers', titled as the orchestrator", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-48", [artifact("status-report.md", "2026-10-11T10:00:00Z")], { kind: "orchestrator", title: "ao-48" }),
				session("ao-1", [artifact("plan.md", "2026-10-10T10:00:00Z")]),
			]),
		], "Orchestrator");

		expect(groups[0].rows.map((row) => [row.name, row.sessionId, row.sessionTitle])).toEqual([
			["status-report.md", "ao-48", "Orchestrator"],
			["plan.md", "ao-1", "Session ao-1"],
		]);
		expect(artifactCount(groups)).toBe(2);
	});

	it("keeps an orchestrator to its registered deliverables, with bundles as one entry", () => {
		const page = { ...artifact("brief.html", "2026-10-11T10:00:00Z", "html"), registered: true };
		const asset = artifact("assets/chart.png", "2026-10-11T10:00:00Z", "file");
		const draft = artifact("draft.md", "2026-10-11T09:00:00Z");
		const icon = [
			{ ...artifact("brand.icon/icon.json", "2026-10-11T08:00:00Z", "file"), registered: true },
			{ ...artifact("brand.icon/Assets/glyph.svg", "2026-10-11T08:00:00Z", "file"), registered: true },
		];
		const [group] = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-48", [page, asset, draft, ...icon], { kind: "orchestrator" }),
			]),
		], "Orchestrator");

		expect(group.rows.map((row) => row.name)).toEqual(["brief.html", "brand.icon"]);
		expect(group.rows[1].bundle).toEqual({ path: "brand.icon", fileCount: 2 });
	});

	it("keeps a replaced orchestrator's artifacts, marked archived, as it does a killed worker's", () => {
		const groups = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [
				session("ao-40", [artifact("old-report.md", "2026-10-09T10:00:00Z")], { kind: "orchestrator", isTerminated: true }),
			]),
		], "Orchestrator");

		expect(groups[0].rows).toEqual([expect.objectContaining({ name: "old-report.md", sessionTitle: "Orchestrator", archived: true })]);
	});
});

describe("filterArtifactGroups", () => {
	const groups = groupArtifactsByProject([
		workspace("ao", "agent-orchestrator", [
			session("ao-1", [artifact("artifacts-user-flow.html", "2026-10-11T10:00:00Z", "html")], { title: "Design the Artifacts entry point" }),
			session("ao-2", [artifact("notes.md", "2026-10-10T10:00:00Z")], { title: "Review pricing" }),
		]),
		workspace("px0", "px0", [session("px0-1", [artifact("metrics.html", "2026-10-11T12:00:00Z", "html")])]),
		workspace("remote-proj", "remote-project", [
			session("r-1", [artifact("report.pdf", "2026-10-09T10:00:00Z", "file"), artifact("chart.png", "2026-10-09T09:00:00Z", "file"), artifact("demo.mp4", "2026-10-09T08:00:00Z", "file")]),
		], { hostId: "host-2" }),
	]);
	const names = (filtered: ReturnType<typeof filterArtifactGroups>) => filtered.flatMap((group) => group.rows.map((row) => row.name));

	it("matches the file name or the session title, case-insensitively", () => {
		expect(names(filterArtifactGroups(groups, { query: "USER-FLOW" }))).toEqual(["artifacts-user-flow.html"]);
		expect(names(filterArtifactGroups(groups, { query: "pricing" }))).toEqual(["notes.md"]);
	});

	it("keeps only the chosen project's group", () => {
		expect(filterArtifactGroups(groups, { query: "", projectIds: ["px0"] }).map((group) => group.id)).toEqual(["px0"]);
	});

	it("keeps only artifacts on this machine or a specific remote host", () => {
		expect(filterArtifactGroups(groups, { query: "", location: "local" }).map((group) => group.id)).toEqual(["px0", "ao"]);
		expect(names(filterArtifactGroups(groups, { query: "", location: hostArtifactLocation("host-2") }))).toEqual(["report.pdf", "chart.png", "demo.mp4"]);
	});

	it("keeps only one remote host's artifacts", () => {
		const withHost = groupArtifactsByProject([
			workspace("ao", "agent-orchestrator", [session("ao-1", [artifact("local.md", "2026-10-09T10:00:00Z")])]),
			workspace("ao", "agent-orchestrator", [session("ao-1", [artifact("vm.md", "2026-10-09T11:00:00Z")])], { hostId: "host-2" }),
			workspace("lab", "lab", [session("lab-1", [artifact("other-vm.md", "2026-10-09T12:00:00Z")])], { hostId: "host-3" }),
		]);
		expect(names(filterArtifactGroups(withHost, { query: "", location: hostArtifactLocation("host-2") }))).toEqual(["vm.md"]);
		expect(names(filterArtifactGroups(withHost, { query: "", location: "local" }))).toEqual(["local.md"]);
		expect(names(filterArtifactGroups(withHost, { query: "", projectIds: ["remote:host-2:ao"] }))).toEqual(["vm.md"]);
	});

	it("keeps only pinned artifacts when onlyKeys is provided", () => {
		const pinned = new Set([artifactKey({ sessionId: "ao-1", path: "artifacts-user-flow.html" })]);
		expect(names(filterArtifactGroups(groups, { query: "", onlyKeys: pinned }))).toEqual(["artifacts-user-flow.html"]);
	});

	it("counts each location under the other filters, ignoring the chosen location", () => {
		const counts = artifactLocationCounts(groups, { query: "", location: "local", types: ["document"] });
		expect(Object.fromEntries(counts)).toEqual({ all: 4, local: 3, "host:host-2": 1 });
	});

	it("keeps only the chosen file type, together with the other filters", () => {
		expect(names(filterArtifactGroups(groups, { query: "", types: ["document"] }))).toEqual(["metrics.html", "artifacts-user-flow.html", "notes.md", "report.pdf"]);
		expect(names(filterArtifactGroups(groups, { query: "", projectIds: ["ao"], types: ["document"] }))).toEqual(["artifacts-user-flow.html", "notes.md"]);
		expect(names(filterArtifactGroups(groups, { query: "", types: ["image"] }))).toEqual(["chart.png"]);
		expect(names(filterArtifactGroups(groups, { query: "", location: hostArtifactLocation("host-2"), types: ["video"] }))).toEqual(["demo.mp4"]);
		expect(filterArtifactGroups(groups, { query: "", location: "local", types: ["video"] })).toEqual([]);
	});

	it("keeps a project's rows of the chosen type when the query names the project", () => {
		expect(names(filterArtifactGroups(groups, { query: "agent-orch", types: ["document"] }))).toEqual(["artifacts-user-flow.html", "notes.md"]);
	});

	it("keeps rows matching any value chosen in a filter, and every filter together", () => {
		expect(filterArtifactGroups(groups, { query: "", projectIds: ["px0", "ao"] }).map((group) => group.id)).toEqual(["px0", "ao"]);
		expect(names(filterArtifactGroups(groups, { query: "", types: ["image", "video"] }))).toEqual(["chart.png", "demo.mp4"]);
		expect(names(filterArtifactGroups(groups, { query: "", projectIds: ["remote:host-2:remote-proj", "px0"], types: ["image", "video"] }))).toEqual(["chart.png", "demo.mp4"]);
		expect(names(filterArtifactGroups(groups, { query: "", projectIds: ["px0"], types: ["image"] }))).toEqual([]);
	});

	it("returns nothing when no row matches", () => {
		expect(filterArtifactGroups(groups, { query: "pricing", projectIds: ["px0"] })).toEqual([]);
	});
});

describe("artifactType", () => {
	it("sorts images and videos by extension, and everything else into documents", () => {
		expect(artifactType({ path: "a.png" })).toBe("image");
		expect(artifactType({ path: "a.svg" })).toBe("image");
		expect(artifactType({ path: "a.MP4" })).toBe("video");
		expect(artifactType({ path: "a.webm" })).toBe("video");
		expect(artifactType({ path: "a.html" })).toBe("document");
		expect(artifactType({ path: "a.md" })).toBe("document");
		expect(artifactType({ path: "a.pdf" })).toBe("document");
		expect(artifactType({ path: "a.csv" })).toBe("document");
	});
});

describe("artifactKey", () => {
	it("keeps this computer's key as it was, so saved pins still match, and names a remote host's", () => {
		expect(artifactKey({ sessionId: "ao-1", path: "plan.md" })).toBe(JSON.stringify(["ao-1", "plan.md"]));
		expect(artifactKey({ sessionId: "ao-1", path: "plan.md", hostId: "host-2" })).not.toBe(artifactKey({ sessionId: "ao-1", path: "plan.md" }));
		expect(artifactKey({ sessionId: "ao-1", path: "plan.md", hostId: "host-2" })).not.toBe(artifactKey({ sessionId: "ao-1", path: "plan.md", hostId: "host-3" }));
	});
});

describe("artifactLocation", () => {
	it("is the row's remote host or this computer", () => {
		expect(artifactLocation({ hostId: "host-2" })).toBe("host:host-2");
		expect(artifactLocation({})).toBe("local");
	});
});

describe("withKeptArtifacts", () => {
	const projects = [
		workspace("ao", "agent-orchestrator", [session("ao-1", [artifact("live.md", "2026-10-02T00:00:00Z")])]),
		workspace("docs", "docs", []),
		workspace(STANDALONE_WORKSPACE_ID, "Sessions", []),
	];
	const groups = groupArtifactsByProject(projects);

	it("puts a kept set under its live project, or under one group with no project", () => {
		const out = withKeptArtifacts(groups, [
			{ sessionId: "ao-7", projectId: "ao", title: "Old report", sessionDeleted: true, artifactFiles: [{ ...artifact("report.md", "2026-10-05T00:00:00Z"), registered: true }, artifact("scratch.md", "2026-10-06T00:00:00Z")] },
			{ sessionId: "docs-2", projectId: "docs", title: "Guide", sessionDeleted: true, artifactFiles: [artifact("guide.md", "2026-10-01T00:00:00Z")] },
			{ sessionId: "gone-3", title: "Removed work", sessionDeleted: false, artifactFiles: [artifact("plan.md", "2026-10-04T00:00:00Z")] },
			{ sessionId: "ao-9", projectId: "unknown", title: "Lost", sessionDeleted: true, artifactFiles: [artifact("lost.md", "2026-10-03T00:00:00Z")] },
		], projects, "No project");

		expect(out.map((group) => [group.id, group.name, group.rows.map((row) => row.path)])).toEqual([
			// Registered files only, newest first among the project's rows.
			["ao", "agent-orchestrator", ["report.md", "live.md"]],
			[NO_PROJECT_GROUP_ID, "No project", ["plan.md", "lost.md"]],
			["docs", "docs", ["guide.md"]],
		]);
		const kept = out[0].rows[0];
		expect(kept).toMatchObject({ sessionId: "ao-7", sessionTitle: "Old report", projectId: "ao", archived: true, kept: "session-deleted" });
		expect(out[1].rows[0]).toMatchObject({ kept: "project-removed", archived: true });
		expect(out[1].rows[0].projectId).toBeUndefined();
		// The input groups are not changed.
		expect(groups[0].rows.map((row) => row.path)).toEqual(["live.md"]);
	});

	it("leaves the groups as they are with nothing kept", () => {
		expect(withKeptArtifacts(groups, undefined, projects, "No project")).toEqual(groups);
	});

	it("names the machine and why a row is view only", () => {
		const t = ((key: string) => ({ "artifacts.deletedSession": "Session deleted", "artifacts.removedProject": "Project removed", "artifacts.archivedSession": "Archived" })[key] ?? key) as never;
		expect(artifactContext(t, { archived: true, kept: "session-deleted" }, "On this machine")).toBe("On this machine · Session deleted");
		expect(artifactContext(t, { archived: true, kept: "project-removed" }, "On this machine")).toBe("On this machine · Project removed");
		expect(artifactContext(t, { archived: true }, "build-vm")).toBe("build-vm · Archived");
		expect(artifactContext(t, {}, "build-vm")).toBe("build-vm");
	});
});
