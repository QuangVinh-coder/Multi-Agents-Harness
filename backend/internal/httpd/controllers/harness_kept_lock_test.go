package controllers_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestHarnessReview_AKeptLockLeavesTheStartButtonFree reads what the app gets for a task whose run is over and whose worker could not
// be stopped. The app disables "Chạy Harness" as long as a run is at work, and that button is the way out of a closed folder.
func TestHarnessReview_AKeptLockLeavesTheStartButtonFree(test *testing.T) {
	background, now := context.Background(), time.Now().UTC()
	database := sqlitetest.MustOpen(test)
	if saveError := database.UpsertProject(background, domain.ProjectRecord{ID: "shop", Path: test.TempDir(), RegisteredAt: now}); saveError != nil {
		test.Fatal(saveError)
	}
	session, createError := database.CreateSession(background, domain.SessionRecord{
		ProjectID: "shop", Kind: domain.KindWorker, Harness: domain.HarnessCodex, CreatedAt: now, UpdatedAt: now,
		Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{Branch: "work", WorkspacePath: test.TempDir()},
	})
	if createError != nil {
		test.Fatal(createError)
	}
	router := chi.NewRouter()
	(&controllers.HarnessReviewController{Store: database, Coordinator: &harnessloop.Coordinator{Store: database}}).Register(router)
	type shownState struct {
		ActiveRunID    string `json:"activeRunId"`
		ActiveStage    string `json:"activeStage"`
		ReviewStatus   string `json:"reviewStatus"`
		NeedsYouReason string `json:"needsYouReason"`
	}
	show := func() shownState {
		test.Helper()
		answer := httptest.NewRecorder()
		router.ServeHTTP(answer, httptest.NewRequest(http.MethodGet, "/sessions/"+string(session.ID)+"/harness-review", nil))
		var body struct {
			State shownState `json:"state"`
		}
		if parseError := json.Unmarshal(answer.Body.Bytes(), &body); answer.Code != http.StatusOK || parseError != nil {
			test.Fatalf("status %d, %v: %s", answer.Code, parseError, answer.Body.String())
		}
		return body.State
	}

	_, lockError := database.AcquireHarnessRun(background, store.AcquireHarnessRunInput{
		SessionID: session.ID, RunID: "run-1", Stage: store.HarnessStageFix, Revision: "revision-1",
	})
	if lockError != nil {
		test.Fatal(lockError)
	}
	if atWork := show(); atWork.ActiveRunID != "run-1" {
		test.Errorf("a run at work is shown as %+v", atWork)
	}
	if _, keepError := database.KeepHarnessRunLock(background, session.ID, "run-1", "it does not listen"); keepError != nil {
		test.Fatal(keepError)
	}
	wanted := shownState{ActiveStage: "EXECUTOR_FIX", ReviewStatus: store.HarnessReviewStatusNeedsYou, NeedsYouReason: "it does not listen"}
	if kept := show(); kept != wanted {
		test.Errorf("a run whose worker goes on is shown as %+v, want %+v", kept, wanted)
	}
}
