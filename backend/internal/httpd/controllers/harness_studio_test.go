package controllers_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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

func TestHarnessStudioController_FullRESTAndSecurityBoundaries(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	const pid = domain.ProjectID("studio-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(pid), Path: worktree, RegisteredAt: now,
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "go version", "go version"))

	orchSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/studio-orch", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	workerSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/studio-worker", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	_, err = st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeSession,
		ScopeID:   string(workerSess.ID),
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6.2-sol",
	})
	require.NoError(t, err)
	_, err = st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeProject,
		ScopeID:   string(pid),
		Role:      "TESTER",
		Provider:  "agy",
		Model:     "gemini-4-carbon-high",
	})
	require.NoError(t, err)

	bc := cdc.NewBroadcaster()
	coord := &harnessloop.Coordinator{
		Store:       st,
		Broadcaster: bc,
		CDCSource:   st,
	}

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessReviewController{
		Store:       st,
		Coordinator: coord,
		Events:      bc,
		CDCSource:   st,
	}).Register(r)
	(&controllers.HarnessStudioController{
		Store: st,
	}).Register(r)

	doJSON := func(method, path string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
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

	// 1. Default policy is MANUAL_GRANTS; Orchestrator DAG upsert is blocked with 403 APPROVAL_REQUIRES_USER.
	rec := doJSON(http.MethodGet, "/projects/"+string(pid)+"/harness-policy", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var pol store.HarnessProjectPolicy
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &pol))
	require.Equal(t, store.HarnessAutonomyManualGrants, pol.AutonomyMode)

	dagPayload := map[string]any{
		"batchId": "batch-unity-1",
		"nodes": []map[string]any{
			{
				"id":                "node-3d-1",
				"phaseNo":           3,
				"phaseKind":         "SPECIALIST_EXEC",
				"guildId":           "03",
				"title":             "Build hero prop",
				"taskPrompt":        "Model hero prop with single root LODGroup",
				"allowedFilesScope": "Assets/Art/**",
				"sessionId":         string(workerSess.ID),
			},
		},
	}
	rec = doJSON(http.MethodPost, "/projects/"+string(pid)+"/harness-dag", dagPayload, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	// 2. Owner enables ZERO_TOUCH_DEV_LEASE + unity-3d-studio; agents STILL cannot mutate autonomy_mode!
	rec = doJSON(http.MethodPut, "/projects/"+string(pid)+"/harness-policy", map[string]any{
		"autonomyMode":        store.HarnessAutonomyZeroTouchDevLease,
		"workspaceMode":       store.HarnessWorkspaceModeInPlaceBranchLease,
		"verificationProfile": store.HarnessVerificationProfileUnity3DStudio,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &pol))
	require.Equal(t, store.HarnessAutonomyZeroTouchDevLease, pol.AutonomyMode)
	require.Contains(t, pol.IgnoreGlobs, "Library/**")
	require.Contains(t, pol.ProtectedBranches, "main")

	// Orchestrator attempting to change autonomy_mode / policy MUST be rejected 403!
	rec = doJSON(http.MethodPut, "/projects/"+string(pid)+"/harness-policy", map[string]any{
		"autonomyMode": store.HarnessAutonomyManualGrants,
	}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	// 3. Under ZERO_TOUCH_DEV_LEASE, loopback project Orchestrator can upsert DAG, while Worker and LAN remain blocked!
	rec = doJSON(http.MethodPost, "/projects/"+string(pid)+"/harness-dag", dagPayload, func(req *http.Request) {
		req.Header.Set(caller.Header, string(workerSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rec = doJSON(http.MethodPost, "/projects/"+string(pid)+"/harness-dag", dagPayload, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
		*req = *req.WithContext(requestscope.WithLAN(req.Context()))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rec = doJSON(http.MethodPost, "/projects/"+string(pid)+"/harness-dag", dagPayload, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = doJSON(http.MethodGet, "/projects/"+string(pid)+"/harness-dag/latest", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var dagSnap controllers.HarnessProductionDAGSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &dagSnap))
	require.Equal(t, "batch-unity-1", dagSnap.BatchID)
	require.Len(t, dagSnap.Nodes, 1)
	require.Equal(t, store.HarnessGuild3DTechArt, dagSnap.Nodes[0].GuildID)

	// 4. 12 Studio Guilds list & project override
	rec = doJSON(http.MethodGet, "/projects/"+string(pid)+"/harness-guilds", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var guildsResp controllers.ListHarnessStudioGuildsResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &guildsResp))
	require.Len(t, guildsResp.Guilds, 12)

	rec = doJSON(http.MethodPut, "/projects/"+string(pid)+"/harness-guilds", map[string]any{
		"guildId":               store.HarnessGuild3DTechArt,
		"provider":              "codex",
		"model":                 "gpt-6.2-sol",
		"requiredEvidenceKinds": []string{store.HarnessEvidenceContactSheet6View},
		"fallbacks": []map[string]string{
			{"provider": "agy", "model": "gemini-4-carbon-high", "effort": "high"},
		},
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	// 5. Phase 2 SPEC_QA role-bound contract-submit
	baseRev, _, err := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, worktree, pol.IgnoreGlobs)
	require.NoError(t, err)
	specQACaller := access.Caller{
		Kind: access.CallerToken,
		ID:   "tok-specqa",
		Grant: &access.Grant{
			Level:    access.LevelOperate,
			Projects: []string{string(pid)},
			Harness: &access.HarnessScope{
				SessionID: string(workerSess.ID),
				RunID:     "run-specqa-1",
				Revision:  baseRev,
				Role:      access.HarnessRoleSpecQA,
			},
		},
	}
	qaCaller := access.Caller{
		Kind: access.CallerToken,
		ID:   "tok-qa",
		Grant: &access.Grant{
			Level:    access.LevelOperate,
			Projects: []string{string(pid)},
			Harness: &access.HarnessScope{
				SessionID: string(workerSess.ID),
				RunID:     "run-specqa-1",
				Revision:  baseRev,
				Role:      access.HarnessRoleQAVerifier,
			},
		},
	}
	contractBody := map[string]any{
		"id":               "qc-hero-prop-1",
		"runId":            "run-specqa-1",
		"expectedRevision": baseRev,
		"batchId":          "batch-unity-1",
		"normalizedBrief":  "Hero prop 3D asset with verified contact sheet",
		"acceptanceCriteria": []map[string]any{
			{
				"id":                   "AC-1",
				"guildId":              store.HarnessGuild3DTechArt,
				"title":                "6-view contact sheet",
				"mandatory":            true,
				"requiredEvidenceKind": store.HarnessEvidenceContactSheet6View,
			},
		},
		"architectProvider": "agy",
		"architectModel":    "gemini-4-carbon-high",
	}
	// Wrong role token (QA_VERIFIER) on contract-submit -> 403!
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/contract-submit", contractBody, func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), qaCaller))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	// SPEC_QA token on contract-submit -> 200 OK!
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/contract-submit", contractBody, func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), specQACaller))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = doJSON(http.MethodGet, "/sessions/"+string(workerSess.ID)+"/harness-contract", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	// 6. Evidence registration with on-disk SHA-256 verification
	artRel := "QA_Artifacts/contact_sheet.png"
	artAbs := filepath.Join(worktree, filepath.FromSlash(artRel))
	require.NoError(t, os.MkdirAll(filepath.Dir(artAbs), 0o755))
	pngBytes := []byte("\x89PNG\r\n\x1a\nfake-contact-sheet-payload")
	require.NoError(t, os.WriteFile(artAbs, pngBytes, 0o644))
	sum := sha256.Sum256(pngBytes)
	expectedSHA := hex.EncodeToString(sum[:])

	// Mismatched SHA-256 -> 409 Conflict
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-evidence", map[string]any{
		"acId":             "AC-1",
		"guildId":          store.HarnessGuild3DTechArt,
		"kind":             store.HarnessEvidenceContactSheet6View,
		"filePath":         artRel,
		"sha256":           "0000000000000000000000000000000000000000000000000000000000000000",
		"verifiedRevision": baseRev,
	})
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	// Valid registration (auto-computes & matches on-disk SHA-256)
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-evidence", map[string]any{
		"acId":             "AC-1",
		"guildId":          store.HarnessGuild3DTechArt,
		"kind":             store.HarnessEvidenceContactSheet6View,
		"filePath":         artRel,
		"metrics":          map[string]any{"triangles": 4200},
		"verifiedRevision": baseRev,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var regEvResp controllers.RegisterHarnessEvidenceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &regEvResp))
	require.Equal(t, expectedSHA, regEvResp.Artifact.SHA256)

	// 7. Protected branch guard + Fix #8 + ZERO_TOUCH_DEV_LEASE + Fix #10 on harness-review/run & qa-submit
	// On protected branch (master/main), IN_PLACE_BRANCH_LEASE must fail closed with 409 HARNESS_PROTECTED_BRANCH_LEASE!
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/run", map[string]any{
		"scope": "README.md",
	}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_PROTECTED_BRANCH_LEASE")

	// Switch repo off protected branch onto feat/studio-worker, and verify unbounded scope "**" fails closed with 400 HARNESS_GRANT_SCOPE_UNBOUNDED!
	checkoutOut, checkoutErr := exec.Command("git", "-C", worktree, "checkout", "-b", "feat/studio-worker").CombinedOutput()
	require.NoError(t, checkoutErr, string(checkoutOut))

	unboundedSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/studio-worker", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	rec = doJSON(http.MethodPost, "/sessions/"+string(unboundedSess.ID)+"/harness-review/run", map[string]any{
		"scope": "**",
	}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_GRANT_SCOPE_UNBOUNDED")

	// Fix #10 verifies ScopeType=="SESSION" model ("gpt-6.2-sol") was seeded on workerSess's grant!
	seededGrant, err := st.GetHarnessGrant(ctx, workerSess.ID)
	require.NoError(t, err)
	require.Equal(t, "gpt-6.2-sol", seededGrant.Model)

	// Recompute worktree revision after evidence file creation on feat/studio-worker and register evidence for that revision.
	curRev, _, err := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, worktree, pol.IgnoreGlobs)
	require.NoError(t, err)
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-evidence", map[string]any{
		"acId":             "AC-1",
		"guildId":          store.HarnessGuild3DTechArt,
		"kind":             store.HarnessEvidenceContactSheet6View,
		"filePath":         artRel,
		"metrics":          map[string]any{"triangles": 4200},
		"verifiedRevision": curRev,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &regEvResp))

	// Update grant scope to bounded "README.md" and trigger review via Orchestrator under ZERO_TOUCH_DEV_LEASE:
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:         workerSess.ID,
		Scope:             "README.md",
		Role:              "EXECUTOR",
		Model:             seededGrant.Model,
		Phase:             store.HarnessPhase2,
		GuildID:           store.HarnessGuild3DTechArt,
		DAGNodeID:         "node-3d-1",
		QualityContractID: "qc-hero-prop-1",
	})
	require.NoError(t, err)

	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var runSnap controllers.HarnessReviewSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &runSnap))
	require.Equal(t, "QA_REVIEW", runSnap.State.ActiveStage)
	require.NotEmpty(t, runSnap.State.EvidenceArtifacts)

	// Record realAppVerifiedRevision on the active QA round and submit QA_FAIL with Line, Suggestion, EvidenceArtifacts, AttackVector, PoCSteps (Fix #10)!
	require.NoError(t, st.RecordHarnessRealAppVerification(ctx, workerSess.ID, runSnap.State.ActiveQARoundID, runSnap.State.CurrentRevision))
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/qa-submit", map[string]any{
		"runId":            runSnap.State.ActiveRunID,
		"qaRoundId":        runSnap.State.ActiveQARoundID,
		"expectedRevision": runSnap.State.CurrentRevision,
		"status":           "QA_FAIL",
		"summary":          "Seam normal mismatch on collar",
		"findings": []map[string]any{
			{
				"acId":              "AC-1",
				"guildId":           store.HarnessGuild3DTechArt,
				"scope":             "README.md",
				"line":              42,
				"severity":          "MAJOR",
				"message":           "Collar split normal seam",
				"evidence":          "Visible seam in view 3",
				"suggestion":        "Preserve custom split normals on FBX import",
				"attackVector":      "camera-closeup-view3",
				"pocSteps":          []string{"Open contact_sheet.png", "Inspect top-right quadrant"},
				"evidenceArtifacts": []string{regEvResp.Artifact.ID},
			},
		},
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var afterQA controllers.HarnessReviewSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &afterQA))
	require.Equal(t, runSnap.State.CurrentRevision, afterQA.State.RealAppVerifiedRevision)
	lastRound := afterQA.Rounds[len(afterQA.Rounds)-1]
	require.Equal(t, runSnap.State.CurrentRevision, lastRound.RealAppVerifiedRevision)
	require.Len(t, lastRound.Findings, 1)
	gotFinding := lastRound.Findings[0]
	require.Equal(t, 42, gotFinding.Line)
	require.Equal(t, "Preserve custom split normals on FBX import", gotFinding.Suggestion)
	require.Equal(t, "camera-closeup-view3", gotFinding.AttackVector)
	require.Equal(t, []string{"Open contact_sheet.png", "Inspect top-right quadrant"}, gotFinding.PoCSteps)
	require.Equal(t, []string{regEvResp.Artifact.ID}, gotFinding.EvidenceArtifacts)

	// 8. Phase 5 Black-Box RED_TEAM role-bound redteam-submit
	redTeamRound, err := st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID:        workerSess.ID,
		RunID:            "run-redteam-1",
		Stage:            store.HarnessStageRedTeam,
		Revision:         baseRev,
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	require.NoError(t, err)

	redTeamCaller := access.Caller{
		Kind: access.CallerToken,
		ID:   "tok-redteam",
		Grant: &access.Grant{
			Level:    access.LevelOperate,
			Projects: []string{string(pid)},
			Harness: &access.HarnessScope{
				SessionID: string(workerSess.ID),
				RunID:     "run-redteam-1",
				Revision:  baseRev,
				Role:      access.HarnessRoleRedTeam,
			},
		},
	}

	// REDTEAM_FAIL without reproducible PoC steps -> 400 HARNESS_REDTEAM_POC_REQUIRED
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/redteam-submit", map[string]any{
		"runId":            "run-redteam-1",
		"qaRoundId":        redTeamRound.ID,
		"expectedRevision": baseRev,
		"status":           "REDTEAM_FAIL",
		"summary":          "Theoretical issue without PoC",
		"findings": []map[string]any{
			{"acId": "RT-1", "scope": "rpc", "message": "No PoC", "evidence": "Guess"},
		},
	}, func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), redTeamCaller))
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_REDTEAM_POC_REQUIRED")

	// REDTEAM_FAIL with reproducible attackVector + pocSteps -> 200 OK
	rec = doJSON(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-review/redteam-submit", map[string]any{
		"runId":            "run-redteam-1",
		"qaRoundId":        redTeamRound.ID,
		"expectedRevision": baseRev,
		"status":           "REDTEAM_FAIL",
		"summary":          "Reproducible negative currency exploit",
		"findings": []map[string]any{
			{
				"id":           "RT-1",
				"guildId":      store.HarnessGuildNetcodeBackend,
				"scope":        "127.0.0.1:19090/purchase",
				"line":         17,
				"severity":     "CRITICAL",
				"message":      "Negative quantity credits gold",
				"evidence":     "Balance increased by 500",
				"suggestion":   "Reject qty <= 0 before DB tx",
				"attackVector": "POST /purchase {\"qty\":-5}",
				"pocSteps":     []string{"POST /purchase with qty=-5", "Observe gold delta +500"},
			},
		},
	}, func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), redTeamCaller))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var afterRT controllers.HarnessReviewSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &afterRT))
	require.Equal(t, store.HarnessReviewStatusRedTeamFail, afterRT.State.ReviewStatus)
	rtRound := afterRT.Rounds[len(afterRT.Rounds)-1]
	require.Len(t, rtRound.Findings, 1)
	require.Equal(t, "POST /purchase {\"qty\":-5}", rtRound.Findings[0].AttackVector)
	require.Len(t, rtRound.Findings[0].PoCSteps, 2)

	// 9. Experience Memories seed from canonical .harness/seed/operational_pitfalls_9.json + leases list
	rec = doJSON(http.MethodPost, "/projects/"+string(pid)+"/harness-experience/seed", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var seedResp controllers.SeedHarnessExperienceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &seedResp))
	require.Equal(t, 9, len(seedResp.Memories))

	rec = doJSON(http.MethodGet, "/projects/"+string(pid)+"/harness-experience/guild.pipeline_tooling", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var expList controllers.ListHarnessExperienceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &expList))
	require.NotEmpty(t, expList.Memories)

	_, err = st.AcquireHarnessResourceLease(ctx, store.AcquireHarnessResourceLeaseInput{
		ResourceKey:     store.HarnessResourceKeyGPUHost,
		ProjectID:       pid,
		HolderSessionID: workerSess.ID,
		HolderRunID:     "run-lease-1",
		BranchName:      "feat/studio-worker",
		TTL:             5 * time.Minute,
	})
	require.NoError(t, err)
	rec = doJSON(http.MethodGet, "/projects/"+string(pid)+"/harness-leases", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var leasesResp controllers.ListHarnessResourceLeasesResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &leasesResp))
	require.Len(t, leasesResp.Leases, 1)
	require.Equal(t, store.HarnessResourceKeyGPUHost, leasesResp.Leases[0].ResourceKey)
}

type fakeStudioDAGRunner struct {
	startCalls []controllers.RunHarnessStudioDAGInput
	startState harnessloop.StudioDAGBatchRunState
	startErr   error
	waitState  harnessloop.StudioDAGBatchRunState
	waitErr    error
	getState   harnessloop.StudioDAGBatchRunState
	getOK      bool
	getErr     error
}

func (f *fakeStudioDAGRunner) StartBatchRun(_ context.Context, in controllers.RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error) {
	f.startCalls = append(f.startCalls, in)
	if f.startErr != nil {
		return f.startState, f.startErr
	}
	return f.startState, nil
}

func (f *fakeStudioDAGRunner) GetBatchRunState(_ context.Context, _ domain.ProjectID, _ string) (harnessloop.StudioDAGBatchRunState, bool, error) {
	return f.getState, f.getOK, f.getErr
}

func (f *fakeStudioDAGRunner) WaitBatchRun(_ context.Context, _ string) (harnessloop.StudioDAGBatchRunState, error) {
	if f.waitErr != nil {
		return f.waitState, f.waitErr
	}
	return f.waitState, nil
}

func TestHarnessStudioController_RunProjectDAG(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)
	worktree := initReviewControllerRepo(t)

	const pid = domain.ProjectID("studio-dag-run-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(pid), Path: worktree, RegisteredAt: now,
	}))
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "other-proj", Path: worktree, RegisteredAt: now,
	}))
	orchSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/dag-orch", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	workerSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/dag-worker", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	otherOrchSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: domain.ProjectID("other-proj"),
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/other", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	_, err = st.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-run-1", []store.UpsertHarnessProductionDAGNodeInput{
		{
			ID:                "n-art",
			BatchID:           "batch-run-1",
			ProjectID:         pid,
			SessionID:         workerSess.ID,
			PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         "SPECIALIST_EXEC",
			GuildID:           store.HarnessGuild3DTechArt,
			Title:             "Hero model",
			TaskPrompt:        "Model hero asset with verified contact sheet",
			AllowedFilesScope: "Assets/Art/**",
			SeqOrder:          1,
		},
	})
	require.NoError(t, err)

	finishedAt := now.Add(2 * time.Second)
	runner := &fakeStudioDAGRunner{
		startState: harnessloop.StudioDAGBatchRunState{
			ProjectID:        pid,
			BatchID:          "batch-run-1",
			Status:           harnessloop.StudioDAGBatchStatusRunning,
			CurrentPhase:     store.HarnessDAGPhaseNoSpecialistExec,
			TotalNodes:       3,
			DoneCount:        1,
			QuarantinedCount: 0,
			BlockedCount:     0,
			DoneNodes:        []string{"n-art"},
			RunningNodes:     []string{"n-rig"},
			PendingNodes:     []string{"n-anim"},
			StartedAt:        now,
			UpdatedAt:        now,
		},
		waitState: harnessloop.StudioDAGBatchRunState{
			ProjectID:        pid,
			BatchID:          "batch-run-1",
			Status:           harnessloop.StudioDAGBatchStatusCompletedWithQuarantine,
			CurrentPhase:     store.HarnessDAGPhaseNoReleaseDistill,
			CompletedPhase:   store.HarnessDAGPhaseNoReleaseDistill,
			TotalNodes:       3,
			DoneCount:        1,
			QuarantinedCount: 1,
			BlockedCount:     1,
			DoneNodes:        []string{"n-art"},
			QuarantinedNodes: []string{"n-rig"},
			BlockedNodes:     []string{"n-anim"},
			StartedAt:        now,
			UpdatedAt:        finishedAt,
			FinishedAt:       &finishedAt,
		},
		getOK: true,
	}
	runner.getState = runner.startState

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{
		Store:     st,
		DAGRunner: runner,
	}).Register(r)

	doReq := func(method, path string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, mErr := json.Marshal(body)
			require.NoError(t, mErr)
			reader = bytes.NewReader(raw)
		}
		req := httptest.NewRequest(method, path, reader)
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

	// 1. Default MANUAL_GRANTS: Orchestrator blocked 403, Owner starts async 202 Accepted (including chunked body ContentLength=-1).
	rec := doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	chunkedBody := io.NopCloser(bytes.NewBufferString(`{"quarantineOnStuck":true,"maxParallel":2}`))
	chunkedReq := httptest.NewRequest(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", chunkedBody)
	chunkedReq.ContentLength = -1
	chunkedReq.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, chunkedReq)
	require.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String())
	var acceptedDTO controllers.HarnessStudioDAGBatchRunDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &acceptedDTO))
	require.Equal(t, "batch-run-1", acceptedDTO.BatchID)
	require.Equal(t, harnessloop.StudioDAGBatchStatusRunning, acceptedDTO.Status)
	require.Equal(t, 3, acceptedDTO.TotalNodes)
	require.Equal(t, 1, acceptedDTO.DoneNodes)
	require.Len(t, runner.startCalls, 1)
	require.NotNil(t, runner.startCalls[0].QuarantineOnStuck)
	require.True(t, *runner.startCalls[0].QuarantineOnStuck)
	require.Equal(t, 2, runner.startCalls[0].MaxParallel)

	// 2. wait=true returns 200 OK with completed quarantined summary; GET /run & GET /{batchId} expose live run state.
	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{"wait": true})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var waitedDTO controllers.HarnessStudioDAGBatchRunDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &waitedDTO))
	require.Equal(t, harnessloop.StudioDAGBatchStatusCompletedWithQuarantine, waitedDTO.Status)
	require.Equal(t, 1, waitedDTO.QuarantinedNodes)
	require.Equal(t, 1, waitedDTO.BlockedNodes)
	require.Equal(t, []string{"n-rig"}, waitedDTO.QuarantinedNodeIDs)
	require.Equal(t, []string{"n-anim"}, waitedDTO.BlockedNodeIDs)

	runner.getState = runner.waitState
	rec = doReq(http.MethodGet, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var statusDTO controllers.HarnessStudioDAGBatchRunDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &statusDTO))
	require.Equal(t, harnessloop.StudioDAGBatchStatusCompletedWithQuarantine, statusDTO.Status)

	rec = doReq(http.MethodGet, "/projects/"+string(pid)+"/harness-dag/batch-run-1", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var snapDTO controllers.HarnessProductionDAGSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapDTO))
	require.Equal(t, harnessloop.StudioDAGBatchStatusCompletedWithQuarantine, snapDTO.BatchRunStatus)
	require.NotNil(t, snapDTO.BatchRun)
	require.Equal(t, []string{"n-rig"}, snapDTO.QuarantinedNodes)
	require.Equal(t, []string{"n-anim"}, snapDTO.BlockedNodes)

	// 3. 409 Busy & 409 Protected Branch mappings.
	runner.startErr = harnessloop.ErrStudioDAGBatchBusy
	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{})
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_STUDIO_DAG_BATCH_BUSY")

	runner.startErr = store.ErrHarnessProtectedBranchLease
	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{})
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_PROTECTED_BRANCH_LEASE")
	runner.startErr = nil

	// 4. Enable ZERO_TOUCH_DEV_LEASE: loopback project Orchestrator allowed (202), worker / other-project Orchestrator / LAN blocked (403).
	_, err = st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)

	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(workerSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(otherOrchSess.ID))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
		*req = *req.WithContext(requestscope.WithLAN(req.Context()))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "LAN_CONTROL_FORBIDDEN")

	rec = doReq(http.MethodPost, "/projects/"+string(pid)+"/harness-dag/batch-run-1/run", map[string]any{}, func(req *http.Request) {
		req.Header.Set(caller.Header, string(orchSess.ID))
	})
	require.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String())
}

func TestHarnessStudioController_EvidenceRawServingAndSecurity(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)
	worktree := initReviewControllerRepo(t)
	dataDir := t.TempDir()
	outsideDir := t.TempDir()

	const pid = domain.ProjectID("studio-raw-ev-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(pid), Path: worktree, RegisteredAt: now,
	}))
	workerSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/raw-ev", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	// 1. Workspace PNG artifact
	pngBytes := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde")
	pngRel := filepath.Join("QA_Artifacts", "hero_6view.png")
	require.NoError(t, os.MkdirAll(filepath.Join(worktree, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(worktree, pngRel), pngBytes, 0o644))
	pngArt, err := st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        workerSess.ID,
		RunID:            "run-raw-1",
		Kind:             "contact_sheet_6view",
		FilePath:         filepath.ToSlash(pngRel),
		SHA256:           sha256HexBytes(pngBytes),
		VerifiedRevision: "rev-1",
	})
	require.NoError(t, err)

	// 2. Red-Team PoC artifact inside <DataDir>/studio-redteam-pocs/
	pocDir := filepath.Join(dataDir, "studio-redteam-pocs")
	require.NoError(t, os.MkdirAll(pocDir, 0o755))
	pocPath := filepath.Join(pocDir, "poc_1.json")
	pocBytes := []byte(`{"exploit":"ok","delta":500}`)
	require.NoError(t, os.WriteFile(pocPath, pocBytes, 0o644))
	pocArt, err := st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        domain.SessionID("studio-redteam-batch-1"),
		RunID:            "studio-redteam-batch-1",
		Kind:             "redteam_poc",
		FilePath:         pocPath,
		SHA256:           sha256HexBytes(pocBytes),
		VerifiedRevision: "rev-1",
	})
	require.NoError(t, err)

	// 3. Outside-root artifact (must be blocked by path containment!)
	outsideFile := filepath.Join(outsideDir, "secret.txt")
	require.NoError(t, os.WriteFile(outsideFile, []byte("top-secret"), 0o644))
	outsideArt, err := st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        workerSess.ID,
		RunID:            "run-raw-1",
		Kind:             "playmode_screenshot",
		FilePath:         outsideFile,
		SHA256:           sha256HexBytes([]byte("top-secret")),
		VerifiedRevision: "rev-1",
	})
	require.NoError(t, err)

	r := chi.NewRouter()
	(&controllers.HarnessStudioController{
		Store:   st,
		DataDir: dataDir,
	}).Register(r)

	// Project raw endpoint serves PNG with image/png + nosniff.
	req := httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-evidence/"+pngArt.ID+"/raw", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "image/png", rec.Header().Get("Content-Type"))
	require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"))
	require.Equal(t, pngBytes, rec.Body.Bytes())

	// Session raw endpoint serves the same PNG cleanly.
	req = httptest.NewRequest(http.MethodGet, "/sessions/"+string(workerSess.ID)+"/harness-evidence/"+pngArt.ID+"/raw", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, pngBytes, rec.Body.Bytes())

	// Project raw endpoint serves Red-Team PoC from <DataDir>/studio-redteam-pocs/.
	req = httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-evidence/"+pocArt.ID+"/raw", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Header().Get("Content-Type"), "application/json")
	require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"))
	require.Equal(t, pocBytes, rec.Body.Bytes())

	// Cross-project lookup -> 404.
	req = httptest.NewRequest(http.MethodGet, "/projects/other-proj/harness-evidence/"+pngArt.ID+"/raw", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusNotFound, rec.Code)

	// Outside-root path -> 403 HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE.
	req = httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-evidence/"+outsideArt.ID+"/raw", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE")

	// LAN request -> 403 LAN_CONTROL_FORBIDDEN (never expose raw files over LAN).
	req = httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-evidence/"+pngArt.ID+"/raw", nil)
	req = req.WithContext(requestscope.WithLAN(req.Context()))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "LAN_CONTROL_FORBIDDEN")
}

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestEvidenceRegister_StampsLivePostEditRevisionOverStaleReviewState(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)
	projRoot := initReviewControllerRepo(t)
	staleSessionWT := initReviewControllerRepo(t)

	const pid = domain.ProjectID("studio-live-rev-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(pid), Path: projRoot, RegisteredAt: now,
	}))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGoDaemon,
		IgnoreGlobs:         []string{"Temp/**"},
	})
	require.NoError(t, err)

	baseRev, _, err := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, projRoot, []string{"Temp/**", "Library/AntigravityBridgeV2/**"})
	require.NoError(t, err)
	require.NotEmpty(t, baseRev)

	workerSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		// Intentionally point session metadata at a different path to verify IN_PLACE_BRANCH_LEASE prefers proj.Path.
		Metadata:  domain.SessionMetadata{Branch: "dev-e2e", WorkspacePath: staleSessionWT},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	// Seed a stale review state holding pre-edit baseRev (simulating INITIAL_EXEC before LINT_TEST updates CurrentRevision).
	_, err = st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: workerSess.ID,
		RunID:     "run-live-rev-1",
		Stage:     store.HarnessStageLint,
		Revision:  baseRev,
		LintCmd:   "go vet ./...",
		TestCmd:   "go test ./...",
	})
	require.NoError(t, err)

	// Worker edits repo, writes lease file under Library/AntigravityBridgeV2/** (must be ignored), and writes UAT evidence.
	require.NoError(t, os.WriteFile(filepath.Join(projRoot, "README.md"), []byte("post-edit content\n"), 0o644))
	require.NoError(t, os.MkdirAll(filepath.Join(projRoot, "Library", "AntigravityBridgeV2"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(projRoot, "Library", "AntigravityBridgeV2", "harness_lease.json"), []byte(`{"holder":"worker"}`), 0o644))
	evRel := "QA_Artifacts/acid_race_report.json"
	evBytes := []byte(`{"status":"pass","races":0}`)
	require.NoError(t, os.MkdirAll(filepath.Join(projRoot, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(projRoot, filepath.FromSlash(evRel)), evBytes, 0o644))

	// Exclude generated QA_Artifacts/** alongside project ignores and the in-place lease file so evidence files never alter the stamped code revision.
	wantLiveRev, dirty, err := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, projRoot, []string{"Temp/**", "QA_Artifacts/**", "Library/AntigravityBridgeV2/**"})
	require.NoError(t, err)
	require.True(t, dirty)
	require.True(t, strings.HasPrefix(wantLiveRev, "snap:"), "expected live dirty revision snap:..., got %q", wantLiveRev)
	require.NotEqual(t, baseRev, wantLiveRev)

	// Mutating the ignored lease file must not alter the expected revision hash.
	require.NoError(t, os.WriteFile(filepath.Join(projRoot, "Library", "AntigravityBridgeV2", "harness_lease.json"), []byte(`{"holder":"worker","seq":2}`), 0o644))

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{Store: st}).Register(r)

	body, err := json.Marshal(map[string]any{
		"acId":     "AC-1",
		"guildId":  store.HarnessGuildNetcodeBackend,
		"kind":     store.HarnessEvidenceACIDRaceReport,
		"filePath": evRel,
		"sha256":   sha256HexBytes(evBytes),
		// verifiedRevision intentionally omitted!
	})
	require.NoError(t, err)

	req := httptest.NewRequest(http.MethodPost, "/sessions/"+string(workerSess.ID)+"/harness-evidence", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(caller.Header, string(workerSess.ID))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var resp controllers.RegisterHarnessEvidenceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, wantLiveRev, resp.Artifact.VerifiedRevision, "must stamp live post-edit snap:... revision rather than stale review CurrentRevision")
	require.NotEqual(t, baseRev, resp.Artifact.VerifiedRevision)
	require.Equal(t, "run-live-rev-1", resp.Artifact.RunID)

	// Fallback check: non-git workspace (where live ComputeWorktreeRevisionWithOptions fails) falls back cleanly to snap.State.CurrentRevision.
	nonGitDir := t.TempDir()
	const fallbackPID = domain.ProjectID("studio-fallback-rev-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(fallbackPID), Path: nonGitDir, RegisteredAt: now,
	}))
	fallbackSess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: fallbackPID,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{WorkspacePath: nonGitDir},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	_, err = st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: fallbackSess.ID,
		RunID:     "run-fallback-1",
		Stage:     store.HarnessStageLint,
		Revision:  "snap:fallbackrev1234",
	})
	require.NoError(t, err)
	require.NoError(t, os.MkdirAll(filepath.Join(nonGitDir, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(nonGitDir, filepath.FromSlash(evRel)), evBytes, 0o644))

	req2 := httptest.NewRequest(http.MethodPost, "/sessions/"+string(fallbackSess.ID)+"/harness-evidence", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set(caller.Header, string(fallbackSess.ID))
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, req2)
	require.Equal(t, http.StatusOK, rec2.Code, rec2.Body.String())

	var resp2 controllers.RegisterHarnessEvidenceResponse
	require.NoError(t, json.Unmarshal(rec2.Body.Bytes(), &resp2))
	require.Equal(t, "snap:fallbackrev1234", resp2.Artifact.VerifiedRevision)
}

func TestHarnessStudioController_ProjectPolicyEnrichesWorkspaceAndLiveGitBranch(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)

	gitRun := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v: %s", args, string(out))
	}

	repoDir := initReviewControllerRepo(t)
	gitRun(repoDir, "checkout", "-B", "main")

	const pidGit = domain.ProjectID("policy-git-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pidGit),
		Path:         repoDir,
		RegisteredAt: now,
		Config:       domain.ProjectConfig{DefaultBranch: "main"},
	}))

	nonGitDir := t.TempDir()
	const pidNonGit = domain.ProjectID("policy-nongit-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pidNonGit),
		Path:         nonGitDir,
		RegisteredAt: now,
		Config:       domain.ProjectConfig{DefaultBranch: "develop"},
	}))

	missingDir := filepath.Join(t.TempDir(), "does-not-exist")
	const pidMissing = domain.ProjectID("policy-missing-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pidMissing),
		Path:         missingDir,
		RegisteredAt: now,
	}))

	const pidScratch = domain.ProjectID("policy-scratch-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pidScratch),
		Path:         repoDir,
		Kind:         domain.ProjectKindScratch,
		RegisteredAt: now,
	}))

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{Store: st}).Register(r)

	doPolicy := func(method, pid string, body any) controllers.HarnessProjectPolicyResponse {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			require.NoError(t, err)
			reader = bytes.NewReader(raw)
		}
		req := httptest.NewRequest(method, "/projects/"+pid+"/harness-policy", reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var out controllers.HarnessProjectPolicyResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}

	// 1. Protected branch (main): GET & PUT return workspacePath, defaultBranch, currentBranch, currentBranchProtected=true, detachedHead=false.
	gotMain := doPolicy(http.MethodGet, string(pidGit), nil)
	require.Equal(t, filepath.Clean(repoDir), gotMain.WorkspacePath)
	require.Equal(t, "main", gotMain.DefaultBranch)
	require.Equal(t, "main", gotMain.CurrentBranch)
	require.True(t, gotMain.CurrentBranchProtected)
	require.False(t, gotMain.DetachedHead)

	putMain := doPolicy(http.MethodPut, string(pidGit), map[string]any{
		"workspaceMode": store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.Equal(t, store.HarnessWorkspaceModeInPlaceBranchLease, putMain.WorkspaceMode)
	require.Equal(t, filepath.Clean(repoDir), putMain.WorkspacePath)
	require.Equal(t, "main", putMain.DefaultBranch)
	require.Equal(t, "main", putMain.CurrentBranch)
	require.True(t, putMain.CurrentBranchProtected)
	require.False(t, putMain.DetachedHead)

	// 2. Dev branch (Vinh_dev): currentBranch="Vinh_dev", currentBranchProtected=false, detachedHead=false.
	gitRun(repoDir, "checkout", "-b", "Vinh_dev")
	gotDev := doPolicy(http.MethodGet, string(pidGit), nil)
	require.Equal(t, filepath.Clean(repoDir), gotDev.WorkspacePath)
	require.Equal(t, "main", gotDev.DefaultBranch)
	require.Equal(t, "Vinh_dev", gotDev.CurrentBranch)
	require.False(t, gotDev.CurrentBranchProtected)
	require.False(t, gotDev.DetachedHead)

	// Adding Vinh_dev to protectedBranches via PUT immediately marks currentBranchProtected=true.
	putDevProtected := doPolicy(http.MethodPut, string(pidGit), map[string]any{
		"protectedBranches": []string{"main", "master", "Vinh_dev"},
	})
	require.Equal(t, "Vinh_dev", putDevProtected.CurrentBranch)
	require.True(t, putDevProtected.CurrentBranchProtected)
	require.False(t, putDevProtected.DetachedHead)

	// 3. Detached HEAD: detachedHead=true, currentBranchProtected=true, currentBranch="".
	gitRun(repoDir, "checkout", "--detach", "HEAD")
	gotDetached := doPolicy(http.MethodGet, string(pidGit), nil)
	require.Equal(t, filepath.Clean(repoDir), gotDetached.WorkspacePath)
	require.Equal(t, "main", gotDetached.DefaultBranch)
	require.Empty(t, gotDetached.CurrentBranch)
	require.True(t, gotDetached.DetachedHead)
	require.True(t, gotDetached.CurrentBranchProtected)

	// 4. Non-git dir & missing dir: 200 OK (never 500), preserves all policy fields, leaves Git branch empty.
	putNonGit := doPolicy(http.MethodPut, string(pidNonGit), map[string]any{
		"workspaceMode": store.HarnessWorkspaceModeWorktree,
		"maxDiffLines":  250,
	})
	require.Equal(t, store.HarnessWorkspaceModeWorktree, putNonGit.WorkspaceMode)
	require.Equal(t, 250, putNonGit.MaxDiffLines)
	require.Equal(t, filepath.Clean(nonGitDir), putNonGit.WorkspacePath)
	require.Equal(t, "develop", putNonGit.DefaultBranch)
	require.Empty(t, putNonGit.CurrentBranch)
	require.False(t, putNonGit.DetachedHead)
	require.False(t, putNonGit.CurrentBranchProtected)

	gotMissing := doPolicy(http.MethodGet, string(pidMissing), nil)
	require.Equal(t, store.HarnessAutonomyManualGrants, gotMissing.AutonomyMode)
	require.Equal(t, store.HarnessWorkspaceModeWorktree, gotMissing.WorkspaceMode)
	require.Equal(t, filepath.Clean(missingDir), gotMissing.WorkspacePath)
	require.Empty(t, gotMissing.DefaultBranch)
	require.Empty(t, gotMissing.CurrentBranch)
	require.False(t, gotMissing.DetachedHead)
	require.False(t, gotMissing.CurrentBranchProtected)

	// 5. Scratch project skips Git resolution cleanly.
	gotScratch := doPolicy(http.MethodGet, string(pidScratch), nil)
	require.Equal(t, filepath.Clean(repoDir), gotScratch.WorkspacePath)
	require.Empty(t, gotScratch.CurrentBranch)
	require.False(t, gotScratch.DetachedHead)
	require.False(t, gotScratch.CurrentBranchProtected)
}

func TestHarnessStudioController_ProjectPolicyAutoDefaultBranchAndOrchestratorMismatch(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)

	gitRun := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v: %s", args, string(out))
	}

	// Real git repo with a local bare remote advertising origin/HEAD -> main,
	// while the local working tree is checked out on Vinh_dev and project config uses auto defaultBranch.
	bareDir := t.TempDir()
	initBare := exec.Command("git", "init", "--bare", bareDir)
	bareOut, bareErr := initBare.CombinedOutput()
	require.NoError(t, bareErr, string(bareOut))

	repoDir := initReviewControllerRepo(t)
	gitRun(repoDir, "checkout", "-B", "main")
	gitRun(repoDir, "remote", "add", "origin", bareDir)
	gitRun(repoDir, "push", "-u", "origin", "main")
	gitRun(repoDir, "remote", "set-head", "origin", "main")
	gitRun(repoDir, "checkout", "-b", "Vinh_dev")

	const pid = domain.ProjectID("policy-auto-mismatch-proj")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         repoDir,
		RegisteredAt: now,
		// DefaultBranch intentionally left empty ("auto") to test gitdefault.Inspect fallback.
	}))

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{Store: st}).Register(r)

	doPolicy := func(method string, body any) controllers.HarnessProjectPolicyResponse {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			require.NoError(t, err)
			reader = bytes.NewReader(raw)
		}
		req := httptest.NewRequest(method, "/projects/"+string(pid)+"/harness-policy", reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var out controllers.HarnessProjectPolicyResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}

	// 1. No active orchestrator yet: defaultBranch resolves via gitdefault.Inspect -> "main", currentBranch="Vinh_dev".
	initial := doPolicy(http.MethodGet, nil)
	require.Equal(t, "main", initial.DefaultBranch)
	require.Equal(t, "Vinh_dev", initial.CurrentBranch)
	require.Empty(t, initial.OrchestratorWorkspaceMode)
	require.False(t, initial.OrchestratorWorkspaceMismatch)

	// 2. An active Orchestrator in a copy is a mismatch, although the old setting still says WORKTREE: its tasks work in the project folder.
	separateWorktree := t.TempDir()
	orchWT, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "orchestrator/policy-auto-orchestrator", WorkspacePath: separateWorktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)

	withWTOrch := doPolicy(http.MethodGet, nil)
	require.Equal(t, store.HarnessWorkspaceModeWorktree, withWTOrch.OrchestratorWorkspaceMode)
	require.True(t, withWTOrch.OrchestratorWorkspaceMismatch)

	// 3. The stored setting can still be written, and it changes nothing about that.
	afterSwitchToInPlace := doPolicy(http.MethodPut, map[string]any{
		"workspaceMode": store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.Equal(t, store.HarnessWorkspaceModeInPlaceBranchLease, afterSwitchToInPlace.WorkspaceMode)
	require.Equal(t, store.HarnessWorkspaceModeWorktree, afterSwitchToInPlace.OrchestratorWorkspaceMode)
	require.True(t, afterSwitchToInPlace.OrchestratorWorkspaceMismatch)

	// 4. Restarting Orchestrator into project.Path clears mismatch=false and reports IN_PLACE_BRANCH_LEASE.
	orchWT.IsTerminated = true
	require.NoError(t, st.UpdateSession(ctx, orchWT))
	_, err = st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now.Add(time.Second)},
		Metadata:  domain.SessionMetadata{Branch: "Vinh_dev", WorkspacePath: repoDir},
		CreatedAt: now.Add(time.Second),
		UpdatedAt: now.Add(time.Second),
	})
	require.NoError(t, err)

	afterRestart := doPolicy(http.MethodGet, nil)
	require.Equal(t, store.HarnessWorkspaceModeInPlaceBranchLease, afterRestart.OrchestratorWorkspaceMode)
	require.False(t, afterRestart.OrchestratorWorkspaceMismatch)

	// 5. Writing WORKTREE again does not make the Orchestrator in the project folder a mismatch.
	afterSwitchBack := doPolicy(http.MethodPut, map[string]any{
		"workspaceMode": store.HarnessWorkspaceModeWorktree,
	})
	require.Equal(t, store.HarnessWorkspaceModeWorktree, afterSwitchBack.WorkspaceMode)
	require.Equal(t, store.HarnessWorkspaceModeInPlaceBranchLease, afterSwitchBack.OrchestratorWorkspaceMode)
	require.False(t, afterSwitchBack.OrchestratorWorkspaceMismatch)
}

type briefErrUnifiedSvc struct {
	controllers.HarnessUnifiedRunService
}

func (briefErrUnifiedSvc) StartUnifiedRun(context.Context, controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	return harnessloop.UnifiedRunState{}, controllers.ErrHarnessBriefRequired
}

func TestHarnessStudioController_BriefRequiredAndZeroNodeUnifiedRun(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)
	worktree := initReviewControllerRepo(t)
	const pid = domain.ProjectID("proj-zero-node-run")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(pid), Path: worktree, RegisteredAt: now,
	}))

	// Seed an older DAG snapshot batch AND a newer 0-node failed Unified Run to ensure
	// GET /harness-dag/latest/run and /{batchId}/run prefer the live Unified Run (200 OK, not 404 or stale DAG).
	_, err := st.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-older-dag", []store.UpsertHarnessProductionDAGNodeInput{{
		ID: "old-n1", BatchID: "batch-older-dag", ProjectID: pid, PhaseNo: 3, GuildID: store.HarnessGuildPipelineTooling,
		Title: "Old Node", TaskPrompt: "old", AllowedFilesScope: "Tools/**", SeqOrder: 1,
	}})
	require.NoError(t, err)

	_, err = st.UpsertHarnessUnifiedRun(ctx, store.UpsertHarnessUnifiedRunInput{
		BatchID:      "batch-zero-node-p2",
		ProjectID:    pid,
		Preset:       store.HarnessUnifiedPresetStandard,
		RunMode:      store.HarnessUnifiedRunModeStep,
		Status:       store.HarnessUnifiedStatusFailed,
		CurrentPhase: 2,
		ErrorMessage: "phase 2 failed before node creation",
		StartedAt:    &now,
	})
	require.NoError(t, err)

	runner := &fakeStudioDAGRunner{
		startErr: controllers.ErrHarnessBriefRequired,
		getOK:    false,
	}

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessStudioController{Store: st, DAGRunner: runner}).Register(r)
	(&controllers.HarnessUnifiedRunsController{Service: briefErrUnifiedSvc{}, Store: st}).Register(r)

	// 1. Both /harness-dag/latest/run and /harness-runs map ErrHarnessBriefRequired to HTTP 400 HARNESS_BRIEF_REQUIRED.
	for _, path := range []string{
		"/projects/" + string(pid) + "/harness-dag/latest/run",
		"/projects/" + string(pid) + "/harness-runs",
	} {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(`{"preset":"standard","runMode":"step"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusBadRequest, rec.Code, "POST %s: %s", path, rec.Body.String())
		require.Contains(t, rec.Body.String(), "HARNESS_BRIEF_REQUIRED", "POST %s: %s", path, rec.Body.String())
	}

	// 2. GET /harness-dag/latest/run and /harness-dag/batch-zero-node-p2/run return 200 OK (never 404) for 0-node Unified Run.
	for _, batchParam := range []string{"latest", "batch-zero-node-p2"} {
		req := httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-dag/"+batchParam+"/run", nil)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, "GET %s: %s", batchParam, rec.Body.String())
		var dto controllers.HarnessStudioDAGBatchRunDTO
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &dto))
		require.Equal(t, "batch-zero-node-p2", dto.BatchID)
		require.Equal(t, store.HarnessUnifiedStatusFailed, dto.Status)
		require.Equal(t, 2, dto.CurrentPhase)
		require.Equal(t, 0, dto.TotalNodes)
		require.Equal(t, "phase 2 failed before node creation", dto.Error)
	}

	// 3. When DAGRunner.GetBatchRunState returns ok for "latest" with 0 nodes, it wins immediately before snapshot fallback.
	runner.getOK = true
	runner.getState = harnessloop.StudioDAGBatchRunState{
		BatchID:      "batch-quick-live",
		ProjectID:    pid,
		Status:       harnessloop.StudioDAGBatchStatusRunning,
		CurrentPhase: 3,
		TotalNodes:   0,
		StartedAt:    now,
		UpdatedAt:    now,
	}
	req := httptest.NewRequest(http.MethodGet, "/projects/"+string(pid)+"/harness-dag/latest/run", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var liveDTO controllers.HarnessStudioDAGBatchRunDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &liveDTO))
	require.Equal(t, "batch-quick-live", liveDTO.BatchID)
	require.Equal(t, harnessloop.StudioDAGBatchStatusRunning, liveDTO.Status)
}
