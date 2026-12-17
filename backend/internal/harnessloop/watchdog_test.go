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
}
