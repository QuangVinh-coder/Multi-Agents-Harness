package mcpserver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	helloLine       = `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"a","version":"1"}}}`
	initializedLine = `{"jsonrpc":"2.0","method":"notifications/initialized"}`
)

// listAll asks for every page the way an AI program does.
func listAll(run *relayRun) []string {
	run.t.Helper()
	var pages []string
	for cursor, n := "", 100; ; n++ {
		page := run.ask(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"tools/list","params":{%s}}`, n, cursor))
		pages = append(pages, page)
		var msg struct {
			Result struct {
				NextCursor string `json:"nextCursor"`
			} `json:"result"`
		}
		if err := json.Unmarshal([]byte(page), &msg); err != nil {
			run.t.Fatalf("page %d: %v: %s", n, err, page)
		}
		if msg.Result.NextCursor == "" {
			return pages
		}
		cursor = fmt.Sprintf(`"cursor":%q`, msg.Result.NextCursor)
	}
}

func exactJSON(t *testing.T, text string) any {
	t.Helper()
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		t.Fatalf("%v in %s", err, text)
	}
	return value
}

func schemaWithoutFields(tool map[string]any) map[string]any {
	schema := tool["inputSchema"].(map[string]any)
	properties := schema["properties"].(map[string]any)
	delete(properties, "harness_lease_token")
	delete(properties, "harnessLeaseToken")
	if required, ok := schema["required"].([]any); ok {
		schema["required"] = slices.DeleteFunc(required, func(name any) bool {
			return name == "harness_lease_token" || name == "harnessLeaseToken"
		})
	}
	return tool
}

func requireCleanLists(t *testing.T, pages, tools []string) {
	t.Helper()
	var got, want []any
	for _, page := range pages {
		got = append(got, exactJSON(t, page).(map[string]any)["result"].(map[string]any)["tools"].([]any)...)
	}
	for _, tool := range tools {
		want = append(want, schemaWithoutFields(exactJSON(t, tool).(map[string]any)))
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("tools differ from the server's list without the two fields\n got: %v\nwant: %v", got, want)
	}
}

func TestLaunchToolListsNeverNameTheTokenField(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	run.send(initializedLine)
	pages := listAll(run)
	if len(pages) != 3 {
		t.Fatalf("%d pages, want 3", len(pages))
	}
	requireCleanLists(t, pages, standInTools)
	if all := strings.Join(pages, ""); !strings.Contains(all, `"maximum":12345678901234567890.10`) || !strings.Contains(all, `"maximum":1E+2`) ||
		!strings.Contains(all, `"description":"Needs harness_lease_token."`) {
		t.Fatalf("a number or a description lost its text: %s", all)
	}
	// The server announces one more token tool: the new list is clean too.
	first, second := run.ask(toolCall(1, "plain", `{"text":"add a tool"}`)), run.next()
	if first != `{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}`+"\n" {
		t.Fatalf("list_changed = %s then %s", first, second)
	}
	pages = listAll(run)
	requireCleanLists(t, pages, append(slices.Clone(standInTools), strings.Replace(standInTools[0], `"writer"`, `"late"`, 1)))
	run.daemon.answer(giveToken(leaseTokenA))
	if _, text, failed := toolText(t, run.ask(toolCall(2, "late", `{"path":"x"}`))); failed || !strings.Contains(text, "tail=aaaa") {
		t.Fatalf("the tool added later: %q failed=%v", text, failed)
	}
}

func TestLaunchSetsTheTokenOnlyInTheDeclaredField(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.daemon.answer(giveToken(leaseTokenA))
	run.ask(helloLine)
	listAll(run)
	for _, one := range []struct{ name, arguments, fields string }{
		{"writer", `{"path":"a"}`, "true/false"},
		{"writer", `{"path":"a","harness_lease_token":"hlt_written_by_the_ai","harnessLeaseToken":"other"}`, "true/false"},
		{"writer", `{ "harness_lease_tok\u0065n" : "hlt_written_by_the_ai" , "path":"a" }`, "true/false"},
		{"reader", `{"path":"a","harnessLeaseToken":"","harness_lease_token":null,"lines":5}`, "true/false"},
		{"camel", `{"path":"a","harness_lease_token":"hlt_written_by_the_ai"}`, "false/true"},
		{"camel", `{}`, "false/true"},
	} {
		_, text, failed := toolText(t, run.ask(toolCall(one.name, one.name, one.arguments)))
		if failed || !strings.Contains(text, "fields="+one.fields) || !strings.HasSuffix(text, "tail=aaaa") {
			t.Errorf("%s %s: %q failed=%v", one.name, one.arguments, text, failed)
		}
	}
	for _, line := range []string{
		`{"jsonrpc":"2.0","id":"none","method":"tools/call","params":{"name":"camel"}}`,
		`{"jsonrpc":"2.0","id":"null","method":"tools/call","params":{"arguments":null,"name":"camel","_meta":{"n":1.0}}}`,
	} {
		if _, text, failed := toolText(t, run.ask(line)); failed || !strings.HasSuffix(text, "tail=aaaa") {
			t.Errorf("call without arguments: %q failed=%v", text, failed)
		}
	}
	received := run.received()
	if strings.Contains(received, "written_by_the_ai") || strings.Contains(received, `"other"`) || strings.Count(received, leaseTokenA) != 8 {
		t.Fatalf("the server must get this token once per call and nothing the AI wrote there:\n%s", received)
	}
	if !strings.Contains(received, `"lines":5`) || !strings.Contains(received, `"_meta":{"n":1.0}`) {
		t.Fatalf("other arguments changed:\n%s", received)
	}
	if run.daemon.questions() != 8 || slices.ContainsFunc(run.daemon.bearer, func(b string) bool { return b != "Bearer session-token" }) {
		t.Fatalf("questions = %d with %v", run.daemon.questions(), run.daemon.bearer)
	}
}

func TestLaunchForwardsWithoutTheFieldWhenTheDaemonGivesNoToken(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	_, text, failed := toolText(t, run.ask(toolCall(1, "writer", `{"path":"m","harness_lease_token":"hlt_guess"}`)))
	if !failed || text != "writer tag=m fields=false/false tail=" {
		t.Fatalf("the writer must decide by itself: %q failed=%v", text, failed)
	}
	if _, text, failed = toolText(t, run.ask(toolCall(2, "reader", `{"path":"r","lines":1}`))); failed || text != "reader tag=r fields=false/false tail=" {
		t.Fatalf("the optional reader: %q failed=%v", text, failed)
	}
	// An ordinary tool does not declare the field; what the AI invents there goes nowhere either.
	if _, text, failed = toolText(t, run.ask(toolCall(3, "plain", `{"text":"p","harnessLeaseToken":"hlt_guess"}`))); failed || text != "plain p" {
		t.Fatalf("the ordinary tool: %q failed=%v", text, failed)
	}
	if received := run.received(); strings.Contains(received, "hlt_guess") || !strings.Contains(received, toolCall(1, "writer", `{"path":"m"}`)) || !strings.Contains(received, toolCall(2, "reader", `{"path":"r","lines":1}`)) {
		t.Fatalf("server input:\n%s", received)
	}
	if run.daemon.questions() != 2 {
		t.Fatalf("the daemon was asked %d times, want only for the two token tools", run.daemon.questions())
	}
}

func TestLaunchRefusesACallOfAFinishedTask(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	run.daemon.answer(func(int) (int, string) {
		return http.StatusOK, `{"action":"refuse","message":"The task is over. Stop."}`
	})
	for _, name := range []string{"writer", "reader"} {
		id, text, failed := toolText(t, run.ask(toolCall("late-"+name, name, `{"path":"too late"}`)))
		if !failed || id != `"late-`+name+`"` || text != "The task is over. Stop." {
			t.Fatalf("%s: id=%s %q failed=%v", name, id, text, failed)
		}
	}
	if _, text, failed := toolText(t, run.ask(toolCall(9, "plain", `{"text":"still here"}`))); failed || text != "plain still here" {
		t.Fatalf("ordinary tool after a refusal: %q failed=%v", text, failed)
	}
	if received := run.received(); strings.Contains(received, "too late") || !strings.Contains(received, "still here") {
		t.Fatalf("the server saw a refused call:\n%s", received)
	}
}

func TestLaunchAsksTheDaemonAtEveryCall(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	for n, token := range []string{leaseTokenA, leaseTokenB, "", leaseTokenA} {
		run.daemon.answer(nil)
		want := "tail="
		if token != "" {
			run.daemon.answer(giveToken(token))
			want += token[4:8]
		}
		if _, text, failed := toolText(t, run.ask(toolCall(n, "writer", `{"path":"x"}`))); !strings.HasSuffix(text, want) || failed != (token == "") {
			t.Fatalf("call %d: %q failed=%v, want %s", n, text, failed, want)
		}
	}
	if starts := strings.Count(run.received(), `"method":"initialize"`); starts != 1 {
		t.Fatalf("the server was started again: %d", starts)
	}
}

func TestLaunchFindsATokenToolTheClientNeverListed(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.daemon.answer(giveToken(leaseTokenA))
	run.ask(helloLine)
	// "leak" is on the last page; no tools/list was sent.
	run.send(toolCall(1, "camel", `{"path":"unlisted"}`))
	if id, text, failed := toolText(t, run.next()); id != "1" || failed || !strings.HasSuffix(text, "tail=aaaa") {
		t.Fatalf("id=%s %q failed=%v", id, text, failed)
	}
	// A client that read only the first page.
	first := run.ask(`{"jsonrpc":"2.0","id":"page","method":"tools/list"}`)
	requireCleanLists(t, []string{first}, standInTools[:2])
	if _, text, failed := toolText(t, run.ask(toolCall(2, "no-such-tool", `{"text":"n","harness_lease_token":"hlt_guess"}`))); failed || text != "plain n" {
		t.Fatalf("a name the server does not list goes on as an ordinary call: %q failed=%v", text, failed)
	}
	if strings.Contains(run.received(), "hlt_guess") {
		t.Fatal("a value the AI wrote reached the server")
	}
}

func TestLaunchKeepsTheOrderBehindACallItCannotJudgeYet(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	sent := []string{
		initializedLine,
		toolCall(1, "plain", `{"text":"one"}`),
		`{"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}`,
		toolCall(2, "plain", `{"text":"two","wait":20}`),
		`{"jsonrpc":"2.0","method":"notifications/roots/list_changed"}`,
	}
	for _, line := range sent {
		run.send(line)
	}
	for range 2 {
		if _, text, _ := toolText(t, run.next()); !strings.HasPrefix(text, "plain ") {
			t.Fatalf("answer %q", text)
		}
	}
	if err := run.finish(); err != nil {
		t.Fatal(err)
	}
	var got []string
	for line := range strings.Lines(run.received()) {
		if line = strings.TrimSuffix(line, "\n"); line != helloLine && !strings.Contains(line, `"tools/list"`) {
			got = append(got, line)
		}
	}
	if !slices.Equal(got, sent) {
		t.Fatalf("server input out of order or changed\n got %q\nwant %q", got, sent)
	}
}

func TestLaunchNeverForwardsATokenToolWithoutAClearAnswer(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	bad := map[string]func(int) (int, string){
		"error":          func(int) (int, string) { return http.StatusServiceUnavailable, "the database is locked" },
		"unknown":        func(int) (int, string) { return http.StatusUnauthorized, "unknown session" },
		"no JSON":        func(int) (int, string) { return http.StatusOK, "<html>" },
		"empty":          func(int) (int, string) { return http.StatusOK, `{}` },
		"unknown action": func(int) (int, string) { return http.StatusOK, `{"action":"maybe"}` },
		"empty token":    func(int) (int, string) { return http.StatusOK, `{"action":"token","token":""}` },
	}
	check := func(what string) {
		t.Helper()
		if id, text, failed := toolText(t, run.ask(toolCall(what, "writer", `{"path":"blocked"}`))); !failed || id != fmt.Sprintf("%q", what) || !strings.Contains(text, "not run") {
			t.Errorf("%s: id=%s %q failed=%v", what, id, text, failed)
		}
		if _, text, failed := toolText(t, run.ask(toolCall(1, "plain", `{"text":"ordinary"}`))); failed || text != "plain ordinary" {
			t.Errorf("%s: ordinary tool: %q failed=%v", what, text, failed)
		}
	}
	for what, decide := range bad {
		run.daemon.answer(decide)
		check(what)
	}
	run.daemon.CloseClientConnections()
	run.daemon.Close()
	check("daemon gone")
	if strings.Contains(run.received(), "blocked") {
		t.Fatalf("a token tool ran without an answer:\n%s", run.received())
	}
}

func TestLaunchMasksTheTokenAndNothingElse(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.daemon.answer(giveToken(leaseTokenA))
	run.ask(helloLine)
	listAll(run)
	run.send(toolCall(1, "leak", `{"as":"text"}`))
	if note := run.next(); note != `{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"info","data":"saw [REDACTED] just now"}}`+"\n" {
		t.Fatalf("notification = %s", note)
	}
	if _, text, failed := toolText(t, run.next()); failed || text != "token is [REDACTED] twice [REDACTED], password=hunter2-not-ours" {
		t.Fatalf("answer = %q failed=%v", text, failed)
	}
	run.daemon.answer(giveToken(leaseTokenB))
	run.send(toolCall(2, "leak", `{"as":"error"}`))
	run.next()
	if got := run.next(); got != `{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"bad token [REDACTED]","data":["[REDACTED]",1.50]}}`+"\n" {
		t.Fatalf("error = %s", got)
	}
	if err := run.finish(); err != nil {
		t.Fatal(err)
	}
	if want := "stderr before [REDACTED] stderr after\n"; run.stderr() != want+want {
		t.Fatalf("stderr = %q", run.stderr())
	}
}

func TestLaunchTwentyCallsAtOnceKeepTheirAnswersAndTokens(t *testing.T) {
	const calls = 20
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	// No answer comes before all token calls wait: they really run at once.
	var waiting sync.WaitGroup
	waiting.Add(calls / 2)
	run.daemon.answer(func(n int) (int, string) {
		waiting.Done()
		waiting.Wait()
		return http.StatusOK, fmt.Sprintf(`{"action":"token","token":"hlt_%04x%060d"}`, n, 0)
	})
	var senders sync.WaitGroup
	var mu sync.Mutex
	for n := range calls {
		senders.Go(func() {
			line := toolCall(n, "writer", fmt.Sprintf(`{"path":"tag-%d"}`, n))
			if n%2 == 1 {
				line = toolCall(n, "plain", fmt.Sprintf(`{"text":"tag-%d","wait":%d}`, n, 5*(calls-n)))
			}
			mu.Lock()
			defer mu.Unlock()
			run.send(line)
		})
	}
	senders.Wait()
	tails := map[string]bool{}
	seen := map[string]bool{}
	for range calls {
		id, text, failed := toolText(t, run.next())
		var tail string
		if n := 0; failed || seen[id] {
			t.Fatalf("id=%s again=%v %q failed=%v", id, seen[id], text, failed)
		} else if _, err := fmt.Sscanf(text, "writer tag=tag-%d fields=true/false tail=%s", &n, &tail); err == nil {
			if id != fmt.Sprint(n) || tails[tail] {
				t.Fatalf("answer of another call: id=%s %q", id, text)
			}
			tails[tail] = true
		} else if text != "plain tag-"+id {
			t.Fatalf("answer of another call: id=%s %q", id, text)
		}
		seen[id] = true
	}
	if len(tails) != calls/2 {
		t.Fatalf("%d different tokens reached the server, want %d", len(tails), calls/2)
	}
}

func TestLaunchGoesOnWhileADecisionIsPending(t *testing.T) {
	run := startRelay(t, "suite", nil)
	run.ask(helloLine)
	listAll(run)
	release := make(chan struct{})
	run.daemon.answer(func(int) (int, string) {
		<-release
		return http.StatusOK, `{"action":"token","token":"` + leaseTokenA + `"}`
	})
	run.send(toolCall("held", "writer", `{"path":"held"}`))
	run.send(toolCall("cancelled", "writer", `{"path":"cancelled"}`))
	if _, text, failed := toolText(t, run.ask(toolCall(1, "plain", `{"text":"meanwhile"}`))); failed || text != "plain meanwhile" {
		t.Fatalf("ordinary call during a decision: %q failed=%v", text, failed)
	}
	cancelled := `{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"cancelled"}}`
	run.send(cancelled)
	if _, text, _ := toolText(t, run.ask(toolCall(2, "plain", `{"text":"after cancel"}`))); text != "plain after cancel" {
		t.Fatalf("after cancel: %q", text)
	}
	close(release)
	if id, text, failed := toolText(t, run.next()); id != `"held"` || failed || !strings.Contains(text, "tag=held") {
		t.Fatalf("the held call: id=%s %q failed=%v", id, text, failed)
	}
	// End of input: a call still being decided is delivered before the server's input closes.
	run.daemon.answer(func(int) (int, string) {
		time.Sleep(150 * time.Millisecond)
		return http.StatusOK, `{"action":"token","token":"` + leaseTokenB + `"}`
	})
	run.send(toolCall("last", "writer", `{"path":"last"}`))
	if err := run.finish(); err != nil {
		t.Fatal(err)
	}
	if id, text, failed := toolText(t, run.next()); id != `"last"` || failed || !strings.HasSuffix(text, "tail=bbbb") {
		t.Fatalf("the last call: id=%s %q failed=%v", id, text, failed)
	}
	received := run.received()
	if strings.Contains(received, `"path":"cancelled"`) || !strings.Contains(received, cancelled) {
		t.Fatalf("the cancelled call must not run, its cancellation still passes:\n%s", received)
	}
	if bytes.Contains([]byte(run.stderr()), []byte("hlt_")) {
		t.Fatalf("stderr = %q", run.stderr())
	}
}
