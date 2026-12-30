package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/agy"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/processenv"
	"github.com/aoagents/agent-orchestrator/backend/internal/agentlaunch"
	"github.com/aoagents/agent-orchestrator/backend/internal/cli"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/lifecycle"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

// realProgramVariable makes a process of this test behave as the real app: it runs the same command line as cmd/ao. So this test
// is a build of the app under another name ("integration.test"), exactly like "ao-spike.exe".
const realProgramVariable = "AO_TEST_BE_THE_REAL_PROGRAM"

func init() {
	if os.Getenv(realProgramVariable) == "" {
		return
	}
	commandError := cli.Execute()
	if commandError == nil {
		os.Exit(0)
	}
	fmt.Fprintln(os.Stderr, commandError)
	os.Exit(cli.ExitCode(commandError))
}

// agentWithRealHooks writes the same settings as the real agent, but its program is never started.
type agentWithRealHooks struct{ ports.Agent }

func (agentWithRealHooks) GetLaunchCommand(context.Context, ports.LaunchConfig) ([]string, error) {
	return []string{"agent"}, nil
}

type agentsWithRealHooks struct{}

func (agentsWithRealHooks) Agent(harness domain.AgentHarness) (ports.Agent, bool) {
	if harness == domain.HarnessAgy {
		return agentWithRealHooks{agy.New()}, true
	}
	return agentWithRealHooks{claudecode.New()}, true
}

type oneFolder struct {
	stubWorkspace
	folder string
}

func (workspace *oneFolder) Create(_ context.Context, request ports.WorkspaceConfig) (ports.WorkspaceInfo, error) {
	return ports.WorkspaceInfo{Path: workspace.folder, Branch: request.Branch, SessionID: request.SessionID, ProjectID: request.ProjectID}, nil
}

// environmentRuntime keeps the environment that the program of an agent would get.
type environmentRuntime struct {
	stubRuntime
	environment map[string]string
}

func (starter *environmentRuntime) Create(requestContext context.Context, request ports.RuntimeConfig) (ports.RuntimeHandle, error) {
	starter.environment = request.Env
	return starter.stubRuntime.Create(requestContext, request)
}

// guardedWorker is a worker as the session manager really starts it.
type guardedWorker struct {
	folder, outside string
	starter         *environmentRuntime
	startError      error
}

func startGuardedWorker(test *testing.T, harness domain.AgentHarness, dataDir string) guardedWorker {
	test.Helper()
	store, openError := sqlitetest.Open(test.TempDir())
	if openError != nil {
		test.Fatal(openError)
	}
	test.Cleanup(func() { _ = store.Close() })
	parent := test.TempDir()
	worker := guardedWorker{folder: filepath.Join(parent, "Shop"), outside: filepath.Join(parent, "Shop2", "cart.js"), starter: &environmentRuntime{}}
	if createError := os.Mkdir(worker.folder, 0o700); createError != nil {
		test.Fatal(createError)
	}
	// A worker may also write into the system folder for temporary files, and the folders of a test lie there.
	temporary := test.TempDir()
	for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
		test.Setenv(name, temporary)
	}
	project := domain.ProjectRecord{ID: "shop", Path: worker.folder, RegisteredAt: time.Now()}
	if saveError := store.UpsertProject(context.Background(), project); saveError != nil {
		test.Fatal(saveError)
	}
	manager := sessionmanager.New(sessionmanager.Deps{
		Runtime: worker.starter, Agents: agentsWithRealHooks{}, Workspace: &oneFolder{folder: worker.folder}, Store: store,
		Messenger: &captureMessenger{}, Lifecycle: lifecycle.New(store, &captureMessenger{}), DataDir: dataDir,
		LookPath:          func(string) (string, error) { return os.Executable() },
		RequireWriteCheck: agentlaunch.HasProgramNamedAO(), Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	_, _, _, worker.startError = manager.Spawn(context.Background(), ports.SpawnConfig{
		ProjectID: "shop", Kind: domain.KindWorker, Harness: harness, Prompt: "write the cart",
	})
	return worker
}

// writeQuestion returns the command with which the agent asks the app before each file tool, as it stands in its settings, and
// what the agent sends to it for one file.
func writeQuestion(test *testing.T, harness domain.AgentHarness, folder, path string) (command string, payload []byte) {
	test.Helper()
	type group struct {
		Hooks []struct {
			Command string `json:"command"`
		} `json:"hooks"`
	}
	var groups []group
	call := any(map[string]any{"session_id": "native", "tool_name": "Write", "tool_use_id": "tool-1", "tool_input": map[string]any{"file_path": path, "content": "x"}})
	if harness == domain.HarnessAgy {
		var settings map[string]struct{ PreToolUse []group }
		readSettings(test, filepath.Join(folder, ".agents", "hooks.json"), &settings)
		groups = settings["agent-orchestrator"].PreToolUse
		call = map[string]any{"toolCall": map[string]any{"name": "write_file", "args": map[string]any{"Path": path, "Content": "x"}}}
	} else {
		var settings struct{ Hooks struct{ PreToolUse []group } }
		readSettings(test, filepath.Join(folder, ".claude", "settings.local.json"), &settings)
		groups = settings.Hooks.PreToolUse
	}
	if len(groups) != 1 || len(groups[0].Hooks) != 1 {
		test.Fatalf("the agent would ask %v before a tool, want one command", groups)
	}
	payload, encodeError := json.Marshal(call)
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	return groups[0].Hooks[0].Command, payload
}

func readSettings(test *testing.T, path string, settings any) {
	test.Helper()
	content, readError := os.ReadFile(path)
	if readError != nil {
		test.Fatal(readError)
	}
	if decodeError := json.Unmarshal(content, settings); decodeError != nil {
		test.Fatal(decodeError)
	}
}

// shells are the programs through which an agent runs the command: Claude Code uses Git Bash on Windows, others use cmd.
func shells(test *testing.T) map[string][]string {
	test.Helper()
	if runtime.GOOS != "windows" {
		return map[string][]string{"sh": {"/bin/sh", "-c"}}
	}
	git, gitError := exec.LookPath("git")
	if gitError != nil {
		test.Fatal("this test needs Git for Windows: ", gitError)
	}
	for folder := filepath.Dir(git); folder != filepath.Dir(folder); folder = filepath.Dir(folder) {
		bash := filepath.Join(folder, "bin", "bash.exe")
		if _, statError := os.Stat(bash); statError == nil {
			return map[string][]string{"cmd": {"cmd", "/d", "/c"}, "Git Bash": {bash, "--noprofile", "--norc", "-c"}}
		}
	}
	test.Fatalf("no Git Bash belongs to %s", git)
	return nil
}

// askBeforeWrite runs the command as the agent does and returns whether the write is refused, and everything the command said.
func askBeforeWrite(test *testing.T, shell []string, worker guardedWorker, command string, payload []byte) (isRefused bool, answer string) {
	test.Helper()
	question := exec.Command(shell[0], append(append([]string{}, shell[1:]...), command)...)
	question.Env = append(processenv.Merge(worker.starter.environment), realProgramVariable+"=1")
	question.Dir = worker.folder
	question.Stdin = bytes.NewReader(payload)
	var output, complaints bytes.Buffer
	question.Stdout, question.Stderr = &output, &complaints
	runError := question.Run()
	answer = fmt.Sprintf("%s%s (%v)", output.String(), complaints.String(), runError)
	if runError != nil {
		// The agent goes on with the write when its question fails.
		return false, answer
	}
	var decision struct {
		Decision           string `json:"decision"`
		Reason             string `json:"reason"`
		HookSpecificOutput struct {
			PermissionDecision       string `json:"permissionDecision"`
			PermissionDecisionReason string `json:"permissionDecisionReason"`
		} `json:"hookSpecificOutput"`
	}
	if strings.TrimSpace(output.String()) == "" {
		return false, answer
	}
	if decodeError := json.Unmarshal(output.Bytes(), &decision); decodeError != nil {
		test.Fatalf("the agent cannot read the answer %q: %v", answer, decodeError)
	}
	isRefused = decision.Decision == "deny" || decision.HookSpecificOutput.PermissionDecision == "deny"
	return isRefused, decision.Reason + decision.HookSpecificOutput.PermissionDecisionReason
}

func forgetPreparedProgram(test *testing.T, dataDir string) {
	test.Helper()
	test.Cleanup(func() { _ = agentlaunch.UseStableExecutable(dataDir, func(string) string { return "" }) })
}

// Claude Code and Antigravity call the app by the bare name "ao". A daemon that was started as "ao-spike.exe" has to give their
// sessions its own program under that name, otherwise nobody checks what they write.
func TestTheWriteCheckAnswersWhateverTheDaemonIsCalled(test *testing.T) {
	dataDir := test.TempDir()
	forgetPreparedProgram(test, dataDir)
	if prepareError := agentlaunch.UseProgramNamedAO(dataDir); prepareError != nil {
		test.Fatal(prepareError)
	}
	for _, harness := range []domain.AgentHarness{domain.HarnessClaudeCode, domain.HarnessAgy} {
		test.Run(string(harness), func(test *testing.T) {
			worker := startGuardedWorker(test, harness, dataDir)
			if worker.startError != nil {
				test.Fatal(worker.startError)
			}
			for name, shell := range shells(test) {
				test.Run(name, func(test *testing.T) {
					command, payload := writeQuestion(test, harness, worker.folder, worker.outside)
					isRefused, answer := askBeforeWrite(test, shell, worker, command, payload)
					if !isRefused || !strings.Contains(answer, worker.folder) {
						test.Errorf("a write outside was let through, or the refusal does not name the folder %s: %s", worker.folder, answer)
					}
					command, payload = writeQuestion(test, harness, worker.folder, filepath.Join(worker.folder, "cart.js"))
					if isRefused, answer = askBeforeWrite(test, shell, worker, command, payload); isRefused {
						test.Errorf("a write inside was refused: %s", answer)
					}
				})
			}
		})
	}
}

func TestNoWorkerStartsWhenItsWriteCheckIsGone(test *testing.T) {
	for _, harness := range []domain.AgentHarness{domain.HarnessClaudeCode, domain.HarnessAgy} {
		test.Run(string(harness), func(test *testing.T) {
			dataDir := test.TempDir()
			forgetPreparedProgram(test, dataDir)
			if prepareError := agentlaunch.UseProgramNamedAO(dataDir); prepareError != nil {
				test.Fatal(prepareError)
			}
			program, programError := agentlaunch.Executable()
			if programError != nil || !strings.HasPrefix(program, dataDir) {
				test.Fatalf("the sessions run %q (%v), want a program in %s", program, programError, dataDir)
			}
			if removeError := os.Remove(program); removeError != nil {
				test.Fatal(removeError)
			}
			worker := startGuardedWorker(test, harness, dataDir)
			if worker.starter.created != 0 {
				test.Error("the agent was started although nobody can check its writes")
			}
			if worker.startError == nil || !strings.Contains(worker.startError.Error(), program) ||
				!strings.Contains(worker.startError.Error(), "could not check where it writes") {
				test.Errorf("the reason is %v, want one that names the missing program", worker.startError)
			}
		})
	}
}

// realDaemon is a process of the real app under the name of this test, on data of its own.
type realDaemon struct {
	command *exec.Cmd
	address string
	output  *bytes.Buffer
	ended   chan struct{}
}

func startRealDaemon(test *testing.T, dataDir string) realDaemon {
	test.Helper()
	own, ownError := os.Executable()
	if ownError != nil {
		test.Fatal(ownError)
	}
	listener, listenError := net.Listen("tcp", "127.0.0.1:0")
	if listenError != nil {
		test.Fatal(listenError)
	}
	port := listener.Addr().(*net.TCPAddr).Port //nolint:errcheck // a TCP listener has a TCP address
	_ = listener.Close()
	daemon := realDaemon{command: exec.Command(own, "daemon"), output: &bytes.Buffer{}, ended: make(chan struct{})}
	daemon.address = "http://127.0.0.1:" + strconv.Itoa(port)
	home := test.TempDir()
	environment := map[string]string{
		realProgramVariable: "1", "AO_DATA_DIR": dataDir, "AO_RUN_FILE": filepath.Join(dataDir, "running.json"), "AO_PORT": strconv.Itoa(port),
		"AO_TELEMETRY_EVENTS": "off", "AO_TELEMETRY_METRICS": "off", "AO_TELEMETRY_REMOTE": "off", "HARNESS_ENABLE_AGY_ACCOUNTS": "0",
		// The daemon must not find the agents and the settings of the person who runs this test.
		"HOME": home, "USERPROFILE": home, "APPDATA": home, "LOCALAPPDATA": home, "XDG_CONFIG_HOME": home, "PATH": filepath.Dir(own),
	}
	daemon.command.Env = processenv.Merge(environment)
	daemon.command.Dir = home
	daemon.command.Stdout, daemon.command.Stderr = daemon.output, daemon.output
	// WARNING: start nothing when one of the values above is missing, and never add only realProgramVariable by hand to get past this.
	// With it, but without the folder for its data, this process would be a real daemon on the real data of the person who runs this
	// test.
	passedEnvironment := daemon.command.Environ()
	for name, value := range environment {
		if !slices.Contains(passedEnvironment, name+"="+value) {
			test.Fatalf("the daemon was not started, because it would not get the %s that this test chose for it", name)
		}
	}
	if startError := daemon.command.Start(); startError != nil {
		test.Fatal(startError)
	}
	go func() {
		_ = daemon.command.Wait()
		close(daemon.ended)
	}()
	test.Cleanup(func() {
		_ = daemon.command.Process.Kill()
		<-daemon.ended
	})
	return daemon
}

// waitForStart returns true when the daemon answers and false when it has ended.
func (daemon realDaemon) waitForStart(test *testing.T) bool {
	test.Helper()
	const patience = 60 * time.Second
	deadline := time.Now().Add(patience)
	for time.Now().Before(deadline) {
		select {
		case <-daemon.ended:
			return false
		case <-time.After(100 * time.Millisecond):
		}
		response, requestError := http.Get(daemon.address + "/readyz")
		if requestError != nil {
			continue
		}
		_ = response.Body.Close()
		if response.StatusCode == http.StatusOK {
			return true
		}
	}
	test.Fatalf("the daemon neither started nor ended in %s", patience)
	return false
}

func TestTheRealDaemonPreparesItsProgramOrDoesNotStart(test *testing.T) {
	test.Run("it can", func(test *testing.T) {
		dataDir := test.TempDir()
		daemon := startRealDaemon(test, dataDir)
		if !daemon.waitForStart(test) {
			test.Fatalf("the daemon ended:\n%s", daemon.output.String())
		}
		name := "ao"
		if runtime.GOOS == "windows" {
			name = "ao.exe"
		}
		if _, statError := os.Stat(filepath.Join(dataDir, "runtime", "ao-current", name)); statError != nil {
			test.Errorf("the sessions of this daemon would find no ao: %v", statError)
		}
		response, requestError := http.Post(daemon.address+"/shutdown", "application/json", http.NoBody)
		if requestError != nil {
			test.Fatal(requestError)
		}
		_ = response.Body.Close()
		<-daemon.ended
	})
	test.Run("it cannot", func(test *testing.T) {
		dataDir := test.TempDir()
		inTheWay := filepath.Join(dataDir, "runtime")
		if writeError := os.WriteFile(inTheWay, []byte("in the way"), 0o600); writeError != nil {
			test.Fatal(writeError)
		}
		daemon := startRealDaemon(test, dataDir)
		if daemon.waitForStart(test) {
			test.Fatal("the daemon runs, and its workers would write without being checked")
		}
		if daemon.command.ProcessState.ExitCode() == 0 || !strings.Contains(daemon.output.String(), inTheWay) ||
			!strings.Contains(daemon.output.String(), `the agents call this app by the name "ao"`) {
			test.Errorf("exit code %d, and the reason is not readable:\n%s", daemon.command.ProcessState.ExitCode(), daemon.output.String())
		}
		if _, statError := os.Stat(filepath.Join(dataDir, "running.json")); !errors.Is(statError, os.ErrNotExist) {
			test.Errorf("the daemon left a file that says it runs: %v", statError)
		}
	})
}
