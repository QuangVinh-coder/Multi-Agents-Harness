package secretredact

import (
	"net/url"
	"slices"
	"strings"
)

const (
	// maxSpreadValues bounds how many unregistered values are looked for in one
	// text, because each of them costs a scan of the whole text.
	maxSpreadValues = 32
	// minSpreadLen is how long an unregistered value must be to be looked for
	// elsewhere; minSpreadNoDigit applies when it holds no digit.
	minSpreadLen     = 8
	minSpreadNoDigit = 16
	// strongSymbols stand in passwords, and hardly ever in names or paths.
	strongSymbols = "!@#$%^&*+=~"
)

// redactor masks one text, or several texts that belong together. It knows the
// credentials that patterns recognized anywhere in them, so that a copy without
// a telling context, wrapped or shortened, is masked as well. It lives for one
// call; nothing it learns reaches the registry.
type redactor struct {
	seen   map[string]bool // what patterns found, also what is too ordinary to look for
	values []string
	finder *finder // finds values; made when it is needed
}

func (r *redactor) mask(text string) string {
	return render(text, len(text), r.spans(text, patternSpans(text)))
}

// learn remembers the credentials that patterns found in text.
func (r *redactor) learn(text string, found []span) {
	for _, s := range found {
		if s.repl != "" || s.end-s.start > Lookahead {
			continue // a JSON number, or more text than any credential has
		}
		value := text[s.start:s.end]
		r.add(value)
		// What stands below the first line may be another token after all.
		if v := unwrap(value, `\\`); len(v.cuts) > 0 {
			r.add(v.text)
			r.add(v.text[:v.cuts[0].at])
		}
	}
}

// add remembers value, also without the punctuation or URL encoding that its
// context may have added to it.
func (r *redactor) add(value string) {
	value = strings.TrimSpace(value)
	if r.seen[value] {
		return
	}
	if r.seen == nil {
		r.seen = make(map[string]bool)
	}
	r.seen[value] = true
	candidates := []string{value, strings.TrimRight(value, ".,:;!?)}]")}
	if decoded, err := url.PathUnescape(value); err == nil {
		candidates = append(candidates, decoded)
	}
	for _, candidate := range candidates {
		if len(r.values) < maxSpreadValues && spreadable(candidate) && !slices.Contains(r.values, candidate) {
			r.values, r.finder = append(r.values, candidate), nil
		}
	}
}

// spreadable reports whether value is distinctive enough to be masked wherever
// it stands. A pattern can also catch a word, a number, a path, or a piece of
// source code; masking every copy of those would ruin an ordinary text.
func spreadable(value string) bool {
	if len(value) < minSpreadLen || isTrivial(value) || strings.Contains(value, Placeholder) ||
		strings.ContainsAny(value, " \t\r\n\"") || strings.Contains(value, "://") || isPathLike(value) {
		return false
	}
	const digits = "0123456789"
	if strings.Trim(value, digits+".,-/:%") == "" {
		return false // a number, date, or version
	}
	// $env:DB_PASS, ${DB_PASS}, %DB_PASS%, @password, args[0], and getPassword()
	// refer to a value.
	hasSymbol := strings.ContainsAny(value[1:], strongSymbols)
	if strings.ContainsAny(value[:1], "$%@") && isReference(value) || strings.ContainsAny(value, "()[]{}<>") && !hasSymbol {
		return false
	}
	if strings.ContainsAny(value, digits) {
		return true
	}
	if isPlainWord(value) {
		// Letters alone count only in the length and shape of a random token.
		return len(value) >= 24 && !strings.ContainsAny(value, "-_/.'")
	}
	return len(value) >= minSpreadNoDigit && hasSymbol
}

// isReference reports a variable name behind a leading $, %, or @.
func isReference(value string) bool {
	name := strings.Trim(value[1:], "{}%:()")
	for i := 0; i < len(name); i++ {
		if !isAlnum(name[i]) && strings.IndexByte("_.:-", name[i]) < 0 {
			return false
		}
	}
	return true
}
