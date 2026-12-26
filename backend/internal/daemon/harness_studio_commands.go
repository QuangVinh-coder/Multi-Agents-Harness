package daemon

import (
	"context"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func effectiveStudioIgnoreGlobs(pol sqlitestore.HarnessProjectPolicy) []string {
	globs := append([]string(nil), pol.IgnoreGlobs...)
	if strings.EqualFold(strings.TrimSpace(pol.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
		if !harnessloop.MatchesAnyIgnoreGlob(harnessloop.HarnessLeaseRelPath, globs) {
			globs = append(globs, "Library/AntigravityBridgeV2/**")
		}
	}
	return globs
}

func resolveEffectiveProjectHarnessCommands(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	fallbackWorktree string,
) harnessloop.ResolvedProjectHarnessCommands {
	var (
		savedLint    string
		savedTest    string
		savedRealApp string
		projectPath  = strings.TrimSpace(fallbackWorktree)
		profile      string
	)
	if store != nil && strings.TrimSpace(string(projectID)) != "" {
		if l, t, err := store.GetProjectHarnessCommands(ctx, projectID); err == nil {
			savedLint, savedTest = l, t
		}
		if r, err := store.GetProjectRealAppTestCommand(ctx, projectID); err == nil {
			savedRealApp = r
		}
		if proj, found, err := store.GetProject(ctx, string(projectID)); err == nil && found && strings.TrimSpace(proj.Path) != "" {
			if projectPath == "" {
				projectPath = strings.TrimSpace(proj.Path)
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, projectID)
		profile = pol.VerificationProfile
		if pack, ok := harnessloop.ResolveActiveDomainPack(projectPath, pol, pol.PackID); ok {
			pCopy := pack
			return harnessloop.ResolveProjectHarnessCommandsWithPack(projectPath, &pCopy, savedLint, savedTest, savedRealApp)
		}
	}
	return harnessloop.ResolveProjectHarnessCommands(projectPath, profile, savedLint, savedTest, savedRealApp)
}

func appendExecutorLayer1AndLeaseContext(
	b *strings.Builder,
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	worktreePath string,
	guildID string,
	allowedMCP []string,
	requiredEvidence []string,
	leaseEnvVars []string,
	studioInjectedPrompt string,
	readOnlyAudit bool,
) {
	if b == nil {
		return
	}
	injected := strings.TrimSpace(studioInjectedPrompt)
	if injected != "" {
		fmt.Fprintf(b, "\n%s\n", injected)
	}

	if store != nil && strings.TrimSpace(guildID) != "" && (len(allowedMCP) == 0 || len(requiredEvidence) == 0) {
		if g, err := store.ResolveHarnessStudioGuild(ctx, string(projectID), string(sessionID), guildID); err == nil {
			if len(allowedMCP) == 0 {
				allowedMCP, _ = harnessloop.FilterGuildMCPServers(g, nil)
			}
			if len(requiredEvidence) == 0 {
				requiredEvidence = append([]string(nil), g.RequiredEvidenceKinds...)
			}
		}
	}

	// Avoid duplicating the Layer 1 section if StudioInjectedPrompt already rendered it.
	if readOnlyAudit || strings.Contains(injected, "### Layer 1 Mandatory Real Verification & UAT") {
		// Even if readOnlyAudit or already rendered, still propagate lease env vars if missing from injected prompt.
		if len(leaseEnvVars) > 0 && !strings.Contains(injected, "### Active Workspace Lease Environment") {
			if sec := harnessloop.FormatExecutorUATPromptSection(harnessloop.ResolvedProjectHarnessCommands{}, "", nil, nil, leaseEnvVars); sec != "" {
				fmt.Fprintf(b, "\n%s\n", sec)
			}
		}
		return
	}

	pol := resolveProjectStudioPolicy(ctx, store, projectID)
	cmds := resolveEffectiveProjectHarnessCommands(ctx, store, projectID, worktreePath)
	if sec := harnessloop.FormatExecutorUATPromptSection(cmds, pol.VerificationProfile, requiredEvidence, allowedMCP, leaseEnvVars); sec != "" {
		fmt.Fprintf(b, "\n%s\n", sec)
	}
}

func sanitizeStudioPathSegment(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), "._-")
	if out == "" {
		return "default"
	}
	return out
}
