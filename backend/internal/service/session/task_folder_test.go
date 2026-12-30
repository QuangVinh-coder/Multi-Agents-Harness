package session

import (
	"context"
	"errors"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

var shop = domain.ProjectRecord{ID: "shop", Path: `D:\Shop`}

func TestPlaceInFolder_WhoWorksInTheProjectFolder(test *testing.T) {
	service := &Service{}
	service.SetWorkBranchCheck(func(context.Context, domain.ProjectRecord) error { return nil })
	automationRun := domain.AutomationRunID("run-1")
	for _, example := range []struct {
		name            string
		project         domain.ProjectRecord
		config          ports.SpawnConfig
		inProjectFolder bool
	}{
		{"ordinary task", shop, ports.SpawnConfig{}, true},
		{"task that only reads", shop, ports.SpawnConfig{ReadOnly: true}, true},
		{"task of a run", shop, ports.SpawnConfig{DeferInitialTurn: true, GuildID: "guild.pipeline_tooling"}, true},
		{"orchestrator", shop, ports.SpawnConfig{Kind: domain.KindOrchestrator}, true},
		{"task with its own branch", shop, ports.SpawnConfig{Branch: "feature/own"}, false},
		{"task on top of another branch", shop, ports.SpawnConfig{BaseBranch: "feature/parent"}, false},
		{"automation", shop, ports.SpawnConfig{AutomationRunID: &automationRun}, false},
		{"tracker issue", shop, ports.SpawnConfig{IssueID: "shop#7"}, false},
		{"fork", shop, ports.SpawnConfig{Fork: &ports.SpawnFork{SourceSessionID: "shop-1"}}, false},
		{"project with several repositories", domain.ProjectRecord{ID: "shop", Path: `D:\Shop`, Kind: domain.ProjectKindWorkspace}, ports.SpawnConfig{}, false},
	} {
		test.Run(example.name, func(test *testing.T) {
			config := example.config
			if config.Kind == "" {
				config.Kind = domain.KindWorker
			}
			if placeError := service.placeInFolder(context.Background(), &config, example.project); placeError != nil {
				test.Fatal(placeError)
			}
			if config.InPlaceWorkspace != example.inProjectFolder {
				test.Errorf("works in the project folder: %v, want %v", config.InPlaceWorkspace, example.inProjectFolder)
			}
		})
	}
}

func TestPlaceInFolder_RefusesOnlyWhoWritesInTheProjectFolder(test *testing.T) {
	service := &Service{}
	onMain := workplace.Workplace{Folder: `D:\Shop`, ProjectFolder: `D:\Shop`, BranchState: workplace.BranchNamed, Branch: "main"}
	service.SetWorkBranchCheck(func(context.Context, domain.ProjectRecord) error { return &workplace.NoWorkBranchError{Place: onMain} })

	writes := ports.SpawnConfig{Kind: domain.KindWorker}
	refusal := service.placeInFolder(context.Background(), &writes, shop)
	var answer *apierr.Error
	if !errors.As(refusal, &answer) || answer.Code != "HARNESS_PROTECTED_BRANCH_LEASE" {
		test.Fatalf("a writing task got %v", refusal)
	}
	if answer.Details["branch"] != "main" || answer.Details["folder"] != `D:\Shop` {
		test.Errorf("the screen hears %v", answer.Details)
	}
	for name, config := range map[string]ports.SpawnConfig{
		"reads":            {Kind: domain.KindWorker, ReadOnly: true},
		"has its own copy": {Kind: domain.KindWorker, Branch: "feature/own"},
		"orchestrator":     {Kind: domain.KindOrchestrator},
	} {
		if placeError := service.placeInFolder(context.Background(), &config, shop); placeError != nil {
			test.Errorf("%s: refused with %v", name, placeError)
		}
	}
}
