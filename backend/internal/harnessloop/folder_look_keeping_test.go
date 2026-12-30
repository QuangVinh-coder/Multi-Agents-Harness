package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// What the comparison of names, sizes, and times cannot see is found by the complete look, which comes every ten minutes.
func TestFolderLook_TheCompleteLookFindsTheRest(test *testing.T) {
	behindLink := filepath.Join(test.TempDir(), "Assets")
	writeInFolder(test, behindLink, "wood.txt", "wood\n")
	part := newLookRepository(test, filepath.Join(test.TempDir(), "Part"))
	repository := newLookRepository(test, filepath.Join(test.TempDir(), "Shop"))
	runGit(test, repository, "-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part")
	runGit(test, repository, "commit", "-q", "-m", "with a part")
	makeFolderLink(test, behindLink, filepath.Join(repository, "assets"))
	shop := lookAtShop(test, repository)
	seen := shop.requireRight(test, "at first")

	for name, change := range map[string]func(){
		"a new file behind a link": func() { writeInFolder(test, behindLink, "stone.txt", "stone\n") },
		"a commit in a submodule": func() {
			writeInFolder(test, repository, "part/index.js", "changed\n")
			runGit(test, filepath.Join(repository, "part"), "-c", "user.name=Shop", "-c", "user.email=shop@example.test", "commit", "-q", "-am", "change")
		},
	} {
		change()
		wanted, captureError := captureWorktreeSnapshotWithOptions(context.Background(), shop.watched.folder, nil)
		if captureError != nil {
			test.Fatal(captureError)
		}
		if wanted.Revision == seen.Revision {
			test.Logf("Git does not count %s on this system", name)
			continue
		}
		if early := shop.look(test); early != seen {
			test.Errorf("%s was seen without a complete look; then this test and the comment of folderNotes are outdated", name)
		}
		shop.clock = shop.clock.Add(completeLookEvery - time.Second)
		if early := shop.look(test); early != seen {
			test.Errorf("%s was seen before the complete look was due", name)
		}
		shop.clock = shop.clock.Add(time.Second)
		seen = shop.requireRight(test, "after "+name+" and ten minutes")
		shop.requireNothingRead(test, "after the complete look")
	}
}

// The files of the user behind a link that was made to point somewhere else are other files, although their names stay.
func TestFolderLook_ALinkPointsSomewhereElse(test *testing.T) {
	first, second := filepath.Join(test.TempDir(), "One"), filepath.Join(test.TempDir(), "Two")
	writeInFolder(test, first, "wood.txt", "aaaa\n")
	writeInFolder(test, second, "wood.txt", "bbbb\n")
	moment := time.Now().Add(-time.Hour)
	for _, folder := range []string{first, second} {
		if timeError := os.Chtimes(filepath.Join(folder, "wood.txt"), moment, moment); timeError != nil {
			test.Fatal(timeError)
		}
	}
	shop := newLookedAtShop(test)
	makeFolderLink(test, first, shop.path("assets"))
	shop.requireRight(test, "at first")
	if removeError := os.Remove(shop.path("assets")); removeError != nil {
		test.Fatal(removeError)
	}
	makeFolderLink(test, second, shop.path("assets"))
	shop.requireRight(test, "after the link was changed")
	shop.requireNothingRead(test, "after that look")
}

func stagingAreasIn(test *testing.T, directory string) []string {
	test.Helper()
	items, listError := os.ReadDir(directory)
	if listError != nil && !os.IsNotExist(listError) {
		test.Fatal(listError)
	}
	names := make([]string, 0, len(items))
	for _, item := range items {
		names = append(names, item.Name())
	}
	return names
}

// A Git process that was cut off, or that still runs, leaves its lock file behind. The next look must not fail on it. The file
// stays open here, so that Windows does not let anybody delete it; the clean-up gets it later.
func TestFolderLook_ALeftLockFileBlocksNothing(test *testing.T) {
	shop := newLookedAtShop(test)
	shop.requireRight(test, "at first")
	lockFile, createError := os.Create(shop.watched.known.index.file() + ".lock")
	if createError != nil {
		test.Fatal(createError)
	}
	shop.write(test, "src/cart.js", "work\n")
	shop.requireRight(test, "with a lock file in the way")
	shop.requireNothingRead(test, "after that look")
	if closeError := lockFile.Close(); closeError != nil {
		test.Fatal(closeError)
	}
	shop.looks.keepOnly(map[*watchedFolder]bool{shop.watched: true})
	if kept := stagingAreasIn(test, shop.looks.directory); len(kept) != 1 {
		test.Errorf("the staging areas %v are left, want one", kept)
	}
}

// Git fails on a folder it cannot read. As soon as it can again, the look gives the right answer.
func TestFolderLook_GoesOnAfterAFailure(test *testing.T) {
	shop := newLookedAtShop(test)
	shop.requireRight(test, "at first")
	shop.write(test, "src/cart.js", "work\n")
	runGit(test, shop.folder, "init", "-q", "unborn") // Git refuses a repository without a commit
	if _, lookError := shop.watched.lookFreely(context.Background()); lookError == nil {
		test.Fatal("this sample proves nothing, Git took the folder")
	}
	shop.remove(test, "unborn")
	shop.requireRight(test, "after the failure")
	shop.requireNothingRead(test, "after that look")

	ended, cancel := context.WithCancel(context.Background())
	cancel()
	shop.write(test, "src/cart.js", "more work\n")
	if _, lookError := shop.watched.lookFreely(ended); lookError == nil {
		test.Error("a look whose time is over gives an answer")
	}
	shop.requireRight(test, "after a look that was cut off")
}

// After a start of the app nothing of the last one is used, and what it left behind goes. A junction among the leftovers must
// not lead the clean-up to files of the user.
func TestFolderLook_LeftoversOfTheLastStartGo(test *testing.T) {
	snapshots, ofTheUser := OpenTaskSnapshots(test.TempDir()), test.TempDir()
	writeInFolder(test, ofTheUser, "photo.jpg", "x")
	directory := filepath.Join(snapshots.Dir, folderLooksDirName)
	writeInFolder(test, directory, "index-1/index", "old")
	writeInFolder(test, directory, "index-1/index.lock", "")
	makeFolderLink(test, ofTheUser, filepath.Join(directory, "index-2"))
	snapshots.BeginWatcherTick(nil).End()
	if left := stagingAreasIn(test, directory); len(left) != 0 {
		test.Errorf("%v is still there", left)
	}
	if _, statError := os.Stat(filepath.Join(ofTheUser, "photo.jpg")); statError != nil {
		test.Errorf("a file of the user is gone: %v", statError)
	}

	linked := OpenTaskSnapshots(test.TempDir())
	writeInFolder(test, ofTheUser, "index-of-photos/list.txt", "x")
	makeFolderLink(test, ofTheUser, filepath.Join(linked.Dir, folderLooksDirName))
	linked.BeginWatcherTick(nil).End()
	if _, statError := os.Stat(filepath.Join(ofTheUser, "index-of-photos", "list.txt")); statError != nil {
		test.Errorf("a file of the user behind a linked folder is gone: %v", statError)
	}
}

func acceptedIn(folder string, sessionID domain.SessionID) domain.SessionRecord {
	return domain.SessionRecord{ID: sessionID, Metadata: domain.SessionMetadata{WorkspacePath: folder}}
}

// The staging area of a folder goes with its last accepted task, but not while a review watches the folder.
func TestFolderLook_KeepsNothingWithoutAnAcceptedTask(test *testing.T) {
	background, snapshots := context.Background(), OpenTaskSnapshots(test.TempDir())
	folder := newLookRepository(test, filepath.Join(test.TempDir(), "Shop"))
	directory := filepath.Join(snapshots.Dir, folderLooksDirName)
	tick := snapshots.BeginWatcherTick(nil)
	if addError := tick.AddAcceptedTask(acceptedIn(folder, "shop-1"), nil); addError != nil {
		test.Fatal(addError)
	}
	if _, isKnown := tick.Look(background, "shop-1"); !isKnown {
		test.Fatal("the folder was not read")
	}
	tick.End()
	if kept := stagingAreasIn(test, directory); len(kept) != 1 {
		test.Fatalf("for one watched folder there are the staging areas %v", kept)
	}
	canonical, folderError := canonicalFolder(folder)
	if folderError != nil {
		test.Fatal(folderError)
	}
	_, release := snapshots.folderLooks().holdFolder(canonical, nil)
	snapshots.BeginWatcherTick(nil).End()
	if kept := stagingAreasIn(test, directory); len(kept) != 1 {
		test.Errorf("the staging area is gone in the middle of a review: %v", kept)
	}
	release()
	snapshots.BeginWatcherTick(nil).End()
	if kept := stagingAreasIn(test, directory); len(kept) != 0 {
		test.Errorf("nobody needs %v any more", kept)
	}
}

// The watcher of accepted tasks and the watch during a review look at one folder at the same time, while a worker writes there.
// Git allows only one of them at the staging area. Run it with -race.
func TestFolderLook_TwoWatchesOfOneFolder(test *testing.T) {
	shop := newLookedAtShop(test)
	requireSecondLookWaits(test, shop)
	const edits = 12
	written := make(chan struct{})
	var watches sync.WaitGroup
	for range 2 {
		watches.Add(1)
		go func() {
			defer watches.Done()
			for {
				if _, lookError := shop.watched.lookFreely(context.Background()); lookError != nil {
					test.Errorf("one watch is in the way of the other: %v", lookError)
					return
				}
				select {
				case <-written:
					return
				case <-time.After(time.Millisecond):
				}
			}
		}()
	}
	for edit := range edits {
		shop.write(test, "src/cart.js", "edit "+strconv.Itoa(edit)+"\n")
		time.Sleep(20 * time.Millisecond)
	}
	close(written)
	watches.Wait()
	shop.requireRight(test, "after all edits")
}

func requireSecondLookWaits(test *testing.T, shop *lookedAtShop) {
	test.Helper()
	if turnError := shop.watched.takeTurn(context.Background()); turnError != nil {
		test.Fatal(turnError)
	}
	ended := make(chan error, 1)
	go func() {
		_, lookError := shop.watched.lookFreely(context.Background())
		ended <- lookError
	}()
	const longerThanALook = time.Second
	select {
	case <-ended:
		test.Error("a second look does not wait for the first one")
		shop.watched.leaveTurn()
	case <-time.After(longerThanALook):
		shop.watched.leaveTurn()
		if lookError := <-ended; lookError != nil {
			test.Error(lookError)
		}
	}
}

// Without a data folder of the app the watch keeps its files in a temporary folder, which is gone with it.
func TestWatchSessionWorktree_LeavesNoTemporaryFolder(test *testing.T) {
	folder := newLookRepository(test, filepath.Join(test.TempDir(), "Shop"))
	temporary := test.TempDir()
	for _, variable := range []string{"TMP", "TEMP", "TMPDIR"} {
		test.Setenv(variable, temporary)
	}
	revision, _, revisionError := ComputeWorktreeRevision(context.Background(), folder)
	if revisionError != nil {
		test.Fatal(revisionError)
	}
	watched, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		WatchSessionWorktree(watched, folder, revision, time.Millisecond, func(string) { test.Error("an untouched folder counts as changed") })
	}()
	deadline := time.Now().Add(folderTurnTestLimit)
	for !strings.Contains(strings.Join(stagingAreasIn(test, temporary), " "), "harness-folder-looks-") {
		if time.Now().After(deadline) {
			test.Fatal("the watch never began")
		}
		time.Sleep(time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	cancel()
	<-ended
	if left := stagingAreasIn(test, temporary); len(left) != 0 {
		test.Errorf("the watch leaves %v behind", left)
	}
}
