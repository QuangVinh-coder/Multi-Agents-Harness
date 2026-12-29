package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

var (
	// ErrIntegrationSessionGone answers a request or a stored run that names an integration session. Runs once merged the
	// copies of their tasks into the copy of such a session.
	ErrIntegrationSessionGone = errors.New("this run names an integration session, and those are not used any more: all tasks work in the project folder one after another, so there is nothing to merge. Start a new run without one")
	// ErrTaskLivesInCopy refuses a run with a task whose files are in a separate copy of the project.
	ErrTaskLivesInCopy = errors.New("this run works in the project folder, but some of its tasks live in a copy of the project")
)

// TaskInCopy names one task of a run and the copy of the project where its files are.
type TaskInCopy struct {
	SessionID domain.SessionID `json:"sessionId"`
	Name      string           `json:"name"`
	Folder    string           `json:"folder"`
}

// TasksInCopiesError is ErrTaskLivesInCopy together with the tasks it is about, so that the screen can name them.
type TasksInCopiesError struct {
	Tasks []TaskInCopy
}

// Error names every task and its folder, and says what the user can do.
func (refusal *TasksInCopiesError) Error() string {
	descriptions := make([]string, 0, len(refusal.Tasks))
	for _, task := range refusal.Tasks {
		descriptions = append(descriptions, fmt.Sprintf("%q (%s) in %s", task.Name, task.SessionID, task.Folder))
	}
	return ErrTaskLivesInCopy.Error() + ": " + strings.Join(descriptions, "; ") +
		". File these tasks again without a branch of their own, or leave them out"
}

// Unwrap lets callers ask for ErrTaskLivesInCopy.
func (refusal *TasksInCopiesError) Unwrap() error { return ErrTaskLivesInCopy }

// projectAndSessionReader is the part of the store that says where the project and its tasks are.
type projectAndSessionReader interface {
	GetProject(requestContext context.Context, projectID string) (domain.ProjectRecord, bool, error)
	GetSession(requestContext context.Context, sessionID domain.SessionID) (domain.SessionRecord, bool, error)
	ListSessions(requestContext context.Context, projectID domain.ProjectID) ([]domain.SessionRecord, error)
}

// refuseUnsuitableRun looks for a reason not to start, continue, or repeat a run, before anything of it has begun:
//   - it names an integration session;
//   - the project folder is not on a work branch, for example on "main";
//   - one of its tasks lives in a copy. The run would test the project folder, where the files of that task are not.
//
// A project made of several repositories keeps a copy for every task, so only the first reason counts there.
func (runner *StudioDAGBatchRunner) refuseUnsuitableRun(requestContext context.Context, projectID domain.ProjectID, request UnifiedRunRequest) error {
	if strings.TrimSpace(string(request.IntegrationSessionID)) != "" {
		return ErrIntegrationSessionGone
	}
	reader, readable := runner.Orchestrator.Store.(projectAndSessionReader)
	if !readable {
		return nil
	}
	project, found, readError := reader.GetProject(requestContext, string(projectID))
	if readError != nil {
		return fmt.Errorf("read the project of the run: %w", readError)
	}
	if !found || !project.TasksShareFolder() {
		return nil
	}
	if runner.RefuseBranchFn != nil {
		branchRefusal := runner.RefuseBranchFn(requestContext, project)
		if branchRefusal != nil {
			return branchRefusal
		}
	}
	return runner.refuseTasksInCopies(requestContext, reader, project, request)
}

// RefuseWithoutWorkBranch returns why no task may write in the folder now, or nil when one may. The branch is read from Git
// at this moment. A branch that cannot be read, and no branch at all, count as reasons too. A folder without any Git
// repository has no branch to protect; no task gets as far as writing there, because its starting snapshot needs Git.
func RefuseWithoutWorkBranch(requestContext context.Context, folder string, protectedBranches []string) error {
	if !workplace.HasRepository(folder) {
		return nil
	}
	refusal := workplace.Read(requestContext, folder, folder).RefuseWriting(func(branch string) bool {
		return IsProtectedBranch(branch, protectedBranches)
	})
	if refusal == nil {
		return nil
	}
	return &noWorkBranch{refusal: refusal}
}

// noWorkBranch is the refusal in words for the Owner. Callers that already answer a protected branch in their own way, such
// as the HTTP routes, find that reason in it as well.
type noWorkBranch struct{ refusal error }

func (branchRefusal *noWorkBranch) Error() string { return branchRefusal.refusal.Error() }

func (branchRefusal *noWorkBranch) Unwrap() []error {
	return []error{branchRefusal.refusal, store.ErrHarnessProtectedBranchLease}
}

// refuseTasksInCopies names every task of the run that lives in a copy. The copies stay as they are.
func (runner *StudioDAGBatchRunner) refuseTasksInCopies(requestContext context.Context, reader projectAndSessionReader, project domain.ProjectRecord, request UnifiedRunRequest) error {
	sessionIDs := append([]domain.SessionID(nil), request.SessionIDs...)
	for _, node := range request.InitialNodes {
		sessionIDs = append(sessionIDs, node.SessionID)
	}
	stored, readError := runner.Orchestrator.Store.GetHarnessProductionDAGSnapshot(requestContext, request.ProjectID, request.BatchID)
	if readError != nil {
		return fmt.Errorf("read the tasks of the run: %w", readError)
	}
	for _, node := range stored.Nodes {
		sessionIDs = append(sessionIDs, node.SessionID)
	}
	if request.Preset == store.HarnessUnifiedPresetQuick && len(sessionIDs) == 0 {
		openTasks, listError := runner.openTasksOf(requestContext, reader, request.ProjectID)
		if listError != nil {
			return listError
		}
		sessionIDs = openTasks
	}
	return refuseCopies(requestContext, reader, project, sessionIDs)
}

// openTasksOf returns the tasks that a Quick run takes when the user has chosen none: every task that is not archived, not
// rejected by the Owner, and not accepted by a reviewer yet.
//
// WARNING: PlanQuickModeNodes picks the tasks of the run by the same rules. A task that only the plan knows would be found in
// its copy after the run has begun.
func (runner *StudioDAGBatchRunner) openTasksOf(requestContext context.Context, reader projectAndSessionReader, projectID domain.ProjectID) ([]domain.SessionID, error) {
	sessions, readError := reader.ListSessions(requestContext, projectID)
	if readError != nil {
		return nil, fmt.Errorf("read the tasks of the project: %w", readError)
	}
	var openTasks []domain.SessionID
	for _, session := range sessions {
		if session.IsTerminated || session.IsTaskPreparation || session.Kind == domain.KindOrchestrator || session.Kind == domain.KindBot {
			continue
		}
		grant, grantError := runner.Orchestrator.Store.GetHarnessGrant(requestContext, session.ID)
		if grantError == nil && grant.ApprovalStatus != store.HarnessGrantPending && grant.ValidateApprovedForRun() != nil {
			continue
		}
		review, reviewError := runner.Orchestrator.Store.GetHarnessReviewSnapshot(requestContext, session.ID)
		if reviewError != nil {
			return nil, fmt.Errorf("read the review of task %s: %w", session.ID, reviewError)
		}
		if review.State.ReviewStatus != store.HarnessReviewStatusQAPass {
			openTasks = append(openTasks, session.ID)
		}
	}
	return openTasks, nil
}

// refuseCopies returns a TasksInCopiesError when some of the tasks do not live in the project folder.
func refuseCopies(requestContext context.Context, reader projectAndSessionReader, project domain.ProjectRecord, sessionIDs []domain.SessionID) error {
	var inCopies []TaskInCopy
	seen := map[domain.SessionID]bool{}
	for _, sessionID := range sessionIDs {
		if sessionID == "" || seen[sessionID] {
			continue
		}
		seen[sessionID] = true
		session, found, readError := reader.GetSession(requestContext, sessionID)
		if readError != nil {
			return fmt.Errorf("read task %s of the run: %w", sessionID, readError)
		}
		if !found {
			continue // the run itself reports a task that does not exist
		}
		folder := strings.TrimSpace(session.Metadata.WorkspacePath)
		if folder != "" && !workplace.SameFolder(folder, project.Path) {
			inCopies = append(inCopies, TaskInCopy{SessionID: session.ID, Name: taskName(session), Folder: filepath.Clean(folder)})
		}
	}
	if len(inCopies) == 0 {
		return nil
	}
	return &TasksInCopiesError{Tasks: inCopies}
}

// taskName is the name on the task's card, or its id when it has none.
func taskName(session domain.SessionRecord) string {
	return firstNonEmptyStr(session.DisplayName, string(session.ID))
}

// takeRunFolder gives the project folder to a run until the run pauses or ends. All phases work under this one turn: a new
// task of the board that wrote between two phases would change what the next phase tests.
//
// While the run waits, waitingFor hears who works in the folder. Nil is returned when the run has no folder.
func (orchestrator *StudioDAGOrchestrator) takeRunFolder(requestContext context.Context, request StudioDAGRunRequest, name string, waitingFor func(FolderWriter)) (*FolderTurn, error) {
	folder, folderError := canonicalFolder(request.WorkspaceRoot)
	if folderError != nil {
		return nil, nil // the phases report a missing folder themselves
	}
	snapshots, folderError := TaskSnapshotsForStore(requestContext, orchestrator.Store)
	if folderError != nil {
		return nil, nil // a store without a data folder keeps no queue; the tasks report it
	}
	writer := FolderWriter{BatchID: request.BatchID, Name: name}
	return snapshots.waitForFolderTurn(requestContext, folder, writer, folderWait{shouldStop: request.ShouldStopFn, onWait: waitingFor})
}

// takeUnifiedRunFolder waits for the project folder and says on the screen for whom. The Owner may have checked out another
// branch while the run waited, so the branch is looked at once more before anything is written.
func (runner *StudioDAGBatchRunner) takeUnifiedRunFolder(
	requestContext context.Context,
	entry *activeUnifiedBatchRun,
	request UnifiedRunRequest,
	storedRun store.HarnessUnifiedRun,
	shouldStop func() bool,
) (*FolderTurn, error) {
	waited := false
	showWaiting := func(name string) {
		entry.mu.Lock()
		defer entry.mu.Unlock()
		entry.state.WaitingFor = name
	}
	turn, folderError := runner.Orchestrator.takeRunFolder(requestContext, request.toStudioDAGRequest(shouldStop), runName(storedRun.Preset, request.Brief), func(writer FolderWriter) {
		waited = true
		showWaiting(firstNonEmptyStr(writer.Name, string(writer.SessionID), writer.BatchID))
	})
	showWaiting("")
	if folderError != nil || !waited {
		return turn, folderError
	}
	if refusal := runner.refuseUnsuitableRun(requestContext, storedRun.ProjectID, request); refusal != nil {
		turn.Release()
		return nil, refusal
	}
	return turn, nil
}

// enterNodeFolder lets one task of a run into its folder. Under the run's own turn it need not wait: the run has the folder
// already, and its tasks come one after another. In any other folder the task waits like everybody else.
func (orchestrator *StudioDAGOrchestrator) enterNodeFolder(requestContext context.Context, snapshots *TaskSnapshots, request StudioDAGRunRequest, writer FolderWriter, root string, stopWait time.Duration) (*folderTask, error) {
	folder, folderError := canonicalFolder(root)
	if folderError != nil {
		return nil, folderError
	}
	if request.folderTurn != nil {
		refusal := orchestrator.refuseTaskAddedFromCopy(requestContext, request.ProjectID, writer.SessionID)
		if refusal != nil {
			return nil, refusal
		}
	}
	if request.folderTurn != nil && foldName(request.folderTurn.folder) == foldName(folder) {
		turn := request.folderTurn
		runWriter := FolderWriter{BatchID: request.BatchID, Name: request.runName}
		turn.workedBy(writer)
		return &folderTask{snapshots: snapshots, folder: folder, unlock: func() { turn.workedBy(runWriter) }}, nil
	}
	if request.reviewStart != nil && request.joinOwnTurn {
		if turn, joined := snapshots.joinFolderTurn(folder, writer.SessionID); joined {
			return &folderTask{snapshots: snapshots, folder: folder, unlock: turn.Release}, nil
		}
	}
	turn, folderError := snapshots.waitForFolderTurn(requestContext, folder, writer, folderWait{shouldStop: request.ShouldStopFn, stopWait: stopWait})
	if folderError != nil {
		return nil, folderError
	}
	return &folderTask{snapshots: snapshots, folder: folder, unlock: turn.Release}, nil
}

// refuseTaskAddedFromCopy refuses one task of a run that is going on already. Its plan can get new tasks at any time, and one
// of them may live in a copy, where the later phases of the run do not look.
func (orchestrator *StudioDAGOrchestrator) refuseTaskAddedFromCopy(requestContext context.Context, projectID domain.ProjectID, sessionID domain.SessionID) error {
	reader, readable := orchestrator.Store.(projectAndSessionReader)
	if !readable {
		return nil
	}
	project, found, readError := reader.GetProject(requestContext, string(projectID))
	if readError != nil {
		return fmt.Errorf("read the project of the task: %w", readError)
	}
	if !found || !project.TasksShareFolder() {
		return nil
	}
	return refuseCopies(requestContext, reader, project, []domain.SessionID{sessionID})
}

// ReviewInFolderTurn runs a review that no run started, under the lock of the task's folder. In the project folder it is
// refused without a work branch, because a rejected review lets the worker write again.
//
// workerMayBeAsking says that the worker itself may have asked and waits for the answer: then the review joins the worker's
// open turn, because waiting for the end of that turn would never end. A review of a session that a run or another review is
// checking already is not held back either: its caller hears at once that the session is busy. A task that only reads needs
// no turn.
//
// The review hears whether it joined the open turn of its own worker, who then waits for the answer.
func (runner *StudioDAGBatchRunner) ReviewInFolderTurn(requestContext context.Context, sessionID domain.SessionID, workerMayBeAsking bool, review func(joinedOwnTurn bool) error) error {
	session, readError := runner.sessionOf(requestContext, sessionID)
	if readError != nil {
		return readError
	}
	folder, folderError := canonicalFolder(session.Metadata.WorkspacePath)
	if folderError != nil || runner.onlyReads(requestContext, sessionID) || runner.isBeingReviewed(requestContext, sessionID) {
		return review(false) // the review itself says what is wrong with a session without a folder
	}
	snapshots, openError := TaskSnapshotsForStore(requestContext, runner.Orchestrator.Store)
	if openError != nil {
		return openError
	}
	var turn *FolderTurn
	joined := false
	if workerMayBeAsking {
		turn, joined = snapshots.joinFolderTurn(folder, sessionID)
	}
	if !joined {
		var waitError error
		writer := FolderWriter{SessionID: sessionID, Name: taskName(session)}
		turn, waitError = snapshots.waitForFolderTurn(requestContext, folder, writer, folderWait{})
		if waitError != nil {
			return waitError
		}
	}
	defer turn.Release()
	if refusal := runner.refuseFolderBranch(requestContext, session.ProjectID, folder); refusal != nil {
		return refusal
	}
	endWork, baseError := runner.beginReviewTurn(requestContext, turn, session, folder)
	if baseError != nil {
		return baseError
	}
	defer endWork()
	return review(joined)
}

// beginReviewTurn makes a review look at the session's own work only: files of other tasks and older files of the user lie
// in the same folder. The function it returns remembers, after the review, what the repairs have changed. Nothing of this is
// needed for a session that had no turn outside a run, or that a run has taken over since; the runs compare in their own way.
// WARNING: Compare the same project files at both ends of a review, including when the task was started from Chat.
func (runner *StudioDAGBatchRunner) beginReviewTurn(requestContext context.Context, turn *FolderTurn, session domain.SessionRecord, folder string) (func(), error) {
	nothingToRemember := func() {}
	policy, policyError := runner.Orchestrator.Store.GetHarnessProjectPolicy(requestContext, session.ProjectID)
	if policyError != nil {
		return nothingToRemember, policyError
	}
	policy.WorkspaceMode = store.HarnessWorkspaceModeInPlaceBranchLease
	ignoreGlobs := EffectiveIgnoreGlobs(folder, policy, "")
	ownWorkBase, baseError := runner.Orchestrator.compareWithOwnWork(requestContext, turn.snapshots, folder, session.ID, nil, policy, ignoreGlobs)
	if baseError != nil || ownWorkBase == "" {
		return nothingToRemember, baseError
	}
	if beginError := turn.BeginWork(requestContext, session.ID, ignoreGlobs); beginError != nil {
		return nothingToRemember, beginError
	}
	return func() {
		_ = turn.EndWork(context.WithoutCancel(requestContext), session.ID, ignoreGlobs)
	}, nil
}

// compareWithOwnWork gives the session's Grant a base that shows only the session's own work, and returns that base. It is
// empty when the Grant keeps the base it has: nothing is known about the session's turns, or an earlier run has done the task
// since and set the base itself. begun is the start of the task that is beginning now, nil outside a run.
func (orchestrator *StudioDAGOrchestrator) compareWithOwnWork(requestContext context.Context, snapshots *TaskSnapshots, folder string, sessionID domain.SessionID, begun *taskRecord, policy store.HarnessProjectPolicy, ignoreGlobs []string) (string, error) {
	records, recordsError := snapshots.records(folder)
	if recordsError != nil {
		return "", recordsError
	}
	for _, record := range records {
		if record.SessionID == sessionID && (begun == nil || record.Seq != begun.Seq) {
			return "", nil
		}
	}
	grant, grantError := orchestrator.Store.GetHarnessGrant(requestContext, sessionID)
	if grantError != nil {
		return "", nil // a session without a Grant is refused by the review itself
	}
	grants, canChangeBase := orchestrator.Store.(interface {
		UpdateHarnessGrantBaseRevision(requestContext context.Context, sessionID domain.SessionID, baseRevision string) error
	})
	if !canChangeBase {
		return "", nil
	}
	options := DiffScopeOptions{IgnoreGlobs: ignoreGlobs, AutoPairSidecarExts: policy.AutoPairSidecarExts}
	base, known, baseError := snapshots.ownWorkBase(requestContext, folder, sessionID, grant.Scope, options)
	if baseError != nil || !known {
		return "", baseError
	}
	return base, grants.UpdateHarnessGrantBaseRevision(requestContext, sessionID, base)
}

// refuseFolderBranch returns why nobody may write now, when the folder is the project folder. A copy has a branch of its own.
func (runner *StudioDAGBatchRunner) refuseFolderBranch(requestContext context.Context, projectID domain.ProjectID, folder string) error {
	reader, readable := runner.Orchestrator.Store.(projectAndSessionReader)
	if runner.RefuseBranchFn == nil || !readable {
		return nil
	}
	project, found, readError := reader.GetProject(requestContext, string(projectID))
	if readError != nil {
		return fmt.Errorf("read the project of the task: %w", readError)
	}
	if !found || !workplace.SameFolder(folder, project.Path) {
		return nil
	}
	return runner.RefuseBranchFn(requestContext, project)
}

// onlyReads reports whether the session's Grant allows it to look and not to write.
func (runner *StudioDAGBatchRunner) onlyReads(requestContext context.Context, sessionID domain.SessionID) bool {
	grant, readError := runner.Orchestrator.Store.GetHarnessGrant(requestContext, sessionID)
	return readError == nil && IsReadOnlyAuditScope(grant.Scope)
}

// isBeingReviewed reports whether a check of the session is running at this moment.
func (runner *StudioDAGBatchRunner) isBeingReviewed(requestContext context.Context, sessionID domain.SessionID) bool {
	snapshot, readError := runner.Orchestrator.Store.GetHarnessReviewSnapshot(requestContext, sessionID)
	return readError == nil && snapshot.State.ActiveRunID != ""
}
