package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/gitdefault"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	projectsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/project"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// HarnessStudioStore defines the SQLite persistence surface required by HarnessStudioController.
// Satisfied directly by *sqlite.Store.
type HarnessStudioStore interface {
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
	CompleteHarnessRun(ctx context.Context, in store.CompleteHarnessRunInput) (store.HarnessReviewState, error)
	ReleaseHarnessRunLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID string) (store.HarnessReviewState, error)
	UpdateHarnessReviewStudioMetadata(ctx context.Context, sessionID domain.SessionID, currentPhase *int, activeMutexKey, qualityContractID *string) (store.HarnessReviewState, error)

	GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	UpsertHarnessProjectPolicy(ctx context.Context, in store.UpsertHarnessProjectPolicyInput) (store.HarnessProjectPolicy, error)

	SeedDefaultHarnessStudioGuilds(ctx context.Context) error
	UpsertHarnessStudioGuild(ctx context.Context, in store.UpsertHarnessStudioGuildInput) (store.HarnessStudioGuild, error)
	ListHarnessStudioGuilds(ctx context.Context, scopeType, scopeID string) ([]store.HarnessStudioGuild, error)
	ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (store.HarnessStudioGuild, error)
	ListEffectiveHarnessStudioGuilds(ctx context.Context, projectID, sessionID string) ([]store.HarnessStudioGuild, error)

	UpsertHarnessQualityContract(ctx context.Context, in store.UpsertHarnessQualityContractInput) (store.HarnessQualityContract, error)
	GetHarnessQualityContract(ctx context.Context, id string) (store.HarnessQualityContract, error)
	GetLatestHarnessQualityContractForBatch(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessQualityContract, error)
	GetLatestHarnessQualityContractForProject(ctx context.Context, projectID domain.ProjectID) (store.HarnessQualityContract, error)
	ListHarnessQualityContracts(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessQualityContract, error)

	UpsertHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string, nodes []store.UpsertHarnessProductionDAGNodeInput) (store.HarnessProductionDAGSnapshot, error)
	UpsertHarnessProductionDAGNode(ctx context.Context, in store.UpsertHarnessProductionDAGNodeInput) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGNodeBySession(ctx context.Context, sessionID domain.SessionID) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGSnapshot(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessProductionDAGSnapshot, error)
	ListHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string) ([]store.HarnessProductionDAGNode, error)

	RegisterHarnessEvidenceArtifact(ctx context.Context, in store.RegisterHarnessEvidenceArtifactInput) (store.HarnessEvidenceArtifact, error)
	GetHarnessEvidenceArtifact(ctx context.Context, id string) (store.HarnessEvidenceArtifact, error)
	ListHarnessEvidenceArtifactsForSession(ctx context.Context, sessionID domain.SessionID, verifiedRevision string) ([]store.HarnessEvidenceArtifact, error)
	ListHarnessEvidenceArtifactsForRun(ctx context.Context, sessionID domain.SessionID, runID string) ([]store.HarnessEvidenceArtifact, error)
	ListHarnessEvidenceArtifactsForProject(ctx context.Context, projectID domain.ProjectID, limit int) ([]store.HarnessEvidenceArtifact, error)

	ReapExpiredHarnessResourceLeases(ctx context.Context, now time.Time) ([]store.HarnessResourceLease, error)
	ListHarnessResourceLeases(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessResourceLease, error)

	UpsertHarnessExperienceMemory(ctx context.Context, in store.UpsertHarnessExperienceMemoryInput) (store.HarnessExperienceMemory, error)
	PromoteHarnessExperienceMemory(ctx context.Context, id, promotedGateCmd string) (store.HarnessExperienceMemory, error)
	BulkSeedHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, seeds []store.SeedHarnessExperienceMemoryInput) ([]store.HarnessExperienceMemory, int, error)
	ListTopHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string, topK int) ([]store.HarnessExperienceMemory, error)
	ListHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string) ([]store.HarnessExperienceMemory, error)
}

// RunHarnessStudioDAGInput configures an asynchronous 6-Phase Studio DAG batch run.
type RunHarnessStudioDAGInput struct {
	ProjectID         domain.ProjectID
	BatchID           string
	Brief             string
	RootSessionID     domain.SessionID
	PackID            string
	Preset            string
	RunMode           string
	QuarantineOnStuck *bool
	MaxParallel       int
	LintCmd           string
	TestCmd           string
}

// HarnessStudioDAGRunner drives asynchronous 6-Phase Studio Production DAG batch runs.
type HarnessStudioDAGRunner interface {
	StartBatchRun(ctx context.Context, in RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error)
	GetBatchRunState(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.StudioDAGBatchRunState, bool, error)
	WaitBatchRun(ctx context.Context, batchID string) (harnessloop.StudioDAGBatchRunState, error)
}

// HarnessStudioController exposes the 12-Guild Studio & 6-Phase Production DAG REST surface.
type HarnessStudioController struct {
	Store             HarnessStudioStore
	Projects          projectsvc.Manager
	DAGRunner         HarnessStudioDAGRunner
	CleanupReviewerFn func(ctx context.Context, req harnessloop.QARequest) error
	DefaultSeedPath   string
	DataDir           string
}

// Register mounts all Studio policy, guild, contract, DAG, evidence, lease, experience, and submit endpoints under /api/v1.
func (c *HarnessStudioController) Register(r chi.Router) {
	r.Get("/projects/{projectId}/harness-policy", c.getProjectPolicy)
	r.Put("/projects/{projectId}/harness-policy", c.putProjectPolicy)

	r.Get("/harness/guilds", c.listStudioGuilds)
	r.Put("/harness/guilds", c.upsertStudioGuild)
	r.Get("/projects/{projectId}/harness-guilds", c.listProjectStudioGuilds)
	r.Put("/projects/{projectId}/harness-guilds", c.upsertProjectStudioGuild)

	r.Get("/projects/{projectId}/harness-contracts", c.listProjectContracts)
	r.Post("/projects/{projectId}/harness-contracts", c.upsertProjectContract)
	r.Get("/sessions/{sessionId}/harness-contract", c.getSessionContract)
	r.Post("/sessions/{sessionId}/harness-review/contract-submit", c.submitContract)

	r.Get("/projects/{projectId}/harness-dag", c.getProjectDAGQuery)
	r.Post("/projects/{projectId}/harness-dag", c.upsertProjectDAG)
	r.Get("/projects/{projectId}/harness-dag/{batchId}", c.getProjectDAG)
	r.Post("/projects/{projectId}/harness-dag/{batchId}/run", c.runProjectDAG)
	r.Get("/projects/{projectId}/harness-dag/{batchId}/run", c.getProjectDAGRun)

	r.Get("/projects/{projectId}/harness-evidence", c.listProjectEvidence)
	r.Get("/projects/{projectId}/harness-evidence/{evidenceId}/raw", c.getProjectEvidenceRaw)
	r.Get("/sessions/{sessionId}/harness-evidence", c.listSessionEvidence)
	r.Get("/sessions/{sessionId}/harness-evidence/{evidenceId}/raw", c.getSessionEvidenceRaw)
	r.Post("/sessions/{sessionId}/harness-evidence", c.registerSessionEvidence)

	r.Get("/projects/{projectId}/harness-leases", c.listProjectLeases)

	r.Get("/projects/{projectId}/harness-experience", c.listProjectExperienceQuery)
	r.Post("/projects/{projectId}/harness-experience", c.upsertProjectExperience)
	r.Post("/projects/{projectId}/harness-experience/seed", c.seedProjectExperience)
	r.Get("/projects/{projectId}/harness-experience/{guildId}", c.listProjectExperienceByGuild)

	r.Post("/sessions/{sessionId}/harness-review/redteam-submit", c.submitRedTeam)
}

func studioProjectID(r *http.Request) domain.ProjectID {
	return domain.ProjectID(strings.TrimSpace(chi.URLParam(r, "projectId")))
}

func (c *HarnessStudioController) authorizeStudioMutation(w http.ResponseWriter, r *http.Request, projectID domain.ProjectID) bool {
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Harness Studio control routes are loopback-only", nil)
		return false
	}
	if fromAgent(r) && !isZeroTouchProjectOrchestrator(r.Context(), r, c.Store, projectID) {
		writeFromAgent(w, r)
		return false
	}
	return true
}

func (c *HarnessStudioController) getProjectPolicy(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-policy")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	policy, err := c.Store.GetHarnessProjectPolicy(r.Context(), pid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, enrichHarnessPolicyResponse(r.Context(), c.Store, pid, policy))
}

func (c *HarnessStudioController) putProjectPolicy(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/projects/{projectId}/harness-policy")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Project Studio policy updates are loopback-only", nil)
		return
	}
	// Mutating autonomy_mode / Studio project policy is strictly Owner-only.
	if fromAgent(r) || access.CallerFrom(r.Context()).Kind != access.CallerUser {
		writeFromAgent(w, r)
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	var in UpdateHarnessProjectPolicyRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	current, err := c.Store.GetHarnessProjectPolicy(r.Context(), pid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	up := store.UpsertHarnessProjectPolicyInput{
		ProjectID:                  pid,
		AutonomyMode:               firstNonEmptyTrimmed(in.AutonomyMode, current.AutonomyMode),
		WorkspaceMode:              firstNonEmptyTrimmed(in.WorkspaceMode, current.WorkspaceMode),
		ProtectedBranches:          current.ProtectedBranches,
		VerificationProfile:        firstNonEmptyTrimmed(in.VerificationProfile, current.VerificationProfile),
		PackID:                     firstNonEmptyTrimmed(in.PackID, current.PackID),
		ProtectedVerificationGlobs: current.ProtectedVerificationGlobs,
		HoldoutVerificationDir:     current.HoldoutVerificationDir,
		HoldoutVerificationCmd:     current.HoldoutVerificationCmd,
		MaxFilesPerNode:            current.MaxFilesPerNode,
		MaxDiffLines:               current.MaxDiffLines,
		SliceEnforcement:           current.SliceEnforcement,
		IgnoreGlobs:                current.IgnoreGlobs,
		AutoPairSidecarExts:        current.AutoPairSidecarExts,
		ActiveProcessNames:         current.ActiveProcessNames,
		MaxRedteamRounds:           current.MaxRedteamRounds,
		MaxRepairIterations:        current.MaxRepairIterations,
	}
	if in.ProtectedBranches != nil {
		up.ProtectedBranches = in.ProtectedBranches
	}
	if in.ProtectedVerificationGlobs != nil {
		up.ProtectedVerificationGlobs = in.ProtectedVerificationGlobs
	}
	if in.HoldoutVerificationDir != nil {
		holdoutDir := strings.TrimSpace(*in.HoldoutVerificationDir)
		if holdoutDir != "" {
			projRoot := c.resolveEvidenceProjectPath(r.Context(), pid)
			if err := validateHoldoutDirOutsideProject(holdoutDir, projRoot); err != nil {
				envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_HOLDOUT_DIR_INSIDE_PROJECT", err.Error(), nil)
				return
			}
		}
		up.HoldoutVerificationDir = holdoutDir
	}
	if in.HoldoutVerificationCmd != nil {
		up.HoldoutVerificationCmd = strings.TrimSpace(*in.HoldoutVerificationCmd)
	}
	if in.MaxFilesPerNode != nil {
		if *in.MaxFilesPerNode < 0 {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_POLICY_INVALID", "maxFilesPerNode must be >= 0", nil)
			return
		}
		up.MaxFilesPerNode = *in.MaxFilesPerNode
	}
	if in.MaxDiffLines != nil {
		if *in.MaxDiffLines < 0 {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_POLICY_INVALID", "maxDiffLines must be >= 0", nil)
			return
		}
		up.MaxDiffLines = *in.MaxDiffLines
	}
	if se := strings.ToLower(strings.TrimSpace(in.SliceEnforcement)); se != "" {
		if se != packs.SliceEnforcementWarn && se != packs.SliceEnforcementEnforce {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_INVALID_SLICE_ENFORCEMENT",
				"sliceEnforcement must be 'warn' or 'enforce'", nil)
			return
		}
		up.SliceEnforcement = se
	}
	if reqPack := strings.ToLower(strings.TrimSpace(in.PackID)); reqPack != "" {
		projRoot := c.resolveEvidenceProjectPath(r.Context(), pid)
		effectivePacks, pErr := packs.LoadEffectivePacks(projRoot)
		if pErr != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_PACK_INVALID", pErr.Error(), nil)
			return
		}
		foundPack := false
		for _, p := range effectivePacks {
			if strings.EqualFold(p.ID, reqPack) {
				foundPack = true
				break
			}
		}
		if !foundPack {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_UNKNOWN_PACK",
				fmt.Sprintf("unknown domain pack %q", reqPack), nil)
			return
		}
		up.PackID = reqPack
	}
	if in.IgnoreGlobs != nil {
		up.IgnoreGlobs = in.IgnoreGlobs
	}
	if in.AutoPairSidecarExts != nil {
		up.AutoPairSidecarExts = in.AutoPairSidecarExts
	}
	if in.ActiveProcessNames != nil {
		up.ActiveProcessNames = in.ActiveProcessNames
	}
	if in.MaxRedteamRounds != nil {
		up.MaxRedteamRounds = *in.MaxRedteamRounds
	}
	if in.MaxRepairIterations != nil {
		up.MaxRepairIterations = *in.MaxRepairIterations
	}
	// If switching into unity-3d-studio with no explicit ignoreGlobs/activeProcessNames yet, allow profile defaults to fill in.
	if strings.EqualFold(strings.TrimSpace(in.VerificationProfile), store.HarnessVerificationProfileUnity3DStudio) &&
		!strings.EqualFold(current.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) {
		if in.IgnoreGlobs == nil && len(current.IgnoreGlobs) == 0 {
			up.IgnoreGlobs = nil
		}
		if in.ActiveProcessNames == nil && len(current.ActiveProcessNames) == 0 {
			up.ActiveProcessNames = nil
		}
	}
	updated, err := c.Store.UpsertHarnessProjectPolicy(r.Context(), up)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, enrichHarnessPolicyResponse(r.Context(), c.Store, pid, updated))
}

func enrichHarnessPolicyResponse(
	ctx context.Context,
	st HarnessStudioStore,
	pid domain.ProjectID,
	pol store.HarnessProjectPolicy,
) HarnessProjectPolicyResponse {
	resp := HarnessProjectPolicyResponse{
		HarnessProjectPolicy: pol,
	}
	if st == nil || pid == "" {
		return resp
	}
	projReader, ok := st.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	})
	if !ok {
		return resp
	}
	proj, found, err := projReader.GetProject(ctx, string(pid))
	if err != nil || !found {
		return resp
	}
	if trimmedPath := strings.TrimSpace(proj.Path); trimmedPath != "" {
		resp.WorkspacePath = filepath.Clean(trimmedPath)
	}
	resp.DefaultBranch = strings.TrimSpace(proj.Config.WorktreeBaseBranch())
	if resp.WorkspacePath == "" || proj.Kind == domain.ProjectKindScratch {
		return resp
	}
	gitCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	if resp.DefaultBranch == "" {
		if res, gErr := gitdefault.New("git", nil).Inspect(gitCtx, resp.WorkspacePath); gErr == nil {
			resp.DefaultBranch = strings.TrimSpace(res.Branch)
		}
	}
	place := workplace.ReadBranch(gitCtx, resp.WorkspacePath, resp.WorkspacePath)
	if place.BranchState == workplace.BranchNamed {
		resp.CurrentBranch = place.Branch
		resp.CurrentBranchProtected = harnessloop.IsProtectedBranch(place.Branch, pol.ProtectedBranches)
	}
	if place.BranchState == workplace.BranchDetached {
		resp.DetachedHead = true
		resp.CurrentBranchProtected = true
	}
	if sessLister, ok := st.(interface {
		ListSessions(ctx context.Context, project domain.ProjectID) ([]domain.SessionRecord, error)
	}); ok {
		if sessions, sErr := sessLister.ListSessions(ctx, pid); sErr == nil {
			if newest, foundOrch := newestActiveOrchestrator(sessions); foundOrch {
				if wsPath := strings.TrimSpace(newest.Metadata.WorkspacePath); wsPath != "" {
					if sameCanonicalWorkspacePath(wsPath, resp.WorkspacePath) {
						resp.OrchestratorWorkspaceMode = store.HarnessWorkspaceModeInPlaceBranchLease
					} else {
						resp.OrchestratorWorkspaceMode = store.HarnessWorkspaceModeWorktree
					}
					// An orchestrator that an older version started in a copy does not see the files of the tasks. The screen
					// then offers to restart it. A project with several repositories keeps its copies.
					resp.OrchestratorWorkspaceMismatch = proj.TasksShareFolder() &&
						resp.OrchestratorWorkspaceMode != store.HarnessWorkspaceModeInPlaceBranchLease
				}
			}
		}
	}
	return resp
}

func newestActiveOrchestrator(sessions []domain.SessionRecord) (domain.SessionRecord, bool) {
	var best domain.SessionRecord
	found := false
	for _, rec := range sessions {
		if rec.IsTerminated || rec.IsTaskPreparation || rec.Kind != domain.KindOrchestrator {
			continue
		}
		if !found || isNewerSessionRecord(rec, best) {
			best = rec
			found = true
		}
	}
	return best, found
}

func isNewerSessionRecord(a, b domain.SessionRecord) bool {
	if !a.CreatedAt.Equal(b.CreatedAt) {
		return a.CreatedAt.After(b.CreatedAt)
	}
	if !a.UpdatedAt.Equal(b.UpdatedAt) {
		return a.UpdatedAt.After(b.UpdatedAt)
	}
	return string(a.ID) > string(b.ID)
}

func sameCanonicalWorkspacePath(a, b string) bool {
	ta := strings.TrimSpace(a)
	tb := strings.TrimSpace(b)
	if ta == "" || tb == "" {
		return false
	}
	clean := func(raw string) string {
		p := filepath.Clean(raw)
		if abs, err := filepath.Abs(p); err == nil {
			p = filepath.Clean(abs)
		}
		if resolved, err := filepath.EvalSymlinks(p); err == nil && strings.TrimSpace(resolved) != "" {
			return filepath.Clean(resolved)
		}
		return p
	}
	return strings.EqualFold(clean(ta), clean(tb))
}

func validateHoldoutDirOutsideProject(holdoutDir, projectRoot string) error {
	cleanHoldout := strings.TrimSpace(holdoutDir)
	if cleanHoldout == "" {
		return nil
	}
	if !filepath.IsAbs(cleanHoldout) {
		return fmt.Errorf("holdoutVerificationDir %q must be an absolute path outside the project workspace", holdoutDir)
	}
	absHoldout, err := filepath.Abs(cleanHoldout)
	if err != nil {
		return fmt.Errorf("invalid holdoutVerificationDir %q: %w", holdoutDir, err)
	}
	if evalH, eErr := filepath.EvalSymlinks(absHoldout); eErr == nil {
		absHoldout = evalH
	} else if evalParent, pErr := filepath.EvalSymlinks(filepath.Dir(absHoldout)); pErr == nil {
		absHoldout = filepath.Join(evalParent, filepath.Base(absHoldout))
	}
	absHoldout = filepath.Clean(absHoldout)

	cleanRoot := strings.TrimSpace(projectRoot)
	if cleanRoot == "" {
		return nil
	}
	absRoot, err := filepath.Abs(cleanRoot)
	if err != nil {
		return nil
	}
	if evalR, eErr := filepath.EvalSymlinks(absRoot); eErr == nil {
		absRoot = evalR
	}
	absRoot = filepath.Clean(absRoot)

	if strings.EqualFold(absHoldout, absRoot) {
		return fmt.Errorf("holdoutVerificationDir %q must be strictly outside projectRoot %q", holdoutDir, absRoot)
	}
	rel, relErr := filepath.Rel(absRoot, absHoldout)
	if relErr == nil {
		slash := filepath.ToSlash(filepath.Clean(rel))
		if slash == "." || (slash != ".." && !strings.HasPrefix(slash, "../") && !filepath.IsAbs(slash)) {
			return fmt.Errorf("holdoutVerificationDir %q must be strictly outside projectRoot %q", holdoutDir, absRoot)
		}
	}
	return nil
}

type rawUpsertStudioGuildRequest struct {
	ScopeType             string          `json:"scopeType"`
	ScopeID               string          `json:"scopeId"`
	GuildID               string          `json:"guildId"`
	DepartmentNo          int             `json:"departmentNo"`
	DisplayName           string          `json:"displayName"`
	AllowedWriteGlobs     []string        `json:"allowedWriteGlobs"`
	AllowedMCPServers     []string        `json:"allowedMcpServers"`
	RequiredEvidenceKinds []string        `json:"requiredEvidenceKinds"`
	DefaultMutexKeys      []string        `json:"defaultMutexKeys"`
	AntiMockRules         []string        `json:"antiMockRules"`
	Provider              string          `json:"provider"`
	Model                 string          `json:"model"`
	Effort                string          `json:"effort"`
	Fallbacks             json.RawMessage `json:"fallbacks"`
}

func toStudioGuildDTO(g store.HarnessStudioGuild) HarnessStudioGuildDTO {
	writeGlobs := g.AllowedWriteGlobs
	if writeGlobs == nil {
		writeGlobs = []string{}
	}
	mcpServers := g.AllowedMCPServers
	if mcpServers == nil {
		mcpServers = []string{}
	}
	evKinds := g.RequiredEvidenceKinds
	if evKinds == nil {
		evKinds = []string{}
	}
	mutexKeys := g.DefaultMutexKeys
	if mutexKeys == nil {
		mutexKeys = []string{}
	}
	antiMock := g.AntiMockRules
	if antiMock == nil {
		antiMock = []string{}
	}
	return HarnessStudioGuildDTO{
		ScopeType:             g.ScopeType,
		ScopeID:               g.ScopeID,
		GuildID:               g.GuildID,
		DepartmentNo:          g.DepartmentNo,
		DisplayName:           g.DisplayName,
		AllowedWriteGlobs:     writeGlobs,
		AllowedMCPServers:     mcpServers,
		RequiredEvidenceKinds: evKinds,
		DefaultMutexKeys:      mutexKeys,
		AntiMockRules:         antiMock,
		Provider:              g.Provider,
		Model:                 g.Model,
		Effort:                g.Effort,
		Fallbacks:             formatRoleFallbacksDTO(g.Fallbacks),
		UpdatedAt:             g.UpdatedAt,
	}
}

func (c *HarnessStudioController) listStudioGuilds(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/harness/guilds")
		return
	}
	_ = c.Store.SeedDefaultHarnessStudioGuilds(r.Context())
	scopeType := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("scopeType")))
	scopeID := strings.TrimSpace(r.URL.Query().Get("scopeId"))

	var (
		guilds []store.HarnessStudioGuild
		err    error
	)
	switch {
	case scopeType == store.HarnessRoleScopeProject && scopeID != "":
		guilds, err = c.Store.ListEffectiveHarnessStudioGuilds(r.Context(), scopeID, "")
	case scopeType == "" && scopeID == "":
		guilds, err = c.Store.ListEffectiveHarnessStudioGuilds(r.Context(), "", "")
	default:
		guilds, err = c.Store.ListHarnessStudioGuilds(r.Context(), scopeType, scopeID)
	}
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	dtos := make([]HarnessStudioGuildDTO, 0, len(guilds))
	for _, g := range guilds {
		dtos = append(dtos, toStudioGuildDTO(g))
	}
	resp := ListHarnessStudioGuildsResponse{Guilds: dtos}
	if scopeType == store.HarnessRoleScopeProject && scopeID != "" {
		resp.ProjectID = scopeID
	}
	envelope.WriteJSON(w, http.StatusOK, resp)
}

func (c *HarnessStudioController) listProjectStudioGuilds(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-guilds")
		return
	}
	pid := strings.TrimSpace(string(studioProjectID(r)))
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	_ = c.Store.SeedDefaultHarnessStudioGuilds(r.Context())
	sid := strings.TrimSpace(r.URL.Query().Get("sessionId"))
	guilds, err := c.Store.ListEffectiveHarnessStudioGuilds(r.Context(), pid, sid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	dtos := make([]HarnessStudioGuildDTO, 0, len(guilds))
	for _, g := range guilds {
		dtos = append(dtos, toStudioGuildDTO(g))
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessStudioGuildsResponse{
		ProjectID: pid,
		Guilds:    dtos,
	})
}

func (c *HarnessStudioController) upsertStudioGuild(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/harness/guilds")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Studio Guild updates are loopback-only", nil)
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	c.handleUpsertStudioGuild(w, r, "", "")
}

func (c *HarnessStudioController) upsertProjectStudioGuild(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/projects/{projectId}/harness-guilds")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Studio Guild updates are loopback-only", nil)
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	pid := strings.TrimSpace(string(studioProjectID(r)))
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	c.handleUpsertStudioGuild(w, r, store.HarnessRoleScopeProject, pid)
}

func (c *HarnessStudioController) handleUpsertStudioGuild(w http.ResponseWriter, r *http.Request, forcedScopeType, forcedScopeID string) {
	var in rawUpsertStudioGuildRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	fallbacks, err := parseFallbacks(in.Fallbacks)
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_FALLBACKS", err.Error(), nil)
		return
	}
	scopeType := firstNonEmptyTrimmed(forcedScopeType, in.ScopeType, store.HarnessRoleScopeApp)
	scopeID := firstNonEmptyTrimmed(forcedScopeID, in.ScopeID)
	_ = c.Store.SeedDefaultHarnessStudioGuilds(r.Context())
	if model := strings.TrimSpace(in.Model); model != "" {
		if validator, ok := c.Store.(interface {
			ValidateProjectFourPolarRoleIndependence(ctx context.Context, projectID, sessionID string) (store.HarnessFourPolarRoles, error)
		}); ok {
			pidForCheck := ""
			if strings.EqualFold(scopeType, store.HarnessRoleScopeProject) {
				pidForCheck = scopeID
			}
			if roles, rErr := validator.ValidateProjectFourPolarRoleIndependence(r.Context(), pidForCheck, ""); rErr == nil {
				if indErr := store.CheckStudioGuildFourPolarIndependence(strings.TrimSpace(in.GuildID), strings.TrimSpace(in.Provider), model, roles); indErr != nil {
					writeHarnessStudioError(w, r, indErr)
					return
				}
			}
		}
	}
	updated, err := c.Store.UpsertHarnessStudioGuild(r.Context(), store.UpsertHarnessStudioGuildInput{
		ScopeType:             scopeType,
		ScopeID:               scopeID,
		GuildID:               strings.TrimSpace(in.GuildID),
		DepartmentNo:          in.DepartmentNo,
		DisplayName:           strings.TrimSpace(in.DisplayName),
		AllowedWriteGlobs:     in.AllowedWriteGlobs,
		AllowedMCPServers:     in.AllowedMCPServers,
		RequiredEvidenceKinds: in.RequiredEvidenceKinds,
		DefaultMutexKeys:      in.DefaultMutexKeys,
		AntiMockRules:         in.AntiMockRules,
		Provider:              strings.TrimSpace(in.Provider),
		Model:                 strings.TrimSpace(in.Model),
		Effort:                strings.TrimSpace(in.Effort),
		Fallbacks:             fallbacks,
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toStudioGuildDTO(updated))
}

// ErrHarnessDAGTasksRequired reports a missing task plan on either run endpoint.
var ErrHarnessDAGTasksRequired = harnessloop.ErrHarnessNoSpecialistTasks

// writeHarnessStudioError preserves a distinct conflict for an empty plan so
// clients can point the owner to Chat without requesting another description.
func writeHarnessStudioError(w http.ResponseWriter, r *http.Request, err error) {
	if writeWorkplaceRefusal(w, r, err) {
		return
	}
	switch {
	case stderrors.Is(err, store.ErrHarnessStudioGuildNotFound),
		stderrors.Is(err, store.ErrHarnessQualityContractNotFound),
		stderrors.Is(err, store.ErrHarnessDAGNodeNotFound),
		stderrors.Is(err, store.ErrHarnessEvidenceNotFound),
		stderrors.Is(err, store.ErrHarnessResourceLeaseNotFound),
		stderrors.Is(err, store.ErrHarnessExperienceMemoryNotFound),
		stderrors.Is(err, harnessloop.ErrStudioDAGBatchNotFound),
		stderrors.Is(err, store.ErrFullAutoNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_STUDIO_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessDAGCycle):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_DAG_CYCLE", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessRoleSameModel):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ROLE_INDEPENDENCE_VIOLATION", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrQualityContractRequired):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_QUALITY_CONTRACT_REQUIRED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrPreContractWorkspaceMutated):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrStudioDAGBatchBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_STUDIO_DAG_BATCH_BUSY", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessProtectedBranchLease):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_PROTECTED_BRANCH_LEASE", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessResourceLeaseBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_RESOURCE_LEASE_BUSY", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantScopeUnbounded):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_GRANT_SCOPE_UNBOUNDED", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessStaleRun):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_STALE_RUN", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessVerdictConflict):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_VERDICT_CONFLICT", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessRunBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_RUN_BUSY", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrCommandShellMismatch):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_COMMAND_SHELL_MISMATCH", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrCommandShellUnavailable):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_COMMAND_SHELL_UNAVAILABLE", err.Error(), nil)
	case stderrors.Is(err, packs.ErrPackInvalid):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_PACK_INVALID", err.Error(), nil)
	case stderrors.Is(err, ErrHarnessDAGTasksRequired):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_DAG_TASKS_REQUIRED", err.Error(), nil)
	case stderrors.Is(err, ErrHarnessBriefRequired):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_BRIEF_REQUIRED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrMandatoryCriterionWithoutTask):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_CONTRACT_CRITERION_UNOWNED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrUnknownStudioGuild):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_UNKNOWN_STUDIO_GUILD", err.Error(), nil)
	default:
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_STUDIO_INVALID", err.Error(), nil)
	}
}
