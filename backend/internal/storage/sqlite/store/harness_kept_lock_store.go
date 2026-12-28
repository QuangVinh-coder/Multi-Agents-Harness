package store

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// A run lock (active_run_id) normally ends with its run. It outlives the run in one case: the worker of the run could not be
// stopped and may still write in its folder. Such a kept lock carries a mark in front of the stage that is stored in
// active_stage, for example "STOP_UNCONFIRMED:FIX". The mark is stored, so it survives a restart of the app.
//
// Readers in Go never see the mark in ActiveStage: scanReviewState takes it off and sets StopNotConfirmed instead.
//
// WARNING: SQL that reads active_stage by itself gets the mark as well and has to call splitStoredStage. Without that, a kept
// lock looks like a stage nobody knows.
const (
	// stopUnconfirmedMark: somebody tried to stop the worker and got no proof that it ended. The Owner can read why.
	stopUnconfirmedMark = "STOP_UNCONFIRMED:"
	// stopUncheckedMark: the lock is older than the running app, and the check at startup has not looked at it yet.
	stopUncheckedMark = "STOP_UNCHECKED:"

	// StopReasonSeparator stands in needs_you_reason between why the run ended and why its worker could not be stopped.
	// Another try replaces only the second part, so the worker's question stays readable.
	StopReasonSeparator = " | The worker could not be stopped: "

	unknownStopReason = "nothing proves that it has ended"
	// blockedByWorkerStatus is the status of a task whose worker reported that it cannot go on.
	blockedByWorkerStatus = "BLOCKED_WITH_EVIDENCE"
	// workerStoppedReason stands on the card after a kept lock was given free when nothing else is left to say.
	workerStoppedReason = "The last worker of this task has ended now. Start the task again"
)

// ErrHarnessStopNotConfirmed refuses to give a folder free while the last worker in it may still be alive.
var ErrHarnessStopNotConfirmed = errors.New("the worker of this run has not been confirmed as stopped")

// KeptHarnessLock is a lock whose worker could not be stopped, with what the screen needs to name it.
type KeptHarnessLock struct {
	State HarnessReviewState
	// Folder is where the worker works.
	Folder string
	// TaskName is what the Owner calls the task, or the session's ID when it has no name.
	TaskName string
	// Scope is the scope of the session's Grant, empty without one. It says whether the worker may write at all.
	Scope string
	// WhyNotStopped is empty while the check at startup has not looked at the lock yet.
	WhyNotStopped string
}

// splitStoredStage takes the mark of a kept lock off a stage as it is stored. stopWasTried is true when somebody has tried to
// stop the worker already; the reason of the state then says what went wrong.
func splitStoredStage(storedStage string) (stage string, stopNotConfirmed, stopWasTried bool) {
	unconfirmedStage, isUnconfirmed := strings.CutPrefix(storedStage, stopUnconfirmedMark)
	if isUnconfirmed {
		return unconfirmedStage, true, true
	}
	uncheckedStage, isUnchecked := strings.CutPrefix(storedStage, stopUncheckedMark)
	if isUnchecked {
		return uncheckedStage, true, false
	}
	return storedStage, false, false
}

// splitStopReason separates why the run ended from why its worker could not be stopped. Without a separator the whole text is
// about the worker: the run had no reason of its own to show.
func splitStopReason(needsYouReason string) (whyRunEnded, whyNotStopped string) {
	whyRunEnded, whyNotStopped, separated := strings.Cut(needsYouReason, StopReasonSeparator)
	if !separated {
		return "", needsYouReason
	}
	return whyRunEnded, whyNotStopped
}

func joinStopReason(whyRunEnded, whyNotStopped string) string {
	if whyRunEnded == "" {
		return whyNotStopped
	}
	return whyRunEnded + StopReasonSeparator + whyNotStopped
}

// reasonsOf returns both reasons of a locked or free review state. Only a lock whose worker was not stopped has the second one.
func reasonsOf(state HarnessReviewState) (whyRunEnded, whyNotStopped string) {
	if !state.stopWasTried {
		return state.NeedsYouReason, ""
	}
	return splitStopReason(state.NeedsYouReason)
}

// WhyWorkerNotStopped says why the worker of a kept lock could not be stopped. It is empty for every other state, and while the
// check at startup has not looked at the lock yet.
func (state HarnessReviewState) WhyWorkerNotStopped() string {
	_, whyNotStopped := reasonsOf(state)
	return whyNotStopped
}

// RunAtWork is the ID of the run that works in the session at this moment. It is empty when only the lock of a run is left whose
// worker could not be stopped: that run is over.
//
// WARNING: tell the app this one and not ActiveRunID. As long as a run is at work the app says "Đang chạy Harness…" and locks the
// button that starts the task again, and that button is how the Owner frees the folder.
func (state HarnessReviewState) RunAtWork() string {
	if state.StopNotConfirmed {
		return ""
	}
	return state.ActiveRunID
}

// withStopReason is the text to store when somebody writes a new reason on a lock. The part about the worker stays, because
// the folder stays closed for that reason.
func withStopReason(state HarnessReviewState, newReason string) string {
	whyNotStopped := state.WhyWorkerNotStopped()
	if whyNotStopped == "" {
		return newReason
	}
	return joinStopReason(newReason, whyNotStopped)
}

// KeepHarnessRunLock keeps the run lock of a session because its worker could not be stopped, and stores why. A lock that was
// already free is taken again under runID, because a worker that may still write needs the folder for itself. Counters, rounds,
// and the runtime handles stay as they are: the next try to stop the worker needs those handles.
//
// The status becomes NEEDS_YOU when the task card would not show the reason otherwise: the card would say that work goes on, or
// that a file was changed. The Owner has to act now.
//
// When the lock is kept for the same reason already, nothing is written at all. A button that is pressed again and fails in
// the same way must leave no trace in the stored state.
//
// It refuses with ErrHarnessRunBusy when another run holds the lock.
func (s *Store) KeepHarnessRunLock(requestContext context.Context, sessionID domain.SessionID, runID, whyNotStopped string) (HarnessReviewState, error) {
	session, run := strings.TrimSpace(string(sessionID)), strings.TrimSpace(runID)
	if session == "" || run == "" {
		return HarnessReviewState{}, errors.New("sessionId and runId are required")
	}
	whyNotStopped = strings.TrimSpace(whyNotStopped)
	if whyNotStopped == "" {
		whyNotStopped = unknownStopReason
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	transaction, beginError := s.writeDB.BeginTx(requestContext, nil)
	if beginError != nil {
		return HarnessReviewState{}, errors.Errorf("keep the run lock of %s: %w", session, beginError)
	}
	defer func() { _ = transaction.Rollback() }()
	_, insertError := transaction.ExecContext(requestContext, `INSERT OR IGNORE INTO harness_review_states (session_id, active_stage, updated_at) VALUES (?, ?, ?)`,
		session, HarnessStageIdle, now)
	if insertError != nil {
		return HarnessReviewState{}, errors.Errorf("keep the run lock of %s: %w", session, insertError)
	}
	state, readError := loadReviewStateOrErrTx(requestContext, transaction, session)
	if readError != nil {
		return HarnessReviewState{}, readError
	}
	if state.ActiveRunID != "" && state.ActiveRunID != run {
		return HarnessReviewState{}, ErrHarnessRunBusy
	}
	if state.stopWasTried && state.WhyWorkerNotStopped() == whyNotStopped {
		return state, nil
	}
	writeError := writeKeptLock(requestContext, transaction, state, run, whyNotStopped, now)
	if writeError != nil {
		return HarnessReviewState{}, writeError
	}
	kept, readAgainError := loadReviewStateOrErrTx(requestContext, transaction, session)
	if readAgainError != nil {
		return HarnessReviewState{}, readAgainError
	}
	_, noteError := insertHarnessChangeLogTx(requestContext, transaction, session, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(kept), now)
	if noteError != nil {
		return HarnessReviewState{}, noteError
	}
	commitError := transaction.Commit()
	if commitError != nil {
		return HarnessReviewState{}, errors.Errorf("keep the run lock of %s: %w", session, commitError)
	}
	return kept, nil
}

// writeKeptLock stores the mark of a kept lock and why its worker could not be stopped.
func writeKeptLock(requestContext context.Context, transaction *sql.Tx, state HarnessReviewState, runID, whyNotStopped string, now time.Time) error {
	whyRunEnded, _ := reasonsOf(state)
	if whyRunEnded == "" && state.ReviewStatus == blockedByWorkerStatus {
		report, readError := workersReport(requestContext, transaction, state.SessionID)
		if readError != nil {
			return readError
		}
		whyRunEnded = report
	}
	status := state.ReviewStatus
	if !cardShowsReason(state) {
		status = HarnessReviewStatusNeedsYou
	}
	_, writeError := transaction.ExecContext(requestContext, `
		UPDATE harness_review_states
		SET active_run_id = ?, active_stage = ?, review_status = ?, needs_you_reason = ?, updated_at = ?
		WHERE session_id = ?`,
		runID, stopUnconfirmedMark+state.ActiveStage, status, joinStopReason(whyRunEnded, whyNotStopped), now, string(state.SessionID))
	if writeError != nil {
		return errors.Errorf("keep the run lock of %s: %w", state.SessionID, writeError)
	}
	return nil
}

// workersReport reads what a worker said when it reported that it cannot go on.
//
// The card shows that report as long as needs_you_reason is empty. A kept lock fills that field, so it has to take the report
// along: the worker's own words must not disappear behind the reason of the lock.
func workersReport(requestContext context.Context, transaction *sql.Tx, sessionID domain.SessionID) (string, error) {
	var report string
	readError := transaction.QueryRowContext(requestContext, `
		SELECT COALESCE(summary, '') FROM harness_review_rounds
		WHERE session_id = ? ORDER BY rowid DESC LIMIT 1`, string(sessionID)).Scan(&report)
	if readError != nil && !errors.Is(readError, sql.ErrNoRows) {
		return "", errors.Errorf("read the report of the worker of %s: %w", sessionID, readError)
	}
	return strings.TrimSpace(report), nil
}

// cardShowsReason reports whether the task card of the app shows needs_you_reason for the state as it is.
func cardShowsReason(state HarnessReviewState) bool {
	switch state.ReviewStatus {
	case HarnessReviewStatusNeedsYou, blockedByWorkerStatus, "QUARANTINED":
		return true
	case HarnessReviewStatusCTOArbitration, HarnessReviewStatusQAFail, HarnessReviewStatusRedTeamFail:
		return state.ActiveStage == HarnessStageIdle // in any other stage the card shows the stage
	}
	return false
}

// markNeedsYouUnderKeptLock writes a new reason for the Owner on a session whose lock is kept, and leaves the lock alone. It
// reports false, and has written nothing, for every other session.
//
// WARNING: marking a session as NEEDS_YOU normally frees its lock. For a kept lock that would let the next task into a folder
// in which the last worker may still write.
func markNeedsYouUnderKeptLock(requestContext context.Context, transaction *sql.Tx, sessionID, reason, violatingFilesJSON string, now time.Time) (bool, error) {
	state, found, readError := loadReviewStateTx(requestContext, transaction, sessionID)
	if readError != nil {
		return false, errors.Errorf("read the review state of %s: %w", sessionID, readError)
	}
	if !found || !state.StopNotConfirmed {
		return false, nil
	}
	_, writeError := transaction.ExecContext(requestContext, `
		UPDATE harness_review_states
		SET review_status = ?, needs_you_reason = ?, violating_files_json = ?, updated_at = ?
		WHERE session_id = ?`, HarnessReviewStatusNeedsYou, withStopReason(state, reason), violatingFilesJSON, now, sessionID)
	if writeError != nil {
		return false, errors.Errorf("write the reason for the Owner on %s: %w", sessionID, writeError)
	}
	return true, nil
}

// ReleaseStoppedHarnessRun gives a kept lock free and takes the part about the worker out of the reason. What the run itself
// had to say, for example the worker's question, stays on the card.
//
// WARNING: call it only right after the worker was confirmed as stopped. Nobody asks again after this: the next task starts to
// write in the folder at once.
func (s *Store) ReleaseStoppedHarnessRun(requestContext context.Context, sessionID domain.SessionID, runID string) (HarnessReviewState, error) {
	return s.releaseHarnessRunLock(requestContext, sessionID, runID, "", true)
}

// reviewAfterStop is the status and the reason that remain when a lock is given free.
func reviewAfterStop(state HarnessReviewState) (reviewStatus, needsYouReason string) {
	whyRunEnded, whyNotStopped := reasonsOf(state)
	if whyNotStopped == "" || whyRunEnded != "" || state.ReviewStatus != HarnessReviewStatusNeedsYou {
		return state.ReviewStatus, whyRunEnded
	}
	// The Owner was only needed because the worker went on. See writeKeptLock, which changed the status.
	if state.StaleReason != "" {
		return HarnessReviewStatusStale, ""
	}
	if state.ActiveStage != HarnessStageIdle {
		return reviewStatusForStage(state.ActiveStage), ""
	}
	return HarnessReviewStatusNeedsYou, workerStoppedReason
}

// MarkUncheckedHarnessRuns marks every lock that an earlier life of the app has left. Until the check at startup has looked at
// it, nobody knows whether its worker still runs, so it counts as a kept lock: new tasks wait for it.
//
// WARNING: call it once, before the app accepts its first request. A lock taken later belongs to a run that is at work.
func (s *Store) MarkUncheckedHarnessRuns(requestContext context.Context) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, writeError := s.writeDB.ExecContext(requestContext, `
		UPDATE harness_review_states
		SET active_stage = ? || active_stage
		WHERE active_run_id != '' AND active_stage NOT LIKE ? AND active_stage NOT LIKE ?`,
		stopUncheckedMark, stopUnconfirmedMark+"%", stopUncheckedMark+"%")
	if writeError != nil {
		return errors.Errorf("mark the run locks of the last start: %w", writeError)
	}
	return nil
}

// KeptHarnessLocks lists the locks whose workers could not be stopped, in all folders.
func (s *Store) KeptHarnessLocks(requestContext context.Context) ([]KeptHarnessLock, error) {
	active, listError := s.SnapshotActiveHarnessRuns(requestContext)
	if listError != nil {
		return nil, listError
	}
	var kept []KeptHarnessLock
	for _, state := range active {
		if !state.StopNotConfirmed {
			continue
		}
		lock := KeptHarnessLock{State: state, TaskName: string(state.SessionID)}
		lock.WhyNotStopped = state.WhyWorkerNotStopped()
		readError := s.readDB.QueryRowContext(requestContext, `
			SELECT COALESCE(s.workspace_path, ''), COALESCE(NULLIF(TRIM(s.display_name), ''), s.id), COALESCE(g.scope, '')
			FROM sessions s
			LEFT JOIN harness_session_grants g ON g.session_id = s.id
			WHERE s.id = ?`, string(state.SessionID)).Scan(&lock.Folder, &lock.TaskName, &lock.Scope)
		if readError != nil && !errors.Is(readError, sql.ErrNoRows) {
			return nil, errors.Errorf("read the folder of the kept lock of %s: %w", state.SessionID, readError)
		}
		kept = append(kept, lock)
	}
	return kept, nil
}
