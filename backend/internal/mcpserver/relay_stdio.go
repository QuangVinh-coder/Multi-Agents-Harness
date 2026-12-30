package mcpserver

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	// serverOutputGrace bounds the wait for output of processes the server leaves behind.
	serverOutputGrace = 2 * time.Second
	maxToolPages      = 1000
)

// stdioRelay stands between an AI program and the server of a command
// connector. It takes the Harness token out of everything the AI program can
// read and puts it into the calls that need it. All other bytes pass as they are.
type stdioRelay struct {
	ctx   context.Context
	desk  *leaseDesk
	tools toolTable
	pages string // prefix of the relay's own request ids

	// toServer orders what the server reads: a cancellation never overtakes the call it cancels.
	toServer sync.Mutex
	server   io.Writer
	waiting  [][]byte // messages behind a call whose tool is not known yet
	listing  bool
	held     map[*heldCall]struct{}
	work     sync.WaitGroup

	toClient sync.Mutex
	client   io.Writer

	mu      sync.Mutex
	lists   map[string]bool            // the client's open tools/list requests
	own     map[string]chan listAnswer // the relay's own
	asked   int
	secrets [][]byte // every token sent to the server
}

type heldCall struct{ id string }

type listAnswer struct {
	fields map[string]string
	cursor string
	ok     bool
}

// runStdio runs cmd with its input and output passing through the relay. It
// ends like cmd does.
func runStdio(caller context.Context, cmd *exec.Cmd, in io.Reader, out, errOut io.Writer, desk *leaseDesk) error {
	ctx, stop := context.WithCancel(caller)
	defer stop()
	server, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	r := &stdioRelay{
		ctx: ctx, desk: desk, pages: "ao-relay-" + uuid.NewString()[:8] + "-", server: server, client: out,
		held: map[*heldCall]struct{}{}, lists: map[string]bool{}, own: map[string]chan listAnswer{},
	}
	lines, errLines := &lineWriter{relay: r}, &maskWriter{relay: r, out: errOut}
	cmd.Stdout, cmd.Stderr = lines, errLines
	cmd.WaitDelay = serverOutputGrace
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() {
		r.readClient(in)
		_ = server.Close()
	}()
	err = cmd.Wait()
	stop()
	lines.flush()
	errLines.flush()
	r.toClient.Lock() // a decision that comes now has no reader any more
	r.client = io.Discard
	r.toClient.Unlock()
	var exit *exec.ExitError
	if errors.As(err, &exit) || caller.Err() != nil {
		return err
	}
	return nil // the server ended well; a process it left behind does not count
}

// readClient passes on the AI program's messages until its input ends.
func (r *stdioRelay) readClient(in io.Reader) {
	reader := bufio.NewReaderSize(in, 64<<10)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			r.fromClient(line)
		}
		if err != nil {
			break
		}
	}
	// Calls still being decided go out before the server's input closes.
	done := make(chan struct{})
	go func() {
		r.work.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(relayDrain):
	case <-r.ctx.Done():
	}
}

func bytesTrimRight(line []byte) []byte { return bytes.TrimRight(line, " \t\r\n") }

// envelope reads the outer members of a JSON-RPC message. Anything else (text,
// an array of messages, broken JSON) is not the relay's business.
func envelope(line []byte) ([]member, bool) {
	from := skipSpace(line, 0)
	if from >= len(line) || line[from] != '{' {
		return nil, false
	}
	members, ok := objectMembers(line, span{from, len(bytesTrimRight(line))})
	if !ok {
		return nil, false
	}
	return members, true
}

// idOf returns a message's id as a key for comparing: two spellings of one string are one id.
func idOf(line []byte, message []member, key string) (string, bool) {
	at, found := find(message, key)
	if !found {
		return "", false
	}
	if value, isText := text(line, at); isText {
		return strconv.Quote(value), true
	}
	return string(line[at.from:at.to]), true
}

func (r *stdioRelay) fromClient(line []byte) {
	message, ok := envelope(line)
	methodAt, asks := find(message, "method")
	method, _ := text(line, methodAt)
	r.toServer.Lock()
	defer r.toServer.Unlock()
	switch {
	case ok && method == "notifications/cancelled":
		r.drop(line, message)
	case len(r.waiting) > 0 && (asks || !ok):
		// The order stays. Answers to the server pass: it may need one to go on.
		r.waiting = append(r.waiting, line)
		return
	}
	r.pass(line, message, method, false)
}

// drop forgets the call a cancellation names, if the server has not got it yet.
func (r *stdioRelay) drop(line []byte, message []member) {
	params, _ := find(message, "params")
	members, _ := objectMembers(line, params)
	id, found := idOf(line, members, "requestId")
	if !found {
		return
	}
	for call := range r.held {
		if call.id == id {
			delete(r.held, call)
		}
	}
	r.waiting = slices.DeleteFunc(r.waiting, func(waiting []byte) bool {
		message, _ := envelope(waiting)
		waitingID, found := idOf(waiting, message, "id")
		return found && waitingID == id
	})
}

// pass sends one message on. listed says that the server's tool list was just
// read, so a name it does not hold is an ordinary tool. Callers hold toServer.
func (r *stdioRelay) pass(line []byte, message []member, method string, listed bool) {
	id, hasID := idOf(line, message, "id")
	switch {
	case method == "tools/list" && hasID:
		r.mu.Lock()
		r.lists[id] = true
		r.mu.Unlock()
	case method == "tools/call":
		field, known := r.tools.lookup(callTarget(line, message))
		if !known && !listed {
			r.waiting = append(r.waiting, line)
			if !r.listing {
				r.listing = true
				r.work.Go(r.listTools)
			}
			return
		}
		at, _ := find(message, "id")
		rawID := json.RawMessage(bytes.Clone(line[at.from:at.to]))
		line = withoutTokenFields(line, message)
		if field != "" && hasID {
			call := &heldCall{id: id}
			r.held[call] = struct{}{}
			r.work.Go(func() { r.decide(call, rawID, field, line) })
			return
		}
	}
	_, _ = r.server.Write(line)
}

// decide asks the daemon about one call of a token tool and acts on the answer.
func (r *stdioRelay) decide(call *heldCall, id json.RawMessage, field string, line []byte) {
	decision, err := r.desk.decide(r.ctx)
	refusal := ""
	switch {
	case err != nil:
		refusal = "The tool was not run: " + err.Error() + ", and this tool needs its authorization. Tools that need none keep working."
	case decision.Action == "refuse":
		refusal = decision.Message
	case decision.Action == "token":
		r.keepSecret(decision.Token) // before the server can repeat it
		line = withToken(line, field, decision.Token)
	}
	r.toServer.Lock()
	_, wanted := r.held[call]
	delete(r.held, call)
	if wanted && refusal == "" {
		_, _ = r.server.Write(line)
	}
	r.toServer.Unlock()
	if wanted && refusal != "" {
		_ = r.writeClient(toolError(id, refusal))
	}
}

func (r *stdioRelay) keepSecret(token string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !slices.ContainsFunc(r.secrets, func(s []byte) bool { return string(s) == token }) {
		r.secrets = append(slices.Clip(r.secrets), []byte(token))
	}
}

func (r *stdioRelay) writeClient(line []byte) error {
	r.toClient.Lock()
	defer r.toClient.Unlock()
	_, err := r.client.Write(line)
	return err
}

// listTools reads the server's whole tool list on the relay's own account, for
// a client that calls a tool it never listed, then lets the waiting messages go.
func (r *stdioRelay) listTools() {
	for range 3 { // again when the list changes meanwhile
		version := r.tools.currentVersion()
		if !r.readPages() {
			break // no list to go by: the calls pass as ordinary ones this time
		}
		if r.tools.markComplete(version); r.tools.currentVersion() == version {
			break
		}
	}
	r.toServer.Lock()
	defer r.toServer.Unlock()
	waiting := r.waiting
	r.waiting, r.listing = nil, false
	for _, line := range waiting {
		message, _ := envelope(line)
		at, _ := find(message, "method")
		method, _ := text(line, at)
		r.pass(line, message, method, true)
	}
}

func (r *stdioRelay) readPages() bool {
	cursor := ""
	for range maxToolPages {
		r.mu.Lock()
		r.asked++
		id := r.pages + strconv.Itoa(r.asked)
		answer := make(chan listAnswer, 1)
		r.own[strconv.Quote(id)] = answer
		r.mu.Unlock()
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": "tools/list", "params": params})
		if err != nil {
			return false
		}
		r.toServer.Lock()
		_, err = r.server.Write(append(line, '\n'))
		r.toServer.Unlock()
		if err != nil {
			return false
		}
		select {
		case page := <-answer:
			if !page.ok {
				return false
			}
			r.tools.learn(page.fields)
			if page.cursor == "" || page.cursor == cursor {
				return true
			}
			cursor = page.cursor
		case <-r.ctx.Done():
			return false
		}
	}
	return false
}

// fromServer passes one line of the server on to the AI program.
func (r *stdioRelay) fromServer(line []byte) error {
	r.mu.Lock()
	expects := len(r.lists) > 0 || len(r.own) > 0
	r.mu.Unlock()
	if expects || bytes.Contains(line, []byte("list_changed")) {
		var mine bool
		if line, mine = r.readServer(line); mine {
			return nil
		}
	}
	return r.writeClient(r.mask(line))
}

// readServer looks for answers to tools/list. mine means the relay asked itself.
func (r *stdioRelay) readServer(line []byte) (out []byte, mine bool) {
	message, ok := envelope(line)
	if !ok {
		return line, false
	}
	methodAt, asks := find(message, "method")
	if method, _ := text(line, methodAt); method == "notifications/tools/list_changed" {
		r.tools.forget()
		return line, false
	}
	id, _ := idOf(line, message, "id")
	r.mu.Lock()
	answer := r.own[id]
	delete(r.own, id)
	listed := r.lists[id] && !asks
	if listed {
		delete(r.lists, id)
	}
	r.mu.Unlock()
	if answer == nil && !listed {
		return line, false
	}
	result, _ := find(message, "result")
	fields, edits, cursor, ok := readToolList(line, result)
	if answer != nil {
		answer <- listAnswer{fields: fields, cursor: cursor, ok: ok}
		return nil, true
	}
	if ok {
		r.tools.learn(fields)
	}
	return apply(line, edits), false
}

// mask replaces every token this relay sent to the server. It masks nothing else.
func (r *stdioRelay) mask(b []byte) []byte {
	r.mu.Lock()
	secrets := r.secrets
	r.mu.Unlock()
	for _, secret := range secrets {
		if bytes.Contains(b, secret) {
			b = bytes.ReplaceAll(b, secret, []byte(redacted))
		}
	}
	return b
}

// lineWriter hands the server's output to the relay line by line.
type lineWriter struct {
	relay   *stdioRelay
	pending []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	for rest := p; len(rest) > 0; {
		end := bytes.IndexByte(rest, '\n') + 1
		if end == 0 {
			w.pending = append(w.pending, rest...)
			break
		}
		line := rest[:end]
		if len(w.pending) > 0 {
			line = append(w.pending, line...)
			w.pending = nil
		}
		if err := w.relay.fromServer(line); err != nil {
			return 0, err
		}
		rest = rest[end:]
	}
	return len(p), nil
}

// flush passes on a last line without an end.
func (w *lineWriter) flush() {
	if len(w.pending) > 0 {
		_ = w.relay.fromServer(w.pending)
	}
}

// maskWriter passes the server's stderr on as it comes. It keeps back only what
// may be the first half of a token.
type maskWriter struct {
	relay *stdioRelay
	out   io.Writer
	held  []byte
}

func (w *maskWriter) Write(p []byte) (int, error) {
	b := w.relay.mask(append(w.held, p...))
	keep := w.relay.tokenStart(b)
	w.held = bytes.Clone(b[len(b)-keep:])
	if _, err := w.out.Write(b[:len(b)-keep]); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (w *maskWriter) flush() {
	if len(w.held) > 0 {
		_, _ = w.out.Write(w.held)
	}
}

// tokenStart returns how many bytes at the end of b may begin a token.
func (r *stdioRelay) tokenStart(b []byte) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	longest := 0
	for _, secret := range r.secrets {
		for n := min(len(secret)-1, len(b)); n > longest; n-- {
			if bytes.HasSuffix(b, secret[:n]) {
				longest = n
			}
		}
	}
	return longest
}
