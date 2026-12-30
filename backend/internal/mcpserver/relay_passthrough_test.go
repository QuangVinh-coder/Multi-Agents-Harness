package mcpserver

import (
	"bytes"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
)

// otherMessages is one of each kind that is none of the relay's business.
func otherMessages(big int) string {
	return strings.Join([]string{
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{ "id" : 1.0 , "jsonrpc":"2.0","method":"resources/read","params":{"uri":"a\/b","n":1e400,"n":2}}`,
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":77,"reason":"why"}}`,
		`{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"t","progress":0.10}}`,
		`{"jsonrpc":"2.0","id":"s-1","result":{"roots":[]}}`,
		`{"jsonrpc":"2.0","id":"s-2","method":"sampling/createMessage","params":{"harness_lease_token":"not a tool call"}}`,
		`[{"jsonrpc":"2.0","id":3,"method":"ping"},{"jsonrpc":"2.0","id":4,"method":"ping"}]`,
		"hello, this is not JSON",
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":`,
		"",
		"  \t{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"ping\"}\t\r",
		"\xff\xfe\x00 raw bytes",
		`{"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"` + strings.Repeat("0123456789abcdef", big/16) + `"}]}}`,
		`{"jsonrpc":"2.0","id":8,"method":"ping"}`,
		"last line without an end",
	}, "\n")
}

func TestLaunchPassesOtherMessagesByteForByte(t *testing.T) {
	const twentyMB = 20 << 20
	sent := otherMessages(twentyMB)
	t.Run("both ways", func(t *testing.T) {
		run := startRelay(t, "echo", nil)
		go func() {
			_, _ = io.Copy(run.input, iotest{strings.NewReader(sent)})
			_ = run.input.Close()
		}()
		var got strings.Builder
		for line := range run.lines {
			got.WriteString(line)
		}
		err := <-run.done
		run.done <- err
		requireSame(t, "what the server read", run.received(), sent)
		requireSame(t, "what came back", got.String(), sent)
		// The end of input reached the server, and its exit code reaches the caller.
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 3 || run.stderr() != "end of input seen" {
			t.Fatalf("err=%v stderr=%q", err, run.stderr())
		}
	})
	t.Run("server first", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "emit")
		if err := os.WriteFile(path, []byte(sent+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		run := startRelay(t, "emit", map[string]string{"STANDIN_EMIT": path})
		var got strings.Builder
		for range strings.Count(sent, "\n") + 1 {
			got.WriteString(run.next())
		}
		requireSame(t, "what the server sent", got.String(), sent+"\n")
		if err := run.finish(); err != nil {
			t.Fatal(err)
		}
	})
}

// iotest hands out uneven pieces, so messages do not arrive line by line.
type iotest struct{ r io.Reader }

func (i iotest) Read(p []byte) (int, error) { return i.r.Read(p[:min(len(p), 7001)]) }

func requireSame(t *testing.T, what, got, want string) {
	t.Helper()
	if got == want {
		return
	}
	at := 0
	for at < min(len(got), len(want)) && got[at] == want[at] {
		at++
	}
	t.Fatalf("%s: %d bytes, want %d; first difference at %d: got %.80q want %.80q", what, len(got), len(want), at, got[at:], want[at:])
}

func TestLaunchEndsLikeTheServerThatDiedHalfway(t *testing.T) {
	run := startRelay(t, "die", nil)
	run.send(`{"jsonrpc":"2.0","id":5,"method":"ping"}`)
	var got strings.Builder
	for line := range run.lines {
		got.WriteString(line)
	}
	err := <-run.done
	run.done <- err
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 7 {
		t.Fatalf("err = %v, want exit code 7", err)
	}
	if got.String() != `{"jsonrpc":"2.0","id":5,"resu` || run.stderr() != "no newline at the end" {
		t.Fatalf("out=%q err=%q", got.String(), run.stderr())
	}
}

func TestLaunchStopsTheWholeProcessTree(t *testing.T) {
	run := startRelay(t, "tree", nil)
	pids := strings.Fields(run.next())
	if len(pids) != 2 {
		t.Fatalf("pids = %q", pids)
	}
	for _, pid := range pids {
		if !processalive.Alive(atoi(t, pid)) {
			t.Fatalf("process %s does not run", pid)
		}
	}
	run.cancel()
	err := <-run.done
	run.done <- err
	if err == nil {
		t.Fatal("a stopped relay reported success")
	}
	deadline := time.Now().Add(10 * time.Second)
	for _, pid := range pids {
		for processalive.Alive(atoi(t, pid)) {
			if time.Now().After(deadline) {
				t.Fatalf("process %s still runs after the relay was stopped", pid)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}

func atoi(t *testing.T, text string) int {
	t.Helper()
	n := 0
	for _, digit := range text {
		if digit < '0' || digit > '9' {
			t.Fatalf("not a number: %q", text)
		}
		n = n*10 + int(digit-'0')
	}
	return n
}

func TestLaunchGivesTheServerACleanEnvironment(t *testing.T) {
	for name, value := range map[string]string{
		"HARNESS_LEASE_TOKEN": leaseTokenA, "HARNESS_LEASE_ID": "from-the-ai", "AO_SESSION_ID": "aa-1", "AO_DATA_DIR": "C:/elsewhere", "AO_TOKEN": "aoa_fake",
		EnvConnectorToken: "session-token", EnvLaunchURL: "http://127.0.0.1:1/launch", "OPENAI_API_KEY": "sk-fake-1", "GITHUB_TOKEN": "ghp_fake", "NODE_OPTIONS": "--title=x",
		"SOME_FOREIGN_NAME": "yes",
	} {
		t.Setenv(name, value)
	}
	path := filepath.Join(t.TempDir(), "env")
	run := startRelay(t, "suite", map[string]string{"STANDIN_ENV": path, "GAME_PROJECT_ROOT": "D:/game", "PROVIDER_KEY": "declared-by-the-owner"})
	run.ask(helloLine)
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]string{}
	for line := range bytes.Lines(body) {
		name, value, _ := strings.Cut(strings.TrimSpace(string(line)), "=")
		names[strings.ToUpper(name)] = value
	}
	for _, name := range []string{"PATH", "GAME_PROJECT_ROOT", "PROVIDER_KEY"} {
		if names[name] == "" {
			t.Errorf("%s is missing", name)
		}
	}
	for name := range names {
		if strings.HasPrefix(name, "AO_") || strings.HasPrefix(name, "HARNESS_LEASE") || name == "OPENAI_API_KEY" || name == "GITHUB_TOKEN" || name == "NODE_OPTIONS" || name == "SOME_FOREIGN_NAME" {
			t.Errorf("%s of the AI program reached the tool server", name)
		}
	}
}
