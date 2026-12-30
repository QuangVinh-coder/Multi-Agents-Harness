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

// effectiveStudioIgnoreGlobs applies the revision rules when only the saved policy is available.
func effectiveStudioIgnoreGlobs(policy sqlitestore.HarnessProjectPolicy) []string {
	return harnessloop.EffectiveIgnoreGlobs("", policy, "")
}

// resolveEffectiveProjectHarnessCommands uses the batch's pack before the saved
// project choice. Search for scripts where the command will actually run.
func resolveEffectiveProjectHarnessCommands(
	requestContext context.Context,
	projectStore *sqlite.Store,
	projectID domain.ProjectID,
	worktreePath, requestedPackID string,
) harnessloop.ResolvedProjectHarnessCommands {
	if projectStore == nil || strings.TrimSpace(string(projectID)) == "" {
		return harnessloop.ResolveProjectHarnessCommands(worktreePath, "", "", "", "")
	}
	savedLint, savedTest, _ := projectStore.GetProjectHarnessCommands(requestContext, projectID)
	savedRealApp, _ := projectStore.GetProjectRealAppTestCommand(requestContext, projectID)
	projectRoot := strings.TrimSpace(worktreePath)
	project, found, readError := projectStore.GetProject(requestContext, string(projectID))
	if readError == nil && found && strings.TrimSpace(project.Path) != "" {
		projectRoot = strings.TrimSpace(project.Path)
	}
	if strings.TrimSpace(worktreePath) == "" {
		worktreePath = projectRoot
	}
	policy := resolveProjectStudioPolicy(requestContext, projectStore, projectID)
	activePack, packFound := harnessloop.ResolveActiveDomainPack(projectRoot, policy, requestedPackID)
	if packFound {
		return harnessloop.ResolveProjectHarnessCommandsWithPack(worktreePath, &activePack, savedLint, savedTest, savedRealApp)
	}
	return harnessloop.ResolveProjectHarnessCommands(worktreePath, policy.VerificationProfile, savedLint, savedTest, savedRealApp)
}

// sessionCommandPack recovers the run's selection for repair prompts and
// approval checks that carry only a worker session.
func sessionCommandPack(requestContext context.Context, projectStore *sqlite.Store, projectID domain.ProjectID, sessionID domain.SessionID) string {
	if projectStore == nil || sessionID == "" {
		return ""
	}
	node, nodeError := projectStore.GetHarnessProductionDAGNodeBySession(requestContext, sessionID)
	if nodeError != nil || node.ProjectID != projectID || node.BatchID == "" {
		return ""
	}
	run, runError := projectStore.GetHarnessUnifiedRun(requestContext, node.BatchID)
	if runError != nil || run.ProjectID != projectID {
		return ""
	}
	return run.PackID
}

// appendExecutorLayer1AndLeaseContext tells workers which project checks to
// run, which shell to use and which workspace tools they may call.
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
	packID := sessionCommandPack(ctx, store, projectID, sessionID)
	commands := resolveEffectiveProjectHarnessCommands(ctx, store, projectID, worktreePath, packID)
	if sec := harnessloop.FormatExecutorUATPromptSection(commands, pol.VerificationProfile, requiredEvidence, allowedMCP, leaseEnvVars); sec != "" {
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
