package secretredact

import (
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
)

// maxRounds is how often a text can have been escaped before it is masked.
const maxRounds = 4

// reading is one way to read a text: the notations to undo, in this order, each
// named by the character it starts with. A backslash undoes one round of the
// escapes of JSON and Go, a percent sign the codes of URLs, an ampersand the
// entities of XML; a plus stands for a blank. One way is not enough: a value can
// itself hold a backslash and an n, which in a log stand for a line break.
type reading string

// at returns the character at text[i:], or one byte of it, and where the next
// one starts. The character is empty at the end of the text.
func (how reading) at(text string, i int) (char string, end int) {
	if i >= len(text) {
		return "", i
	}
	if how == "" || !isLead[text[i]] {
		return text[i : i+1], i + 1
	}
	before, lead := how[:len(how)-1], how[len(how)-1]
	char, end = before.at(text, i)
	if char[0] != lead {
		return char, end
	}
	switch lead {
	case '+':
		return " ", end
	case '%':
		if v, ok := hexValue(text, end, 2); ok {
			return string([]byte{byte(v)}), end + 2
		}
	case '&':
		if r, after := entity(text, end); after > 0 {
			return string(r), after
		}
	default:
		if r, after := letterEscape(text, end); after > 0 {
			return string(r), after
		}
		if next, after := before.at(text, end); next != "" && strings.Contains(escapable, next) {
			return next, after
		}
	}
	return char, end
}

// escapable are the characters that a backslash can stand before without
// changing them.
const escapable = "\\\"'/`$"

// isLead marks the characters that a notation starts with.
var isLead = [256]bool{'\\': true, '%': true, '&': true, '+': true}

// letterEscape reads the part of \n, \u0026, or \x26 after the backslash. end is
// -1 when text[i:] is no such escape.
func letterEscape(text string, i int) (r rune, end int) {
	if i >= len(text) {
		return 0, -1
	}
	digits := 4
	switch text[i] {
	case 'u':
	case 'x':
		digits = 2
	default:
		if at := strings.IndexByte("abfnrtv", text[i]); at >= 0 {
			return rune("\a\b\f\n\r\t\v"[at]), i + 1
		}
		return 0, -1
	}
	r, ok := hexValue(text, i+1, digits)
	if !ok {
		return 0, -1
	}
	end = i + 1 + digits
	if utf16.IsSurrogate(r) {
		next := end
		for next < len(text) && text[next] == '\\' {
			next++
		}
		if next > end && next < len(text) && text[next] == 'u' {
			if low, ok := hexValue(text, next+1, 4); ok && utf16.DecodeRune(r, low) != unicode.ReplacementChar {
				return utf16.DecodeRune(r, low), next + 5
			}
		}
	}
	return r, end
}

// entity reads the part of an XML or HTML entity after the ampersand. JUnit
// reports use them. end is -1 when text[i:] is no entity.
func entity(text string, i int) (r rune, end int) {
	length := strings.IndexByte(text[i:min(len(text), i+11)], ';')
	if length < 1 {
		return 0, -1
	}
	end = i + length + 1
	switch name := text[i : i+length]; name {
	case "amp":
		return '&', end
	case "lt":
		return '<', end
	case "gt":
		return '>', end
	case "quot":
		return '"', end
	case "apos":
		return '\'', end
	default:
		digits, numeric := strings.CutPrefix(name, "#")
		base := 10
		if strings.HasPrefix(digits, "x") || strings.HasPrefix(digits, "X") {
			digits, base = digits[1:], 16
		}
		v, err := strconv.ParseInt(digits, base, 32)
		if !numeric || err != nil {
			return 0, -1
		}
		return rune(v), end
	}
}

func hexValue(text string, i, digits int) (rune, bool) {
	if i+digits > len(text) {
		return 0, false
	}
	v, err := strconv.ParseUint(text[i:i+digits], 16, 32)
	return rune(v), err == nil
}

// gapAt returns the end of the gap at text[i:]: blanks, line breaks, and the
// stream names with which Windows PowerShell starts a line. broken reports a
// line break in it.
func (how reading) gapAt(text string, i int) (end int, broken bool) {
	for i < len(text) {
		char, next := how.at(text, i)
		switch char {
		case "\n", "\r":
			broken = true
		case " ", "\t":
		default:
			if !broken {
				return i, false
			}
			if next = how.streamName(text, i); next == i {
				return i, true
			}
		}
		i = next
	}
	return i, broken
}

// streamName returns the end of the stream name at text[i:], or i.
func (how reading) streamName(text string, i int) int {
	for _, name := range [...]string{"WARNING:", "VERBOSE:", "DEBUG:"} {
		end := i
		char, next := how.at(text, end)
		for name != "" && char == name[:1] {
			name, end = name[1:], next
			char, next = how.at(text, end)
		}
		if name == "" && strings.Contains(" \t\r\n", char) {
			return end
		}
	}
	return i
}

// view is a text to search: without the gaps that hold line breaks, so that a
// value a tool wrapped over several lines is whole again, and with its codes
// undone. It knows where every character of it stands in the original.
type view struct {
	original string
	text     string
	cuts     []cut
}

// cut is a place in the text of a view where something is missing or shorter
// than in the original: the character before text[at:] ends there at end, the
// one after it starts at start. Only a gap lies between the two.
type cut struct{ at, end, start int }

// unwrap returns text without its gaps.
func unwrap(text string, how reading) view {
	var (
		b     strings.Builder
		v     = view{original: text, text: text}
		taken int // text[:taken] is handled
	)
	plain := func(i int) bool { return i < len(text) && text[i] > ' ' && !isLead[text[i]] }
	for i := 0; i < len(text); {
		if plain(i) || text[i] == ' ' && plain(i+1) {
			i++
			continue
		}
		end, broken := how.gapAt(text, i)
		if broken {
			if taken == 0 {
				b.Grow(len(text))
			}
			b.WriteString(text[taken:i])
			v.cuts = append(v.cuts, cut{at: b.Len(), end: i, start: end})
			taken = end
		}
		if end == i {
			_, end = how.at(text, i)
		}
		i = end
	}
	if len(v.cuts) > 0 {
		b.WriteString(text[taken:])
		v.text = b.String()
	}
	return v
}

// decoded returns v with its codes undone.
func (v view) decoded(how reading) view {
	var (
		b     strings.Builder
		cuts  []cut
		taken int // v.text[:taken] is handled
		last  cut // the last one up to there
		left  = v.cuts
	)
	take := func(to int) {
		for ; len(left) > 0 && left[0].at <= to; left = left[1:] {
			last = left[0]
			cuts = append(cuts, cut{at: last.at - taken + b.Len(), end: last.end, start: last.start})
		}
		b.WriteString(v.text[taken:to])
		taken = to
	}
	for i := 0; i < len(v.text); {
		if !isLead[v.text[i]] {
			i++
			continue
		}
		char, end := how.at(v.text, i)
		if char != v.text[i:end] {
			if taken == 0 {
				b.Grow(len(v.text))
			}
			take(i)
			b.WriteString(char)
			for ; len(left) > 0 && left[0].at <= end; left = left[1:] {
				last = left[0]
			}
			c := cut{at: b.Len(), start: last.start + end - last.at}
			if c.end = c.start; last.at == end {
				c.end = last.end
			}
			cuts = append(cuts, c)
			taken = end
		}
		i = end
	}
	if taken == 0 {
		return v
	}
	take(len(v.text))
	return view{original: v.original, text: b.String(), cuts: cuts}
}

// startOf returns where the character at text[i:] starts in the original.
func (v view) startOf(i int) int {
	n := sort.Search(len(v.cuts), func(k int) bool { return v.cuts[k].at > i })
	if n == 0 {
		return i
	}
	return v.cuts[n-1].start + i - v.cuts[n-1].at
}

// endOf returns where the character before text[i:] ends in the original.
func (v view) endOf(i int) int {
	if at, found := v.cutAt(i); found {
		return v.cuts[at].end
	}
	return v.startOf(i)
}

func (v view) cutAt(i int) (int, bool) {
	return slices.BinarySearchFunc(v.cuts, i, func(c cut, i int) int { return c.at - i })
}

// joinedAt reports whether a gap stood right before text[i:].
func (v view) joinedAt(i int) bool {
	at, found := v.cutAt(i)
	return found && v.cuts[at].end < v.cuts[at].start
}

// place converts a span of the text to the original.
func (v view) place(s span) span { return span{start: v.startOf(s.start), end: v.endOf(s.end)} }
