package daemon

import (
	"context"
	"log/slog"
	"reflect"
	"testing"
	"time"

	telemetryadapter "github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

func TestNewTelemetrySink_DefaultsToNoopWhenDisabled(t *testing.T) {
	sink, _, active := newTelemetrySink(config.Config{}, nil, slog.Default())
	if active {
		t.Fatal("remote export active while events disabled")
	}
	if _, ok := sink.(telemetryadapter.NoopSink); !ok {
		t.Fatalf("sink type = %T, want telemetry.NoopSink", sink)
	}
}

func TestNewTelemetrySink_MetricsOnlyDoesNotEnableEvents(t *testing.T) {
	sink, _, active := newTelemetrySink(config.Config{Telemetry: config.TelemetryConfig{Metrics: true}}, nil, slog.Default())
	if active {
		t.Fatal("remote export active with metrics only")
	}
	if _, ok := sink.(telemetryadapter.NoopSink); !ok {
		t.Fatalf("sink type = %T, want telemetry.NoopSink when only metrics are enabled", sink)
	}
}

func TestNewTelemetrySink_UsesLocalSQLiteWhenEnabled(t *testing.T) {
	dataDir := t.TempDir()
	store, err := sqlitetest.Open(dataDir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	sink, _, active := newTelemetrySink(config.Config{Telemetry: config.TelemetryConfig{Events: true}, DataDir: dataDir}, store, slog.Default())
	if active {
		t.Fatal("remote export active with local sink")
	}
	local, ok := sink.(*telemetryadapter.LocalSQLiteSink)
	if !ok {
		t.Fatalf("sink type = %T, want *telemetry.LocalSQLiteSink", sink)
	}
	t.Cleanup(func() { _ = local.Close(t.Context()) })
}

func TestNewTelemetrySink_MissingRemoteCredentialsDisablesRemoteUsage(t *testing.T) {
	dataDir := t.TempDir()
	store, err := sqlitetest.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	cfg := config.Config{DataDir: dataDir,
		Telemetry: config.TelemetryConfig{Events: true, Remote: config.TelemetryRemotePostHog}}
	sink, identity, active := newTelemetrySink(cfg, store, slog.Default())
	if active || identity == nil {
		t.Fatalf("active = %v, identity = %T, want inactive local sink with identity", active, identity)
	}
	if _, ok := sink.(*telemetryadapter.LocalSQLiteSink); !ok {
		t.Fatalf("sink type = %T, want local sink", sink)
	}
	t.Cleanup(func() { _ = sink.Close(t.Context()) })
	configureUsageRecording(cfg, store, identity)
	now := time.Now().UTC()
	if err := store.UpsertProject(t.Context(), domain.ProjectRecord{ID: "project", Path: dataDir, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(t.Context(), domain.SessionRecord{ProjectID: "project", Kind: domain.KindWorker,
		Harness: domain.HarnessClaudeCode, Activity: domain.Activity{State: domain.ActivityActive, LastActivityAt: now},
		CreatedAt: now, UpdatedAt: now})
	if err != nil {
		t.Fatal(err)
	}
	conversation, err := store.CreateConversation(t.Context(), "conversation", domain.ConversationScopeSession, "project", session.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	if created, err := store.AppendUserMessage(t.Context(), conversation.ID, session.ID, "generation",
		domain.ConversationMessage{ID: "message", Text: "private", Origin: domain.MessageOriginHuman}, "turn", now); err != nil || !created {
		t.Fatalf("message created = %v, err = %v", created, err)
	}
	batches, err := store.DrainUsageMessages(t.Context(), 10, false, identity.Snapshot().InstallID)
	if err != nil || len(batches) != 1 || batches[0].Count != 1 {
		t.Fatalf("pending usage with unavailable remote = %+v, err = %v", batches, err)
	}
}

func TestNewTelemetrySink_RemotePostHogDisabledEvenWhenConfigured(t *testing.T) {
	t.Setenv("AO_TELEMETRY_REMOTE", "posthog")
	dataDir := t.TempDir()
	store, err := sqlitetest.Open(dataDir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	sink, _, active := newTelemetrySink(config.Config{
		DataDir: dataDir,
		Telemetry: config.TelemetryConfig{
			Events:      true,
			Remote:      config.TelemetryRemotePostHog,
			PostHogKey:  "phc_test",
			PostHogHost: "https://example.invalid",
		},
	}, store, slog.Default())
	if active {
		t.Fatal("remote export active; outbound PostHog must stay disabled")
	}
	local, ok := sink.(*telemetryadapter.LocalSQLiteSink)
	if !ok {
		t.Fatalf("sink type = %T, want *telemetry.LocalSQLiteSink", sink)
	}
	t.Cleanup(func() { _ = local.Close(t.Context()) })
}

type lifecycleCaptureSink struct{ names []string }

func (s *lifecycleCaptureSink) Emit(_ context.Context, ev ports.TelemetryEvent) {
	s.names = append(s.names, ev.Name+":"+ev.Payload["launcher"].(string))
}
func (s *lifecycleCaptureSink) Close(context.Context) error { return nil }

func TestEmitInstallLifecycleEventsFreshInstallOnce(t *testing.T) {
	dataDir := t.TempDir()
	cfg := config.Config{DataDir: dataDir, Telemetry: config.TelemetryConfig{
		Events: true, Remote: config.TelemetryRemotePostHog, PostHogKey: "phc_test", PostHogHost: "https://us.i.posthog.com",
	}}
	t.Setenv("AO_OWNER", "app")
	empty := func(context.Context) bool { return false }
	ident, err := telemetryadapter.NewIdentity(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	sink := &lifecycleCaptureSink{}
	emitInstallLifecycleEvents(cfg, ident, sink, empty, slog.Default())
	if want := []string{"ao.app.installed:desktop"}; !reflect.DeepEqual(sink.names, want) {
		t.Fatalf("first start = %v, want %v", sink.names, want)
	}

	restarted, err := telemetryadapter.NewIdentity(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	sink = &lifecycleCaptureSink{}
	emitInstallLifecycleEvents(cfg, restarted, sink, empty, slog.Default())
	if len(sink.names) != 0 {
		t.Fatalf("restart re-sent %v", sink.names)
	}
}

// An upgrade can create the install ID file today (an older build never wrote
// one, or it was lost). Existing projects or sessions prove it is not new: the
// install event is spent without being sent, and never sent later either.
func TestEmitInstallLifecycleEventsSkipsUpgradeWithPriorState(t *testing.T) {
	dataDir := t.TempDir()
	cfg := config.Config{DataDir: dataDir, Telemetry: config.TelemetryConfig{Events: true}}
	t.Setenv("AO_OWNER", "")
	ident, err := telemetryadapter.NewIdentity(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if !ident.FreshInstall() {
		t.Fatal("precondition: a just-created install ID looks fresh")
	}
	sink := &lifecycleCaptureSink{}
	emitInstallLifecycleEvents(cfg, ident, sink, func(context.Context) bool { return true }, slog.Default())
	if len(sink.names) != 0 {
		t.Fatalf("upgrade sent %v, want nothing", sink.names)
	}
	restarted, err := telemetryadapter.NewIdentity(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	emitInstallLifecycleEvents(cfg, restarted, sink, func(context.Context) bool { return false }, slog.Default())
	if len(sink.names) != 0 {
		t.Fatalf("later start sent %v, want nothing", sink.names)
	}
}

func TestStoreHasPriorState(t *testing.T) {
	ctx := context.Background()
	store := sqlitetest.MustOpen(t)
	if storeHasPriorState(store)(ctx) {
		t.Fatal("empty store reported prior state")
	}
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: "existing", Path: "/repo/existing", RegisteredAt: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	if !storeHasPriorState(store)(ctx) {
		t.Fatal("store with a project reported no prior state")
	}
}

func TestDaemonLauncher(t *testing.T) {
	for owner, want := range map[string]string{"app": "desktop", "persistent": "desktop", "": "cli"} {
		if got := daemonLauncher(func(string) string { return owner }); got != want {
			t.Errorf("AO_OWNER=%q launcher = %q, want %q", owner, got, want)
		}
	}
}
