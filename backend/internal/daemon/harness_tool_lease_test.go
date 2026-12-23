package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/connectors"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// toolLeaseFixture is a real database, a real git workspace and the real
// connector routes; only the AI programs are missing.
type toolLeaseFixture struct {
	t        *testing.T
	ctx      context.Context
	dataDir  string
	root     string
	project  domain.ProjectID
	store    *sqlite.Store
	server   *httptest.Server
	sessions *fakeConnectorSessions
}

func newToolLeaseFixture(t *testing.T) *toolLeaseFixture {
	t.Helper()
	// Native connectors of the person who runs the tests stay out.
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	f := &toolLeaseFixture{t: t, ctx: context.Background(), dataDir: t.TempDir(), project: domain.ProjectID("proj-" + uuid.NewString()[:8])}
	store, err := openStore(config.Config{DataDir: f.dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	f.store = store
	f.root, _ = initTestGitWorktree(t)
	if out, err := exec.Command("git", "-C", f.root, "checkout", "-b", "dev-tool-lease").CombinedOutput(); err != nil {
		t.Fatalf("git checkout: %v\n%s", err, out)
	}
	if err := store.UpsertProject(f.ctx, domain.ProjectRecord{ID: string(f.project), Path: f.root, RegisteredAt: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	svc := f.startDaemon()
	for _, in := range []connectors.Input{
		{Key: "unity-antigravity-v2", Transport: connectors.TransportStdio, Command: "suite-server"},
		{Key: "web", Transport: connectors.TransportHTTP, URL: "https://mcp.example.com/mcp"},
	} {
		if _, err := svc.Create(f.ctx, in); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

// startDaemon wires the connector routes as a daemon start does. A second call
// stands for a restart: same data folder, new start time.
func (f *toolLeaseFixture) startDaemon() *connectors.Service {
	f.t.Helper()
	svc := connectors.New(f.dataDir, "http://127.0.0.1:1")
	f.wire(svc, f.store, f.store)
	return svc
}

func (f *toolLeaseFixture) wire(svc *connectors.Service, store connectorStore, leases toolLeaseStore) {
	f.sessions = &fakeConnectorSessions{}
	wireConnectors(svc, store, f.sessions)
	router := chi.NewRouter()
	(&controllers.ConnectorsController{Svc: newToolLeases(svc, leases)}).RegisterRoot(router)
	f.server = httptest.NewServer(router)
	f.t.Cleanup(f.server.Close)
}

func (f *toolLeaseFixture) session(kind domain.SessionKind, scope string) domain.SessionID {
	f.t.Helper()
	now := time.Now().UTC()
	rec, err := f.store.CreateSession(f.ctx, domain.SessionRecord{
		ProjectID: f.project, Kind: kind, Harness: domain.HarnessCodex, Mode: domain.SessionModeChat,
		Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{Branch: "dev-tool-lease", WorkspacePath: f.root, ControllerGeneration: "gen-1", ProviderConversationID: "thread-1"}, CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.store.CreateConversation(f.ctx, "conv-"+string(rec.ID), domain.ConversationScopeSession, f.project, rec.ID, now); err != nil {
		f.t.Fatal(err)
	}
	if scope != "" {
		if _, err := f.store.UpsertHarnessGrant(f.ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID: rec.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-LAT-2", Phase: sqlitestore.HarnessPhase2,
		}); err != nil {
			f.t.Fatal(err)
		}
	}
	return rec.ID
}

// turn records a prompt this app sent, begun now. It returns the turn's id.
func (f *toolLeaseFixture) turn(sid domain.SessionID, origin domain.MessageOrigin) string {
	f.t.Helper()
	id := f.queue(sid, origin)
	f.begin(id)
	return id
}

func (f *toolLeaseFixture) queue(sid domain.SessionID, origin domain.MessageOrigin) string {
	f.t.Helper()
	id := uuid.NewString()
	created, err := f.store.AppendUserMessage(f.ctx, "conv-"+string(sid), sid, "gen-1", domain.ConversationMessage{
		ID: "m-" + id, Origin: origin, Text: "go", ClientMessageID: "c-" + id,
	}, id, time.Now())
	if err != nil || !created {
		f.t.Fatalf("append message: %v %v", created, err)
	}
	return id
}

func (f *toolLeaseFixture) begin(turnID string) {
	f.t.Helper()
	if err := f.store.BindTurnToProvider(f.ctx, turnID, "p-"+turnID, time.Now()); err != nil {
		f.t.Fatal(err)
	}
	time.Sleep(3 * time.Millisecond)
}

func (f *toolLeaseFixture) lease(sid domain.SessionID, mode string, change func(*harnessloop.AcquireWorkspaceLeaseRequest)) *harnessloop.ActiveWorkspaceLease {
	f.t.Helper()
	req := harnessloop.AcquireWorkspaceLeaseRequest{
		ProjectID: f.project, SessionID: sid, RunID: uuid.NewString(), WorkspaceRoot: f.root,
		WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: mode, WaitTimeout: 10 * time.Second,
	}
	if change != nil {
		change(&req)
	}
	// A manager of its own each time: the daemon has several.
	lease, err := (&harnessloop.WorkspaceLeaseManager{Store: f.store}).Acquire(f.ctx, req)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = lease.Release(context.Background()) })
	time.Sleep(3 * time.Millisecond)
	return lease
}

func (f *toolLeaseFixture) release(lease *harnessloop.ActiveWorkspaceLease) {
	f.t.Helper()
	if err := lease.Release(f.ctx); err != nil {
		f.t.Fatal(err)
	}
	time.Sleep(3 * time.Millisecond)
}

type leaseAnswer struct {
	Action, Token, Message string
	status                 int
	cache                  string
}

func (f *toolLeaseFixture) bearer(sid string) string {
	f.t.Helper()
	entries := f.sessions.servers(f.ctx, sessionmanager.SessionConnectorsInput{SessionID: sid, ProjectID: f.project, Harness: domain.HarnessCodex})
	if len(entries) == 0 {
		f.t.Fatalf("session %s got no connectors", sid)
	}
	return entries[0].Headers["Authorization"]
}

func (f *toolLeaseFixture) ask(sid, connector, authorization string) leaseAnswer {
	f.t.Helper()
	req, err := http.NewRequestWithContext(f.ctx, http.MethodGet, f.server.URL+"/mcp/s/"+sid+"/connectors/"+connector+"/lease", http.NoBody)
	if err != nil {
		f.t.Fatal(err)
	}
	req.Header.Set("Authorization", authorization)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(resp.Body)
	out := leaseAnswer{Message: string(body)}
	if resp.StatusCode == http.StatusOK {
		out.Message = ""
		if err := json.Unmarshal(body, &out); err != nil {
			f.t.Fatalf("%v: %s", err, body)
		}
	}
	out.status, out.cache = resp.StatusCode, resp.Header.Get("Cache-Control")
	return out
}

func (f *toolLeaseFixture) want(sid domain.SessionID, action, token, why string) {
	f.t.Helper()
	got := f.ask(string(sid), "unity-antigravity-v2", f.bearer(string(sid)))
	if got.status != http.StatusOK || got.Action != action || got.Token != token || got.cache != "no-store" {
		f.t.Errorf("%s: got %d %q token=%v cache=%q %q, want %q", why, got.status, got.Action, got.Token != "", got.cache, got.Message, action)
	}
	if action == "refuse" && (!strings.Contains(got.Message, "over") || !strings.Contains(got.Message, "Stop")) {
		f.t.Errorf("%s: the refusal does not say that the task is over and to stop: %q", why, got.Message)
	}
}

const (
	zeroTouch = sqlitestore.HarnessAutonomyZeroTouchDevLease
	manual    = sqlitestore.HarnessAutonomyManualGrants
)

func TestToolLease_WorkerUnderItsLiveLease(t *testing.T) {
	f := newToolLeaseFixture(t)
	for mode, action := range map[string]string{zeroTouch: "token", manual: "forward"} {
		sid := f.session(domain.KindWorker, "src/**")
		lease := f.lease(sid, mode, nil)
		f.turn(sid, domain.MessageOriginAutomation)
		token := ""
		if action == "token" {
			token = lease.RawToken
		}
		f.want(sid, action, token, mode)
		f.release(lease)
		f.want(sid, "refuse", "", mode+" after the release")
		// The Owner writes again after the run.
		f.turn(sid, domain.MessageOriginHuman)
		f.want(sid, "forward", "", mode+": new message of the Owner after the run")
	}
}

func TestToolLease_OldTurnGainsNothingFromANewerLease(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	first := f.lease(sid, zeroTouch, nil)
	old := f.turn(sid, domain.MessageOriginAutomation)
	f.release(first)
	second := f.lease(sid, zeroTouch, nil)
	f.want(sid, "refuse", "", "old turn, newer live lease")
	// The database calls the old turn finished, a new prompt waits behind it,
	// and Codex starts a helper: the old turn is still the one that calls.
	if err := f.store.SettleTurnByID(f.ctx, old, domain.TurnStateFailed, "daemon restarted", time.Now()); err != nil {
		t.Fatal(err)
	}
	queued := f.queue(sid, domain.MessageOriginAutomation)
	if err := f.store.AdoptProviderTurn(f.ctx, "conv-"+string(sid), sid, "gen-1", "helper-"+old, "child-"+old, time.Now()); err != nil {
		t.Fatal(err)
	}
	f.want(sid, "refuse", "", "old turn with a queued prompt and a helper's turn")
	f.begin(queued)
	f.want(sid, "token", second.RawToken, "the new turn began")
	// A helper inside the new turn changes nothing either.
	if err := f.store.AdoptProviderTurn(f.ctx, "conv-"+string(sid), sid, "gen-1", "helper-"+queued, "child-"+queued, time.Now()); err != nil {
		t.Fatal(err)
	}
	f.want(sid, "token", second.RawToken, "helper inside the new turn")
	f.release(second)
	f.want(sid, "refuse", "", "after the second lease")
}

func TestToolLease_ExpiryAndRenewal(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	expiring := f.lease(sid, zeroTouch, func(r *harnessloop.AcquireWorkspaceLeaseRequest) { r.TTL = 2500 * time.Millisecond })
	f.turn(sid, domain.MessageOriginAutomation)
	f.want(sid, "token", expiring.RawToken, "before it expires")
	time.Sleep(time.Until(expiring.AcquiredAt.Add(2600 * time.Millisecond)))
	f.want(sid, "refuse", "", "expired but not released")
	f.release(expiring)
	f.want(sid, "refuse", "", "expired, then released")

	renewed := f.lease(sid, zeroTouch, func(r *harnessloop.AcquireWorkspaceLeaseRequest) {
		r.TTL, r.RenewInterval = 2500*time.Millisecond, 100*time.Millisecond
	})
	f.turn(sid, domain.MessageOriginAutomation)
	time.Sleep(time.Until(renewed.AcquiredAt.Add(2700 * time.Millisecond)))
	f.want(sid, "token", renewed.RawToken, "renewed past its first expiry")
}

func TestToolLease_NeedsTheSignedLeaseFile(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	lease := f.lease(sid, zeroTouch, nil)
	f.turn(sid, domain.MessageOriginAutomation)
	saved, err := os.ReadFile(lease.LeaseFilePath)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []struct {
		what   string
		change func() error
	}{
		{"of another run", func() error {
			return os.WriteFile(lease.LeaseFilePath, []byte(strings.Replace(string(saved), lease.TokenSHA256, strings.Repeat("0", 64), 1)), 0o600)
		}},
		{"not JSON", func() error { return os.WriteFile(lease.LeaseFilePath, []byte("{"), 0o600) }},
		{"gone", func() error { return os.Remove(lease.LeaseFilePath) }},
	} {
		if err := bad.change(); err != nil {
			t.Fatal(err)
		}
		f.want(sid, "forward", "", "lease file "+bad.what)
	}
	if err := os.WriteFile(lease.LeaseFilePath, saved, 0o600); err != nil {
		t.Fatal(err)
	}
	f.want(sid, "token", lease.RawToken, "lease file back")
}

func TestToolLease_OtherCallersNeverGetTheToken(t *testing.T) {
	f := newToolLeaseFixture(t)
	worker := f.session(domain.KindWorker, "src/**")
	lease := f.lease(worker, zeroTouch, nil)
	f.turn(worker, domain.MessageOriginAutomation)
	f.want(worker, "token", lease.RawToken, "the worker itself")

	chat, neighbour := f.session(domain.KindWorker, ""), f.session(domain.KindWorker, "src/**")
	for _, sid := range []domain.SessionID{chat, neighbour} {
		f.turn(sid, domain.MessageOriginHuman)
		f.want(sid, "forward", "", "another session of the same project")
	}
	review := domain.Review{ID: "review-" + string(worker), SessionID: worker, ProjectID: f.project, Harness: domain.ReviewerHarness("codex"), CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := f.store.UpsertReview(f.ctx, review); err != nil {
		t.Fatal(err)
	}
	f.want(domain.SessionID(review.ID), "forward", "", "the reviewer of the worker")
	f.release(lease)
	f.want(domain.SessionID(review.ID), "forward", "", "the reviewer after the lease")

	for name, sid := range map[string]domain.SessionID{
		"read-only audit": f.session(domain.KindWorker, "READ_ONLY"),
		"orchestrator":    f.session(domain.KindOrchestrator, ""),
	} {
		held := f.lease(sid, zeroTouch, nil)
		f.turn(sid, domain.MessageOriginAutomation)
		f.want(sid, "forward", "", name+" that holds a lease")
		f.release(held)
		f.want(sid, "refuse", "", name+" after its lease")
	}
	other := f.session(domain.KindWorker, "src/**")
	own := f.lease(other, zeroTouch, nil)
	f.turn(other, domain.MessageOriginAutomation)
	for _, connector := range []string{"web", "no-such"} {
		if got := f.ask(string(other), connector, f.bearer(string(other))); got.status == http.StatusOK || got.Token != "" || strings.Contains(got.Message, own.RawToken) {
			t.Fatalf("connector %s got an answer: %+v", connector, got)
		}
	}
	for _, authorization := range []string{"", "Bearer nothing", f.bearer(string(chat))} {
		if got := f.ask(string(other), "unity-antigravity-v2", authorization); got.status != http.StatusUnauthorized || strings.Contains(got.Message, "hlt_") {
			t.Fatalf("a caller without this session's own connector token: %+v", got)
		}
	}
	f.want(other, "token", own.RawToken, "with its own connector token")
}

func TestToolLease_TurnFromBeforeTheDaemonStarted(t *testing.T) {
	f := newToolLeaseFixture(t)
	task, chat := f.session(domain.KindWorker, "src/**"), f.session(domain.KindWorker, "")
	audit, boss := f.session(domain.KindWorker, "READ_ONLY"), f.session(domain.KindOrchestrator, "")
	for _, sid := range []domain.SessionID{task, chat, audit, boss} {
		f.turn(sid, domain.MessageOriginAutomation)
		f.want(sid, "forward", "", "no lease, same daemon")
	}
	f.startDaemon()
	time.Sleep(3 * time.Millisecond)
	f.want(task, "refuse", "", "task whose lease died with the old daemon")
	f.want(chat, "forward", "", "plain chat over a restart")
	f.want(audit, "forward", "", "read-only audit over a restart")
	f.want(boss, "forward", "", "orchestrator over a restart")
	// A new run in the same folder works at once, and only for its own turn.
	lease := f.lease(task, zeroTouch, nil)
	f.want(task, "refuse", "", "old turn while the new lease is live")
	f.turn(task, domain.MessageOriginAutomation)
	f.want(task, "token", lease.RawToken, "first turn of the new run")
}

type brokenTurnStore struct{ *sqlite.Store }

func (brokenTurnStore) LatestMainTurnStart(context.Context, domain.SessionID) (time.Time, bool, error) {
	return time.Time{}, false, errors.New("disk I/O error")
}

func TestToolLease_ADatabaseErrorIsNotPermission(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	lease := f.lease(sid, zeroTouch, nil)
	f.turn(sid, domain.MessageOriginAutomation)
	f.want(sid, "token", lease.RawToken, "healthy database")
	f.wire(connectors.New(f.dataDir, f.server.URL), f.store, brokenTurnStore{f.store})
	got := f.ask(string(sid), "unity-antigravity-v2", f.bearer(string(sid)))
	if got.status != http.StatusServiceUnavailable || got.Token != "" || strings.Contains(got.Message, "hlt_") {
		t.Fatalf("answer = %+v", got)
	}
}

func TestToolLease_WorktreeTaskEndsWithItsLease(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	lease := f.lease(sid, zeroTouch, func(r *harnessloop.AcquireWorkspaceLeaseRequest) {
		r.WorkspaceMode, r.TTL = sqlitestore.HarnessWorkspaceModeWorktree, 200*time.Millisecond
	})
	f.turn(sid, domain.MessageOriginAutomation)
	f.want(sid, "forward", "", "a worktree lease has no signed file")
	time.Sleep(300 * time.Millisecond)
	f.want(sid, "forward", "", "it holds no resource that could expire")
	f.release(lease)
	f.want(sid, "refuse", "", "after the run")
}
