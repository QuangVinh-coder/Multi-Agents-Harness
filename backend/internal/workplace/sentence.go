package workplace

import (
	"strconv"
	"strings"
)

// Audience says who reads the sentence, because a worker may write and a reviewer may not.
type Audience int

const (
	// NewWorker is a worker that gets its task now.
	NewWorker Audience = iota
	// ReturningWorker is a worker that gets its task back, for example for a repair. Its own files are uncommitted too, so
	// they may not be called older files.
	ReturningWorker
	// Reader is everybody who looks at the work and never writes: contract writer, QA, tester, and CTO.
	Reader
	// Leader is the orchestrator. It reads the sentence once, at its start, and works on for a long time.
	Leader
)

// Sentence is the text that every AI message carries about its workplace, and that the user reads word for word on the
// screen. The RED_TEAM is the one role that never gets it, because it has to attack without knowing the project.
func (place Workplace) Sentence(audience Audience) string {
	if place.Folder == "" {
		return ""
	}
	text := beginsInProjectFolder + place.Folder + "`" + place.branchWords() + " "
	if place.IsCopy {
		text = beginsInCopy + place.Folder + "`" + place.branchWords() + " "
		if place.SeveralRepositories {
			text += "This project has several repositories, so each of its tasks gets a copy. "
		}
		text += "Uncommitted files of the project folder `" + place.ProjectFolder + "` are not visible here. "
	}
	text += place.fileWords(audience)
	if audience == Reader {
		return text + " This folder is read only for you: never create, change, or delete a file in it. " + gitRule
	}
	if audience == Leader {
		return text + " The branch and the files can change while you work: read them again with `git status` before you rely on them. " + gitRule
	}
	text += " Create and change files only inside this folder."
	if place.IsCopy {
		return text // the standing rules of a copy say what to do with its branch
	}
	return text + " " + gitRule
}

// Every sentence begins with one of these two.
const (
	beginsInProjectFolder = "You work directly in the project folder `"
	beginsInCopy          = "You work in a copy of the project (a separate Git worktree) at `"
)

// IsToldIn reports whether a message already says where its reader works. A task of a run hears it from the run, and a second
// sentence with another number of files behind it would only raise the question which one is right.
func IsToldIn(message string) bool {
	return strings.Contains(message, beginsInProjectFolder) || strings.Contains(message, beginsInCopy)
}

const gitRule = "Do not commit, push, stage, or switch branches."

func (place Workplace) branchWords() string {
	if place.BranchState == BranchNamed {
		return " on the checked-out branch `" + place.Branch + "`."
	}
	if place.BranchState == BranchDetached {
		return "; no branch is checked out there (detached `HEAD` at " + place.Commit + ")."
	}
	return "; its Git branch could not be read."
}

func (place Workplace) fileWords(audience Audience) string {
	if !place.FilesCounted {
		return "Git could not count its uncommitted files: those you find belong to the project, use them, and never discard them."
	}
	if place.UncommittedFiles == 0 {
		return "It holds no uncommitted files."
	}
	count := strconv.Itoa(place.UncommittedFiles)
	if audience == ReturningWorker || audience == Reader {
		if place.UncommittedFiles == 1 {
			return "It holds 1 uncommitted file, new work or older: it belongs to the project, use it, and never discard it."
		}
		return "It holds " + count + " uncommitted files, new work and older files together: they belong to the project, use them, and never discard them."
	}
	if place.UncommittedFiles == 1 {
		return "It holds 1 older uncommitted file: it belongs to the project, use it, and never discard it."
	}
	return "It holds " + count + " older uncommitted files: they belong to the project, use them, and never discard them."
}
