package daemon

import (
	"context"
	"fmt"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// keptLockPause is the rest between two looks at a folder whose last worker could not be stopped.
const keptLockPause = 500 * time.Millisecond

// keptLockIn returns the lock of a worker that could not be stopped and may still write in the folder, nil when there is none.
// A session that may only read does not count: it cannot change what the next task finds.
func (turns harnessFirstTurns) keptLockIn(requestContext context.Context, folder string) (*sqlitestore.KeptHarnessLock, error) {
	everywhere, readError := turns.store.KeptHarnessLocks(requestContext)
	if readError != nil {
		return nil, readError
	}
	for index := range everywhere {
		lock := everywhere[index]
		if !harnessloop.IsReadOnlyAuditScope(lock.Scope) && workplace.SameFolder(lock.Folder, folder) {
			return &lock, nil
		}
	}
	return nil, nil
}

// waitForStoppedWorkers waits until no such worker is left in the folder. onWait hears whose worker it is and why it goes on, so
// that the card of the waiting task tells the Owner what to do. The waiting ends without any action of the Owner when the
// other task is started again and its worker stops, and it ends with requestContext.
func (turns harnessFirstTurns) waitForStoppedWorkers(requestContext context.Context, folder string, onWait func(writerName string)) error {
	lastTold := ""
	for {
		kept, readError := turns.keptLockIn(requestContext, folder)
		if readError != nil || kept == nil {
			return readError
		}
		reason := keptLockText(*kept)
		if reason != lastTold {
			onWait(reason)
			lastTold = reason
		}
		select {
		case <-requestContext.Done():
			return requestContext.Err()
		case <-time.After(keptLockPause):
		}
	}
}

// keptLockText names the worker a task waits for. The card puts it into the sentence "Waiting for ... to finish in the project
// folder".
func keptLockText(lock sqlitestore.KeptHarnessLock) string {
	if lock.WhyNotStopped == "" {
		return fmt.Sprintf("%s (its worker from before the restart is being checked)", lock.TaskName)
	}
	return fmt.Sprintf("%s (its worker could not be stopped: %s)", lock.TaskName, lock.WhyNotStopped)
}
