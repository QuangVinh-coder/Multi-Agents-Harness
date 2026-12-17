import {
	isOrchestratorSession,
	sessionDeliverables,
	STANDALONE_WORKSPACE_ID,
	type ArtifactKind,
	type WorkspaceSummary,
} from "../types/workspace";
import { deliverableArtifacts, type ArtifactBundle } from "../../../../packages/shared/artifacts/deliverables";
import type { KeptArtifactSet } from "../hooks/useKeptArtifacts";
import type { TFunction } from "i18next";
import { fileMediaKind } from "./file-media";
import { isSvgPath } from "./image-files";
import { sessionUiKey } from "./hosts";
import { isArchivedSession } from "./standalone-archive";

/** One artifact file in the Artifacts list, with the session that wrote it. */
export type ArtifactRow = {
	/** The artifact's identity, kept when its file is renamed. */
	id?: string;
	path: string;
	name: string;
	kind: ArtifactKind;
	previewUrl?: string;
	inlineUrl?: string;
	rawUrl?: string;
	updatedAt: string;
	sessionId: string;
	sessionTitle: string;
	/** The remote host the session runs on; undefined for this computer's own sessions. */
	hostId?: string;
	/** Undefined for a Scratchpad session. */
	projectId?: string;
	/** Set on a row that stands for a bundle directory; `path` is a file inside it. */
	bundle?: ArtifactBundle;
	/**
	 * Set on a row from an archived session. Its files are view only: they can
	 * be previewed, downloaded or deleted, not edited or sent feedback.
	 */
	archived?: boolean;
	/**
	 * Set on a row no session lists any more, archived as well: its session was
	 * deleted with its artifacts kept, or its project was removed. It opens no
	 * session; a new one can start from it.
	 */
	kept?: "session-deleted" | "project-removed";
};

/**
 * An artifact's identity across hosts, for pins, selection and list keys. A
 * remote host's session ID can equal one on this computer, so its key names
 * the host too; this computer's keep their earlier form, so saved pins still
 * match.
 */
export function artifactKey(artifact: Pick<ArtifactRow, "sessionId" | "path"> & { hostId?: string }): string {
	return artifact.hostId
		? JSON.stringify([artifact.sessionId, artifact.path, artifact.hostId])
		: JSON.stringify([artifact.sessionId, artifact.path]);
}

/** One project's artifacts, newest first. */
export type ArtifactGroup = {
	/** The workspace id; STANDALONE_WORKSPACE_ID for the Scratchpad. */
	id: string;
	name: string;
	isScratchpad: boolean;
	/** The remote host the project is on; undefined for this computer's projects. */
	hostId?: string;
	rows: ArtifactRow[];
};

/**
 * Groups the listed artifacts of local and remote-host sessions by
 * project, orchestrators included: they get the same artifact directory and
 * listing rule as workers. An archived session's rows are kept, marked
 * archived: artifacts are deleted only when the person deletes them. Projects
 * without artifacts are left out; rows sort newest first and groups by their
 * newest row. A remote host's group ID names the host, since its project IDs
 * can equal this computer's. An orchestrator's rows carry `orchestratorTitle` as their session title
 * when given, since its own title is only its session ID.
 */
export function groupArtifactsByProject(workspaces: readonly WorkspaceSummary[], orchestratorTitle?: string): ArtifactGroup[] {
	const groups: ArtifactGroup[] = [];
	for (const workspace of workspaces) {
		const { hostId } = workspace;
		const isScratchpad = workspace.id === STANDALONE_WORKSPACE_ID;
		const rows = workspace.sessions
			.flatMap((session) =>
				sessionDeliverables(session).map((artifact): ArtifactRow => ({
					...(artifact.id ? { id: artifact.id } : {}),
					path: artifact.path,
					name: artifact.name,
					kind: artifact.kind,
					previewUrl: artifact.previewUrl,
					inlineUrl: artifact.inlineUrl,
					rawUrl: artifact.rawUrl,
					updatedAt: artifact.updatedAt,
					sessionId: session.id,
					sessionTitle: orchestratorTitle && isOrchestratorSession(session) ? orchestratorTitle : session.title,
					...(hostId ? { hostId } : {}),
					projectId: isScratchpad ? undefined : workspace.id,
					bundle: artifact.bundle,
					...(isArchivedSession(session) ? { archived: true } : {}),
				})),
			)
			.sort(newestFirst);
		if (rows.length === 0) continue;
		groups.push({ id: sessionUiKey(workspace.id, hostId), name: workspace.name, isScratchpad, ...(hostId ? { hostId } : {}), rows });
	}
	return groups.sort((left, right) => newestFirst(left.rows[0], right.rows[0]));
}

/** The group of kept artifacts whose project is gone, or that never had one. */
export const NO_PROJECT_GROUP_ID = "__no-project__";

/**
 * Adds this computer's kept artifacts to the groups. A set whose project is
 * still listed joins that project's group, made if the project has no other
 * artifacts; every other set joins one group with no project, `noProjectName`.
 * Rows are view only and sort with the rest, newest first.
 */
export function withKeptArtifacts(
	groups: readonly ArtifactGroup[],
	kept: readonly KeptArtifactSet[] | undefined,
	projects: readonly Pick<WorkspaceSummary, "id" | "name" | "kind" | "hostId">[],
	noProjectName: string,
): ArtifactGroup[] {
	if (!kept?.length) return [...groups];
	const out = [...groups];
	const touched = new Set<number>();
	for (const set of kept) {
		const project = set.projectId
			? projects.find((candidate) => candidate.id === set.projectId && !candidate.hostId && candidate.id !== STANDALONE_WORKSPACE_ID)
			: undefined;
		const rows = keptArtifactRows(set, project?.id);
		if (rows.length === 0) continue;
		const groupId = project ? sessionUiKey(project.id) : NO_PROJECT_GROUP_ID;
		let index = out.findIndex((group) => group.id === groupId);
		if (index === -1) {
			index = out.push({ id: groupId, name: project?.name ?? noProjectName, isScratchpad: false, rows: [] }) - 1;
		} else if (!touched.has(index)) {
			out[index] = { ...out[index], rows: [...out[index].rows] };
		}
		touched.add(index);
		out[index].rows.push(...rows);
	}
	for (const index of touched) out[index].rows.sort(newestFirst);
	return out.sort((left, right) => newestFirst(left.rows[0], right.rows[0]));
}

function keptArtifactRows(set: KeptArtifactSet, projectId: string | undefined): ArtifactRow[] {
	const files = [...set.artifactFiles].sort(
		(a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.path.localeCompare(b.path),
	);
	return deliverableArtifacts(files).map((artifact): ArtifactRow => ({
		...(artifact.id ? { id: artifact.id } : {}),
		path: artifact.path,
		name: artifact.name,
		kind: artifact.kind,
		previewUrl: artifact.previewUrl,
		inlineUrl: artifact.inlineUrl,
		rawUrl: artifact.rawUrl,
		updatedAt: artifact.updatedAt,
		sessionId: set.sessionId,
		sessionTitle: set.title,
		...(projectId ? { projectId } : {}),
		bundle: artifact.bundle,
		archived: true,
		kept: set.sessionDeleted ? "session-deleted" : "project-removed",
	}));
}

/**
 * What a card says after its name: the machine it is on and why
 * it is view only. An archived session's files stay listed, and so do those
 * of a deleted session or removed project that were kept.
 */
export function artifactContext(t: TFunction, row: Pick<ArtifactRow, "archived" | "kept">, placeName: string): string {
	const reason = row.kept === "session-deleted"
		? t("artifacts.deletedSession")
		: row.kept === "project-removed" ? t("artifacts.removedProject") : row.archived ? t("artifacts.archivedSession") : "";
	return [placeName, reason].filter(Boolean).join(" · ");
}

/** Total artifacts across groups, for the sidebar badge. */
export function artifactCount(groups: readonly ArtifactGroup[]): number {
	return groups.reduce((total, group) => total + group.rows.length, 0);
}

/** Where an artifact lives: written on this machine or on one remote host. */
export type ArtifactLocation = "local" | `host:${string}`;

/** The location of one remote host's artifacts. */
export function hostArtifactLocation(hostId: string): ArtifactLocation {
	return `host:${hostId}`;
}

/** The file type the Artifacts page filters by; pages, Markdown, PDFs and other files are documents. */
export type ArtifactType = "image" | "video" | "document";

export const ARTIFACT_TYPES: readonly ArtifactType[] = ["image", "video", "document"];

/** An artifact's file type, from its extension. */
export function artifactType(row: Pick<ArtifactRow, "path">): ArtifactType {
	const media = fileMediaKind(row.path);
	if (media === "image" || isSvgPath(row.path)) return "image";
	if (media === "video") return "video";
	return "document";
}

/** Where a row lives: a remote host, or this computer. */
export function artifactLocation(row: Pick<ArtifactRow, "hostId">): ArtifactLocation {
	return row.hostId ? hostArtifactLocation(row.hostId) : "local";
}

/**
 * What the Artifacts page shows. Each list keeps the rows matching any of its
 * values; an empty or missing list keeps every row. The lists narrow together.
 */
export type ArtifactFilters = {
	query: string;
	projectIds?: readonly string[];
	/** Undefined for every location. */
	location?: ArtifactLocation;
	types?: readonly ArtifactType[];
	/** Keys (artifactKey) of the only rows to keep, for the Pinned filter; undefined keeps every row. */
	onlyKeys?: ReadonlySet<string>;
};

/**
 * Keeps groups matching the project filter, and rows matching the location,
 * type and pinned filters whose project, file name or session title contains
 * the query. Groups left without rows are dropped.
 */
export function filterArtifactGroups(groups: readonly ArtifactGroup[], filters: ArtifactFilters, scratchpadName?: string): ArtifactGroup[] {
	const { location } = filters;
	const projectIds = filters.projectIds ?? [];
	const types = filters.types ?? [];
	const needle = filters.query.trim().toLocaleLowerCase();
	return groups
		.filter((group) => projectIds.length === 0 || projectIds.includes(group.id))
		.map((group) => {
			const groupMatches = !needle || group.name.toLocaleLowerCase().includes(needle)
				|| Boolean(group.isScratchpad && scratchpadName?.toLocaleLowerCase().includes(needle));
			return {
				...group,
				rows: group.rows.filter((row) =>
					(!location || artifactLocation(row) === location)
					&& (!filters.onlyKeys || filters.onlyKeys.has(artifactKey(row)))
					&& (types.length === 0 || types.includes(artifactType(row)))
					&& (groupMatches
						|| row.name.toLocaleLowerCase().includes(needle)
						|| row.sessionTitle.toLocaleLowerCase().includes(needle)),
				),
			};
		})
		.filter((group) => group.rows.length > 0);
}

/**
 * How many artifacts each location holds under every other filter, for the
 * location chips; "all" counts every location together.
 */
export function artifactLocationCounts(groups: readonly ArtifactGroup[], filters: ArtifactFilters, scratchpadName?: string): ReadonlyMap<ArtifactLocation | "all", number> {
	const counts = new Map<ArtifactLocation | "all", number>([["all", 0]]);
	for (const group of filterArtifactGroups(groups, { ...filters, location: undefined }, scratchpadName)) {
		for (const row of group.rows) {
			const location = artifactLocation(row);
			counts.set(location, (counts.get(location) ?? 0) + 1);
			counts.set("all", (counts.get("all") ?? 0) + 1);
		}
	}
	return counts;
}

function newestFirst(left: Pick<ArtifactRow, "updatedAt">, right: Pick<ArtifactRow, "updatedAt">): number {
	return timeOf(right.updatedAt) - timeOf(left.updatedAt);
}

function timeOf(value: string): number {
	const time = Date.parse(value);
	return Number.isNaN(time) ? 0 : time;
}
