package secretredact

import "strings"

const (
	// maxBackslashRun bounds how many backslashes a quote can be escaped with,
	// which keeps matching linear on text that is mostly backslashes.
	maxBackslashRun = 64
	// minBelowLen is how long a token on the line after its keyword must be,
	// and minRestLen a line that continues one, to be told from other text.
	minBelowLen = 16
	minRestLen  = 40
)

// proseWords follow "bearer", "authorization:", or "password:" in ordinary
// sentences and type declarations, where they are not a credential.
var proseWords = wordSet(`
	token tokens auth authentication authorization authorized unauthorized scheme schemes header headers
	credential credentials realm format type value values string text any bool boolean number undefined null nil none
	empty missing required optional invalid valid incorrect correct wrong expired revoked unknown unset set changed
	updated reset rejected accepted denied allowed granted enabled disabled passed failed success error errors true
	false yes hidden masked redacted omitted unavailable unsupported supported mismatch match matches protected
	strength policy field input prompt length hash hashed encrypted plaintext default change confirm confirmation
	password passwords username user here below above only access basic bearer digest`)

var nullishValues = wordSet(`null nil none true false undefined`)

// authSchemes are followed by a credential in an Authorization header.
// The value reports schemes that carry a parameter list instead of one token.
var authSchemes = map[string]bool{
	"bearer": false, "basic": false, "token": false, "apikey": false, "api-key": false, "key": false,
	"negotiate": false, "ntlm": false, "dpop": false, "sharedkey": false, "sharedaccesssignature": false,
	"digest": true, "hawk": true, "oauth": true, "signature": true, "aws4-hmac-sha256": true,
}

// patternSpans finds credentials recognizable by their surroundings alone.
func patternSpans(text string) []span {
	var spans []span
	for i := 0; i < len(text); i++ {
		var (
			s  span
			ok bool
		)
		switch text[i] | 0x20 {
		case 'h':
			s, ok = leaseTokenSpan(text, i)
		case ':':
			s, ok = userinfoSpan(text, i)
		case 'b':
			s, ok = bearerSpan(text, i)
		case 'a':
			s, ok = authorizationSpan(text, i)
		case 'p':
			s, ok = passwordSpan(text, i)
		}
		if ok && s.end > s.start {
			if s.repl == "" {
				s.end = continued(text, s.end)
			}
			spans = append(spans, s)
			i = s.end - 1
		}
	}
	return spans
}

// lineBelow returns where text goes on after a line break at text[i:], or -1
// when more follows on the line.
func lineBelow(text string, i int) int {
	if end, broken := reading(`\\`).gapAt(text, i); broken && end < len(text) {
		return end
	}
	return -1
}

// tokenBelow matches the token below a keyword that ends its line at text[i:],
// or has room there for only one or two characters of the token. Consoles move
// a word down that does not fit into the line.
func tokenBelow(text string, i int) (span, bool) {
	if end := wordEnd(text, i); end == i+1 || end == i+2 {
		return span{start: i, end: end}, continued(text, end) > end
	}
	start := lineBelow(text, i)
	if start < 0 {
		return span{}, false
	}
	end := wordEnd(text, start)
	return span{start: start, end: end}, onlyToken(text[start:end], minBelowLen)
}

// continued returns where a credential ends that reaches at least to text[end:].
// Consoles cut a word that is longer than a line, over as many lines as it takes.
func continued(text string, end int) int {
	for {
		start := lineBelow(text, end)
		if start < 0 {
			return end
		}
		next := wordEnd(text, start)
		if !onlyToken(text[start:next], minRestLen) {
			return end
		}
		end = next
	}
}

// leaseTokenSpan matches a Harness lease token (hlt_...).
func leaseTokenSpan(text string, i int) (span, bool) {
	const prefix = "hlt_"
	if !strings.HasPrefix(text[i:], prefix) {
		return span{}, false
	}
	end := i + len(prefix)
	for end < len(text) && isAlnum(text[end]) {
		end++
	}
	return span{start: i, end: end}, end-i >= len(prefix)+8
}

// userinfoSpan matches the password in scheme://user:password@host.
func userinfoSpan(text string, i int) (span, bool) {
	if !strings.HasPrefix(text[i:], "://") {
		return span{}, false
	}
	start := i + 3
	end := start
	for end < len(text) && text[end] > ' ' && !strings.ContainsRune("/?#\"'`<>\\", rune(text[end])) {
		end++
	}
	at := strings.LastIndexByte(text[start:end], '@')
	if at < 0 {
		return span{}, false
	}
	end = start + at
	if colon := strings.IndexByte(text[start:end], ':'); colon >= 0 {
		start += colon + 1
		return span{start: start, end: end}, start < end && text[start:end] != Placeholder
	}
	// https://<token>@host has no user name.
	return span{start: start, end: end}, end-start >= 20 && !isPlainWord(text[start:end])
}

// bearerSpan matches "Bearer <token>" outside an Authorization header.
func bearerSpan(text string, i int) (span, bool) {
	const key = "bearer"
	if !hasFold(text, i, key) {
		return span{}, false
	}
	start := skipBlank(text, i+len(key), true)
	end := wordEnd(text, start)
	word := text[start:end]
	if start == i+len(key) && word != "" {
		return span{}, false
	}
	if len(word) < 3 {
		return tokenBelow(text, start)
	}
	for _, param := range []string{"realm=", "error=", "scope=", "error_description=", "error_uri="} {
		// WWW-Authenticate: Bearer realm="..." describes a challenge.
		if hasFold(word, 0, param) {
			return span{}, false
		}
	}
	return span{start: start, end: end}, plausible(word, text[end:])
}

// authorizationSpan matches the credential of an Authorization header in a raw
// request, a JSON or Go header dump, or a command line.
func authorizationSpan(text string, i int) (span, bool) {
	const key = "authorization"
	if !hasFold(text, i, key) {
		return span{}, false
	}
	a, ok := parseAssignment(text, i, i+len(key), true)
	if !ok {
		return span{}, false
	}
	start, end, ok := credentialRange(text[:a.end], a.start, a.quoted)
	if !ok {
		schemeEnd := wordEnd(text, a.start)
		if _, known := authSchemes[strings.ToLower(text[a.start:schemeEnd])]; !known {
			schemeEnd = a.start
		}
		return tokenBelow(text, skipBlank(text, schemeEnd, true))
	}
	return span{start: start, end: end}, ok
}

// credentialRange locates the credential in header value text[start:].
func credentialRange(text string, start int, whole bool) (int, int, bool) {
	firstEnd := wordEnd(text, start)
	first := text[start:firstEnd]
	second := skipBlank(text, firstEnd, true)
	secondEnd := wordEnd(text, second)
	params, known := authSchemes[strings.ToLower(first)]
	switch {
	case known && params && strings.Contains(text[second:], "="):
		return second, len(text), true
	case known:
		if whole && plausible(text[second:secondEnd], text[secondEnd:]) {
			return second, len(text), true
		}
		return second, secondEnd, plausible(text[second:secondEnd], text[secondEnd:])
	case strongToken(first):
		return start, firstEnd, true
	default:
		return second, secondEnd, strongToken(text[second:secondEnd])
	}
}

// passwordSpan matches Password=, Pwd=, "password": and similar assignments.
func passwordSpan(text string, i int) (span, bool) {
	var key string
	for _, candidate := range []string{"password", "passphrase", "passwd", "pwd"} {
		if hasFold(text, i, candidate) {
			key = candidate
			break
		}
	}
	if key == "" {
		return span{}, false
	}
	a, ok := parseAssignment(text, i, i+len(key), false)
	if !ok {
		return span{}, false
	}
	value := text[a.start:a.end]
	if value == "" && !a.quoted {
		return tokenBelow(text, a.start)
	}
	// An environment dump lists the working directory as PWD=/some/path.
	if value == "" || strings.HasPrefix(value, Placeholder) || key == "pwd" && !a.connection && isPathLike(value) {
		return span{}, false
	}
	masked := span{start: a.start, end: a.end}
	if a.quoted {
		return masked, true
	}
	if nullishValues[strings.ToLower(value)] {
		return span{}, false
	}
	if a.keyQuote != "" && a.sep == ':' {
		// An unquoted JSON value: keep the document valid by quoting the mask.
		end := a.start
		for end < a.end && strings.IndexByte("0123456789+-.eE", text[end]) >= 0 {
			end++
		}
		return span{start: a.start, end: end, repl: a.keyQuote + Placeholder + a.keyQuote}, end > a.start
	}
	if a.sep == '=' {
		return masked, true
	}
	value = strings.TrimRight(value, ",)}]")
	masked.end = a.start + len(value)
	if !a.spaced {
		return masked, value != "" && !proseWords[strings.ToLower(value)]
	}
	if value == "" || strings.IndexByte("<[(*{", value[0]) >= 0 || hasFold(value, 0, "http://") || hasFold(value, 0, "https://") {
		return span{}, false
	}
	return masked, plausible(value, text[a.end:])
}

type assignment struct {
	start, end int
	sep        byte
	// spaced: blanks follow the separator, as in a sentence or YAML.
	spaced bool
	quoted bool
	// keyQuote is the closing quote of a quoted key, with its escaping.
	keyQuote string
	// connection: the key follows a semicolon, as in a connection string.
	connection bool
}

// parseAssignment reads the separator and value after text[keyStart:keyEnd].
// With line set, an unquoted value extends to the end of the line.
func parseAssignment(text string, keyStart, keyEnd int, line bool) (assignment, bool) {
	var a assignment
	i := keyEnd
	if quote := quoteAt(text, i); quote != "" {
		a.keyQuote = quote
		i += len(quote)
	}
	i = skipBlank(text, i, false)
	if a.keyQuote != "" && hasFold(text, i, "value") {
		// <property name="db.password" value="..."/>
		i = skipBlank(text, i+len("value"), false)
	}
	switch {
	case i >= len(text):
		return a, false
	case text[i] == '=' || text[i] == ':':
		a.sep = text[i]
		i++
	case hasFold(text, i, "%3d"):
		a.sep = '='
		i += 3
	case hasFold(text, i, "%3a"):
		a.sep = ':'
		i += 3
	default:
		return a, false
	}
	before := strings.TrimRight(text[max(0, keyStart-8):keyStart], " ")
	a.connection = strings.HasSuffix(before, ";")
	if a.sep == '=' && i < len(text) && !a.connection {
		if text[i] == '=' {
			return a, false // a comparison
		}
		if text[i] == '>' {
			i++
		}
	}
	valueStart := skipBlank(text, i, false)
	a.spaced = valueStart > i
	if line && valueStart < len(text) && text[valueStart] == '[' {
		valueStart++ // a Go or JSON header list
	}
	a.start = valueStart
	if quote := quoteAt(text, valueStart); quote != "" {
		if a.keyQuote == "" && closesEnclosingQuote(text, keyStart, quote) || quote != a.keyQuote && strings.HasSuffix(a.keyQuote, quote) {
			return a, false // it ends the string that the key stands in
		}
		a.quoted = true
		a.start += len(quote)
		a.end = closingQuote(text, a.start, quote)
		return a, true
	}
	if line {
		a.end = lineEnd(text, a.start)
		return a, true
	}
	end := a.start
	for end < len(text) && text[end] > ' ' && text[end] != ';' && text[end] != '"' && text[end] != '\'' && !strings.HasPrefix(text[end:], "</") {
		end++
	}
	if a.connection && end < len(text) && text[end] == ' ' {
		// Only the semicolon ends a connection string value, so it may hold blanks.
		rest := text[end:lineEnd(text, end)]
		if stop := strings.IndexAny(rest, ";\"'"); stop >= 0 && rest[stop] == ';' && !strings.Contains(rest[:stop], "=") {
			end += stop
		}
	}
	if end < len(text) && (text[end] == '"' || text[end] == '\'') {
		for end > a.start && text[end-1] == '\\' {
			end--
		}
	}
	a.end = end
	return a, true
}

// plausible reports whether word, found where a credential may stand, is a
// value rather than part of a sentence. rest is the text after it.
func plausible(word, rest string) bool {
	word = strings.TrimRight(word, ".,:!?")
	if len(word) < 3 || strings.HasPrefix(word, Placeholder) || strings.HasPrefix(word, "<") {
		return false
	}
	next := strings.TrimLeft(rest, " \t")
	// A masked word counts as well, or masking a text twice could change it.
	inSentence := len(next) < len(rest) && next != "" && (isWordByte(next[0]) || strings.HasPrefix(next, Placeholder))
	if strings.Trim(word, "0123456789.,-/:%") == "" {
		return !inSentence
	}
	if !isPlainWord(word) || len(word) >= 24 {
		return true
	}
	return len(word) >= 4 && !inSentence && !proseWords[strings.ToLower(word)]
}

// strongToken accepts only words that cannot be mistaken for prose, for places
// where nothing else marks the word as a credential.
func strongToken(word string) bool {
	return len(word) >= 12 && !strings.HasPrefix(word, Placeholder) && !isPlainWord(word) &&
		strings.Trim(word, "0123456789.,-/:%") != ""
}

// quoteAt returns the quote at text[i:] with the backslashes escaping it.
func quoteAt(text string, i int) string {
	end := i
	for end < len(text) && text[end] == '\\' && end-i < maxBackslashRun {
		end++
	}
	if end < len(text) && (text[end] == '"' || text[end] == '\'') {
		return text[i : end+1]
	}
	return ""
}

// closingQuote returns the offset of the quote that ends a string opened by
// quote before start, or the end of the line when it is not closed.
func closingQuote(text string, start int, quote string) int {
	end := lineEnd(text, start)
	depth := len(quote) - 1
	slashes := 0
	for i := start; i < end; i++ {
		switch {
		case text[i] == '\\':
			slashes++
			continue
		case text[i] == quote[depth] && slashes < depth: // ends the string around it
			return i - slashes
		case text[i] == quote[depth] && (slashes-depth)%(2*(depth+1)) == 0:
			return i - depth
		}
		slashes = 0
	}
	return end
}

// closesEnclosingQuote reports whether an unescaped quote right after a
// separator ends the string the key sits in, as in label="Password:".
func closesEnclosingQuote(text string, keyStart int, quote string) bool {
	if len(quote) != 1 {
		return false
	}
	from := max(0, keyStart-4096)
	if newline := strings.LastIndexByte(text[from:keyStart], '\n'); newline >= 0 {
		from += newline + 1
	}
	open, slashes := false, 0
	for i := from; i < keyStart; i++ {
		if text[i] == '\\' {
			slashes++
			continue
		}
		if text[i] == quote[0] && slashes%2 == 0 {
			open = !open
		}
		slashes = 0
	}
	return open
}

// lineEnd returns the end of the line at text[i:]. It looks at most Lookahead
// bytes ahead, which keeps scanning linear on very long lines.
func lineEnd(text string, i int) int {
	end := min(len(text), i+Lookahead)
	if n := strings.IndexAny(text[i:end], "\r\n"); n >= 0 {
		return i + n
	}
	return end
}

// endsWord marks the characters other than blanks that end an unquoted word.
var endsWord = [256]bool{'"': true, '\'': true, '`': true, '\\': true, ',': true, ';': true,
	'(': true, ')': true, '[': true, ']': true, '{': true, '}': true, '<': true, '>': true}

// wordEnd returns the end of the unquoted word at text[i:].
func wordEnd(text string, i int) int {
	for i < len(text) && text[i] > ' ' && !endsWord[text[i]] {
		i++
	}
	return i
}

// skipBlank skips blanks and, when encoded is set, URL-encoded blanks.
func skipBlank(text string, i int, encoded bool) int {
	for i < len(text) {
		switch {
		case text[i] == ' ' || text[i] == '\t':
			i++
		case encoded && text[i] == '+':
			i++
		case encoded && strings.HasPrefix(text[i:], "%20"):
			i += 3
		default:
			return i
		}
	}
	return i
}

func hasFold(text string, i int, prefix string) bool {
	return i+len(prefix) <= len(text) && strings.EqualFold(text[i:i+len(prefix)], prefix)
}
