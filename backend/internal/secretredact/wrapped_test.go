package secretredact

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"
)

const wrapSecret = "sk_canary_0123456789abcdefABCDEF0123456789xyzW"

// jsonInner is text as it appears inside a JSON string.
func jsonInner(text string) string {
	quoted, _ := json.Marshal(text)
	return string(quoted[1 : len(quoted)-1])
}

func TestWrappedValueIsMaskedAtEveryPosition(t *testing.T) {
	values := []string{
		wrapSecret,
		`Pa\ss "q"/<&>%+=é;end-of-it`, // every character class encoders treat differently
		"two words and more of them",
	}
	register(t, values...)
	encodings := map[string]func(string) string{
		"raw":        func(s string) string { return s },
		"json":       jsonInner,
		"json twice": func(s string) string { return jsonInner(jsonInner(s)) },
		"query":      url.QueryEscape,
		"path":       url.PathEscape,
		"lower hex": func(s string) string {
			return strings.NewReplacer("%0D", "%0d", "%0A", "%0a").Replace(url.PathEscape(s))
		},
		"xml entity": func(s string) string {
			return strings.NewReplacer("&", "&amp;", "\r", "&#xD;", "\n", "&#xA;").Replace(s)
		},
	}
	for _, value := range values {
		runes := []rune(value)
		for _, wrap := range []string{"\n", "\r\n", " \r\n    ", "\t\n\n\t "} {
			for at := 1; at < len(runes); at++ {
				texts := []string{string(runes[:at]) + wrap + string(runes[at:])}
				if next := at + 7; next < len(runes) {
					texts = append(texts, string(runes[:at])+wrap+string(runes[at:next])+wrap+string(runes[next:]))
				}
				if runes[at] == ' ' {
					// Word wrapping can replace the blank itself.
					texts = append(texts, string(runes[:at])+wrap+string(runes[at+1:]))
				}
				for _, text := range texts {
					for name, encode := range encodings {
						want := strings.Replace(encode("<<"+text+">>"), encode(text), Placeholder, 1)
						if got := String(encode("<<" + text + ">>")); got != want {
							t.Fatalf("%s: %q became %q, want %q", name, encode("<<"+text+">>"), got, want)
						}
					}
				}
			}
		}
	}
	everywhere := strings.Join(strings.Split(wrapSecret, ""), " \r\n  ")
	if got := String("a " + everywhere + " b"); got != "a "+Placeholder+" b" {
		t.Errorf("value wrapped after every character became %q", got)
	}
	encoded := base64.StdEncoding.EncodeToString([]byte(wrapSecret))
	mustHide(t, "indented Base64", encoded[:30]+" \r\n    "+encoded[30:], encoded[:20], encoded[36:56])
}

func TestWrappedMatchNeedsTheWholeValue(t *testing.T) {
	register(t, wrapSecret, "two words and more of them", "short-Val1")
	head, tail := wrapSecret[:20], wrapSecret[20:]
	for _, text := range []string{
		"two words\nand more of\nus",
		"twowordsandmoreofthem",
		"short\n-Val2",
		"short -Val1",
		"short\n| -Val1",
		"line one \r\n  line two\n\n\tline three\\nline four%0Aline five",
	} {
		if got := String(text); got != text {
			t.Errorf("%q became %q, want it unchanged", text, got)
		}
	}
	// The lines around a wrapped or line-ending value keep their text.
	encoded := base64.RawStdEncoding.EncodeToString([]byte(wrapSecret))
	for text, want := range map[string]string{
		// Pieces of a token count on their own when something else breaks it.
		head + "\n" + tail[:len(tail)-1] + "?": Placeholder + "?",
		head + "\nother\n" + tail:              Placeholder + "\nother\n" + Placeholder,
		head + " " + tail:                      Placeholder + " " + Placeholder,
		head + "    " + tail:                   Placeholder + "    " + Placeholder,
		head + "\n  | " + tail:                 Placeholder + "\n  | " + Placeholder,
		"a short\n-Val1 b":                     "a " + Placeholder + " b",
		"one\n" + head + "\n" + tail + "\ntwo": "one\n" + Placeholder + "\ntwo",
		"one\n" + wrapSecret + "\ntwo":         "one\n" + Placeholder + "\ntwo",
		"one\n" + encoded + "\ntwo":            "one\n" + Placeholder + "\ntwo",
	} {
		if got := String(text); got != want {
			t.Errorf("%q became %q, want %q", text, got, want)
		}
	}
}

// layOut breaks text like a console of the given width. A cut line is filled to
// its end; otherwise a word that does not fit moves down, and only one that is
// longer than a line is cut. Every line after the first starts with prefix.
func layOut(text string, width int, cut bool, trailing, prefix string) string {
	var lines []string
	start := ""
	for len(start)+len(text) > width {
		at := width - len(start) - len(trailing)
		next := at
		if blank := strings.LastIndexByte(text[:at+1], ' '); !cut && blank > 0 {
			at, next = blank+1, blank+1
		}
		lines = append(lines, start+text[:at]+trailing)
		text, start = text[next:], prefix
	}
	return strings.Join(append(lines, start+text), "\r\n")
}

func TestRegisteredValuesAreMaskedAtEveryConsoleWidth(t *testing.T) {
	const filler = "lorem ipsum dolor sit amet consectetur "
	cases := []struct{ before, secret, after string }{
		{"sent Authorization: Bearer ", nextLineJWT, " and stopped"},
		{"the client got the key ", wrapSecret, ", so it stopped"},
		{"Server=db.example.invalid;User Id=sa;Password=", nextLinePassword, " was refused"},
		{"open ", "postgres://bob:Xy7Kp2Qm9Rt4Wz8Lb3@db.example.invalid:5432/app", " and stopped"},
		{"the phrase is '", "river copper 2026 window sunday planet", "' and stopped"},
	}
	flat := func(text string) string {
		return strings.Join(strings.Fields(strings.ReplaceAll(text, "\nWARNING: ", "\n")), "")
	}
	checked, wrapped := 0, 0
	for _, tc := range cases {
		release := Register(tc.secret)
		for _, console := range []int{80, 120} {
			// Windows PowerShell leaves the last column free; other tools use it.
			for _, width := range []int{console - 1, console} {
				for _, cut := range []bool{true, false} {
					for _, trailing := range []string{"", " "} {
						for _, prefix := range []string{"", "   ", "WARNING: "} {
							for pad := range width {
								start := strings.Repeat(filler, 4)[:pad] + " " + tc.before
								text := layOut(start+tc.secret+tc.after, width, cut, trailing, prefix) + "\r\nnext line\r\n"
								checked++
								if !strings.Contains(text, tc.secret) {
									wrapped++
								}
								got := String(text)
								if want := flat(start + Placeholder + tc.after + " next line"); flat(got) != want {
									t.Fatalf("width %d cut %v trailing %q prefix %q: got\n%s\nfrom\n%s", width, cut, trailing, prefix, got, text)
								}
								if again := String(got); again != got {
									t.Fatalf("masking %q again gives %q", got, again)
								}
							}
						}
					}
				}
			}
		}
		release()
	}
	t.Logf("%d texts, %d with the value on several lines", checked, wrapped)
	if wrapped < checked/4 {
		t.Fatal("too few texts were wrapped, so this proves nothing")
	}
}

func TestPrefixMasksAWrappedSecretCutByTheLimit(t *testing.T) {
	register(t, wrapSecret)
	wrapped := wrapSecret[:15] + " \r\n   " + wrapSecret[15:30] + "\nWARNING: " + wrapSecret[30:]
	for before := range len(wrapped) + 1 {
		text := strings.Repeat(".\n", 50) + strings.Repeat("-", 100-before) + wrapped + strings.Repeat("-", 50)
		got, truncated := Prefix(text, 200)
		if !truncated || len(got) > 200 {
			t.Fatalf("Prefix = %d bytes, truncated %v", len(got), truncated)
		}
		if rest := strings.Trim(got, ".\n-"); !strings.HasPrefix(Placeholder, rest) {
			t.Fatalf("secret cut after %d bytes leaves %q", before, rest)
		}
	}
}

func TestShortenedValueIsMaskedNextToTheEllipsis(t *testing.T) {
	register(t, wrapSecret, "https://hooks.example.invalid/T0/B0/abcdefgh")
	for text, want := range map[string]string{
		"(Dang nhap that ...F0123456789xyzW:String) [], X": "(Dang nhap that ...[REDACTED]:String) [], X",
		"(tool-sk_canary_...F0123456789xyzW:String)":       "(tool-[REDACTED]...[REDACTED]:String)",
		"(tool-sk_canary_…F0123456789xyzW)":                "(tool-[REDACTED]…[REDACTED])",
		"(x ...F01234 \r\n   56789xyzW:String)":            "(x ...[REDACTED]:String)",
		// Fewer than 8 characters, or letters that do not touch the ellipsis, or a URL scheme.
		"sk_cana... ...89xyzW F0123456789xyzW ... sk_canary_ ...": "sk_cana... ...89xyzW " + Placeholder + " ... sk_canary_ ...",
		"see https://... and ........":                            "see https://... and ........",
	} {
		if got := String(text); got != want {
			t.Errorf("%q became %q, want %q", text, got, want)
		}
	}
}

func TestSensitiveNameRecognizesCommonSecretNames(t *testing.T) {
	for _, name := range []string{
		"DBPASS", "DB_PW", "JWT", "SESSION_JWT", "COOKIE", "SESSION_COOKIE", "SLACK_WEBHOOK_URL", "DISCORD_WEBHOOK",
		"UNITY_SERIAL", "UNITY_LICENSE", "STRIPE_SK", "STRIPE_SK_LIVE",
	} {
		if !SensitiveName(name) {
			t.Errorf("%s must count as a secret", name)
		}
	}
	for _, name := range []string{
		"COMPASS_DIR", "COMPASS_HEADING", "KEYBOARD_LAYOUT", "UNITY_LICENSE_FILE", "LICENSE", "SERIAL_PORT", "JWT_ISSUER",
		"COOKIE_DOMAIN", "TASK_NAME", "SKIP_BUILD", "PWD",
	} {
		if SensitiveName(name) {
			t.Errorf("%s must not count as a secret", name)
		}
	}
}

func TestMaskingManyLinesStaysFast(t *testing.T) {
	values := make([]string, 8)
	for i := range values {
		values[i] = fmt.Sprintf("%s-%d", wrapSecret, i)
	}
	register(t, values...)
	var b strings.Builder
	for i := 0; b.Len() < 64<<10; i++ {
		fmt.Fprintf(&b, "    + src\\app\\file%d.go:%d: step finished with sku_%d and 100%% of the work \r\n", i, i*7, i)
	}
	text := b.String()
	started := time.Now()
	const rounds = 20
	for range rounds {
		if String(text) != text {
			t.Fatal("ordinary output changed")
		}
	}
	took := time.Since(started) / rounds
	t.Logf("%d KiB, %d values: %s", len(text)>>10, len(values), took)
	if took > 500*time.Millisecond {
		t.Errorf("masking took %s", took)
	}
	for _, unit := range []string{"\n", `\n`, "%0A", "+", "s\n", ".", "... ", wrapSecret[:40] + "\n"} {
		started := time.Now()
		String(strings.Repeat(unit, (1<<20)/len(unit)))
		if took := time.Since(started); took > 20*time.Second {
			t.Errorf("1 MiB of %q took %s", unit, took)
		}
	}
}

// TestValuesThatLookEncodedAreMasked registers values that hold a percent code,
// an entity, or an escape sequence of their own.
func TestValuesThatLookEncodedAreMasked(t *testing.T) {
	for _, value := range []string{`Kx%5cp"9zL`, `%5C%25"Kq7`, `a%0Ab7+Qz"9`, `Zq&amp;w9"Lm`, `t\n8Wd\u0041"x`, `r\%5c&#10;\\"7`} {
		release := Register(value)
		for _, enc := range encodings {
			if enc.rest > 0 {
				continue
			}
			for _, record := range records {
				encoded := enc.encode(value)
				for at := range len(encoded) {
					gap := []string{"\n", "\r\nWARNING: "}[at%2]
					if at == 0 {
						gap = "" // the whole value
					}
					text := record.encode("(" + encoded[:at] + gap + encoded[at:] + ")")
					if got := String(text); got != "("+Placeholder+")" {
						t.Errorf("%q as %s in %s: %q became %q", value, enc.name, record.name, text, got)
					}
				}
			}
		}
		release()
	}
}

// TestShortAndSparseValuesAreMaskedAsAWhole registers values with few
// characters, many blanks, or a line break of their own.
func TestShortAndSparseValuesAreMaskedAsAWhole(t *testing.T) {
	for _, value := range []string{"x1Y2z3", "ab\ncd7", "a b c 9", "Zq 7\t8 x", "a\n\nb\nc 7 8"} {
		release := Register(value)
		for _, enc := range encodings {
			for _, record := range records {
				encoded := record.encode(enc.encode(value))
				got := String("(" + encoded + ")")
				if want := "(" + Placeholder + ")"; !strings.Contains(got, Placeholder) || strings.Contains(got, encoded) || enc.rest == 0 && got != want {
					t.Errorf("%q as %s in %s: %q became %q", value, enc.name, record.name, encoded, got)
				}
			}
		}
		if ordinary := "x1Y2 z3, ab cd7, a b\n8"; String(ordinary) != ordinary {
			t.Errorf("with %q registered, %q became %q", value, ordinary, String(ordinary))
		}
		release()
	}
}

func TestJSONInsideAnotherFormIsMasked(t *testing.T) {
	const value = `Pa"ss\w0rd<9'x`
	register(t, value)
	for name, enc := range map[string]func(string) string{"URL": url.QueryEscape, "XML": encodings[7].encode} {
		text := enc(`{"key":"`) + enc(jsonInner(value)) + enc(`"}`)
		if got, want := String(text), enc(`{"key":"`)+Placeholder+enc(`"}`); got != want {
			t.Errorf("JSON in %s: %q became %q, want %q", name, text, got, want)
		}
	}
}
