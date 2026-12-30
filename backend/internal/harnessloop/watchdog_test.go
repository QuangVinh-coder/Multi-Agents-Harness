package harnessloop

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestWaitWithLivenessWatchdog(t *testing.T) {
	t.Run("resets_quiet_clock_while_progress_token_or_child_is_alive_then_completes", func(t *testing.T) {
		var probes atomic.Int32
		var warns atomic.Int32

		cfg := LivenessConfig{
			CheckInterval: 5 * time.Millisecond,
			ProbeInterval: 15 * time.Millisecond,
			WarnAfter:     35 * time.Millisecond,
			StallAfter:    70 * time.Millisecond,
			MaxWallTime:   2 * time.Second,
		}
		err := WaitWithLivenessWatchdog(
			context.Background(),
			cfg,
			func(ctx context.Context) (bool, error) {
				return probes.Load() >= 6, nil
			},
			func(ctx context.Context) LivenessProbeResult {
				n := probes.Add(1)
				if n <= 3 {
					// Chat token progresses
					return LivenessProbeResult{ProgressToken: string(rune('a' + n))}
				}
				// Chat goes quiet while child test runner stays alive
				return LivenessProbeResult{ProgressToken: "quiet", ActiveChild: true}
			},
			func(quietFor time.Duration) {
				warns.Add(1)
			},
		)
		require.NoError(t, err)
		require.Zero(t, warns.Load(), "active progress or child process must not trigger stall warning")
	})

	t.Run("warns_then_fails_with_ErrExecutorStalled_when_quiet_and_no_child", func(t *testing.T) {
		var warns atomic.Int32
		cfg := LivenessConfig{
			CheckInterval: 5 * time.Millisecond,
			ProbeInterval: 10 * time.Millisecond,
			WarnAfter:     25 * time.Millisecond,
			StallAfter:    60 * time.Millisecond,
			MaxWallTime:   2 * time.Second,
		}
		err := WaitWithLivenessWatchdog(
			context.Background(),
			cfg,
			func(ctx context.Context) (bool, error) {
				return false, nil
			},
			func(ctx context.Context) LivenessProbeResult {
				return LivenessProbeResult{ProgressToken: "stuck-same", ActiveChild: false}
			},
			func(quietFor time.Duration) {
				warns.Add(1)
			},
		)
		require.Error(t, err)
		require.True(t, errors.Is(err, ErrExecutorStalled))
		require.Equal(t, int32(1), warns.Load(), "should warn once at WarnAfter before stalling")
	})

	t.Run("detects_NeedsInput_interactive_prompt_within_1s_instead_of_10m_hang", func(t *testing.T) {
		var checks atomic.Int32
		cfg := LivenessConfig{
			// Even if CheckInterval is configured to 2s and StallAfter to 10m, interactive checks clamp to <=500ms.
			CheckInterval: 2 * time.Second,
			ProbeInterval: 120 * time.Second,
			WarnAfter:     5 * time.Minute,
			StallAfter:    10 * time.Minute,
			MaxWallTime:   90 * time.Minute,
			RoleLabel:     "qa_verifier",
			CheckInteractive: func(ctx context.Context) (bool, string) {
				if checks.Add(1) >= 2 {
					return true, "mcpServer/elicitation/request pending approval"
				}
				return false, ""
			},
		}

		start := time.Now()
		err := WaitWithLivenessWatchdog(
			context.Background(),
			cfg,
			func(ctx context.Context) (bool, error) { return false, nil },
			func(ctx context.Context) LivenessProbeResult {
				return LivenessProbeResult{ProgressToken: "running"}
			},
			nil,
		)
		elapsed := time.Since(start)
		require.ErrorIs(t, err, ErrTurnNeedsInput)
		require.Contains(t, err.Error(), "elicitation")
		require.Less(t, elapsed, time.Second, "NeedsInput must abort within <1s")
	})
}

func TestWatchdog_StudioActiveProcessesAndProfileTimeouts(t *testing.T) {
	filter := BuildWindowsActiveProcessFilter([]string{"CustomTool", "krita.exe", "bad;injection$(rm)"})
	for _, expected := range []string{
		"Name='Unity.exe'",
		"Name='blender.exe'",
		"Name='dotnet.exe'",
		"Name='msbuild.exe'",
		"Name='uv.exe'",
		"Name='psql.exe'",
		"Name='krita.exe'",
	} {
		require.Contains(t, filter, expected)
	}
	require.NotContains(t, filter, "injection")

	// Profile-aware timeouts for unity-3d-studio: QA 12m, Red-Team 15m, Real-App UAT 20m, CTO 12m.
	require.Equal(t, 12*time.Minute, ProfileStageTimeout(VerificationProfileUnity3DStudio, WatchdogRoleQA))
	require.Equal(t, 15*time.Minute, ProfileStageTimeout(VerificationProfileUnity3DStudio, WatchdogRoleRedTeam))
	require.Equal(t, 20*time.Minute, ProfileStageTimeout(VerificationProfileUnity3DStudio, WatchdogRoleRealAppUAT))
	require.Equal(t, 12*time.Minute, ProfileStageTimeout(VerificationProfileUnity3DStudio, WatchdogRoleCTO))

	// Generic profile defaults remain compact.
	require.Equal(t, 6*time.Minute, ProfileStageTimeout(VerificationProfileGeneric, WatchdogRoleQA))
	require.Equal(t, 10*time.Minute, ProfileStageTimeout(VerificationProfileGeneric, WatchdogRoleRedTeam))
	require.Equal(t, 10*time.Minute, ProfileStageTimeout(VerificationProfileGeneric, WatchdogRoleRealAppUAT))

	// RunWithRoleWatchdog wraps synchronous QA/RedTeam/CTO calls and aborts on interactive prompt <1s.
	qaCfg := ProfileWatchdogConfig(VerificationProfileUnity3DStudio, WatchdogRoleQA)
	qaCfg.CheckInterval = 15 * time.Millisecond
	qaCfg.CheckInteractive = func(ctx context.Context) (bool, string) {
		return true, "WaitingApproval"
	}
	start := time.Now()
	_, err := RunWithRoleWatchdog(context.Background(), qaCfg, func(turnCtx context.Context) (string, error) {
		<-turnCtx.Done()
		return "", turnCtx.Err()
	}, nil, nil)
	require.ErrorIs(t, err, ErrTurnNeedsInput)
	require.Less(t, time.Since(start), time.Second)
}
