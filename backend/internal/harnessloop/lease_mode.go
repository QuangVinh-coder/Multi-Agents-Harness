package harnessloop

import (
	"context"
	"errors"
	"path/filepath"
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

// leaseAnswer is what Git said the last time about one project folder: whether a task may write on the checked-out branch.
type leaseAnswer struct {
	isWorkBranch bool
	// headFile is Git's own file for the checked-out branch, and headStamp what it looked like before Git was asked.
	headFile  string
	headStamp watchedStamp
}

// LeaseModeForWatcher answers like LeaseModeIn for the project folder itself. The folder watcher asks every second for every
// accepted task, and in a Unity project the answer depends on the checked-out branch. So Git is asked again only when its
// file for that branch was touched.
//
// WARNING: change it together with LeaseModeIn. The answer decides which files a look leaves out. If the watcher gets another
// one than the review did, accepted tasks lose their approval although nobody changed anything.
func (snapshots *TaskSnapshots) LeaseModeForWatcher(requestContext context.Context, project domain.ProjectRecord, policy store.HarnessProjectPolicy) string {
	isUnityProject := strings.EqualFold(policy.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio)
	if !isUnityProject || strings.EqualFold(policy.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease) {
		return policy.WorkspaceMode // the branch cannot change this answer
	}
	if snapshots.isOnWorkBranch(requestContext, project.Path, policy.ProtectedBranches) {
		return store.HarnessWorkspaceModeInPlaceBranchLease
	}
	return policy.WorkspaceMode
}

func (snapshots *TaskSnapshots) isOnWorkBranch(requestContext context.Context, folder string, protectedBranches []string) bool {
	key := foldName(folder) + "\x00" + strings.Join(protectedBranches, "\x00")
	snapshots.mu.Lock()
	known, isKnown := snapshots.leaseAnswers[key]
	snapshots.mu.Unlock()
	if isKnown {
		headStamp, isThere := stampOf(known.headFile)
		if isThere && headStamp == known.headStamp {
			return known.isWorkBranch
		}
	}
	directory, directoryError := runGitCommand(requestContext, folder, "rev-parse", "--absolute-git-dir")
	answer := leaseAnswer{headFile: filepath.Join(filepath.FromSlash(strings.TrimSpace(string(directory))), "HEAD")}
	headStamp, isThere := stampOf(answer.headFile)
	refusal := RefuseWithoutWorkBranch(requestContext, folder, protectedBranches)
	answer.headStamp, answer.isWorkBranch = headStamp, refusal == nil
	// WARNING: do not keep an answer that Git did not really give. A Git that failed once looks like a folder without a work
	// branch, and that would stay so until the user checks out another branch.
	var noBranch *workplace.NoWorkBranchError
	isUnreadable := errors.As(refusal, &noBranch) && noBranch.Place.BranchState == workplace.BranchUnreadable
	if directoryError == nil && isThere && !isUnreadable {
		snapshots.mu.Lock()
		defer snapshots.mu.Unlock()
		if snapshots.leaseAnswers == nil {
			snapshots.leaseAnswers = map[string]leaseAnswer{}
		}
		snapshots.leaseAnswers[key] = answer
	}
	return answer.isWorkBranch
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
