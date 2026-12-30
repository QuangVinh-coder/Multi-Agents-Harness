package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// folderTurnTestLimit ends a test that stands still. Nothing in these tests takes that long.
const folderTurnTestLimit = 20 * time.Second

func writerNamed(name string) FolderWriter {
	return FolderWriter{SessionID: domain.SessionID("shop-" + name), Name: name}
}

func mustTake(test *testing.T, snapshots *TaskSnapshots, folder, name string) *FolderTurn {
	test.Helper()
	turn, free, folderError := snapshots.TryFolder(folder, writerNamed(name))
	if folderError != nil || !free {
		test.Fatalf("%s does not get the free folder: free %v, %v", name, free, folderError)
	}
	return turn
}

func waitingNames(snapshots *TaskSnapshots, folder string) []string {
	_, waiting := snapshots.FolderWriters(folder)
	names := []string{}
	for _, writer := range waiting {
		names = append(names, writer.Name)
	}
	return names
}

func waitUntilQueued(test *testing.T, snapshots *TaskSnapshots, folder string, names ...string) {
	test.Helper()
	deadline := time.Now().Add(folderTurnTestLimit)
	for !slices.Equal(waitingNames(snapshots, folder), names) {
		if time.Now().After(deadline) {
			test.Fatalf("the queue is %v, want %v", waitingNames(snapshots, folder), names)
		}
		time.Sleep(time.Millisecond)
	}
}

// Many writers of every kind want one folder at the same moment. "insideNow" and "order" are plain variables on purpose: only
// the folder turn protects them, so the race detector reports it as soon as two writers are inside together.
func TestFolderTurn_OnlyOneWriterIsInside(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	const writers = 24
	const turnsOfEachWriter = 20
	insideNow := 0
	order := []string{}
	var allDone sync.WaitGroup
	testContext, cancel := context.WithTimeout(context.Background(), folderTurnTestLimit)
	defer cancel()
	for writerNumber := range writers {
		allDone.Add(1)
		go func() {
			defer allDone.Done()
			name := fmt.Sprintf("writer-%d", writerNumber)
			for range turnsOfEachWriter {
				turn, enterError := snapshots.EnterFolder(testContext, folder, writerNamed(name), func(FolderWriter) {})
				if enterError != nil {
					test.Errorf("%s: %v", name, enterError)
					return
				}
				insideNow++
				if insideNow != 1 {
					test.Errorf("%d writers are inside", insideNow)
				}
				order = append(order, name)
				turn.workedBy(writerNamed(name + ", next task"))
				insideNow--
				turn.Release()
				turn.Release() // a second end must not send the next writer out
			}
		}()
	}
	allDone.Wait()
	if len(order) != writers*turnsOfEachWriter {
		test.Errorf("%d turns were taken, want %d", len(order), writers*turnsOfEachWriter)
	}
	if working, waiting := snapshots.FolderWriters(folder); working != nil || len(waiting) != 0 {
		test.Errorf("after everybody left, %v works and %v wait", working, waiting)
	}
}

func TestFolderTurn_TheOneWhoCameFirstIsNext(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	first := mustTake(test, snapshots, folder, "first")
	entered := make(chan string, 3)
	turns := make(chan *FolderTurn, 3)
	names := []string{"second", "third", "fourth"}
	for index, name := range names {
		go func() {
			turn, enterError := snapshots.EnterFolder(context.Background(), folder, writerNamed(name), nil)
			if enterError != nil {
				test.Errorf("%s: %v", name, enterError)
			}
			entered <- name
			turns <- turn
		}()
		waitUntilQueued(test, snapshots, folder, names[:index+1]...)
	}
	if _, free, _ := snapshots.TryFolder(folder, writerNamed("late")); free {
		test.Fatal("somebody who came late overtook the queue")
	}
	leaving := first
	for _, want := range names {
		leaving.Release()
		if name := <-entered; name != want {
			test.Fatalf("%s came next, want %s", name, want)
		}
		leaving = <-turns
	}
	leaving.Release()
}

func TestFolderTurn_AWaiterHearsWhoWorks(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	first := mustTake(test, snapshots, folder, "first")
	heard := make(chan string, 10)
	entered := make(chan *FolderTurn, 1)
	go func() {
		turn, _ := snapshots.EnterFolder(context.Background(), folder, writerNamed("second"), func(writer FolderWriter) { heard <- writer.Name })
		entered <- turn
	}()
	if name := <-heard; name != "first" {
		test.Errorf("the waiter hears %q", name)
	}
	first.workedBy(writerNamed("first, second task")) // a run goes on with its next task
	if name := <-heard; name != "first, second task" {
		test.Errorf("after a change the waiter hears %q", name)
	}
	first.Release()
	(<-entered).Release()
}

func TestFolderTurn_AWaiterThatGivesUpBlocksNobody(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	first := mustTake(test, snapshots, folder, "first")
	closedContext, closeTask := context.WithCancel(context.Background())
	gaveUp := make(chan error, 1)
	go func() {
		_, enterError := snapshots.EnterFolder(closedContext, folder, writerNamed("closed"), nil)
		gaveUp <- enterError
	}()
	waitUntilQueued(test, snapshots, folder, "closed")
	third := make(chan *FolderTurn, 1)
	go func() {
		turn, _ := snapshots.EnterFolder(context.Background(), folder, writerNamed("third"), nil)
		third <- turn
	}()
	waitUntilQueued(test, snapshots, folder, "closed", "third")
	closeTask()
	if enterError := <-gaveUp; !errors.Is(enterError, context.Canceled) {
		test.Errorf("the closed task got %v", enterError)
	}
	waitUntilQueued(test, snapshots, folder, "third")
	first.Release()
	(<-third).Release()
	mustTake(test, snapshots, folder, "last").Release()
}

// The folder may be given to a task in the very moment in which that task is closed. It must not be lost then.
func TestFolderTurn_GivingUpInTheMomentOfTheTurnReturnsTheFolder(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	const attempts = 200
	for range attempts {
		first := mustTake(test, snapshots, folder, "first")
		closedContext, closeTask := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			defer close(finished)
			turn, enterError := snapshots.EnterFolder(closedContext, folder, writerNamed("second"), nil)
			if enterError == nil {
				turn.Release()
			}
		}()
		waitUntilQueued(test, snapshots, folder, "second")
		go first.Release()
		closeTask()
		<-finished
		deadline := time.Now().Add(folderTurnTestLimit)
		for {
			working, _ := snapshots.FolderWriters(folder)
			if working == nil {
				break
			}
			if time.Now().After(deadline) {
				test.Fatalf("the folder stays with %q for ever", working.Name)
			}
			time.Sleep(time.Millisecond)
		}
	}
}

// A worker may ask for a review of itself and wait for the answer in the same turn. The review works in that turn.
func TestFolderTurn_AReviewJoinsTheTurnOfItsWorkerOnly(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	worker := mustTake(test, snapshots, folder, "worker")
	canonical, folderError := canonicalFolder(folder)
	if folderError != nil {
		test.Fatal(folderError)
	}
	if _, joined := snapshots.joinFolderTurn(canonical, writerNamed("other").SessionID); joined {
		test.Fatal("the review of another task joined the turn")
	}
	review, joined := snapshots.joinFolderTurn(canonical, writerNamed("worker").SessionID)
	if !joined {
		test.Fatal("the review of the worker did not join its turn")
	}
	worker.Release()
	if _, free, _ := snapshots.TryFolder(folder, writerNamed("next")); free {
		test.Fatal("the next task came in while the review still reads the folder")
	}
	review.Release()
	mustTake(test, snapshots, folder, "next").Release()
}

func TestFolderTurn_OneFolderHasOneLockHoweverItIsWritten(test *testing.T) {
	snapshots, folder := OpenTaskSnapshots(test.TempDir()), filepath.Join(test.TempDir(), "Shop")
	if createError := os.MkdirAll(filepath.Join(folder, "src"), 0o755); createError != nil {
		test.Fatal(createError)
	}
	neighbour := folder + "2"
	if createError := os.Mkdir(neighbour, 0o755); createError != nil {
		test.Fatal(createError)
	}
	turn := mustTake(test, snapshots, folder, "first")
	spellings := []string{folder + string(filepath.Separator), filepath.Join(folder, "src") + string(filepath.Separator) + "..", " " + folder}
	if runtime.GOOS == "windows" {
		spellings = append(spellings, strings.ToUpper(folder), strings.ToLower(folder), filepath.ToSlash(folder))
	}
	for _, spelling := range spellings {
		if _, free, _ := snapshots.TryFolder(spelling, writerNamed("second")); free {
			test.Errorf("%q has a lock of its own", spelling)
		}
	}
	mustTake(test, snapshots, neighbour, "neighbour").Release()
	turn.Release()
}

func TestFolderTurn_AFolderThatIsGoneIsRefused(test *testing.T) {
	snapshots := OpenTaskSnapshots(test.TempDir())
	for _, folder := range []string{"", filepath.Join(test.TempDir(), "gone")} {
		if _, enterError := snapshots.EnterFolder(context.Background(), folder, writerNamed("first"), nil); !errors.Is(enterError, ErrWorktreeMissing) {
			test.Errorf("%q: got %v", folder, enterError)
		}
	}
}
