// Package secretredact masks secrets before text leaves the daemon through
// command output, batch traces, evidence files, or logs. Values registered in
// this process are found by what they are, raw or encoded, whole or in pieces,
// whatever a tool put between them. A few patterns also recognize credentials
// that nobody registered, by the words before them; such a value is masked
// everywhere in the same text. The package depends only on the standard library
// so any package can use it.
package secretredact

import (
	"errors"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
)

const (
	// Placeholder replaces every masked secret.
	Placeholder = "[REDACTED]"
	// Lookahead is how much text past a cut point a caller must keep so that a
	// secret crossing the cut is still recognized as a whole (see Prefix).
	Lookahead = 64 << 10

	minSecretLen     = 6
	minNumericSecret = 8
	minSecretLineLen = 16
)

// trivialValues are settings that often sit under a sensitive-looking name.
// Masking them would only damage ordinary output.
var trivialValues = map[string]bool{
	"enabled": true, "disabled": true, "default": true, "undefined": true,
	"localhost": true, "production": true, "development": true, "required": true, "optional": true,
}

var registry struct {
	mu   sync.Mutex
	refs map[string]int
	// finder is replaced as a whole, so masking never waits on the lock. It is
	// nil while nothing is registered.
	finder atomic.Pointer[finder]
}

// Register masks values, in raw and encoded form, until the returned function
// is called. Registrations are counted: two runs holding the same value do not
// unmask each other. Values too short or generic to be secrets are ignored.
// The returned function is never nil and is safe to call more than once.
func Register(values ...string) (release func()) {
	var kept []string
	for _, value := range values {
		kept = append(kept, registrable(value)...)
	}
	if len(kept) == 0 {
		return func() {}
	}
	adjust(kept, 1)
	var once sync.Once
	return func() { once.Do(func() { adjust(kept, -1) }) }
}

func adjust(values []string, delta int) {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	if registry.refs == nil {
		registry.refs = make(map[string]int)
	}
	changed := false
	for _, value := range values {
		before := registry.refs[value]
		after := before + delta
		if after <= 0 {
			delete(registry.refs, value)
		} else {
			registry.refs[value] = after
		}
		changed = changed || (before > 0) != (after > 0)
	}
	if !changed {
		return
	}
	if len(registry.refs) == 0 {
		registry.finder.Store(nil)
		return
	}
	registry.finder.Store(newFinder(slices.Collect(maps.Keys(registry.refs)), true))
}

// registrable returns value and those parts of it that are secret on their own:
// the lines of a private key, which tools usually print one at a time, and the
// credentials inside an address or a connection string.
func registrable(value string) []string {
	value = strings.TrimSpace(value)
	if isTrivial(value) {
		return nil
	}
	out := []string{value}
	lines := value
	if strings.Contains(value, "-----BEGIN") {
		lines = strings.ReplaceAll(value, `\n`, "\n") // a key that a setting holds on one line
	}
	if strings.Contains(lines, "\n") {
		for line := range strings.Lines(lines) {
			if line = strings.TrimSpace(line); len(line) >= minSecretLineLen && !strings.HasPrefix(line, "-----") {
				out = append(out, line)
			}
		}
	}
	for _, secret := range embeddedSecrets(value) {
		if secret = strings.TrimSpace(secret); !isTrivial(secret) && secret != value {
			out = append(out, secret)
		}
	}
	return out
}

func isTrivial(value string) bool {
	return len(value) < minSecretLen || trivialValues[strings.ToLower(value)] || strings.Contains(Placeholder, value) ||
		len(value) < minNumericSecret && strings.Trim(value, "0123456789.") == ""
}

// span is one masked byte range. repl is empty for the plain Placeholder.
type span struct {
	start, end int
	repl       string
}

func (s span) text() string {
	if s.repl != "" {
		return s.repl
	}
	return Placeholder
}

// findSpans returns the masked ranges of text, sorted and without overlaps.
func findSpans(text string) []span {
	var r redactor
	found := patternSpans(text)
	r.learn(text, found)
	return r.spans(text, found)
}

// spans adds the copies of known values to found, the pattern matches in text,
// and returns all masked ranges, sorted and without overlaps.
func (r *redactor) spans(text string, found []span) []span {
	var finders []*finder
	if registered := registry.finder.Load(); registered != nil {
		finders = append(finders, registered)
	}
	if len(r.values) > 0 {
		if r.finder == nil {
			r.finder = newFinder(r.values, false)
		}
		finders = append(finders, r.finder)
	}
	spans := appendKnown(slices.Clone(found), finders, text)
	if len(spans) < 2 {
		return spans
	}
	slices.SortFunc(spans, func(a, b span) int {
		if a.start != b.start {
			return a.start - b.start
		}
		return b.end - a.end
	})
	merged := spans[:1]
	for _, next := range spans[1:] {
		last := &merged[len(merged)-1]
		if next.start < last.end {
			last.end = max(last.end, next.end)
			continue
		}
		merged = append(merged, next)
	}
	return merged
}

// String masks every secret in text and returns text itself when there is none.
func String(text string) string {
	return render(text, len(text), findSpans(text))
}

// Bytes is String for a byte slice. It returns p itself when nothing is masked.
func Bytes(p []byte) []byte {
	text := string(p)
	spans := findSpans(text)
	if len(spans) == 0 {
		return p
	}
	return []byte(render(text, len(text), spans))
}

// Prefix masks text and returns what its first limit bytes became, at most
// limit bytes long. A secret crossing the limit is masked as a whole, provided
// text continues for up to Lookahead bytes past it. truncated reports whether
// anything was cut off.
func Prefix(text string, limit int) (out string, truncated bool) {
	cut := min(max(limit, 0), len(text))
	out = render(text, cut, findSpans(text))
	if len(out) > limit {
		return out[:max(limit, 0)], true
	}
	return out, cut < len(text)
}

// render writes text[:limit] with spans masked. A span that starts before the
// limit is written as one whole placeholder.
func render(text string, limit int, spans []span) string {
	if len(spans) == 0 {
		return text[:limit]
	}
	var b strings.Builder
	pos := 0
	for _, s := range spans {
		if s.start >= limit {
			break
		}
		b.WriteString(text[pos:s.start])
		b.WriteString(s.text())
		pos = s.end
	}
	if pos < limit {
		b.WriteString(text[pos:limit])
	}
	return b.String()
}

// Error masks secrets in err's message. errors.Is still matches the original,
// but it cannot be unwrapped, so the raw message stays out of reach.
func Error(err error) error {
	if err == nil {
		return nil
	}
	message := err.Error()
	masked := String(message)
	if masked == message {
		return err
	}
	return redactedError{message: masked, cause: err}
}

type redactedError struct {
	message string
	cause   error
}

func (e redactedError) Error() string { return e.message }

func (e redactedError) Is(target error) bool { return errors.Is(e.cause, target) }
