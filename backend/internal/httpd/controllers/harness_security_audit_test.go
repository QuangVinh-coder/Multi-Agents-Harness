package controllers_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestEvidenceRegister_RejectsMissingFilePathTraversalAndReadOnlyToken(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)
	dataDir := t.TempDir()
	outsideDir := t.TempDir()

	const pid = domain.ProjectID("audit-ev-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}))

	worker1, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/ev-1", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	worker2, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/ev-2", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	// Prepare files outside workspace and a zero-byte file inside workspace.
	outsideSecret := filepath.Join(outsideDir, "outside_secret.txt")
	require.NoError(t, os.WriteFile(outsideSecret, []byte("top-secret-outside"), 0o644))
	siblingEscape := filepath.Join(filepath.Dir(worktree), "sibling_escape_audit.txt")
	require.NoError(t, os.WriteFile(siblingEscape, []byte("sibling-escape"), 0o644))
	t.Cleanup(func() { _ = os.Remove(siblingEscape) })

	zeroRel := "QA_Artifacts/empty.png"
	zeroAbs := filepath.Join(worktree, filepath.FromSlash(zeroRel))
	require.NoError(t, os.MkdirAll(filepath.Dir(zeroAbs), 0o755))
	require.NoError(t, os.WriteFile(zeroAbs, nil, 0o644))

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{
		Store:   st,
		DataDir: dataDir,
	}).Register(r)

	doReq := func(method, path string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
		t.Helper()
		var raw []byte
		if body != nil {
			var mErr error
			raw, mErr = json.Marshal(body)
			require.NoError(t, mErr)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for _, opt := range opts {
			opt(req)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	evEndpoint := "/sessions/" + string(worker1.ID) + "/harness-evidence"

	// 1. Nonexistent file MUST be rejected (no forged SHA-256 registration).
	rec := doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuild3DTechArt,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": "QA_Artifacts/nonexistent_shot.png",
		"sha256":   "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_FILE_NOT_FOUND")

	// 2. Zero-byte artifact MUST be rejected as corrupt.
	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuild3DTechArt,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": zeroRel,
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_CORRUPT")

	// 3. Relative path traversal (../) escaping workspace MUST be rejected.
	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuild3DTechArt,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": "../sibling_escape_audit.txt",
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE")

	// 4. Absolute path outside workspace MUST be rejected.
	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuild3DTechArt,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": outsideSecret,
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE")

	// 5. V2 Hinge 3: SPEC_QA tokens remain strictly forbidden from registering evidence;
	// QA_VERIFIER and RED_TEAM tokens bound to this session stamp producer="independent_qa"
	// and reject spoofed producer="harness_runner" with 403.
	validRel := "QA_Artifacts/real_playmode.png"
	validAbs := filepath.Join(worktree, filepath.FromSlash(validRel))
	validBytes := []byte("\x89PNG\r\n\x1a\nreal-playmode-bytes-audit")
	require.NoError(t, os.WriteFile(validAbs, validBytes, 0o644))
	sum := sha256.Sum256(validBytes)
	validSHA := hex.EncodeToString(sum[:])

	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuildGameplayUI,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": validRel,
		"sha256":   validSHA,
	}, func(req *http.Request) {
		roCaller := access.Caller{
			Kind: access.CallerToken,
			ID:   "tok-ro-SPEC_QA",
			Grant: &access.Grant{
				Level:    access.LevelOperate,
				Projects: []string{string(pid)},
				Harness: &access.HarnessScope{
					SessionID: string(worker1.ID),
					RunID:     "run-ro-1",
					Revision:  "rev-1",
					Role:      access.HarnessRoleSpecQA,
				},
			},
		}
		*req = *req.WithContext(access.WithCaller(req.Context(), roCaller))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, "SPEC_QA body=%s", rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN")

	for _, role := range []string{access.HarnessRoleQAVerifier, access.HarnessRoleRedTeam} {
		withRole := func(req *http.Request) {
			roCaller := access.Caller{
				Kind: access.CallerToken,
				ID:   "tok-ro-" + role,
				Grant: &access.Grant{
					Level:    access.LevelOperate,
					Projects: []string{string(pid)},
					Harness: &access.HarnessScope{
						SessionID: string(worker1.ID),
						RunID:     "run-ro-1",
						Revision:  "rev-1",
						Role:      role,
					},
				},
			}
			*req = *req.WithContext(access.WithCaller(req.Context(), roCaller))
		}
		// Spoofing harness_runner MUST return 403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN.
		rec = doReq(http.MethodPost, evEndpoint, map[string]any{
			"acId":     "AC-1",
			"guildId":  store.HarnessGuildGameplayUI,
			"kind":     store.HarnessEvidencePlaymodeScreenshot,
			"producer": store.HarnessEvidenceProducerHarnessRunner,
			"filePath": validRel,
			"sha256":   validSHA,
		}, withRole)
		require.Equal(t, http.StatusForbidden, rec.Code, "role=%s body=%s", role, rec.Body.String())
		require.Contains(t, rec.Body.String(), "EVIDENCE_PRODUCER_SPOOF_FORBIDDEN")

		// Valid registration by QA_VERIFIER / RED_TEAM stamps server-derived independent_qa.
		rec = doReq(http.MethodPost, evEndpoint, map[string]any{
			"acId":     "AC-1",
			"guildId":  store.HarnessGuildGameplayUI,
			"kind":     store.HarnessEvidencePlaymodeScreenshot,
			"filePath": validRel,
			"sha256":   validSHA,
		}, withRole)
		require.Equal(t, http.StatusOK, rec.Code, "role=%s body=%s", role, rec.Body.String())
		var qaEvResp controllers.RegisterHarnessEvidenceResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &qaEvResp))
		require.Equal(t, store.HarnessEvidenceProducerIndependentQA, qaEvResp.Artifact.Producer)
	}

	// 6. Another worker session cannot register evidence on worker1's behalf; LAN caller also blocked.
	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuildGameplayUI,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": validRel,
	}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(worker2.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_SESSION_MISMATCH")

	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuildGameplayUI,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": validRel,
	}, func(req *http.Request) {
		*req = *req.WithContext(requestscope.WithLAN(req.Context()))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "LAN_CONTROL_FORBIDDEN")

	// 7. Owning worker registers valid on-disk file -> 200 OK with matching SHA-256,
	// then GET .../harness-evidence/{evidenceId}/raw serves exact bytes on loopback and blocks LAN.
	rec = doReq(http.MethodPost, evEndpoint, map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuildGameplayUI,
		"kind":     store.HarnessEvidencePlaymodeScreenshot,
		"filePath": validRel,
		"sha256":   validSHA,
	}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(worker1.ID))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var regResp controllers.RegisterHarnessEvidenceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &regResp))
	require.Equal(t, validSHA, regResp.Artifact.SHA256)
	require.NotEmpty(t, regResp.Artifact.ID)

	rawURL := "/projects/" + string(pid) + "/harness-evidence/" + regResp.Artifact.ID + "/raw"
	rec = doReq(http.MethodGet, rawURL, nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "image/png", rec.Header().Get("Content-Type"))
	require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"))
	require.Equal(t, validBytes, rec.Body.Bytes())

	rec = doReq(http.MethodGet, rawURL, nil, func(req *http.Request) {
		*req = *req.WithContext(requestscope.WithLAN(req.Context()))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "LAN_CONTROL_FORBIDDEN")
}

func TestFullAutoController_BlocksAgentAndLAN(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	const pid = domain.ProjectID("audit-fa-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "go version", ""))

	for _, rc := range []store.UpsertRoleConfigInput{
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
	} {
		_, err := st.UpsertRoleConfig(ctx, rc)
		require.NoError(t, err)
	}

	worker, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/fa-security", WorkspacePath: worktree, Model: "gpt-6.2-sol"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	baseRev, _, err := harnessloop.ComputeWorktreeRevision(ctx, worktree)
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: worker.ID,
		Scope:     "README.md",
		Role:      "EXECUTOR",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "OL-FA-AUDIT-1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, worker.ID, "approved", baseRev)
	require.NoError(t, err)

	gateBlock := make(chan struct{})
	bc := cdc.NewBroadcaster()
	coord := &harnessloop.Coordinator{
		Store:       st,
		Broadcaster: bc,
		CDCSource:   st,
		DefaultInitialExecFn: func(runCtx context.Context, _ harnessloop.InitialExecRequest) error {
			select {
			case <-gateBlock:
			case <-runCtx.Done():
			}
			return nil
		},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	mgr := &harnessloop.UnifiedFullAutoCompat{
		Store:       st,
		Coordinator: coord,
	}
	t.Cleanup(func() {
		select {
		case <-gateBlock:
		default:
			close(gateBlock)
		}
		_, _ = mgr.Stop(context.Background(), pid)
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			snap, gErr := mgr.GetLatest(context.Background(), pid)
			if gErr != nil || snap.Run == nil ||
				(snap.Run.Status != store.FullAutoStatusRunning && snap.Run.Status != store.FullAutoStatusStopping) {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
	})

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessFullAutoController{Service: mgr}).Register(r)

	doCall := func(path, payload string, opts ...func(*http.Request)) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(payload))
		req.Header.Set("Content-Type", "application/json")
		for _, opt := range opts {
			opt(req)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	routes := []struct {
		name      string
		path      string
		apiPath   string
		body      string
		actionID  string
	}{
		{
			name:     "start",
			path:     "/projects/" + string(pid) + "/harness-full-auto/start",
			apiPath:  "/api/v1/projects/{projectId}/harness-full-auto/start",
			body:     `{"mode":"until_done"}`,
			actionID: "harness.full-auto.start",
		},
		{
			name:     "start-selected",
			path:     "/projects/" + string(pid) + "/harness-full-auto/start-selected",
			apiPath:  "/api/v1/projects/{projectId}/harness-full-auto/start-selected",
			body:     `{"mode":"until_done","sessionIds":["` + string(worker.ID) + `"]}`,
			actionID: "harness.full-auto.start-selected",
		},
		{
			name:     "stop",
			path:     "/projects/" + string(pid) + "/harness-full-auto/stop",
			apiPath:  "/api/v1/projects/{projectId}/harness-full-auto/stop",
			body:     `{}`,
			actionID: "harness.full-auto.stop",
		},
	}

	operateGrant, err := access.NewGrant(access.LevelOperate, []string{string(pid)}, time.Time{})
	require.NoError(t, err)
	roHarnessGrant := access.Grant{
		Level:    access.LevelOperate,
		Projects: []string{string(pid)},
		Harness: &access.HarnessScope{
			SessionID: string(worker.ID),
			RunID:     "run-qa-1",
			Revision:  baseRev,
			Role:      access.HarnessRoleQAVerifier,
		},
	}

	for _, tc := range routes {
		// 1. Agent session caller (fromAgent via X-AO-Caller-Session) MUST return 403.
		rec := doCall(tc.path, tc.body, func(req *http.Request) {
			req.Header.Set(caller.Header, string(worker.ID))
		})
		require.Equal(t, http.StatusForbidden, rec.Code, "%s agent session: %s", tc.name, rec.Body.String())
		require.Contains(t, rec.Body.String(), "APPROVAL_REQUIRES_USER")

		// 2. Agent browser capability header (fromAgent) MUST return 403.
		rec = doCall(tc.path, tc.body, func(req *http.Request) {
			req.Header.Set("X-AO-Browser-Capability", "cap-agent-test")
		})
		require.Equal(t, http.StatusForbidden, rec.Code, "%s agent browser cap: %s", tc.name, rec.Body.String())
		require.Contains(t, rec.Body.String(), "APPROVAL_REQUIRES_USER")

		// 3. LAN request MUST return 403 LAN_CONTROL_FORBIDDEN.
		rec = doCall(tc.path, tc.body, func(req *http.Request) {
			*req = *req.WithContext(requestscope.WithLAN(req.Context()))
		})
		require.Equal(t, http.StatusForbidden, rec.Code, "%s LAN: %s", tc.name, rec.Body.String())
		require.Contains(t, rec.Body.String(), "LAN_CONTROL_FORBIDDEN")

		// 4. Access catalog enforces LevelManage so operate agent bearer tokens and Harness reviewer tokens are refused.
		action, found := access.ActionForRoute(http.MethodPost, tc.apiPath)
		require.True(t, found, "catalog missing %s", tc.apiPath)
		require.Equal(t, tc.actionID, action.ID)
		require.Equal(t, access.LevelManage, action.Level)
		refusal := operateGrant.Check(action, string(pid), true)
		require.NotNil(t, refusal, "operate token must be refused for %s", tc.name)
		require.Equal(t, access.ReasonLevel, refusal.Reason)
		roRefusal := roHarnessGrant.Check(action, string(pid), true)
		require.NotNil(t, roRefusal, "harness reviewer token must be refused for %s", tc.name)
		require.Equal(t, access.ReasonCatalog, roRefusal.Reason)
	}

	// 5. Loopback Owner is allowed on start-selected and stop!
	rec := doCall(routes[1].path, routes[1].body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var started controllers.FullAutoSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &started))
	require.NotNil(t, started.Run)
	require.Equal(t, store.FullAutoStatusRunning, started.Run.Status)

	rec = doCall(routes[2].path, routes[2].body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var stopped controllers.FullAutoSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &stopped))
	require.NotNil(t, stopped.Run)
	require.Contains(t, []string{store.FullAutoStatusStopping, store.FullAutoStatusStopped, store.FullAutoStatusCompleted}, stopped.Run.Status)
}
