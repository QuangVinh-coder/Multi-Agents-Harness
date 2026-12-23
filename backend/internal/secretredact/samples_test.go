package secretredact

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/xml"
	"html"
	"math/rand/v2"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// This file makes random secrets, encodes and breaks them the way tools do, and
// judges what a text still reveals. The judge decodes on its own, so that it
// does not share a mistake with the code under test.

const (
	alnum     = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	symbols   = `!"#$%&'()*+,-./:<=>?@[\]^_{|}~` + "`"
	wordsOnly = "river copper window sunday planet orange winter signal garden silver market yellow"
)

func pick[T any](r *rand.Rand, from ...T) T { return from[r.IntN(len(from))] }

func randomText(r *rand.Rand, from string, length int) string {
	b := make([]byte, length)
	for i := range b {
		b[i] = from[r.IntN(len(from))]
	}
	return string(b)
}

func randomBytes(r *rand.Rand, length int) []byte {
	b := make([]byte, length)
	for i := range b {
		b[i] = byte(r.Uint32())
	}
	return b
}

// secretKinds make one random value each. Pieces of a token are secret wherever
// they stand; of the other kinds only the whole value is, and its secret part.
var secretKinds = []struct {
	name  string
	token bool
	make  func(r *rand.Rand) string
}{
	{"API key", true, func(r *rand.Rand) string { return "sk_live_" + randomText(r, alnum, 24+r.IntN(24)) }},
	{"opaque token", true, func(r *rand.Rand) string { return randomText(r, alnum, 16+r.IntN(48)) }},
	{"JWT", true, func(r *rand.Rand) string {
		enc := base64.RawURLEncoding
		claims := `{"iss":"https://id.example.invalid","sub":"` + randomText(r, alnum, 12) + `","role":"ops","exp":` + strconv.Itoa(1e9+r.IntN(1e9)) + `}`
		return enc.EncodeToString([]byte(`{"alg":"ES256","typ":"JWT"}`)) + "." + enc.EncodeToString([]byte(claims)) + "." + enc.EncodeToString(randomBytes(r, 64))
	}},
	{"Base64 with symbols", true, func(r *rand.Rand) string {
		return pick(r, "", "/", "+/") + base64.StdEncoding.EncodeToString(randomBytes(r, 20+r.IntN(40)))
	}},
	{"hex", true, func(r *rand.Rand) string { return hex.EncodeToString(randomBytes(r, 8+r.IntN(24))) }},
	{"long key", true, func(r *rand.Rand) string { return randomText(r, alnum+"-_", 1200) }},
	{"password with symbols", true, func(r *rand.Rand) string {
		return randomText(r, alnum, 2) + strings.ReplaceAll(randomText(r, alnum+symbols, 14+r.IntN(20)), "://", "-") + randomText(r, alnum, 2)
	}},
	{"short password", false, func(r *rand.Rand) string {
		return randomText(r, alnum, 1) + randomText(r, alnum+symbols, 6+r.IntN(6)) + randomText(r, alnum, 1)
	}},
	{"connection string", false, func(r *rand.Rand) string {
		return "Server=db7.example.invalid,1433;Database=shop;User Id=app;Password=" + randomText(r, alnum, 20) + ";Encrypt=true"
	}},
	{"URL with password", false, func(r *rand.Rand) string {
		return "postgres://app:" + randomText(r, alnum, 20) + "@db7.example.invalid:5432/shop"
	}},
	{"webhook URL", false, func(r *rand.Rand) string {
		return "https://hooks.example.invalid/services/T0" + randomText(r, alnum, 8) + "/B0" + randomText(r, alnum, 8) + "/" + randomText(r, alnum, 24)
	}},
	{"pass phrase", false, func(r *rand.Rand) string {
		words := strings.Fields(wordsOnly)
		return pick(r, words...) + " " + pick(r, words...) + " " + strconv.Itoa(r.IntN(9999)) + " " + pick(r, words...)
	}},
	{"Vietnamese pass phrase", false, func(r *rand.Rand) string {
		words := strings.Fields("mật khẩu của máy chủ rất dài và khó đoán được Đà Nẵng")
		return pick(r, words...) + " " + pick(r, words...) + " " + strconv.Itoa(r.IntN(9999)) + " " + pick(r, words...) + " " + pick(r, words...)
	}},
	{"multi-line key", false, func(r *rand.Rand) string {
		var b strings.Builder
		b.WriteString("-----BEGIN PRIVATE KEY-----\n")
		for range 2 + r.IntN(3) {
			b.WriteString(base64.StdEncoding.EncodeToString(randomBytes(r, 48)) + "\n")
		}
		return b.String() + "-----END PRIVATE KEY-----"
	}},
}

// encoding is one way in which a tool prints a value. rest is how much of it
// stays: characters that belong to other data, with a few bits of the value.
type encoding struct {
	name   string
	rest   int
	encode func(string) string
}

var encodings = []encoding{
	{"raw", 0, func(s string) string { return s }},
	{"query", 0, url.QueryEscape},
	{"path", 0, url.PathEscape},
	{"lower-case percent", 0, func(s string) string {
		return percentCode.ReplaceAllStringFunc(url.PathEscape(s), strings.ToLower)
	}},
	{"JSON", 0, jsonInner},
	{"JSON twice", 0, func(s string) string { return jsonInner(jsonInner(s)) }},
	{"quoted", 0, func(s string) string { quoted := strconv.Quote(s); return quoted[1 : len(quoted)-1] }},
	{"XML", 0, func(s string) string {
		var b strings.Builder
		_ = xml.EscapeText(&b, []byte(s))
		return b.String()
	}},
	{"Base64", 0, func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }},
	{"Base64 for URLs", 0, func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }},
	{"Base64 in longer data", len("dXNlcjp" + "p+dGFpbA=="), func(s string) string { return base64.StdEncoding.EncodeToString([]byte("user:" + s + "~tail")) }},
	{"Base64 in a query", len("YWJ"), func(s string) string { return url.QueryEscape(base64.StdEncoding.EncodeToString([]byte("ab" + s))) }},
}

// records are the forms in which a whole output reaches a log or JSON.
var records = []encoding{encodings[0], encodings[4], encodings[5], encodings[6]}

// breakAt cuts text into at most parts pieces of whole characters.
func breakAt(r *rand.Rand, text string, parts int) []string {
	runes := []rune(text)
	cuts := map[int]bool{}
	for range parts - 1 {
		cuts[1+r.IntN(len(runes)-1)] = true
	}
	var out []string
	start := 0
	for i := range runes {
		if cuts[i] {
			out = append(out, string(runes[start:i]))
			start = i
		}
	}
	return append(out, string(runes[start:]))
}

// consoleGap is what Windows PowerShell puts into a value it wraps.
func consoleGap(r *rand.Rand) string {
	blanks := func() string { return strings.Repeat(pick(r, " ", "\t", " "), pick(r, 0, 0, 1, 3)) }
	var b strings.Builder
	for range pick(r, 1, 1, 1, 2, 3) {
		b.WriteString(blanks() + pick(r, "\n", "\r\n") + blanks())
		if r.IntN(2) == 0 {
			b.WriteString(pick(r, "WARNING: ", "VERBOSE: ", "DEBUG: "))
		}
	}
	return b.String()
}

// consoleGaps matches what consoleGap made, also in escaped form.
var consoleGaps = regexp.MustCompile(`(?:\\+[rnt]|\s|(?:WARNING|VERBOSE|DEBUG): )+`)

// strangeGap is what anything else puts there: the prefix of a log or a
// container, a table, colors, an ellipsis, the end of a string or a record.
func strangeGap(r *rand.Rand) string {
	return pick(r,
		"\n2026-12-23T04:05:06.789Z ", "\r\n[12:34:56] ", "\nweb_1  | ", "\nnpm ERR! ", " |\n| ", "\x1b[0m\n\x1b[33m ", "\x1b[1m ", "...", "…", " ... ",
		"\nweb_1  | WARNING: ", "\nweb_1  | WARNING: \nweb_1  | ", "\t", " + ", "\", \"", "\"}\n{\"level\":\"info\",\"msg\":\"", " (dòng tiếp theo) ", "\n>> ")
}

var (
	escapeCode  = regexp.MustCompile(`\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)`)
	percentCode = regexp.MustCompile(`%[0-9a-fA-F]{2}`)
	cutCode     = regexp.MustCompile(`%[0-9a-fA-F]?$|%[0-9a-fA-F]?([^0-9a-fA-F])`)
	entityCode  = regexp.MustCompile(`&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-z]+);`)
	base64Run   = regexp.MustCompile(`[A-Za-z0-9+/_-]{12,}`)
)

func decodeEscapes(text string) string {
	return escapeCode.ReplaceAllStringFunc(text, func(code string) string {
		switch code[1] {
		case 'u', 'x':
			v, err := strconv.ParseUint(code[2:], 16, 32)
			if err != nil {
				return code[1:]
			}
			return string(rune(v))
		case 'n', 'r', 't', 'b', 'f', 'v', 'a':
			return "\n"
		}
		return code[1:]
	})
}

// decodeEntities leaves an entity without its semicolon alone, unlike html does.
func decodeEntities(text string) string {
	return entityCode.ReplaceAllStringFunc(text, html.UnescapeString)
}

// decodePercent leaves out a code that is cut off: it is no character.
func decodePercent(text string) string {
	return percentCode.ReplaceAllStringFunc(cutCode.ReplaceAllString(text, "\x00$1"), func(code string) string {
		v, _ := strconv.ParseUint(code[1:], 16, 8)
		return string([]byte{byte(v)})
	})
}

// judge knows where every eight bytes of a value stand in it.
type judge struct {
	value string
	at    map[string][]int
}

func newJudge(value string) judge {
	j := judge{value: value, at: map[string][]int{}}
	for i := 0; i+8 <= len(value); i++ {
		j.at[value[i:i+8]] = append(j.at[value[i:i+8]], i)
	}
	return j
}

// revealed returns a piece of the value that text shows in any encoding: eight
// characters that mix letters and digits, or sixteen of any kind.
func (j judge) revealed(text string) string {
	once := decodeEscapes(text)
	for _, reading := range []string{text, once, decodeEscapes(once), decodePercent(text), decodeEntities(text)} {
		if piece := j.piece(reading); piece != "" {
			return piece
		}
		for _, run := range base64Run.FindAllString(reading, -1) {
			run = strings.NewReplacer("-", "+", "_", "/").Replace(run)
			for shift := range 4 {
				part := run[shift:]
				if len(part)%4 == 1 {
					part = part[:len(part)-1]
				}
				decoded, _ := base64.RawStdEncoding.DecodeString(part)
				if piece := j.piece(string(decoded)); piece != "" {
					return piece + " in Base64 " + run
				}
			}
		}
	}
	return ""
}

func (j judge) piece(text string) string {
	for i := 0; i+8 <= len(text); i++ {
		for _, at := range j.at[text[i:i+8]] {
			if i > 0 && at > 0 && text[i-1] == j.value[at-1] {
				continue // seen from an earlier start
			}
			n := 8
			for i+n < len(text) && at+n < len(j.value) && text[i+n] == j.value[at+n] {
				n++
			}
			piece := strings.ToValidUTF8(text[i:i+n], "")
			chars := utf8.RuneCountInString(piece)
			mixed := strings.ContainsAny(piece, "0123456789") && strings.ContainsFunc(piece, func(r rune) bool { return r >= 0x80 || isLetter(byte(r)) })
			if (chars >= 16 || chars >= 8 && mixed) && !countsUp(piece) {
				return piece
			}
		}
	}
	return ""
}

// countsUp reports text like 456789abcdef, in which every character follows
// from the one before.
func countsUp(text string) bool {
	return strings.Contains("0123456789abcdefghijklmnopqrstuvwxyz", strings.ToLower(text))
}
