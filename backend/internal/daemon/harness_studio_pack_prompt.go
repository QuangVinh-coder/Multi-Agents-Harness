package daemon

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

// resolveDaemonPackPromptContext builds the compact lazy-loaded Pack + single Guild prompt context
// passed to Harness QA, SpecQA, IntegratedUAT, and Red-Team launchers.
func resolveDaemonPackPromptContext(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	workspaceRoot, guildID, requestedPackID string,
) *reviewcore.PackPromptContext {
	pol := resolveProjectStudioPolicy(ctx, store, projectID)
	wsRoot := strings.TrimSpace(workspaceRoot)
	if wsRoot == "" && store != nil && strings.TrimSpace(string(projectID)) != "" {
		if proj, found, err := store.GetProject(ctx, string(projectID)); err == nil && found {
			wsRoot = strings.TrimSpace(proj.Path)
		}
	}
	pack, ok := harnessloop.ResolveActiveDomainPack(wsRoot, pol, strings.TrimSpace(requestedPackID))
	if !ok {
		resolved, err := packs.ResolvePack(wsRoot, strings.TrimSpace(requestedPackID))
		if err != nil {
			return nil
		}
		pack = resolved
	}
	pc := packs.BuildPackPromptContext(pack, strings.TrimSpace(guildID))
	return &reviewcore.PackPromptContext{
		PackID:                 pc.PackID,
		PackDisplayName:        pc.PackDisplayName,
		GuildID:                pc.GuildID,
		GuildDisplayName:       pc.GuildDisplayName,
		RequiredEvidenceKinds:  pc.RequiredEvidenceKinds,
		VisualEvidenceKinds:    pc.VisualEvidenceKinds,
		AntiMockRules:          pc.AntiMockRules,
		AllowedMCPServers:      pc.AllowedMCPServers,
		RedTeamMode:            pc.RedTeamPolicy.Mode,
		AllowCodexLoopbackHTTP: pc.RedTeamPolicy.AllowCodexLoopbackHttpProbe,
		RedTeamPromptRules:     pc.RedTeamPolicy.PromptRules,
	}
}
