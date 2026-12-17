package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// ErrExecutorStalled is returned when an Executor turn produces no chat/activity
// progress and has no active child/test process for StallAfter.
var ErrExecutorStalled = errors.New("executor stalled: no chat activity or active child process")

// LivenessConfig tunes the low-overhead liveness watchdog used while waiting on
// long-running Executor turns.
type LivenessConfig struct {
	CheckInterval time.Duration
	ProbeInterval time.Duration
	WarnAfter     time.Duration
	StallAfter    time.Duration
	MaxWallTime   time.Duration
	NowFn         func() time.Time
}

// DefaultLivenessConfig returns the standard production watchdog thresholds:
// 120s liveness ping, 5m quiet warning, 10m confirmed stall, 90m hard ceiling.
func DefaultLivenessConfig() LivenessConfig {
	return LivenessConfig{
		CheckInterval: 500 * time.Millisecond,
		ProbeInterval: 120 * time.Second,
		WarnAfter:     5 * time.Minute,
		StallAfter:    10 * time.Minute,
		MaxWallTime:   90 * time.Minute,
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
	if c.NowFn == nil {
		c.NowFn = time.Now
	}
	return c
}

// LivenessProbeResult reports local, zero-token progress signals for an active turn.
type LivenessProbeResult struct {
	ProgressToken string
	ActiveChild   bool
}

// WaitWithLivenessWatchdog waits for checkDone to report completion while running
// a lightweight liveness ping every ProbeInterval. If the turn produces new chat
// progress or has an active child/test process, the quiet timer resets; if neither
// is observed for StallAfter, it returns ErrExecutorStalled early instead of hanging
// until MaxWallTime.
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

	now := cfg.NowFn()
	lastActiveAt := now
	var lastToken string
	if probeLiveness != nil {
		initProbe := probeLiveness(waitCtx)
		lastToken = initProbe.ProgressToken
	}
	warned := false

	checkTicker := time.NewTicker(cfg.CheckInterval)
	defer checkTicker.Stop()
	probeTicker := time.NewTicker(cfg.ProbeInterval)
	defer probeTicker.Stop()

	for {
		select {
		case <-waitCtx.Done():
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("executor turn still running after %s: %w", cfg.MaxWallTime, context.DeadlineExceeded)
		case <-checkTicker.C:
			if checkDone != nil {
				if done, doneErr := checkDone(waitCtx); done {
					return doneErr
				}
			}
		case <-probeTicker.C:
			if probeLiveness == nil {
				continue
			}
			res := probeLiveness(waitCtx)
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
				return fmt.Errorf("%w (quiet for %s)", ErrExecutorStalled, quiet.Round(time.Second))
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

// HasActiveWorktreeProcess checks whether a common build/test/runtime child process
// is currently running against worktreePath. Invoked only when chat progress is quiet
// on the 120s watchdog tick, keeping steady-state overhead near zero.
func HasActiveWorktreeProcess(ctx context.Context, worktreePath string) bool {
	wt := filepath.Clean(strings.TrimSpace(worktreePath))
	if wt == "" || wt == "." {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	if runtime.GOOS == "windows" {
		escaped := strings.ReplaceAll(strings.ToLower(wt), "'", "''")
		base := strings.ReplaceAll(strings.ToLower(filepath.Base(wt)), "'", "''")
		script := fmt.Sprintf(`$wt='%s'; $base='%s'; $p = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='cargo.exe' OR Name='go.exe' OR Name='python.exe' OR Name='workerd.exe' OR Name='rustc.exe'" -ErrorAction SilentlyContinue | Where-Object { $cl = ($_.CommandLine + '').ToLower(); $cl.Contains($wt) -or ($base -ne '' -and $cl.Contains($base)) } | Select-Object -First 1; if ($p) { 'ALIVE' }`, escaped, base)
		out, err := exec.CommandContext(probeCtx, "powershell", "-NoProfile", "-NonInteractive", "-Command", script).Output()
		return err == nil && strings.Contains(string(out), "ALIVE")
	}

	out, err := exec.CommandContext(probeCtx, "pgrep", "-f", wt).Output()
	return err == nil && strings.TrimSpace(string(out)) != ""
}
