package review

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

const (
	reviewedFolder = `D:\Shop`
	reviewedBranch = "work-on-the-basket"
)

// readOnlyReviewer is a scripted reviewer that promises to change nothing, as every role of the Harness must.
type readOnlyReviewer struct{ fakeReviewer }

func (*readOnlyReviewer) GuaranteesReadOnly() bool { return true }

// taskForRole returns the launch of one reviewer role the way the daemon asks for it.
func taskForRole(role ReviewerRole) LaunchSpec {
	launch := launchSpec()
	launch.PRURL = ""
	launch.WorkspacePath = reviewedFolder
	launch.ReviewerRole = role
	switch role {
	case ReviewerRoleSpecQA:
		launch.HarnessSpecQA = &HarnessSpecQASpec{SessionID: launch.WorkerID, RunID: launch.RunID, TaskTitle: "Basket", AllowedFiles: "src/**"}
	case ReviewerRoleCTO:
		launch.HarnessCTO = &HarnessCTOSpec{SessionID: launch.WorkerID}
	case ReviewerRoleRedTeam:
		launch.HarnessRedTeam = &HarnessRedTeamSpec{
			SessionID: launch.WorkerID, RunID: launch.RunID, ExpectedRevision: "revision-1",
			SurfaceManifest: &SurfaceManifestSpec{ManifestPath: "SurfaceManifest.json"},
		}
	default:
		launch.HarnessQA = &HarnessQASpec{SessionID: launch.WorkerID, RunID: launch.RunID, ExpectedRevision: "revision-1"}
	}
	return launch
}

// everythingToldTo starts a reviewer and returns every text it gets: its standing instructions, its task, and the message
// that names the task.
func everythingToldTo(test *testing.T, launch LaunchSpec, sentence WorkplaceSentence) (task, everything string) {
	test.Helper()
	reviewer := &readOnlyReviewer{}
	launcher := NewLauncher(fakeReviewerResolver{reviewer: reviewer, ok: true}, &fakeRuntime{}, test.TempDir(), WithWorkplaceSentence(sentence))
	if _, spawnError := launcher.Spawn(context.Background(), launch); spawnError != nil {
		test.Fatalf("start the reviewer: %v", spawnError)
	}
	texts := []string{reviewer.gotInv.Prompt}
	for _, path := range []string{reviewer.gotInv.TaskPromptFile, reviewer.gotInv.SystemPromptFile} {
		content, readError := os.ReadFile(path)
		if readError != nil {
			test.Fatal(readError)
		}
		texts = append(texts, string(content))
	}
	return texts[1], strings.Join(texts, "\n")
}

func shopSentence(_ context.Context, _ domain.ProjectID, folder string) string {
	return "You work directly in the project folder `" + folder + "` on the checked-out branch `" + reviewedBranch + "`. This folder is read only for you."
}

func TestWorkplace_EveryReaderHearsItWithItsTask(test *testing.T) {
	for _, role := range []ReviewerRole{ReviewerRoleSpecQA, ReviewerRoleQAVerifier, ReviewerRoleIntegratedUAT, ReviewerRoleCTO} {
		test.Run(string(role), func(test *testing.T) {
			task, _ := everythingToldTo(test, taskForRole(role), shopSentence)
			for _, words := range []string{reviewedFolder, reviewedBranch, "read only"} {
				if !strings.Contains(task, words) {
					test.Errorf("the task does not say %q; it begins with %.200q", words, task)
				}
			}
		})
	}
}

// The RED_TEAM attacks the product from outside. A folder or a branch would tell it where the source is.
func TestWorkplace_TheRedTeamStaysBlind(test *testing.T) {
	wasAsked := false
	sentence := func(requestContext context.Context, projectID domain.ProjectID, folder string) string {
		wasAsked = true
		return shopSentence(requestContext, projectID, folder)
	}
	task, everything := everythingToldTo(test, taskForRole(ReviewerRoleRedTeam), sentence)
	if !strings.Contains(task, "SurfaceManifest.json") {
		test.Fatalf("this is not the task of a RED_TEAM: %.200q", task)
	}
	for _, secret := range []string{reviewedFolder, `D:/Shop`, reviewedBranch} {
		if strings.Contains(everything, secret) {
			test.Errorf("the RED_TEAM was told %q", secret)
		}
	}
	if wasAsked {
		test.Error("the workplace was read for the RED_TEAM")
	}
}

// The branch can change between two rounds of one reviewer, so each round asks again.
func TestWorkplace_IsReadAnewForEveryRound(test *testing.T) {
	branch := "first-branch"
	sentence := func(context.Context, domain.ProjectID, string) string {
		return "on the checked-out branch `" + branch + "`"
	}
	reviewer := &readOnlyReviewer{}
	launcher := NewLauncher(fakeReviewerResolver{reviewer: reviewer, ok: true}, &fakeRuntime{alive: true}, test.TempDir(), WithWorkplaceSentence(sentence))
	launch := taskForRole(ReviewerRoleQAVerifier)
	started, spawnError := launcher.Spawn(context.Background(), launch)
	if spawnError != nil {
		test.Fatal(spawnError)
	}
	branch = "second-branch"
	launch.RunID, launch.HarnessQA.RunID = "run-2", "run-2"
	if notifyError := launcher.Notify(context.Background(), started.HandleID, launch); notifyError != nil {
		test.Fatal(notifyError)
	}
	task, readError := os.ReadFile(reviewer.gotInv.TaskPromptFile)
	if readError != nil {
		test.Fatal(readError)
	}
	if !strings.Contains(string(task), "second-branch") || strings.Contains(string(task), "first-branch") {
		test.Fatalf("the second round begins with %.200q", task)
	}
}

// A contract that forbids the folder of the worker makes its own task impossible.
func TestContractWriter_IsToldNeverToForbidTheWorkplace(test *testing.T) {
	withPack := taskForRole(ReviewerRoleSpecQA)
	withPack.PackContext = &PackPromptContext{PackID: "web-app", PackDisplayName: "Web app", GuildID: "guild.frontend"}
	for name, launch := range map[string]LaunchSpec{"plain": taskForRole(ReviewerRoleSpecQA), "with a pack": withPack} {
		test.Run(name, func(test *testing.T) {
			task, _ := reviewTexts(launch)
			if !strings.Contains(task, "NEVER list the folder in which the Executor works") {
				test.Error("nothing stops the contract writer from forbidding the folder of the worker")
			}
			if !strings.Contains(task, "or anything inside the `Planned AllowedFiles Scope`") {
				test.Error("nothing stops the contract writer from forbidding the scope of the task")
			}
			if strings.Contains(task, "primary-workspace hazards") {
				test.Error("the contract writer is still invited to forbid the primary workspace")
			}
			if strings.Contains(task, "%!") {
				test.Error("the text of the contract writer is broken by its own format string")
			}
			if !strings.Contains(task, "impactAudit.forbiddenTouches[]") {
				test.Error("the contract writer no longer names the files that must not be touched")
			}
		})
	}
}
