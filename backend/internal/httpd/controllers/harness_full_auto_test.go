package controllers_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeFullAutoService struct {
	startErr error
	stopErr  error
	snap     store.HarnessFullAutoSnapshot
	input    harnessloop.StartFullAutoInput
}

func (f *fakeFullAutoService) Start(_ context.Context, in harnessloop.StartFullAutoInput) (store.HarnessFullAutoSnapshot, error) {
	if f.startErr != nil {
		return store.HarnessFullAutoSnapshot{}, f.startErr
	}
	f.input = in
	now := time.Now().UTC()
	f.snap = store.HarnessFullAutoSnapshot{
		Run: &store.HarnessFullAutoRun{
			ID:            "batch-http-1",
			ProjectID:     in.ProjectID,
			Mode:          in.Mode,
			DurationHours: 8,
			Status:        store.FullAutoStatusRunning,
			StartedAt:     now,
			TotalCount:    2,
			UpdatedAt:     now,
		},
		Items: []store.HarnessFullAutoItem{},
	}
	return f.snap, nil
}

func (f *fakeFullAutoService) Stop(_ context.Context, _ domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	if f.stopErr != nil {
		return store.HarnessFullAutoSnapshot{}, f.stopErr
	}
	if f.snap.Run != nil {
		f.snap.Run.Status = store.FullAutoStatusStopping
	}
	return f.snap, nil
}

func (f *fakeFullAutoService) GetLatest(_ context.Context, _ domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	return f.snap, nil
}

func TestHarnessFullAutoController_Endpoints(t *testing.T) {
	svc := &fakeFullAutoService{}
	ctrl := &controllers.HarnessFullAutoController{Service: svc}
	r := chi.NewRouter()
	ctrl.Register(r)

	// Start with timed mode
	body := bytes.NewBufferString(`{"mode":"timed","durationHours":8,"sessionIds":["task-a"]}`)
	req := httptest.NewRequest(http.MethodPost, "/projects/proj-1/harness-full-auto/start-selected", body)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	var resp controllers.FullAutoSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.NotNil(t, resp.Run)
	require.Equal(t, store.FullAutoStatusRunning, resp.Run.Status)
	require.Equal(t, "timed", resp.Run.Mode)
	require.Equal(t, []domain.SessionID{"task-a"}, svc.input.SessionIDs)
	for _, invalid := range []struct{ route, payload string }{
		{"start", `{"mode":"until_done","sessionIds":["task-a"]}`},
		{"start-selected", `{"mode":"until_done","sessionIds":[]}`},
	} {
		req := httptest.NewRequest(http.MethodPost, "/projects/proj-1/harness-full-auto/"+invalid.route, bytes.NewBufferString(invalid.payload))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusBadRequest, rec.Code)
	}

	// GET latest
	reqGet := httptest.NewRequest(http.MethodGet, "/projects/proj-1/harness-full-auto", nil)
	recGet := httptest.NewRecorder()
	r.ServeHTTP(recGet, reqGet)
	require.Equal(t, http.StatusOK, recGet.Code)

	// Duplicate start returns 409 HARNESS_FULL_AUTO_BUSY
	svc.startErr = store.ErrFullAutoBusy
	reqDup := httptest.NewRequest(http.MethodPost, "/projects/proj-1/harness-full-auto/start", bytes.NewBufferString(`{"mode":"until_done"}`))
	recDup := httptest.NewRecorder()
	r.ServeHTTP(recDup, reqDup)
	require.Equal(t, http.StatusConflict, recDup.Code)

	// Stop transitions to STOPPING
	reqStop := httptest.NewRequest(http.MethodPost, "/projects/proj-1/harness-full-auto/stop", nil)
	recStop := httptest.NewRecorder()
	r.ServeHTTP(recStop, reqStop)
	require.Equal(t, http.StatusOK, recStop.Code)
}
