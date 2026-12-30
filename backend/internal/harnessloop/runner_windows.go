//go:build windows

package harnessloop

import (
	"context"
	"strconv"
	"time"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

func killProcessTreePlatform(pid int) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := aoprocess.CommandContext(ctx, "taskkill", "/T", "/F", "/PID", strconv.Itoa(pid))
	err := cmd.Run()
	if err == nil || !IsProcessAlive(pid) {
		waitUntilDead(pid, time.Second)
		return nil
	}
	return err
}
