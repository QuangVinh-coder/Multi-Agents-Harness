package workplace

import (
	"strings"
	"testing"
)

func shopPlace() Workplace {
	return Workplace{
		Folder: `D:\Shop`, ProjectFolder: `D:\Shop`, BranchState: BranchNamed, Branch: "work", UncommittedFiles: 7, FilesCounted: true,
	}
}

func shopCopy() Workplace {
	place := shopPlace()
	place.Folder, place.IsCopy, place.UncommittedFiles = `C:\copies\shop-1`, true, 0
	return place
}

func TestSentence_InTheProjectFolder(test *testing.T) {
	const wanted = "You work directly in the project folder `D:\\Shop` on the checked-out branch `work`. " +
		"It holds 7 older uncommitted files: they belong to the project, use them, and never discard them. " +
		"Create and change files only inside this folder. Do not commit, push, stage, or switch branches."
	if got := shopPlace().Sentence(NewWorker); got != wanted {
		test.Fatalf("a new worker reads\n%s\nwant\n%s", got, wanted)
	}
}

func TestSentence_FollowsItsReader(test *testing.T) {
	for _, example := range []struct {
		name     string
		place    Workplace
		audience Audience
		says     []string
		hides    []string
	}{
		{
			"returning worker", shopPlace(), ReturningWorker,
			[]string{"7 uncommitted files, new work and older files together", "Create and change files only inside this folder.", gitRule},
			[]string{"read only", "7 older"},
		},
		{
			"reader", shopPlace(), Reader,
			[]string{"read only for you: never create, change, or delete a file in it", "7 uncommitted files", gitRule},
			[]string{"Create and change files"},
		},
		{
			"leader", shopPlace(), Leader,
			[]string{"The branch and the files can change while you work", gitRule},
			[]string{"Create and change files", "read only"},
		},
		{
			"worker in a copy", shopCopy(), NewWorker,
			[]string{"You work in a copy of the project (a separate Git worktree) at `C:\\copies\\shop-1`", "Uncommitted files of the project folder `D:\\Shop` are not visible here.", "It holds no uncommitted files.", "Create and change files only inside this folder."},
			[]string{"You work directly", gitRule, "several repositories"},
		},
	} {
		test.Run(example.name, func(test *testing.T) {
			sentence := example.place.Sentence(example.audience)
			for _, words := range example.says {
				if !strings.Contains(sentence, words) {
					test.Errorf("%q does not say %q", sentence, words)
				}
			}
			for _, words := range example.hides {
				if strings.Contains(sentence, words) {
					test.Errorf("%q says %q", sentence, words)
				}
			}
			if !IsToldIn("task\n\n" + sentence) {
				test.Error("a message with the sentence counts as one without it")
			}
		})
	}
	if IsToldIn("Change the project folder of the shop") {
		test.Error("a message without the sentence counts as one with it")
	}
}

func TestSentence_SaysWhatIsUnknown(test *testing.T) {
	detached := shopPlace()
	detached.Branch, detached.BranchState, detached.Commit = "", BranchDetached, "abc1234"
	if sentence := detached.Sentence(Reader); !strings.Contains(sentence, "no branch is checked out there (detached `HEAD` at abc1234)") {
		test.Errorf("detached: %s", sentence)
	}
	unreadable := Workplace{Folder: `D:\Shop`, ProjectFolder: `D:\Shop`, BranchState: BranchUnreadable}
	sentence := unreadable.Sentence(Reader)
	if !strings.Contains(sentence, "its Git branch could not be read") || !strings.Contains(sentence, "Git could not count its uncommitted files") {
		test.Errorf("unreadable: %s", sentence)
	}
	if sentence := (Workplace{}).Sentence(NewWorker); sentence != "" {
		test.Errorf("without a folder: %s", sentence)
	}
	several := shopCopy()
	several.SeveralRepositories = true
	if sentence := several.Sentence(NewWorker); !strings.Contains(sentence, "several repositories, so each of its tasks gets a copy") {
		test.Errorf("several repositories: %s", sentence)
	}
}
