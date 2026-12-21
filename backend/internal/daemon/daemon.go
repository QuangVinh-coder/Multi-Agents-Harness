// Package daemon owns the Agent Orchestrator backend process: config loading,
// loopback HTTP serving, durable storage, CDC fan-out, lifecycle wiring, and
// graceful shutdown.
package daemon

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	agyagent "github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/agy"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/binaryutil"
	claudecodeagent "github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	codexagent "github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/codex"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/modelcatalog"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agentaccount"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/codexappserver"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	chatdriverregistry "github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/registry"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/cuadriver"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/reviewer"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/runtime/ptyexec"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/runtime/runtimeselect"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/systemexec"
	telemetryadapter "github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry/policyauthority"
	"github.com/aoagents/agent-orchestrator/backend/internal/agentlaunch"
	"github.com/aoagents/agent-orchestrator/backend/internal/approval"
	"github.com/aoagents/agent-orchestrator/backend/internal/approvalnotify"
	"github.com/aoagents/agent-orchestrator/backend/internal/attachmentstore"
	"github.com/aoagents/agent-orchestrator/backend/internal/attention"
	"github.com/aoagents/agent-orchestrator/backend/internal/autoreview"
	"github.com/aoagents/agent-orchestrator/backend/internal/browserruntime"
	"github.com/aoagents/agent-orchestrator/backend/internal/browserstream"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/clienttz"
	"github.com/aoagents/agent-orchestrator/backend/internal/codexops"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/daemon/supervisor"
	"github.com/aoagents/agent-orchestrator/backend/internal/datadirlock"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessendpoint"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/hostupdate"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/lifecyclelog"
	"github.com/aoagents/agent-orchestrator/backend/internal/mobilebridge"
	"github.com/aoagents/agent-orchestrator/backend/internal/notify"
	"github.com/aoagents/agent-orchestrator/backend/internal/notifytelemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/observe/sentryobs"
	usagepipeline "github.com/aoagents/agent-orchestrator/backend/internal/observe/usage"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/presence"
	"github.com/aoagents/agent-orchestrator/backend/internal/preview"
	"github.com/aoagents/agent-orchestrator/backend/internal/previewserver"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/providerkeys"
	"github.com/aoagents/agent-orchestrator/backend/internal/push"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/runfile"
	agentsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/agent"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/agentaccounts"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/agentauth"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/agentmcp"
	awakesvc "github.com/aoagents/agent-orchestrator/backend/internal/service/awake"
	browsersvc "github.com/aoagents/agent-orchestrator/backend/internal/service/browser"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/computeruse"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/connectors"
	devimportsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/devimport"
	fsbrowsersvc "github.com/aoagents/agent-orchestrator/backend/internal/service/fsbrowser"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/githubpat"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/hookprocess"
	importsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/importer"
	linkpreviewsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/linkpreview"
	notificationsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/notification"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/panes"
	prsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/pr"
	projectsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/project"
	prpreviewsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/prpreview"
	reportsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/report"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/sessionimport"
	settingssvc "github.com/aoagents/agent-orchestrator/backend/internal/service/settings"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/shellagent"
	shelltermsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/shellterm"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/systemcheck"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/systeminstall"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/terminaltitle"
	usagesvc "github.com/aoagents/agent-orchestrator/backend/internal/service/usage"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/skillassets"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/terminal"
	"github.com/aoagents/agent-orchestrator/backend/internal/webhook"
)

// usageReconcileTick is the safety-net interval for the usage pipeline
// reconcile: hookless resume transcripts and silently lost fsnotify watches
// are healed on this cadence even when no event or hook fires.
const usageReconcileTick = 3 * time.Minute

// previewIdlePollInterval is how often the preview poller re-lists sessions
// while it watches no preview. A session change brings it back to its 250 ms
// interval at once, so this only backs that up.
const previewIdlePollInterval = 5 * time.Second

const chatHibernateSweepTick = 30 * time.Second

// workspaceCleanupSweepTick paces the terminated-session cleanup reconcile.
// Its work is retry and bookkeeping, not anything a user waits on.
const workspaceCleanupSweepTick = 10 * time.Minute

// usageLimitIdleRescan is how often the usage-limit loop scans while no turn is
// armed or resuming, no account handoff is in flight, and handoff is off.
// Arming a turn or turning handoff on wakes the loop at once, so this only
// backs those up.
const usageLimitIdleRescan = 30 * time.Second

// sentryEnvironment maps the daemon's app version to a Sentry environment so a
// nightly/edge build's issues do not mix with stable release health.
func sentryEnvironment(version string) string {
	v := strings.ToLower(strings.TrimSpace(version))
	switch {
	case v == "":
		return "unknown"
	case strings.Contains(v, "nightly"):
		return "nightly"
	case strings.Contains(v, "edge") || strings.Contains(v, "pr"):
		return "development"
	default:
		return "stable"
	}
}

// publishedVersion matches a release-stamped stable (0.14.10), release
// candidate (0.15.8-rc.1) or nightly (0.14.11-nightly.202611100625) version,
// the same pattern as the desktop app (frontend/src/shared/sentry-config.ts).
// A release candidate reports as stable (sentryEnvironment).
var publishedVersion = regexp.MustCompile(`^\d+\.\d+\.\d+(?:-nightly\.\d{12}|-rc\.\d+)?$`)

// publishedSentryDSN keeps Sentry off for any version that is not a published
// stable, release candidate or nightly build (an edge, PR, forked or unversioned copy). The
// desktop app also withholds the DSN from self-built copies.
func publishedSentryDSN(dsn, version string) string {
	if publishedVersion.MatchString(strings.TrimSpace(version)) {
		return dsn
	}
	return ""
}

// Session Manager asserts the terminal input gate's optional capabilities at
// runtime: a signature drift compiles but silently turns the send guard's
// keystroke fence off (#5711).
var _ interface {
	sessionmanager.TerminalInputGate
	sessionmanager.TerminalInputObserver
	sessionmanager.TerminalInputFencer
	sessionmanager.TerminalInputForgetter
} = (*terminal.Manager)(nil)

// daemonShutdownContext separates worker cancellation from signal cleanup.
// Keep stopSignals deferred until restoration and all shutdown stages finish:
// a second SIGTERM must not restore the default process-termination behavior.
func daemonShutdownContext() (ctx context.Context, cancelWorkers, stopSignals context.CancelFunc) {
	signalCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	ctx, cancelWorkers = context.WithCancel(signalCtx)
	return ctx, cancelWorkers, stopSignals
}

// Run starts the daemon and blocks until it exits. SIGINT/SIGTERM drive
// graceful shutdown through the HTTP server and background workers.
func Run(buildVersion string) (retErr error) {
	// ao.daemon.ready's steps start here, so config loading and data
	// directory preparation count toward the prepare step.
	steps := newStartupSteps(time.Now(), time.Now)
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	cfg.Telemetry.AppVersion = telemetryAppVersion(cfg.Telemetry.AppVersion, buildVersion)
	cfg.Telemetry.IsCI, cfg.Telemetry.IsContainer = telemetryadapter.DetectExecutionEnvironment()
	// Children inherit os.Environ(); the export settings stay in cfg only.
	config.ScrubTelemetryEnv()
	// A daemon started from an AO shell tab must not pass that tab's marker to
	// the agents it launches, or none of them would name itself to the daemon.
	// Shell tabs set it again explicitly.
	_ = os.Unsetenv(caller.ShellTerminalEnv)
	if cwd, err := os.Getwd(); err == nil {
		cfg.StartupWorkingDirectory = cwd
	}
	if err := stabilizeWorkingDirectory(cfg.DataDir); err != nil {
		return err
	}
	ignoreBrokenPipeSignal()

	// Persistent lifecycle record under <dataDir>/logs. stderr belongs to the
	// desktop app and is lost with it, so without this a daemon exit or crash
	// left no evidence of why.
	// Beside the desktop's logs (normally ~/.ao/logs), next to running.json.
	logRoot := cfg.DataDir
	if cfg.RunFilePath != "" {
		logRoot = filepath.Dir(cfg.RunFilePath)
	}
	lifecycle := lifecyclelog.Open(logRoot, cfg.Telemetry.AppVersion)
	startedAt := time.Now()
	startFields := lifecyclelog.ProcessContext()
	startFields["owner"] = os.Getenv("AO_OWNER")
	startFields["port"] = cfg.Port
	if err := lifecycle.InstallCrashOutput(); err != nil {
		startFields["crashOutput"] = "unavailable"
	}
	lifecycle.Record("daemon_start", startFields)
	defer func() {
		fields := map[string]any{"uptimeMs": time.Since(startedAt).Milliseconds()}
		if recovered := recover(); recovered != nil {
			fields["panic"] = true
			lifecycle.RecordError("daemon_exit", errors.Errorf("panic: %v", recovered), fields)
			panic(recovered)
		}
		if retErr != nil {
			lifecycle.RecordError("daemon_exit", retErr, fields)
			return
		}
		lifecycle.Record("daemon_exit", fields)
	}()

	log, openLogFile := newDaemonLogger()
	var browserRuntimeToken string
	if os.Getenv(browserruntime.RuntimeTokenStdinEnv) == "1" {
		browserRuntimeToken, err = browserruntime.ReadRuntimeToken(os.Stdin)
		if err != nil {
			return err
		}
	}
	if browserRuntimeToken == "" {
		browserRuntimeToken, err = browserruntime.NewToken()
		if err != nil {
			return err
		}
	}
	browserAuthority := browsersvc.NewAuthority()
	browserBroker := browserruntime.New(log, browserRuntimeToken)
	chrome := newChromeMode(cfg, log)
	var browserLifecycle sessionmanager.BrowserLifecycle = browserBroker
	if chrome != nil {
		browserLifecycle = chrome.lifecycle(browserBroker)
	}
	browserStreamBroker := browserstream.New(log, browserRuntimeToken)

	// Fail fast only if a daemon is genuinely still serving the recorded port.
	// CheckStale confirms the run-file's PID is alive, but that alone is not
	// proof a predecessor owns the port: the file leaks when the daemon is hard
	// killed without a graceful shutdown (the norm on Windows, where the desktop
	// supervisor can only TerminateProcess it), and Windows reuses the recorded
	// PID for unrelated processes. So a "live" PID is verified against an actual
	// /healthz probe; a run-file left by a crashed/hard-killed/reused-PID
	// predecessor is treated as stale and overwritten when the new server starts.
	if live, err := runfile.CheckStale(cfg.RunFilePath); err != nil {
		return errors.Errorf("inspect run-file: %w", err)
	} else if live != nil && runFileOwnerServing(&http.Client{Timeout: staleProbeTimeout}, config.LoopbackHost, live) {
		return errors.Errorf("daemon already running (pid %d, port %d); refusing to start", live.PID, live.Port)
	}

	// Take the data-directory lock before touching SQLite. The run-file check
	// above only proves nobody else owns this port/run file; it says nothing
	// about the data dir, so a second daemon with a different AO_PORT/AO_RUN_FILE
	// but the same AO_DATA_DIR would otherwise open and hot-migrate the database
	// underneath the first daemon, invalidating its prepared statements against
	// the new schema (issue #3716). The lock is scoped to the data dir alone and
	// is held until Run returns; a crashed holder's lock is dropped by the OS, so
	// a successor reclaims it with no stale-lock bookkeeping.
	//
	// A desktop takeover spawns this daemon as soon as the old one's /healthz
	// goes dark, which happens when its shutdown starts. With T = ShutdownTimeout
	// and I = installerShutdownTimeout, capped shutdown takes at most 7T+I+18s:
	//   - the HTTP drain and six stages capped at T each: failure dispatcher,
	//     background workers, agent-switch workers, Codex account-switch workers,
	//     chat StopAll, LAN listener; the harness installer gets I;
	//   - fixed caps: 5s agent-switch fault enqueue, 3s `tailscale serve off`,
	//     5s closed-lid lease release plus 3s caffeinate exit (keep-awake), and
	//     a 2s Sentry flush.
	// Wait 8T+I+18s (382s by default), one stage of margin. Run's uncapped waits
	// (startup reconcile, preview servers, chat side stops, usage, pricing,
	// lifecycle stack) are not covered: a predecessor stuck in one past the
	// wait still makes this daemon exit 75.
	installerShutdownTimeout := max(cfg.ShutdownTimeout, cmp.Or(cfg.InstallerShutdownTimeout, systeminstall.DefaultShutdownTimeout()))
	steps.done(stepPrepare)
	dataDirLock, err := lockDataDir(context.Background(), cfg.DataDir, dataDirTakeoverWait(cfg.ShutdownTimeout, installerShutdownTimeout), log)
	if err != nil {
		return err
	}
	steps.done(stepLockWait)
	openLogFile(cfg.DataDir)
	defer func() { _ = dataDirLock.Release() }()

	// Open the durable store and bring up the CDC substrate: DB triggers capture
	// changes into change_log, the poller tails it, and the broadcaster fans
	// events out to live transports.
	store, err := openStore(cfg, log)
	if err != nil {
		return err
	}
	defer func() { _ = store.Close() }()
	if _, err := store.RequeueClaimedReports(context.Background()); err != nil {
		return errors.Errorf("recover report delivery claims: %w", err)
	}
	steps.done(stepStoreOpen)
	// Refresh the embedded using-ao skill into the data dir so worker sessions
	// in any project can read the ao CLI catalog from a stable absolute path.
	// Non-fatal: the skill is an enhancement over `ao --help`, not required.
	if err := skillassets.Install(cfg.DataDir); err != nil {
		log.Warn("install AO skills", "err", err)
	}
	// Before any session starts: an AppImage remounts under a new path on every
	// launch, so sessions get a link under the data dir that follows it.
	if err := agentlaunch.UseStableExecutable(cfg.DataDir, os.Getenv); err != nil {
		log.Warn("link a stable ao for sessions of this AppImage", "err", err)
	}

	// The app owns the user's "Share error events" choice and writes it to the
	// policy file. It gates Sentry capture only: product telemetry answers to
	// AO_TELEMETRY_EVENTS alone, as documented.
	telemetryPolicy := policyauthority.New(filepath.Join(cfg.DataDir, policyauthority.FileName))
	sentryobs.SetPolicyCheck(func(ctx context.Context) bool {
		return telemetryPolicy.EventsAllowed(ctx, cfg.Telemetry.Events, cfg.Telemetry.EventsExplicit)
	})
	defer sentryobs.SetPolicyCheck(nil)
	telemetrySink, telemetryIdentity, remoteTelemetryActive := newTelemetrySink(cfg, store, log)
	configureUsageRecording(cfg, store, telemetryIdentity)
	recordSlowWriteLocks(store, telemetrySink)
	defer func() { _ = telemetrySink.Close(context.Background()) }()
	installID := ""
	if telemetryIdentity != nil {
		installID = telemetryIdentity.Snapshot().InstallID
	}
	// Initialize daemon Sentry once so a later policy opt-in works without a
	// restart. The policy gate is checked before every capture. An unavailable
	// install ID omits the tag without disabling error reporting.
	if err := sentryobs.Init(sentryobs.Config{
		DSN:         publishedSentryDSN(cfg.Telemetry.SentryDSN, cfg.Telemetry.AppVersion),
		InstallID:   installID,
		Release:     cfg.Telemetry.AppVersion,
		Environment: sentryEnvironment(cfg.Telemetry.AppVersion),
	}); err != nil {
		log.Warn("daemon sentry disabled", "err", err)
	}
	defer sentryobs.Flush(2 * time.Second)
	telemetrySink.Emit(context.Background(), ports.TelemetryEvent{
		Name:       "ao.daemon.started",
		Source:     "daemon",
		OccurredAt: time.Now().UTC(),
		Level:      ports.TelemetryLevelInfo,
		Payload: map[string]any{
			"port":  cfg.Port,
			"agent": cfg.Agent,
		},
	})
	emitInstallLifecycleEvents(cfg, telemetryIdentity, telemetrySink, storeHasPriorState(store), log)

	// signal.NotifyContext cancels ctx on SIGINT/SIGTERM, which drives the
	// graceful shutdown inside Server.Run and stops the background goroutines.
	ctx, stop, stopSignals := daemonShutdownContext()
	defer stopSignals()
	defer stop()
	var usage *usageTelemetryFlusher
	if remoteTelemetryActive && telemetryIdentity != nil {
		usage = startUsageTelemetry(ctx, store, telemetrySink, telemetryIdentity, installMilestones(cfg), log)
		defer func() {
			flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			usage.flush(flushCtx, false)
		}()
	}
	startGitHubLoginResolver(ctx, cfg, telemetryIdentity, log)
	cdcPipe, err := startCDC(ctx, store, log)
	if err != nil {
		return err
	}

	// Terminal streaming: the selected platform runtime supplies the
	// attach Stream and liveness; the CDC broadcaster feeds the session-state channel. The manager
	// is handed to httpd, which mounts it at /mux. Raw PTY bytes never flow
	// through the CDC change_log -- only session-state events do.
	runtimeAdapter := runtimeselect.New(log, cfg.RunFilePath)
	managedPreview := previewserver.New(log, cfg.DataDir)
	termMgr := terminal.NewManager(runtimeAdapter, cdcPipe.Broadcaster, log)
	// Agents split the desktop window's panes through this relay; the window
	// links to it over the terminal mux (ch "panes").
	paneBroker := panes.NewBroker()
	termMgr.SetPanes(paneSource{paneBroker})
	defer termMgr.Close()

	// The agent messenger sends validated user input to the session's live
	// runtime pane. Keep this path small until durable inbox semantics are needed.
	// Built before the Lifecycle Manager so the LCM can use it for SCM-driven
	// agent nudges (CI failure, review feedback, merge conflict).
	lifecycleMessenger := newModeAwareMessenger()
	notificationHub := notify.NewHub()
	notificationBarrier := &sync.Mutex{}
	notifier := notificationsvc.New(notificationsvc.Deps{
		Store: store, Publisher: notificationHub, Barrier: notificationBarrier, Logger: log,
	})
	cohort, hasCohort := telemetryadapter.ReadExperimentCohort(cfg.DataDir)
	notificationTelemetry := notifytelemetry.New(telemetrySink, cohort, hasCohort)
	notificationWriter := notify.New(notify.Deps{Store: store, Publisher: notificationHub, Barrier: notificationBarrier, Telemetry: notificationTelemetry})
	// Resolution transitions that happened while the daemon was down never
	// reached lifecycle, so re-check open notifications against the durable
	// session/PR facts before serving. Best-effort: a failure here only leaves
	// stale rows in the unresolved list, never blocks startup.
	if err := notificationWriter.Reconcile(ctx); err != nil {
		log.Warn("notification resolution reconcile failed", "err", err)
	}

	// Bring up the Lifecycle Manager and the reaper first: it makes the session
	// lifecycle write path live (reducer write -> store -> DB trigger ->
	// change_log -> poller -> broadcaster) and gives startSession the shared LCM.
	// The agent resolver is built before the LCM so lifecycle can consume the
	// adapter-declared active-turn steering capability; startSession reuses it.
	defaultAgent := cfg.Agent
	if defaultAgent == "" {
		defaultAgent = config.DefaultAgent
	}
	agents, err := buildAgentResolver(defaultAgent, log)
	if err != nil {
		stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("wire agent resolver: %w", err)
	}
	messenger := newSessionMessenger(store, runtimeAdapter, log, agents)

	// Stable, machine-bound host identity, served by the unauthenticated
	// GET /api/v1/identity probe. A failure here is not fatal: the probe then
	// answers 501 and the phone falls back to pairing without identity
	// verification, which is how it behaved before the probe existed.
	hostIdentity, identityErr := mobilebridge.EnsureLocalIdentity(cfg.DataDir)
	if identityErr != nil {
		log.Warn("could not establish host identity; /api/v1/identity will report unimplemented", "error", identityErr)
	}

	webhooks := webhook.NewDispatcher(cfg.DataDir, hostIdentity.HostID, log)
	webhookEvents, stopWebhookEvents := notificationHub.Subscribe("")
	lcStack := startLifecycle(ctx, cfg.DataDir, store, runtimeAdapter, lifecycleMessenger, notificationWriter, webhooks, telemetrySink, agents, log, cdcPipe.sessionChanges())
	steps.done(stepLifecycleSetup)
	// ao.sessions.ended joins the usage summaries through the same grouping IDs,
	// which are scoped to the install and only minted while export is on.
	lcStack.LCM.DeliveryTelemetry().SetInstallID(func() string {
		if telemetryIdentity == nil || telemetryIdentity.OptedOut() || telemetryIdentity.ExportSuppressed() {
			return ""
		}
		return telemetryIdentity.Snapshot().InstallID
	})

	// Wire the controller-facing session service over the same store + LCM, the
	// selected runtime, routed git/scratch workspaces, the per-session agent
	// resolver (AO_AGENT validated here for compatibility), and the agent
	// messenger, then mount it on the API.
	var agentSvc *agentsvc.Service
	var agentAccountSvc *agentaccounts.Service
	chatDrivers := chatdriverregistry.Build(log, func() {
		if agentSvc == nil {
			return
		}
		agentSvc.InvalidateAgentAuthentication(string(domain.HarnessClaudeCode))
		agentSvc.RecheckAgent(string(domain.HarnessClaudeCode))
	})

	// Daemon-owned preferences. The store's type is field-compatible with the
	// service's, adapted here so neither package imports the other. Offering
	// gates ride along: they are boot-time config, not stored preferences.
	accountHandoffChanged := make(chan struct{}, 1)
	settingsSvc := settingssvc.New(
		settingsStore{store: store, accountHandoffChanged: accountHandoffChanged},
		chatDrivers,
		settingssvc.OfferingFromConfig(cfg),
		func() time.Time { return time.Now().UTC() },
	)

	// Chat service. The driver registry is the capability gate: a harness with no
	// registered driver cannot start in chat mode, so an unsupported request fails
	// loudly instead of silently becoming a TUI session.
	var sessMgr sessionLifecycle
	// The session's own account (a saved one, or this computer's login) is read
	// again off the chat path; the CLI probe can take seconds.
	recheckSessionAccount := func(sessionID domain.SessionID, harness domain.AgentHarness) {
		if accounts := agentAccountSvc; accounts != nil {
			go func() {
				defer sentryobs.RecoverBackground()
				accounts.RecheckSessionAccount(ctx, sessionID, harness)
			}()
		}
	}
	// The review and chat services and the hook route start before the SCM
	// observer they ask for early refreshes, so they hold a late-bound handle.
	reviewRefresher := &scmReviewRefresher{}
	chatSvc := chatsvc.New(chatsvc.Options{
		PRChanged:           reviewRefresher.RequestSessionRefresh,
		Store:               store,
		Sessions:            store,
		Renders:             attachmentstore.New(cfg.DataDir),
		DataDir:             cfg.DataDir,
		SkillSharingEnabled: settingsSvc.SkillSharingEnabled,
		ReconcileOutputType: lcStack.LCM.ReconcileSessionOutputType,
		HibernationEnabled:  settingsSvc.ChatHibernationEnabled,
		VersionRefresh: func() (time.Duration, bool) {
			return cfg.VersionRefreshIdle, cfg.VersionRefresh && settingsSvc.VersionRefreshEnabled(ctx)
		},
		AppRunID: cfg.AppRunID,
		StopProviderHost: func(ctx context.Context, id domain.SessionID) error {
			return persistenthost.Shutdown(ctx, cfg.DataDir, string(id))
		},
		// Adapts the store's own snapshot type, so the chat service never has to
		// import the storage layer.
		Reader: chatsvc.SnapshotReaderFunc(func(ctx context.Context, conversationID string) (chatsvc.ConversationRows, error) {
			rows, err := store.LoadConversationSnapshot(ctx, conversationID)
			if err != nil {
				return chatsvc.ConversationRows{}, err
			}
			return chatsvc.ConversationRows{
				Conversation:                     rows.Conversation,
				ActiveBranch:                     rows.ActiveBranch,
				EditFloorSequence:                rows.EditFloorSequence,
				NativeForkAvailableAfterSequence: rows.NativeForkAvailableAfterSequence,
				Turns:                            rows.Turns,
				Messages:                         rows.Messages,
				Activities:                       rows.Activities,
				BranchPoints:                     rows.BranchPoints,
				BranchedFromEarlierMessage:       rows.BranchedFromEarlierMessage,
				BatchedDeliveries:                rows.BatchedDeliveries,
			}, nil
		}),
		PageReader: chatsvc.SnapshotPageReaderFunc(func(ctx context.Context, conversationID string, beforeSequence, afterSequence, limit int64) (chatsvc.ConversationRows, error) {
			rows, err := store.LoadConversationSnapshotRange(ctx, conversationID, beforeSequence, afterSequence, limit)
			if err != nil {
				return chatsvc.ConversationRows{}, err
			}
			return chatsvc.ConversationRows{
				Conversation:                     rows.Conversation,
				ActiveBranch:                     rows.ActiveBranch,
				EditFloorSequence:                rows.EditFloorSequence,
				NativeForkAvailableAfterSequence: rows.NativeForkAvailableAfterSequence,
				Turns:                            rows.Turns,
				Messages:                         rows.Messages,
				Activities:                       rows.Activities,
				BranchPoints:                     rows.BranchPoints,
				BranchedFromEarlierMessage:       rows.BranchedFromEarlierMessage,
				BatchedDeliveries:                rows.BatchedDeliveries,
				OldestSequence:                   rows.OldestSequence,
				HasMoreBefore:                    rows.HasMoreBefore,
				AfterSequence:                    rows.AfterSequence,
			}, nil
		}),
		Drivers: chatDrivers,
		// The LCM satisfies ActivityRecorder directly: a chat turn is a pure
		// lifecycle reduction, same as a hook signal from a terminal session.
		Activity: lcStack.LCM,
		Log:      log,
		NewID:    uuid.NewString,
		OnAccountChanged: func(sessionID domain.SessionID, generation string, harness domain.AgentHarness) {
			recheckSessionAccount(sessionID, harness)
			if harness != domain.HarnessCodex || agentSvc == nil || agentSvc.CodexAccountSwitchInProgress() {
				return
			}
			rec, ok, readErr := store.GetSession(ctx, sessionID)
			if readErr == nil && ok && rec.Harness == domain.HarnessCodex && rec.Metadata.ControllerGeneration == generation {
				agentSvc.InvalidateCodexAccountAuthentication()
			}
		},
		RecheckAccount: recheckSessionAccount,
		OnCodexCapacityChanged: func(sessionID domain.SessionID, generation string, observation ports.CodexCapacityObservation) {
			if agentSvc == nil || agentSvc.CodexAccountSwitchInProgress() {
				return
			}
			rec, ok, readErr := store.GetSession(ctx, sessionID)
			if readErr != nil || !ok || rec.Harness != domain.HarnessCodex || rec.Metadata.ControllerGeneration != generation {
				return
			}
			agentSvc.ObserveActiveCodexAccountCapacity(observation)
		},
		// Sync ChatUI's model choice, including clearing its override, before a
		// later TUI rebuild reads the session metadata.
		OnModelChanged: func(sessionID domain.SessionID, model string) {
			if sessMgr == nil {
				return
			}
			if err := sessMgr.PersistChatModel(ctx, sessionID, model); err != nil {
				log.Warn("persist ChatUI model on session failed; a TUI rebuild may resume with a different model",
					"sessionID", sessionID, "model", model, "error", err)
			}
		},
		OnEffortChanged: func(sessionID domain.SessionID, effort string) {
			if sessMgr == nil {
				return
			}
			if err := sessMgr.PersistChatEffort(ctx, sessionID, effort); err != nil {
				log.Warn("persist ChatUI effort on session failed; session selection may be stale",
					"sessionID", sessionID, "effort", effort, "error", err)
			}
		},
	})
	chatSvc.SetRenderCheck(renderViaDesktop(browserBroker, "__render-check"))
	chatSvc.SetRenderMeasure(renderViaDesktop(browserBroker, "__render-measure"))

	if err := chatSvc.InitializeSideChats(ctx); err != nil {
		log.Warn("side chat initialization failed", "error", err)
	}
	codexModelPlugin := codexagent.New()
	codexModelDriver := codexappserver.New(codexModelPlugin, log)
	modelDiscoverer := modelcatalog.Discoverer{
		CodexModels: func(listCtx context.Context, request ports.AgentModelDiscoveryRequest) ([]ports.ChatModel, error) {
			return codexModelDriver.DiscoverModels(listCtx, request.WorkingDir, request.Env)
		},
		// Claude's model IDs are provider-specific — first-party aliases,
		// Bedrock ARNs-in-miniature, Vertex @-versions — so the list has to come
		// from whichever provider is configured. On failure, the service retains
		// the matching persisted catalog instead of inventing model aliases.
		ClaudeModels: func(listCtx context.Context, request ports.AgentModelDiscoveryRequest) ([]ports.AgentModelInfo, error) {
			return claudecodeagent.ProviderModels(listCtx, request.Binary, request.WorkingDir, request.Env)
		},
		ClaudeFingerprint: func(fingerprintCtx context.Context, request ports.AgentModelDiscoveryRequest) string {
			return claudecodeagent.ProviderCatalogFingerprint(fingerprintCtx, request.Binary, request.WorkingDir, request.Env)
		},
	}
	// Build the GitHub tracker once, shared between the session service and
	// the intake observer below. Env-configured tokens are validated eagerly
	// here; CLI credential probing (`gh auth token`) stays lazy so boot is not
	// blocked. May be nil (no usable credentials).
	tracker := newMultiTracker(log)
	codexPlugin := codexagent.New()
	codexHome, err := codexPlugin.NativeSessionConfigDir(ctx, nil)
	if err != nil {
		stop()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("resolve device-global Codex home: %w", err)
	}
	codexOperationGate := codexops.NewGate()
	agentDeps := agentsvc.Deps{
		DataDir: cfg.DataDir,
		Cache:   store, Discoverer: modelDiscoverer, Sessions: store, Context: ports.WithAgentAuthDataDir(ctx, cfg.DataDir), Logger: log,
		ModelDiscoveryDir:      filepath.Join(cfg.DataDir, "model-discovery"),
		CodexAccountRoot:       filepath.Join(cfg.StateDir, "harnesses", "codex", "accounts"),
		CodexPendingRoot:       filepath.Join(cfg.StateDir, "harnesses", "codex", "pending-accounts"),
		CodexSwitchStagingRoot: filepath.Join(cfg.StateDir, "harnesses", "codex", "switch-staging"),
		CodexGlobalHome:        codexHome,
		CodexAccountSwitches:   store,
		CodexAccounts: codexappserver.NewAccountFactoryWithResolver(func(resolveCtx context.Context) (string, error) {
			return codexagent.New().ResolveBinary(resolveCtx)
		}, log),
		CodexOperationGate: codexOperationGate,
		ModelGate:          claudeModelGate,
	}
	// Minimum Claude Code versions the API has reported per model persist
	// across restarts so a model stays marked unavailable until the CLI updates.
	claudecodeagent.ConfigureModelVersionRequirements(
		filepath.Join(cfg.StateDir, "harnesses", "claude-code", "model-versions.json"))
	codexagent.ConfigureUnavailableModels(
		filepath.Join(cfg.StateDir, "harnesses", "codex", "unavailable-models.json"))
	agentSvc = agentsvc.NewWithDeps(agentDeps)

	persistentHostsReconciled := make(chan struct{})
	reviewerChatsRecovered := make(chan struct{})
	reviewers, err := reviewer.NewResolver()
	if err != nil {
		stop()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("reviewer resolver: %w", err)
	}
	steps.done(stepChatSetup)
	sessionSvc, reviewSvc, wiredSessMgr, err := startSession(ctx, cfg, runtimeAdapter, store, lcStack.LCM, lcStack.ArtifactVersions, messenger, telemetrySink, notificationWriter, agents, agentSvc, managedPreview, browserLifecycle, browserAuthority, chatLauncher{svc: chatSvc, persistentHostReconcileDone: persistentHostsReconciled}, reviewerChatsRecovered, settingsSvc, tracker, codexOperationGate, reviewers, reviewRefresher, log)
	if err != nil {
		stop()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("wire session service: %w", err)
	}
	lcStack.StartActivityObserver(wiredSessMgr.SessionRuntimeEnv)
	// The runtime reaper also observes reviewers serving an in-progress review
	// run; the review engine reduces each pass into run transitions. Its first
	// pass (ReconcileRuntime, after Chat reviewer recovery) settles runs a
	// previous daemon left in progress.
	lcStack.runtimeReaper.BindReviewers(reviewSvc.ReviewerObserver())
	if usage != nil {
		sessionSvc.SetUsageArchiveFlush(func(context.Context) { usage.requestArchiveFlush() })
	}
	sessionSvc.SetChatProviderPreserver(chatSvc.PreservesProviderOnRestart)
	// Deferred after the sink's Close was registered, so the shutdown rollup is
	// queued before the exporter drains.
	sessionStates := startSessionStateTelemetry(ctx, store, telemetrySink, telemetryIdentity, sessionSvc, remoteTelemetryActive, log)
	defer flushSessionStatesOnShutdown(sessionStates)
	memoryReader := usagesvc.NewMemoryReader(usagesvc.MemoryReaderDeps{
		Store: store, Runtime: runtimeAdapter, Reviewers: store, CacheTTL: 2 * time.Second,
		ChatHostPID: func(id domain.SessionID) (int, bool) {
			return persistenthost.HostPID(cfg.DataDir, string(id))
		},
		// The desktop shell spawns an app-owned daemon, so its parent is
		// the Electron main process and that tree is the rest of AO. Once
		// Electron dies the daemon is reparented to init, whose tree is the
		// whole host, so PID 1 is never a root.
		AppRootPIDs: func() []int {
			roots := []int{os.Getpid()}
			if p := os.Getppid(); p > 1 && os.Getenv("AO_OWNER") == "app" {
				roots = append(roots, p)
			}
			// The tmux server behind AO's sessions detaches and reparents to
			// init, so it is a descendant of neither of the above.
			if pid, ok := runtimeAdapter.ServerPID(context.Background()); ok {
				roots = append(roots, pid)
			}
			return roots
		},
	})
	sessMgr = wiredSessMgr
	if switcher, ok := wiredSessMgr.(chatsvc.TerminalProviderSwitcher); ok {
		chatSvc.SetTerminalProviderSwitcher(switcher)
	}
	if recorder, ok := wiredSessMgr.(chatsvc.AgentChoiceRecorder); ok {
		chatSvc.SetAgentChoiceRecorder(recorder)
	}
	agentAccountSvc = newAgentAccounts(cfg, store, codexHome, agentDeps.CodexAccounts, log)
	agentAccountSvc.SetLimitLog(store)
	go agentAccountSvc.KeepReadingLimits(ctx, time.Minute)
	// The mode-aware messenger, so a Chat original is told as a chat message.
	sessionForkSvc := wireSessionFork(cfg.DataDir, store, sessionSvc, wiredSessMgr, chatSvc, chatDrivers, agentAccountSvc, lcStack.ArtifactVersions, lifecycleMessenger, log)
	chatSvc.SetUsageLimitAccounts(agentAccountSvc)
	if mover, ok := wiredSessMgr.(chatsvc.AccountHandoffMover); ok {
		chatSvc.SetAccountHandoff(settingsSvc.AccountHandoffEnabled, agentAccountSvc, mover)
	}
	if wired, ok := sessMgr.(interface {
		SetAgentAccounts(ports.AgentAccountLaunchEnv)
	}); ok {
		wired.SetAgentAccounts(agentAccountSvc)
	}
	if stopper, ok := sessMgr.(interface {
		ExitAgentsOnAccount(context.Context, string) error
	}); ok {
		agentAccountSvc.SetAgentStopper(stopper.ExitAgentsOnAccount)
	}
	sessionSvc.SetComputerLoginCheck(agentAccountSvc.RunsOnComputerLogin)
	sessionSvc.SetUsageLimitAdvisor(agentAccountSvc)
	// A chat refused its credentials keeps asking for a sign-in until a reading
	// of its own account finds the login working again, however it came back.
	agentAccountSvc.SetLoginConfirmed(func(account domain.AgentAccount, at time.Time) {
		go func() {
			defer sentryobs.RecoverBackground()
			waiting, err := store.ConversationsAwaitingLogin(ctx)
			if err != nil {
				log.Warn("list chats awaiting sign-in", "error", err)
				return
			}
			for _, conversation := range waiting {
				id, err := agentAccountSvc.SessionAccountID(ctx, conversation.SessionID, conversation.Harness)
				if err != nil || id != account.ID {
					continue
				}
				if _, err := store.ConfirmConversationLogin(ctx, conversation.ConversationID, at, time.Now().UTC()); err != nil {
					log.Warn("clear chat sign-in demand", "conversation", conversation.ConversationID, "error", err)
				}
			}
		}()
	})
	if agentSvc != nil {
		agentSvc.SetSavedDefaultSignIn(agentAccountSvc.DefaultSignIn)
		agentSvc.SetSavedDefaultLaunchEnv(agentAccountSvc.DefaultLaunchEnv)
		agentAccountSvc.SetDefaultChanged(func(p domain.AgentAccountProvider) {
			if harness, ok := domain.AgentHarnessFor(p); ok {
				agentSvc.InvalidateAgentAuthentication(string(harness))
			}
		})
		agentSvc.WarmModelCatalogs(ctx)
	}
	if runner, ok := sessMgr.(interface {
		RunPromptSuggestionTask(context.Context, domain.SessionID, string, string, string) (string, error)
	}); ok {
		chatSvc.SetPromptSuggestionRunner(func(requestCtx context.Context, id domain.SessionID, turnID, systemPrompt, prompt string) (string, error) {
			taskCtx, cancel := context.WithCancel(requestCtx)
			stopOnShutdown := context.AfterFunc(ctx, cancel)
			defer stopOnShutdown()
			defer cancel()
			return runner.RunPromptSuggestionTask(taskCtx, id, turnID, systemPrompt, prompt)
		})
	}
	if fenced, ok := sessMgr.(interface{ SetPersistentHostReconcileDone(<-chan struct{}) }); ok {
		fenced.SetPersistentHostReconcileDone(persistentHostsReconciled)
	}
	if wake, ok := sessMgr.(interface {
		WakeHibernatedChat(context.Context, domain.SessionID) error
	}); ok {
		chatSvc.SetWakeCallback(func(requestCtx context.Context, id domain.SessionID) error {
			wakeCtx, cancel := context.WithCancel(requestCtx)
			stopOnShutdown := context.AfterFunc(ctx, cancel)
			defer stopOnShutdown()
			defer cancel()
			return wake.WakeHibernatedChat(wakeCtx, id)
		})
	}
	if check, ok := sessMgr.(interface {
		ImportedChatWrittenElsewhere(context.Context, domain.SessionRecord, time.Time) (bool, bool)
	}); ok {
		chatSvc.SetOtherWriterCheck(check.ImportedChatWrittenElsewhere)
	}
	if resume, ok := sessMgr.(interface {
		ResumeAgentWithMode(context.Context, domain.SessionID) (sessionmanager.RestoreResult, error)
	}); ok {
		join, joins := sessMgr.(interface {
			WakeHibernatedChat(context.Context, domain.SessionID) error
		})
		chatSvc.SetResumeAgentCallback(func(ctx context.Context, id domain.SessionID) error {
			if joins {
				// Waits for a resume the user already started (Resume clicked while
				// the switch runs) and resumes only if that left no controller, so
				// the two never refuse each other as "already in progress".
				return join.WakeHibernatedChat(ctx, id)
			}
			_, err := resume.ResumeAgentWithMode(ctx, id)
			return err
		})
	}
	if cold, ok := sessMgr.(interface {
		LaunchColdChatSwitch(context.Context, domain.SessionID, domain.AgentHarness, func(context.Context, sessionmanager.ChatStart) error) error
	}); ok {
		chatSvc.SetColdSwitchLauncher(func(ctx context.Context, id domain.SessionID, target domain.AgentHarness, start func(context.Context, chatsvc.StartConfig) error) error {
			return cold.LaunchColdChatSwitch(ctx, id, target, start)
		})
	}
	if tunable, ok := sessMgr.(interface {
		SetModelCatalog(interface {
			Models(context.Context, string, string, bool) (ports.AgentModelCatalog, error)
		})
	}); ok {
		tunable.SetModelCatalog(agentSvc)
	}

	// servers isn't clobbered. See preview_wiring.go (issue #4500).
	wireManagedPreviewExit(managedPreview, sessionSvc, log)
	sessMgr.SetTerminalInputGate(termMgr)
	sessionImportSvc := sessionimport.New(store, cfg.DataDir, chatDrivers.SupportsChat)
	sessionImportSvc.SetImportVersionCheck(func(ctx context.Context, harness domain.AgentHarness) error {
		agent, ok := agents.Agent(harness)
		if !ok {
			return nil
		}
		if checker, ok := agent.(ports.AgentImportVersionChecker); ok {
			return checker.CheckImportVersion(ctx)
		}
		return nil
	})
	sessMgr.SetImportArchiveRefresher(sessionImportSvc)
	// The Orchestrator attribution beta credits Orchestrator on new sessions'
	// commits and PRs. Wired before tracker intake starts, so a session its
	// first poll spawns already sees the setting.
	sessMgr.SetCommitAttributionEnabled(settingsSvc.CommitAttributionEnabled)
	sessMgr.SetSkillSharingEnabled(settingsSvc.SkillSharingEnabled)
	// The design canvas (Developer mode) gives new chat sessions the canvas tools.
	sessMgr.SetCanvasEnabled(settingsSvc.CanvasEnabled)
	lifecycleMessenger.Bind(sessionLifecycleMessenger{sessMgr})
	lcStack.LCM.SetCompletionTerminator(sessMgr)
	// Lifecycle reactions deliberately do not hold Session Manager's input
	// lease: they reach the agent through sessMgr.Send, which leases its own
	// pane writes. Holding it here deadlocked every reaction to a hibernated
	// Chat session, because waking it waits for admitted input to drain.
	lcStack.LCM.SetSessionOperationGate(sessMgr)
	termMgr.SetSessionInputLease(sessMgr)
	githubRepos := newGitHubRepoResolver(log)
	if githubRepos != nil {
		sessionSvc.SetGitHubRepositoryResolver(githubRepos)
	}
	projectSvc := projectsvc.NewWithDeps(projectsvc.Deps{Store: store, Sessions: sessionSvc, DefaultHarness: domain.AgentHarness(cfg.Agent), PreferredAgent: preferredProjectAgent(agentSvc), Telemetry: telemetrySink, Milestones: installMilestones(cfg), Logger: log, GitHubRepos: githubRepos})
	// Neither project creation nor session start saves an uninstalled fallback:
	// when no launchable agent is found, empty roles stay empty so the next
	// start fills them once an agent is installed.
	sessionSvc.SetPreferredProjectAgent(preferredProjectAgent(agentSvc))
	sessionSvc.SetHarnessRoleResolver(func(resolveCtx context.Context, projectID, sessionID, role string) (string, string, string, bool) {
		lookup := role
		if strings.EqualFold(lookup, "QA") {
			lookup = "TESTER"
		}
		cfg, cfgErr := store.ResolveRoleConfig(resolveCtx, projectID, sessionID, lookup)
		if cfgErr != nil {
			return "", "", "", false
		}
		return strings.TrimSpace(cfg.Provider), strings.TrimSpace(cfg.Model), strings.TrimSpace(cfg.Effort), true
	})
	sessionSvc.SetHarnessGuildResolver(func(resolveCtx context.Context, projectID, sessionID, guildID string) (string, string, string, bool) {
		guild, gErr := store.ResolveHarnessStudioGuild(resolveCtx, projectID, sessionID, guildID)
		if gErr != nil {
			return "", "", "", false
		}
		if strings.TrimSpace(guild.Provider) == "" && strings.TrimSpace(guild.Model) == "" {
			return "", "", "", false
		}
		return strings.TrimSpace(guild.Provider), strings.TrimSpace(guild.Model), strings.TrimSpace(guild.Effort), true
	})
	if settingsSvc != nil {
		sessionSvc.SetDefaultPermissionModeResolver(settingsSvc.DefaultPermissionMode)
	}
	go projectSvc.WarmCanonicalRepos(ctx)
	reportSessions, ok := sessMgr.(reportSemanticSession)
	if !ok {
		return errors.New("wire report delivery: session manager lacks semantic send support")
	}
	botSvc, err := wireBots(store, sessionSvc, sessMgr, log)
	if err != nil {
		return err
	}
	botDeletes, err := wireBotDeletes(ctx, botSvc, cfg.DataDir, log)
	if err != nil {
		return err
	}
	var reportCoordinator *reportsvc.Coordinator
	reportSvc := reportsvc.New(reportsvc.Deps{Store: store, Artifacts: chatSvc, OnCreated: func(rec domain.ReportRecord) {
		syncHarnessBlockerFromReport(store, rec, log)
		if reportCoordinator != nil {
			reportCoordinator.Wake()
		}
	}})
	reportCoordinator = reportsvc.NewCoordinator(reportsvc.CoordinatorDeps{
		Store:    store,
		Delivery: reportSemanticDelivery{chat: chatSvc, sessions: reportSessions, store: store},
	})
	chatSvc.SetReportCoordinator(reportCoordinator)
	// The user's messages to a bot reach it on current repo copies and a
	// current REPOS.md, as an invocation does.
	homeSync, ok := sessMgr.(chatsvc.BotHomeSync)
	if !ok {
		return errors.New("wire bots: session manager lacks bot home sync")
	}
	chatSvc.SetBotHomeSync(homeSync)
	reportDeliveryDone, unsubscribeReportActivity := startReportCoordinator(ctx, cdcPipe.Broadcaster, reportCoordinator)
	defer func() {
		unsubscribeReportActivity()
		stop()
		<-reportDeliveryDone
	}()
	lcStack.trackerDone = startTrackerIntake(ctx, cfg, store, sessionSvc, tracker, log)

	hostCommands := systemexec.New(cfg.DataDir)
	systemChecks := systemcheck.NewWithCommandRunner(agentSvc, hostCommands, hostCommands)
	systemInstall := systeminstall.NewWithDeps(hostCommands, hostCommands, systeminstall.Deps{
		JobStore:                  store,
		Verifier:                  systeminstall.NewVerifier(agents, hostCommands),
		Sessions:                  store,
		Reviewers:                 store,
		DisableUpdateChecks:       !cfg.HarnessUpdateChecks,
		DisableUpdateWhileRunning: !cfg.UpdateWhileRunning,
		UpdateWhenIdle:            cfg.UpdateWhenIdle,
		ManagedRoot:               managedHarnessRoot(cfg),
		Releases:                  store,
	})
	steps.done(stepSessionSetup)
	if err := systemInstall.Recover(ctx); err != nil {
		stop()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("recover harness install jobs: %w", err)
	}
	steps.done(stepInstallRecovery)
	sessMgr.SetHarnessUseGate(systemInstall)
	systemInstall.SetHarnessUpdateObserver(sessMgr)
	systemInstall.SetIdleUpdateCoordinator(sessMgr)
	// Harness resolvers prefer AO's managed launchers once an update created them.
	binaryutil.SetManagedBinDir(systemInstall.ManagedBinDir())
	binaryCaches := []harnessBinaryCache{
		resolverBinaryCache{agents: agents},
		chatDrivers,
		reviewers,
		pluginBinaryCache{harness: domain.HarnessCodex, plugin: codexModelPlugin},
	}
	systemInstall.SetBinaryInvalidator(func(target systeminstall.Target) {
		if harness, ok := installedAgentHarness(target); ok {
			invalidateHarnessBinary(agentSvc, harness, binaryCaches...)
		}
	})
	// Cua Driver installs to ~/.local/bin or %LOCALAPPDATA%, which a
	// desktop-launched daemon's PATH rarely includes.
	cuaDriver := cuadriver.New()
	systemInstall.SetSystemTargetResolver(systeminstall.TargetCuaDriver, cuaDriver.Locate)
	computerUse := computeruse.New(cuaDriver, cfg.DataDir)
	// Computer-use calls run only while "Let agents use this computer" is on,
	// and it turns on only with Cua Driver installed.
	computerUse.SetEnabled(settingsSvc.ComputerUseEnabled)
	settingsSvc.SetCuaDriverInstalled(computerUse.Installed)
	systemInstall.SetTelemetry(telemetrySink)
	sessMgr.SetVersionTelemetry(telemetrySink)
	// "Let agents use this computer" gives new chat sessions the computer-use
	// tools, and so does choosing another computer to run computer use on.
	sessMgr.SetComputerUseEnabled(func(ctx context.Context) bool {
		hostID, _ := computerUse.CurrentTarget(ctx)
		return settingsSvc.ComputerUseEnabled(ctx) || hostID != ""
	})
	sessMgr.SetComputerUseRemote(computerUse.CurrentTarget)
	sessMgr.SetComputerUseBinding(computerUse.BindSession)
	// A restored chat keeps the computer its history names.
	sessMgr.SetComputerUseSessionTarget(computerUse.SessionBinding)
	connectorSvc := connectors.New(cfg.DataDir, fmt.Sprintf("http://%s:%d", config.LoopbackHost, cfg.Port))
	wireConnectors(connectorSvc, store, sessMgr)
	sessMgr.SetVersionRefreshPolicy(func() sessionmanager.VersionRefreshPolicy {
		return versionRefreshPolicy(ctx, cfg, settingsSvc)
	})
	if roMgr, ok := sessMgr.(interface {
		SetReadOnlyAuditStore(sessionmanager.ReadOnlyAuditStore)
	}); ok {
		roMgr.SetReadOnlyAuditStore(&harnessReadOnlyAuditStore{store: store, log: log})
	}
	chatSvc.SetVersionSwitchObserver(sessMgr.ObserveChatVersionSwitch)
	systemInstall.SetOnSucceeded(func(target systeminstall.Target) {
		harness, ok := installedAgentHarness(target)
		if !ok {
			return
		}
		invalidateHarnessBinary(agentSvc, harness, binaryCaches...)
		agentSvc.RecheckAgent(harness)
	})

	// Connect Mobile: the bridge service needs the LAN listener, but the LAN
	// listener needs the built router's handler, which only exists once srv is
	// constructed — and srv's router mounts the mobile controller, which needs
	// the bridge service. Break the cycle with late binding: build bs with LAN
	// left nil, hand its controller into NewWithDeps, then once srv exists,
	// build the LAN listener over srv.Handler() and assign it onto bs.LAN.
	// Shared by the bridge service and the LAN listener. A damaged registry starts empty.
	accessDevices, accessErr := mobilebridge.LoadAccessDevices(mobilebridge.AccessDevicesPath(cfg.DataDir))
	if accessErr != nil {
		log.Warn("load access device registry failed; paired devices must pair again", "err", accessErr)
	}
	agentTokens, agentTokensErr := access.LoadRegistry(access.TokensPath(cfg.DataDir))
	if agentTokensErr != nil {
		log.Warn("load agent token registry failed", "err", agentTokensErr)
	}
	pairingCodes := mobilebridge.NewPairingCodes(nil)
	bs := &controllers.BridgeService{
		ConfigPath:  mobilebridge.Path(cfg.DataDir),
		DefaultPort: mobilebridge.DefaultPort,
		Devices:     accessDevices,
		Codes:       pairingCodes,
	}
	// HostID is assigned below, once the identity file has been read.
	mc := &controllers.MobileController{Bridge: bs}
	// Session search: a local, read-only index over past sessions. It starts
	// its own bounded backfill and sweep, so a slow transcript read can never
	// delay the daemon's first response.
	sessionSearchSvc := startSessionSearch(ctx, store, cfg.StateDir, log)
	browserService := browsersvc.New(sessionSvc, browserBroker, browserAuthority)
	// Consequential agent browser actions wait for the user; the policy and
	// audit log live under the data dir.
	var approvals controllers.ApprovalService
	// A self-hosted host's agent browser is reached only through the gate:
	// agents send their commands to this daemon, which holds the token.
	if cfg.AgentBrowserURL != "" {
		browserService.UseRemoteBrowser(browsersvc.NewHTTPRemoteBrowser(cfg.AgentBrowserURL, cfg.AgentBrowserToken))
	}
	if gate, err := approval.Open(filepath.Join(cfg.DataDir, "approvals")); err != nil {
		// Fail closed: without the gate, actions that may need approval are
		// refused, never run unasked.
		log.Error("browser approvals unavailable; consequential browser actions are refused until it loads", "err", err)
		browserService.ApprovalsUnavailable(err)
	} else {
		browserService.UseApprovals(gate, 0)
		approvals = gate
		// Modes of sessions deleted since the last start are dropped.
		if err := gate.PruneSessions(func(id string) (bool, error) {
			_, ok, err := store.GetSession(ctx, domain.SessionID(id))
			return ok, err
		}); err != nil {
			log.Warn("browser approvals: could not prune deleted sessions' modes", "err", err)
		}
		// Each waiting approval is a notification, so a paired phone is pushed
		// and the row closes when the approval ends.
		approvalNotifier := approvalnotify.New(notificationWriter, func(id string) (string, domain.ProjectID) {
			rec, ok, err := store.GetSession(ctx, domain.SessionID(id))
			if err != nil || !ok {
				return "", ""
			}
			return rec.DisplayName, rec.ProjectID
		}, log)
		gate.Observe(approvalNotifier.Observe)
		go approvalNotifier.Run(ctx)
	}
	var browserChrome controllers.BrowserChromeService
	if chrome != nil {
		browserService.UseChrome(chrome.broker, chrome.targets, log)
		browserChrome = chrome
	}
	browserLive := httpd.NewBrowserLiveHub(browserStreamBroker, sessionSvc, func() bool {
		state, err := mobilebridge.Load(bs.ConfigPath)
		return err == nil && state.Enabled && state.BrowserRemoteAccess
	}, log)
	bs.OnBrowserRemoteAccessDisabled = browserLive.CloseAll

	// Standalone shell terminals: user-opened shells with no agent session
	// behind them. They reuse the same runtime adapter (and therefore the same
	// terminal mux) as session panes, but keep their own ids, storage, and
	// lifetime — see internal/service/shellterm.
	shellTermSvc := startShellTerminals(ctx, cfg, runtimeAdapter, store, projectSvc, sessionSvc, termMgr, log)
	var shellTrackers []shelltermsvc.TerminalTracker
	// Agents started by hand in a shell give its tab their logo and status.
	if rt, ok := runtimeAdapter.(shellagent.Runtime); ok {
		shellAgents := shellagent.NewManager(ctx, rt, agents, log)
		shellAgents.SetHarnessRecorder(shellTermSvc.RecordShellAgent)
		shellTermSvc.SetForegroundReader(shellAgents)
		shellTrackers = append(shellTrackers, shellAgents)
		termMgr.SetShellAgents(shellAgents)
	}
	// Titles are followed whether or not any terminal UI is open.
	if rt, ok := runtimeAdapter.(ports.TerminalTitleWatcher); ok {
		titles := terminaltitle.NewManager(ctx, rt, store, log)
		shellTrackers = append(shellTrackers, titles)
		go titles.Run(ctx, cdcPipe.Broadcaster)
	}
	shellTermSvc.SetTerminalTrackers(ctx, shellTrackers...)
	systemChecks.SetGitHubAuthTerminalOpener(shellTermSvc)
	agentAuthSvc := agentauth.NewWithAgentResolver(hostCommands, agentSvc, shellTermSvc, cfg.DataDir)
	defer agentAuthSvc.Close()
	agentSvc.SetCodexAccountLoginTerminalOpener(shellTermSvc)
	agentAccountSvc.SetTerminals(shellTermSvc)
	agentAccountSvc.SetUILogin(accountUILogin{auth: agentAuthSvc})
	// Late-bound so Kill/Cleanup close a session's scoped shells before its
	// worktree is torn down (shellTermSvc cannot exist before sessMgr does; see
	// SetShellTerminalCloser).
	sessMgr.SetShellTerminalCloser(shellTermSvc)
	var (
		usageCollector *usagesvc.Collector
		usageHookQueue *usagesvc.HookQueue
		usagePipeline  *usagepipeline.Pipeline
		usagePricing   *usagePricingRuntime
	)
	if pricingRuntime, pricingErr := newUsagePricingRuntime(usagePricingRuntimeConfig{
		DataDir: cfg.DataDir,
		Store:   store,
		Logger:  log,
	}); pricingErr != nil {
		log.Warn("usage pricing disabled", "err", pricingErr)
	} else {
		usagePricing = pricingRuntime
		if pricingErr := pricingRuntime.Start(ctx); pricingErr != nil {
			log.Warn("usage pricing startup failed; continuing without catalog enrichment", "err", pricingErr)
		}
		defer func() {
			stop()
			usagePricing.Wait()
		}()
	}
	if roots, rootsErr := usagesvc.DefaultSourceRoots(ctx, cfg.DataDir); rootsErr != nil {
		log.Warn("usage collection disabled", "err", rootsErr)
	} else {
		usageCollector = usagesvc.NewCollector(store, roots, func(reconcile bool) {
			if usagePipeline == nil {
				return
			}
			if reconcile {
				usagePipeline.NotifySourcesChanged()
			} else {
				usagePipeline.NotifyInventoryChanged()
			}
		})
		if usagePricing != nil {
			usageCollector.OnRouteResolved(usagePricing.RepairLegacyAttribution)
		}
		ingestorConfig := usagepipeline.IngestorConfig{}
		if usagePricing != nil {
			ingestorConfig.Pricing = usagePricing.Manager()
			ingestorConfig.OnPricingError = func(err error) {
				log.Warn("usage event pricing failed", "err", err)
			}
			ingestorConfig.RequestAttributionRepair = usagePricing.RepairLegacyAttribution
		}
		ingestor := usagepipeline.NewIngestor(store, ingestorConfig)
		usagePipeline = usagepipeline.NewPipeline(store, ingestor, usagePipelineWatchRoots(roots), usagepipeline.CoordinatorConfig{
			Logger:     log,
			Initialize: usageCollector.BackfillActive,
			WatchRoots: func(context.Context) ([]string, error) {
				return usagePipelineWatchRoots(roots), nil
			},
			Reconcile: func(reconcileCtx context.Context) error {
				return usageCollector.ReconcileSources(reconcileCtx, 0)
			},
			ReconcilePath: usageCollector.ReconcilePath,
		})
		// Safety-net reconcile tick. The pipeline is event-driven otherwise:
		// a silently lost fsnotify watch or a resume transcript that arrived
		// without a hook would otherwise never be re-checked. NotifySourcesChanged
		// fans into the coordinator's refresh, which reconciles sources (registering
		// continuation transcripts) and rebuilds the watch set. Survives
		// coordinator restarts because the pipeline forwards to the live instance.
		go func() {
			defer sentryobs.RecoverBackground()
			ticker := time.NewTicker(usageReconcileTick)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					usagePipeline.NotifySourcesChanged()
				}
			}
		}()
		// The agent waits for every hook, and a usage scan can hold the
		// collector for seconds, so hooks only queue their usage signal.
		// Termination finalizes through the queue to record those signals first.
		usageHookQueue = usagesvc.NewHookQueue(usageCollector, log)
		go func() {
			defer sentryobs.RecoverBackground()
			usageHookQueue.Run(ctx)
		}()
		lcStack.LCM.SetUsageFinalizer(usageHookQueue)
		if wired, ok := sessMgr.(interface {
			SetBackgroundTaskUsage(sessionmanager.BackgroundTaskUsage)
		}); ok {
			wired.SetBackgroundTaskUsage(usageCollector)
		}
		if wired, ok := sessMgr.(interface {
			SetUsageFlusher(sessionmanager.UsageFlusher)
		}); ok {
			wired.SetUsageFlusher(usagePipeline)
		}
	}
	lcStack.scmDone = startSCMObserver(ctx, store, lcStack.LCM, sessionSvc, reviewRefresher, log)
	var prActions prsvc.ActionManager
	prReader := newMultiSCMProvider(log)
	// A nil service leaves the route answering 501, so chat PR links fall
	// back to their plain chip; an interface holding a nil pointer would not.
	var prPreview controllers.PRPreviewService
	if prReader != nil {
		prPreview = prpreviewsvc.New(prReader)
	}
	prMerger := newMultiSCMMerger(log)
	if prReader != nil && prMerger != nil {
		prActions = prsvc.NewActionService(prsvc.ActionDeps{
			Store:         store,
			Merger:        prMerger,
			Reader:        prReader,
			Resolver:      prReader,
			Writer:        store,
			MergeWriter:   store,
			ThreadWriter:  store,
			StateChanger:  prReader,
			StateWriter:   store,
			Commenter:     prReader,
			CommentWriter: store,
			Refresher:     reviewRefresher,
			Attachments:   prReader,
			Stacker:       prReader,
			HeadChecks:    prReader,
			Queuer:        prReader,
			Details:       store,
			Lifecycle:     lcStack.LCM,
			Logger:        log,
		})
	} else {
		log.Warn("pr action service disabled: no usable SCM provider")
	}

	// Codex switch recovery is best effort and never blocks unrelated daemon
	// startup. Its own credential gate still protects any local mutation.
	steps.done(stepServicesSetup)
	if reconcileErr := agentSvc.ReconcileCodexAccountSwitches(ctx); reconcileErr != nil {
		log.Warn("Codex account switch recovery deferred", "err", reconcileErr)
	}
	steps.done(stepCodexRecovery)

	// Durable interface-transition recovery is the startup
	// safety boundary. The in-memory input fence disappeared with the previous
	// daemon; every active saga must be closed or explicitly quarantined before
	// binding a usable API, without accidentally reopening input. Runtime/worktree
	// restoration follows in the background after the listener is live.
	if reconcileErr := sessMgr.ReconcileStartupSafety(ctx); reconcileErr != nil {
		stop()
		managedPreview.Close()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return errors.Errorf("reconcile sessions on boot: %w", reconcileErr)
	}
	steps.done(stepStartupReconcile)
	var (
		harnessBaseURLMu sync.RWMutex
		harnessBaseURL   string
	)
	getHarnessBaseURL := func() string {
		harnessBaseURLMu.RLock()
		defer harnessBaseURLMu.RUnlock()
		return harnessBaseURL
	}
	resolveReviewerMCPServers := func(ctx context.Context, cfg reviewcore.ReviewerChatStart) []ports.ChatMCPServerConfig {
		if connectorSvc == nil {
			return nil
		}
		sessionKey := cmp.Or(strings.TrimSpace(cfg.ReviewID), string(cfg.WorkerID))
		if sessionKey == "" {
			return nil
		}
		raw := connectorSvc.ForSession(ctx, connectors.SessionInput{
			SessionID: sessionKey,
			ProjectID: string(cfg.ProjectID),
			Native: func() map[string]bool {
				return connectors.NativeNames(ctx, cfg.Harness, cfg.WorkspacePath, cfg.Env)
			},
		})
		return claudecodeagent.FilterReviewerMCPServersForRole(string(cfg.ReviewerRole), raw)
	}
	harnessReviewerLauncher := reviewcore.NewLauncher(reviewers, runtimeAdapter, cfg.DataDir,
		reviewcore.WithRunFilePath(cfg.RunFilePath),
		reviewcore.WithAgentAuth(reviewerAgentAuth{readiness: agentSvc}),
		reviewcore.WithReviewerChat(chatLauncher{
			svc:                         chatSvc,
			persistentHostReconcileDone: persistentHostsReconciled,
			reviewMCPServers:            resolveReviewerMCPServers,
		}),
	)
	var harnessROChecker reviewcore.ReadOnlyChecker
	if roc, ok := harnessReviewerLauncher.(reviewcore.ReadOnlyChecker); ok {
		harnessROChecker = roc
	}
	studioLeaseMgr := &harnessloop.WorkspaceLeaseManager{Store: store}
	studioExpEngine := &harnessloop.ExperienceEngine{Store: store}
	initHarnessStudioRuntime(ctx, store, studioLeaseMgr, log)
	harnessCleanupFn := buildHarnessCleanupReviewerFn(store, cfg.DataDir, harnessReviewerLauncher)
	harnessCoord := &harnessloop.Coordinator{
		Store:                    store,
		Broadcaster:              cdcPipe.Broadcaster,
		CDCSource:                store,
		Access:                   agentTokens,
		ReadOnlyChecker:          harnessROChecker,
		ExecutorReadOnlyChecker:  buildHarnessExecutorReadOnlyChecker(store, chatSvc),
		LeaseManager:             studioLeaseMgr,
		Experience:               studioExpEngine,
		RunAntimockFn:            harnessloop.RunAntimockGate,
		CheckInteractiveFn:       buildHarnessCheckInteractiveFn(store, sessionSvc),
		ConfirmRunStoppedFn:      buildHarnessConfirmRunStoppedFn(cfg.DataDir, harnessReviewerLauncher, runtimeAdapter, chatSvc, sessionSvc),
		CleanupReviewerFn:        harnessCleanupFn,
		DefaultInitialExecFn:     buildHarnessInitialExecFn(cfg.DataDir, store, sessionSvc, chatSvc, log),
		DefaultAutoFixFn:         buildHarnessAutoFixFn(store, sessionSvc, log),
		AutoFixFreshSessionFn:    buildHarnessAutoFixFreshSessionFn(cfg.DataDir, store, sessionSvc, chatSvc, agentSvc, log),
		DefaultAutoQAFn:          buildHarnessAutoQAFn(store, harnessReviewerLauncher, harnessROChecker, getHarnessBaseURL),
		DefaultAutoCTOFn:         buildHarnessAutoCTOFn(store, harnessReviewerLauncher, harnessROChecker, agentSvc),
		DefaultVerifyQARealAppFn: buildHarnessVerifyQARealAppFn(store),
	}
	studioDAGDefaults, _ := buildHarnessStudioDAGDefaults(store, harnessCoord, harnessReviewerLauncher, harnessROChecker, agentTokens, getHarnessBaseURL)
	studioDAGRunner := buildHarnessStudioDAGRunner(ctx, store, harnessCoord, studioDAGDefaults, sessionSvc, agentSvc, log)
	if studioDAGRunner != nil {
		studioDAGRunner.SetDataDir(cfg.DataDir)
		defer studioDAGRunner.WaitAll()
	}
	fullAutoMgr := &harnessloop.FullAutoManager{
		Store:                 store,
		Coordinator:           harnessCoord,
		RollbackNodeChangesFn: buildHarnessScopedRollbackFn(store, log),
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, req harnessloop.InitialExecRequest) error {
			return buildHarnessMergeBranchesFn(store, log, harnessMergeResolution{request: req, runExecutor: harnessCoord.DefaultInitialExecFn})(ctx, projectID, readyWorktrees)
		},
	}
	fullAutoSvc := buildHarnessFullAutoService(store, fullAutoMgr)
	runApprovedQA := func(ctx context.Context, sid domain.SessionID) error {
		waitCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if snap, err := harnessCoord.WaitForWorkerTurn(waitCtx, sid, nil, nil); err != nil {
			return fmt.Errorf("chờ Executor dừng lượt trước khi mở QA: %w", err)
		} else if snap.State.ReviewStatus == sqlitestore.HarnessReviewStatusQAPass {
			return nil
		}
		_, err := harnessCoord.TriggerReview(ctx, harnessloop.TriggerReviewInput{SessionID: sid, CoalesceDuplicate: true})
		return err
	}
	preBootHarnessRuns, harnessSnapErr := harnessCoord.CaptureStartupRuns(ctx)
	if harnessSnapErr != nil {
		log.Warn("capture pre-boot harness runs failed", "err", harnessSnapErr)
	}
	startHarnessStaleWatcher(ctx, store, log)
	if cdcPipe != nil && cdcPipe.Broadcaster != nil {
		unsubFullAuto := cdcPipe.Broadcaster.Subscribe(func(e cdc.Event) {
			if e.Type != cdc.EventSessionCreated || strings.TrimSpace(e.ProjectID) == "" {
				return
			}
			go func(pid domain.ProjectID) {
				defer sentryobs.RecoverBackground()
				_, _ = fullAutoMgr.SyncRunningProject(ctx, pid)
			}(domain.ProjectID(e.ProjectID))
		})
		defer unsubFullAuto()
	}
	// Bot deletes left from the last run kill sessions; they wait for the
	// reconcile above so they never race it.
	botDeletes.Resume()
	agentSvc.WarmCodexAccounts()
	automationSvc, automationDone := startAutomations(ctx, store, sessionSvc, sessMgr, telemetrySink, log)
	lcStack.automationDone = automationDone
	autoReview := autoreview.New(store, reviewSvc, autoreview.Config{Logger: log})
	lcStack.autoReviewDone = autoReview.Start(ctx)
	lcStack.reviewDoneDone = lcStack.LCM.StartReviewDoneSweep(ctx, 0)
	// Push-device registry: persisted phones that receive OS push notifications.
	// A load failure must not block boot — degrade to no push rather than refusing
	// to start the daemon. pushRegistry (interface) is assigned only when load
	// succeeds so a failure leaves a true nil interface (not a non-nil interface
	// wrapping a nil pointer), which the controller's nil guard relies on to
	// return 501. pushDevices keeps the concrete registry for the dispatcher.
	// deviceRoster (interface) mirrors the same nil-guard as pushRegistry: it is
	// assigned only when load succeeds, so a failed load leaves a true nil
	// interface rather than a non-nil interface wrapping a nil *DeviceRegistry
	// (which would panic on first method call). The roster controller answers
	// 503 DEVICE_REGISTRY_UNAVAILABLE in that state instead of crashing or
	// silently no-oping.
	var (
		pushRegistry controllers.PushRegistry
		pushDevices  *mobilebridge.DeviceRegistry
		deviceRoster controllers.DeviceRoster
	)
	if reg, regErr := mobilebridge.LoadRegistry(mobilebridge.PushDevicesPath(cfg.DataDir)); regErr != nil {
		log.Warn("load push device registry failed; push notifications disabled", "err", regErr)
	} else {
		pushRegistry = reg
		pushDevices = reg
		deviceRoster = reg
		bs.PushDevices = reg
	}

	// One presence tracker instance shared by APIDeps.Presence (the
	// heartbeat middleware that touches it) and APIDeps.DeviceLive (the roster
	// controller that reads it) — must be the same instance or every device
	// would silently report offline.
	presenceTracker := presence.NewTracker()

	// Managed remote-access connector. Reap first: a daemon that died without
	// stopping its connector leaves a public tunnel to this machine running
	// with nobody watching it.
	tunnelPID := mobilebridge.TunnelPIDPath(cfg.DataDir)
	if reapErr := mobilebridge.ReapStaleTunnel(tunnelPID, mobilebridge.IsLiveCloudflared, mobilebridge.KillProcess); reapErr != nil {
		log.Warn("could not reap a stale mobile tunnel", "error", reapErr)
	}
	managedTunnel := func(res mobilebridge.CloudflaredResolution) controllers.TunnelController {
		log.Info("mobile remote access available", "cloudflared", res.Path, "source", res.Source)
		deps := mobilebridge.ManagedTunnelDeps{Binary: res.Path, PIDPath: tunnelPID, Log: log}
		return mobilebridge.NewManagedTunnel(deps)
	}
	// Looked up again whenever the bridge is enabled, so a cloudflared installed
	// since boot is picked up without restarting AO. Finding none on a machine
	// an AO account links starts AO's own pinned download, and the connector
	// starts once it lands. Any other machine waits for the desktop's Install,
	// as before fixed addresses.
	bs.ConnectorInstalling = systemInstall.CloudflaredInstalling
	bs.ResolveTunnel = func() controllers.TunnelController {
		res := mobilebridge.ResolveCloudflared(mobilebridge.LocalCloudflaredLookup(cfg.DataDir, systeminstall.PinnedCloudflared))
		if res.NeedsInstall {
			if st, err := mobilebridge.Load(bs.ConfigPath); err == nil && st.AccountTokenHash != "" {
				systemInstall.DownloadCloudflaredInBackground(bs.ConnectorInstalled)
			}
			return nil
		}
		return managedTunnel(res)
	}
	// A system cloudflared is version-checked by running it (30-120ms, up to a
	// 5s timeout), so resolve off the boot path. Status reads and anything that
	// needs a connector, such as restoring an enabled bridge, wait for this
	// lookup rather than racing it.
	bs.ResolveTunnelInBackground(func() controllers.TunnelController {
		res := mobilebridge.ResolveCloudflared(mobilebridge.LocalCloudflaredLookup(cfg.DataDir, systeminstall.PinnedCloudflared))
		if res.NeedsInstall {
			// Not fatal: the LAN and Tailscale endpoints still work, and Connect
			// Mobile behaves exactly as it did before remote access existed.
			log.Info("mobile remote access unavailable; cloudflared not installed",
				"rejectedSystemPath", res.SystemPath)
			return nil
		}
		return managedTunnel(res)
	})

	bs.HostID = hostIdentity.HostID
	// Pushes include the authoritative host identity so a phone can reject
	// same-numbered sessions on another machine. No identity means no push.
	// Desktops report while the person is using them, so a phone is not buzzed
	// for a notification the desktop is already showing.
	desktopAttention := attention.NewTracker()
	if pushDevices != nil && hostIdentity.HostID != "" {
		dispatcher := push.NewDispatcher(notificationHub, pushDevices, push.NewExpoClient(os.Getenv("EXPO_ACCESS_TOKEN")), hostIdentity.HostID, log).
			WithAttention(desktopAttention)
		dispatcher.SetTelemetry(notificationTelemetry)
		go func() {
			defer sentryobs.RecoverBackground()
			dispatcher.Run(ctx)
		}()
	}
	go func() {
		defer sentryobs.RecoverBackground()
		defer stopWebhookEvents()
		webhooks.Run(ctx, webhookEvents)
	}()
	if mobilebridge.KeepAwakeSupported() {
		ka := mobilebridge.NewKeepAwake(os.Getpid())
		ka.SetLidController(mobilebridge.NewLidAwake(os.Getpid(), os.Getenv("AO_WAKE_HELPER"), cfg.DataDir))
		bs.KeepAwake = ka
	}
	awakeHost := awakesvc.NewHost(os.Getpid(), os.Getenv("AO_WAKE_HELPER"), cfg.DataDir)
	awakeSvc, stopAwake := startAwake(ctx, store, awakeHost, awakesvc.BindingFuncs{
		Session: func(ctx context.Context, id string) (bool, error) {
			row, found, err := store.GetSession(ctx, domain.SessionID(id))
			return found && !row.IsTerminated, err
		},
		Agent:       store.HasAwakeAgentActivity,
		Interrupted: chatSvc.InterruptedAwakeAgents,
		Reconnect:   sessMgr.ReconnectAwakeAgent,
		App:         awakeHost.AppAlive,
	}, log)
	defer stopAwake()
	// Terminal hooks pass the hook process gate: a Claude process other than
	// the session's own must not replace its activity or transcript.
	hookActivity := hookprocess.New(lcStack.LCM, store, runtimeAdapter, nil, log)
	var usageHooks controllers.UsageHookRecorder = usageCollector
	if usageHookQueue != nil {
		usageHooks = usageHookQueue
	}
	srv, err := httpd.NewWithDeps(cfg, log, termMgr, httpd.APIDeps{
		SessionForks:       sessionForkSvc,
		Awake:              awakeSvc,
		Projects:           projectSvc,
		ArtifactVersions:   lcStack.ArtifactVersions,
		HostID:             hostIdentity.HostID,
		Endpoints:          bs,
		HostUpdate:         hostupdate.New(cfg.Telemetry.AppVersion, cfg.DataDir, browserBroker),
		Agents:             agentSvc,
		CodexAccounts:      agentSvc,
		AgentAccounts:      freshAccountUsage{agentAccountSvc, usagePipeline},
		SystemChecks:       systemChecks,
		Installer:          systemInstall,
		ComputerUse:        computerUse,
		Sessions:           sessionSvc,
		Automations:        automationSvc,
		DesktopWorkspaces:  sessionSvc,
		PRs:                prActions,
		Reviews:            reviewSvc,
		Notifications:      notifier,
		Reports:            reportSvc,
		NotificationStream: notificationHub,
		Push:               pushRegistry,
		Webhook:            webhooks,
		Attention:          desktopAttention,
		Presence:           presenceTracker,
		ClientTimeZone:     clienttz.NewRecorder(ctx, cfg.DataDir),
		DeviceRoster:       deviceRoster,
		DeviceLive:         presenceTracker,
		DeviceAccess:       bs,
		AccessDevices:      accessDevices,
		Access:             agentTokens,
		Import:             importsvc.New(importsvc.Deps{Store: store}),
		SessionImport:      sessionImportSvc,
		Directories:        fsbrowsersvc.New(),
		ShellTerminals:     shellTermSvc,
		PaneTerminals:      shellTermSvc,
		Bots:               botDeletes,
		BotFolders:         botSvc,
		Connectors:         connectorSvc,
		AgentAuth:          agentAuthSvc,
		AgentMCP: agentmcp.New(agentmcp.Deps{
			Binary: func(ctx context.Context, h domain.AgentHarness) (string, error) {
				if h == domain.HarnessCodex {
					return codexPlugin.ResolveBinary(ctx)
				}
				return claudecodeagent.New().ResolveBinary(ctx)
			},
			AccountEnv:   agentAccountSvc.DefaultAccountEnv,
			CodexHome:    codexHome,
			ClaudeConfig: func() string { _, config := claudeDeviceConfig(); return config }(),
			Spawn: func(ctx context.Context, argv, env []string) (ports.Stream, error) {
				return ptyexec.Spawn(ctx, argv, env, 24, 4000)
			},
		}),
		GitHub:             newGitHubStatusService(githubpat.New(cfg.DataDir), prReader),
		GitHubRepos:        githubRepos,
		Conversations:      sessionConversationService{Service: chatSvc, sessions: sessMgr},
		ConversationSearch: store,
		Settings:           settingsSvc,
		CDC:                store,
		Events:             cdcPipe.Broadcaster,
		Activity:           hookActivity,
		PRRefresh:          reviewRefresher,
		TerminalReplies:    agents,
		UsageHooks:         usageHooks,
		UsageSummary:       freshUsageSummary{usagesvc.NewSummaryReader(store), usagePipeline},
		UsageReport:        freshUsageReport{usageReportReader(store, usagePricing), usagePipeline},
		UsageLimitHistory:  usagesvc.NewLimitHistoryReader(store, agentAccountSvc),
		UsageLimitSetting:  store,
		UsagePrices:        usagePrices(usagePricing),
		SessionMemory:      memoryReader,
		SessionSteps:       lcStack.LCM,
		Telemetry:          telemetrySink,
		TelemetryIdentity:  telemetryIdentity,
		LifetimeSessions:   store.LifetimeSessions,
		LifetimeWork:       store.LifetimeWorkSessions,
		DaemonVersion:      cfg.Telemetry.AppVersion,
		UsageFlush: func(ctx context.Context) {
			if usage != nil {
				usage.flush(ctx, false)
			}
		},
		SessionStateCounts: sessionStates.Counts,
		SessionStatesQuit: func(ctx context.Context, method string, hidden bool) {
			// The desktop stops waiting after 1 s; finish the send regardless.
			sessionStates.Quit(context.WithoutCancel(ctx), method, hidden)
		},
		Mobile:      mc,
		BrowserLive: browserLive,
		DevImport: devimportsvc.New(devimportsvc.Deps{
			Store:         store,
			TargetDataDir: cfg.DataDir,
			OpenSource: func(ctx context.Context, dataDir string) (devimportsvc.SourceStore, error) {
				return sqlite.OpenReadOnly(ctx, dataDir)
			},
		}),
		Browser:                  browserService,
		BrowserChrome:            browserChrome,
		Approvals:                approvals,
		Panes:                    paneBroker,
		LinkPreview:              linkpreviewsvc.New(nil),
		PRPreview:                prPreview,
		SessionSearch:            sessionSearchSvc,
		PreviewServer:            managedPreview,
		SessionCapabilities:      browserAuthority,
		ShellPreviewCapabilities: shellTermSvc,
		HarnessGrants:            store,
		OnHarnessGrantApproved: func(ctx context.Context, sid string) {
			dispatchPendingGrantQA(ctx, store, sessionSvc, domain.SessionID(sid), harnessGrantBootID(cfg.AppRunID), runApprovedQA, log)
		},
		HarnessReviewStore:     store,
		HarnessReview:          harnessCoord,
		HarnessFullAuto:        fullAutoSvc,
		HarnessStudio:          store,
		HarnessStudioDAG:       studioDAGRunner,
		HarnessReviewerCleanup: harnessCleanupFn,
		HarnessEvents:          cdcPipe.Broadcaster,
	})
	if err != nil {
		stop()
		lcStack.Stop()
		if cdcErr := cdcPipe.Stop(); cdcErr != nil {
			log.Error("cdc pipeline shutdown", "err", cdcErr)
		}
		return err
	}
	browserLive.SetLoopbackBaseURL("http://" + srv.Addr().String())
	connectorSvc.SetBaseURL("http://" + srv.Addr().String())
	harnessBaseURLMu.Lock()
	harnessBaseURL = "http://" + srv.Addr().String()
	harnessBaseURLMu.Unlock()
	previewDone := preview.NewPoller(store, sessionSvc, "http://"+srv.Addr().String(), preview.PollerConfig{
		Logger:       log,
		Wake:         cdcPipe.sessionChanges(),
		IdleInterval: previewIdlePollInterval,
	}).Start(ctx)
	_ = os.Unsetenv(browserruntime.RuntimeAddressEnv)
	if ln, addr, err := browserruntime.Listen(cfg.RunFilePath); err != nil {
		log.Warn("browser runtime: listener unavailable; agent browser control disabled", "err", err)
	} else {
		if err := os.Setenv(browserruntime.RuntimeAddressEnv, addr); err != nil {
			_ = ln.Close()
			return errors.Errorf("publish browser runtime address: %w", err)
		}
		log.Info("browser runtime: listening", "addr", addr)
		go func() {
			defer sentryobs.RecoverBackground()
			if err := browserBroker.Serve(ctx, ln); err != nil {
				log.Warn("browser runtime: serve stopped with error", "err", err)
			}
		}()
	}
	if chrome != nil {
		if err := chrome.serve(ctx, cfg.RunFilePath); err != nil {
			log.Warn("browser chrome: listener unavailable; Chrome mode disabled", "err", err)
		}
	}
	_ = os.Unsetenv(browserstream.RuntimeAddressEnv)
	if ln, addr, err := browserstream.Listen(cfg.RunFilePath); err != nil {
		log.Warn("browser stream: listener unavailable; mobile live browser disabled", "err", err)
	} else {
		if err := os.Setenv(browserstream.RuntimeAddressEnv, addr); err != nil {
			_ = ln.Close()
			return errors.Errorf("publish browser stream address: %w", err)
		}
		log.Info("browser stream: listening", "addr", addr)
		go func() {
			defer sentryobs.RecoverBackground()
			if err := browserStreamBroker.Serve(ctx, ln); err != nil {
				log.Warn("browser stream: serve stopped with error", "err", err)
			}
		}()
	}
	var usageDone <-chan struct{}

	// Late-bind: the LAN listener shares the exact loopback router instance so
	// the LAN surface and loopback surface never drift apart.
	lan := httpd.NewMobileLAN(srv.Handler(), hostIdentity.HostID, mobilebridge.DefaultPort, log, telemetrySink)
	lan.UseDeviceCredentials(accessDevices, pairingCodes)
	lan.UseAgentTokens(agentTokens)
	if tcp, ok := srv.Addr().(*net.TCPAddr); ok {
		lan.SetDaemonPort(tcp.Port)
	}
	bs.LAN = lan

	// Restore Connect Mobile across a daemon restart: if the bridge was left
	// enabled, re-arm the listener on its last port with the same password
	// hash so an already-paired phone keeps working with no new password, and
	// (via bs.RestoreOnBoot) re-apply the secure-pairing proxy against the
	// port Start actually bound. Routed through bs, not lan directly, so the
	// proxy never gets pinned to a dead port after an ephemeral fallback.
	// Saved wake ownership is restored even when Connect Mobile is off.
	// Best-effort: never blocks boot.
	if err := restoreMobileOnBoot(mobilebridge.Path(cfg.DataDir), bs); err != nil {
		log.Warn("restore mobile and awake settings on boot failed", "err", err)
	}

	if usagePipeline != nil {
		usageDone = usagePipeline.Start(ctx)
	}
	// ponytail: 5s tolerates a brief frontend restart; tune if dev hot-reload trips it.
	const supervisorGrace = 5 * time.Second

	if ln, addr, err := supervisor.Listen(cfg.RunFilePath); err != nil {
		// Non-fatal: without the link the daemon still works (e.g. headless "ao start"),
		// it just will not auto-stop when a frontend dies. Do not block startup on it.
		log.Warn("supervisor: listener unavailable; frontend-death auto-stop disabled", "err", err)
	} else {
		log.Info("supervisor: listening", "addr", addr)
		sup := supervisor.New(supervisorGrace, func() {
			lifecycle.Record("supervisor_link_lost", map[string]any{"graceMs": supervisorGrace.Milliseconds()})
			srv.RequestShutdownAfterDesktopExit()
		}, log)
		go func() {
			defer sentryobs.RecoverBackground()
			if err := sup.Serve(ctx, ln); err != nil {
				log.Warn("supervisor: serve stopped with error", "err", err)
			}
		}()
	}

	var startupReconcileDone <-chan struct{}
	var usageLimitResumeDone <-chan struct{}
	runErr := srv.RunWithReady(ctx, func() {
		steps.done(stepListen)
		emitStartupSteps(telemetrySink, daemonReadyEvent, steps, daemonReadyTotal)
		// Agent-readiness warming is advisory and idempotent, and request paths
		// lazily Ensure on demand. Kick it here, after the listener is live, so its
		// bounded subprocess probes no longer contend with the synchronous
		// migration and fencing reconcile that gate the port bind.
		readinessDone := agentSvc.WarmReadiness()
		if cfg.HarnessUpdateChecks {
			go func() {
				defer sentryobs.RecoverBackground()
				watchInstalledHarnessUpdates(ctx, readinessDone, cfg.HarnessUpdateInterval, agentSvc.EnsureInstallationReadiness, func(ctx context.Context, target systeminstall.Target, refresh bool) (systeminstall.UpdateAdvisory, error) {
					return systemInstall.UpdateAdvisory(ctx, target, refresh)
				}, log)
			}()
		}
		done := make(chan struct{})
		startupReconcileDone = done
		go func() {
			defer sentryobs.RecoverBackground()
			defer close(done)
			defer lcStack.StartReaperLoop()
			restore := newStartupSteps(time.Now(), time.Now)
			if reconcileErr := reconcilePersistentChatHosts(ctx, cfg.DataDir, store, cfg.AppRunID); reconcileErr != nil {
				log.Error("persistent chat host reconciliation on boot failed", "err", reconcileErr)
				sentryobs.CaptureBackground(ctx, reconcileErr, "chat", "reconcile", map[string]string{"reason": "chat_host"})
			}
			restore.done(stepChatHosts)
			close(persistentHostsReconciled)
			// Reviewer-owned Chat controllers wait for persistent host reconciliation.
			// Recover them only after the listener is ready and the gate is closed, or
			// startup can deadlock before the daemon binds its port.
			go func() {
				defer sentryobs.RecoverBackground()
				defer close(reviewerChatsRecovered)
				if reconcileErr := reviewSvc.RecoverChatReviewers(ctx); reconcileErr != nil {
					log.Warn("reviewer chat recovery deferred", "err", reconcileErr)
				}
			}()
			if reconcileErr := sessMgr.ReconcileBackground(ctx); reconcileErr != nil {
				log.Error("background session reconciliation on boot failed", "err", reconcileErr)
			}
			restore.done(stepSessions)
			<-reviewerChatsRecovered
			restore.done(stepReviewerRecovery)
			if reconcileErr := lcStack.ReconcileRuntime(ctx); reconcileErr != nil {
				log.Error("background agent-process reconciliation on boot failed", "err", reconcileErr)
				sentryobs.CaptureBackground(ctx, reconcileErr, "lifecycle", "reconcile", map[string]string{"reason": "runtime"})
			}
			restore.done(stepRuntime)
			if harnessSnapErr == nil {
				if _, harnessRecErr := harnessCoord.ReconcileCapturedRuns(ctx, preBootHarnessRuns); harnessRecErr != nil {
					log.Warn("reconcile interrupted harness runs", "err", harnessRecErr)
				}
			}
			if faRecErr := fullAutoMgr.RecoverOnStartup(ctx); faRecErr != nil {
				log.Warn("recover active full auto batches", "err", faRecErr)
			}
			if studioDAGRunner != nil {
				if recoveredDAGNodes, dagRecErr := studioDAGRunner.RecoverOnStartup(ctx); dagRecErr != nil {
					log.Warn("recover interrupted studio DAG nodes", "err", dagRecErr)
				} else if recoveredDAGNodes > 0 {
					log.Info("recovered interrupted studio DAG nodes on startup", "count", recoveredDAGNodes)
				}
			}
			recoverPendingGrantQAs(ctx, store, sessionSvc, harnessGrantBootID(cfg.AppRunID), runApprovedQA, log)
			// A restore cut short by shutdown is not a startup measurement.
			if ctx.Err() == nil {
				emitStartupSteps(telemetrySink, daemonStartupReconciledEvent, restore, daemonReconcileTotal)
			}
		}()
		go func() {
			defer sentryobs.RecoverBackground()
			// The session operation gate skips reconciliation in progress, so
			// a slow provider reconnect must not stall hibernation of others.
			ticker := time.NewTicker(chatHibernateSweepTick)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if !settingsSvc.ChatHibernationEnabled() {
						continue
					}
					if err := sessMgr.HibernateIdleChats(ctx); err != nil && ctx.Err() == nil {
						log.Warn("idle Chat hibernation failed", "err", err)
					}
				}
			}
		}()
		go func() {
			defer sentryobs.RecoverBackground()
			// Boot restore and reconciliation settle which terminated sessions
			// are coming back before this pass looks at any of them.
			select {
			case <-done:
			case <-ctx.Done():
				return
			}
			ticker := time.NewTicker(workspaceCleanupSweepTick)
			defer ticker.Stop()
			for {
				if err := sessMgr.ReconcileWorkspaceCleanup(ctx); err != nil && ctx.Err() == nil {
					log.Warn("workspace cleanup reconcile failed", "err", err)
				}
				reapForkSeeds(ctx, cfg.DataDir, store, log)
				if settings, err := settingsSvc.Get(ctx); err != nil {
					log.Warn("read session retention", "err", err)
				} else if err := sessionSvc.DeleteExpired(ctx, settings.SessionRetentionDays); err != nil && ctx.Err() == nil {
					log.Warn("delete expired sessions failed", "err", err)
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}()
		resumeDone := make(chan struct{})
		usageLimitResumeDone = resumeDone
		go func() {
			defer sentryobs.RecoverBackground()
			defer close(resumeDone)
			var sweeps sync.WaitGroup
			defer sweeps.Wait()
			// Recovery must attach existing provider work before scheduled retries
			// inspect controller readiness. The durable opt-in survives shutdown.
			select {
			case <-done:
			case <-ctx.Done():
				return
			}
			// Every second while a turn is armed or resuming, an account handoff
			// is in flight, or handoff is on; otherwise every usageLimitIdleRescan.
			// Arming a turn or turning handoff on wakes the loop at once.
			timer := time.NewTimer(time.Second)
			defer timer.Stop()
			armed := chatSvc.AutoResumeArmed()
			for {
				if ctx.Err() != nil {
					return
				}
				// The service bounds overlapping scans and provider attempts. A wake
				// must not stop the next tick discovering another session's deadline.
				sweeps.Go(func() {
					defer sentryobs.RecoverBackground()
					if err := chatSvc.ResumeUsageLimitedTurns(ctx); err != nil && ctx.Err() == nil {
						log.Warn("usage-limit auto-resume failed", "err", err)
					}
				})
				sweeps.Go(func() {
					defer sentryobs.RecoverBackground()
					if err := chatSvc.HandoffUsageLimitedTurns(ctx); err != nil && ctx.Err() == nil {
						log.Warn("usage-limit account handoff failed", "err", err)
					}
				})
				wait := time.Second
				if chatSvc.AutoResumeIdle() && chatSvc.AccountHandoffIdle() && !settingsSvc.AccountHandoffEnabled(ctx) {
					wait = usageLimitIdleRescan
				}
				timer.Reset(wait)
				select {
				case <-ctx.Done():
					return
				case <-timer.C:
				case <-armed:
				case <-accountHandoffChanged:
				}
			}
		}()
		go func() {
			defer sentryobs.RecoverBackground()
			runVersionRefreshSweep(ctx, cfg, settingsSvc, sessMgr, systemInstall, log)
		}()
	})

	shutdownFields := map[string]any{"stopAgents": srv.StopAgentsRequested()}
	if cause := context.Cause(ctx); cause != nil && ctx.Err() != nil {
		shutdownFields["cause"] = "signal"
		shutdownFields["signal"] = cause.Error()
	} else if runErr != nil {
		shutdownFields["cause"] = "server_error"
	} else {
		shutdownFields["cause"] = "requested"
	}
	lifecycle.RecordError("daemon_shutdown_begin", runErr, shutdownFields)

	// Both graceful shutdown paths (SIGTERM and POST /shutdown) funnel through
	// srv.Run returning. Desktop exit, including loss of its supervisor, requests
	// agent shutdown; daemon replacement preserves processes for the next boot.

	// Shut the background goroutines down in order: cancel the context FIRST so
	// their loops exit, then wait for them to drain. Doing this explicitly (not
	// via defer) avoids the LIFO trap where a Stop() that blocks on ctx-cancel
	// runs before the cancel: a non-signal exit path would hang otherwise.
	// stop only cancels workers; deferred stopSignals keeps a second automatic
	// SIGTERM from terminating the process while installer restoration runs.
	stop()
	if usageLimitResumeDone != nil {
		<-usageLimitResumeDone
	}
	installStopCtx, installStopCancel := context.WithTimeout(context.Background(), installerShutdownTimeout)
	if err := systemInstall.Close(installStopCtx); err != nil {
		log.Error("harness installer shutdown", "err", err)
	}
	installStopCancel()
	computerUseStopCtx, computerUseStopCancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	if err := computerUse.Close(computerUseStopCtx); err != nil {
		log.Error("computer use shutdown", "err", err)
	}
	computerUseStopCancel()
	if startupReconcileDone != nil {
		<-startupReconcileDone
	}
	backgroundStopCtx, backgroundStopCancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	if err := sessMgr.WaitBackgroundWorkers(backgroundStopCtx); err != nil {
		log.Error("session background worker shutdown", "err", err)
	}
	backgroundStopCancel()
	switchStopCtx, switchCancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	if err := sessMgr.WaitAgentSwitchWorkers(switchStopCtx); err != nil {
		log.Error("interface recovery worker shutdown", "err", err)
	}
	switchCancel()
	codexSwitchStopCtx, codexSwitchCancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	if err := agentSvc.WaitCodexAccountSwitchWorkers(codexSwitchStopCtx); err != nil {
		log.Error("Codex account switch worker shutdown", "err", err)
	}
	codexSwitchCancel()
	managedPreview.Close()
	<-previewDone
	// Daemon replacement detaches providers. Desktop exit stops processes
	// while keeping the sessions and worktrees available for resume.
	chatStopTimeout := cfg.ShutdownTimeout
	if srv.StopAgentsRequested() {
		chatStopTimeout = max(chatStopTimeout, 30*time.Second)
	}
	chatStopCtx, chatCancel := context.WithTimeout(context.Background(), chatStopTimeout)
	if srv.StopAgentsRequested() {
		if err := sessMgr.StopAgentsForQuit(chatStopCtx); err != nil {
			log.Error("desktop quit agent shutdown", "err", err)
		}
		if err := chatSvc.TerminateAll(chatStopCtx); err != nil {
			log.Error("desktop quit chat shutdown", "err", err)
		}
	} else {
		chatSvc.StopAll(chatStopCtx)
	}
	chatCancel()
	if usageDone != nil {
		<-usageDone
	}
	if usagePricing != nil {
		usagePricing.Wait()
	}
	lcStack.Stop()
	// Tear the tailnet proxy down before the listener it fronts. `tailscale
	// serve --bg` state lives in tailscaled and outlives this process, so
	// leaving it would keep publishing a local port that no longer has the
	// authenticated LAN listener behind it. Best-effort and never blocking:
	// boot restore re-applies it against the next bound port.
	bs.ShutdownServe()
	// And the connector before that again, for the same reason: cloudflared is
	// a separate process that outlives this one, so leaving it would keep a
	// public hostname resolving to a port that is about to close. Stopping it
	// does not disable the bridge — boot restore starts a new one.
	bs.ShutdownTunnel()
	bs.ShutdownKeepAwake()
	lanStopCtx, lanCancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer lanCancel()
	if err := lan.Stop(lanStopCtx); err != nil {
		log.Error("mobile LAN listener shutdown", "err", err)
	}
	if err := cdcPipe.Stop(); err != nil {
		log.Error("cdc pipeline shutdown", "err", err)
	}
	return runErr
}

func telemetryAppVersion(configured, buildVersion string) string {
	if configured != "" {
		return configured
	}
	buildVersion = strings.TrimSpace(buildVersion)
	if buildVersion == "dev" {
		return ""
	}
	return buildVersion
}

type reportSemanticSession interface {
	SendSemantic(context.Context, domain.SessionID, string, string) error
	InterruptTUI(context.Context, domain.SessionID) error
}

// sessionConversationService adds an explicit Stop turn endpoint. The existing
// conversation interrupt keeps its Chat-only contract.
type sessionConversationService struct {
	*chatsvc.Service
	sessions sessionLifecycle
}

func (s sessionConversationService) StopTurn(ctx context.Context, id domain.SessionID) error {
	err := s.Interrupt(ctx, id)
	if errors.Is(err, chatsvc.ErrNotChatMode) {
		err = s.sessions.StopTUITurn(ctx, id)
		switch {
		case errors.Is(err, sessionmanager.ErrNotFound):
			return apierr.NotFound("SESSION_NOT_FOUND", "session not found")
		case errors.Is(err, sessionmanager.ErrTerminated):
			return apierr.Conflict("SESSION_TERMINATED", "session is terminated", nil)
		case errors.Is(err, sessionmanager.ErrNoActiveTurn):
			return apierr.Conflict("SESSION_NO_ACTIVE_TURN", "there is no turn in flight to interrupt", nil)
		case errors.Is(err, sessionmanager.ErrInterruptUnsupported):
			return apierr.Conflict("SESSION_INTERRUPT_UNAVAILABLE", "Stop turn is unavailable for this harness; use its terminal controls", nil)
		case errors.Is(err, sessionmanager.ErrComposerBusy):
			return apierr.Conflict("SESSION_COMPOSER_BUSY", "Clear or submit the draft in the terminal before stopping the turn", nil)
		case errors.Is(err, sessionmanager.ErrTurnStopPending):
			return apierr.Conflict("SESSION_TURN_STOP_PENDING", "a stop was already sent for this turn", nil)
		case errors.Is(err, sessionmanager.ErrOperationInProgress):
			return apierr.Conflict("SESSION_OPERATION_IN_PROGRESS", "Another operation is already running on this session", nil)
		}
	}
	return err
}

type reportSemanticDelivery struct {
	chat     *chatsvc.Service
	sessions reportSemanticSession
	store    interface {
		GetSession(context.Context, domain.SessionID) (domain.SessionRecord, bool, error)
	}
}

func (d reportSemanticDelivery) Submit(ctx context.Context, id domain.SessionID, message, idempotencyKey string) error {
	if d.sessions == nil {
		return reportsvc.ErrReportDeliveryModeUnsupported
	}
	err := d.sessions.SendSemantic(ctx, id, message, idempotencyKey)
	if errors.Is(err, sessionmanager.ErrComposerBusy) {
		return errors.Errorf("%w: %w", reportsvc.ErrOrchestratorBusy, err)
	}
	if errors.Is(err, sessionmanager.ErrPromptSubmissionUnobserved) || (err != nil && strings.Contains(err.Error(), "prompt submission was not observed")) {
		return errors.Errorf("%w: %w", reportsvc.ErrUnacknowledgedDelivery, err)
	}
	return err
}

func (d reportSemanticDelivery) Interrupt(ctx context.Context, id domain.SessionID) error {
	if d.store == nil {
		return reportsvc.ErrReportDeliveryModeUnsupported
	}
	rec, ok, err := d.store.GetSession(ctx, id)
	if err != nil {
		return err
	}
	if !ok {
		return sessionmanager.ErrNotFound
	}
	if domain.NormalizeSessionMode(rec.Mode) != domain.SessionModeChat {
		if d.sessions == nil {
			return reportsvc.ErrReportDeliveryModeUnsupported
		}
		return d.sessions.InterruptTUI(ctx, id)
	}
	if d.chat == nil {
		return reportsvc.ErrReportDeliveryModeUnsupported
	}
	err = d.chat.Interrupt(ctx, id)
	if errors.Is(err, chatsvc.ErrNoActiveTurn) {
		return nil
	}
	return err
}

func installedAgentHarness(target systeminstall.Target) (string, bool) {
	if target == systeminstall.TargetClaude {
		return "claude-code", true
	}
	if systeminstall.IsAgentTarget(target) {
		return string(target), true
	}
	return "", false
}

// harnessBinaryCache holds agent plugins that cache the executable they resolved.
type harnessBinaryCache interface {
	InvalidateBinaryResolution(harness domain.AgentHarness)
}

// resolverBinaryCache is the plugins an AgentResolver hands out.
type resolverBinaryCache struct{ agents ports.AgentResolver }

func (c resolverBinaryCache) InvalidateBinaryResolution(harness domain.AgentHarness) {
	if agent, ok := c.agents.Agent(harness); ok {
		if invalidator, ok := agent.(ports.AgentBinaryResolutionInvalidator); ok {
			invalidator.InvalidateBinaryResolution()
		}
	}
}

// pluginBinaryCache is one harness's plugin held outside any resolver.
type pluginBinaryCache struct {
	harness domain.AgentHarness
	plugin  ports.AgentBinaryResolutionInvalidator
}

func (c pluginBinaryCache) InvalidateBinaryResolution(harness domain.AgentHarness) {
	if harness == c.harness {
		c.plugin.InvalidateBinaryResolution()
	}
}

// preferredProjectAgent ranks this machine's installed agents from the cached readiness snapshot,
// running display checks first when the agent AO prefers most is not confirmed
// yet or no agent has been found installed. When nothing launchable is installed,
// cached not_installed and unauthorized entries are invalidated first so an agent
// installed or signed in within the display TTL is seen immediately. It returns ""
// when the checks have found no launchable agent installed, so a guess is never saved.
func preferredProjectAgent(agents *agentsvc.Service) func(context.Context) domain.AgentHarness {
	return func(ctx context.Context) domain.AgentHarness {
		if agents == nil {
			return ""
		}
		readiness, err := agents.CachedReadiness(ctx)
		if err != nil {
			return ""
		}
		snapshot := readiness.Agents
		noInstalled := domain.PreferredInstalledProjectAgent(snapshot) == ""
		if domain.PreferredProjectAgentNeedsChecks(snapshot) || noInstalled {
			if noInstalled {
				for _, item := range snapshot {
					if item.Installation.State == domain.AgentInstallationNotInstalled {
						agents.InvalidateAgentInstallation(item.ID)
					} else if item.Installation.State == domain.AgentInstallationInstalled &&
						item.Authentication.State == domain.AgentAuthenticationUnauthorized {
						agents.InvalidateAgentAuthentication(item.ID)
					}
				}
			}
			checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			checked, err := agents.EnsureReadiness(checkCtx, nil, domain.AgentReadinessPurposeDisplay)
			cancel()
			if err == nil && len(checked.Agents) > 0 {
				snapshot = checked.Agents
			} else if latest, latestErr := agents.CachedReadiness(ctx); latestErr == nil {
				// The checks keep running after the wait ends and record each
				// agent as it finishes, so rank what they found so far.
				snapshot = latest.Agents
			}
		}
		return domain.PreferredInstalledProjectAgent(snapshot)
	}
}

// invalidateHarnessBinary makes the harness's executable resolve again
// everywhere. Launches and install verification, the agent service, Chat
// drivers and model discovery each hold their own plugin instances, each
// caching the path it found: missing one leaves it on the binary from before
// the install.
func invalidateHarnessBinary(readiness ports.AgentReadinessProvider, harness string, caches ...harnessBinaryCache) {
	readiness.InvalidateAgentInstallation(harness)
	for _, cache := range caches {
		cache.InvalidateBinaryResolution(domain.AgentHarness(harness))
	}
}

func usagePipelineWatchRoots(roots usagesvc.SourceRoots) []string {
	return []string{
		roots.ClaudeProjects,
		roots.CodexSessions,
		roots.CodexArchived,
		roots.AgyCLIConversations,
		roots.AgyACPConversations,
	}
}

// newDaemonLogger returns the daemon's slog logger. It writes to stderr so
// supervisors can capture it separately from any structured stdout protocol
// added later, and, from when openFile is called, to $AO_DATA_DIR/daemon.log so
// the log outlives the process that read it. Run opens the file only after it
// holds the data-dir lock (see deferredLogFile).
func newDaemonLogger() (*slog.Logger, func(dataDir string)) {
	file := &deferredLogFile{}
	// The level is debug, as it always was, so support keeps the detail of every
	// readiness check and observer poll; AO_LOG_LEVEL (trace, debug, info, warn,
	// error) overrides it. Routine reads from the desktop app's polls log at
	// trace, below debug: they were most of the lines at rest, and each one is
	// written here twice and copied again by the desktop app.
	log := slog.New(slog.NewTextHandler(teeLogWriter{stderr: os.Stderr, file: file}, &slog.HandlerOptions{
		Level:       logLevelFromEnv(os.Getenv("AO_LOG_LEVEL")),
		ReplaceAttr: nameTraceLevel,
	}))
	return log, func(dataDir string) {
		rotating, err := openRotatingLogFile(filepath.Join(dataDir, daemonLogName), maxDaemonLogBytes)
		if err != nil {
			log.Warn("daemon log file unavailable; logging to stderr only", "error", err)
			return
		}
		file.attach(rotating)
	}
}

// nameTraceLevel writes trace lines as level=TRACE, the name AO_LOG_LEVEL
// takes, where slog would write DEBUG-4.
func nameTraceLevel(groups []string, attr slog.Attr) slog.Attr {
	if len(groups) == 0 && attr.Key == slog.LevelKey {
		if level, ok := attr.Value.Any().(slog.Level); ok && level == httpd.LevelTrace {
			attr.Value = slog.StringValue("TRACE")
		}
	}
	return attr
}

// logLevelFromEnv maps AO_LOG_LEVEL to a slog level; empty or unknown is debug.
func logLevelFromEnv(value string) slog.Level {
	value = strings.TrimSpace(value)
	if strings.EqualFold(value, "trace") {
		return httpd.LevelTrace
	}
	var level slog.Level
	if err := level.UnmarshalText([]byte(value)); err != nil || value == "" {
		return slog.LevelDebug
	}
	return level
}

// dataDirTakeoverWait covers the capped shutdown stages plus one ordinary
// stage of margin. Installer draining can outlast an ordinary shutdown stage.
func dataDirTakeoverWait(shutdownTimeout, installerShutdownTimeout time.Duration) time.Duration {
	return 8*shutdownTimeout + max(shutdownTimeout, installerShutdownTimeout) + 18*time.Second
}

// lockDataDir takes the data-dir lock. When another AO process holds it, as a
// predecessor still shutting down during a takeover does, it logs and waits up
// to wait for that process to exit, then refuses to start. On a file system
// that cannot lock it returns a nil lock (Release is a no-op) and no error.
func lockDataDir(ctx context.Context, dataDir string, wait time.Duration, log *slog.Logger) (*datadirlock.Lock, error) {
	lock, err := datadirlock.Acquire(ctx, dataDir, 0)
	if errors.Is(err, datadirlock.ErrUnsupported) {
		// Some NFS, SMB and FUSE mounts cannot lock files. Start unguarded, as AO
		// did before the lock, rather than refuse to run on them.
		log.Warn("data dir file system cannot lock files; starting without the single-daemon guard", "err", err)
		return nil, nil
	}
	if !errors.Is(err, datadirlock.ErrLocked) {
		return lock, err
	}
	log.Warn("waiting for another AO process to release the data dir", "err", err, "wait", wait)
	start := time.Now()
	lock, err = datadirlock.Acquire(ctx, dataDir, wait)
	if errors.Is(err, datadirlock.ErrLocked) {
		return nil, errors.Errorf("%w; waited %s for it to exit, refusing to start", err, wait)
	}
	if err != nil {
		return nil, err
	}
	log.Info("data dir lock acquired", "waited", time.Since(start).Round(time.Millisecond))
	return lock, nil
}

func stabilizeWorkingDirectory(dataDir string) error {
	if dataDir == "" {
		return errors.Errorf("daemon working directory: data dir is required")
	}
	if err := os.MkdirAll(dataDir, 0o750); err != nil {
		return errors.Errorf("daemon working directory: create %s: %w", dataDir, err)
	}
	if err := os.Chdir(dataDir); err != nil {
		return errors.Errorf("daemon working directory: chdir %s: %w", dataDir, err)
	}
	return nil
}

// accountUILogin runs an account folder's sign-in through the harness's
// in-app sign-in, so adding an account shows the same link, device code and
// code field as signing the CLI in, instead of a terminal.
type accountUILogin struct{ auth *agentauth.Service }

func (l accountUILogin) StartAccountLogin(ctx context.Context, harness domain.AgentHarness, method, secret string, folder ports.AgentAccountFolder) (string, error) {
	snapshot, err := l.auth.StartAccountLogin(ctx, string(harness), method, secret, folder)
	return snapshot.ID, err
}

func (l accountUILogin) CancelAccountLogin(ctx context.Context, harness domain.AgentHarness, id string) error {
	_, err := l.auth.CancelLogin(ctx, string(harness), id)
	return err
}

// claudeDeviceConfig is the computer's own Claude Code folder and global config.
func claudeDeviceConfig() (home, globalConfig string) {
	if home = strings.TrimSpace(os.Getenv("CLAUDE_CONFIG_DIR")); home != "" {
		return home, filepath.Join(home, ".claude.json")
	}
	if dir, err := os.UserHomeDir(); err == nil {
		return filepath.Join(dir, ".claude"), filepath.Join(dir, ".claude.json")
	}
	return "", ""
}

// newAgentAccounts builds the Claude Code, Codex and Antigravity account catalog. Each
// account is a config folder under the state dir; "This computer" is the CLI's
// own folder, which AO never changes the login of.
func newAgentAccounts(cfg config.Config, store *sqlite.Store, codexHome string, codexAccounts ports.CodexAccountClientFactory, log *slog.Logger) *agentaccounts.Service {
	claudeHome, claudeConfig := claudeDeviceConfig()
	claudePlugin := claudecodeagent.New()
	// A saved agy account shares the computer's own agy folder; without it,
	// Prepare refuses to set one up.
	providers := []ports.AgentAccountProviderCLI{
		&agentaccount.Claude{
			Binary: claudePlugin.ResolveBinary, DeviceHome: claudeHome, DeviceConfig: claudeConfig,
			// The daemon exports AO's saved keys to itself; the account check
			// must not see one Claude Code's sessions never get.
			DeviceEnv: func(ctx context.Context) map[string]string {
				return claudePlugin.RuntimeCredentialEnv(cfg.DataDir, providerkeys.HoldBack(ctx, nil, cfg.DataDir, "claude-code"))
			},
		},
		&agentaccount.Codex{Binary: codexagent.New().ResolveBinary, Accounts: codexAccounts, DeviceHome: codexHome},
	}
	if os.Getenv("HARNESS_ENABLE_AGY_ACCOUNTS") == "1" {
		geminiHome, _ := agyagent.GeminiHome(nil)
		providers = append(providers, &agentaccount.Agy{Binary: agyagent.New().ResolveBinary, DeviceHome: geminiHome})
	}
	accounts := agentaccounts.New(store, providers, filepath.Join(cfg.StateDir, "agent-accounts"), nil, log)
	// A harness on a custom endpoint sends its key, not an account's sign-in.
	accounts.SetCustomEndpoint(func(p domain.AgentAccountProvider) bool {
		for _, agentID := range harnessendpoint.AgentIDs() {
			if provider, ok := domain.AgentAccountProviderFor(domain.AgentHarness(agentID)); ok && provider == p {
				configured, err := harnessendpoint.ForDataDir(cfg.DataDir).Configured(agentID)
				return err == nil && configured
			}
		}
		return false
	})
	// An account's API key is checked with its provider before it is saved.
	accounts.SetKeyCheck(func(ctx context.Context, p domain.AgentAccountProvider, key string) error {
		name := map[domain.AgentAccountProvider]string{domain.AgentAccountProviderClaude: "ANTHROPIC_API_KEY", domain.AgentAccountProviderCodex: "OPENAI_API_KEY"}[p]
		if name == "" {
			return ports.ErrAgentAccountProviderMismatch
		}
		result, err := providerkeys.Check(ctx, name, key)
		switch {
		case err != nil:
			return err
		case result.Status == providerkeys.CheckValid:
			return nil
		case result.Status == providerkeys.CheckInvalid:
			return ports.ErrAgentAccountKeyRejected
		default:
			return errors.Errorf("%s check: %s", name, result.Status)
		}
	})
	return accounts
}

// claudeModelGate marks Claude models the installed Claude Code is too old to
// use. Other agents' catalogs pass through unchanged.
func claudeModelGate(ctx context.Context, agentID string, catalog ports.AgentModelCatalog) ports.AgentModelCatalog {
	if agentID != string(domain.HarnessClaudeCode) {
		return catalog
	}
	binary := catalog.Metadata["binary"]
	if binary == "" {
		resolved, err := claudecodeagent.New().ResolveBinary(ctx)
		if err != nil {
			return catalog
		}
		binary = resolved
	}
	return claudecodeagent.GateModelCatalog(ctx, binary, catalog)
}

func syncHarnessBlockerFromReport(store *sqlite.Store, rec domain.ReportRecord, log *slog.Logger) {
	if store == nil {
		return
	}
	if rec.State != domain.ReportNeedsInput && rec.State != domain.ReportStuck {
		return
	}
	reason := strings.TrimSpace(rec.Note)
	if reason == "" {
		reason = strings.TrimSpace(rec.Message)
	}
	if reason == "" {
		reason = "Task needs input (" + string(rec.State) + ")"
	}
	rctx := context.Background()
	snap, err := store.GetHarnessReviewSnapshot(rctx, rec.SessionID)
	if err == nil && snap.State.ReviewStatus == sqlitestore.HarnessReviewStatusNeedsYou && strings.TrimSpace(snap.State.NeedsYouReason) == reason {
		return
	}
	if err == nil && strings.TrimSpace(snap.State.ActiveRunID) != "" {
		if _, mErr := store.MarkNeedsYouKeepLock(rctx, rec.SessionID, snap.State.ActiveRunID, reason, snap.State.ViolatingFiles); mErr != nil && log != nil {
			log.Warn("mark harness needs_you keep lock from report failed", "sessionId", rec.SessionID, "err", mErr)
		}
		return
	}
	if _, mErr := store.MarkNeedsYou(rctx, rec.SessionID, reason, nil); mErr != nil && log != nil {
		log.Warn("mark harness needs_you from report failed", "sessionId", rec.SessionID, "err", mErr)
	}
}

type readOnlyAuditSessionEnforcer interface {
	EnforceReadOnly(ctx context.Context, id domain.SessionID) error
}

type harnessReadOnlyAuditStore struct {
	store *sqlite.Store
	log   *slog.Logger
}

func (s *harnessReadOnlyAuditStore) AttachReadOnlyAuditGrant(ctx context.Context, sessionID domain.SessionID, scope, model, baseRevision string) error {
	if s == nil || s.store == nil {
		return nil
	}
	scope = strings.TrimSpace(scope)
	if scope == "" {
		scope = "READ_ONLY"
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = "default"
	}
	_, err := s.store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sessionID,
		Scope:        scope,
		Role:         "EXECUTOR",
		Model:        model,
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: strings.TrimSpace(baseRevision),
	})
	return err
}

func (s *harnessReadOnlyAuditStore) MarkReadOnlyUnsupportedNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string) error {
	if s == nil || s.store == nil {
		return nil
	}
	_, err := s.store.MarkNeedsYou(ctx, sessionID, strings.TrimSpace(reason), nil)
	return err
}

func (s *harnessReadOnlyAuditStore) IsReadOnlyAuditSession(ctx context.Context, sessionID domain.SessionID) bool {
	if s == nil || s.store == nil {
		return false
	}
	grant, err := s.store.GetHarnessGrant(ctx, sessionID)
	if err != nil {
		return false
	}
	return harnessloop.IsReadOnlyAuditScope(grant.Scope)
}

type harnessExecutorReadOnlyChecker struct {
	store   *sqlite.Store
	chatSvc *chatsvc.Service
}

func buildHarnessExecutorReadOnlyChecker(store *sqlite.Store, chatSvc *chatsvc.Service) harnessloop.ExecutorReadOnlyChecker {
	if chatSvc == nil {
		return nil
	}
	return &harnessExecutorReadOnlyChecker{store: store, chatSvc: chatSvc}
}

func (c *harnessExecutorReadOnlyChecker) CheckExecutorReadOnly(ctx context.Context, sessionID domain.SessionID, provider string) error {
	if c == nil || c.chatSvc == nil {
		return fmt.Errorf("chat service unavailable; cannot enforce read-only mode")
	}
	harnessName := strings.TrimSpace(provider)
	if c.store != nil {
		if sess, ok, err := c.store.GetSession(ctx, sessionID); err == nil && ok {
			if harnessName == "" {
				harnessName = string(sess.Harness)
			}
			mode := domain.NormalizeSessionMode(sess.Mode)
			if mode != domain.SessionModeChat {
				return fmt.Errorf("session mode %q does not enforce adapter-level read-only confinement; use Chat mode with a read-only-capable adapter", mode)
			}
		}
	}
	if harnessName == "" {
		return fmt.Errorf("executor provider is empty; cannot verify read-only adapter support")
	}
	return c.chatSvc.PreflightReadOnlyChat(ctx, domain.AgentHarness(harnessName))
}

func buildHarnessInitialExecFn(dataDir string, store *sqlite.Store, sessionSvc controllers.SessionService, chatSvc *chatsvc.Service, log *slog.Logger) func(ctx context.Context, req harnessloop.InitialExecRequest) error {
	if sessionSvc == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.InitialExecRequest) error {
		var grant sqlitestore.HarnessGrant
		var hasGrant bool
		if store != nil {
			var gErr error
			grant, gErr = store.GetHarnessGrant(ctx, req.SessionID)
			if gErr != nil {
				return gErr
			}
			if err := grant.ValidateApprovedForRun(); err != nil {
				return err
			}
			hasGrant = true
		}
		target := resolveExecutorRoleTarget(ctx, store, req.SessionID, grant, hasGrant, req.ExecutorProvider, req.ExecutorModel, req.ExecutorEffort)
		readOnlyAudit := harnessloop.IsReadOnlyAuditScope(req.Scope)
		if !readOnlyAudit && hasGrant {
			readOnlyAudit = harnessloop.IsReadOnlyAuditScope(grant.Scope)
		}
		if readOnlyAudit {
			if chatSvc != nil {
				roHarness := target.provider
				if roHarness == "" {
					if sess, getErr := sessionSvc.Get(ctx, req.SessionID); getErr == nil {
						roHarness = string(sess.Harness)
					}
				}
				if roErr := (&harnessExecutorReadOnlyChecker{store: store, chatSvc: chatSvc}).CheckExecutorReadOnly(ctx, req.SessionID, roHarness); roErr != nil {
					return fmt.Errorf("adapter read-only enforcement unavailable: %w", roErr)
				}
			}
			if enforcer, ok := sessionSvc.(readOnlyAuditSessionEnforcer); ok {
				if roErr := enforcer.EnforceReadOnly(ctx, req.SessionID); roErr != nil {
					return fmt.Errorf("enforce read-only executor mode: %w", roErr)
				}
			}
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 30*time.Minute); err != nil {
			return fmt.Errorf("wait for executor idle before initial exec: %w", err)
		}
		var taskPrompt, taskTitle string
		if sess, getErr := sessionSvc.Get(ctx, req.SessionID); getErr == nil {
			taskTitle = strings.TrimSpace(sess.DisplayName)
			taskPrompt = strings.TrimSpace(sess.Metadata.Prompt)
		}
		var convID, prevTurnID string
		if store != nil {
			if conv, err := store.ConversationForSession(ctx, req.SessionID); err == nil {
				convID = conv.ID
				if turn, turnErr := store.LatestConversationTurn(ctx, convID); turnErr == nil {
					prevTurnID = turn.ID
				}
			}
		}
		var b strings.Builder
		if len(req.MergeConflictFiles) > 0 {
			fmt.Fprintf(&b, "Resolve the current Git merge in this integration worktree. Edit only these existing conflicted files: %q.\n", req.MergeConflictFiles)
			b.WriteString("Preserve the intended behavior of both branches. Leave any conflict you cannot resolve confidently in place. Do not stage, commit, abort, change branches, or edit other files. Stop when done so Harness can check the result. The task description below is context for resolving the conflicts.\n")
		} else if readOnlyAudit {
			b.WriteString("Run this task in READ-ONLY audit mode (scope: READ_ONLY, adapter-enforced read-only sandbox).\n")
			b.WriteString("The adapter sandbox blocks all workspace file writes. Follow the task instructions literally and report the actual command/tool results.\n")
		} else {
			b.WriteString("Begin implementing the assigned task within your approved Grant scope.\n")
			if strings.TrimSpace(req.Scope) != "" {
				fmt.Fprintf(&b, "AllowedFiles scope: %s\n", req.Scope)
			}
		}
		if strings.TrimSpace(req.BaseRevision) != "" {
			fmt.Fprintf(&b, "Base revision: %s\n", req.BaseRevision)
		}
		if taskTitle != "" {
			fmt.Fprintf(&b, "Task: %s\n", taskTitle)
		}
		if taskPrompt != "" {
			fmt.Fprintf(&b, "Task instructions:\n%s\n", taskPrompt)
		}
		if strings.TrimSpace(req.ExperiencePromptBlock) != "" {
			fmt.Fprintf(&b, "\n%s\n", strings.TrimSpace(req.ExperiencePromptBlock))
		}
		appendExecutorLayer1AndLeaseContext(
			&b, ctx, store, req.ProjectID, req.SessionID, req.WorktreePath,
			cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)),
			req.AllowedMCPServers, req.RequiredEvidenceKinds, req.LeaseEnvVars,
			req.StudioInjectedPrompt, readOnlyAudit,
		)
		if len(req.MergeConflictFiles) > 0 {
			b.WriteString("Stop after resolving the listed conflicts. Harness runs lint, tests and independent QA.")
		} else if readOnlyAudit {
			b.WriteString("Complete the read-only inspection/verification, report findings via `ao report --done --note \"<summary>\"` (or `ao report --needs-input --note \"<reason>\"` if blocked), and stop.")
		} else {
			b.WriteString("Verify required connectors are available in this session before editing; if any required connector is missing or unauthenticated, report it via `ao report --needs-input --note \"<reason>\"` and stop.\n")
			b.WriteString("Implement, run Layer 1 local lint/test and Real-App/Engine UAT within scope, register real on-disk sha256 evidence, then stop so lint/test and independent QA can review.")
		}
		if log != nil {
			log.Info("harness initial executor starting", "sessionId", req.SessionID, "provider", req.ExecutorProvider, "model", req.ExecutorModel, "readOnly", readOnlyAudit)
		}
		if err := sendSessionPromptWithResume(ctx, sessionSvc, req.SessionID, b.String(), target, log); err != nil {
			return fmt.Errorf("session send initial exec: %w", err)
		}
		if store != nil && req.RunID != "" && dataDir != "" {
			if pid, alive := persistenthost.HostPID(dataDir, string(req.SessionID)); alive && pid > 0 {
				startedAt, ok := processalive.StartTime(pid)
				if !ok {
					startedAt = time.Now().UTC()
				}
				_ = store.UpdateActiveHarnessPID(ctx, req.SessionID, req.RunID, pid, startedAt)
			}
		}
		if convID != "" {
			return waitForConversationTurnWithWatchdog(ctx, store, sessionSvc, req.SessionID, convID, prevTurnID, req.WorktreePath, log)
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 60*time.Minute); err != nil {
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return fmt.Errorf("executor turn still running after 60m: %w", err)
			}
			return err
		}
		return nil
	}
}

type harnessRealAppRunner func(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
	envOverrides []string,
	timeout time.Duration,
	onStart func(pid int),
) (harnessloop.LintTestResult, error)

func buildHarnessVerifyQARealAppFn(store *sqlite.Store) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	return buildHarnessVerifyQARealAppFnWithRunner(store, harnessloop.RunLintTestWithEnv)
}

func buildHarnessVerifyQARealAppFnWithRunner(store *sqlite.Store, runFn harnessRealAppRunner) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	if runFn == nil {
		runFn = harnessloop.RunLintTestWithEnv
	}
	var (
		projectLocksMu sync.Mutex
		projectLocks   = make(map[domain.ProjectID]chan struct{})
	)
	acquireProjectLock := func(ctx context.Context, projectID domain.ProjectID) (func(), error) {
		projectLocksMu.Lock()
		sem, ok := projectLocks[projectID]
		if !ok {
			sem = make(chan struct{}, 1)
			projectLocks[projectID] = sem
		}
		projectLocksMu.Unlock()
		select {
		case sem <- struct{}{}:
			return func() { <-sem }, nil
		case <-ctx.Done():
			return nil, fmt.Errorf("wait for project %s real-app verification lock: %w", projectID, ctx.Err())
		}
	}

	return func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
		var (
			sess       domain.SessionRecord
			realAppCmd string
			baseRev    string
		)
		if store != nil {
			if grant, gErr := store.GetHarnessGrant(ctx, req.SessionID); gErr == nil {
				baseRev = strings.TrimSpace(grant.BaseRevision)
			}
			if s, found, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && found {
				sess = s
				if cmd, cmdErr := store.GetProjectRealAppTestCommand(ctx, sess.ProjectID); cmdErr == nil {
					realAppCmd = strings.TrimSpace(cmd)
				}
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		pol.IgnoreGlobs = effectiveStudioIgnoreGlobs(pol)
		profile := cmp.Or(strings.TrimSpace(req.VerificationProfile), pol.VerificationProfile)
		if realAppCmd == "" {
			resolvedCmds := resolveEffectiveProjectHarnessCommands(ctx, store, sess.ProjectID, req.WorktreePath)
			realAppCmd = strings.TrimSpace(resolvedCmds.RealAppTestCmd)
		}
		var (
			changed []string
			err     error
		)
		if strings.TrimSpace(req.BaseTreeSHA) != "" {
			changed, err = harnessloop.ListWorktreeChangedFilesAgainstTreeWithOptions(ctx, req.WorktreePath, req.BaseTreeSHA, pol.IgnoreGlobs)
		} else {
			changed, err = harnessloop.ListWorktreeChangedFilesWithOptions(ctx, req.WorktreePath, baseRev, pol.IgnoreGlobs)
		}
		if err != nil {
			return err
		}
		if len(changed) == 0 {
			return nil
		}
		needsRealApp := needsRealAppForProfile(profile, changed)
		if !needsRealApp && realAppCmd == "" {
			return nil
		}
		if strings.TrimSpace(req.QARoundID) == "" || strings.TrimSpace(req.Revision) == "" {
			return fmt.Errorf("missing qaRoundId or revision for daemon real-app verification")
		}
		if store == nil {
			return fmt.Errorf("store unavailable to resolve project real-app test command")
		}
		if sess.ID == "" {
			s, found, sErr := store.GetSession(ctx, req.SessionID)
			if sErr != nil || !found {
				return fmt.Errorf("session not found for real-app verification")
			}
			sess = s
		}
		if realAppCmd == "" {
			cmd, cmdErr := store.GetProjectRealAppTestCommand(ctx, sess.ProjectID)
			if cmdErr != nil || strings.TrimSpace(cmd) == "" {
				return fmt.Errorf("%w for daemon real-app verification", harnessloop.ErrMissingRealAppTestCmd)
			}
			realAppCmd = strings.TrimSpace(cmd)
		}
		unlock, lockErr := acquireProjectLock(ctx, sess.ProjectID)
		if lockErr != nil {
			return lockErr
		}
		defer unlock()

		if _, drifted, rErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, req.WorktreePath, req.Revision, pol.IgnoreGlobs); rErr != nil {
			return fmt.Errorf("verify revision before real-app test: %w", rErr)
		} else if drifted {
			return fmt.Errorf("worktree revision drifted during daemon real-app verification")
		}
		tmpDataDir, mkErr := os.MkdirTemp("", "ao-qa-realapp-*")
		if mkErr != nil {
			return fmt.Errorf("create isolated temp data dir for real-app test: %w", mkErr)
		}
		defer os.RemoveAll(tmpDataDir)

		isoEnv := []string{
			"AO_DATA_DIR=" + tmpDataDir,
			"AO_RUN_FILE=" + filepath.Join(tmpDataDir, "running.json"),
			"HARNESS_DATA_DIR=" + tmpDataDir,
		}
		var cleanupDevVars func()
		if proj, projFound, pErr := store.GetProject(ctx, string(sess.ProjectID)); pErr == nil && projFound && strings.TrimSpace(proj.Path) != "" {
			cleanupDevVars = hydrateGitignoredDevVars(ctx, proj.Path, req.WorktreePath)
		}
		realAppTimeout := harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleRealAppUAT)
		if realAppTimeout <= 0 {
			realAppTimeout = 5 * time.Minute
		}
		testRes, runErr := runFn(ctx, req.WorktreePath, "", realAppCmd, isoEnv, realAppTimeout, nil)
		if cleanupDevVars != nil {
			cleanupDevVars()
		}
		if runErr != nil {
			return fmt.Errorf("daemon real-app test execution failed: %w", runErr)
		}
		if !testRes.Passed {
			statusDetail := "non-zero exit status"
			switch {
			case testRes.TimedOut:
				statusDetail = fmt.Sprintf("timed out after %s", realAppTimeout)
			case testRes.Killed:
				statusDetail = "killed before completion"
			}
			outTail := strings.TrimSpace(testRes.Output)
			if len(outTail) > 500 {
				outTail = outTail[len(outTail)-500:]
			}
			if outTail != "" {
				return fmt.Errorf("daemon real-app test failed (%s) for round %s revision %s: %s", statusDetail, req.QARoundID, req.Revision, outTail)
			}
			return fmt.Errorf("daemon real-app test failed (%s) for round %s revision %s", statusDetail, req.QARoundID, req.Revision)
		}
		if _, drifted, rErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, req.WorktreePath, req.Revision, pol.IgnoreGlobs); rErr != nil {
			return fmt.Errorf("verify revision after real-app test: %w", rErr)
		} else if drifted {
			return fmt.Errorf("worktree revision drifted after daemon real-app verification")
		}
		if recErr := store.RecordHarnessRealAppVerification(ctx, req.SessionID, req.QARoundID, req.Revision); recErr != nil {
			return fmt.Errorf("record daemon real-app verification: %w", recErr)
		}
		return nil
	}
}

// hydrateGitignoredDevVars temporarily copies gitignored .dev.vars files from the project's
// main repo root into a worktree before running real_app_test_cmd, returning a cleanup closure.
func hydrateGitignoredDevVars(ctx context.Context, projectRoot, worktreePath string) func() {
	srcRoot := filepath.Clean(strings.TrimSpace(projectRoot))
	dstRoot := filepath.Clean(strings.TrimSpace(worktreePath))
	if srcRoot == "" || dstRoot == "" || strings.EqualFold(srcRoot, dstRoot) {
		return nil
	}
	var created []string
	_ = filepath.WalkDir(srcRoot, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, relErr := filepath.Rel(srcRoot, p)
		if relErr != nil || rel == "." {
			return nil
		}
		depth := strings.Count(filepath.ToSlash(rel), "/")
		if d.IsDir() {
			name := strings.ToLower(d.Name())
			if depth >= 3 || name == ".git" || name == "node_modules" || name == "target" || name == "dist" || name == ".wrangler" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.EqualFold(d.Name(), ".dev.vars") {
			return nil
		}
		dstPath := filepath.Join(dstRoot, rel)
		if _, statErr := os.Stat(dstPath); statErr == nil {
			return nil
		}
		// Only hydrate if the destination path is gitignored in the worktree.
		if exec.CommandContext(ctx, "git", "-C", dstRoot, "check-ignore", "-q", filepath.ToSlash(rel)).Run() != nil {
			return nil
		}
		if _, parentErr := os.Stat(filepath.Dir(dstPath)); parentErr != nil {
			return nil
		}
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			return nil
		}
		if writeErr := os.WriteFile(dstPath, data, 0o600); writeErr == nil {
			created = append(created, dstPath)
		}
		return nil
	})
	if len(created) == 0 {
		return nil
	}
	return func() {
		for _, p := range created {
			_ = os.Remove(p)
		}
	}
}

func buildHarnessMergeBranchesFn(store *sqlite.Store, log *slog.Logger, resolution ...harnessMergeResolution) func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string) error {
	return func(ctx context.Context, projectID domain.ProjectID, _ []string) error {
		if store == nil {
			return nil
		}
		snap, err := store.GetLatestHarnessFullAutoSnapshot(ctx, projectID)
		if err != nil || snap.Run == nil {
			return err
		}
		var targetWT string
		var integrationSessionID domain.SessionID
		locked := len(resolution) > 0
		for _, it := range snap.Items {
			if it.IsIntegration {
				integrationSessionID = it.SessionID
				if strings.TrimSpace(it.WorktreePath) != "" {
					targetWT = filepath.Clean(strings.TrimSpace(it.WorktreePath))
				}
				break
			}
		}
		if locked && (integrationSessionID != resolution[0].request.SessionID || targetWT != filepath.Clean(resolution[0].request.WorktreePath)) {
			return errors.New("integration target changed after acquiring the worktree lock")
		}
		if locked && harnessloop.IsReadOnlyAuditScope(resolution[0].request.Scope) {
			return errors.New("integration merge requires a writable Grant")
		}
		if targetWT == "" {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("integration target worktree not found for project %s", projectID), "Ensure the integration session has a valid worktree and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		statusCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "status", "--porcelain")
		statusOut, sErr := statusCmd.CombinedOutput()
		if sErr != nil {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("cannot inspect integration worktree %s before merge: %v (%s)", targetWT, sErr, strings.TrimSpace(string(statusOut))), "Restore git worktree health and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		if strings.TrimSpace(string(statusOut)) != "" {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("integration worktree %s has uncommitted changes; clean or commit before merging completed branches", targetWT), "Clean or commit uncommitted changes in the integration worktree and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		headCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "rev-parse", "HEAD")
		headOut, hErr := headCmd.CombinedOutput()
		if hErr != nil {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("cannot resolve integration worktree HEAD %s: %v (%s)", targetWT, hErr, strings.TrimSpace(string(headOut))), "Ensure integration worktree has a valid HEAD commit and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		preMergeHEAD := strings.TrimSpace(string(headOut))
		rollbackToPreMergeHEAD := func() error {
			resetCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "reset", "--keep", preMergeHEAD)
			if resetOut, rErr := resetCmd.CombinedOutput(); rErr != nil {
				return fmt.Errorf("reset %s to pre-merge HEAD %s failed: %v (%s)", targetWT, preMergeHEAD, rErr, strings.TrimSpace(string(resetOut)))
			}
			return nil
		}

		seenCommits := map[string]struct{}{}
		mergedAny := false
		attemptsRemaining := 2
		for _, it := range snap.Items {
			if locked && resolution[0].request.ShouldStop != nil && resolution[0].request.ShouldStop() {
				return harnessloop.ErrCutoffReached
			}
			if it.IsIntegration || it.Status != sqlitestore.FullAutoItemDone {
				continue
			}
			wt := strings.TrimSpace(it.WorktreePath)
			if wt == "" {
				continue
			}
			wt = filepath.Clean(wt)
			if wt == targetWT {
				continue
			}
			commitSHA := strings.TrimSpace(it.HandoffRevision)
			if commitSHA == "" {
				if mergedAny {
					_ = rollbackToPreMergeHEAD()
				}
				return fmt.Errorf("handoff revision is empty for completed item %s (%s)", it.SessionID, wt)
			}
			catCmd := exec.CommandContext(ctx, "git", "-C", wt, "cat-file", "-e", commitSHA+"^{commit}")
			if out, cErr := catCmd.CombinedOutput(); cErr != nil {
				if mergedAny {
					_ = rollbackToPreMergeHEAD()
				}
				return fmt.Errorf("invalid handoff revision %q for item %s (%s): %v (%s)", commitSHA, it.SessionID, wt, cErr, strings.TrimSpace(string(out)))
			}
			if _, ok := seenCommits[commitSHA]; ok {
				continue
			}
			seenCommits[commitSHA] = struct{}{}
			if targetCatErr := exec.CommandContext(ctx, "git", "-C", targetWT, "cat-file", "-e", commitSHA+"^{commit}").Run(); targetCatErr != nil {
				fetchCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "fetch", wt, commitSHA)
				if out, fErr := fetchCmd.CombinedOutput(); fErr != nil {
					if mergedAny {
						_ = rollbackToPreMergeHEAD()
					}
					return fmt.Errorf("fetch %s (%s) into %s failed: %v (%s)", wt, commitSHA, targetWT, fErr, strings.TrimSpace(string(out)))
				}
			}
			branchName := resolveMergeSourceBranch(ctx, store, it.SessionID, wt)
			mergeCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "merge", "--no-edit", commitSHA)
			if out, mErr := mergeCmd.CombinedOutput(); mErr != nil {
				conflictedFiles := listConflictedFiles(ctx, targetWT)
				reason := formatMergeConflictReason(branchName, it.SessionID, commitSHA, conflictedFiles, string(out), mErr)
				var resolveErr error
				if locked && resolution[0].runExecutor != nil && len(conflictedFiles) > 0 {
					var abortSafe bool
					abortSafe, resolveErr = resolveHarnessMergeConflict(ctx, resolution[0], commitSHA, &attemptsRemaining)
					if resolveErr == nil {
						mergedAny = true
						continue
					}
					if !abortSafe {
						return fmt.Errorf("%s; preserving integration changes for inspection: %w", reason, resolveErr)
					}
					reason = fmt.Sprintf("%s; %v", reason, resolveErr)
				}
				_ = exec.CommandContext(ctx, "git", "-C", targetWT, "merge", "--abort").Run()
				if rErr := rollbackToPreMergeHEAD(); rErr != nil {
					reason = fmt.Sprintf("%s; rollback error: %v", reason, rErr)
				} else if errors.Is(resolveErr, harnessloop.ErrCutoffReached) {
					return resolveErr
				}
				if !locked && integrationSessionID != "" {
					_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, conflictedFiles)
				}
				return fmt.Errorf("%s", reason)
			}
			mergedAny = true
			if log != nil {
				log.Info("harness full auto merged handoff revision", "projectId", projectID, "sessionId", it.SessionID, "branch", branchName, "source", wt, "commit", commitSHA, "target", targetWT)
			}
		}
		return nil
	}
}

func resolveMergeSourceBranch(ctx context.Context, store *sqlite.Store, sessionID domain.SessionID, wt string) string {
	if store != nil {
		if sess, found, err := store.GetSession(ctx, sessionID); err == nil && found {
			if branch := strings.TrimSpace(sess.Metadata.Branch); branch != "" {
				return branch
			}
		}
	}
	cmd := exec.CommandContext(ctx, "git", "-C", wt, "rev-parse", "--abbrev-ref", "HEAD")
	if out, err := cmd.CombinedOutput(); err == nil {
		branch := strings.TrimSpace(string(out))
		if branch != "" && branch != "HEAD" {
			return branch
		}
	}
	return ""
}

func listConflictedFiles(ctx context.Context, worktreePath string) []string {
	diffCmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "diff", "--name-only", "--diff-filter=U")
	if out, err := diffCmd.CombinedOutput(); err == nil {
		if files := splitNonEmptyUniqueLines(string(out)); len(files) > 0 {
			return files
		}
	}
	statusCmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "status", "--porcelain")
	out, err := statusCmd.CombinedOutput()
	if err != nil {
		return nil
	}
	return parsePorcelainConflictedPaths(string(out))
}

func splitNonEmptyUniqueLines(raw string) []string {
	seen := map[string]struct{}{}
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		clean := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if clean == "" {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func parsePorcelainConflictedPaths(raw string) []string {
	var unmerged []string
	var fallback []string
	seenUnmerged := map[string]struct{}{}
	seenFallback := map[string]struct{}{}
	for _, rawLine := range strings.Split(raw, "\n") {
		line := strings.TrimSuffix(rawLine, "\r")
		if len(line) < 4 || strings.TrimSpace(line) == "" {
			continue
		}
		code := line[:2]
		path := strings.TrimSpace(line[3:])
		if idx := strings.Index(path, " -> "); idx >= 0 {
			path = strings.TrimSpace(path[idx+4:])
		}
		path = strings.Trim(path, "\"")
		if path == "" {
			continue
		}
		if _, ok := seenFallback[path]; !ok {
			seenFallback[path] = struct{}{}
			fallback = append(fallback, path)
		}
		switch code {
		case "DD", "AU", "UD", "UA", "DU", "AA", "UU":
			if _, ok := seenUnmerged[path]; !ok {
				seenUnmerged[path] = struct{}{}
				unmerged = append(unmerged, path)
			}
		}
	}
	if len(unmerged) > 0 {
		return unmerged
	}
	return fallback
}

func formatMergeConflictReason(branchName string, sessionID domain.SessionID, commitSHA string, conflictedFiles []string, mergeOut string, mergeErr error) string {
	targetDesc := fmt.Sprintf("session %s", sessionID)
	if branchName != "" {
		targetDesc = fmt.Sprintf("branch %s (session %s)", branchName, sessionID)
	}
	var raw string
	if len(conflictedFiles) > 0 {
		raw = fmt.Sprintf("merge conflict merging %s commit %s into integration worktree; conflicting files: %s", targetDesc, commitSHA, strings.Join(conflictedFiles, ", "))
	} else {
		detail := strings.TrimSpace(mergeOut)
		if detail == "" && mergeErr != nil {
			detail = mergeErr.Error()
		}
		raw = fmt.Sprintf("merge conflict merging %s commit %s into integration worktree: %s", targetDesc, commitSHA, detail)
	}
	return harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, raw, "Resolve conflicts on the conflicting branch or integration worktree and resume", harnessloop.BlockerActorOwner)
}

func buildHarnessAutoFixFn(store *sqlite.Store, sessionSvc controllers.SessionService, log *slog.Logger) func(ctx context.Context, req harnessloop.FixRequest) error {
	if sessionSvc == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.FixRequest) error {
		var grant sqlitestore.HarnessGrant
		var hasGrant bool
		if store != nil {
			var gErr error
			grant, gErr = store.GetHarnessGrant(ctx, req.SessionID)
			if gErr != nil {
				return gErr
			}
			if err := grant.ValidateApprovedForRun(); err != nil {
				return err
			}
			if harnessloop.IsReadOnlyAuditScope(grant.Scope) {
				return fmt.Errorf("auto-fix is disabled for READ_ONLY audit grant on session %s", req.SessionID)
			}
			hasGrant = true
		}
		target := resolveExecutorRoleTarget(ctx, store, req.SessionID, grant, hasGrant, req.ExecutorProvider, req.ExecutorModel, req.ExecutorEffort)
		if log != nil {
			log.Info("harness auto-fix starting", "sessionId", req.SessionID, "stage", req.Stage, "revision", req.Revision)
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 30*time.Minute); err != nil {
			return fmt.Errorf("wait for executor idle before send: %w", err)
		}
		var convID string
		var prevTurnID string
		if store != nil {
			if conv, err := store.ConversationForSession(ctx, req.SessionID); err == nil {
				convID = conv.ID
				if turn, turnErr := store.LatestConversationTurn(ctx, convID); turnErr == nil {
					prevTurnID = turn.ID
					if !turn.State.Terminal() {
						if err := waitForConversationTurnTerminal(ctx, store, convID, "", 30*time.Minute); err != nil {
							return fmt.Errorf("wait for prior executor turn: %w", err)
						}
					}
				}
			}
		}

		var b strings.Builder
		fmt.Fprintf(&b, "Harness %s failed on revision %s.\n", req.Stage, req.Revision)
		if req.Summary != "" {
			fmt.Fprintf(&b, "Summary: %s\n", req.Summary)
		}
		if req.Output != "" {
			fmt.Fprintf(&b, "\nLint/Test Output:\n```\n%s\n```\n", req.Output)
		}
		if len(req.Findings) > 0 {
			b.WriteString("\nFindings:\n")
			for _, f := range req.Findings {
				fmt.Fprintf(&b, "- [%s %s] %s (%s): %s\n", f.ID, f.Tier, f.Title, f.File, f.Description)
			}
		}
		if len(req.ViolatingFiles) > 0 {
			b.WriteString("\nOut-of-scope files (MUST revert/remove these changes to stay within Grant scope):\n")
			for _, f := range req.ViolatingFiles {
				fmt.Fprintf(&b, "- %s\n", f)
			}
			if req.AllowedScope != "" {
				fmt.Fprintf(&b, "\nAllowed Grant Scope: %s\n", req.AllowedScope)
			}
			b.WriteString("\nRevert or remove all out-of-scope files listed above and keep your changes strictly within Grant scope.")
		} else {
			b.WriteString("\nFix all issues within your Grant scope, wait for all required verification tests to finish, update your report (`ao report --done --note \"<exact pass counts and summary>\"`), and stop when ready for re-verification.")
		}
		if strings.TrimSpace(req.ExperiencePromptBlock) != "" {
			fmt.Fprintf(&b, "\n%s\n", strings.TrimSpace(req.ExperiencePromptBlock))
		}
		var fixProjectID domain.ProjectID
		if store != nil {
			if sessRec, ok, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && ok {
				fixProjectID = sessRec.ProjectID
			}
		}
		appendExecutorLayer1AndLeaseContext(
			&b, ctx, store, fixProjectID, req.SessionID, req.WorktreePath,
			cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)),
			req.AllowedMCPServers, req.RequiredEvidenceKinds, req.LeaseEnvVars,
			"", false,
		)
		if log != nil {
			log.Info("harness auto-fix sending prompt", "sessionId", req.SessionID, "convId", convID, "prevTurnId", prevTurnID)
		}
		if err := sendSessionPromptWithResume(ctx, sessionSvc, req.SessionID, b.String(), target, log); err != nil {
			return fmt.Errorf("session send: %w", err)
		}
		if convID != "" {
			if log != nil {
				log.Info("harness auto-fix waiting for chat turn", "sessionId", req.SessionID, "convId", convID, "prevTurnId", prevTurnID)
			}
			if err := waitForConversationTurnWithWatchdog(ctx, store, sessionSvc, req.SessionID, convID, prevTurnID, req.WorktreePath, log); err != nil {
				return err
			}
			if log != nil {
				log.Info("harness auto-fix completed", "sessionId", req.SessionID, "stage", req.Stage)
			}
			return nil
		}
		// TUI fallback: allow turn startup, then wait for idle.
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 60*time.Minute); err != nil {
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return fmt.Errorf("executor turn still running after 60m: %w", err)
			}
			return err
		}
		if log != nil {
			log.Info("harness auto-fix completed (tui)", "sessionId", req.SessionID, "stage", req.Stage)
		}
		return nil
	}
}

func waitForConversationTurnWithWatchdog(
	ctx context.Context,
	store *sqlite.Store,
	sessionSvc controllers.SessionService,
	sid domain.SessionID,
	convID, prevTurnID, worktreePath string,
	log *slog.Logger,
) error {
	var projectID domain.ProjectID
	if store != nil {
		if s, found, err := store.GetSession(ctx, sid); err == nil && found {
			projectID = s.ProjectID
		}
	}
	pol := resolveProjectStudioPolicy(ctx, store, projectID)
	isZeroTouch := strings.EqualFold(pol.AutonomyMode, sqlitestore.HarnessAutonomyZeroTouchDevLease)
	watchCfg := harnessloop.ProfileWatchdogConfig(pol.VerificationProfile, harnessloop.WatchdogRoleExecutor)

	var prevToken string
	return harnessloop.WaitWithLivenessWatchdog(
		ctx,
		watchCfg,
		func(checkCtx context.Context) (bool, error) {
			if store != nil && convID != "" && isZeroTouch {
				if pending, pErr := store.HasPendingConversationInteractions(checkCtx, convID); pErr == nil && pending {
					return true, fmt.Errorf("%w: executor conversation %s requested interactive approval/input under ZERO_TOUCH_DEV_LEASE",
						harnessloop.ErrTurnNeedsInput, convID)
				}
			}
			if sessionSvc != nil {
				if live, sErr := sessionSvc.Get(checkCtx, sid); sErr == nil {
					if live.Activity.State == domain.ActivityBlocked {
						return true, fmt.Errorf("%w: executor session %s entered blocked state requiring input",
							harnessloop.ErrTurnNeedsInput, sid)
					}
					if live.Activity.State.NeedsInput() && isZeroTouch {
						return true, fmt.Errorf("%w: executor session %s entered %s under ZERO_TOUCH_DEV_LEASE",
							harnessloop.ErrTurnNeedsInput, sid, live.Activity.State)
					}
				}
			}
			turn, err := store.LatestConversationTurn(checkCtx, convID)
			if err == nil && (prevTurnID == "" || turn.ID != prevTurnID) && turn.State.Terminal() {
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					return true, errors.Errorf("executor fix turn ended in state %s", turn.State)
				}
				return true, nil
			}
			return false, nil
		},
		func(probeCtx context.Context) harnessloop.LivenessProbeResult {
			var parts []string
			if turn, err := store.LatestConversationTurn(probeCtx, convID); err == nil {
				parts = append(parts, turn.ID, string(turn.State))
			}
			if convSnap, err := store.LoadConversationSnapshot(probeCtx, convID); err == nil {
				parts = append(parts, fmt.Sprintf("msgs=%d:acts=%d:upd=%d", len(convSnap.Messages), len(convSnap.Activities), convSnap.Conversation.UpdatedAt.Unix()))
			}
			if sessionSvc != nil {
				if sess, err := sessionSvc.Get(probeCtx, sid); err == nil {
					parts = append(parts, fmt.Sprintf("act=%s:%d", sess.Activity.State, sess.Activity.LastActivityAt.Unix()))
				}
			}
			token := strings.Join(parts, "|")
			activeChild := false
			if token == "" || token == prevToken {
				activeChild = harnessloop.HasActiveWorktreeProcessWithNames(probeCtx, worktreePath, pol.ActiveProcessNames)
			}
			prevToken = token
			return harnessloop.LivenessProbeResult{
				ProgressToken: token,
				ActiveChild:   activeChild,
			}
		},
		func(quietFor time.Duration) {
			if log != nil {
				log.Warn("harness liveness watchdog: executor quiet with no active child process",
					"sessionId", sid,
					"quietFor", quietFor.Round(time.Second).String(),
				)
			}
		},
	)
}

func waitForConversationTurnTerminal(ctx context.Context, store *sqlite.Store, convID, prevTurnID string, maxWait time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()

	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		turn, err := store.LatestConversationTurn(waitCtx, convID)
		if err == nil && (prevTurnID == "" || turn.ID != prevTurnID) && turn.State.Terminal() {
			if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
				return errors.Errorf("executor fix turn ended in state %s", turn.State)
			}
			return nil
		}
		select {
		case <-waitCtx.Done():
			return waitCtx.Err()
		case <-ticker.C:
		}
	}
}

type executorRoleTarget struct {
	provider string
	model    string
	effort   string
}

func resolveExecutorRoleTarget(ctx context.Context, store *sqlite.Store, sid domain.SessionID, grant sqlitestore.HarnessGrant, hasGrant bool, provider, model, effort string) executorRoleTarget {
	t := executorRoleTarget{
		provider: strings.TrimSpace(provider),
		model:    strings.TrimSpace(model),
		effort:   strings.TrimSpace(effort),
	}
	lockedExec := false
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			lockedExec = true
			if !isAuthorizedFallbackExecutorTarget(ctx, store, sid, grant, locked, t.provider, t.model) {
				if p := strings.TrimSpace(locked.Provider); p != "" {
					if t.provider != "" && !strings.EqualFold(p, t.provider) {
						t.model = ""
						t.effort = ""
					}
					t.provider = p
				}
				if m := strings.TrimSpace(locked.Model); m != "" {
					t.model = m
				}
				if e := strings.TrimSpace(locked.Effort); e != "" {
					t.effort = e
				}
			}
		}
	}
	if store != nil && !lockedExec && (t.provider == "" || t.model == "" || t.effort == "") {
		if cfg, err := store.ResolveRoleConfig(ctx, "", string(sid), "EXECUTOR"); err == nil {
			if t.provider == "" {
				t.provider = strings.TrimSpace(cfg.Provider)
			}
			if t.provider == "" || strings.EqualFold(strings.TrimSpace(cfg.Provider), t.provider) {
				if t.model == "" {
					t.model = strings.TrimSpace(cfg.Model)
				}
				if t.effort == "" {
					t.effort = strings.TrimSpace(cfg.Effort)
				}
			}
		}
	}
	return t
}

func executorSessionConfigMismatch(sess domain.Session, target executorRoleTarget) (providerMismatch, modelMismatch, effortMismatch bool) {
	if target.provider != "" && !strings.EqualFold(strings.TrimSpace(string(sess.Harness)), target.provider) {
		providerMismatch = true
	}
	if target.model != "" && strings.TrimSpace(sess.Metadata.Model) != target.model {
		modelMismatch = true
	}
	if target.effort != "" && strings.TrimSpace(sess.Metadata.Effort) != target.effort {
		effortMismatch = true
	}
	return providerMismatch, modelMismatch, effortMismatch
}

func ensureExecutorSessionConfig(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, target executorRoleTarget, log *slog.Logger) error {
	if target == (executorRoleTarget{}) {
		return nil
	}
	sess, err := sessionSvc.Get(ctx, sid)
	if err != nil {
		return fmt.Errorf("read executor session %s: %w", sid, err)
	}
	provMismatch, modelMismatch, effortMismatch := executorSessionConfigMismatch(sess, target)
	if !provMismatch && !modelMismatch && !effortMismatch {
		return nil
	}
	if provMismatch {
		return fmt.Errorf("executor session provider %q does not match locked Grant config %q (model=%q effort=%q); manual switch required", sess.Harness, target.provider, target.model, target.effort)
	}
	if log != nil {
		log.Info("reconciling executor session config to locked Grant", "sessionId", sid, "haveModel", sess.Metadata.Model, "haveEffort", sess.Metadata.Effort, "wantModel", target.model, "wantEffort", target.effort)
	}
	if _, rErr := sessionSvc.RestoreWithSettings(ctx, sid, sessionmanager.RestoreSettings{
		Model:  target.model,
		Effort: target.effort,
	}); rErr != nil {
		if reconciler, ok := sessionSvc.(interface {
			ReconcileLiveSettings(context.Context, domain.SessionID, string, string) error
		}); ok && (errors.Is(rErr, sessionmanager.ErrNotRestorable) || strings.Contains(strings.ToLower(rErr.Error()), "not restorable")) {
			if recErr := reconciler.ReconcileLiveSettings(ctx, sid, target.model, target.effort); recErr != nil {
				return fmt.Errorf("executor session config mismatch (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q): reconcile live settings failed: %w", sess.Harness, sess.Metadata.Model, sess.Metadata.Effort, target.provider, target.model, target.effort, recErr)
			}
		} else {
			return fmt.Errorf("executor session config mismatch (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q): restore with settings failed: %w", sess.Harness, sess.Metadata.Model, sess.Metadata.Effort, target.provider, target.model, target.effort, rErr)
		}
	}
	updated, err := sessionSvc.Get(ctx, sid)
	if err != nil {
		return fmt.Errorf("re-read executor session %s after restore: %w", sid, err)
	}
	provMismatch, modelMismatch, effortMismatch = executorSessionConfigMismatch(updated, target)
	if provMismatch || modelMismatch || effortMismatch {
		return fmt.Errorf("executor session config mismatch after restore (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q)", updated.Harness, updated.Metadata.Model, updated.Metadata.Effort, target.provider, target.model, target.effort)
	}
	return nil
}

func sendSessionPromptWithResume(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, prompt string, target executorRoleTarget, log *slog.Logger) error {
	if err := ensureExecutorSessionConfig(ctx, sessionSvc, sid, target, log); err != nil {
		return err
	}
	err := sessionSvc.Send(ctx, sid, prompt, nil)
	if err == nil {
		return nil
	}
	lowErr := strings.ToLower(err.Error())
	if !strings.Contains(lowErr, "not running") && !strings.Contains(lowErr, "exited") {
		return err
	}
	if log != nil {
		log.Info("waking stopped session controller before harness send", "sessionId", sid)
	}
	if err := ensureExecutorSessionConfig(ctx, sessionSvc, sid, target, log); err != nil {
		return err
	}
	if _, resErr := sessionSvc.ResumeAgent(ctx, sid); resErr != nil {
		return fmt.Errorf("resume stopped session agent: %w (send err: %v)", resErr, err)
	}
	if waitErr := waitForSessionIdle(ctx, sessionSvc, sid, 1*time.Minute); waitErr != nil {
		return fmt.Errorf("wait for resumed session idle: %w", waitErr)
	}
	return sessionSvc.Send(ctx, sid, prompt, nil)
}

func waitForSessionIdle(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, maxWait time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()

	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		sess, err := sessionSvc.Get(waitCtx, sid)
		if err != nil {
			return err
		}
		if sess.Activity.State != domain.ActivityActive {
			return nil
		}
		select {
		case <-waitCtx.Done():
			return waitCtx.Err()
		case <-ticker.C:
		}
	}
}

var (
	daemonBootIDOnce sync.Once
	daemonBootIDVal  string
)

func harnessGrantBootID(appRunID string) string {
	if trimmed := strings.TrimSpace(appRunID); trimmed != "" {
		return trimmed
	}
	daemonBootIDOnce.Do(func() {
		daemonBootIDVal = uuid.NewString()
	})
	return daemonBootIDVal
}

func recoverPendingGrantQAs(ctx context.Context, store *sqlite.Store, sessionSvc controllers.SessionService, bootID string, runQA func(context.Context, domain.SessionID) error, log *slog.Logger) {
	if store == nil || sessionSvc == nil || ctx.Err() != nil {
		return
	}
	pending, err := store.ListPendingGrantQADispatches(ctx)
	if err != nil {
		if log != nil {
			log.Warn("list pending grant qa dispatches failed", "err", err)
		}
		return
	}
	for _, g := range pending {
		if ctx.Err() != nil {
			return
		}
		sid := g.SessionID
		go func() {
			defer sentryobs.RecoverBackground()
			dispatchPendingGrantQA(ctx, store, sessionSvc, sid, bootID, runQA, log)
		}()
	}
}

func dispatchPendingGrantQA(ctx context.Context, store *sqlite.Store, sessionSvc controllers.SessionService, sid domain.SessionID, bootID string, runQA func(context.Context, domain.SessionID) error, log *slog.Logger) {
	if store == nil || sessionSvc == nil {
		return
	}
	sess, found, err := store.GetSession(ctx, sid)
	if err != nil || !found || sess.IsTerminated {
		return
	}
	if batch, err := store.GetLatestHarnessFullAutoSnapshot(ctx, sess.ProjectID); err != nil {
		return
	} else if batch.Run != nil && batch.Run.Status == sqlitestore.FullAutoStatusRunning {
		if len(batch.Items) == 0 {
			return // The waiting batch will collect the newly approved task.
		}
		for _, item := range batch.Items {
			if item.SessionID == sid && (item.Status == sqlitestore.FullAutoItemPending || item.Status == sqlitestore.FullAutoItemRunning) {
				return
			}
		}
	}
	grant, claimed, err := store.ClaimHarnessGrantQADispatch(ctx, sid, bootID)
	if err != nil {
		if log != nil {
			log.Warn("claim grant qa dispatch failed", "sessionId", sid, "err", err)
		}
		return
	}
	if !claimed {
		return
	}
	orchID := domain.SessionID(strings.TrimSpace(string(sess.ParentSessionID)))
	var wakeErr error
	if orchID != "" {
		orchSess, orchFound, orchErr := store.GetSession(ctx, orchID)
		if orchErr == nil && orchFound && !orchSess.IsTerminated {
			var currentRev string
			if snap, err := store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
				currentRev = snap.State.CurrentRevision
			}
			wakeErr = wakeParentChatForApprovedGrant(ctx, sessionSvc, orchID, sid, grant.BaseRevision, currentRev, log)
			if wakeErr == nil {
				return
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	if runQA != nil {
		// A missing or stopped parent does not invalidate an approved worker.
		if err := runQA(ctx, sid); err != nil && ctx.Err() == nil {
			_, _ = store.MarkGrantQADispatchBlocked(ctx, sid, grant.QADispatchToken, fmt.Sprintf("Không thể mở QA tự động: %v", err))
		}
	} else if wakeErr != nil {
		if log != nil {
			log.Warn("notify orchestrator after grant approval failed", "sessionId", sid, "orchestratorId", orchID, "err", wakeErr)
		}
	}
}

func wakeParentChatForApprovedGrant(ctx context.Context, sessionSvc controllers.SessionService, orchID, sid domain.SessionID, baseRevision, currentRevision string, log *slog.Logger) error {
	baseRev := strings.TrimSpace(baseRevision)
	curRev := strings.TrimSpace(currentRevision)
	if baseRev == "" {
		baseRev = curRev
	}
	msg := fmt.Sprintf("Harness Grant approved for %s. Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, sid)
	if baseRev != "" && curRev != "" && curRev != baseRev {
		msg = fmt.Sprintf("Harness Grant approved for %s (baseRevision: %s, revision: %s). Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, baseRev, curRev, sid)
	} else if baseRev != "" {
		msg = fmt.Sprintf("Harness Grant approved for %s (baseRevision: %s). Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, baseRev, sid)
	}
	liveOrch, getErr := sessionSvc.Get(ctx, orchID)
	if getErr == nil && liveOrch.Activity.State.NeedsInput() {
		return errors.New("chat giao task đang chờ người dùng duyệt thao tác")
	}
	if getErr == nil && liveOrch.Activity.State != domain.ActivityExited {
		err := sessionSvc.Send(ctx, orchID, msg, nil)
		if err == nil {
			return nil
		}
		if !isControllerNotRunningErr(err) {
			return err
		}
	}
	if log != nil {
		log.Info("resuming stopped parent chat after grant approval", "sessionId", sid, "parentSessionId", orchID)
	}
	if _, resErr := sessionSvc.ResumeAgent(ctx, orchID); resErr != nil {
		return fmt.Errorf("resume stopped session agent: %w", resErr)
	}
	if waitErr := waitForSessionIdle(ctx, sessionSvc, orchID, 2*time.Minute); waitErr != nil {
		return fmt.Errorf("wait for resumed session ready: %w", waitErr)
	}
	return sessionSvc.Send(ctx, orchID, msg, nil)
}

func isControllerNotRunningErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "not running") ||
		strings.Contains(low, "exited") ||
		strings.Contains(low, "stopped") ||
		strings.Contains(low, "hibernated")
}

func buildHarnessAutoQAFn(store *sqlite.Store, launcher reviewcore.Launcher, roChecker reviewcore.ReadOnlyChecker, baseURLFn func() string) func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
	if store == nil || launcher == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
		sess, found, err := store.GetSession(ctx, req.SessionID)
		if err != nil {
			return harnessloop.QAResult{}, err
		}
		if !found {
			return harnessloop.QAResult{}, errors.Errorf("session %s not found", req.SessionID)
		}
		grant, gErr := store.GetHarnessGrant(ctx, req.SessionID)
		if gErr != nil {
			return harnessloop.QAResult{}, gErr
		}
		if err := grant.ValidateApprovedForRun(); err != nil {
			return harnessloop.QAResult{}, err
		}
		candidates, candErr := buildHarnessQACandidates(req, grant, roChecker)
		if candErr != nil {
			return harnessloop.QAResult{}, candErr
		}

		var daemonURL string
		if baseURLFn != nil {
			daemonURL = baseURLFn()
		}
		projEnv := map[string]string{}
		if req.AccessToken != "" {
			projEnv["AO_ACCESS_TOKEN"] = req.AccessToken
		}
		if gitPath, gitErr := exec.LookPath("git"); gitErr == nil {
			gitDir := filepath.Dir(gitPath)
			curPath := os.Getenv("PATH")
			if curPath != "" {
				projEnv["PATH"] = gitDir + string(os.PathListSeparator) + curPath
			} else {
				projEnv["PATH"] = gitDir
			}
		}
		if len(projEnv) == 0 {
			projEnv = nil
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, req.WorktreePath, grant.BaseRevision, pol.IgnoreGlobs)
		qualityContract := resolveHarnessQualityContractSpec(ctx, store, sess.ProjectID, req.SessionID, req.QualityContractID, grant)
		evidenceArtifacts := resolveHarnessEvidenceArtifactSpecs(ctx, store, req.SessionID, req.RunID, req.Revision)
		reportSummary := ""
		if reports, rErr := store.ListReportsBySession(ctx, req.SessionID); rErr == nil && len(reports) > 0 {
			latest := reports[len(reports)-1]
			reportSummary = strings.TrimSpace(latest.Note)
			if reportSummary == "" {
				reportSummary = strings.TrimSpace(latest.Message)
			}
		}
		if conv, convErr := store.ConversationForSession(ctx, req.SessionID); convErr == nil {
			if convSnap, snapErr := store.LoadConversationSnapshot(ctx, conv.ID); snapErr == nil {
				for i := len(convSnap.Messages) - 1; i >= 0; i-- {
					if convSnap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(convSnap.Messages[i].Text) != "" {
						latestChat := strings.TrimSpace(convSnap.Messages[i].Text)
						if len(latestChat) > 2500 {
							latestChat = latestChat[len(latestChat)-2500:]
						}
						if reportSummary != "" {
							reportSummary += "\n\n"
						}
						reportSummary += "Latest Executor Chat Update:\n" + latestChat
						break
					}
				}
			}
		}
		if revSnap, revErr := store.GetHarnessReviewSnapshot(ctx, req.SessionID); revErr == nil {
			for i := len(revSnap.Rounds) - 1; i >= 0; i-- {
				rd := revSnap.Rounds[i]
				if rd.RunID == req.RunID && rd.Stage == sqlitestore.HarnessStageLint {
					lintOut := strings.TrimSpace(rd.LintOutput)
					if len(lintOut) > 3500 {
						lintOut = lintOut[len(lintOut)-3500:]
					}
					if lintOut != "" {
						if reportSummary != "" {
							reportSummary += "\n\n"
						}
						reportSummary += "Latest LINT_TEST Gate Output (" + string(rd.Status) + "):\n" + lintOut
					}
					break
				}
			}
		}

		var lastErr error
		for idx, cand := range candidates {
			res, runErr := runHarnessQACandidate(ctx, store, launcher, sess, req, grant, cand, daemonURL, projEnv, pol, diffSummary, diffFiles, qualityContract, evidenceArtifacts, reportSummary)
			if runErr == nil {
				return res, nil
			}
			lastErr = runErr
			if ctx.Err() != nil {
				return harnessloop.QAResult{}, runErr
			}
			if idx+1 < len(candidates) {
				next := candidates[idx+1]
				slog.Warn("harness QA candidate failed; trying fallback",
					"sessionId", req.SessionID,
					"runId", req.RunID,
					"failedProvider", cand.harness,
					"failedModel", cand.model,
					"nextProvider", next.harness,
					"nextModel", next.model,
					"error", runErr,
				)
			}
		}
		return harnessloop.QAResult{}, lastErr
	}
}

type harnessQACandidate struct {
	harness domain.ReviewerHarness
	model   string
	effort  string
}

func buildHarnessQACandidates(
	req harnessloop.QARequest,
	grant sqlitestore.HarnessGrant,
	roChecker reviewcore.ReadOnlyChecker,
) ([]harnessQACandidate, error) {
	primaryHarness := domain.ReviewerHarness(strings.TrimSpace(req.ReviewerProvider))
	primaryModel := strings.TrimSpace(req.ReviewerModel)
	primaryEffort := ""
	var rawFallbacks []string
	if locked, ok := grant.LockedRoleConfig("TESTER"); ok {
		if p := strings.TrimSpace(locked.Provider); p != "" {
			primaryHarness = domain.ReviewerHarness(p)
		}
		if m := strings.TrimSpace(locked.Model); m != "" {
			primaryModel = m
		}
		primaryEffort = strings.TrimSpace(locked.Effort)
		rawFallbacks = locked.Fallbacks
	}

	candidates := make([]harnessQACandidate, 0, 1+len(rawFallbacks))
	seen := make(map[string]struct{}, 1+len(rawFallbacks))
	var firstErr error
	addCandidate := func(c harnessQACandidate, checkIndependence bool) {
		c.harness = domain.ReviewerHarness(strings.TrimSpace(string(c.harness)))
		c.model = strings.TrimSpace(c.model)
		c.effort = strings.TrimSpace(c.effort)
		if c.harness == "" {
			return
		}
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(c.harness); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
		}
		if checkIndependence {
			if err := sqlitestore.CheckRoleIndependence(req.ExecutorProvider, req.ExecutorModel, string(c.harness), c.model); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
		}
		key := strings.ToLower(string(c.harness)) + "\x00" + strings.ToLower(c.model) + "\x00" + strings.ToLower(c.effort)
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		candidates = append(candidates, c)
	}

	addCandidate(harnessQACandidate{
		harness: primaryHarness,
		model:   primaryModel,
		effort:  primaryEffort,
	}, false)

	for _, raw := range rawFallbacks {
		fb, ok := parseHarnessQAFallback(raw, primaryHarness)
		if !ok {
			continue
		}
		addCandidate(fb, true)
	}

	if len(candidates) == 0 {
		if firstErr != nil {
			return nil, firstErr
		}
		return nil, errors.New("no valid QA candidate available")
	}
	return candidates, nil
}

func parseHarnessQAFallback(raw string, defaultHarness domain.ReviewerHarness) (harnessQACandidate, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return harnessQACandidate{}, false
	}
	parts := strings.SplitN(raw, ":", 2)
	effort := ""
	if len(parts) == 2 {
		effort = strings.TrimSpace(parts[1])
	}
	pm := strings.SplitN(strings.TrimSpace(parts[0]), "/", 2)
	var provider, model string
	if len(pm) == 2 {
		provider = strings.TrimSpace(pm[0])
		model = strings.TrimSpace(pm[1])
	} else {
		provider = string(defaultHarness)
		model = strings.TrimSpace(pm[0])
	}
	if provider == "" || model == "" {
		return harnessQACandidate{}, false
	}
	return harnessQACandidate{
		harness: domain.ReviewerHarness(provider),
		model:   model,
		effort:  effort,
	}, true
}

func runHarnessQACandidate(
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	sess domain.SessionRecord,
	req harnessloop.QARequest,
	grant sqlitestore.HarnessGrant,
	cand harnessQACandidate,
	daemonURL string,
	projEnv map[string]string,
	pol sqlitestore.HarnessProjectPolicy,
	diffSummary string,
	diffFiles []reviewcore.DiffFileSpec,
	qualityContract *reviewcore.QualityContractSpec,
	evidenceArtifacts []reviewcore.EvidenceArtifactSpec,
	reportSummary string,
) (harnessloop.QAResult, error) {
	launchID := uuid.NewString()
	roundTag := launchID[:8]
	reviewSessionID := "harness-qa-" + string(req.SessionID) + "-" + roundTag
	reviewHarnessKey := domain.ReviewerHarness(string(cand.harness) + "-qa-" + roundTag)
	now := time.Now().UTC()
	if err := store.UpsertReview(ctx, domain.Review{
		ID:        reviewSessionID,
		SessionID: req.SessionID,
		ProjectID: sess.ProjectID,
		Harness:   reviewHarnessKey,
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		return harnessloop.QAResult{}, errors.Errorf("create harness QA review record: %w", err)
	}
	profile := cmp.Or(strings.TrimSpace(req.VerificationProfile), pol.VerificationProfile)
	stageTimeout := harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleQA)
	if stageTimeout <= 0 {
		stageTimeout = 4 * time.Minute
	}
	qaCtx, cancelQA := context.WithTimeout(ctx, stageTimeout)
	defer cancelQA()

	guildID := cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID))
	taskTitle := strings.TrimSpace(sess.DisplayName)
	taskPrompt := sess.Metadata.Prompt

	spec := reviewcore.LaunchSpec{
		RunID:             req.RunID,
		BatchID:           req.RunID + "-" + roundTag,
		ReviewSessionID:   reviewSessionID,
		LaunchID:          launchID,
		WorkerID:          req.SessionID,
		ProjectID:         sess.ProjectID,
		Harness:           cand.harness,
		AgentConfig:       domain.AgentConfig{Model: cand.model, Effort: cand.effort},
		WorkspacePath:     req.WorktreePath,
		TargetSHA:         req.Revision,
		ProjectEnv:        projEnv,
		ReviewerRole:      reviewcore.ReviewerRoleQAVerifier,
		QualityContract:   qualityContract,
		EvidenceArtifacts: evidenceArtifacts,
		DiffFiles:         diffFiles,
		HarnessQA: &reviewcore.HarnessQASpec{
			SessionID:           req.SessionID,
			RunID:               req.RunID,
			GuildID:             guildID,
			VerificationProfile: profile,
			ReviewerRole:        reviewcore.ReviewerRoleQAVerifier,
			ExpectedRevision:    req.Revision,
			BaseRevision:        grant.BaseRevision,
			AllowedFiles:        grant.Scope,
			TaskTitle:           taskTitle,
			TaskPrompt:          taskPrompt,
			TaskSummary:         taskTitle,
			DiffSummary:         diffSummary,
			DiffFiles:           diffFiles,
			QualityContract:     qualityContract,
			EvidenceArtifacts:   evidenceArtifacts,
			ReportSummary:       reportSummary,
			DaemonURL:           daemonURL,
			AccessToken:         req.AccessToken,
		},
	}
	res, err := launcher.Spawn(qaCtx, spec)
	if err != nil {
		return harnessloop.QAResult{}, err
	}
	defer func() {
		_ = launcher.Destroy(context.Background(), res.HandleID)
	}()
	if err := store.UpdateActiveHarnessRuntime(qaCtx, req.SessionID, req.RunID, res.HandleID, res.LaunchID, reviewSessionID); err != nil {
		return harnessloop.QAResult{}, errors.Errorf("persist active harness reviewer runtime: %w", err)
	}

	return waitForReviewerTurnWithWatchdog(
		qaCtx,
		store,
		launcher,
		reviewSessionID,
		res,
		req.WorktreePath,
		profile,
		harnessloop.WatchdogRoleQA,
		pol.ActiveProcessNames,
		func(checkCtx context.Context) (harnessloop.QAResult, bool, error) {
			snap, snapErr := store.GetHarnessReviewSnapshot(checkCtx, req.SessionID)
			if snapErr == nil && snap.State.ActiveRunID != req.RunID {
				for i := len(snap.Rounds) - 1; i >= 0; i-- {
					if snap.Rounds[i].RunID == req.RunID {
						return harnessloop.QAResult{
							Status:   snap.Rounds[i].Status,
							Summary:  snap.Rounds[i].Summary,
							Findings: snap.Rounds[i].Findings,
						}, true, nil
					}
				}
				return harnessloop.QAResult{}, false, errors.New("QA run finished without round record")
			}
			if conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID); convErr == nil {
				if turn, turnErr := store.LatestConversationTurn(checkCtx, conv.ID); turnErr == nil && turn.State.Terminal() {
					if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
						return harnessloop.QAResult{}, false, errors.Errorf("QA reviewer turn ended in state %s", turn.State)
					}
					convSnap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
					if loadErr != nil {
						return harnessloop.QAResult{}, false, loadErr
					}
					var assistantText string
					for i := len(convSnap.Messages) - 1; i >= 0; i-- {
						if convSnap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(convSnap.Messages[i].Text) != "" {
							assistantText = convSnap.Messages[i].Text
							break
						}
					}
					verdict, parseErr := parseHarnessQAVerdict(assistantText)
					if parseErr != nil {
						return harnessloop.QAResult{}, false, parseErr
					}
					if verdict.Status != sqlitestore.HarnessRoundStatusQABlocked && daemonURL != "" && req.AccessToken != "" {
						if subErr := submitHarnessQAVerdictHTTP(ctx, daemonURL, req.AccessToken, req.SessionID, req.RunID, req.QARoundID, req.Revision, verdict); subErr != nil {
							return harnessloop.QAResult{}, false, subErr
						}
					}
					return verdict, true, nil
				}
			}
			return harnessloop.QAResult{}, false, nil
		},
	)
}

func buildHarnessAutoCTOFn(store *sqlite.Store, launcher reviewcore.Launcher, roChecker reviewcore.ReadOnlyChecker, catalogs ...controllers.AgentCatalog) func(ctx context.Context, req harnessloop.CTORequest) (harnessloop.CTOResult, error) {
	if store == nil || launcher == nil {
		return nil
	}
	var agentCatalog controllers.AgentCatalog
	if len(catalogs) > 0 {
		agentCatalog = catalogs[0]
	}
	return func(ctx context.Context, req harnessloop.CTORequest) (harnessloop.CTOResult, error) {
		sess, found, err := store.GetSession(ctx, req.SessionID)
		if err != nil {
			return harnessloop.CTOResult{}, err
		}
		if !found {
			return harnessloop.CTOResult{}, errors.Errorf("session %s not found", req.SessionID)
		}
		grant, gErr := store.GetHarnessGrant(ctx, req.SessionID)
		if gErr != nil {
			return harnessloop.CTOResult{}, gErr
		}
		candidates := buildHarnessCTOCandidates(ctx, store, sess, req, grant, roChecker, agentCatalog)
		if len(candidates) == 0 {
			return harnessloop.CTOResult{}, errors.New("no independent read-only CTO adapter/model available")
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, req.WorktreePath, grant.BaseRevision, pol.IgnoreGlobs)
		qualityContract := resolveHarnessQualityContractSpec(ctx, store, sess.ProjectID, req.SessionID, "", grant)
		evidenceArtifacts := resolveHarnessEvidenceArtifactSpecs(ctx, store, req.SessionID, req.RunID, req.Revision)

		var failureReport strings.Builder
		if req.RepeatedSameError {
			fmt.Fprintf(&failureReport, "[REPEATED_SAME_ERROR] Same QA defect fingerprint repeated %d consecutive time(s) after prior attempt.\n\n", req.ConsecutiveSameError+1)
		}
		if len(req.PriorQASummaries) > 1 {
			failureReport.WriteString("Prior QA Round Summaries (oldest -> newest):\n")
			for idx, s := range req.PriorQASummaries {
				fmt.Fprintf(&failureReport, "%d. %s\n", idx+1, s)
			}
			failureReport.WriteString("\n")
		}
		if strings.TrimSpace(req.LastSummary) != "" {
			fmt.Fprintf(&failureReport, "Latest Summary:\n%s\n", strings.TrimSpace(req.LastSummary))
		}
		if len(req.LastFindings) > 0 {
			failureReport.WriteString("\nFindings:\n")
			for _, f := range req.LastFindings {
				title := strings.TrimSpace(f.Title)
				if title == "" {
					title = strings.TrimSpace(f.ID)
				}
				desc := strings.TrimSpace(f.Description)
				fmt.Fprintf(&failureReport, "- [%s/%s] %s (%s): %s\n", f.ID, f.Tier, title, f.File, desc)
			}
		}

		var lastErr error
		for _, cand := range candidates {
			res, runErr := runHarnessCTOCandidate(ctx, store, launcher, sess, req, grant, cand, pol, diffSummary, diffFiles, qualityContract, evidenceArtifacts, failureReport.String())
			if runErr == nil {
				return res, nil
			}
			lastErr = runErr
			if ctx.Err() != nil {
				return harnessloop.CTOResult{}, runErr
			}
		}
		return harnessloop.CTOResult{}, lastErr
	}
}

func buildHarnessCTOCandidates(
	ctx context.Context,
	store *sqlite.Store,
	sess domain.SessionRecord,
	req harnessloop.CTORequest,
	grant sqlitestore.HarnessGrant,
	roChecker reviewcore.ReadOnlyChecker,
	catalogs ...controllers.AgentCatalog,
) []harnessQACandidate {
	var agentCatalog controllers.AgentCatalog
	if len(catalogs) > 0 {
		agentCatalog = catalogs[0]
	}
	var out []harnessQACandidate
	seen := make(map[string]struct{})
	add := func(provider, model, effort string) {
		p := strings.ToLower(strings.TrimSpace(provider))
		m := strings.TrimSpace(model)
		if p == "" || m == "" {
			return
		}
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(domain.ReviewerHarness(p)); err != nil {
				return
			}
		}
		// Enforce 4-polar independence: CTO must never share (provider, model) with Executor OR the failing QA Verifier.
		if sqlitestore.CheckRoleIndependence(req.ExecutorProvider, req.ExecutorModel, p, m) != nil {
			return
		}
		if sqlitestore.CheckRoleIndependence(req.ReviewerProvider, req.ReviewerModel, p, m) != nil {
			return
		}
		key := p + "\x00" + m + "\x00" + strings.TrimSpace(effort)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, harnessQACandidate{
			harness: domain.ReviewerHarness(p),
			model:   m,
			effort:  strings.TrimSpace(effort),
		})
	}

	if lockedCTO, ok := grant.LockedRoleConfig("CTO"); ok {
		add(lockedCTO.Provider, lockedCTO.Model, lockedCTO.Effort)
		for _, rawFB := range lockedCTO.Fallbacks {
			if fb, fbOK := parseHarnessQAFallback(rawFB, domain.ReviewerHarness(lockedCTO.Provider)); fbOK {
				add(string(fb.harness), fb.model, fb.effort)
			}
		}
	}
	if store != nil {
		if resolved, err := store.ResolveRoleConfig(ctx, string(sess.ProjectID), string(sess.ID), "CTO"); err == nil {
			add(resolved.Provider, resolved.Model, resolved.Effort)
			for _, rawFB := range resolved.Fallbacks {
				if fb, fbOK := parseHarnessQAFallback(rawFB, domain.ReviewerHarness(resolved.Provider)); fbOK {
					add(string(fb.harness), fb.model, fb.effort)
				}
			}
		}
	}
	appendLiveCatalogCTOCandidates(ctx, agentCatalog, sess.ProjectID, add)
	return out
}

func runHarnessCTOCandidate(
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	sess domain.SessionRecord,
	req harnessloop.CTORequest,
	grant sqlitestore.HarnessGrant,
	cand harnessQACandidate,
	pol sqlitestore.HarnessProjectPolicy,
	diffSummary string,
	diffFiles []reviewcore.DiffFileSpec,
	qualityContract *reviewcore.QualityContractSpec,
	evidenceArtifacts []reviewcore.EvidenceArtifactSpec,
	failureReport string,
) (harnessloop.CTOResult, error) {
	launchID := uuid.NewString()
	roundTag := launchID[:8]
	reviewSessionID := "harness-cto-" + string(req.SessionID) + "-" + roundTag
	reviewHarnessKey := domain.ReviewerHarness(string(cand.harness) + "-cto-" + roundTag)
	now := time.Now().UTC()
	if err := store.UpsertReview(ctx, domain.Review{
		ID:        reviewSessionID,
		SessionID: req.SessionID,
		ProjectID: sess.ProjectID,
		Harness:   reviewHarnessKey,
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		return harnessloop.CTOResult{}, errors.Errorf("create harness CTO review record: %w", err)
	}
	stageTimeout := harnessloop.ProfileStageTimeout(pol.VerificationProfile, harnessloop.WatchdogRoleCTO)
	if stageTimeout <= 0 {
		stageTimeout = 3 * time.Minute
	}
	ctoCtx, cancelCTO := context.WithTimeout(ctx, stageTimeout)
	defer cancelCTO()

	ctoRunID := strings.TrimSpace(req.RunID)
	if ctoRunID == "" {
		ctoRunID = "cto-" + roundTag
	}
	taskTitle := strings.TrimSpace(sess.DisplayName)
	spec := reviewcore.LaunchSpec{
		RunID:             ctoRunID,
		BatchID:           "cto-" + roundTag,
		ReviewSessionID:   reviewSessionID,
		LaunchID:          launchID,
		WorkerID:          req.SessionID,
		ProjectID:         sess.ProjectID,
		Harness:           cand.harness,
		AgentConfig:       domain.AgentConfig{Model: cand.model, Effort: cand.effort},
		WorkspacePath:     req.WorktreePath,
		TargetSHA:         req.Revision,
		ReviewerRole:      reviewcore.ReviewerRoleCTO,
		QualityContract:   qualityContract,
		EvidenceArtifacts: evidenceArtifacts,
		DiffFiles:         diffFiles,
		HarnessCTO: &reviewcore.HarnessCTOSpec{
			SessionID:         req.SessionID,
			Revision:          req.Revision,
			BaseRevision:      grant.BaseRevision,
			AllowedFiles:      grant.Scope,
			TaskTitle:         taskTitle,
			TaskPrompt:        sess.Metadata.Prompt,
			TaskSummary:       taskTitle,
			DiffSummary:       diffSummary,
			DiffFiles:         diffFiles,
			QualityContract:   qualityContract,
			EvidenceArtifacts: evidenceArtifacts,
			FailureReport:     failureReport,
		},
	}
	res, err := launcher.Spawn(ctoCtx, spec)
	if err != nil {
		return harnessloop.CTOResult{}, err
	}
	defer func() {
		_ = launcher.Destroy(context.Background(), res.HandleID)
	}()

	return waitForReviewerTurnWithWatchdog(
		ctoCtx,
		store,
		launcher,
		reviewSessionID,
		res,
		req.WorktreePath,
		pol.VerificationProfile,
		harnessloop.WatchdogRoleCTO,
		pol.ActiveProcessNames,
		func(checkCtx context.Context) (harnessloop.CTOResult, bool, error) {
			if conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID); convErr == nil {
				if turn, turnErr := store.LatestConversationTurn(checkCtx, conv.ID); turnErr == nil && turn.State.Terminal() {
					if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
						return harnessloop.CTOResult{}, false, errors.Errorf("CTO arbitrator turn ended in state %s", turn.State)
					}
					convSnap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
					if loadErr != nil {
						return harnessloop.CTOResult{}, false, loadErr
					}
					var assistantText string
					for i := len(convSnap.Messages) - 1; i >= 0; i-- {
						if convSnap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(convSnap.Messages[i].Text) != "" {
							assistantText = convSnap.Messages[i].Text
							break
						}
					}
					parsed, parseErr := parseHarnessCTODecision(assistantText)
					if parseErr != nil {
						return harnessloop.CTOResult{}, false, parseErr
					}
					parsed.Provider = string(cand.harness)
					parsed.Model = cand.model
					return parsed, true, nil
				}
			}
			return harnessloop.CTOResult{}, false, nil
		},
	)
}

func parseHarnessCTODecision(text string) (harnessloop.CTOResult, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.CTOResult{}, errors.New("CTO arbitrator returned empty response")
	}
	type rawCTO struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
		Guidance string `json:"guidance"`
	}
	candidates := extractJSONBlocks(trimmed)
	for i := len(candidates) - 1; i >= 0; i-- {
		var parsed rawCTO
		if err := json.Unmarshal([]byte(candidates[i]), &parsed); err != nil {
			continue
		}
		dec := strings.ToUpper(strings.TrimSpace(parsed.Decision))
		if dec == harnessloop.CTODecisionRetryFix || dec == harnessloop.CTODecisionApprove || dec == harnessloop.CTODecisionEscalateOwner {
			return harnessloop.CTOResult{
				Decision: dec,
				Reason:   strings.TrimSpace(parsed.Reason),
				Guidance: strings.TrimSpace(parsed.Guidance),
			}, nil
		}
	}
	return harnessloop.CTOResult{}, errors.New("CTO arbitrator response did not contain a valid JSON decision")
}

func parseHarnessQAVerdict(text string) (harnessloop.QAResult, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.QAResult{}, errors.New("QA reviewer returned empty response")
	}
	type rawFinding struct {
		ACID              string   `json:"acId"`
		ID                string   `json:"id"`
		GuildID           string   `json:"guildId"`
		Severity          string   `json:"severity"`
		Tier              string   `json:"tier"`
		Scope             string   `json:"scope"`
		File              string   `json:"file"`
		Line              int      `json:"line"`
		Message           string   `json:"message"`
		Title             string   `json:"title"`
		Evidence          string   `json:"evidence"`
		Description       string   `json:"description"`
		Suggestion        string   `json:"suggestion"`
		AttackVector      string   `json:"attackVector"`
		PoCSteps          []string `json:"pocSteps"`
		EvidenceArtifacts []string `json:"evidenceArtifacts"`
	}
	type rawVerdict struct {
		Status   string       `json:"status"`
		Summary  string       `json:"summary"`
		Findings []rawFinding `json:"findings"`
	}
	candidates := extractJSONBlocks(trimmed)
	for i := len(candidates) - 1; i >= 0; i-- {
		var parsed rawVerdict
		if err := json.Unmarshal([]byte(candidates[i]), &parsed); err != nil {
			continue
		}
		status := strings.ToUpper(strings.TrimSpace(parsed.Status))
		summary := strings.TrimSpace(parsed.Summary)
		switch status {
		case sqlitestore.HarnessRoundStatusQABlocked:
			if summary == "" || len(parsed.Findings) != 0 {
				continue
			}
		case "QA_PASS", "QA_FAIL", "PASS", "FAIL":
		default:
			continue
		}
		findings := make([]sqlitestore.HarnessReviewFinding, 0, len(parsed.Findings))
		for _, f := range parsed.Findings {
			id := cmp.Or(strings.TrimSpace(f.ACID), strings.TrimSpace(f.ID))
			acID := cmp.Or(strings.TrimSpace(f.ACID), id)
			findings = append(findings, sqlitestore.HarnessReviewFinding{
				ID:                id,
				ACID:              acID,
				GuildID:           strings.TrimSpace(f.GuildID),
				Severity:          strings.TrimSpace(f.Severity),
				Tier:              strings.TrimSpace(f.Tier),
				File:              cmp.Or(strings.TrimSpace(f.Scope), strings.TrimSpace(f.File)),
				Line:              f.Line,
				Title:             cmp.Or(strings.TrimSpace(f.Message), strings.TrimSpace(f.Title)),
				Description:       cmp.Or(strings.TrimSpace(f.Evidence), strings.TrimSpace(f.Description)),
				Suggestion:        strings.TrimSpace(f.Suggestion),
				AttackVector:      strings.TrimSpace(f.AttackVector),
				PoCSteps:          f.PoCSteps,
				EvidenceArtifacts: f.EvidenceArtifacts,
			})
		}
		return harnessloop.QAResult{
			Status:   status,
			Summary:  summary,
			Findings: findings,
		}, nil
	}
	return harnessloop.QAResult{}, errors.New("QA reviewer response did not contain a valid JSON verdict")
}

func extractJSONBlocks(text string) []string {
	var out []string
	// Extract fenced ```json ... ``` or ``` ... ``` blocks first.
	rest := text
	for {
		idx := strings.Index(rest, "```")
		if idx < 0 {
			break
		}
		after := rest[idx+3:]
		if nl := strings.IndexByte(after, '\n'); nl >= 0 {
			after = after[nl+1:]
		}
		end := strings.Index(after, "```")
		if end < 0 {
			break
		}
		block := strings.TrimSpace(after[:end])
		if strings.HasPrefix(block, "{") {
			out = append(out, block)
		}
		rest = after[end+3:]
	}
	if first, last := strings.IndexByte(text, '{'), strings.LastIndexByte(text, '}'); first >= 0 && last > first {
		out = append(out, text[first:last+1])
	}
	return out
}

func submitHarnessQAVerdictHTTP(ctx context.Context, daemonURL, token string, sid domain.SessionID, runID, qaRoundID, revision string, verdict harnessloop.QAResult) error {
	type findingBody struct {
		ACID              string   `json:"acId"`
		ID                string   `json:"id,omitempty"`
		GuildID           string   `json:"guildId,omitempty"`
		Severity          string   `json:"severity,omitempty"`
		Tier              string   `json:"tier,omitempty"`
		Scope             string   `json:"scope"`
		Line              int      `json:"line,omitempty"`
		Message           string   `json:"message,omitempty"`
		Evidence          string   `json:"evidence"`
		Suggestion        string   `json:"suggestion,omitempty"`
		AttackVector      string   `json:"attackVector,omitempty"`
		PoCSteps          []string `json:"pocSteps,omitempty"`
		EvidenceArtifacts []string `json:"evidenceArtifacts,omitempty"`
	}
	findings := make([]findingBody, 0, len(verdict.Findings))
	for _, f := range verdict.Findings {
		findings = append(findings, findingBody{
			ACID:              cmp.Or(f.ACID, f.ID),
			ID:                f.ID,
			GuildID:           f.GuildID,
			Severity:          f.Severity,
			Tier:              f.Tier,
			Scope:             f.File,
			Line:              f.Line,
			Message:           f.Title,
			Evidence:          f.Description,
			Suggestion:        f.Suggestion,
			AttackVector:      f.AttackVector,
			PoCSteps:          f.PoCSteps,
			EvidenceArtifacts: f.EvidenceArtifacts,
		})
	}
	body := map[string]any{
		"runId":            runID,
		"expectedRevision": revision,
		"status":           verdict.Status,
		"summary":          verdict.Summary,
		"findings":         findings,
	}
	if strings.TrimSpace(qaRoundID) != "" {
		body["qaRoundId"] = strings.TrimSpace(qaRoundID)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	url := strings.TrimRight(daemonURL, "/") + "/api/v1/sessions/" + string(sid) + "/harness-review/qa-submit"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+token)

	resp, err := (&http.Client{Timeout: 6 * time.Minute}).Do(httpReq)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return errors.Errorf("qa-submit returned %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func startHarnessStaleWatcher(ctx context.Context, store *sqlite.Store, log *slog.Logger) {
	if store == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()
		pendingRevs := make(map[domain.SessionID]string)

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runHarnessStaleWatcherTick(ctx, store, log, pendingRevs)
			}
		}
	}()
}

func runHarnessStaleWatcherTick(ctx context.Context, store *sqlite.Store, log *slog.Logger, pendingRevs map[domain.SessionID]string) {
	grants, err := store.ListHarnessGrants(ctx)
	if err != nil {
		return
	}
	for _, g := range grants {
		snap, snapErr := store.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if snapErr != nil {
			continue
		}
		if snap.State.ActiveRunID != "" || snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass || snap.State.CurrentRevision == "" {
			delete(pendingRevs, g.SessionID)
			continue
		}
		latestQARoundID := latestFinishedQARoundID(snap.Rounds)
		sess, found, sessErr := store.GetSession(ctx, g.SessionID)
		if sessErr != nil || !found || strings.TrimSpace(sess.Metadata.WorkspacePath) == "" {
			continue
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, sess.Metadata.WorkspacePath, effectiveStudioIgnoreGlobs(pol))
		if revErr != nil {
			continue
		}
		if rev == snap.State.CurrentRevision {
			delete(pendingRevs, g.SessionID)
			continue
		}
		ownedBySibling, ownErr := store.IsWorktreeOwnedBySibling(ctx, sess.Metadata.WorkspacePath, g.SessionID, rev)
		if ownErr != nil || ownedBySibling {
			delete(pendingRevs, g.SessionID)
			continue
		}
		if prev, ok := pendingRevs[g.SessionID]; !ok || prev != rev {
			pendingRevs[g.SessionID] = rev
			continue
		}
		delete(pendingRevs, g.SessionID)
		if _, markErr := store.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         g.SessionID,
			ExpectedQARoundID: latestQARoundID,
			ExpectedRevision:  snap.State.CurrentRevision,
			CurrentRevision:   rev,
			Reason:            "worktree modified after QA_PASS",
		}); markErr != nil && !stderrors.Is(markErr, sqlitestore.ErrHarnessStaleRun) && log != nil {
			log.Warn("mark stale after QA_PASS failed", "sessionId", g.SessionID, "err", markErr)
		}
	}
}

func latestFinishedQARoundID(rounds []sqlitestore.HarnessReviewRound) string {
	var bestID string
	var bestFinishedAt time.Time
	for _, r := range rounds {
		if r.FinishedAt == nil {
			continue
		}
		if !strings.EqualFold(r.Stage, sqlitestore.HarnessStageQA) && !strings.EqualFold(r.Stage, sqlitestore.HarnessStageReview) {
			continue
		}
		if bestID == "" || !r.FinishedAt.Before(bestFinishedAt) {
			bestID = r.ID
			bestFinishedAt = *r.FinishedAt
		}
	}
	return bestID
}

func buildHarnessCleanupReviewerFn(store *sqlite.Store, dataDir string, launcher reviewcore.Launcher) func(ctx context.Context, req harnessloop.QARequest) error {
	return func(ctx context.Context, req harnessloop.QARequest) error {
		if store == nil {
			return nil
		}
		snap, err := store.GetHarnessReviewSnapshot(ctx, req.SessionID)
		if err != nil {
			return err
		}
		state := snap.State
		if req.RunID != "" && state.ActiveRunID != "" && state.ActiveRunID != req.RunID {
			return nil
		}
		cleanupCtx := ctx
		if _, hasDeadline := ctx.Deadline(); !hasDeadline {
			var cancel context.CancelFunc
			cleanupCtx, cancel = context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
		}
		if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
			if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
				_ = harnessloop.KillProcessTree(state.ActivePID)
			}
		}
		handles := make([]string, 0, 2)
		if h := strings.TrimSpace(state.ActiveReviewerHandle); h != "" {
			handles = append(handles, h)
		}
		if revSessID := strings.TrimSpace(state.ActiveReviewSessionID); revSessID != "" {
			chatHandle := "review-chat:" + revSessID
			if len(handles) == 0 || handles[0] != chatHandle {
				handles = append(handles, chatHandle)
			}
		}
		if launcher != nil {
			for _, h := range handles {
				_ = launcher.Destroy(cleanupCtx, h)
			}
		}
		ticker := time.NewTicker(25 * time.Millisecond)
		defer ticker.Stop()
		for {
			stillAlive := false
			if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
				if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
					stillAlive = true
				}
			}
			if !stillAlive && launcher != nil {
				for _, h := range handles {
					alive, aliveErr := launcher.Alive(cleanupCtx, h, state.ActiveLaunchID)
					if aliveErr != nil || alive {
						stillAlive = true
						break
					}
				}
			}
			if !stillAlive && dataDir != "" {
				for _, h := range handles {
					if reviewID, isChat := strings.CutPrefix(h, "review-chat:"); isChat && strings.TrimSpace(reviewID) != "" {
						if _, hostAlive := persistenthost.HostPID(dataDir, "review-"+strings.TrimSpace(reviewID)); hostAlive {
							stillAlive = true
							break
						}
					}
				}
			}
			if !stillAlive {
				return nil
			}
			select {
			case <-cleanupCtx.Done():
				return errors.Errorf("timed out waiting for QA reviewer to stop: %w", cleanupCtx.Err())
			case <-ticker.C:
			}
		}
	}
}

func buildHarnessConfirmRunStoppedFn(dataDir string, launcher reviewcore.Launcher, runtimeAdapter runtimeselect.Runtime, chatSvc *chatsvc.Service, sessionSvc controllers.SessionService) func(ctx context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
	return func(ctx context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
		if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
			if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
				_ = harnessloop.KillProcessTree(state.ActivePID)
				if harnessloop.IsProcessAlive(state.ActivePID) {
					return false, fmt.Sprintf("process pid %d is still alive", state.ActivePID)
				}
			}
		}
		confirmLauncherHandleStopped := func(handleID, launchID, label string) (bool, string) {
			handleID = strings.TrimSpace(handleID)
			launchID = strings.TrimSpace(launchID)
			if handleID == "" {
				return true, ""
			}
			if launcher == nil {
				return false, fmt.Sprintf("QA reviewer launcher unavailable to confirm %s %s stopped", label, handleID)
			}
			alive, err := launcher.Alive(ctx, handleID, launchID)
			if err != nil {
				return false, fmt.Sprintf("unable to verify %s %s (launch %s): %v", label, handleID, launchID, err)
			}
			if alive {
				_ = launcher.Destroy(ctx, handleID)
				stillAlive, reErr := launcher.Alive(ctx, handleID, launchID)
				if reErr != nil {
					return false, fmt.Sprintf("unable to re-verify %s %s (launch %s): %v", label, handleID, launchID, reErr)
				}
				if stillAlive {
					return false, fmt.Sprintf("%s %s (launch %s) is still active", label, handleID, launchID)
				}
			}
			if reviewID, isChat := strings.CutPrefix(handleID, "review-chat:"); isChat && strings.TrimSpace(reviewID) != "" {
				if dataDir != "" {
					if pid, hostAlive := persistenthost.HostPID(dataDir, "review-"+strings.TrimSpace(reviewID)); hostAlive {
						return false, fmt.Sprintf("%s %s (persistent host pid %d) is still alive", label, handleID, pid)
					}
				} else if chatSvc == nil {
					if _, isRealLauncher := launcher.(reviewcore.ReadOnlyChecker); isRealLauncher {
						return false, fmt.Sprintf("chat controller and dataDir unavailable to confirm %s %s stopped", label, handleID)
					}
				}
			}
			return true, ""
		}
		if strings.TrimSpace(state.ActiveReviewerHandle) != "" {
			if ok, reason := confirmLauncherHandleStopped(state.ActiveReviewerHandle, state.ActiveLaunchID, "QA reviewer handle"); !ok {
				return false, reason
			}
		}
		if strings.TrimSpace(state.ActiveReviewSessionID) != "" {
			chatHandle := "review-chat:" + strings.TrimSpace(state.ActiveReviewSessionID)
			if chatHandle != strings.TrimSpace(state.ActiveReviewerHandle) {
				if ok, reason := confirmLauncherHandleStopped(chatHandle, state.ActiveLaunchID, "QA review chat handle"); !ok {
					return false, reason
				}
			}
		}
		switch strings.ToUpper(strings.TrimSpace(state.ActiveStage)) {
		case sqlitestore.HarnessStageLint, "LINT_TEST", "ANTIMOCK", "INTEGRATED_UAT", harnessloop.StudioDAGNodeStatusQuarantined:
			return true, ""
		case sqlitestore.HarnessStageQA, "QA_REVIEW", sqlitestore.HarnessStageReview,
			sqlitestore.HarnessStageSpecQA,
			sqlitestore.HarnessStageRedTeam, "BLACKBOX_REDTEAM",
			sqlitestore.HarnessStageCTO, "CTO_RUNNING":
			if launcher == nil {
				return false, "QA reviewer launcher unavailable to confirm QA handle stopped"
			}
			if strings.TrimSpace(state.ActiveReviewerHandle) == "" && strings.TrimSpace(state.ActiveReviewSessionID) == "" {
				legacyChatHandle := "review-chat:harness-qa-" + string(state.SessionID)
				if ok, reason := confirmLauncherHandleStopped(legacyChatHandle, state.ActiveLaunchID, "QA review chat handle"); !ok {
					return false, reason
				}
			}
			if runtimeAdapter != nil {
				paneHandle := ports.RuntimeHandle{ID: "review-" + string(state.SessionID)}
				paneAlive, paneErr := runtimeAdapter.IsChildAlive(ctx, paneHandle)
				if paneErr != nil {
					return false, fmt.Sprintf("unable to verify QA terminal handle %s: %v", paneHandle.ID, paneErr)
				}
				if paneAlive {
					_ = runtimeAdapter.Destroy(ctx, paneHandle)
					if stillAlive, reErr := runtimeAdapter.IsChildAlive(ctx, paneHandle); reErr != nil || stillAlive {
						return false, fmt.Sprintf("QA terminal handle %s still active", paneHandle.ID)
					}
				}
			}
			return true, ""
		case sqlitestore.HarnessStageInit, "INITIAL_EXEC", sqlitestore.HarnessStageFix, "EXECUTOR_FIX":
			if chatSvc != nil {
				owner := domain.SessionConversationOwner(state.SessionID)
				if chatSvc.HasLiveControllerForOwner(owner) {
					_ = chatSvc.StopForOwner(ctx, owner)
					if chatSvc.HasLiveControllerForOwner(owner) {
						return false, "Executor chat controller still active"
					}
				}
			}
			if dataDir != "" {
				if pid, hostAlive := persistenthost.HostPID(dataDir, string(state.SessionID)); hostAlive {
					return false, fmt.Sprintf("Executor persistent chat host %s (pid %d) is still alive", state.SessionID, pid)
				}
			} else if chatSvc == nil && runtimeAdapter == nil && sessionSvc == nil {
				return false, "Executor chat service and dataDir unavailable to confirm stopped"
			}
			if runtimeAdapter != nil {
				execHandle := ports.RuntimeHandle{ID: string(state.SessionID)}
				alive, err := runtimeAdapter.IsChildAlive(ctx, execHandle)
				if err != nil {
					return false, fmt.Sprintf("unable to verify Executor runtime handle %s: %v", execHandle.ID, err)
				}
				if alive {
					_ = runtimeAdapter.Destroy(ctx, execHandle)
					if stillAlive, reErr := runtimeAdapter.IsChildAlive(ctx, execHandle); reErr != nil || stillAlive {
						return false, fmt.Sprintf("Executor runtime handle %s still active", execHandle.ID)
					}
				}
			}
			if sessionSvc != nil {
				if sess, err := sessionSvc.Get(ctx, state.SessionID); err == nil && sess.Activity.State == domain.ActivityActive {
					return false, "Executor session activity is still active"
				}
			}
			return true, ""
		default:
			return false, fmt.Sprintf("unknown active stage %q cannot be confirmed stopped", state.ActiveStage)
		}
	}
}
