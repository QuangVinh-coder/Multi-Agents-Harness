package controllers_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

// workplaceOfShop knows one project.
type workplaceOfShop struct {
	taskUndoSvc
	asked int
}

func (reader *workplaceOfShop) ReadWorkplace(_ context.Context, projectID domain.ProjectID) (controllers.HarnessWorkplaceResponse, bool, error) {
	reader.asked++
	return controllers.HarnessWorkplaceResponse{
		ProjectID: projectID, Folder: `D:\Shop`, TasksShareFolder: true, Branch: "work", BranchState: "named", UncommittedFiles: 7, FilesCounted: true,
		Sentence: "You work directly in the project folder `D:\\Shop`.", Waiting: []controllers.HarnessFolderWriterDTO{}, Copies: []controllers.HarnessTaskCopyDTO{},
	}, projectID == "shop", nil
}

const workplacePath = "/projects/shop/harness-workplace"

// The answer names folders of this computer, so only the user and the sessions of the same project may read it.
func TestHarnessWorkplace_TheUserAndTheSessionsOfTheProjectOnly(test *testing.T) {
	database := sqlitetest.MustOpen(test)
	orchestrator := addSession(test, database, "shop", domain.KindOrchestrator, false)
	stranger := addSession(test, database, "other", domain.KindOrchestrator, false)
	reader := &workplaceOfShop{}
	router := chi.NewRouter()
	router.Use(caller.Middleware)
	(&controllers.HarnessUnifiedRunsController{Service: reader, Store: database}).Register(router)
	fromSession := func(sessionID string) func(*http.Request) {
		return func(request *http.Request) { request.Header.Set(caller.Header, sessionID) }
	}
	for _, example := range []struct {
		name    string
		path    string
		who     func(*http.Request)
		status  int
		isAsked bool
	}{
		{"the user", workplacePath, func(*http.Request) {}, http.StatusOK, true},
		{"the orchestrator of the project", workplacePath, fromSession(orchestrator), http.StatusOK, true},
		{"a project that does not exist", "/projects/gone/harness-workplace", func(*http.Request) {}, http.StatusNotFound, true},
		{"the orchestrator of another project", workplacePath, fromSession(stranger), http.StatusForbidden, false},
		{"another device", workplacePath, func(request *http.Request) {
			*request = *request.WithContext(access.WithCaller(request.Context(), access.Caller{Kind: access.CallerDevice, ID: "phone"}))
		}, http.StatusForbidden, false},
		{"the local network", workplacePath, func(request *http.Request) {
			*request = *request.WithContext(requestscope.WithLAN(request.Context()))
		}, http.StatusNotFound, false},
	} {
		reader.asked = 0
		answer := doV2JSON(test, router, http.MethodGet, example.path, nil, example.who)
		if answer.Code != example.status || (reader.asked == 1) != example.isAsked {
			test.Errorf("%s: status %d after %d readings, want %d: %s", example.name, answer.Code, reader.asked, example.status, answer.Body.String())
		}
		if example.status != http.StatusOK {
			if strings.Contains(answer.Body.String(), "Shop") {
				test.Errorf("%s: the refusal names the folder", example.name)
			}
			continue
		}
		var place controllers.HarnessWorkplaceResponse
		if decodeError := json.Unmarshal(answer.Body.Bytes(), &place); decodeError != nil {
			test.Fatal(decodeError)
		}
		if place.Folder != `D:\Shop` || place.Branch != "work" || place.UncommittedFiles != 7 || place.Sentence == "" {
			test.Errorf("%s: got %+v", example.name, place)
		}
	}
}
