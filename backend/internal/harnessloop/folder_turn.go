package harnessloop

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// folderTurnPoll is how often a waiting task looks whether it was stopped or whether somebody else works in the folder now.
const folderTurnPoll = 100 * time.Millisecond

// FolderWriter names who writes in a folder or waits to write there. The Owner reads the name on the board card and on the
// orchestrator's screen.
type FolderWriter struct {
	// SessionID is the worker. It is empty while a run holds the folder without a worker, for example while it plans.
	SessionID domain.SessionID
	// BatchID is set when the folder belongs to a run.
	BatchID string
	Name    string
}

// folderQueue decides who writes in one folder: one writer, and behind it the others in the order in which they came.
// TaskSnapshots.mu guards all fields.
//
// WARNING: this is the only lock of a folder. A run, a review, an undo, a Restore, and the first turn of a new task all use
// it. A second lock beside it would let two of them write at the same time, and an undo removes every file that appeared
// while its task worked, also the files of the other one.
type folderQueue struct {
	held   bool
	writer FolderWriter
	// holds counts the writer itself and every review that joined its turn. The folder is free when all of them are gone.
	holds   int
	waiting []*folderWaiter
}

type folderWaiter struct {
	writer FolderWriter
	// granted is closed when the folder belongs to this waiter.
	granted chan struct{}
}

// FolderTurn is the right to write in one folder. It ends with Release.
type FolderTurn struct {
	snapshots *TaskSnapshots
	folder    string
	release   sync.Once
}

// Release gives the folder to the next one who waits. Calling it again does nothing.
func (turn *FolderTurn) Release() {
	if turn == nil {
		return
	}
	turn.release.Do(func() { turn.snapshots.releaseFolder(turn.folder) })
}

// workedBy changes the name that the others see. A run holds its folder from beginning to end, and its workers come one
// after another.
func (turn *FolderTurn) workedBy(writer FolderWriter) {
	turn.snapshots.mu.Lock()
	defer turn.snapshots.mu.Unlock()
	turn.snapshots.queueOf(turn.folder).writer = writer
}

// queueOf finds the queue of a folder. The caller holds TaskSnapshots.mu.
func (snapshots *TaskSnapshots) queueOf(folder string) *folderQueue {
	key := foldName(folder)
	if snapshots.folderQueues == nil {
		snapshots.folderQueues = map[string]*folderQueue{}
	}
	if snapshots.folderQueues[key] == nil {
		snapshots.folderQueues[key] = &folderQueue{}
	}
	return snapshots.folderQueues[key]
}

// tryFolderTurn takes the folder when nobody writes there and nobody waits.
func (snapshots *TaskSnapshots) tryFolderTurn(folder string, writer FolderWriter) (*FolderTurn, bool) {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	if queue.held {
		return nil, false
	}
	queue.held, queue.writer, queue.holds = true, writer, 1
	return &FolderTurn{snapshots: snapshots, folder: folder}, true
}

// joinFolderTurn lets a review into the turn of the very worker it checks. The worker may be the one who asks for the review
// and waits for the answer: if the review waited for the end of that turn, both would wait for ever.
func (snapshots *TaskSnapshots) joinFolderTurn(folder string, sessionID domain.SessionID) (*FolderTurn, bool) {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	if !queue.held || sessionID == "" || queue.writer.SessionID != sessionID {
		return nil, false
	}
	queue.holds++
	return &FolderTurn{snapshots: snapshots, folder: folder}, true
}

// releaseFolder ends one hold. When it was the last one, the folder goes straight to the first in the queue, so that nobody
// who comes later can overtake.
func (snapshots *TaskSnapshots) releaseFolder(folder string) {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	queue.holds--
	if queue.holds > 0 {
		return
	}
	if len(queue.waiting) == 0 {
		queue.held, queue.writer = false, FolderWriter{}
		return
	}
	next := queue.waiting[0]
	queue.waiting = queue.waiting[1:]
	queue.writer, queue.holds = next.writer, 1
	close(next.granted)
}

// leaveQueue takes a waiter out of the queue. It reports false when the folder was given to the waiter in the same moment;
// then the waiter has to release it.
func (snapshots *TaskSnapshots) leaveQueue(folder string, waiter *folderWaiter) bool {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	for index, other := range queue.waiting {
		if other == waiter {
			queue.waiting = append(queue.waiting[:index:index], queue.waiting[index+1:]...)
			return true
		}
	}
	return false
}

// folderWait says how a caller waits for a folder. Every field may be left empty.
type folderWait struct {
	// shouldStop asks whether the Owner stopped what is waiting. After stopWait more the waiting ends with ErrCutoffReached.
	shouldStop func() bool
	stopWait   time.Duration
	// onWait hears who writes in the folder now: at once when the caller has to wait, and again whenever that changes.
	onWait func(writer FolderWriter)
}

// waitForFolderTurn takes the folder, or waits in the queue until everybody who came earlier has left.
//
// WARNING: never call it inside a SQLite transaction or with a store lock held. The waiting can take as long as another
// worker works.
func (snapshots *TaskSnapshots) waitForFolderTurn(requestContext context.Context, folder string, writer FolderWriter, wait folderWait) (*FolderTurn, error) {
	if turn, free := snapshots.tryFolderTurn(folder, writer); free {
		return turn, nil
	}
	waiter := &folderWaiter{writer: writer, granted: make(chan struct{})}
	if turn, free := snapshots.enqueue(folder, waiter); free {
		return turn, nil
	}
	giveUp := func(reason error) (*FolderTurn, error) {
		if !snapshots.leaveQueue(folder, waiter) {
			snapshots.releaseFolder(folder)
		}
		return nil, reason
	}
	ticker := time.NewTicker(folderTurnPoll)
	defer ticker.Stop()
	var stoppedAt time.Time
	var lastTold *FolderWriter
	for {
		current := snapshots.writerIn(folder)
		if wait.onWait != nil && current != nil && (lastTold == nil || *lastTold != *current) {
			wait.onWait(*current)
			lastTold = current
		}
		if stoppedAt.IsZero() && wait.shouldStop != nil && wait.shouldStop() {
			stoppedAt = time.Now()
		}
		if !stoppedAt.IsZero() && time.Since(stoppedAt) >= wait.stopWait {
			return giveUp(ErrCutoffReached)
		}
		select {
		case <-waiter.granted:
			return &FolderTurn{snapshots: snapshots, folder: folder}, nil
		case <-requestContext.Done():
			return giveUp(requestContext.Err())
		case <-ticker.C:
		}
	}
}

// enqueue puts the waiter behind the others. It takes the folder instead when it became free since the caller looked.
func (snapshots *TaskSnapshots) enqueue(folder string, waiter *folderWaiter) (*FolderTurn, bool) {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	if queue.held {
		queue.waiting = append(queue.waiting, waiter)
		return nil, false
	}
	queue.held, queue.writer, queue.holds = true, waiter.writer, 1
	return &FolderTurn{snapshots: snapshots, folder: folder}, true
}

func (snapshots *TaskSnapshots) writerIn(folder string) *FolderWriter {
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	if !queue.held {
		return nil
	}
	writer := queue.writer
	return &writer
}

// tryLockFolder takes the folder for a short piece of work of the Harness itself, such as an undo that the Owner asked for.
func (snapshots *TaskSnapshots) tryLockFolder(folder string) (func(), bool) {
	turn, free := snapshots.tryFolderTurn(folder, FolderWriter{Name: "Harness"})
	if !free {
		return nil, false
	}
	return turn.Release, true
}

// TryFolder takes the folder for a writer when it is free.
func (snapshots *TaskSnapshots) TryFolder(root string, writer FolderWriter) (*FolderTurn, bool, error) {
	folder, folderError := canonicalFolder(root)
	if folderError != nil {
		return nil, false, folderError
	}
	turn, free := snapshots.tryFolderTurn(folder, writer)
	return turn, free, nil
}

// EnterFolder waits until the writer may work in the folder. onWait hears for whom it waits, and again when that changes.
func (snapshots *TaskSnapshots) EnterFolder(requestContext context.Context, root string, writer FolderWriter, onWait func(FolderWriter)) (*FolderTurn, error) {
	folder, folderError := canonicalFolder(root)
	if folderError != nil {
		return nil, folderError
	}
	return snapshots.waitForFolderTurn(requestContext, folder, writer, folderWait{onWait: onWait})
}

// FolderWriters tells the screen who writes in the folder now, nil when nobody does, and who waits, the next one first.
func (snapshots *TaskSnapshots) FolderWriters(root string) (*FolderWriter, []FolderWriter) {
	folder, folderError := canonicalFolder(root)
	if folderError != nil {
		return nil, nil
	}
	working := snapshots.writerIn(folder)
	snapshots.mu.Lock()
	defer snapshots.mu.Unlock()
	queue := snapshots.queueOf(folder)
	waiting := make([]FolderWriter, 0, len(queue.waiting))
	for _, waiter := range queue.waiting {
		waiting = append(waiting, waiter.writer)
	}
	return working, waiting
}

// runName is how a run is called on the cards of the tasks that wait for it.
func runName(preset, brief string) string {
	const longestBrief = 60
	title, _, _ := strings.Cut(strings.TrimSpace(brief), "\n")
	letters := []rune(title)
	if len(letters) > longestBrief {
		title = string(letters[:longestBrief]) + "..."
	}
	if title == "" {
		return "run " + preset
	}
	return "run " + preset + ": " + title
}
