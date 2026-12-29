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

// resolveDaemonPackPromptContext supplies the selected pack's rules to reviewers
// and its guild catalog when the architect plans a whole batch.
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
	promptContext := packs.BuildPackPromptContext(pack, strings.TrimSpace(guildID))
	return &reviewcore.PackPromptContext{
		Guilds:                 promptContext.Guilds,
		PackID:                 promptContext.PackID,
		PackDisplayName:        promptContext.PackDisplayName,
		GuildID:                promptContext.GuildID,
		GuildDisplayName:       promptContext.GuildDisplayName,
		RequiredEvidenceKinds:  promptContext.RequiredEvidenceKinds,
		VisualEvidenceKinds:    promptContext.VisualEvidenceKinds,
		AntiMockRules:          promptContext.AntiMockRules,
		AllowedMCPServers:      promptContext.AllowedMCPServers,
		RedTeamMode:            promptContext.RedTeamPolicy.Mode,
		AllowCodexLoopbackHTTP: promptContext.RedTeamPolicy.AllowCodexLoopbackHttpProbe,
		RedTeamPromptRules:     promptContext.RedTeamPolicy.PromptRules,
	}
}
