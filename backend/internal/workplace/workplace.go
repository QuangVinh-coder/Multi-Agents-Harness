// Package workplace is the one source of the answer to "where does this task work?": the folder, the branch that is checked
// out there, whether it is the project folder or a copy of it, and how many uncommitted files it holds. Every AI message and
// the screen take the answer from here, so that all of them say the same thing and say what is true now.
package workplace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// gitAnswerLimit is how long Git may take. A folder on a sleeping disk must not hold a message for ever.
const gitAnswerLimit = 30 * time.Second

// BranchState says what Git answered when it was asked for the checked-out branch.
type BranchState string

// The three answers. A branch that cannot be read is never replaced by a guess such as the project's default branch.
const (
	BranchNamed      BranchState = "named"
	BranchDetached   BranchState = "detached"
	BranchUnreadable BranchState = "unreadable"
)

// Workplace is where one task works, as Git describes it at this moment.
type Workplace struct {
	Folder string
	// ProjectFolder is the folder the user added to the app.
	ProjectFolder string
	// IsCopy is true for a separate Git worktree. Uncommitted files of the project folder do not exist there.
	IsCopy bool
	// SeveralRepositories is true for a project made of several repositories. Its tasks always get a copy.
	SeveralRepositories bool
	// Branch is empty unless BranchState is BranchNamed.
	Branch      string
	BranchState BranchState
	// Commit is the short name of the checked-out commit when no branch is checked out.
	Commit string
	// UncommittedFiles is the number of lines that "git status --porcelain -uall" prints: every file that is changed, deleted,
	// staged, or new and not ignored. A person who runs that command in the folder counts the same number.
	UncommittedFiles int
	// FilesCounted is false when Git could not answer; UncommittedFiles says nothing then.
	FilesCounted bool
}

// Read asks Git where a task stands. Folder is where the task works and projectFolder is the folder the user added; they are
// the same unless the task has a copy. Read never fails: what cannot be read is marked as unknown.
func Read(requestContext context.Context, folder, projectFolder string) Workplace {
	place := ReadBranch(requestContext, folder, projectFolder)
	if place.Folder == "" {
		return place
	}
	gitContext, cancel := context.WithTimeout(requestContext, gitAnswerLimit)
	defer cancel()
	statusOutput, statusError := git(gitContext, place.Folder, "status", "--porcelain", "-uall")
	if statusError == nil {
		place.UncommittedFiles = countLines(statusOutput)
		place.FilesCounted = true
	}
	return place
}

// ReadBranch answers like Read but does not count the uncommitted files, which takes Git much longer than the branch. The
// screen asks this for every card whose task has its own copy.
func ReadBranch(requestContext context.Context, folder, projectFolder string) Workplace {
	folder, projectFolder = cleanFolder(folder), cleanFolder(projectFolder)
	place := Workplace{Folder: folder, ProjectFolder: projectFolder, BranchState: BranchUnreadable}
	if folder == "" {
		return place
	}
	if projectFolder != "" {
		place.IsCopy = !SameFolder(folder, projectFolder)
	}
	gitContext, cancel := context.WithTimeout(requestContext, gitAnswerLimit)
	defer cancel()
	place.readBranch(gitContext)
	return place
}

// ForProject asks Git where a task of the project stands. An empty folder means the project folder itself.
func ForProject(requestContext context.Context, project domain.ProjectRecord, folder string) Workplace {
	if strings.TrimSpace(folder) == "" {
		folder = project.Path
	}
	place := Read(requestContext, folder, project.Path)
	place.SeveralRepositories = project.Kind.WithDefault() == domain.ProjectKindWorkspace
	return place
}

func (place *Workplace) readBranch(gitContext context.Context) {
	branchOutput, branchError := git(gitContext, place.Folder, "symbolic-ref", "--quiet", "--short", "HEAD")
	branch := strings.TrimSpace(branchOutput)
	if branchError == nil && branch != "" {
		place.Branch, place.BranchState = branch, BranchNamed
		return
	}
	commitOutput, commitError := git(gitContext, place.Folder, "rev-parse", "--short", "HEAD")
	if commitError == nil {
		place.Commit, place.BranchState = strings.TrimSpace(commitOutput), BranchDetached
	}
}

// git runs one reading command. It takes no lock on the staging area, because an AI may be using Git in the same folder.
func git(gitContext context.Context, folder string, arguments ...string) (string, error) {
	command := append([]string{"--no-optional-locks", "-C", folder}, arguments...)
	output, gitError := aoprocess.CommandContext(gitContext, "git", command...).Output()
	return string(output), gitError
}

func countLines(output string) int {
	count := 0
	for _, line := range strings.Split(output, "\n") {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}

func cleanFolder(folder string) string {
	trimmed := strings.TrimSpace(folder)
	if trimmed == "" {
		return ""
	}
	return filepath.Clean(trimmed)
}

// HasRepository reports whether the folder, or one above it, holds a Git repository, also a broken one.
func HasRepository(folder string) bool {
	current, pathError := filepath.Abs(folder)
	if pathError != nil || strings.TrimSpace(folder) == "" {
		return false
	}
	for {
		if _, statError := os.Lstat(filepath.Join(current, ".git")); statError == nil {
			return true
		}
		parent := filepath.Dir(current)
		if parent == current {
			return false
		}
		current = parent
	}
}

// SameFolder reports whether two paths name one folder on disk, whatever way they are written: other letter case on
// Windows, a short 8.3 name, or a link.
func SameFolder(first, second string) bool {
	if strings.TrimSpace(first) == "" || strings.TrimSpace(second) == "" {
		return false
	}
	firstInfo, firstError := os.Stat(first)
	secondInfo, secondError := os.Stat(second)
	if firstError == nil && secondError == nil {
		return os.SameFile(firstInfo, secondInfo)
	}
	return cleanFolder(first) == cleanFolder(second)
}

// NoWorkBranchError refuses a writing task because the project folder is not on a branch that may be changed.
type NoWorkBranchError struct {
	Place Workplace
}

// Error names the folder and the branch and says what the user can do.
func (refusal *NoWorkBranchError) Error() string {
	reason := "the branch `" + refusal.Place.Branch + "` is checked out there and it is protected"
	if refusal.Place.BranchState == BranchDetached {
		reason = "no branch is checked out there (detached `HEAD` at " + refusal.Place.Commit + ")"
	}
	if refusal.Place.BranchState == BranchUnreadable {
		reason = "its Git branch could not be read"
	}
	return "no task that writes can start in `" + refusal.Place.Folder + "`: " + reason +
		". Check out a work branch first, for example with: git switch -c work"
}

// ErrNoWorkBranch is what every NoWorkBranchError wraps.
var ErrNoWorkBranch = errors.New("the project folder is not on a work branch")

// Unwrap lets callers ask for ErrNoWorkBranch.
func (refusal *NoWorkBranchError) Unwrap() error { return ErrNoWorkBranch }

// RefuseWriting returns the reason why no task may write in the workplace now, or nil when one may. A branch that cannot be
// read counts as a reason: the Harness does not write where it cannot tell which branch it would change.
func (place Workplace) RefuseWriting(isProtected func(branch string) bool) error {
	if place.BranchState == BranchNamed && !isProtected(place.Branch) {
		return nil
	}
	return &NoWorkBranchError{Place: place}
}
