package httpd

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeEventSource struct {
	live                    *fakeEventSubscriber
	sawSubscriptionOnReplay bool
}

func (s *fakeEventSource) EventsAfter(context.Context, int64, int) ([]cdc.Event, error) {
	s.sawSubscriptionOnReplay = s.live.hasSubscriber()
	s.live.publish(testCDCEvent(2))
	return []cdc.Event{testCDCEvent(1)}, nil
}

func (*fakeEventSource) LatestSeq(context.Context) (int64, error) {
	return 0, nil
}

type fakeEventSubscriber struct {
	mu sync.Mutex
	fn func(cdc.Event)
}

func (s *fakeEventSubscriber) Subscribe(fn func(cdc.Event)) func() {
	s.mu.Lock()
	s.fn = fn
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		s.fn = nil
		s.mu.Unlock()
	}
}

func (s *fakeEventSubscriber) hasSubscriber() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fn != nil
}

func (s *fakeEventSubscriber) publish(e cdc.Event) {
	s.mu.Lock()
	fn := s.fn
	s.mu.Unlock()
	if fn != nil {
		fn(e)
	}
}

func TestEventsStreamSubscribesBeforeReplayAndDrainsBufferedLive(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &fakeEventSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=0", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, body = %s", resp.StatusCode, body)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("Content-Type = %q, want text/event-stream", ct)
	}
	if got := resp.Header.Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("X-Accel-Buffering = %q, want no", got)
	}

	ids := readSSEIDs(t, resp.Body, 2)
	if got, want := strings.Join(ids, ","), "1,2"; got != want {
		t.Fatalf("ids = %s, want %s", got, want)
	}
	if !src.sawSubscriptionOnReplay {
		t.Fatal("replay started before live subscription was installed")
	}
}

type reviewRunEventSource struct {
	live *fakeEventSubscriber
}

func (s *reviewRunEventSource) EventsAfter(context.Context, int64, int) ([]cdc.Event, error) {
	s.live.publish(testCDCEventWithType(2, cdc.EventReviewRunUpdated))
	return []cdc.Event{testCDCEventWithType(1, cdc.EventReviewRunCreated)}, nil
}

func (*reviewRunEventSource) LatestSeq(context.Context) (int64, error) { return 0, nil }

func TestEventsStreamForwardsReviewRunCDC(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &reviewRunEventSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=0", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	events := readSSEEventTypes(t, resp.Body, 2)
	if got, want := strings.Join(events, ","), "review_run_created,review_run_updated"; got != want {
		t.Fatalf("event types = %s, want %s", got, want)
	}
}

func TestEventsStreamRejectsInvalidAfter(t *testing.T) {
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    &fakeEventSource{live: &fakeEventSubscriber{}},
		Events: &fakeEventSubscriber{},
	}, ControlDeps{})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/events?after=nope", nil)
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
	}
	if !strings.Contains(rec.Body.String(), "INVALID_AFTER") {
		t.Fatalf("body = %s, want INVALID_AFTER", rec.Body.String())
	}
}

type resetEventSource struct {
	after int64
}

func (s *resetEventSource) EventsAfter(_ context.Context, after int64, _ int) ([]cdc.Event, error) {
	s.after = after
	return []cdc.Event{testCDCEvent(1)}, nil
}

func (*resetEventSource) LatestSeq(context.Context) (int64, error) { return 1, nil }

// A cursor ahead of head means the change_log was truncated or replaced. Such a
// client is sent to head, not to zero: replaying from zero costs it the entire
// backlog, and because every connected client is reset at the same moment, they
// stampede together. The gap is recovered from the next snapshot fetch instead.
func TestEventsStreamClampsCursorAheadOfCurrentDatabaseToHead(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &resetEventSource{}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=100", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	// resetEventSource reports a head of 1, so a cursor of 100 lands on 1.
	if got := resp.Header.Get("X-AO-Event-After"); got != "1" {
		t.Fatalf("X-AO-Event-After = %q, want 1 (head, not a replay from zero)", got)
	}

	// The replayed event (seq 1) is at the cursor, so it is not re-sent. Only a
	// genuinely newer event reaches the client — proving no backlog was replayed.
	live.publish(testCDCEvent(2))
	if ids := readSSEIDs(t, resp.Body, 1); ids[0] != "2" {
		t.Fatalf("id = %q, want 2 (history before head must not be replayed)", ids[0])
	}
	if src.after != 1 {
		t.Fatalf("EventsAfter called with %d, want head cursor 1", src.after)
	}
}

func TestEventsStreamStartsAtLatestAndRetainsCursor(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &resetEventSource{}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{CDC: src, Events: live}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=latest", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()
	if got := resp.Header.Get("X-AO-Event-After"); got != "1" {
		t.Fatalf("starting cursor = %q, want current head 1", got)
	}
	scanner := bufio.NewScanner(resp.Body)
	var cursor []string
	for scanner.Scan() {
		if scanner.Text() == "" {
			break
		}
		cursor = append(cursor, scanner.Text())
	}
	if got := strings.Join(cursor, "|"); got != "id: 1|event: cursor|data: {}" {
		t.Fatalf("initial SSE frame = %q, want ID-bearing cursor event", got)
	}
	live.publish(testCDCEvent(2))
	if ids := readSSEIDs(t, resp.Body, 1); ids[0] != "2" {
		t.Fatalf("live event id = %q, want 2", ids[0])
	}
	if src.after != 1 {
		t.Fatalf("EventsAfter called with %d, want head cursor 1", src.after)
	}
}

func TestWriteSSEEventSanitizesEventNameNewlines(t *testing.T) {
	rec := httptest.NewRecorder()
	sentSeq := int64(0)
	e := testCDCEvent(1)
	e.Type = cdc.EventType("session_updated\nid: 999\rdata: injected")

	if err := writeSSEEvent(rec, rec, e, &sentSeq); err != nil {
		t.Fatalf("writeSSEEvent: %v", err)
	}

	body := rec.Body.String()
	if strings.Contains(body, "\nid: 999") || strings.Contains(body, "\rdata: injected") {
		t.Fatalf("body contains injected SSE field: %q", body)
	}
	if !strings.Contains(body, "event: session_updated_id: 999_data: injected\n") {
		t.Fatalf("body = %q, want sanitized event name", body)
	}
}

func readSSEIDs(t *testing.T, r io.Reader, want int) []string {
	t.Helper()
	ids := make([]string, 0, want)
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "id: ") {
			ids = append(ids, strings.TrimPrefix(line, "id: "))
			if len(ids) == want {
				return ids
			}
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("read stream: %v", err)
	}
	t.Fatalf("stream ended after ids %v, want %d ids", ids, want)
	return nil
}

func readSSEEventTypes(t *testing.T, r io.Reader, want int) []string {
	t.Helper()
	types := make([]string, 0, want)
	scanner := bufio.NewScanner(r)
	var current string
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			current = strings.TrimPrefix(line, "event: ")
		case line == "":
			if current != "" {
				types = append(types, current)
				current = ""
				if len(types) == want {
					return types
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("read stream: %v", err)
	}
	t.Fatalf("stream ended after event types %v, want %d event types", types, want)
	return nil
}

// dedupeEventSource publishes a duplicate of its replay event plus a new event
// into the live channel so the dedupe path in writeSSEEvent can be exercised.
type dedupeEventSource struct {
	live *fakeEventSubscriber
}

func (s *dedupeEventSource) EventsAfter(_ context.Context, _ int64, _ int) ([]cdc.Event, error) {
	// Both published before replay returns: seq=5 duplicates the replay event;
	// seq=6 is genuinely new. After replay sentSeq=5, so seq=5 must be dropped
	// and seq=6 sent.
	s.live.publish(testCDCEvent(5))
	s.live.publish(testCDCEvent(6))
	return []cdc.Event{testCDCEvent(5)}, nil
}

func (*dedupeEventSource) LatestSeq(context.Context) (int64, error) { return 0, nil }

// TestEventsStreamDeduplicatesLiveEventOverlappingReplay verifies that a live
// event whose seq falls within the already-replayed range is silently dropped,
// so the client sees each seq exactly once.
func TestEventsStreamDeduplicatesLiveEventOverlappingReplay(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &dedupeEventSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=0", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	// Replay emits seq=5; live buffer holds seq=5 (dup) then seq=6 (new).
	// writeSSEEvent must drop seq=5 from the live drain (5 <= sentSeq=5).
	// The client must see exactly [5, 6], not [5, 5, 6].
	ids := readSSEIDs(t, resp.Body, 2)
	if got, want := strings.Join(ids, ","), "5,6"; got != want {
		t.Fatalf("ids = %s, want %s (duplicate seq was not deduped)", got, want)
	}
}

// lastEventIDSource returns a single event whose seq is calledAfter+1, letting
// the test prove EventsAfter received the cursor from Last-Event-ID by checking
// the event seq the client receives.
type lastEventIDSource struct {
	live *fakeEventSubscriber
}

func (s *lastEventIDSource) EventsAfter(_ context.Context, after int64, _ int) ([]cdc.Event, error) {
	return []cdc.Event{testCDCEvent(after + 1)}, nil
}

func (*lastEventIDSource) LatestSeq(context.Context) (int64, error) { return 8, nil }

// TestEventsStreamParsesLastEventIDHeader verifies that the Last-Event-ID
// request header is used as the replay cursor when the after query param is
// absent. The source returns after+1, so receiving seq=8 proves the cursor
// was parsed as 7.
func TestEventsStreamParsesLastEventIDHeader(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &lastEventIDSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Last-Event-ID", "7")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	// EventsAfter(after=7) returns seq=8. Receiving seq=8 proves the header
	// was parsed correctly. If the header were ignored (after=0 default),
	// EventsAfter would return seq=1 and this assertion would fail.
	ids := readSSEIDs(t, resp.Body, 1)
	if got, want := ids[0], "8"; got != want {
		t.Fatalf("id = %q, want %q (Last-Event-ID header was not used as cursor)", got, want)
	}
}

func TestEventsStreamLatestResumesFromLastEventID(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &lastEventIDSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{CDC: src, Events: live}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=latest", nil)
	req.Header.Set("Last-Event-ID", "7")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()
	if ids := readSSEIDs(t, resp.Body, 1); ids[0] != "8" {
		t.Fatalf("resumed event id = %q, want 8", ids[0])
	}
}

func TestEventsStreamNumericAfterOverridesLastEventID(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &lastEventIDSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{CDC: src, Events: live}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=4", nil)
	req.Header.Set("Last-Event-ID", "7")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()
	if ids := readSSEIDs(t, resp.Body, 1); ids[0] != "5" {
		t.Fatalf("event id = %q, want 5 from explicit cursor 4", ids[0])
	}
}

func testCDCEvent(seq int64) cdc.Event {
	return testCDCEventWithType(seq, cdc.EventSessionUpdated)
}

func testCDCEventWithType(seq int64, typ cdc.EventType) cdc.Event {
	return cdc.Event{
		Seq:       seq,
		ProjectID: "proj_1",
		SessionID: "sess_1",
		Type:      typ,
		Payload:   json.RawMessage(`{"status":"running"}`),
		CreatedAt: time.Unix(seq, 0).UTC(),
	}
}

// An idle stream sent nothing at all, which is fine on a LAN and broken behind
// a proxy: Cloudflare buffers a lone small write and has nothing to push it
// through, so a single agent reply sat unseen for over a minute while the same
// stream worked instantly over the LAN. The bulk replay always arrived because
// it is large enough to flush on its own.
//
// A periodic comment frame keeps the pipe moving and carries any buffered event
// out with it. Named heartbeats are observable to clients without changing the cursor.
func TestEventsStreamHeartbeatsWhileIdle(t *testing.T) {
	restore := eventsHeartbeatInterval
	eventsHeartbeatInterval = 50 * time.Millisecond
	defer func() { eventsHeartbeatInterval = restore }()

	live := &fakeEventSubscriber{}
	src := &fakeEventSource{live: live}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Past head, so the server clamps to head and replays nothing: the stream is
	// genuinely idle and anything that arrives can only be a heartbeat.
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=999999", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	deadline := time.Now().Add(4 * time.Second)
	seen := ""
	buf := make([]byte, 256)
	for time.Now().Before(deadline) {
		n, err := resp.Body.Read(buf)
		if err != nil {
			break
		}
		seen += string(buf[:n])
		for _, line := range strings.Split(seen, "\n") {
			if line == "event: heartbeat" {
				return
			}
		}
	}
	t.Fatalf("idle stream sent no heartbeat frame in 4s (got %q); a buffering proxy has nothing to flush an event through", seen)
}

func readSSEEvents(t *testing.T, r io.Reader, want int) []cdc.Event {
	t.Helper()
	out := make([]cdc.Event, 0, want)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(nil, 1<<20)
	var eventName, dataLine string
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			eventName = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			dataLine = strings.TrimPrefix(line, "data: ")
		case line == "":
			if eventName == "cursor" || eventName == "heartbeat" {
				eventName, dataLine = "", ""
				continue
			}
			if dataLine != "" {
				var ev cdc.Event
				if err := json.Unmarshal([]byte(dataLine), &ev); err != nil {
					t.Fatalf("unmarshal SSE event %q: %v", dataLine, err)
				}
				if eventName != "" && string(ev.Type) != eventName {
					t.Fatalf("SSE event header %q != payload type %q", eventName, ev.Type)
				}
				out = append(out, ev)
				if len(out) == want {
					return out
				}
			}
			eventName, dataLine = "", ""
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("read SSE stream: %v", err)
	}
	t.Fatalf("stream ended after %d events (%v), want %d", len(out), out, want)
	return nil
}

func TestEventsStreamDropsZeroSeqSyntheticEvents(t *testing.T) {
	live := &fakeEventSubscriber{}
	src := &resetEventSource{}
	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    src,
		Events: live,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=latest", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/events: %v", err)
	}
	defer resp.Body.Close()

	// Publish a synthetic zero-seq event, followed by a real committed seq=2 event.
	live.publish(cdc.Event{Seq: 0, SessionID: "sess_1", Type: cdc.EventType("harness.grant_updated")})
	live.publish(testCDCEventWithType(2, cdc.EventType(store.ChangeLogEventHarnessReviewUpdated)))

	got := readSSEEvents(t, resp.Body, 1)
	if got[0].Seq != 2 || got[0].Type != cdc.EventType(store.ChangeLogEventHarnessReviewUpdated) {
		t.Fatalf("got event = %+v, want seq=2 harness_review_updated", got[0])
	}
}

func TestEventsStreamReplaysInterleavedBoardAndHarnessCDCOnReconnect(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "proj-1", Path: "/tmp/proj-1", RegisteredAt: now,
	}); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	s1, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "proj-1",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/1", WorkspacePath: "/tmp/proj-1/wt1"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("seed session 1: %v", err)
	}
	s2, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "proj-1",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/2", WorkspacePath: "/tmp/proj-1/wt2"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("seed session 2: %v", err)
	}

	bc := cdc.NewBroadcaster()
	poller := cdc.NewPoller(st, bc, cdc.PollerConfig{
		Interval: 5 * time.Millisecond,
		Wake:     st.WriteReleased(),
	})
	if err := poller.SeekToHead(ctx); err != nil {
		t.Fatalf("SeekToHead: %v", err)
	}
	pollerDone := poller.Start(ctx)
	defer func() {
		cancel()
		<-pollerDone
	}()

	router := NewRouterWithControl(config.Config{}, discardLogger(), nil, APIDeps{
		CDC:    st,
		Events: bc,
	}, ControlDeps{})
	ts := httptest.NewServer(router)
	defer ts.Close()

	// Client 1 connects at head and receives live committed events promptly via Wake.
	req1, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/events?after=latest", nil)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("GET /api/v1/events?after=latest: %v", err)
	}
	defer resp1.Body.Close()

	// Read initial cursor frame before triggering writes.
	scanner1 := bufio.NewScanner(resp1.Body)
	for scanner1.Scan() {
		if scanner1.Text() == "" {
			break
		}
	}

	// 1. Native Board event on sess-1.
	s1Next := s1
	s1Next.Activity = domain.Activity{State: domain.ActivityActive, LastActivityAt: now.Add(time.Second)}
	if applied, err := st.UpdateSessionFromActivitySignal(ctx, s1Next, s1.Revision); err != nil || !applied {
		t.Fatalf("UpdateSessionFromActivitySignal s1: applied=%v err=%v", applied, err)
	}
	// 2. Harness Grant event on sess-1.
	if _, err := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: s1.ID,
		Scope:     "backend/internal/httpd/events.go",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-001",
		Phase:     "PHASE_2",
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant s1: %v", err)
	}
	// 3. Harness Review event on sess-2.
	if _, err := st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: s2.ID,
		RunID:     "run-s2-1",
		Stage:     "LINT_TEST",
		Revision:  "snap:s2rev1",
	}); err != nil {
		t.Fatalf("AcquireHarnessRun s2: %v", err)
	}

	liveEvs := readSSEEvents(t, resp1.Body, 3)
	wantLive := []struct {
		typ       cdc.EventType
		sessionID string
	}{
		{cdc.EventSessionUpdated, string(s1.ID)},
		{cdc.EventType(store.ChangeLogEventHarnessGrantUpdated), string(s1.ID)},
		{cdc.EventType(store.ChangeLogEventHarnessReviewUpdated), string(s2.ID)},
	}
	for i, w := range wantLive {
		if liveEvs[i].Type != w.typ || liveEvs[i].SessionID != w.sessionID {
			t.Fatalf("live[%d] = (%s, %s), want (%s, %s)", i, liveEvs[i].Type, liveEvs[i].SessionID, w.typ, w.sessionID)
		}
		if i > 0 && liveEvs[i].Seq <= liveEvs[i-1].Seq {
			t.Fatalf("live[%d].Seq = %d <= prev %d", i, liveEvs[i].Seq, liveEvs[i-1].Seq)
		}
	}
	_ = resp1.Body.Close()

	// Commit 3 more interleaved Board + Harness events while disconnected.
	if _, err := st.ApproveHarnessGrant(ctx, s1.ID, "ok"); err != nil {
		t.Fatalf("ApproveHarnessGrant s1: %v", err)
	}
	s2Next := s2
	s2Next.Activity = domain.Activity{State: domain.ActivityActive, LastActivityAt: now.Add(2 * time.Second)}
	if applied, err := st.UpdateSessionFromActivitySignal(ctx, s2Next, s2.Revision); err != nil || !applied {
		t.Fatalf("UpdateSessionFromActivitySignal s2: applied=%v err=%v", applied, err)
	}
	if _, err := st.MarkStale(ctx, s1.ID, "snap:s1rev2", "worktree modified"); err != nil {
		t.Fatalf("MarkStale s1: %v", err)
	}

	// Reconnect from liveEvs[0].Seq via Last-Event-ID and ?after= and verify exact replay.
	resumeFrom := liveEvs[0].Seq
	wantReplay := []struct {
		typ       cdc.EventType
		sessionID string
	}{
		{cdc.EventType(store.ChangeLogEventHarnessGrantUpdated), string(s1.ID)},
		{cdc.EventType(store.ChangeLogEventHarnessReviewUpdated), string(s2.ID)},
		{cdc.EventType(store.ChangeLogEventHarnessGrantUpdated), string(s1.ID)},
		{cdc.EventSessionUpdated, string(s2.ID)},
		{cdc.EventType(store.ChangeLogEventHarnessReviewUpdated), string(s1.ID)},
	}

	for _, mode := range []string{"Last-Event-ID", "after"} {
		url := ts.URL + "/api/v1/events?after=latest"
		if mode == "after" {
			url = ts.URL + "/api/v1/events?after=" + strconv.FormatInt(resumeFrom, 10)
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if mode == "Last-Event-ID" {
			req.Header.Set("Last-Event-ID", strconv.FormatInt(resumeFrom, 10))
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("reconnect (%s): %v", mode, err)
		}
		replayed := readSSEEvents(t, resp.Body, len(wantReplay))
		_ = resp.Body.Close()

		for i, w := range wantReplay {
			if replayed[i].Seq <= resumeFrom {
				t.Fatalf("%s replay[%d].Seq = %d <= resumeFrom %d", mode, i, replayed[i].Seq, resumeFrom)
			}
			if replayed[i].Type != w.typ || replayed[i].SessionID != w.sessionID {
				t.Fatalf("%s replay[%d] = (%s, %s), want (%s, %s)", mode, i, replayed[i].Type, replayed[i].SessionID, w.typ, w.sessionID)
			}
			if i > 0 && replayed[i].Seq <= replayed[i-1].Seq {
				t.Fatalf("%s replay[%d].Seq = %d <= prev %d", mode, i, replayed[i].Seq, replayed[i-1].Seq)
			}
		}
	}
}
