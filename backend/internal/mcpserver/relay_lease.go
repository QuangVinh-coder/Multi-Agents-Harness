package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	snakeTokenField = "harness_lease_token"
	camelTokenField = "harnessLeaseToken"
	redacted        = "[REDACTED]"

	decisionTimeout = 10 * time.Second
	maxDecisionBody = 64 << 10
)

func isTokenField(name string) bool { return name == snakeTokenField || name == camelTokenField }

// leaseDesk asks the daemon what to do with a call of a tool that takes the
// Harness token. The daemon decides at every call; nothing is remembered here.
type leaseDesk struct {
	url, authorization string
	client             *http.Client
}

type callDecision struct {
	Action  string `json:"action"`
	Token   string `json:"token"`
	Message string `json:"message"`
}

func newLeaseDesk(launchURL, authorization string) *leaseDesk {
	return &leaseDesk{
		url: strings.TrimSuffix(launchURL, "/launch") + "/lease", authorization: authorization,
		client: &http.Client{
			Timeout:       decisionTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

func (d *leaseDesk) decide(ctx context.Context) (callDecision, error) {
	var out callDecision
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.url, http.NoBody)
	if err != nil {
		return out, err
	}
	if d.authorization != "" {
		req.Header.Set("Authorization", d.authorization)
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return out, errors.New("the Harness cannot be reached")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxDecisionBody))
	_ = resp.Body.Close()
	switch {
	case err != nil:
		return out, errors.New("the Harness did not finish its answer")
	case resp.StatusCode != http.StatusOK:
		return out, fmt.Errorf("the Harness answered %s: %.300s", resp.Status, strings.TrimSpace(string(body)))
	case json.Unmarshal(body, &out) != nil:
		return callDecision{}, errors.New("the Harness gave an answer that cannot be read")
	}
	switch {
	case out.Action == "forward", out.Action == "refuse", out.Action == "token" && out.Token != "":
		return out, nil
	}
	return callDecision{}, errors.New("the Harness gave no decision")
}

// toolError answers a call the server never sees, as a failed tool run the AI can read.
func toolError(id json.RawMessage, message string) []byte {
	body, _ := json.Marshal(mcpResponse{JSONRPC: "2.0", ID: id, Result: map[string]any{
		"content": []any{map[string]any{"type": "text", "text": message}}, "isError": true,
	}})
	return append(body, '\n')
}

// toolTable remembers which field each tool declares for the token: one of the
// two names, or "" for an ordinary tool.
type toolTable struct {
	mu       sync.Mutex
	fields   map[string]string
	complete bool
	version  int
}

func (t *toolTable) lookup(name string) (field string, known bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	field, known = t.fields[name]
	return field, known || t.complete
}

func (t *toolTable) learn(fields map[string]string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.fields == nil {
		t.fields = map[string]string{}
	}
	for name, field := range fields {
		t.fields[name] = field
	}
}

func (t *toolTable) forget() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.fields, t.complete = nil, false
	t.version++
}

func (t *toolTable) currentVersion() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.version
}

// markComplete says every page was read, unless the list changed meanwhile.
func (t *toolTable) markComplete(version int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.complete = t.version == version
}

// readToolList finds the tools of a tools/list result, what each declares, the
// edits that take the two names out of the schemas, and the next page.
func readToolList(line []byte, result span) (fields map[string]string, edits []edit, cursor string, ok bool) {
	members, ok := objectMembers(line, result)
	if !ok {
		return nil, nil, "", false
	}
	if at, found := find(members, "nextCursor"); found {
		cursor, _ = text(line, at)
	}
	at, _ := find(members, "tools")
	tools, ok := arrayElements(line, at)
	if !ok {
		return nil, nil, "", false
	}
	fields = map[string]string{}
	for _, tool := range tools {
		parts, ok := objectMembers(line, tool)
		if !ok {
			continue
		}
		nameAt, _ := find(parts, "name")
		name, _ := text(line, nameAt)
		declared := map[string]bool{}
		for _, part := range parts {
			if part.key != "inputSchema" {
				continue
			}
			schema, _ := objectMembers(line, part.value)
			for _, entry := range schema {
				switch entry.key {
				case "properties":
					properties, _ := objectMembers(line, entry.value)
					edits = append(edits, cut(spans(properties), func(i int) bool {
						drop := isTokenField(properties[i].key)
						declared[properties[i].key] = declared[properties[i].key] || drop
						return drop
					})...)
				case "required":
					names, _ := arrayElements(line, entry.value)
					edits = append(edits, cut(names, func(i int) bool {
						one, _ := text(line, names[i])
						return isTokenField(one)
					})...)
				}
			}
		}
		switch {
		case declared[snakeTokenField]:
			fields[name] = snakeTokenField
		case declared[camelTokenField]:
			fields[name] = camelTokenField
		default:
			fields[name] = ""
		}
	}
	return fields, edits, cursor, true
}

// callTarget names the tool of a tools/call message.
func callTarget(line []byte, message []member) string {
	params, _ := find(message, "params")
	members, _ := objectMembers(line, params)
	at, _ := find(members, "name")
	name, _ := text(line, at)
	return name
}

// withoutTokenFields cuts both names out of the arguments of a tools/call.
func withoutTokenFields(line []byte, message []member) []byte {
	var edits []edit
	for _, top := range message {
		if top.key != "params" {
			continue
		}
		params, _ := objectMembers(line, top.value)
		for _, param := range params {
			if param.key != "arguments" {
				continue
			}
			arguments, _ := objectMembers(line, param.value)
			edits = append(edits, cut(spans(arguments), func(i int) bool { return isTokenField(arguments[i].key) })...)
		}
	}
	return apply(line, edits)
}

// withToken puts the token into the declared field of a tools/call whose
// arguments hold neither name.
func withToken(line []byte, field, token string) []byte {
	entry := `"` + field + `":"` + token + `"`
	message, _ := objectMembers(line, span{skipSpace(line, 0), len(bytesTrimRight(line))})
	at, _ := find(message, "params")
	params, ok := objectMembers(line, at)
	if !ok {
		return line
	}
	arguments, found := find(params, "arguments")
	if !found {
		return insertMember(line, at, params, `"arguments":{`+entry+`}`)
	}
	if members, isObject := objectMembers(line, arguments); isObject {
		return insertMember(line, arguments, members, entry)
	}
	if string(line[arguments.from:arguments.to]) == "null" {
		return apply(line, []edit{{arguments, "{" + entry + "}"}})
	}
	return line // not arguments a tool can take: the server says so
}

func insertMember(line []byte, object span, members []member, entry string) []byte {
	if len(members) == 0 {
		return apply(line, []edit{{span{object.from + 1, object.from + 1}, entry}})
	}
	end := members[len(members)-1].to
	return apply(line, []edit{{span{end, end}, "," + entry}})
}
