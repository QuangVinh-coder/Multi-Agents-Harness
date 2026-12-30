package secretredact

import (
	"encoding/base64"
	"hash/maphash"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	// keyLen is how many characters in a row a search looks for at first. A
	// value with fewer characters other than blanks is compared everywhere.
	keyLen = minSecretLen
	// minPieceLen is the length of the shortest pieces that count.
	minPieceLen = 8
	// minWrappedLen is how long a value must be to be found across line breaks,
	// where shorter ones could match by chance.
	minWrappedLen = 8
	// minTokenLen is how long a token is at least. A piece that does not mix
	// letters and digits must be as long, or it could be an ordinary word.
	minTokenLen = 16
	// minBase64Piece is how much of a Base64 core must stand in a row. Twelve
	// characters that encode a piece of a value hold at least ten of its core.
	minBase64Piece = 10
	// maxShortenedLen bounds how much of a value is compared at an ellipsis.
	maxShortenedLen = 256
	filterBits      = 18
)

// The kinds of pieces, which are judged differently.
const (
	plainPiece = iota
	base64Piece
	noPiece
)

// finder finds values in a text: the whole value in every form, and the pieces
// of tokens wherever they stand, so that it does not matter what a tool put
// between them or where it cut a value off. A text is read once, however many
// values there are.
type finder struct {
	entries map[uint64]entry // by the characters of a key
	// filter has a bit for the hash of every key: most of a text is none.
	filter [1 << (filterBits - 6)]uint64
	sparse []*needle // too few characters for a key
	// shortened are the values other than tokens to look for at an ellipsis.
	shortened []string
	phrases   bool // some values hold blanks
}

// entry says what the characters of its key are.
type entry struct {
	needles []*needle // they start these
	pieces  [2]bool   // they stand in a token, or in its Base64 form
}

// needle is a text to find as a whole: a value, or the characters of its Base64
// form that the value alone fixes at one of three possible offsets. Those next
// to it carry a few bits of the value as well.
type needle struct {
	text       string
	blanks     bool // the text holds some
	wraps      bool // it can be found across line breaks
	bitsBefore bool
	bitsAfter  string // the character that holds them when nothing follows the value
}

// newFinder makes a finder for values, which finds pieces only if asked to.
func newFinder(values []string, pieces bool) *finder {
	f := &finder{entries: make(map[uint64]entry)}
	for _, value := range values {
		value = strings.ReplaceAll(value, "\r\n", "\n")
		wraps := len(value) >= minWrappedLen || strings.Contains(value, "\n")
		plain, encoded := noPiece, noPiece
		if pieces && isToken(value) {
			plain, encoded = plainPiece, base64Piece
		} else if len(value) >= minTokenLen && !strings.ContainsAny(value, " \n") && !strings.Contains(value, "://") {
			f.shortened = append(f.shortened, value)
		}
		f.phrases = f.phrases || strings.Contains(value, " ")
		f.add(&needle{text: value, wraps: wraps, blanks: strings.ContainsAny(value, " \t\r\n")}, plain)
		for offset := range 3 {
			data := append(make([]byte, offset), value...)
			from, to := (offset*8+5)/6, len(data)*8/6
			standard, forURLs := base64.RawStdEncoding.EncodeToString(data)[from:], base64.RawURLEncoding.EncodeToString(data)[from:]
			f.add(&needle{text: standard[:to-from], wraps: wraps, bitsBefore: offset > 0, bitsAfter: standard[to-from:]}, encoded)
			if forURLs != standard {
				f.add(&needle{text: forURLs[:to-from], wraps: wraps, bitsBefore: offset > 0, bitsAfter: forURLs[to-from:]}, encoded)
			}
		}
	}
	for key := range f.entries {
		hash := hashOf(key)
		f.filter[hash/64] |= 1 << (hash % 64)
	}
	return f
}

// add makes n known by its first characters, and every key in it as a piece of
// the given kind.
func (f *finder) add(n *needle, kind int) {
	var key uint64
	chars := 0
	for i := range len(n.text) {
		if n.text[i] <= ' ' {
			continue
		}
		key = nextKey(key, n.text[i])
		chars++
		if chars < keyLen {
			continue
		}
		if chars > keyLen && kind == noPiece {
			return
		}
		e := f.entries[key]
		if chars == keyLen {
			e.needles = append(e.needles, n)
		}
		if kind != noPiece {
			e.pieces[kind] = true
		}
		f.entries[key] = e
	}
	if chars < keyLen {
		f.sparse = append(f.sparse, n)
	}
}

// nextKey adds a character to the last ones, which are the upper bytes.
func nextKey(key uint64, c byte) uint64 {
	const unused = 64 - 8*keyLen
	return (key>>unused<<8 | uint64(c)) << unused
}

func hashOf(key uint64) uint64 { return key * 0x9e3779b97f4a7c15 >> (64 - filterBits) }

// appendSpans adds what v shows of the values.
func (f *finder) appendSpans(spans []span, v view) []span {
	var (
		key     uint64 // the last characters other than blanks
		starts  [8]int // where they stand
		count   int
		runs    [2]span         // keys that follow each other in a token
		covered map[*needle]int // where the last find of a needle ends
	)
	find := func(needles []*needle, start int) {
		for _, n := range needles {
			if start < covered[n] {
				continue
			}
			if s, ok := n.standsAt(v, start); ok {
				spans = append(spans, v.place(s))
				if covered == nil {
					covered = make(map[*needle]int)
				}
				covered[n] = s.end
			}
		}
	}
	for i := range len(v.text) {
		if v.text[i] <= ' ' {
			continue
		}
		key = nextKey(key, v.text[i])
		starts[count%8] = i
		count++
		if hash := hashOf(key); f.filter[hash/64]&(1<<(hash%64)) == 0 {
			continue
		}
		e := f.entries[key]
		start := starts[(count+8-keyLen)%8]
		find(e.needles, start)
		for kind, known := range e.pieces {
			if !known || start != i+1-keyLen { // a blank stands between them
				continue
			}
			if r := &runs[kind]; r.end == i {
				r.end++
			} else {
				spans = v.appendPiece(spans, kind, *r)
				*r = span{start: start, end: i + 1}
			}
		}
	}
	for kind, r := range runs {
		spans = v.appendPiece(spans, kind, r)
	}
	if len(f.sparse) > 0 {
		for i := range len(v.text) {
			find(f.sparse, i)
		}
	}
	return spans
}

// standsAt returns the place of the needle if it stands at v.text[start:].
func (n *needle) standsAt(v view, start int) (span, bool) {
	s := span{start: start, end: start + len(n.text)}
	if n.blanks {
		s.end = start
		for i := range len(n.text) {
			if s.end < len(v.text) && v.text[s.end] == n.text[i] {
				s.end++
			} else if n.text[i] > ' ' || !v.joinedAt(s.end) { // a gap takes the blanks next to it
				return s, false
			}
		}
	} else if s.end > len(v.text) || v.text[s.end-1] != n.text[len(n.text)-1] || v.text[start:s.end] != n.text {
		return s, false
	}
	for i := start + 1; i < s.end && !n.wraps; i++ {
		if v.joinedAt(i) {
			return s, false
		}
	}
	if n.bitsBefore && start > 0 && isBase64(v.text[start-1]) && !v.joinedAt(start) {
		if to := v.startOf(start); !escapeAtEnd.MatchString(v.original[max(0, to-6):to]) {
			s.start--
		}
	}
	// On another line it belongs to the value only when it stands there alone.
	if rest := v.text[s.end:]; n.bitsAfter != "" && rest != "" && isBase64(rest[0]) && (!v.joinedAt(s.end) ||
		rest[:1] == n.bitsAfter && (len(rest) == 1 || !isBase64(rest[1]) || v.joinedAt(s.end+1))) {
		s.end++
		for range 2 {
			if strings.HasPrefix(v.text[s.end:], "=") {
				s.end++
			}
		}
	}
	return s, true
}

// escapeAtEnd matches text whose last character belongs to an escape sequence.
var escapeAtEnd = regexp.MustCompile(`(?:\\(?:[abfnrtv/]|x..|u....)|%..)$`)

func isBase64(c byte) bool { return isAlnum(c) || strings.IndexByte("+/-_", c) >= 0 }

// appendPiece adds a piece of a token when it gives something away.
func (v view) appendPiece(spans []span, kind int, s span) []span {
	piece := v.text[s.start:s.end]
	telling := len(piece) >= minBase64Piece
	if kind == plainPiece {
		telling = isTelling(piece) || len(piece) >= minPieceLen && besideEllipsis(v.text, s)
	}
	if !telling {
		return spans
	}
	// The lines around a token that is cut off can go on with it by chance.
	for n := range 3 {
		if v.joinedAt(s.start + n + 1) {
			s.start += n + 1
			break
		}
	}
	for n := range 3 {
		if v.joinedAt(s.end - n - 1) {
			s.end -= n + 1
			break
		}
	}
	if s = outside(v.original, v.place(s)); s.start < s.end {
		spans = append(spans, s)
	}
	return spans
}

// isTelling reports whether a piece gives a part of a token away: eight
// characters that mix letters and digits, or sixteen of any kind. One that only
// counts up, such as 456789abcdef, stands in many ordinary texts.
func isTelling(piece string) bool {
	chars, letters, digits, counts := 0, false, false, true
	last := rune(-1)
	for _, r := range strings.ToValidUTF8(piece, "") {
		chars++
		letters = letters || unicode.IsLetter(r)
		digits = digits || unicode.IsDigit(r)
		counts = counts && (last < 0 || r == last+1 || last == '9' && r|0x20 == 'a')
		last = r
	}
	return !counts && (chars >= minTokenLen || chars >= minPieceLen && letters && digits)
}

// isToken reports whether the pieces of value are secret too. Those of a phrase,
// an address, a connection string, or a path are ordinary words.
func isToken(value string) bool {
	return utf8.RuneCountInString(value) >= minTokenLen && !strings.ContainsFunc(value, unicode.IsSpace) &&
		!strings.Contains(value, "://") && !strings.Contains(value, ";") && !isFilePath(value)
}

// outside shrinks a piece so that it cuts neither a character nor an escape
// sequence, and takes no quote that can end a string: a masked line of JSON
// stays valid.
func outside(text string, s span) span {
	if around := escapeAround(text, s.start); around.end > 0 {
		s.start = around.end
	} else if text[s.start] == '"' {
		s.start++
	}
	if around := escapeAround(text, s.end); around.end > 0 {
		s.end = around.start
	} else if text[s.end-1] == '"' && escapeAround(text, s.end-1).end == 0 {
		s.end--
	}
	for s.start < s.end && !utf8.RuneStart(text[s.start]) {
		s.start++
	}
	for s.start < s.end && s.end < len(text) && !utf8.RuneStart(text[s.end]) {
		s.end--
	}
	return s
}

// escapeAround returns the escape sequence that starts before text[i:] and ends
// after it, or an empty span. All backslashes in a row belong to it, as a text
// can have been escaped more than once.
func escapeAround(text string, i int) span {
	near := max(0, i-len(`\u003`))
	at := strings.LastIndexByte(text[near:i], '\\') + near
	if at < near || i == len(text) {
		return span{}
	}
	first := at
	for first > 0 && text[first-1] == '\\' {
		first--
	}
	_, end := letterEscape(text, at+1)
	if (at-first)%2 == 0 && strings.IndexByte(escapable, text[at+1]) >= 0 {
		end = at + 2 // after an even number this backslash is not escaped itself
	}
	if end <= i {
		return span{}
	}
	return span{start: first, end: end}
}

// ellipses are what tools put where they cut a text off.
var ellipses = []string{"...", "…"}

func besideEllipsis(text string, s span) bool {
	return slices.ContainsFunc(ellipses, func(ellipsis string) bool {
		return strings.HasPrefix(text[s.end:], ellipsis) || strings.HasSuffix(text[:s.start], ellipsis)
	})
}

// appendShortened finds the start of a value right before an ellipsis and its
// end right after one. Phrases and addresses are left out: many ordinary texts
// share their first characters.
func (f *finder) appendShortened(spans []span, v view) []span {
	if len(f.shortened) == 0 {
		return spans
	}
	text := v.text
	for _, ellipsis := range ellipses {
		for end := 0; ; {
			at := strings.Index(text[end:], ellipsis)
			if at < 0 {
				break
			}
			start := end + at
			end = start + len(ellipsis)
			for end < len(text) && text[end] == '.' {
				end++
			}
			for _, value := range f.shortened {
				longest := min(len(value)-1, maxShortenedLen)
				for n := min(longest, start); n >= minPieceLen; n-- {
					if strings.HasSuffix(text[:start], value[:n]) {
						spans = append(spans, v.place(span{start: start - n, end: start}))
						break
					}
				}
				for n := min(longest, len(text)-end); n >= minPieceLen; n-- {
					if strings.HasPrefix(text[end:], value[len(value)-n:]) {
						spans = append(spans, v.place(span{start: end, end: end + n}))
						break
					}
				}
			}
		}
	}
	return spans
}

// appendKnown adds every place at which text shows something of the values that
// the finders know, whatever way it has to be read for that.
func appendKnown(spans []span, finders []*finder, text string) []span {
	if len(finders) == 0 {
		return spans
	}
	var (
		seed = maphash.MakeSeed()
		seen []uint64
	)
	search := func(joined view, how reading) {
		v := joined.decoded(how)
		hash := maphash.String(seed, v.text)
		if slices.Contains(seen, hash) {
			return
		}
		seen = append(seen, hash)
		for _, f := range finders {
			spans = f.appendShortened(f.appendSpans(spans, v), v)
		}
	}
	var codes []reading
	percent, entities := strings.Contains(text, "%"), strings.Contains(text, "&") || strings.Contains(text, "u0026")
	if percent {
		codes = append(codes, "%")
	}
	if entities {
		codes = append(codes, "&")
	}
	if strings.Contains(text, "+") && (percent || slices.ContainsFunc(finders, func(f *finder) bool { return f.phrases })) {
		codes = append(codes, "+%")
	}
	codedBreaks := percent && strings.Contains(text, "%0") || entities && (strings.Contains(text, "&#") || strings.Contains(text, "0026#"))
	// A text was escaped, wrapped, and escaped again: the gaps show after the
	// outer rounds, the values after all of them.
	var last view
	fresh := false // last has other gaps than the one before
	for outer := range escapeRounds(text) + 1 {
		joined := unwrap(text, escapes(outer))
		same := outer > 0 && joined.text == last.text || outer == 0 && len(joined.cuts) == 0
		if same && fresh {
			continue // searched before, with more rounds
		}
		last, fresh = joined, !same
		inner := outer
		if fresh {
			inner = max(outer, escapeRounds(joined.text))
		}
		for rounds := outer; rounds <= inner; rounds++ {
			search(joined, escapes(rounds))
			for _, code := range codes {
				if codedBreaks {
					joined = unwrap(text, escapes(outer)+code)
				}
				search(joined, escapes(rounds)+code)
			}
			joined = last
		}
	}
	// JSON inside a URL or inside XML.
	if percent && (strings.Contains(text, "%5C") || strings.Contains(text, "%5c")) {
		search(unwrap(text, `%\`), `%\`)
	}
	if entities && strings.Contains(text, `\&`) {
		search(unwrap(text, `&\`), `&\`)
	}
	return spans
}

func escapes(rounds int) reading { return reading(strings.Repeat(`\`, rounds)) }

// escapeRounds returns how often text can have been escaped: every round doubles
// the backslashes.
func escapeRounds(text string) int {
	rounds := 0
	for rounds < maxRounds && strings.Contains(text, strings.Repeat(`\`, 1<<rounds)) {
		rounds++
	}
	return rounds
}
