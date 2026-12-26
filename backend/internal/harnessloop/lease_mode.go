package harnessloop

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// LeaseModeIn says whether a task holds its folder with a signed lease file in it. The Unity bridge obeys an AI only while
// that file is there. So in a Unity project every task in the project folder gets one, whatever the old setting of the project
// says: that setting once chose between the project folder and a copy, and no task follows it any more.
//
// A branch on which no task may write gets no lease. Such a task is refused before it comes here, see RefuseWithoutWorkBranch.
func LeaseModeIn(requestContext context.Context, project domain.ProjectRecord, folder string, policy store.HarnessProjectPolicy) string {
	if !workplace.SameFolder(folder, project.Path) {
		return policy.WorkspaceMode
	}
	return leaseModeInProjectFolder(requestContext, folder, policy.WorkspaceMode, policy)
}

// leaseModeInProjectFolder is LeaseModeIn for a folder that is known to be the project folder. storedMode is the answer for
// every task that gets no lease because of the rule of LeaseModeIn.
func leaseModeInProjectFolder(requestContext context.Context, folder, storedMode string, policy store.HarnessProjectPolicy) string {
	if !strings.EqualFold(policy.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) {
		return storedMode
	}
	if RefuseWithoutWorkBranch(requestContext, folder, policy.ProtectedBranches) != nil {
		return storedMode
	}
	return store.HarnessWorkspaceModeInPlaceBranchLease
}

// IgnoreGlobsWithLeaseFile adds the lease file to the files that no check of a task looks at. The daemon writes it into the
// project folder itself.
func IgnoreGlobsWithLeaseFile(ignoreGlobs []string) []string {
	return ensureInPlaceLeaseIgnoreGlobs(store.HarnessWorkspaceModeInPlaceBranchLease, ignoreGlobs)
}

// leaseModeInRun is LeaseModeIn for the folder of a run. A store without projects keeps the stored setting.
func (orchestrator *StudioDAGOrchestrator) leaseModeInRun(requestContext context.Context, projectID domain.ProjectID, folder string, policy store.HarnessProjectPolicy) string {
	reader, readable := orchestrator.Store.(projectAndSessionReader)
	if !readable {
		return policy.WorkspaceMode
	}
	project, found, readError := reader.GetProject(requestContext, string(projectID))
	if readError != nil || !found {
		return policy.WorkspaceMode
	}
	return LeaseModeIn(requestContext, project, folder, policy)
}
