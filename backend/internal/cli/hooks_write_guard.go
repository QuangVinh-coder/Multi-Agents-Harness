package cli

import (
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

const (
	// writeCheckEvent is the question that Claude Code and Antigravity ask before each of their tools, and Codex before it
	// applies a patch. The answer can refuse the tool call, also when the agent runs with full access.
	writeCheckEvent = "pre-tool-use"
	// commandFinishedEvent is what Codex reports after each shell command. The answer can add a sentence to what the agent reads.
	commandFinishedEvent = "command-finished"
)

// agyToolAnswer is what Antigravity expects before a tool. An empty object lets the tool run.
type agyToolAnswer struct {
	Decision string `json:"decision,omitempty"`
	Reason   string `json:"reason,omitempty"`
}

// codexAfterToolAnswer adds a sentence to the result of a tool that has already run. The agent reads it with the result.
type codexAfterToolAnswer struct {
	HookSpecificOutput struct {
		HookEventName     string `json:"hookEventName"`
		AdditionalContext string `json:"additionalContext"`
	} `json:"hookSpecificOutput"`
}

// refusedToolWrite returns the reason why the tool call of a worker must not run, "" when it may.
//
// WARNING: it decides alone, without asking the daemon. An agent lets the tool run when the hook fails or takes too long, so
// this answer must not depend on a server that may be busy or gone. For the same reason a call that cannot be read is refused.
func refusedToolWrite(agent string, payload []byte, payloadError error) string {
	folders, isConfined, foldersError := writefolders.FromEnvironment(os.Getenv(writefolders.EnvironmentVariable))
	if !isConfined {
		return ""
	}
	if foldersError != nil {
		return "AO refused this tool call: " + foldersError.Error()
	}
	toolName, arguments, workingFolder, decodeError := toolCallIn(agent, payload)
	if payloadError != nil || decodeError != nil || toolName == "" {
		return "AO refused this tool call because it could not read which file it changes. Try it again. The folder of this session is " +
			folders.Folder + "."
	}
	refusal := folders.RefuseToolCall(toolName, arguments, workingFolder)
	if refusal != nil {
		return refusal.Error()
	}
	return ""
}

// toolCallIn reads the tool, its arguments, and the folder the agent stands in from what the agent sends to the hook.
func toolCallIn(agent string, payload []byte) (toolName string, arguments map[string]any, workingFolder string, decodeError error) {
	if domain.AgentHarness(agent) == domain.HarnessAgy {
		var call struct {
			ToolCall struct {
				Name string         `json:"name"`
				Args map[string]any `json:"args"`
			} `json:"toolCall"`
		}
		decodeError = json.Unmarshal(payload, &call)
		return call.ToolCall.Name, call.ToolCall.Args, "", decodeError
	}
	var call struct {
		ToolName  string         `json:"tool_name"`
		ToolInput map[string]any `json:"tool_input"`
		Cwd       string         `json:"cwd"`
	}
	decodeError = json.Unmarshal(payload, &call)
	return call.ToolName, call.ToolInput, call.Cwd, decodeError
}

// refuseClaudeWrite answers Claude Code when the write must not happen, and reports whether it did. Claude Code takes no answer
// as "go on".
func (command *commandContext) refuseClaudeWrite(agent, event, sessionID string, payload []byte, payloadError error) bool {
	if domain.AgentHarness(agent) != domain.HarnessClaudeCode || event != writeCheckEvent {
		return false
	}
	reason := refusedToolWrite(agent, payload, payloadError)
	if reason == "" {
		return false
	}
	if writeError := json.NewEncoder(command.deps.Out).Encode(refusedBeforeTool(reason)); writeError != nil {
		command.reportHookFailure(agent, event, sessionID, fmt.Errorf("refuse a write outside the folder: %w", writeError))
	}
	return true
}

// answerCodexToolHook makes the refusals of Codex name the folder in which the worker may write. Codex's own answer to a patch
// is "writing outside of the project", and a refused shell command only says that access is denied.
//
// WARNING: this is not what keeps a Codex worker in its folder; the sandbox does that. So a call that cannot be read is let
// through here: the sandbox still refuses it if it writes outside.
func (command *commandContext) answerCodexToolHook(requestContext context.Context, agent, event string) {
	folders, isConfined, foldersError := writefolders.FromEnvironment(os.Getenv(writefolders.EnvironmentVariable))
	if !isConfined || foldersError != nil {
		return
	}
	payload, payloadError := command.readHookPayload(requestContext)
	var call struct {
		ToolName     string          `json:"tool_name"`
		ToolInput    map[string]any  `json:"tool_input"`
		Cwd          string          `json:"cwd"`
		ToolResponse json.RawMessage `json:"tool_response"`
	}
	if payloadError != nil || json.Unmarshal(normalizeHookPayload(payload), &call) != nil {
		return
	}
	var answer any
	if event == writeCheckEvent {
		refusal := folders.RefuseToolCall(call.ToolName, call.ToolInput, call.Cwd)
		if refusal == nil {
			return
		}
		answer = refusedBeforeTool(refusal.Error())
	} else {
		reminder := folders.ReminderAfterCommand(string(call.ToolResponse))
		if reminder == "" {
			return
		}
		var addition codexAfterToolAnswer
		addition.HookSpecificOutput.HookEventName = "PostToolUse"
		addition.HookSpecificOutput.AdditionalContext = reminder
		answer = addition
	}
	if writeError := json.NewEncoder(command.deps.Out).Encode(answer); writeError != nil {
		command.reportHookFailure(agent, event, os.Getenv("AO_SESSION_ID"), fmt.Errorf("name the folder of a refused write: %w", writeError))
	}
}

// refusedBeforeTool is the answer with which a hook of Claude Code or Codex stops a tool before it runs.
func refusedBeforeTool(reason string) claudePreToolUseDenyOutput {
	var answer claudePreToolUseDenyOutput
	answer.HookSpecificOutput.HookEventName = "PreToolUse"
	answer.HookSpecificOutput.PermissionDecision = "deny"
	answer.HookSpecificOutput.PermissionDecisionReason = reason
	return answer
}

// answerAgyToolCheck answers Antigravity, which waits for an object before every tool, also outside the app.
func (command *commandContext) answerAgyToolCheck(requestContext context.Context, agent string) {
	answer := agyToolAnswer{}
	if os.Getenv(writefolders.EnvironmentVariable) != "" {
		payload, payloadError := command.readHookPayload(requestContext)
		reason := refusedToolWrite(agent, payload, payloadError)
		if reason != "" {
			answer = agyToolAnswer{Decision: "deny", Reason: reason}
		}
	}
	if writeError := json.NewEncoder(command.deps.Out).Encode(answer); writeError != nil {
		command.reportHookFailure(agent, writeCheckEvent, os.Getenv("AO_SESSION_ID"), fmt.Errorf("answer the write check: %w", writeError))
	}
}
