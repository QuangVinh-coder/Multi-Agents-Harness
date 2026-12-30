package daemon

import (
	"context"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// rulesForACopy are standing rules that are right for a worker with a branch of its own and wrong for one that shares the
// folder and the branch of the user.
var rulesForACopy = []string{
	"Work on a feature branch, not the default branch.",
	"Orchestrator-managed sessions use linked Git worktrees.",
	"create each source branch as a child of this session branch",
	"if CI fails, fix the failures and push again",
	"push the fix, and mark every thread you fixed as resolved",
	"If CI fails, fix it and push again instead.",
	"use conventional commit messages when committing",
}

const rulesForTheProjectFolder = "Do not commit, push, stage, or create or switch branches"

func newShopWithRemote(test *testing.T) *shopFixture {
	test.Helper()
	fixture := newShopFixture(test)
	shopGit(test, fixture.folder, "remote", "add", "origin", fixture.folder)
	shopGit(test, fixture.folder, "fetch", "origin")
	shopGit(test, fixture.folder, "remote", "set-head", "origin", "work")
	project, found, readError := fixture.store.GetProject(context.Background(), string(shopProjectID))
	if readError != nil || !found {
		test.Fatalf("read the project: found=%v, %v", found, readError)
	}
	project.RepoOriginURL = "https://example.test/shop.git"
	if saveError := fixture.store.UpsertProject(context.Background(), project); saveError != nil {
		test.Fatal(saveError)
	}
	return fixture
}

func (fixture *shopFixture) rulesOfNewTask(test *testing.T, change func(config *ports.SpawnConfig)) string {
	test.Helper()
	session := fixture.mustFile(test, "price list", change)
	fixture.waitUntilBegun(test, session.ID)
	rules := fixture.workers.rulesOf(session.ID)
	if !strings.Contains(rules, "Focus on the assigned task only.") {
		test.Fatalf("these are not the standing rules of a worker: %.200q", rules)
	}
	return rules
}

func TestProjectFolder_StandingRulesFollowTheWorkplace(test *testing.T) {
	test.Run("in the project folder", func(test *testing.T) {
		rules := newShopWithRemote(test).rulesOfNewTask(test, nil)
		for _, rule := range rulesForACopy {
			if strings.Contains(rules, rule) {
				test.Errorf("a worker in the project folder is told %q", rule)
			}
		}
		if !strings.Contains(rules, rulesForTheProjectFolder) {
			test.Errorf("nothing tells the worker %q", rulesForTheProjectFolder)
		}
	})
	test.Run("in a copy", func(test *testing.T) {
		rules := newShopWithRemote(test).rulesOfNewTask(test, func(config *ports.SpawnConfig) { config.Branch = "feature/own" })
		for _, rule := range rulesForACopy {
			if !strings.Contains(rules, rule) {
				test.Errorf("a worker in a copy is no longer told %q", rule)
			}
		}
		if strings.Contains(rules, rulesForTheProjectFolder) {
			test.Errorf("a worker in a copy is told %q", rulesForTheProjectFolder)
		}
	})
}

func TestProjectFolder_TheOrchestratorHearsItsFolderWhenItStarts(test *testing.T) {
	fixture := newShopFixture(test)
	orchestrator := fixture.mustFile(test, "orchestrator", func(config *ports.SpawnConfig) {
		config.Kind, config.Prompt, config.Async = domain.KindOrchestrator, "", false
	})
	waitUntil(test, "the orchestrator has started", func() bool { return fixture.workers.HasLiveChatController(orchestrator.ID) })
	rules := fixture.workers.rulesOf(orchestrator.ID)
	for _, words := range []string{
		"You work directly in the project folder `" + fixture.folder + "` on the checked-out branch `work`.",
		"It holds 2 older uncommitted files",
		"The branch and the files can change while you work",
	} {
		if !strings.Contains(rules, words) {
			test.Errorf("the orchestrator does not hear %q", words)
		}
	}
	if strings.Contains(rules, "Create and change files only inside this folder.") {
		test.Error("the orchestrator is told the rule of a worker")
	}
}
