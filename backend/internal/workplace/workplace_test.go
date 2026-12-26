package workplace

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

func runGit(test *testing.T, folder string, arguments ...string) string {
	test.Helper()
	command := exec.Command("git", append([]string{"-C", folder}, arguments...)...)
	output, runError := command.CombinedOutput()
	if runError != nil {
		test.Fatalf("git %s: %v\n%s", strings.Join(arguments, " "), runError, output)
	}
	return string(output)
}

func writeFile(test *testing.T, folder, name, content string) {
	test.Helper()
	path := filepath.Join(folder, filepath.FromSlash(name))
	if makeError := os.MkdirAll(filepath.Dir(path), 0o755); makeError != nil {
		test.Fatal(makeError)
	}
	if writeError := os.WriteFile(path, []byte(content), 0o644); writeError != nil {
		test.Fatal(writeError)
	}
}

// newShop makes a project on the branch "work" whose folder holds uncommitted files of every kind.
func newShop(test *testing.T) string {
	test.Helper()
	folder := filepath.Join(test.TempDir(), "Shop")
	writeFile(test, folder, ".gitignore", "ignored/\n")
	writeFile(test, folder, "changed.txt", "one\n")
	writeFile(test, folder, "deleted.txt", "one\n")
	writeFile(test, folder, "staged.txt", "one\n")
	runGit(test, folder, "init", "-b", "work")
	runGit(test, folder, "config", "user.email", "shop@example.test")
	runGit(test, folder, "config", "user.name", "Shop")
	runGit(test, folder, "config", "core.autocrlf", "false")
	runGit(test, folder, "add", "-A")
	runGit(test, folder, "commit", "-m", "start")
	writeFile(test, folder, "changed.txt", "two\n")
	if removeError := os.Remove(filepath.Join(folder, "deleted.txt")); removeError != nil {
		test.Fatal(removeError)
	}
	writeFile(test, folder, "staged.txt", "two\n")
	runGit(test, folder, "add", "staged.txt")
	writeFile(test, folder, "new folder/first.txt", "new\n")
	writeFile(test, folder, "new folder/second.txt", "new\n")
	writeFile(test, folder, "ignored/build.txt", "not counted\n")
	return folder
}

func TestRead_CountsWhatAPersonCounts(test *testing.T) {
	folder := newShop(test)
	place := Read(context.Background(), folder, folder)

	personCounts := strings.Count(runGit(test, folder, "status", "--porcelain", "-uall"), "\n")
	if personCounts != 5 {
		test.Fatalf("the sample folder shows %d files, want 5: changed, deleted, staged, and two new ones in one folder", personCounts)
	}
	if !place.FilesCounted || place.UncommittedFiles != personCounts {
		test.Fatalf("counted %d (answered: %v), a person counts %d", place.UncommittedFiles, place.FilesCounted, personCounts)
	}
	if place.BranchState != BranchNamed || place.Branch != "work" {
		test.Fatalf("branch = %q (%s), want work", place.Branch, place.BranchState)
	}
	if place.IsCopy {
		test.Fatal("the project folder is called a copy")
	}
}

func TestRead_IsLive(test *testing.T) {
	folder := newShop(test)
	before := Read(context.Background(), folder, folder)
	runGit(test, folder, "switch", "-c", "other")
	writeFile(test, folder, "one-more.txt", "new\n")
	after := Read(context.Background(), folder, folder)

	if after.Branch != "other" {
		test.Fatalf("after a switch the branch is still %q", after.Branch)
	}
	if after.UncommittedFiles != before.UncommittedFiles+1 {
		test.Fatalf("after one more file the count is %d, before it was %d", after.UncommittedFiles, before.UncommittedFiles)
	}
}

// A file with a new time but the same content makes an ordinary "git status" write the staging area again.
func TestRead_LeavesTheStagingAreaAlone(test *testing.T) {
	folder := newShop(test)
	later := time.Now().Add(time.Hour)
	if timeError := os.Chtimes(filepath.Join(folder, ".gitignore"), later, later); timeError != nil {
		test.Fatal(timeError)
	}
	readIndex := func() string {
		content, readError := os.ReadFile(filepath.Join(folder, ".git", "index"))
		if readError != nil {
			test.Fatal(readError)
		}
		return string(content)
	}
	before := readIndex()
	if place := Read(context.Background(), folder, folder); !place.FilesCounted {
		test.Fatal("the files were not counted")
	}
	if readIndex() != before {
		test.Fatal("reading the workplace wrote the staging area")
	}
	runGit(test, folder, "status", "--porcelain")
	if readIndex() == before {
		test.Fatal("this sample proves nothing: an ordinary git status does not write the staging area either")
	}
}

func TestRead_NamesACopy(test *testing.T) {
	folder := newShop(test)
	copyFolder := filepath.Join(test.TempDir(), "copy")
	runGit(test, folder, "worktree", "add", "-b", "task", copyFolder)
	place := Read(context.Background(), copyFolder, folder)

	if !place.IsCopy {
		test.Fatal("a separate worktree is not called a copy")
	}
	if place.Branch != "task" || place.UncommittedFiles != 0 {
		test.Fatalf("the copy has branch %q and %d files, want task and 0", place.Branch, place.UncommittedFiles)
	}
}

func TestRead_NeverGuessesABranch(test *testing.T) {
	detached := newShop(test)
	runGit(test, detached, "checkout", "--detach")
	commit := strings.TrimSpace(runGit(test, detached, "rev-parse", "--short", "HEAD"))
	unreadable := newShop(test)
	writeFile(test, unreadable, ".git/HEAD", "not a reference\n")
	plainFolder := test.TempDir()

	for _, example := range []struct {
		name       string
		folder     string
		wantState  BranchState
		wantCommit string
	}{
		{"detached", detached, BranchDetached, commit},
		{"broken repository", unreadable, BranchUnreadable, ""},
		{"no repository", plainFolder, BranchUnreadable, ""},
		{"folder is gone", filepath.Join(plainFolder, "gone"), BranchUnreadable, ""},
	} {
		test.Run(example.name, func(test *testing.T) {
			place := Read(context.Background(), example.folder, example.folder)
			if place.BranchState != example.wantState || place.Branch != "" || place.Commit != example.wantCommit {
				test.Fatalf("got state %q, branch %q, commit %q", place.BranchState, place.Branch, place.Commit)
			}
		})
	}
}

func TestRefuseWriting(test *testing.T) {
	protects := func(branch string) bool { return branch == "main" }
	for _, example := range []struct {
		name   string
		place  Workplace
		reason string
	}{
		{"protected", Workplace{Folder: `D:\Shop`, BranchState: BranchNamed, Branch: "main"}, "the branch `main` is checked out there and it is protected"},
		{"detached", Workplace{Folder: `D:\Shop`, BranchState: BranchDetached, Commit: "abc1234"}, "detached `HEAD` at abc1234"},
		{"unreadable", Workplace{Folder: `D:\Shop`, BranchState: BranchUnreadable}, "its Git branch could not be read"},
	} {
		test.Run(example.name, func(test *testing.T) {
			refusal := example.place.RefuseWriting(protects)
			if !errors.Is(refusal, ErrNoWorkBranch) {
				test.Fatalf("got %v, want a refusal", refusal)
			}
			for _, words := range []string{example.reason, `D:\Shop`, "Check out a work branch"} {
				if !strings.Contains(refusal.Error(), words) {
					test.Errorf("the refusal %q does not say %q", refusal, words)
				}
			}
		})
	}
	allowed := Workplace{Folder: `D:\Shop`, BranchState: BranchNamed, Branch: "work"}
	if refusal := allowed.RefuseWriting(protects); refusal != nil {
		test.Fatalf("a work branch is refused: %v", refusal)
	}
}

func TestSameFolder(test *testing.T) {
	folder := test.TempDir()
	neighbour := folder + "2"
	if makeError := os.Mkdir(neighbour, 0o755); makeError != nil {
		test.Fatal(makeError)
	}
	if !SameFolder(folder, folder+string(filepath.Separator)+".") {
		test.Error("one folder written in two ways is not the same")
	}
	if SameFolder(folder, neighbour) {
		test.Error("a neighbour whose name begins alike is the same folder")
	}
	if SameFolder("", "") {
		test.Error("two unknown folders are the same")
	}
	if runtime.GOOS == "windows" && !SameFolder(strings.ToUpper(folder), strings.ToLower(folder)) {
		test.Error("other letter case names another folder on Windows")
	}
}

func TestForProject_ReadsTheProjectFolderWhenNoneIsNamed(test *testing.T) {
	folder := newShop(test)
	place := ForProject(context.Background(), domain.ProjectRecord{Path: folder}, "")
	if place.Folder != folder || place.IsCopy || place.SeveralRepositories {
		test.Fatalf("got %+v", place)
	}
	several := ForProject(context.Background(), domain.ProjectRecord{Path: folder, Kind: domain.ProjectKindWorkspace}, "")
	if !several.SeveralRepositories {
		test.Fatal("a project with several repositories is not recognised")
	}
}
