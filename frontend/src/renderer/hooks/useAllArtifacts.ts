import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
	groupArtifactsByProject,
	withKeptArtifacts,
} from "../lib/artifacts";
import { useShellMaybe } from "../lib/shell-context";
import { useKeptArtifacts } from "./useKeptArtifacts";
import { useRemoteWorkspaces, useWorkspaceQuery } from "./useWorkspaceQuery";

/**
 * Every artifact this person can see, grouped by project: this computer's,
 * its remote hosts', and the kept ones of deleted sessions and removed
 * projects. The Artifacts page, the composer's artifact picker and the command
 * palette all read this one list, so they never disagree. Each source is a
 * cached query, so a second reader costs no request.
 */
export function useAllArtifacts() {
	const { t } = useTranslation();
	const workspaceQuery = useWorkspaceQuery();
	const workspaces = workspaceQuery.data;
	// Every saved remote host, so an offline host's last list still shows.
	const remoteHosts = useShellMaybe()?.remoteHosts;
	const remoteHostIds = useMemo(() => remoteHosts?.map((host) => host.hostId), [remoteHosts]);
	const remote = useRemoteWorkspaces({ cachedHostIds: remoteHostIds });
	const remoteWorkspaces = remote.data;
	const hostLabels = useMemo(() => new Map((remoteHosts ?? []).map((host) => [host.hostId, host.label])), [remoteHosts]);
	const orchestratorTitle = t("shell.orchestrator");
	// Artifacts kept after their session was deleted or their project removed.
	const kept = useKeptArtifacts().data;
	const noProjectName = t("artifacts.noProject");
	const groups = useMemo(
		() => withKeptArtifacts(groupArtifactsByProject([...(workspaces ?? []), ...remoteWorkspaces], orchestratorTitle), kept, workspaces ?? [], noProjectName),
		[workspaces, remoteWorkspaces, orchestratorTitle, kept, noProjectName],
	);
	return { groups, workspaceQuery, workspaces, remote, remoteHosts, hostLabels };
}
