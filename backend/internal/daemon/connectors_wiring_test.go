package daemon

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/mcpserver"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/connectors"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

type fakeConnectorStore struct {
	sessions map[domain.SessionID]domain.SessionRecord
	projects []domain.ProjectRecord
	fail     error
}

func (f fakeConnectorStore) GetSession(_ context.Context, id domain.SessionID) (domain.SessionRecord, bool, error) {
	rec, ok := f.sessions[id]
	return rec, ok, f.fail
}

func (f fakeConnectorStore) ListProjects(context.Context) ([]domain.ProjectRecord, error) {
	return f.projects, nil
}

type fakeConnectorSessions struct {
	servers func(context.Context, sessionmanager.SessionConnectorsInput) []ports.ChatMCPServerConfig
}

func (f *fakeConnectorSessions) SetSessionConnectors(servers func(context.Context, sessionmanager.SessionConnectorsInput) []ports.ChatMCPServerConfig) {
	f.servers = servers
}

func TestWireConnectorsGivesASessionTheConnectorsOfItsProject(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	svc := connectors.New(t.TempDir(), "http://127.0.0.1:3011")
	ctx := context.Background()
	for _, in := range []connectors.Input{
		{Key: "everywhere", Transport: connectors.TransportHTTP, URL: "https://mcp.example.com/mcp"},
		{Key: "other", Transport: connectors.TransportHTTP, URL: "https://other.example.com/mcp", ProjectID: "p2"},
	} {
		if _, err := svc.Create(ctx, in); err != nil {
			t.Fatal(err)
		}
	}
	sessions := &fakeConnectorSessions{}
	wireConnectors(svc, fakeConnectorStore{
		sessions: map[domain.SessionID]domain.SessionRecord{"mer-1": {ProjectID: "p1"}},
		projects: []domain.ProjectRecord{{ID: "p1", Path: "/one"}, {ID: "gone", Path: "/gone", ArchivedAt: time.Now()}},
	}, sessions)
	got := sessions.servers(ctx, sessionmanager.SessionConnectorsInput{SessionID: "mer-1", ProjectID: "p1", Harness: domain.HarnessCodex})
	if len(got) != 1 || got[0].Name != "everywhere" || got[0].URL != "http://127.0.0.1:3011/mcp/s/mer-1/connectors/everywhere" ||
		got[0].Headers["Authorization"] == "" {
		t.Fatalf("servers = %+v", got)
	}
	used, err := svc.SessionConnectors(ctx, "mer-1")
	if err != nil || len(used) != 1 || used[0].Key != "everywhere" {
		t.Fatalf("session connectors = %+v, %v", used, err)
	}
}

func TestASessionReadThatFailsDoesNotCloseTheSessionForItsConnectors(t *testing.T) {
	ctx := context.Background()
	ask := connectors.ProposalInput{SessionID: "mer-1", Name: "docs", Transport: connectors.TransportHTTP, URL: "https://docs.example.com/mcp"}
	busy := connectors.New(t.TempDir(), "http://127.0.0.1:3011")
	sessions := &fakeConnectorSessions{}
	wireConnectors(busy, fakeConnectorStore{fail: errors.New("database is locked")}, sessions)
	if _, err := busy.Create(ctx, connectors.Input{Key: "scoped", Transport: connectors.TransportHTTP, URL: "http://127.0.0.1:1/mcp", ProjectID: "p1"}); err != nil {
		t.Fatal(err)
	}
	entry := sessions.servers(ctx, sessionmanager.SessionConnectorsInput{SessionID: "mer-1", ProjectID: "p1", Harness: domain.HarnessCodex})[0]
	req := httptest.NewRequest(http.MethodPost, entry.URL, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Authorization", entry.Headers["Authorization"])
	answer := httptest.NewRecorder()
	busy.ServeProxy(answer, req, "mer-1", "scoped")
	if answer.Code != http.StatusOK || strings.Contains(answer.Body.String(), "has no connector named") || !strings.Contains(answer.Body.String(), "did not answer") {
		t.Fatalf("a call of a session whose read failed = %d %s", answer.Code, answer.Body.String())
	}
	if _, err := busy.Propose(ctx, ask); err == nil {
		t.Fatal("a proposal took the unknown project as its project")
	}
	gone := connectors.New(t.TempDir(), "http://127.0.0.1:3011")
	wireConnectors(gone, fakeConnectorStore{}, &fakeConnectorSessions{})
	if _, err := gone.Propose(ctx, ask); err == nil {
		t.Fatal("a session that does not exist was accepted")
	}
}

func TestWrapConnectorMCPServersForReviewerWrapsStdioLaunchURL(t *testing.T) {
	dir := t.TempDir()
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	aoPath := filepath.Join(dir, "ao"+ext)
	mcpPath := filepath.Join(dir, "ao-mcp"+ext)
	if err := os.WriteFile(aoPath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mcpPath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	got := wrapConnectorMCPServersForReviewer(aoPath, []ports.ChatMCPServerConfig{
		{
			Name:    "unity-antigravity-v2",
			Type:    "stdio",
			URL:     "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch",
			Headers: map[string]string{"Authorization": "Bearer secret-tok"},
		},
		{
			Name:    "linear",
			Type:    "http",
			URL:     "http://127.0.0.1:3001/mcp/s/rev-1/connectors/linear",
			Headers: map[string]string{"Authorization": "Bearer secret-tok"},
		},
	})
	if len(got) != 2 {
		t.Fatalf("len(got) = %d, want 2", len(got))
	}
	if got[0].Command != mcpPath || got[0].URL != "" ||
		got[0].Env[mcpserver.EnvLaunchURL] != "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch" ||
		got[0].Env[mcpserver.EnvRelayAuthorization] != "Bearer secret-tok" {
		t.Fatalf("wrapped stdio connector = %+v", got[0])
	}
	if got[1].Relay == nil || got[1].Relay.Command != mcpPath ||
		got[1].Relay.Env[mcpserver.EnvRelayURL] != "http://127.0.0.1:3001/mcp/s/rev-1/connectors/linear" {
		t.Fatalf("wrapped http connector = %+v", got[1])
	}
}

func TestWrapConnectorMCPServersForReviewer_EmptyTypeEmptyURLAndIdempotent(t *testing.T) {
	dir := t.TempDir()
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	aoPath := filepath.Join(dir, "ao"+ext)
	mcpPath := filepath.Join(dir, "ao-mcp"+ext)
	if err := os.WriteFile(aoPath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mcpPath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}

	got := wrapConnectorMCPServersForReviewer(aoPath, []ports.ChatMCPServerConfig{
		// Empty Type with launch URL must be treated as stdio and wrapped with EnvLaunchURL.
		{
			Name:    "unity-antigravity-v2",
			Type:    "",
			URL:     "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch",
			Headers: map[string]string{"Authorization": "Bearer tok-1"},
		},
		// Uppercase STDIO with launch URL must also be wrapped.
		{
			Name:    "blender-mcp",
			Type:    "STDIO",
			URL:     "http://127.0.0.1:3001/mcp/s/rev-1/connectors/blender-mcp/launch",
			Headers: map[string]string{"Authorization": "Bearer tok-2"},
		},
		// Stdio with BOTH empty Command and empty URL must be dropped safely.
		{
			Name: "broken-empty-type",
			Type: "",
		},
		{
			Name: "broken-stdio-empty-url",
			Type: "stdio",
		},
		// Already-runnable stdio command stays untouched.
		{
			Name:    "already-runnable",
			Type:    "stdio",
			Command: "/usr/bin/custom-mcp",
			Args:    []string{"--serve"},
		},
	})
	if len(got) != 3 {
		t.Fatalf("len(got) = %d, want 3 (%+v)", len(got), got)
	}
	if got[0].Name != "unity-antigravity-v2" || got[0].Type != "stdio" || got[0].Command != mcpPath ||
		got[0].Env[mcpserver.EnvLaunchURL] != "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch" {
		t.Fatalf("empty-type stdio wrap = %+v", got[0])
	}
	if got[1].Name != "blender-mcp" || got[1].Command != mcpPath {
		t.Fatalf("case-insensitive STDIO wrap = %+v", got[1])
	}
	if got[2].Name != "already-runnable" || got[2].Command != "/usr/bin/custom-mcp" {
		t.Fatalf("already-runnable stdio = %+v", got[2])
	}

	// Second wrap pass must be idempotent (never double-wrap or drop runnable Command).
	again := wrapConnectorMCPServersForReviewer(aoPath, got)
	if len(again) != 3 || again[0].Command != mcpPath || again[2].Command != "/usr/bin/custom-mcp" {
		t.Fatalf("idempotent second pass = %+v", again)
	}

	// Empty executable resolves via agentlaunch.Executable()/os.Executable() and still wraps cleanly.
	withDefaultExe := wrapConnectorMCPServersForReviewer("", []ports.ChatMCPServerConfig{
		{
			Name:    "unity-antigravity-v2",
			Type:    "stdio",
			URL:     "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch",
			Headers: map[string]string{"Authorization": "Bearer tok-3"},
		},
	})
	if len(withDefaultExe) != 1 || strings.TrimSpace(withDefaultExe[0].Command) == "" ||
		withDefaultExe[0].Env[mcpserver.EnvLaunchURL] != "http://127.0.0.1:3001/mcp/s/rev-1/connectors/unity-antigravity-v2/launch" {
		t.Fatalf("default executable wrap = %+v", withDefaultExe)
	}
}

type captureMCPChatConv struct {
	id     string
	events chan ports.ChatEvent
}

func (c *captureMCPChatConv) ProviderConversationID() string { return c.id }
func (c *captureMCPChatConv) Capabilities() ports.ChatCapabilities {
	return ports.ChatCapabilities{
		ports.ChatCapabilityStreaming: true,
		ports.ChatCapabilityApprovals: true,
		ports.ChatCapabilityInterrupt: true,
		ports.ChatCapabilityResume:    true,
	}
}
func (c *captureMCPChatConv) SendTurn(context.Context, ports.ChatUserMessage) (ports.ChatTurnRef, error) {
	return ports.ChatTurnRef{ProviderTurnID: "turn-1"}, nil
}
func (c *captureMCPChatConv) Interrupt(context.Context, string) error { return nil }
func (c *captureMCPChatConv) ResolveRequest(context.Context, string, ports.ChatDecision) error {
	return nil
}
func (c *captureMCPChatConv) Events() <-chan ports.ChatEvent { return c.events }
func (c *captureMCPChatConv) Close() error {
	select {
	case <-c.events:
	default:
		close(c.events)
	}
	return nil
}

type captureMCPChatDriver struct {
	harness     domain.AgentHarness
	capturedCfg ports.ChatStartConfig
	started     bool
}

func (d *captureMCPChatDriver) Harness() domain.AgentHarness { return d.harness }
func (d *captureMCPChatDriver) Probe(context.Context) (ports.ChatCapabilities, error) {
	return ports.ChatCapabilities{
		ports.ChatCapabilityStreaming: true,
		ports.ChatCapabilityApprovals: true,
		ports.ChatCapabilityInterrupt: true,
		ports.ChatCapabilityResume:    true,
	}, nil
}
func (d *captureMCPChatDriver) Start(_ context.Context, cfg ports.ChatStartConfig) (ports.ChatConversation, error) {
	d.started = true
	d.capturedCfg = cfg
	return &captureMCPChatConv{id: "prov-specqa-1", events: make(chan ports.ChatEvent)}, nil
}
func (d *captureMCPChatDriver) Resume(context.Context, ports.ChatResumeConfig) (ports.ChatConversation, error) {
	return nil, errors.New("unexpected resume")
}

type captureMCPChatRegistry struct {
	driver ports.ChatDriver
}

func (r captureMCPChatRegistry) Driver(h domain.AgentHarness) (ports.ChatDriver, error) {
	if r.driver != nil && r.driver.Harness() == h {
		return r.driver, nil
	}
	return nil, ports.ErrChatUnsupported
}
func (r captureMCPChatRegistry) SupportsChat(h domain.AgentHarness) bool {
	return r.driver != nil && r.driver.Harness() == h
}

func TestChatLauncherStartReviewChat_SpecQAWrapsPrePopulatedUnityStdioConnector(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	ws := t.TempDir()
	if err := st.UpsertProject(ctx, domain.ProjectRecord{ID: "p-unity", Path: ws, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	worker, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p-unity",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessAgy,
		Mode:      domain.SessionModeChat,
		Metadata:  domain.SessionMetadata{WorkspacePath: ws},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	const reviewID = "harness-specqa-unity-1"
	if err := st.UpsertReview(ctx, domain.Review{
		ID:        reviewID,
		SessionID: worker.ID,
		ProjectID: "p-unity",
		Harness:   domain.ReviewerHarness("agy-specqa"),
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}

	driver := &captureMCPChatDriver{harness: domain.HarnessAgy}
	chatSvc := chatsvc.New(chatsvc.Options{
		Store:    st,
		Sessions: st,
		Drivers:  captureMCPChatRegistry{driver: driver},
		NewID:    uuid.NewString,
	})
	launcher := chatLauncher{svc: chatSvc}

	// Pass pre-populated raw ForSession stdio descriptor (empty Command + launch URL)
	// straight into StartReviewChat as SPEC_QA: chatLauncher MUST wrap it so ACP never
	// fails with `ACP MCP server "unity-antigravity-v2" requires a command`.
	convID, err := launcher.StartReviewChat(ctx, reviewcore.ReviewerChatStart{
		ReviewID:      reviewID,
		WorkerID:      worker.ID,
		ProjectID:     "p-unity",
		Harness:       domain.HarnessAgy,
		DataDir:       t.TempDir(),
		WorkspacePath: ws,
		ReadOnly:      true,
		ReviewerRole:  reviewcore.ReviewerRoleSpecQA,
		MCPServers: []ports.ChatMCPServerConfig{
			{
				Name:    "unity-antigravity-v2",
				Type:    "stdio",
				URL:     "http://127.0.0.1:3001/mcp/s/" + reviewID + "/connectors/unity-antigravity-v2/launch",
				Headers: map[string]string{"Authorization": "Bearer specqa-secret"},
			},
			{
				Name: "broken-no-url-no-cmd",
				Type: "",
			},
		},
	})
	if err != nil {
		t.Fatalf("StartReviewChat(SPEC_QA): %v", err)
	}
	defer func() { _ = launcher.StopReviewChat(context.Background(), reviewID) }()
	if convID != "prov-specqa-1" || !driver.started {
		t.Fatalf("convID=%q started=%v", convID, driver.started)
	}
	if len(driver.capturedCfg.MCPServers) != 1 {
		t.Fatalf("captured MCPServers = %+v, want 1 wrapped unity-antigravity-v2", driver.capturedCfg.MCPServers)
	}
	srv := driver.capturedCfg.MCPServers[0]
	if srv.Name != "unity-antigravity-v2" || srv.Type != "stdio" || strings.TrimSpace(srv.Command) == "" ||
		srv.Env[mcpserver.EnvLaunchURL] != "http://127.0.0.1:3001/mcp/s/"+reviewID+"/connectors/unity-antigravity-v2/launch" ||
		srv.Env[mcpserver.EnvRelayAuthorization] != "Bearer specqa-secret" {
		t.Fatalf("expected wrapped runnable unity-antigravity-v2 command, got %+v", srv)
	}
}
