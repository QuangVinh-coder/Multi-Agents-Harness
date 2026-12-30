package agyacp

import (
	"path/filepath"
	"strings"

	acpsdk "github.com/coder/acp-go-sdk"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	acpdriver "github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/acp"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// agyReadOnlySession pins Antigravity to "default" mode so every gated tool
// reaches AO's permission policy instead of auto-approving edits, and enforces
// strict read-only confinement in place of a human.
func agyReadOnlySession(cfg acpdriver.LaunchConfig) acpdriver.ReadOnlySession {
	return acpdriver.ReadOnlySession{
		Mode: modeDefault,
		PermissionPolicy: ReviewerPermissionPolicyWithRoleAndRoot(
			strings.TrimSpace(cfg.Env["AO_REVIEW_WORKER_SESSION_ID"]),
			strings.TrimSpace(cfg.Env["AO_REVIEW_ROLE"]),
			strings.TrimSpace(cfg.WorkspacePath),
		),
	}
}

func reviewerPermissionPolicyWithRole(workerSessionID, reviewerRole string) acpdriver.PermissionPolicy {
	return ReviewerPermissionPolicyWithRoleAndRoot(workerSessionID, reviewerRole, "")
}

// ReviewerPermissionPolicyWithRoleAndRoot answers each request once for the active reviewer.
// WARNING: Antigravity labels both project tools and shell commands as execute.
// A tool label must never authorize a command or override a mutating operation.
func ReviewerPermissionPolicyWithRoleAndRoot(workerSessionID, reviewerRole, workspacePath string) acpdriver.PermissionPolicy {
	normalizedRole := claudecode.NormalizeReviewerRole(reviewerRole)
	return func(permissionMode ports.PermissionMode, request acpsdk.RequestPermissionRequest) (acpsdk.PermissionOptionId, bool) {
		call := request.ToolCall
		serverName, toolName, projectTool := extractAgyMCPTool(call)
		command := extractExecuteCommand(call.RawInput)
		allowed := projectTool && command == "" && claudecode.IsAllowedReviewerMCPTool(normalizedRole, serverName, toolName)
		if call.Kind != nil {
			switch *call.Kind {
			case acpsdk.ToolKindRead, acpsdk.ToolKindSearch, acpsdk.ToolKindThink:
				if !projectTool && command == "" {
					allowed = normalizedRole != claudecode.ReviewerRoleRedTeam || isRedTeamSandboxInputAllowed(call.RawInput, workspacePath)
				}
			case acpsdk.ToolKindExecute:
				if command != "" && !projectTool {
					allowed = claudecode.ReviewerSubmitCommandAllowed(command, workerSessionID) || isReadOnlyReviewerCommandForRole(command, normalizedRole)
				}
			case acpsdk.ToolKindEdit, acpsdk.ToolKindDelete, acpsdk.ToolKindMove, acpsdk.ToolKindSwitchMode:
				allowed = false
			}
		}
		if allowed {
			approval, found := permissionOption(request.Options, acpsdk.PermissionOptionKindAllowOnce)
			if found {
				return approval, true
			}
		}
		for _, kind := range []acpsdk.PermissionOptionKind{acpsdk.PermissionOptionKindRejectOnce, acpsdk.PermissionOptionKindRejectAlways} {
			rejection, found := permissionOption(request.Options, kind)
			if found {
				return rejection, true
			}
		}
		return acpdriver.CancelPermission, true
	}
}

func isRedTeamSandboxInputAllowed(rawInput any, sandboxRoot string) bool {
	input, ok := rawInput.(map[string]any)
	if !ok || len(input) == 0 {
		return true
	}
	var absRoot string
	if strings.TrimSpace(sandboxRoot) != "" {
		if resolved, err := filepath.Abs(strings.TrimSpace(sandboxRoot)); err == nil {
			absRoot = filepath.Clean(resolved)
		}
	}
	for _, key := range []string{"Path", "path", "file_path", "filePath", "SearchPath", "searchPath", "DirectoryPath", "directoryPath", "target", "Target", "cwd", "dir"} {
		rawVal, exists := input[key]
		if !exists {
			continue
		}
		strVal, isStr := rawVal.(string)
		if !isStr || strings.TrimSpace(strVal) == "" {
			continue
		}
		candidate := strings.TrimSpace(strVal)
		if isSafeWorktreeRelPath(candidate) {
			continue
		}
		if absRoot == "" {
			return false
		}
		absCand, err := filepath.Abs(candidate)
		if err != nil {
			return false
		}
		rel, err := filepath.Rel(absRoot, filepath.Clean(absCand))
		if err != nil {
			return false
		}
		slash := filepath.ToSlash(filepath.Clean(rel))
		if slash == ".." || strings.HasPrefix(slash, "../") {
			return false
		}
	}
	return true
}

// extractAgyMCPTool resolves the MCP server and tool from an Antigravity ACP
// permission request, checking both Meta and RawInput so server identity is
// preserved when Antigravity puts ServerName and ToolName in RawInput.
func extractAgyMCPTool(call acpsdk.ToolCallUpdate) (serverName, toolName string, projectTool bool) {
	title := ""
	if call.Title != nil {
		title = *call.Title
	}
	return claudecode.ExtractACPReviewerMCPToolWithInput(title, call.Meta, call.RawInput)
}

func permissionOption(options []acpsdk.PermissionOption, kind acpsdk.PermissionOptionKind) (acpsdk.PermissionOptionId, bool) {
	for _, option := range options {
		if option.Kind == kind {
			return option.OptionId, true
		}
	}
	return "", false
}

func extractExecuteCommand(rawInput any) string {
	input, ok := rawInput.(map[string]any)
	if !ok {
		return ""
	}
	for _, key := range []string{"command", "cmd", "CommandLine"} {
		if v, ok := input[key].(string); ok && strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func isReadOnlyReviewerCommandForRole(command, normRole string) bool {
	command = strings.TrimSpace(command)
	if command == "" {
		return false
	}
	// Reject shell chaining (&), redirection (<>), subshells ($(), backticks), and newlines.
	if strings.ContainsAny(command, "&><`\n\r") || strings.Contains(command, "$(") {
		return false
	}
	hasSegment := false
	for _, rawSeg := range splitUnquoted(command, ';') {
		seg := strings.TrimSpace(rawSeg)
		if seg == "" {
			continue
		}
		stages := splitUnquoted(seg, '|')
		if len(stages) == 0 {
			return false
		}
		for _, rawStage := range stages {
			stage := strings.TrimSpace(rawStage)
			if stage == "" || !isReadOnlySingleReviewerCommandForRole(stage, normRole) {
				return false
			}
			hasSegment = true
		}
	}
	return hasSegment
}

func splitUnquoted(s string, sep byte) []string {
	var parts []string
	var quote byte
	start := 0
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if quote != 0 {
			if ch == '\\' && quote == '"' && i+1 < len(s) {
				i++
				continue
			}
			if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			continue
		}
		if ch == sep {
			parts = append(parts, s[start:i])
			start = i + 1
		}
	}
	parts = append(parts, s[start:])
	return parts
}

func isSafeWorktreeRelPathList(raw string) bool {
	parts := splitUnquoted(raw, ',')
	if len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		if !isSafeWorktreeRelPath(part) {
			return false
		}
	}
	return true
}

func isSafeWorktreeRelPath(raw string) bool {
	p := strings.Trim(strings.TrimSpace(raw), `"'`)
	if p == "" || strings.HasPrefix(p, "/") || strings.HasPrefix(p, `\`) || strings.HasPrefix(p, "~") || strings.Contains(p, ":") {
		return false
	}
	for _, seg := range strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }) {
		if seg == ".." {
			return false
		}
	}
	return true
}

func isReadOnlySingleReviewerCommandForRole(command, normRole string) bool {
	fields := strings.Fields(command)
	if len(fields) == 0 {
		return false
	}
	if normRole == claudecode.ReviewerRoleRedTeam {
		switch fields[0] {
		case "git", "gh", "go":
			return false
		}
	}
	switch fields[0] {
	case "git":
		if len(fields) < 2 {
			return false
		}
		switch fields[1] {
		case "status", "diff", "log", "show", "rev-parse", "ls-files", "grep":
			for _, arg := range fields[2:] {
				if arg == "-o" || arg == "--output" || strings.HasPrefix(arg, "--output=") || arg == "--ext-diff" {
					return false
				}
			}
			return true
		default:
			return false
		}
	case "Get-ChildItem":
		// Allow workspace-relative listing only (safe flags + relative subpaths
		// without traversal or absolute roots) so Windows read-only reviewers
		// can inspect subdirectories without escaping the worktree.
		for i := 1; i < len(fields); i++ {
			arg := fields[i]
			switch arg {
			case "-Force", "-Name", "-File", "-Directory", "-Recurse":
			case "-Include", "-Filter", "-Depth":
				if i+1 >= len(fields) {
					return false
				}
				i++
			case "-Path", "-LiteralPath":
				if i+1 >= len(fields) || !isSafeWorktreeRelPathList(fields[i+1]) {
					return false
				}
				i++
			case "-ErrorAction":
				if i+1 >= len(fields) || (fields[i+1] != "SilentlyContinue" && fields[i+1] != "Ignore") {
					return false
				}
				i++
			default:
				if strings.HasPrefix(arg, "-") || !isSafeWorktreeRelPathList(arg) {
					return false
				}
			}
		}
		return true
	case "Select-String":
		for i := 1; i < len(fields); i++ {
			arg := fields[i]
			switch arg {
			case "-SimpleMatch", "-CaseSensitive", "-List", "-AllMatches":
			case "-Pattern", "-Context":
				if i+1 >= len(fields) {
					return false
				}
				i++
			case "-Path", "-LiteralPath":
				if i+1 >= len(fields) || !isSafeWorktreeRelPathList(fields[i+1]) {
					return false
				}
				i++
			case "-ErrorAction":
				if i+1 >= len(fields) || (fields[i+1] != "SilentlyContinue" && fields[i+1] != "Ignore") {
					return false
				}
				i++
			default:
				if strings.HasPrefix(arg, "-") || !isSafeWorktreeRelPathList(arg) {
					return false
				}
			}
		}
		return true
	case "Select-Object":
		for i := 1; i < len(fields); i++ {
			arg := fields[i]
			switch arg {
			case "-Unique":
			case "-First", "-Last", "-Skip", "-Property", "-ExpandProperty":
				if i+1 >= len(fields) {
					return false
				}
				i++
			default:
				return false
			}
		}
		return true
	case "Get-Content":
		for i := 1; i < len(fields); i++ {
			arg := fields[i]
			switch arg {
			case "-Raw":
			case "-TotalCount", "-First", "-Tail":
				if i+1 >= len(fields) {
					return false
				}
				i++
			case "-Path", "-LiteralPath":
				if i+1 >= len(fields) || !isSafeWorktreeRelPathList(fields[i+1]) {
					return false
				}
				i++
			case "-ErrorAction":
				if i+1 >= len(fields) || (fields[i+1] != "SilentlyContinue" && fields[i+1] != "Ignore") {
					return false
				}
				i++
			default:
				if strings.HasPrefix(arg, "-") || !isSafeWorktreeRelPathList(arg) {
					return false
				}
			}
		}
		return true
	case "rg":
		for _, arg := range fields[1:] {
			if arg == "--pre" || strings.HasPrefix(arg, "--pre=") || arg == "--hostname-bin" || strings.HasPrefix(arg, "--hostname-bin=") {
				return false
			}
			if !strings.HasPrefix(arg, "-") && strings.Contains(arg, ":") {
				return false
			}
		}
		return true
	case "gh":
		if len(fields) < 3 || fields[1] != "pr" {
			return false
		}
		switch fields[2] {
		case "view", "diff", "checks":
			return true
		default:
			return false
		}
	case "go":
		if len(fields) < 2 {
			return false
		}
		switch fields[1] {
		case "test", "vet":
			for _, arg := range fields[2:] {
				if arg == "-o" || strings.HasPrefix(arg, "-o=") || arg == "-c" {
					return false
				}
			}
			return true
		default:
			return false
		}
	default:
		return false
	}
}
