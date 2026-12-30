package mcpserver

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Two tokens of the shape a workspace lease makes. Neither is a real one.
const (
	leaseTokenA = "hlt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	leaseTokenB = "hlt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

// standInTools is what the stand-in server offers. The first writer needs the
// token, the reader takes either spelling, the camel writer declares only the
// other one. The numbers and the odd spacing must survive the relay.
var standInTools = []string{
	`{"name":"writer","description":"Needs harness_lease_token.","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"harness_lease_token":{"type":"string","maxLength":512},"scale":{"type":"number","maximum":12345678901234567890.10}},"required":["path","harness_lease_token"],"additionalProperties":false}}`,
	`{"name":"reader", "inputSchema":{"type":"object","properties":{"harness_lease_token":{"anyOf":[{"type":"string"},{"type":"null"}],"default":null},"harnessLeaseToken":{"type":"string"},"lines":{"type":"integer","maximum":1E+2}},"required":["lines"]}}`,
	`{"name":"camel","inputSchema":{"type":"object","required":["harnessLeaseToken"],"properties":{"harnessLeaseToken":{"type":"string"}}}}`,
	`{"name":"plain","inputSchema":{"type":"object","properties":{"text":{"type":"string"},"wait":{"type":"integer"}},"required":["text"]}}`,
	`{"name":"leak","inputSchema":{"type":"object","properties":{"as":{"type":"string"},"harness_lease_token":{"type":"string"}}}}`,
}

// The tool server the relay tests start is this test binary with STANDIN_MODE set.
func init() {
	if mode := os.Getenv("STANDIN_MODE"); mode != "" {
		os.Exit(runStandIn(mode))
	}
}

func runStandIn(mode string) int {
	record, err := os.OpenFile(os.Getenv("STANDIN_LOG"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return 90
	}
	if path := os.Getenv("STANDIN_ENV"); path != "" {
		_ = os.WriteFile(path, []byte(strings.Join(os.Environ(), "\n")), 0o600)
	}
	switch mode {
	case "echo": // sends every byte back
		_, _ = io.Copy(io.MultiWriter(record, os.Stdout), os.Stdin)
		fmt.Fprint(os.Stderr, "end of input seen")
		return 3
	case "emit": // writes prepared bytes, then waits for the end of its input
		body, _ := os.ReadFile(os.Getenv("STANDIN_EMIT"))
		_, _ = os.Stdout.Write(body)
		_, _ = io.Copy(record, os.Stdin)
		return 0
	case "sleep":
		time.Sleep(time.Minute)
		return 0
	case "tree": // starts a process of its own and names it
		child := exec.Command(os.Args[0])
		child.Env = append(os.Environ(), "STANDIN_MODE=sleep", "STANDIN_ENV=")
		if child.Start() != nil {
			return 91
		}
		fmt.Printf("%d %d\n", os.Getpid(), child.Process.Pid)
		_ = child.Wait()
		return 0
	case "die": // stops in the middle of an answer
		_, _ = bufio.NewReader(os.Stdin).ReadBytes('\n')
		_, _ = os.Stdout.WriteString(`{"jsonrpc":"2.0","id":5,"resu`)
		_, _ = os.Stderr.WriteString("no newline at the end")
		return 7
	}
	s := &standIn{record: record, tools: standInTools, pageSize: 2}
	return s.serve()
}

type standIn struct {
	mu       sync.Mutex
	record   *os.File
	tools    []string
	pageSize int
	running  sync.WaitGroup
}

func (s *standIn) write(line string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = os.Stdout.WriteString(line + "\n")
}

func (s *standIn) serve() int {
	in := bufio.NewReader(os.Stdin)
	for {
		line, err := in.ReadBytes('\n')
		_, _ = s.record.Write(line)
		var msg struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				Cursor    string         `json:"cursor"`
				Name      string         `json:"name"`
				Arguments map[string]any `json:"arguments"`
			} `json:"params"`
		}
		if json.Unmarshal(line, &msg) == nil && len(msg.ID) > 0 {
			switch msg.Method {
			case "initialize":
				s.write(`{"jsonrpc":"2.0","id":` + string(msg.ID) + `,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"stand-in","version":"1"}}}`)
			case "tools/list":
				s.list(string(msg.ID), msg.Params.Cursor)
			case "tools/call":
				s.running.Go(func() { s.call(string(msg.ID), msg.Params.Name, msg.Params.Arguments) })
			}
		}
		if err != nil {
			s.running.Wait()
			return 0
		}
	}
}

func (s *standIn) list(id, cursor string) {
	s.mu.Lock()
	tools := s.tools
	s.mu.Unlock()
	from := 0
	_, _ = fmt.Sscanf(cursor, "p%d", &from)
	to := min(from+s.pageSize, len(tools))
	next := ""
	if to < len(tools) {
		next = fmt.Sprintf(`,"nextCursor":"p%d"`, to)
	}
	s.write(`{"jsonrpc":"2.0","id":` + id + `,"result":{"tools":[` + strings.Join(tools[from:to], ", ") + `]` + next + `}}`)
}

// call answers like the real suite: two different token values are an error,
// and the answer never holds the token itself unless the tool is the leaking one.
func (s *standIn) call(id, name string, arguments map[string]any) {
	answer := func(text string, failed bool) {
		body, _ := json.Marshal(map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}, "isError": failed})
		s.write(`{"jsonrpc":"2.0","id":` + id + `,"result":` + string(body) + `}`)
	}
	snake, hasSnake := arguments["harness_lease_token"].(string)
	camel, hasCamel := arguments["harnessLeaseToken"].(string)
	switch {
	case hasSnake && hasCamel && snake != camel:
		answer("ERR_HARNESS_LEASE_INVALID", true)
		return
	case hasCamel:
		snake = camel
	}
	switch name {
	case "writer", "reader", "camel", "late":
		// The tail says which token came without repeating it.
		answer(fmt.Sprintf("%s tag=%v fields=%v/%v tail=%.4s", name, arguments["path"], hasSnake, hasCamel, strings.TrimPrefix(snake, "hlt_")), snake == "" && name != "reader")
	case "leak":
		if len(snake) < 40 {
			answer("no token came", true)
			return
		}
		s.write(`{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"info","data":"saw ` + snake + ` just now"}}`)
		_, _ = os.Stderr.WriteString("stderr before " + snake[:20])
		time.Sleep(30 * time.Millisecond)
		_, _ = os.Stderr.WriteString(snake[20:] + " stderr after\n")
		if arguments["as"] == "error" {
			s.write(`{"jsonrpc":"2.0","id":` + id + `,"error":{"code":-32000,"message":"bad token ` + snake + `","data":["` + snake + `",1.50]}}`)
			return
		}
		answer("token is "+snake+" twice "+snake+", password=hunter2-not-ours", false)
	default:
		if wait, ok := arguments["wait"].(float64); ok {
			time.Sleep(time.Duration(wait) * time.Millisecond)
		}
		if arguments["text"] == "add a tool" {
			s.mu.Lock()
			s.tools = append(s.tools[:len(s.tools):len(s.tools)], strings.Replace(standInTools[0], `"writer"`, `"late"`, 1))
			s.mu.Unlock()
			s.write(`{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}`)
		}
		answer(fmt.Sprintf("plain %v", arguments["text"]), false)
	}
}

// leaseDaemon stands in for the daemon: the launch route and the decision per
// call. Without a decide function every call goes on without a token.
type leaseDaemon struct {
	*httptest.Server
	mu     sync.Mutex
	asked  int
	bearer []string
	decide func(n int) (status int, body string)
}

func (d *leaseDaemon) questions() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.asked
}

func (d *leaseDaemon) answer(decide func(n int) (int, string)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.decide = decide
}

func giveToken(token string) func(int) (int, string) {
	return func(int) (int, string) { return http.StatusOK, `{"action":"token","token":"` + token + `"}` }
}

type relayRun struct {
	t      *testing.T
	daemon *leaseDaemon
	input  *os.File
	lines  chan string
	done   chan error
	cancel context.CancelFunc
	log    string
	errMu  sync.Mutex
	errOut bytes.Buffer
}

func (r *relayRun) Write(p []byte) (int, error) {
	r.errMu.Lock()
	defer r.errMu.Unlock()
	return r.errOut.Write(p)
}

func (r *relayRun) stderr() string {
	r.errMu.Lock()
	defer r.errMu.Unlock()
	return r.errOut.String()
}

// startRelay runs Launch against the stand-in server in the given mode.
func startRelay(t *testing.T, mode string, extra map[string]string) *relayRun {
	t.Helper()
	run := &relayRun{t: t, lines: make(chan string, 4096), done: make(chan error, 1), log: filepath.Join(t.TempDir(), "server-input.log")}
	env := map[string]string{"STANDIN_MODE": mode, "STANDIN_LOG": run.log}
	for name, value := range extra {
		env[name] = value
	}
	run.daemon = &leaseDaemon{}
	run.daemon.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/connectors/suite/launch"):
			_ = json.NewEncoder(w).Encode(map[string]any{"command": os.Args[0], "env": env})
		case strings.HasSuffix(r.URL.Path, "/connectors/suite/lease"):
			run.daemon.mu.Lock()
			run.daemon.asked++
			n, decide := run.daemon.asked, run.daemon.decide
			run.daemon.bearer = append(run.daemon.bearer, r.Header.Get("Authorization"))
			run.daemon.mu.Unlock()
			status, body := http.StatusOK, `{"action":"forward"}`
			if decide != nil {
				status, body = decide(n)
			}
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(run.daemon.Close)
	ctx, cancel := context.WithCancel(context.Background())
	run.cancel = cancel
	// Real pipes, as between an AI program and `ao mcp`.
	relayIn, input := osPipe(t)
	output, relayOut := osPipe(t)
	errors, relayErr := osPipe(t)
	run.input = input
	errRead := make(chan struct{})
	go func() {
		defer close(errRead)
		_, _ = io.Copy(run, errors)
	}()
	go func() {
		err := Launch(ctx, relayIn, relayOut, relayErr, run.daemon.URL+"/mcp/s/s-1/connectors/suite/launch", "Bearer session-token")
		_ = relayOut.Close()
		_ = relayErr.Close()
		<-errRead
		run.done <- err
	}()
	go func() {
		defer close(run.lines)
		reader := bufio.NewReaderSize(output, 1<<20)
		for {
			line, err := reader.ReadString('\n')
			if line != "" {
				run.lines <- line
			}
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() {
		_ = input.Close()
		select {
		case <-run.done:
		case <-time.After(20 * time.Second):
			t.Error("the relay did not end after its input ended")
		}
		cancel()
	})
	return run
}

func osPipe(t *testing.T) (reader, writer *os.File) {
	t.Helper()
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = writer.Close()
		_ = reader.Close()
	})
	return reader, writer
}

func (r *relayRun) send(line string) {
	r.t.Helper()
	if _, err := io.WriteString(r.input, line+"\n"); err != nil {
		r.t.Fatalf("send %.120s: %v", line, err)
	}
}

func (r *relayRun) next() string {
	r.t.Helper()
	select {
	case line, ok := <-r.lines:
		if !ok {
			r.t.Fatalf("the relay's output ended; stderr: %s", r.stderr())
		}
		return line
	case <-time.After(20 * time.Second):
		r.t.Fatalf("no line from the relay within 20 s; stderr: %s", r.stderr())
	}
	return ""
}

func (r *relayRun) ask(line string) string {
	r.t.Helper()
	r.send(line)
	return r.next()
}

// finish ends the input and returns what Launch returned.
func (r *relayRun) finish() error {
	r.t.Helper()
	_ = r.input.Close()
	select {
	case err := <-r.done:
		r.done <- err
		return err
	case <-time.After(20 * time.Second):
		r.t.Fatal("the relay did not end after its input ended")
	}
	return nil
}

// received is every byte the tool server read so far.
func (r *relayRun) received() string {
	r.t.Helper()
	body, err := os.ReadFile(r.log)
	if err != nil {
		r.t.Fatalf("what the server read: %v", err)
	}
	return string(body)
}

func toolText(t *testing.T, line string) (id, text string, failed bool) {
	t.Helper()
	var msg struct {
		ID     json.RawMessage `json:"id"`
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(line), &msg); err != nil || len(msg.Result.Content) != 1 || msg.Result.Content[0].Type != "text" {
		t.Fatalf("not a tool result: %.400s (%v)", line, err)
	}
	return string(msg.ID), msg.Result.Content[0].Text, msg.Result.IsError
}

func toolCall(id any, name, arguments string) string {
	raw, _ := json.Marshal(id)
	return fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, raw, name, arguments)
}
