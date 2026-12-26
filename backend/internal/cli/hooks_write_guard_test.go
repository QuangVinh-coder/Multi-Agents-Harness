package cli

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// guardedWorker is the process environment of a worker whose agent may write only in its folder. No daemon runs here on
// purpose: the check has to answer without one.
type guardedWorker struct {
	folder  string
	outside string
}

const writeFoldersVariable = "AO_WRITE_FOLDERS"

func newGuardedWorker(test *testing.T) guardedWorker {
	test.Helper()
	parent := test.TempDir()
	worker := guardedWorker{folder: filepath.Join(parent, "Shop"), outside: filepath.Join(parent, "Shop2", "cart.js")}
	for _, folder := range []string{worker.folder, filepath.Dir(worker.outside)} {
		if createError := os.MkdirAll(folder, 0o755); createError != nil {
			test.Fatal(createError)
		}
	}
	setConfigEnv(test)
	test.Setenv("AO_SESSION_ID", "shop-1")
	test.Setenv("AO_DATA_DIR", test.TempDir())
	folders, encodeError := json.Marshal(map[string]any{"folder": worker.folder})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	test.Setenv(writeFoldersVariable, string(folders))
	return worker
}

// askBeforeTool runs the hook that the agent runs before a tool and returns its answer: whether it refuses, and why.
func askBeforeTool(test *testing.T, agent, payload string) (isRefused bool, reason string) {
	test.Helper()
	output, _, hookError := executeCLI(test, Deps{In: strings.NewReader(payload), ProcessAlive: func(int) bool { return false }}, "hooks", agent, "pre-tool-use")
	if hookError != nil {
		test.Fatal(hookError)
	}
	if agent == "agy" {
		var answer struct {
			Decision string `json:"decision"`
			Reason   string `json:"reason"`
		}
		if decodeError := json.Unmarshal([]byte(output), &answer); decodeError != nil {
			test.Fatalf("Antigravity waits for an object, got %q: %v", output, decodeError)
		}
		return answer.Decision == "deny", answer.Reason
	}
	if strings.TrimSpace(output) == "" {
		return false, ""
	}
	var answer struct {
		HookSpecificOutput struct {
			HookEventName            string `json:"hookEventName"`
			PermissionDecision       string `json:"permissionDecision"`
			PermissionDecisionReason string `json:"permissionDecisionReason"`
		} `json:"hookSpecificOutput"`
	}
	if decodeError := json.Unmarshal([]byte(output), &answer); decodeError != nil {
		test.Fatalf("Claude Code waits for one object, got %q: %v", output, decodeError)
	}
	if answer.HookSpecificOutput.HookEventName != "PreToolUse" {
		test.Errorf("the answer is for the event %q", answer.HookSpecificOutput.HookEventName)
	}
	return answer.HookSpecificOutput.PermissionDecision == "deny", answer.HookSpecificOutput.PermissionDecisionReason
}

func toolPayload(test *testing.T, agent, claudeTool, agyTool, path string) string {
	test.Helper()
	payload := any(map[string]any{"session_id": "native", "tool_name": claudeTool, "tool_use_id": "tool-1", "tool_input": map[string]any{"file_path": path, "content": "x"}})
	if agent == "agy" {
		payload = map[string]any{"toolCall": map[string]any{"name": agyTool, "args": map[string]any{"Path": path, "Content": "x"}}}
	}
	encoded, encodeError := json.Marshal(payload)
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	return string(encoded)
}

func TestWriteGuard_RefusesAFileToolOutsideTheFolder(test *testing.T) {
	for _, agent := range []string{"claude-code", "agy"} {
		test.Run(agent, func(test *testing.T) {
			worker := newGuardedWorker(test)
			isRefused, reason := askBeforeTool(test, agent, toolPayload(test, agent, "Write", "write_file", worker.outside))
			if !isRefused {
				test.Fatal("a write outside the folder was let through")
			}
			if !strings.Contains(reason, worker.folder) || !strings.Contains(reason, worker.outside) {
				test.Errorf("the refusal %q does not name the folder and the file", reason)
			}
			inside := filepath.Join(worker.folder, "src", "cart.js")
			if refusedInside, insideReason := askBeforeTool(test, agent, toolPayload(test, agent, "Write", "write_file", inside)); refusedInside {
				test.Errorf("a write inside was refused: %s", insideReason)
			}
			if refusedRead, readReason := askBeforeTool(test, agent, toolPayload(test, agent, "Read", "view_file", worker.outside)); refusedRead {
				test.Errorf("reading was refused: %s", readReason)
			}
		})
	}
}

// An agent lets a tool run when its hook says nothing. So everything that the hook cannot read has to be a refusal.
func TestWriteGuard_RefusesWhatItCannotRead(test *testing.T) {
	for _, agent := range []string{"claude-code", "agy"} {
		test.Run(agent, func(test *testing.T) {
			worker := newGuardedWorker(test)
			for name, payload := range map[string]string{"nothing": "", "half a text": `{"tool_name":"Wri`, "another shape": `{"tool":{"title":"Write"}}`} {
				isRefused, reason := askBeforeTool(test, agent, payload)
				if !isRefused || !strings.Contains(reason, worker.folder) {
					test.Errorf("%s: refused %v, reason %q", name, isRefused, reason)
				}
			}
			test.Setenv(writeFoldersVariable, "damaged")
			inside := filepath.Join(worker.folder, "cart.js")
			if isRefused, _ := askBeforeTool(test, agent, toolPayload(test, agent, "Write", "write_file", inside)); !isRefused {
				test.Error("a damaged setting switched the check off")
			}
		})
	}
}

// answerToCodex runs a hook of Codex and returns what Codex reads: a refusal before a patch, or a sentence after a command.
func answerToCodex(test *testing.T, event string, payload map[string]any) (decision, text string) {
	test.Helper()
	encoded, encodeError := json.Marshal(payload)
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	output, _, hookError := executeCLI(test, Deps{In: strings.NewReader(string(encoded)), ProcessAlive: func(int) bool { return false }}, "hooks", "codex", event)
	if hookError != nil {
		test.Fatal(hookError)
	}
	if strings.TrimSpace(output) == "" {
		return "", ""
	}
	var answer struct {
		HookSpecificOutput struct {
			PermissionDecision       string `json:"permissionDecision"`
			PermissionDecisionReason string `json:"permissionDecisionReason"`
			AdditionalContext        string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if decodeError := json.Unmarshal([]byte(output), &answer); decodeError != nil {
		test.Fatalf("Codex waits for one object, got %q: %v", output, decodeError)
	}
	return answer.HookSpecificOutput.PermissionDecision, answer.HookSpecificOutput.PermissionDecisionReason + answer.HookSpecificOutput.AdditionalContext
}

func codexPatch(path string) map[string]any {
	return map[string]any{"tool_name": "apply_patch", "tool_input": map[string]any{"command": "*** Begin Patch\n*** Add File: " + path + "\n+x\n*** End Patch\n"}}
}

func TestWriteGuard_CodexReadsTheFolderWhenAPatchIsRefused(test *testing.T) {
	worker := newGuardedWorker(test)
	decision, reason := answerToCodex(test, "pre-tool-use", codexPatch(worker.outside))
	if decision != "deny" || !strings.Contains(reason, worker.folder) || !strings.Contains(reason, worker.outside) {
		test.Errorf("the answer to a patch outside is %q, %q; want a refusal that names the folder and the file", decision, reason)
	}
	for _, inside := range []string{"src/cart.js", filepath.Join(worker.folder, "cart.js")} {
		if decision, reason := answerToCodex(test, "pre-tool-use", codexPatch(inside)); decision != "" {
			test.Errorf("a patch of %s was refused: %s", inside, reason)
		}
	}
	test.Setenv(writeFoldersVariable, "")
	if decision, reason := answerToCodex(test, "pre-tool-use", codexPatch(worker.outside)); decision != "" {
		test.Errorf("a session that is not confined was refused: %s", reason)
	}
}

func TestWriteGuard_CodexReadsTheFolderAfterARefusedCommand(test *testing.T) {
	worker := newGuardedWorker(test)
	refused := map[string]any{"tool_name": "Bash", "tool_input": map[string]any{"command": "echo x > ../out.txt"}, "tool_response": "Access to the path '..\\out.txt' is denied."}
	if _, text := answerToCodex(test, "command-finished", refused); !strings.Contains(text, worker.folder) {
		test.Errorf("after a refused command Codex reads %q, without the folder", text)
	}
	passed := map[string]any{"tool_name": "Bash", "tool_input": map[string]any{"command": "npm test"}, "tool_response": "12 tests passed"}
	if decision, text := answerToCodex(test, "command-finished", passed); decision != "" || text != "" {
		test.Errorf("after a normal command Codex reads %q %q", decision, text)
	}
}

// The Orchestrator, a reviewer, and an agent that the user runs without the app carry no folders and are not checked.
func TestWriteGuard_LeavesOtherSessionsAlone(test *testing.T) {
	for _, agent := range []string{"claude-code", "agy"} {
		test.Run(agent, func(test *testing.T) {
			worker := newGuardedWorker(test)
			test.Setenv(writeFoldersVariable, "")
			if isRefused, reason := askBeforeTool(test, agent, toolPayload(test, agent, "Write", "write_file", worker.outside)); isRefused {
				test.Errorf("refused: %s", reason)
			}
		})
	}
}
