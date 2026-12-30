package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	projectsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/project"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessPacksStore provides read access to project metadata, policies, and saved commands for Domain Packs resolution.
type HarnessPacksStore interface {
	GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	GetProjectHarnessCommands(ctx context.Context, projectID domain.ProjectID) (lintCmd, testCmd string, err error)
	GetProjectRealAppTestCommand(ctx context.Context, projectID domain.ProjectID) (string, error)
}

// HarnessPacksController serves declarative V2 Domain Pack listings and project-effective pack resolution.
type HarnessPacksController struct {
	Store    HarnessPacksStore
	Projects projectsvc.Manager
}

// Register mounts Domain Pack routes under /api/v1.
func (c *HarnessPacksController) Register(r chi.Router) {
	r.Get("/harness/packs", c.listBuiltinPacks)
	r.Get("/projects/{projectId}/harness-packs", c.getProjectPacks)
}

// toHarnessPackSummaryDTO exposes the selected verification policy, including
// the daemon's evidence commands and workspace report paths, for inspection.
func toHarnessPackSummaryDTO(p packs.DomainPack) HarnessPackSummaryDTO {
	guilds := p.Guilds
	if guilds == nil {
		guilds = []packs.GuildSpec{}
	}
	return HarnessPackSummaryDTO{
		APIVersion:                p.APIVersion,
		ID:                        p.ID,
		DisplayName:               p.DisplayName,
		Description:               p.Description,
		LegacyVerificationProfile: p.LegacyVerificationProfile,
		Source:                    p.Source,
		GuildCount:                len(guilds),
		Detect:                    p.Detect,
		Workspace:                 p.Workspace,
		Verification:              p.Verification,
		RedTeamPolicy:             p.RedTeamPolicy,
		Guilds:                    guilds,
	}
}

func (c *HarnessPacksController) listBuiltinPacks(w http.ResponseWriter, r *http.Request) {
	builtins, err := packs.LoadBuiltinPacks()
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_PACKS_LOAD_FAILED", err.Error(), nil)
		return
	}
	dtos := make([]HarnessPackSummaryDTO, 0, len(builtins))
	for _, p := range builtins {
		dtos = append(dtos, toHarnessPackSummaryDTO(p))
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessPacksResponse{Packs: dtos})
}

// getProjectPacks shows the project pack, including the interpreter used for saved commands.
func (c *HarnessPacksController) getProjectPacks(w http.ResponseWriter, r *http.Request) {
	if c == nil || (c.Store == nil && c.Projects == nil) {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-packs")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	projectPath, found, err := c.resolveProjectPath(r.Context(), pid)
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "PROJECT_LOOKUP_FAILED", err.Error(), nil)
		return
	}
	if !found {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "PROJECT_NOT_FOUND", "project not found", nil)
		return
	}

	effective, err := packs.LoadEffectivePacks(projectPath)
	if err != nil {
		status := http.StatusInternalServerError
		code := "HARNESS_PACKS_LOAD_FAILED"
		if stderrors.Is(err, packs.ErrPackInvalid) || stderrors.Is(err, packs.ErrPackPathEscape) ||
			stderrors.Is(err, packs.ErrPackWildcardWriteGlob) || stderrors.Is(err, packs.ErrPackProtectedWriteNotAllowed) ||
			stderrors.Is(err, packs.ErrPackScopeConflict) {
			status = http.StatusBadRequest
			code = "HARNESS_PACK_INVALID"
		}
		envelope.WriteAPIError(w, r, status, "validation", code, err.Error(), nil)
		return
	}

	detected := packs.DetectPackForProject(projectPath, effective)
	var (
		pol          store.HarnessProjectPolicy
		savedLint    string
		savedTest    string
		savedRealApp string
	)
	if c.Store != nil {
		if loadedPol, pErr := c.Store.GetHarnessProjectPolicy(r.Context(), pid); pErr == nil {
			pol = loadedPol
		}
		savedLint, savedTest, _ = c.Store.GetProjectHarnessCommands(r.Context(), pid)
		savedRealApp, _ = c.Store.GetProjectRealAppTestCommand(r.Context(), pid)
	}

	activePack := detected
	if activeID := strings.ToLower(strings.TrimSpace(pol.PackID)); activeID != "" {
		for _, p := range effective {
			if strings.EqualFold(p.ID, activeID) {
				activePack = p
				break
			}
		}
	} else if profile := strings.ToLower(strings.TrimSpace(pol.VerificationProfile)); profile != "" && profile != store.HarnessVerificationProfileGeneric {
		for _, p := range effective {
			if strings.EqualFold(p.ID, profile) || strings.EqualFold(p.LegacyVerificationProfile, profile) {
				activePack = p
				break
			}
		}
	}

	resolved := harnessloop.ResolveProjectHarnessCommandsWithPack(projectPath, &activePack, savedLint, savedTest, savedRealApp)
	dtos := make([]HarnessPackSummaryDTO, 0, len(effective))
	for _, p := range effective {
		dtos = append(dtos, toHarnessPackSummaryDTO(p))
	}

	envelope.WriteJSON(w, http.StatusOK, ProjectHarnessPacksResponse{
		ProjectID:      pid,
		ActivePackID:   activePack.ID,
		DetectedPackID: detected.ID,
		Packs:          dtos,
		ResolvedCommands: ResolvedHarnessPackCommandsDTO{
			Shell:                   resolved.Shell,
			LintCmd:                 resolved.LintCmd,
			TestCmd:                 resolved.TestCmd,
			RealAppTestCmd:          resolved.RealAppTestCmd,
			HoldoutVerificationCmd:  strings.TrimSpace(pol.HoldoutVerificationCmd),
			SavedLintCmd:            resolved.SavedLintCmd,
			SavedTestCmd:            resolved.SavedTestCmd,
			SavedRealAppTestCmd:     resolved.SavedRealAppTestCmd,
			SuggestedLintCmd:        resolved.SuggestedLintCmd,
			SuggestedTestCmd:        resolved.SuggestedTestCmd,
			SuggestedRealAppTestCmd: resolved.SuggestedRealAppTestCmd,
			DetectedProfile:         resolved.DetectedProfile,
			DetectedSource:          resolved.DetectedSource,
		},
	})
}

func (c *HarnessPacksController) resolveProjectPath(ctx context.Context, pid domain.ProjectID) (string, bool, error) {
	if c.Projects != nil {
		if proj, err := c.Projects.Get(ctx, pid); err == nil && proj.Project != nil {
			return strings.TrimSpace(proj.Project.Path), true, nil
		}
	}
	if c.Store != nil {
		proj, found, err := c.Store.GetProject(ctx, string(pid))
		if err != nil {
			return "", false, err
		}
		if found {
			return strings.TrimSpace(proj.Path), true, nil
		}
	}
	return "", false, nil
}
