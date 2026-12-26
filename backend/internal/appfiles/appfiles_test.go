package appfiles

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
)

const projectIgnoreList = "node_modules/\n"

func runGit(test *testing.T, folder string, arguments ...string) string {
	test.Helper()
	command := exec.Command("git", append([]string{"-C", folder}, arguments...)...)
	output, runError := command.CombinedOutput()
	if runError != nil {
		test.Fatalf("git %s: %v\n%s", strings.Join(arguments, " "), runError, output)
	}
	return strings.TrimSpace(string(output))
}

func writeFile(test *testing.T, folder, name, content string) {
	test.Helper()
	path := filepath.Join(folder, filepath.FromSlash(name))
	if createError := os.MkdirAll(filepath.Dir(path), 0o755); createError != nil {
		test.Fatal(createError)
	}
	if writeError := os.WriteFile(path, []byte(content), 0o644); writeError != nil {
		test.Fatal(writeError)
	}
}

func readFile(test *testing.T, path string) string {
	test.Helper()
	content, readError := os.ReadFile(path)
	if readError != nil {
		test.Fatal(readError)
	}
	return string(content)
}

func newProject(test *testing.T, tracked ...string) string {
	test.Helper()
	test.Setenv("HOME", test.TempDir())
	test.Setenv("USERPROFILE", os.Getenv("HOME"))
	test.Setenv("XDG_CONFIG_HOME", "")
	folder := filepath.Join(test.TempDir(), "Shop")
	writeFile(test, folder, ".gitignore", projectIgnoreList)
	for _, file := range tracked {
		writeFile(test, folder, file, "of the project\n")
	}
	runGit(test, folder, "init", "-b", "work")
	runGit(test, folder, "config", "user.email", "shop@example.test")
	runGit(test, folder, "config", "user.name", "Shop")
	runGit(test, folder, "config", "core.autocrlf", "false")
	runGit(test, folder, "add", "-A")
	runGit(test, folder, "commit", "-m", "start")
	return folder
}

// filesOfTheApp are all files that the app puts into a project folder.
var filesOfTheApp = []string{
	".claude/settings.local.json", ".claude/.gitignore", ".agents/hooks.json", ".agents/.gitignore",
	"Library/AntigravityBridgeV2/harness_lease.json", ".harness/experience/frontend.md", ".ao/attachments/attachment-1.png",
}

func hideEverything(test *testing.T, folder string) {
	test.Helper()
	requestContext := context.Background()
	hides := []func() error{
		func() error { return HideHookSettings(requestContext, folder) },
		func() error { return HideLeaseFile(requestContext, folder) },
		func() error {
			return HideFile(requestContext, folder, filepath.Join(folder, ".harness", "experience", "frontend.md"))
		},
		func() error { return Hide(requestContext, folder, AttachmentsLine) },
	}
	for _, hide := range hides {
		if hideError := hide(); hideError != nil {
			test.Fatal(hideError)
		}
	}
}

func TestFilesOfTheAppDoNotShowInGitStatus(test *testing.T) {
	folder := newProject(test)
	excludePath := filepath.Join(folder, ".git", "info", "exclude")
	const ofTheUser = "# my notes\nscratch.txt" // the user's list ends without a line break
	writeFile(test, folder, ".git/info/exclude", ofTheUser)
	hideEverything(test, folder)
	for _, file := range filesOfTheApp {
		writeFile(test, folder, file, "of the app\n")
	}
	writeFile(test, folder, "scratch.txt", "x\n")
	writeFile(test, folder, "cart.js", "x\n")

	if status := runGit(test, folder, "status", "--porcelain", "-uall"); status != "?? cart.js" {
		test.Errorf("git status shows\n%s\nwant only the file of the user", status)
	}
	if ignoreList := readFile(test, filepath.Join(folder, ".gitignore")); ignoreList != projectIgnoreList {
		test.Errorf("the .gitignore of the project is now %q", ignoreList)
	}
	after := readFile(test, excludePath)
	if !strings.HasPrefix(after, ofTheUser+"\n") {
		test.Errorf("the lines of the user are now %q", after)
	}
	hideEverything(test, folder)
	if again := readFile(test, excludePath); again != after {
		test.Errorf("hiding twice adds lines:\n%s", again)
	}
}

func TestAFileThatTheProjectTracksStaysTracked(test *testing.T) {
	folder := newProject(test, ".claude/settings.local.json", ".harness/experience/frontend.md")
	hideEverything(test, folder)
	writeFile(test, folder, ".claude/settings.local.json", "changed\n")
	if status := runGit(test, folder, "status", "--porcelain", "-uall"); status != "M .claude/settings.local.json" {
		test.Errorf("git status shows %q; a change of a tracked file has to stay visible", status)
	}
	if tracked := runGit(test, folder, "ls-files"); !strings.Contains(tracked, ".harness/experience/frontend.md") {
		test.Errorf("the project tracks only\n%s", tracked)
	}
}

func TestAProjectBelowTheTopOfItsRepository(test *testing.T) {
	repository := newProject(test)
	folder := filepath.Join(repository, "apps", "shop")
	writeFile(test, folder, "cart.js", "x\n")
	hideEverything(test, folder)
	for _, file := range filesOfTheApp {
		writeFile(test, folder, file, "of the app\n")
	}
	writeFile(test, repository, ".agents/hooks.json", "of the user\n")
	if status := runGit(test, repository, "status", "--porcelain", "-uall"); status != "?? .agents/hooks.json\n?? apps/shop/cart.js" {
		test.Errorf("git status shows\n%s", status)
	}
}

func TestACopySharesTheListOfItsRepository(test *testing.T) {
	folder := newProject(test)
	copyFolder := filepath.Join(test.TempDir(), "copy")
	runGit(test, folder, "worktree", "add", "-b", "task", copyFolder)
	hideEverything(test, copyFolder)
	for _, file := range filesOfTheApp {
		writeFile(test, copyFolder, file, "of the app\n")
	}
	if status := runGit(test, copyFolder, "status", "--porcelain", "-uall"); status != "" {
		test.Errorf("git status shows\n%s", status)
	}
}

func TestAFolderWithoutARepositoryIsLeftAlone(test *testing.T) {
	folder := test.TempDir()
	hideEverything(test, folder)
	entries, readError := os.ReadDir(folder)
	if readError != nil || len(entries) != 0 {
		test.Errorf("something was created: %v, %v", entries, readError)
	}
}

// watchForGit puts a program named "git" in front of the real one. It only leaves a note that it was started.
func watchForGit(test *testing.T) (wasStarted func() bool) {
	test.Helper()
	folder := test.TempDir()
	note := filepath.Join(folder, "started.txt")
	name, script := "git", "#!/bin/sh\necho started > '"+note+"'\n"
	if runtime.GOOS == "windows" {
		name, script = "git.bat", "@echo started > \""+note+"\"\r\n"
	}
	if writeError := os.WriteFile(filepath.Join(folder, name), []byte(script), 0o755); writeError != nil {
		test.Fatal(writeError)
	}
	test.Setenv("PATH", folder+string(os.PathListSeparator)+os.Getenv("PATH"))
	return func() bool {
		_, statError := os.Stat(note)
		return statError == nil
	}
}

// A task may be prepared before its folder exists, and its caller waits only for a limited time. Starting a program costs a
// large part of that time, so it must not happen for a folder that cannot hold a repository.
func TestNoProgramIsStartedForAFolderThatIsNotThere(test *testing.T) {
	parent := test.TempDir()
	writeFile(test, parent, "cart.js", "x\n")
	for name, example := range map[string]struct {
		folder    string
		wantStart bool
	}{
		"a folder that does not exist": {folder: filepath.Join(parent, "missing")},
		"a file":                       {folder: filepath.Join(parent, "cart.js")},
		"no folder at all":             {folder: " "},
		// Shows that the watcher sees a start, so that the cases above cannot pass by accident.
		"a folder that exists": {folder: parent, wantStart: true},
	} {
		test.Run(name, func(test *testing.T) {
			wasStarted := watchForGit(test)
			hideEverything(test, example.folder)
			hidden, readError := StillChecked(context.Background(), example.folder)
			if readError != nil || len(hidden) != 0 {
				test.Errorf("the checks see %v, %v", hidden, readError)
			}
			if wasStarted() != example.wantStart {
				test.Errorf("git was started: %v, want %v", wasStarted(), example.wantStart)
			}
		})
	}
}

func TestTwoTasksMayHideAtTheSameMoment(test *testing.T) {
	folder := newProject(test)
	var tasks sync.WaitGroup
	for range 8 {
		tasks.Add(1)
		go func() {
			defer tasks.Done()
			if hideError := HideHookSettings(context.Background(), folder); hideError != nil {
				test.Error(hideError)
			}
		}()
	}
	tasks.Wait()
	list := readFile(test, filepath.Join(folder, ".git", "info", "exclude"))
	for _, line := range hookLines {
		if count := strings.Count(list, line+"\n"); count != 1 {
			test.Errorf("%s stands %d times in the list", line, count)
		}
	}
}

// A worker that changes the settings of its own write check must not stay unnoticed because the file is hidden from the user.
func TestTheChecksOfATaskStillSeeTheHiddenFiles(test *testing.T) {
	folder := newProject(test, ".claude/.gitignore")
	writeFile(test, folder, ".gitignore", projectIgnoreList+"/Library/\n")
	writeFile(test, folder, ".git/info/exclude", "scratch.txt\n")
	hideEverything(test, folder)
	for _, file := range filesOfTheApp {
		writeFile(test, folder, file, "of the app\n")
	}
	writeFile(test, folder, "scratch.txt", "x\n")
	seen, readError := StillChecked(context.Background(), folder)
	if readError != nil {
		test.Fatal(readError)
	}
	slices.Sort(seen)
	// Not among them: a tracked file, which Git shows anyway; the lease file, which this project ignores itself; attachments;
	// and the file that the user hides.
	wanted := []string{".agents/.gitignore", ".agents/hooks.json", ".claude/settings.local.json", ".harness/experience/frontend.md"}
	if !slices.Equal(seen, wanted) {
		test.Errorf("the checks see %v, want %v", seen, wanted)
	}
}
