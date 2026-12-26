package mcpserver

import (
	"bytes"
	"encoding/json"
	"slices"
)

// The relay changes a few bytes of a few messages and must leave every other
// byte alone: number text, key order, spacing, even repeated keys. So it does
// not decode and encode messages. It finds byte ranges and cuts or inserts.

// span is the range [from, to) of a JSON value or member.
type span struct{ from, to int }

// member is one `"key": value` of an object, from the key's quote to the end of its value.
type member struct {
	span
	key   string
	value span
}

type edit struct {
	span
	text string
}

func skipSpace(b []byte, at int) int {
	for at < len(b) && (b[at] == ' ' || b[at] == '\t' || b[at] == '\n' || b[at] == '\r') {
		at++
	}
	return at
}

// skipString returns the end of the string that starts with the quote at at, or -1.
func skipString(b []byte, at int) int {
	for next := at + 1; ; {
		quote := bytes.IndexByte(b[next:], '"')
		if quote < 0 {
			return -1
		}
		next += quote + 1
		slashes := 0
		for next-2-slashes > at && b[next-2-slashes] == '\\' {
			slashes++
		}
		if slashes%2 == 0 {
			return next
		}
	}
}

// skipValue returns the end of the value at at, or -1 when there is none. It is
// lenient about what a word may be (some servers write NaN), not about structure.
func skipValue(b []byte, at int) int {
	if at >= len(b) {
		return -1
	}
	switch b[at] {
	case '"':
		return skipString(b, at)
	case '{', '[':
		for depth := 0; at < len(b); at++ {
			switch b[at] {
			case '"':
				if at = skipString(b, at) - 1; at < 0 {
					return -1
				}
			case '{', '[':
				depth++
			case '}', ']':
				if depth--; depth == 0 {
					return at + 1
				}
			}
		}
		return -1
	}
	from := at
	for at < len(b) && !bytes.ContainsRune([]byte(" \t\r\n,:{}[]\""), rune(b[at])) {
		at++
	}
	if at == from {
		return -1
	}
	return at
}

// objectMembers returns the members of the object at at, in order.
func objectMembers(b []byte, at span) ([]member, bool) {
	var out []member
	ok := items(b, at, '{', '}', func(from int) int {
		if b[from] != '"' {
			return -1
		}
		end := skipString(b, from)
		if end < 0 {
			return -1
		}
		key, valid := text(b, span{from, end})
		colon := skipSpace(b, end)
		if !valid || colon >= len(b) || b[colon] != ':' {
			return -1
		}
		value := skipSpace(b, colon+1)
		if end = skipValue(b, value); end >= 0 {
			out = append(out, member{span: span{from, end}, key: key, value: span{value, end}})
		}
		return end
	})
	return out, ok
}

// arrayElements returns the elements of the array at at, in order.
func arrayElements(b []byte, at span) ([]span, bool) {
	var out []span
	ok := items(b, at, '[', ']', func(from int) int {
		end := skipValue(b, from)
		if end >= 0 {
			out = append(out, span{from, end})
		}
		return end
	})
	return out, ok
}

// items walks a comma-separated list. read consumes the item at its argument
// and returns its end, or -1.
func items(b []byte, at span, open, closing byte, read func(from int) int) bool {
	if at.from >= at.to || b[at.from] != open {
		return false
	}
	next := skipSpace(b, at.from+1)
	if next < at.to && b[next] == closing {
		return next+1 == at.to
	}
	for next < at.to {
		if next = read(next); next < 0 {
			return false
		}
		next = skipSpace(b, next)
		if next >= at.to {
			return false
		}
		if b[next] == closing {
			return next+1 == at.to
		}
		if b[next] != ',' {
			return false
		}
		next = skipSpace(b, next+1)
	}
	return false
}

// text decodes the string at at.
func text(b []byte, at span) (string, bool) {
	if at.to-at.from < 2 || b[at.from] != '"' {
		return "", false
	}
	raw := b[at.from+1 : at.to-1]
	if bytes.IndexByte(raw, '\\') < 0 {
		return string(raw), true
	}
	var out string
	err := json.Unmarshal(b[at.from:at.to], &out)
	return out, err == nil
}

// find returns the value of key. A repeated key counts as every common parser
// counts it: the last one.
func find(members []member, key string) (span, bool) {
	for i := len(members) - 1; i >= 0; i-- {
		if members[i].key == key {
			return members[i].value, true
		}
	}
	return span{}, false
}

// cut returns the edits that remove the listed items marked by drop, together
// with the commas that would be left over.
func cut(list []span, drop func(i int) bool) []edit {
	var out []edit
	kept := -1
	for i := range list {
		switch {
		case !drop(i):
			kept = i
		case i+1 < len(list):
			out = append(out, edit{span: span{list[i].from, list[i+1].from}})
		}
	}
	if last := len(list) - 1; last >= 0 && kept < last {
		// The end of the list goes: also the comma after the last item that stays.
		from := list[0].from
		if kept >= 0 {
			from = list[kept].to
			out = slices.DeleteFunc(out, func(e edit) bool { return e.from >= from })
		} else {
			out = nil
		}
		out = append(out, edit{span: span{from, list[last].to}})
	}
	return out
}

func spans(members []member) []span {
	out := make([]span, len(members))
	for i := range members {
		out[i] = members[i].span
	}
	return out
}

// apply returns b with the edits made. Without edits it returns b itself.
func apply(b []byte, edits []edit) []byte {
	if len(edits) == 0 {
		return b
	}
	slices.SortFunc(edits, func(x, y edit) int { return x.from - y.from })
	out := make([]byte, 0, len(b)+128)
	at := 0
	for _, e := range edits {
		out = append(append(out, b[at:e.from]...), e.text...)
		at = e.to
	}
	return append(out, b[at:]...)
}
