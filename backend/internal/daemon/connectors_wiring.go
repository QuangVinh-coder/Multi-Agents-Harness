package daemon

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/connectors"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type connectorStore interface {
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	ListProjects(ctx context.Context) ([]domain.ProjectRecord, error)
}

type connectorHarnessPolicyStore interface {
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (sqlitestore.HarnessGrant, error)
	ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (sqlitestore.HarnessStudioGuild, error)
}

type connectorReviewStore interface {
	GetReviewByID(ctx context.Context, id string) (domain.Review, bool, error)
}

type connectorSessions interface {
	SetSessionConnectors(servers func(context.Context, sessionmanager.SessionConnectorsInput) []ports.ChatMCPServerConfig)
}

func wireConnectors(svc *connectors.Service, store connectorStore, sessions connectorSessions) {
	reviewReader, hasReviewReader := store.(connectorReviewStore)
	policyReader, hasPolicyReader := store.(connectorHarnessPolicyStore)

	svc.SetSessionLookup(func(ctx context.Context, sessionID string) (string, bool) {
		rec, ok, err := store.GetSession(ctx, domain.SessionID(sessionID))
		if err != nil {
			return connectors.AnyProject, true
		}
		if ok {
			return string(rec.ProjectID), !rec.IsTerminated
		}
		if hasReviewReader {
			if rev, revOK, revErr := reviewReader.GetReviewByID(ctx, sessionID); revErr == nil && revOK {
				return string(rev.ProjectID), true
			}
		}
		return "", false
	})
	svc.SetSessionConnectorFilter(func(ctx context.Context, sessionID, projectID, connectorKey string) bool {
		if hasReviewReader {
			if rev, revOK, revErr := reviewReader.GetReviewByID(ctx, sessionID); revErr == nil && revOK {
				role := inferReviewerRoleFromReview(rev)
				return claudecode.IsAllowedReviewerMCPServer(role, connectorKey)
			}
		}
		if !hasPolicyReader {
			return true
		}
		grant, gErr := policyReader.GetHarnessGrant(ctx, domain.SessionID(sessionID))
		if gErr != nil {
			return true
		}
		if harnessloop.IsReadOnlyAuditScope(grant.Scope) {
			return claudecode.IsAllowedReviewerMCPServer(claudecode.ReviewerRoleQAVerifier, connectorKey)
		}
		guildID := strings.TrimSpace(grant.GuildID)
		if guildID == "" {
			return true
		}
		pid := strings.TrimSpace(projectID)
		if pid == "" || pid == connectors.AnyProject {
			if sess, ok, err := store.GetSession(ctx, domain.SessionID(sessionID)); err == nil && ok {
				pid = string(sess.ProjectID)
			}
		}
		guild, guildErr := policyReader.ResolveHarnessStudioGuild(ctx, pid, sessionID, guildID)
		if guildErr != nil {
			return true
		}
		if len(guild.AllowedMCPServers) == 0 {
			return true
		}
		return guildAllowsConnectorKey(guild.AllowedMCPServers, connectorKey)
	})
	svc.SetImportProjects(func(ctx context.Context) []connectors.ImportProject {
		projects, err := store.ListProjects(ctx)
		if err != nil {
			return nil
		}
		out := make([]connectors.ImportProject, 0, len(projects))
		for _, project := range projects {
			if project.ArchivedAt.IsZero() {
				out = append(out, connectors.ImportProject{ID: project.ID, Path: project.Path})
			}
		}
		return out
	})
	sessions.SetSessionConnectors(func(ctx context.Context, in sessionmanager.SessionConnectorsInput) []ports.ChatMCPServerConfig {
		return svc.ForSession(ctx, connectors.SessionInput{
			SessionID: in.SessionID, ProjectID: string(in.ProjectID),
			Native: func() map[string]bool { return connectors.NativeNames(ctx, in.Harness, in.Workspace, in.Env) },
		})
	})
}

func inferReviewerRoleFromReview(rev domain.Review) string {
	h := strings.ToLower(strings.TrimSpace(string(rev.Harness)) + " " + strings.TrimSpace(rev.ID))
	switch {
	case strings.Contains(h, "redteam"):
		return claudecode.ReviewerRoleRedTeam
	case strings.Contains(h, "specqa"):
		return claudecode.ReviewerRoleSpecQA
	case strings.Contains(h, "uat"):
		return claudecode.ReviewerRoleIntegratedUAT
	case strings.Contains(h, "cto"):
		return claudecode.ReviewerRoleCTO
	default:
		return claudecode.ReviewerRoleQAVerifier
	}
}

func guildAllowsConnectorKey(allowedServers []string, connectorKey string) bool {
	normKey := normalizeConnectorAlias(connectorKey)
	if normKey == "" {
		return false
	}
	canonKey := claudecode.CanonicalReviewerMCPServer(connectorKey)
	for _, allowed := range allowedServers {
		normAllowed := normalizeConnectorAlias(allowed)
		if normAllowed == "" {
			continue
		}
		if normAllowed == normKey {
			return true
		}
		if canonKey != "" && claudecode.CanonicalReviewerMCPServer(allowed) == canonKey {
			return true
		}
	}
	return false
}

func normalizeConnectorAlias(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	return strings.ReplaceAll(s, "_", "-")
}
