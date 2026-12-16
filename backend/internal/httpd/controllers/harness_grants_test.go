package controllers_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessGrantsControllerLifecycle(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "p1", Path: "/tmp/p1", RegisteredAt: now,
	}); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p1",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: "/tmp/p1"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("seed session: %v", err)
	}
	sid := string(created.ID)

	r := chi.NewRouter()
	(&controllers.HarnessGrantsController{Svc: st}).Register(r)

	// 1. Upsert incomplete grant.
	putBody, _ := json.Marshal(map[string]string{
		"scope":     "backend/internal/httpd",
		"role":      "EXECUTOR",
		"model":     "",
		"ownerOlId": "",
		"phase":     "PHASE_2",
	})
	req := httptest.NewRequest(http.MethodPut, "/sessions/"+sid+"/harness-grant", bytes.NewReader(putBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("put incomplete grant status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 2. Approving incomplete Phase 2 grant returns 400.
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-grant/approve", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for incomplete phase 2 approval, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 3. Complete grant fields and approve -> APPROVED_WAITING_RUN.
	putBody, _ = json.Marshal(map[string]string{
		"scope":     "backend/internal/httpd/controllers/harness_grants.go",
		"role":      "EXECUTOR",
		"model":     "gpt-5.4",
		"ownerOlId": "OL-2026-12-08-C09",
		"phase":     "PHASE_2",
	})
	req = httptest.NewRequest(http.MethodPut, "/sessions/"+sid+"/harness-grant", bytes.NewReader(putBody))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("put complete grant status=%d body=%s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-grant/approve", bytes.NewBufferString(`{"note":"OK M1"}`))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("approve status=%d body=%s", rec.Code, rec.Body.String())
	}
	var approved store.HarnessGrant
	if err := json.Unmarshal(rec.Body.Bytes(), &approved); err != nil {
		t.Fatalf("decode approve body: %v", err)
	}
	if approved.ApprovalStatus != store.HarnessGrantApproved {
		t.Fatalf("expected APPROVED_WAITING_RUN, got %s", approved.ApprovalStatus)
	}

	// 4. Mark running -> RUNNING.
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-grant/mark-running", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("mark-running status=%d body=%s", rec.Code, rec.Body.String())
	}
	var running store.HarnessGrant
	if err := json.Unmarshal(rec.Body.Bytes(), &running); err != nil {
		t.Fatalf("decode mark-running body: %v", err)
	}
	if running.ApprovalStatus != store.HarnessGrantRunning {
		t.Fatalf("expected RUNNING, got %s", running.ApprovalStatus)
	}
}

func TestHarnessGrantsControllerAutoFillOLAndLiveModelSync(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "p-sync", Path: "/tmp/p-sync", RegisteredAt: now,
	}); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	if _, err := st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "agy",
		Model:     "gemini-4-hydrogen-medium",
		Effort:    "medium",
	}); err != nil {
		t.Fatalf("seed role config: %v", err)
	}
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p-sync",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: "/tmp/p-sync"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("seed session: %v", err)
	}
	sid := string(created.ID)

	r := chi.NewRouter()
	(&controllers.HarnessGrantsController{Svc: st}).Register(r)

	putBody, _ := json.Marshal(map[string]string{
		"scope":     "backend/internal/httpd",
		"role":      "EXECUTOR",
		"model":     "gpt-6.2-sol",
		"ownerOlId": "",
		"phase":     "PHASE_2",
	})
	req := httptest.NewRequest(http.MethodPut, "/sessions/"+sid+"/harness-grant", bytes.NewReader(putBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("put grant status=%d body=%s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/sessions/"+sid+"/harness-grant", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("get grant status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got store.HarnessGrant
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode get body: %v", err)
	}
	if got.Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected live synced model gemini-4-hydrogen-medium, got %q", got.Model)
	}

	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-grant/approve", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("approve status=%d body=%s", rec.Code, rec.Body.String())
	}
	var approved store.HarnessGrant
	if err := json.Unmarshal(rec.Body.Bytes(), &approved); err != nil {
		t.Fatalf("decode approve body: %v", err)
	}
	if approved.ApprovalStatus != store.HarnessGrantApproved {
		t.Fatalf("expected APPROVED_WAITING_RUN, got %s", approved.ApprovalStatus)
	}
	if !strings.HasPrefix(approved.OwnerOLID, "OL-") {
		t.Fatalf("expected auto-filled OL ID, got %q", approved.OwnerOLID)
	}
	if approved.Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected locked model gemini-4-hydrogen-medium, got %q", approved.Model)
	}
}
