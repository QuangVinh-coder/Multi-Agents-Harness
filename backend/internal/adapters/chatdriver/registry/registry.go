// Package registry resolves the Chat driver for a harness.
//
// Registration is the whole capability gate: a harness with no driver here cannot
// run in chat mode, and asking for one fails with ErrChatUnsupported rather than
// quietly producing a TUI session. Adding a harness to chat means adding it here,
// which keeps "which agents support chat" answerable by reading one file instead
// of inferring it from behavior.
package registry

import (
	"context"
	"log/slog"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/agy"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/codex"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/agyacp"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/claudeacp"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/codexappserver"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// Registry maps a harness to its Chat driver.
type Registry struct {
	drivers map[domain.AgentHarness]ports.ChatDriver
	// plugins are the drivers' own agent plugins, each caching the executable
	// it resolved.
	plugins map[domain.AgentHarness]ports.AgentBinaryResolutionInvalidator
}

var _ ports.ChatDriverRegistry = (*Registry)(nil)

// New builds a registry from an explicit driver list. Tests use it to register a
// fake without touching the shipped set.
func New(drivers ...ports.ChatDriver) *Registry {
	byHarness := make(map[domain.AgentHarness]ports.ChatDriver, len(drivers))
	for _, driver := range drivers {
		if driver == nil {
			continue
		}
		byHarness[driver.Harness()] = driver
	}
	return &Registry{drivers: byHarness}
}

// Build returns the drivers the daemon ships.
//
// Codex uses its native app-server protocol. Claude Code and Agy use AO's
// reusable ACP transport, pointed at the user's own resolved executable.
// Each driver reuses the harness's existing agent plugin for binary resolution
// and auth, so registration adds no second answer to "is this agent installed
// and logged in".
//
// No driver starts a process before SetLaunchCheck has named the check for it.
func Build(log *slog.Logger, onClaudeAuthRejected func()) *Registry {
	r := New()
	r.plugins = make(map[domain.AgentHarness]ports.AgentBinaryResolutionInvalidator)
	add := func(driver ports.ChatDriver, plugin any) {
		checker, canBeChecked := driver.(ports.ChatLaunchChecker)
		if !canBeChecked {
			// WARNING: a driver that starts its process without asking lets a worker change every file of the user. Without a
			// driver the harness has no chat at all, which everybody notices.
			return
		}
		checker.SetLaunchCheck(refuseLaunch)
		r.drivers[driver.Harness()] = driver
		if invalidator, ok := plugin.(ports.AgentBinaryResolutionInvalidator); ok {
			r.plugins[driver.Harness()] = invalidator
		}
	}
	codexPlugin := codex.New()
	add(codexappserver.New(codexPlugin, log), codexPlugin)
	claudePlugin := claudecode.New()
	add(claudeacp.New(claudePlugin, log, onClaudeAuthRejected), claudePlugin)
	agyPlugin := agy.New()
	add(agyacp.New(agyPlugin, log), agyPlugin)
	return r
}

// refuseLaunch is the check of a driver until the app has connected the real one.
func refuseLaunch(context.Context, ports.ChatLaunch) (map[string]string, error) {
	return nil, errors.New("the agent was not started, because this app has no check for where agents may write")
}

// SetLaunchCheck names the check that every driver asks before it starts a process.
func (r *Registry) SetLaunchCheck(check ports.ChatLaunchCheck) {
	for _, driver := range r.drivers {
		checker, canBeChecked := driver.(ports.ChatLaunchChecker)
		if canBeChecked {
			checker.SetLaunchCheck(check)
		}
	}
}

// InvalidateBinaryResolution makes harness's driver resolve its executable
// again, after an install changed which one sessions should run.
func (r *Registry) InvalidateBinaryResolution(harness domain.AgentHarness) {
	if plugin, ok := r.plugins[harness]; ok {
		plugin.InvalidateBinaryResolution()
	}
}

// Driver returns the driver for a harness.
func (r *Registry) Driver(harness domain.AgentHarness) (ports.ChatDriver, error) {
	driver, ok := r.drivers[harness]
	if !ok {
		return nil, ports.ErrChatUnsupported
	}
	return driver, nil
}

// SupportsChat reports whether a harness has a driver at all, without probing the
// local install. Use it to decide whether Chat is even offerable; use Driver plus
// Probe to decide whether it will work right now.
func (r *Registry) SupportsChat(harness domain.AgentHarness) bool {
	_, ok := r.drivers[harness]
	return ok
}

// Harnesses lists the harnesses with a registered driver, for diagnostics and for
// telling a user which agents can run in chat mode.
func (r *Registry) Harnesses() []domain.AgentHarness {
	out := make([]domain.AgentHarness, 0, len(r.drivers))
	for harness := range r.drivers {
		out = append(out, harness)
	}
	return out
}
