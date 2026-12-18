package daemon

import (
	"context"
	"log/slog"
	"os"
	"time"

	telemetryadapter "github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/observe/sentryobs"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

// aggregatedEventNames are the event names prone to bursts (crash loops,
// retry storms) that get folded into one rollup event per minute instead of
// one PostHog event per occurrence, and correspondingly get the generous
// daily rate-limit tier since their per-occurrence cost is already gone (see
// RateLimitedSink's eventsPerNamePerDayAggregated). Must match the event
// names as actually emitted (see httpd/router.go and httpd/recover.go /
// httpd/log.go) exactly, including underscores - there is no compile-time
// check tying this list to the emit sites.
//
// Deliberately does NOT include ao.cli.invoked or ao.app.active: those are
// already deduped to at most once per command-path/day (ao.cli.invoked) or
// once per day (ao.app.active) at the httpd layer before they ever reach a
// sink, including for ao hooks/ao pty-host and high-frequency polling
// commands like ao status/ao session ls - adding them here would double up
// on dedup logic that already owns that job and gains nothing.
var aggregatedEventNames = []string{
	"ao.http.5xx",
	"ao.daemon.panic",
}

// newRateLimitedRemote wraps the billed remote sink in the per-event-name
// rate ceilings, with the exemptions below.
func newRateLimitedRemote(remote ports.EventSink) *telemetryadapter.RateLimitedSink {
	rateLimited := telemetryadapter.NewRateLimitedSink(remote, aggregatedEventNames)
	// CLI usage is already one event per command path and error kind. The
	// minute cap would drop most of that daily burst. The day cap stays.
	rateLimited.SkipMinuteWindow("ao.usage.cli_usage_errors")
	rateLimited.SkipMinuteWindow("ao.mcp_tools.called")
	rateLimited.SkipMinuteWindow("ao.usage.messages_sent", "ao.usage.worker_pr_associated", "ao.usage.worker_pr_merged", "ao.prs.closed")
	rateLimited.UseUsageDailyWindow("ao.usage.messages_sent", "ao.usage.worker_pr_associated", "ao.usage.worker_pr_merged", "ao.prs.closed")
	// One event per notification per channel, joined to its opens by a hashed
	// ID: a dropped send overstates the open rate, so neither the minute cap
	// nor the default daily cap applies; the usage ceiling stays as a backstop.
	rateLimited.SkipMinuteWindow("ao.notifications.sent")
	rateLimited.UseUsageDailyWindow("ao.notifications.sent")
	// One registration sends one event per content category and size band,
	// all at once: the minute cap would drop the same kinds every time a
	// batch has more than five. The day cap stays.
	rateLimited.SkipMinuteWindow("ao.artifacts.registered")
	return rateLimited
}

// newTelemetrySink returns the local SQLite telemetry sink (when enabled) and
// the local identity store. Outbound remote telemetry export (PostHog) is
// disabled in Multi-Agents-Harness.
func newTelemetrySink(cfg config.Config, store *sqlite.Store, log *slog.Logger) (ports.EventSink, ports.TelemetryIdentityStore, bool) {
	if !cfg.Telemetry.Events {
		return telemetryadapter.NoopSink{}, standaloneIdentity(cfg, log), false
	}
	local := telemetryadapter.NewLocalSQLiteSink(store, log, cfg.Telemetry.LocalRetention)
	return local, standaloneIdentity(cfg, log), false
}

const writeLockHeldEvent = "ao.daemon.write_lock_held"

func recordSlowWriteLocks(store *sqlite.Store, sink ports.EventSink) {
	store.SetWriteLockObserver(func(caller string, held time.Duration) {
		sink.Emit(context.Background(), ports.TelemetryEvent{
			Name:       writeLockHeldEvent,
			Source:     "daemon",
			OccurredAt: time.Now().UTC(),
			Level:      ports.TelemetryLevelWarn,
			Payload:    map[string]any{"caller": caller, "duration_ms": held.Milliseconds()},
		})
	})
}

// Recording is independent of sink startup so a temporary remote setup
// failure does not lose accepted local usage facts.
func configureUsageRecording(cfg config.Config, store *sqlite.Store, identity ports.TelemetryIdentityStore) {
	if !cfg.Telemetry.Events || cfg.Telemetry.Remote != config.TelemetryRemotePostHog || identity == nil {
		return
	}
	store.SetUsageTelemetryAllowed(func() bool { return !identity.OptedOut() })
}

// standaloneIdentity serves the identity routes when nothing is exported, so the
// phone still learns the opt-out state and the install ID.
func standaloneIdentity(cfg config.Config, log *slog.Logger) ports.TelemetryIdentityStore {
	if cfg.DataDir == "" {
		return nil
	}
	ident, err := telemetryadapter.NewIdentity(cfg.DataDir)
	if err != nil {
		log.Warn("telemetry identity unavailable", "error", err)
		return nil
	}
	return ident
}

// gitHubLoginRetryDelays space the attempts to resolve the operator's GitHub
// login after daemon start. A fresh install usually has no token yet, so the
// later attempts catch a PAT or `gh auth login` done shortly after launch.
// ponytail: fixed schedule, then give up until the next daemon start.
var gitHubLoginRetryDelays = []time.Duration{0, 30 * time.Second, 2 * time.Minute, 10 * time.Minute}

// startGitHubLoginResolver resolves the authenticated human GitHub login in the
// background and stores it on the telemetry identity, so every exported daemon
// event carries github_actor, not just ao.sessions.spawned. The provider is
// rebuilt per attempt because it reads the token at construction. Only the
// authenticated GitHub account is used, never git config.
func startGitHubLoginResolver(ctx context.Context, cfg config.Config, ident ports.TelemetryIdentityStore, log *slog.Logger) {
	if ident == nil || !cfg.Telemetry.Events || cfg.Telemetry.Remote != config.TelemetryRemotePostHog {
		return
	}
	go func() {
		defer sentryobs.RecoverBackground()
		for _, delay := range gitHubLoginRetryDelays {
			select {
			case <-ctx.Done():
				return
			case <-time.After(delay):
			}
			scm := newMultiSCMProvider(log)
			if scm == nil {
				continue
			}
			attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
			identity, err := scm.AuthenticatedIdentityForProvider(attempt, "github", "")
			cancel()
			if err == nil && identity.Human && identity.Login != "" {
				ident.SetGitHubLogin(identity.Login)
				return
			}
		}
	}()
}

// emitInstallLifecycleEvents sends ao.app.installed once, on the first daemon
// start of a brand-new install. hasPriorState reports whether the local store
// already holds projects or sessions: an install ID created on upgrade (or
// after the file was lost) is then not a new install, so the event is spent
// without being sent. The event is reserved durably before it is queued, so a
// restart cannot send it twice.
func emitInstallLifecycleEvents(cfg config.Config, ident ports.TelemetryIdentityStore, sink ports.EventSink, hasPriorState func(context.Context) bool, log *slog.Logger) {
	if ident == nil || !cfg.Telemetry.Events {
		return
	}
	ctx := context.Background()
	prior := hasPriorState != nil && hasPriorState(ctx)
	marked, err := ident.MarkInstalledEvent(ctx)
	if err != nil {
		log.Warn("record telemetry install event", "error", err)
		return
	}
	if !marked || prior {
		return
	}
	sink.Emit(ctx, ports.TelemetryEvent{
		Name:       "ao.app.installed",
		Source:     "daemon",
		OccurredAt: time.Now().UTC(),
		Level:      ports.TelemetryLevelInfo,
		Payload:    map[string]any{"launcher": daemonLauncher(os.Getenv)},
	})
}

// storeHasPriorState reports whether the store already has projects or
// committed sessions. A read error counts as prior state: a missed install
// event is safer than a false one.
func storeHasPriorState(store *sqlite.Store) func(context.Context) bool {
	return func(ctx context.Context) bool {
		if sessions, err := store.LifetimeSessions(ctx); err != nil || sessions > 0 {
			return true
		}
		projects, err := store.CountProjectsIncludingArchived(ctx)
		return err != nil || projects > 0
	}
}

// daemonLauncher reports who started this daemon. The desktop supervisor
// always sets AO_OWNER (app or persistent); a CLI-started daemon has none.
// The common client property stays "cli" for every daemon event, so this is
// how install events split desktop from CLI-only installs.
func daemonLauncher(getenv func(string) string) string {
	if getenv("AO_OWNER") != "" {
		return "desktop"
	}
	return "cli"
}

// installMilestones backs first_for_install. Returned as a nil interface (not
// a typed nil) when there is no data dir, so services omit the property.
func installMilestones(cfg config.Config) ports.InstallMilestones {
	if m := telemetryadapter.NewMilestones(cfg.DataDir); m != nil {
		return m
	}
	return nil
}
