package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

// ErrExecutorStalled is returned when a turn produces no chat/activity progress
// and has no active child/test/engine process for StallAfter.
var ErrExecutorStalled = errors.New("executor stalled: no chat activity or active child process")

// ErrTurnNeedsInput is returned within <=1s when a headless turn or zero-touch worker
// enters NeedsInput() or blocks on a pending interactive prompt/elicitation.
var ErrTurnNeedsInput = errors.New("turn blocked waiting for interactive input")

const (
	VerificationProfileGeneric       = "generic"
	VerificationProfileWeb           = "web"
	VerificationProfileGoDaemon      = "go-daemon"
	VerificationProfileUnity3DStudio = "unity-3d-studio"

	WatchdogRoleExecutor   = "EXECUTOR"
	WatchdogRoleSpecQA     = "SPEC_QA"
	WatchdogRoleQA         = "QA_VERIFIER"
	WatchdogRoleRedTeam    = "RED_TEAM"
	WatchdogRoleCTO        = "CTO"
	WatchdogRoleRealAppUAT = "REAL_APP_UAT"

	maxInteractiveCheckInterval = 500 * time.Millisecond
)

// DefaultUnity3DStudioActiveProcessNames returns the 3D Studio engine/compiler/tooling executables
// probed by the Windows liveness watchdog.
func DefaultUnity3DStudioActiveProcessNames() []string {
	return []string{
		"Unity.exe",
		"blender.exe",
		"dotnet.exe",
		"msbuild.exe",
		"uv.exe",
		"psql.exe",
	}
}

// DefaultActiveProcessNames returns all built-in runtime, compiler, and 3D Studio process names
// probed on Windows when checking worktree child-process liveness.
func DefaultActiveProcessNames() []string {
	base := []string{
		"node.exe",
		"cargo.exe",
		"go.exe",
		"python.exe",
		"workerd.exe",
		"rustc.exe",
	}
	return append(base, DefaultUnity3DStudioActiveProcessNames()...)
}

// NormalizeActiveProcessNames merges built-in active process names with project-configured
// active_process_names, sanitizing against WMI/PowerShell injection and deduplicating case-insensitively.
func NormalizeActiveProcessNames(extraProcessNames []string) []string {
	combined := append(DefaultActiveProcessNames(), extraProcessNames...)
	seen := make(map[string]struct{}, len(combined))
	out := make([]string, 0, len(combined))
	for _, raw := range combined {
		cleaned := sanitizeProcessExecutableName(raw)
		if cleaned == "" {
			continue
		}
		if runtime.GOOS == "windows" && !strings.Contains(cleaned, ".") {
			cleaned += ".exe"
		}
		key := strings.ToLower(cleaned)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, cleaned)
	}
	return out
}

func sanitizeProcessExecutableName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = filepath.Base(strings.ReplaceAll(s, "\\", "/"))
	if s == "" || s == "." || s == "/" {
		return ""
	}
	for _, r := range s {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if !isAlphaNum && r != '.' && r != '-' && r != '_' {
			return ""
		}
	}
	return s
}

// BuildWindowsActiveProcessFilter constructs the Win32_Process WMI/CIM Name=... OR clause
// covering DefaultActiveProcessNames() plus any valid extraProcessNames.
func BuildWindowsActiveProcessFilter(extraProcessNames []string) string {
	names := NormalizeActiveProcessNames(extraProcessNames)
	clauses := make([]string, 0, len(names))
	for _, name := range names {
		escaped := strings.ReplaceAll(name, "'", "''")
		clauses = append(clauses, fmt.Sprintf("Name='%s'", escaped))
	}
	return strings.Join(clauses, " OR ")
}

// ProfileStageTimeout returns the profile-aware hard wall-time ceiling for QA, Red-Team,
// Real-App UAT, SpecQA, CTO, and Executor turns.
// Under "unity-3d-studio": QA = 12m, Red-Team = 15m, Real-App UAT = 20m, CTO = 12m.
func ProfileStageTimeout(verificationProfile, roleOrStage string) time.Duration {
	isUnityStudio := strings.EqualFold(strings.TrimSpace(verificationProfile), VerificationProfileUnity3DStudio)
	switch strings.ToUpper(strings.TrimSpace(roleOrStage)) {
	case "QA", "QA_VERIFIER", "REVIEW", "SPEC_QA", "QUALITY_CONTRACT":
		if isUnityStudio {
			return 12 * time.Minute
		}
		return 6 * time.Minute
	case "RED_TEAM", "REDTEAM", "BLACKBOX_REDTEAM":
		if isUnityStudio {
			return 15 * time.Minute
		}
		return 10 * time.Minute
	case "REAL_APP", "REAL_APP_UAT", "INTEGRATED_UAT", "UAT":
		if isUnityStudio {
			return 20 * time.Minute
		}
		return 10 * time.Minute
	case "CTO", "CTO_ARBITRATION", "CTO_RUNNING":
		if isUnityStudio {
			return 12 * time.Minute
		}
		return 6 * time.Minute
	default:
		return 90 * time.Minute
	}
}

// LivenessConfig tunes the low-overhead liveness watchdog used while waiting on
// long-running Executor, QA, Red-Team, CTO, and Real-App UAT turns.
type LivenessConfig struct {
	CheckInterval      time.Duration
	ProbeInterval      time.Duration
	WarnAfter          time.Duration
	StallAfter         time.Duration
	MaxWallTime        time.Duration
	RoleLabel          string
	ActiveProcessNames []string
	CheckInteractive   func(context.Context) (needsInput bool, detail string)
	NowFn              func() time.Time
}

// DefaultLivenessConfig returns the standard production Executor watchdog thresholds:
// 500ms check interval (<1s NeedsInput detection), 120s liveness ping, 5m quiet warning,
// 10m confirmed stall, 90m hard ceiling.
func DefaultLivenessConfig() LivenessConfig {
	return LivenessConfig{
		CheckInterval:      500 * time.Millisecond,
		ProbeInterval:      120 * time.Second,
		WarnAfter:          5 * time.Minute,
		StallAfter:         10 * time.Minute,
		MaxWallTime:        90 * time.Minute,
		RoleLabel:          "executor",
		ActiveProcessNames: DefaultActiveProcessNames(),
	}
}

// ProfileWatchdogConfig returns a profile-aware LivenessConfig for Executor, QA, SpecQA,
// Red-Team, CTO, or Real-App UAT turns.
func ProfileWatchdogConfig(verificationProfile, roleOrStage string) LivenessConfig {
	maxWall := ProfileStageTimeout(verificationProfile, roleOrStage)
	normRole := strings.ToUpper(strings.TrimSpace(roleOrStage))
	switch normRole {
	case "QA", "QA_VERIFIER", "REVIEW", "SPEC_QA", "QUALITY_CONTRACT",
		"RED_TEAM", "REDTEAM", "BLACKBOX_REDTEAM",
		"CTO", "CTO_ARBITRATION", "CTO_RUNNING",
		"REAL_APP", "REAL_APP_UAT", "INTEGRATED_UAT", "UAT":
		warnAfter := maxWall / 2
		if warnAfter < time.Minute {
			warnAfter = time.Minute
		}
		return LivenessConfig{
			CheckInterval:      250 * time.Millisecond,
			ProbeInterval:      30 * time.Second,
			WarnAfter:          warnAfter,
			StallAfter:         maxWall,
			MaxWallTime:        maxWall,
			RoleLabel:          strings.ToLower(normRole),
			ActiveProcessNames: DefaultActiveProcessNames(),
		}
	default:
		cfg := DefaultLivenessConfig()
		if strings.EqualFold(strings.TrimSpace(verificationProfile), VerificationProfileUnity3DStudio) {
			cfg.WarnAfter = 6 * time.Minute
			cfg.StallAfter = 15 * time.Minute
		}
		cfg.MaxWallTime = maxWall
		return cfg
	}
}

func (c LivenessConfig) withDefaults() LivenessConfig {
	d := DefaultLivenessConfig()
	if c.CheckInterval <= 0 {
		c.CheckInterval = d.CheckInterval
	}
	if c.ProbeInterval <= 0 {
		c.ProbeInterval = d.ProbeInterval
	}
	if c.WarnAfter <= 0 {
		c.WarnAfter = d.WarnAfter
	}
	if c.StallAfter <= 0 {
		c.StallAfter = d.StallAfter
	}
	if c.MaxWallTime <= 0 {
		c.MaxWallTime = d.MaxWallTime
	}
	if strings.TrimSpace(c.RoleLabel) == "" {
		c.RoleLabel = d.RoleLabel
	}
	if c.NowFn == nil {
		c.NowFn = time.Now
	}
	return c
}

// LivenessProbeResult reports local, zero-token progress signals for an active turn.
type LivenessProbeResult struct {
	ProgressToken    string
	ActiveChild      bool
	NeedsInput       bool
	NeedsInputDetail string
}

func formatNeedsInputErr(roleLabel, detail string) error {
	trimmed := strings.TrimSpace(detail)
	label := strings.TrimSpace(roleLabel)
	if label == "" {
		label = "turn"
	}
	if trimmed != "" {
		return fmt.Errorf("%s %w: %s", label, ErrTurnNeedsInput, trimmed)
	}
	return fmt.Errorf("%s %w", label, ErrTurnNeedsInput)
}

// WaitWithLivenessWatchdog waits for checkDone to report completion while running
// sub-second interactive/NeedsInput detection (within <=1s) and a lightweight liveness
// ping every ProbeInterval. If the turn produces new chat progress or has an active
// child/test/engine process, the quiet timer resets; if neither is observed for StallAfter,
// it returns ErrExecutorStalled early instead of hanging until MaxWallTime.
func WaitWithLivenessWatchdog(
	ctx context.Context,
	cfg LivenessConfig,
	checkDone func(context.Context) (done bool, doneErr error),
	probeLiveness func(context.Context) LivenessProbeResult,
	onWarn func(quietFor time.Duration),
) error {
	cfg = cfg.withDefaults()
	waitCtx, cancel := context.WithTimeout(ctx, cfg.MaxWallTime)
	defer cancel()

	if checkDone != nil {
		if done, doneErr := checkDone(waitCtx); done {
			return doneErr
		}
	}
	if cfg.CheckInteractive != nil {
		if needsInput, detail := cfg.CheckInteractive(waitCtx); needsInput {
			return formatNeedsInputErr(cfg.RoleLabel, detail)
		}
	}

	now := cfg.NowFn()
	lastActiveAt := now
	var lastToken string
	if probeLiveness != nil {
		initProbe := probeLiveness(waitCtx)
		if initProbe.NeedsInput {
			return formatNeedsInputErr(cfg.RoleLabel, initProbe.NeedsInputDetail)
		}
		lastToken = initProbe.ProgressToken
	}
	warned := false

	effectiveCheckInterval := cfg.CheckInterval
	if cfg.CheckInteractive != nil && effectiveCheckInterval > maxInteractiveCheckInterval {
		effectiveCheckInterval = maxInteractiveCheckInterval
	}
	checkTicker := time.NewTicker(effectiveCheckInterval)
	defer checkTicker.Stop()
	probeTicker := time.NewTicker(cfg.ProbeInterval)
	defer probeTicker.Stop()

	for {
		select {
		case <-waitCtx.Done():
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("%s turn still running after %s: %w", cfg.RoleLabel, cfg.MaxWallTime, context.DeadlineExceeded)
		case <-checkTicker.C:
			if checkDone != nil {
				if done, doneErr := checkDone(waitCtx); done {
					return doneErr
				}
			}
			if cfg.CheckInteractive != nil {
				if needsInput, detail := cfg.CheckInteractive(waitCtx); needsInput {
					return formatNeedsInputErr(cfg.RoleLabel, detail)
				}
			}
		case <-probeTicker.C:
			if probeLiveness == nil {
				continue
			}
			res := probeLiveness(waitCtx)
			if res.NeedsInput {
				return formatNeedsInputErr(cfg.RoleLabel, res.NeedsInputDetail)
			}
			curNow := cfg.NowFn()
			progressed := (res.ProgressToken != "" && res.ProgressToken != lastToken) || res.ActiveChild
			if res.ProgressToken != "" {
				lastToken = res.ProgressToken
			}
			if progressed {
				lastActiveAt = curNow
				warned = false
				continue
			}
			quiet := curNow.Sub(lastActiveAt)
			if quiet >= cfg.StallAfter {
				return fmt.Errorf("%w (role=%s, quiet for %s)", ErrExecutorStalled, cfg.RoleLabel, quiet.Round(time.Second))
			}
			if quiet >= cfg.WarnAfter && !warned {
				warned = true
				if onWarn != nil {
					onWarn(quiet)
				}
			}
		}
	}
}

// RunWithRoleWatchdog wraps a synchronous QA, SpecQA, Red-Team, CTO, or Real-App UAT turn function
// inside WaitWithLivenessWatchdog, cancelling turnCtx immediately on interactive prompt (<1s),
// liveness stall, or profile-aware MaxWallTime timeout.
func RunWithRoleWatchdog[T any](
	ctx context.Context,
	cfg LivenessConfig,
	fn func(turnCtx context.Context) (T, error),
	probeLiveness func(context.Context) LivenessProbeResult,
	onWarn func(quietFor time.Duration),
) (T, error) {
	var zero T
	if fn == nil {
		return zero, errors.New("watchdog target function is required")
	}
	turnCtx, cancelTurn := context.WithCancel(ctx)
	defer cancelTurn()

	watchCtx, cancelWatch := context.WithCancel(ctx)
	defer cancelWatch()

	type outcome struct {
		val T
		err error
	}
	doneCh := make(chan outcome, 1)
	var fnDone atomic.Bool
	go func() {
		v, err := fn(turnCtx)
		doneCh <- outcome{val: v, err: err}
		fnDone.Store(true)
		cancelWatch()
	}()

	var got outcome
	var drained bool
	watchErr := WaitWithLivenessWatchdog(
		watchCtx,
		cfg,
		func(context.Context) (bool, error) {
			if drained {
				return true, got.err
			}
			select {
			case got = <-doneCh:
				drained = true
				return true, got.err
			default:
				return false, nil
			}
		},
		probeLiveness,
		onWarn,
	)
	if !drained && fnDone.Load() && ctx.Err() == nil && !errors.Is(watchErr, ErrTurnNeedsInput) && !errors.Is(watchErr, ErrExecutorStalled) && !errors.Is(watchErr, context.DeadlineExceeded) {
		got = <-doneCh
		return got.val, got.err
	}
	if !drained {
		cancelTurn()
		select {
		case got = <-doneCh:
			drained = true
		case <-time.After(100 * time.Millisecond):
		}
	}
	if watchErr != nil {
		return zero, watchErr
	}
	return got.val, nil
}

// HasActiveWorktreeProcess checks whether a common build/test/runtime/3D-engine child process
// is currently running against worktreePath.
func HasActiveWorktreeProcess(ctx context.Context, worktreePath string) bool {
	return HasActiveWorktreeProcessWithNames(ctx, worktreePath, nil)
}

// HasActiveWorktreeProcessWithNames checks whether any built-in or extra configured executable
// (including Unity.exe, blender.exe, dotnet.exe, msbuild.exe, uv.exe, psql.exe) is actively
// running against worktreePath.
func HasActiveWorktreeProcessWithNames(ctx context.Context, worktreePath string, extraProcessNames []string) bool {
	wt := filepath.Clean(strings.TrimSpace(worktreePath))
	if wt == "" || wt == "." {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	if runtime.GOOS == "windows" {
		escaped := strings.ReplaceAll(strings.ToLower(wt), "'", "''")
		base := strings.ReplaceAll(strings.ToLower(filepath.Base(wt)), "'", "''")
		filter := BuildWindowsActiveProcessFilter(extraProcessNames)
		script := fmt.Sprintf(`$wt='%s'; $base='%s'; $p = Get-CimInstance Win32_Process -Filter "%s" -ErrorAction SilentlyContinue | Where-Object { $cl = ($_.CommandLine + '').ToLower(); $cl.Contains($wt) -or ($base -ne '' -and $cl.Contains($base)) } | Select-Object -First 1; if ($p) { 'ALIVE' }`, escaped, base, filter)
		out, err := exec.CommandContext(probeCtx, "powershell", "-NoProfile", "-NonInteractive", "-Command", script).Output()
		return err == nil && strings.Contains(string(out), "ALIVE")
	}

	out, err := exec.CommandContext(probeCtx, "pgrep", "-f", wt).Output()
	return err == nil && strings.TrimSpace(string(out)) != ""
}
