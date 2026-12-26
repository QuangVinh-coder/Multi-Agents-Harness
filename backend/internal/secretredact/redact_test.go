package secretredact

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// canary holds every character class that encoders treat differently.
const canary = `C4nary "q\uote"/<&>%+ =é;end`

func register(t *testing.T, values ...string) {
	t.Helper()
	t.Cleanup(Register(values...))
}

func mustHide(t *testing.T, label, text string, forbidden ...string) string {
	t.Helper()
	got := String(text)
	if !strings.Contains(got, Placeholder) {
		t.Errorf("%s: %q was not masked: %q", label, text, got)
	}
	for _, secret := range forbidden {
		if strings.Contains(got, secret) {
			t.Errorf("%s: %q still holds %q", label, got, secret)
		}
	}
	if again := String(got); again != got {
		t.Errorf("%s: masking is not stable: %q became %q", label, got, again)
	}
	return got
}

func TestRegisteredValueIsMaskedInEveryEncoding(t *testing.T) {
	register(t, canary)
	upper := url.QueryEscape(canary)
	lower := upper
	for i := 0; i+2 < len(lower); i++ {
		if lower[i] == '%' {
			lower = lower[:i] + strings.ToLower(lower[i:i+3]) + lower[i+3:]
		}
	}
	asJSON, _ := json.Marshal(canary)
	inJSON := string(asJSON[1 : len(asJSON)-1])
	twice, _ := json.Marshal(inJSON)
	var slogged strings.Builder
	slog.New(slog.NewTextHandler(&slogged, nil)).Info("x", "err", canary)

	for label, encoded := range map[string]string{
		"raw":                canary,
		"query":              upper,
		"query lower hex":    lower,
		"path":               url.PathEscape(canary),
		"percent spaces":     strings.ReplaceAll(upper, "+", "%20"),
		"json":               inJSON,
		"json twice":         string(twice[1 : len(twice)-1]),
		"json without html":  strings.NewReplacer(`\u003c`, "<", `\u003e`, ">", `\u0026`, "&").Replace(inJSON),
		"json ascii":         strings.ReplaceAll(inJSON, "é", `\u00e9`),
		"quoted":             strings.Trim(strconv.Quote(canary), `"`),
		"xml":                strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&#62;", `"`, "&quot;").Replace(canary),
		"slog":               slogged.String(),
		"standard base64":    base64.StdEncoding.EncodeToString([]byte(canary)),
		"raw base64":         base64.RawStdEncoding.EncodeToString([]byte(canary)),
		"url base64":         base64.URLEncoding.EncodeToString([]byte(canary)),
		"raw url base64":     base64.RawURLEncoding.EncodeToString([]byte(canary)),
		"base64 in a query":  url.QueryEscape(base64.StdEncoding.EncodeToString([]byte(canary))),
		"base64 wrapped":     base64.StdEncoding.EncodeToString([]byte(canary))[:20] + "\r\n" + base64.StdEncoding.EncodeToString([]byte(canary))[20:],
		"base64 json escape": strings.ReplaceAll(base64.StdEncoding.EncodeToString([]byte(canary)), "+", `\u002B`),
	} {
		if label == "slog" {
			mustHide(t, label, encoded, "C4nary", "end")
			continue
		}
		text := "before " + encoded + " after"
		got := mustHide(t, label, text, encoded)
		if got != "before "+Placeholder+" after" {
			t.Errorf("%s: %q became %q, want only the secret replaced", label, text, got)
		}
	}
}

func TestRegisteredValueIsMaskedInsideLongerBase64(t *testing.T) {
	const secret = "s3cr3t-Va1ue_9"
	register(t, secret)
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		for before := range 7 {
			for after := range 7 {
				plain := strings.Repeat("u", before) + secret + strings.Repeat("~", after)
				got := String(enc.EncodeToString([]byte(plain)))
				if !strings.Contains(got, Placeholder) {
					t.Fatalf("offset %d/%d not masked: %q", before, after, got)
				}
				for _, part := range strings.Split(got, Placeholder) {
					if decoded, _ := base64.RawURLEncoding.DecodeString(strings.TrimRight(part, "=")); strings.Contains(string(decoded), secret[:4]) || strings.Contains(string(decoded), secret[len(secret)-4:]) {
						t.Fatalf("offset %d/%d leaves %q", before, after, decoded)
					}
				}
			}
		}
	}
	// Positive: unrelated Base64 is untouched.
	other := base64.StdEncoding.EncodeToString([]byte("an ordinary payload of some length"))
	if got := String(other); got != other {
		t.Fatalf("ordinary Base64 changed to %q", got)
	}
}

func TestRegisterCountsReferences(t *testing.T) {
	const secret = "shared-run-secret"
	first, second := Register(secret), Register(secret)
	first()
	first() // releasing twice must not drop the other run's registration
	if got := String(secret); got != Placeholder {
		t.Fatalf("still-registered value = %q", got)
	}
	second()
	if got := String(secret); got != secret {
		t.Fatalf("released value = %q, want it unmasked", got)
	}
}

func TestRegisterIgnoresTrivialValues(t *testing.T) {
	register(t, "", "1", "true", "false", "3000", "100000", "default", "  yes ")
	const text = "1 test, 3000 ms, 100000 tokens, default=true yes"
	if got := String(text); got != text {
		t.Fatalf("trivial values damaged the text: %q", got)
	}
}

func TestRegisterMasksLinesOfMultiLineValue(t *testing.T) {
	register(t, "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0\nBAQEFAASCBKcwggSjAgEAAoI\n-----END KEY-----")
	mustHide(t, "one line", "log: MIIEvQIBADANBgkqhkiG9w0", "MIIEvQ")
}

func TestPatternsMaskUnregisteredCredentials(t *testing.T) {
	leaseToken := "hlt_" + strings.Repeat("ab12", 16)
	for _, tc := range []struct{ text, want string }{
		{"token " + leaseToken + ".", "token [REDACTED]."},
		{`next\n` + leaseToken, `next\n[REDACTED]`},
		{"Bearer abc123DEF", "Bearer [REDACTED]"},
		{"sent bearer eyJhbGciOi.J9.x-y_z then failed", "sent bearer [REDACTED] then failed"},
		{"Bearer%20abc123DEF", "Bearer%20[REDACTED]"},
		{"Authorization: Bearer opaquevalue", "Authorization: Bearer [REDACTED]"},
		{"Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [REDACTED]"},
		{"authorization: token ghp_1a2b3c4d5e next", "authorization: token [REDACTED] next"},
		{"Authorization: 9f8e7d6c5b4a3210", "Authorization: [REDACTED]"},
		{"Authorization: Custom 9f8e7d6c5b4a32zz", "Authorization: Custom [REDACTED]"},
		{`curl -H "Authorization: Basic dXNlcjpwYXNz" http://x`, `curl -H "Authorization: Basic [REDACTED]" http://x`},
		{`{"Authorization":"Basic dXNlcjpwYXNz","a":1}`, `{"Authorization":"Basic [REDACTED]","a":1}`},
		{`map[Authorization:[Basic dXNlcjpwYXNz] Host:[x]]`, `map[Authorization:[Basic [REDACTED]] Host:[x]]`},
		{"Authorization: Digest username=\"u\", response=\"6629\"\nHost: x", "Authorization: Digest [REDACTED]\nHost: x"},
		{"Server=db;User Id=sa;Password=P@ss,w0rd!;Database=x", "Server=db;User Id=sa;Password=[REDACTED];Database=x"},
		{"Server=db;Password=two words;Database=x", "Server=db;Password=[REDACTED];Database=x"},
		{"Server=db;Uid=sa;Pwd=hunter", "Server=db;Uid=sa;Pwd=[REDACTED]"},
		{`Password="a;b c";Database=x`, `Password="[REDACTED]";Database=x`},
		{"PGPASSWORD=postgres psql", "PGPASSWORD=[REDACTED] psql"},
		{"Password%3Dabcdef%3B", "Password%3D[REDACTED]"},
		{"password: hunter2", "password: [REDACTED]"},
		{"password: hunter", "password: [REDACTED]"},
		{"password: 'quoted value'", "password: '[REDACTED]'"},
		{`{"password":"abc","n":1}`, `{"password":"[REDACTED]","n":1}`},
		{`{"password" : 12345, "n":1}`, `{"password" : "[REDACTED]", "n":1}`},
		{`msg="{\"password\":\"a\\\"bc\",\"n\":1}" k=v`, `msg="{\"password\":\"[REDACTED]\",\"n\":1}" k=v`},
		{`<property name="db.password" value="abc"/>`, `<property name="db.password" value="[REDACTED]"/>`},
		{`<add cs="Server=x;Password=abc"/>`, `<add cs="Server=x;Password=[REDACTED]"/>`},
		{"{Password:abcdef User:bob}", "{Password:[REDACTED] User:bob}"},
		{"postgres://bob:s3cret@db:5432/app", "postgres://bob:[REDACTED]@db:5432/app"},
	} {
		if got := String(tc.text); got != tc.want {
			t.Errorf("String(%q)\n got %q\nwant %q", tc.text, got, tc.want)
		} else if again := String(got); again != got {
			t.Errorf("masking %q again gives %q", got, again)
		}
	}
}

func TestPatternsLeaveOrdinaryTextAlone(t *testing.T) {
	for _, text := range []string{
		"commit ddb11772ddf37a29307b93eb03ff51aaa2313805 snap:0123456789abcdef",
		"id 123e4567-e89b-12d3-a456-426614174000 took 1532ms, 98.7% of 65536 bytes",
		`D:\work\passwords\bearer\authorization.go:42: ok`,
		"/home/bearer/password/file.txt",
		"PWD=/d/work/repo\nOLDPWD=/home/me",
		`PWD=C:\work\repo`,
		`{"pwd":"/srv/app"}`,
		"The bearer of this ticket forgot the password again.",
		"Missing bearer token; the Bearer authentication scheme is required",
		`WWW-Authenticate: Bearer realm="api", error="invalid_token"`,
		"password: must be at least 8 characters",
		"password: 8 characters minimum",
		"Password: required",
		"password: sai định dạng",
		"Enter password: \nnext line",
		"--- PASS: TestPasswordReset (0.01s)",
		"password_attempts=3 passwordLength: 12",
		"if password == expected { return }",
		"interface { password: string; token: string }",
		`{"password":null,"hasPassword":true}`,
		`label="Password:" next="field"`,
		"authorization: enabled for 3 routes",
		"Authorization: header is missing",
		"authorization: user 42 denied, request 17",
		"see https://example.com:8080/a@b and git@github.com:org/repo.git",
		"const prefix = \"hlt_\"",
	} {
		if got := String(text); got != text {
			t.Errorf("ordinary text changed\n from %q\n   to %q", text, got)
		}
		if got := Bytes([]byte(text)); string(got) != text {
			t.Errorf("Bytes changed %q to %q", text, got)
		}
	}
}

func TestPrefixNeverLeaksASecretCutByTheLimit(t *testing.T) {
	const secret = "cut-Secret-0123456789"
	register(t, secret)
	// "bWU6" is "me:", so everything after it encodes the secret.
	for _, prefix := range []string{"", "bWU6"} {
		encoded := secret
		if prefix != "" {
			encoded = prefix + base64.StdEncoding.EncodeToString([]byte(secret))
		}
		for before := range len(encoded) + 1 {
			text := strings.Repeat(".", 100-before) + encoded + strings.Repeat(".", 50)
			got, truncated := Prefix(text, 100)
			if !truncated || len(got) > 100 {
				t.Fatalf("Prefix = %d bytes, truncated %v", len(got), truncated)
			}
			if rest := strings.Trim(got, "."); !strings.HasPrefix(prefix+Placeholder, rest) {
				t.Fatalf("secret cut after %d bytes leaves %q", before, rest)
			}
		}
	}
	for _, tc := range []struct {
		text, want string
		limit      int
		truncated  bool
	}{{"abcdef", "abcdef", 6, false}, {"abcdef", "abc", 3, true}, {"", "", 0, false}} {
		if got, truncated := Prefix(tc.text, tc.limit); got != tc.want || truncated != tc.truncated {
			t.Errorf("Prefix(%q, %d) = %q, %v", tc.text, tc.limit, got, truncated)
		}
	}
}

func TestJSONStaysValidAndExact(t *testing.T) {
	register(t, canary)
	raw, _ := json.Marshal(map[string]any{
		"summary": "failed with " + canary,
		"nested":  []any{map[string]any{"Authorization": []string{"Basic dXNlcjpwYXNz"}, "password": "plain", "big": json.Number("9007199254740993")}},
		"sha":     "ddb11772ddf37a29307b93eb03ff51aaa2313805",
	})
	masked := JSON(string(raw))
	var doc struct {
		Summary, SHA string
		Nested       []map[string]json.RawMessage
	}
	if err := json.Unmarshal([]byte(masked), &doc); err != nil {
		t.Fatalf("masked document is invalid: %v\n%s", err, masked)
	}
	if doc.Summary != "failed with "+Placeholder || doc.SHA != "ddb11772ddf37a29307b93eb03ff51aaa2313805" {
		t.Errorf("unexpected fields: %+v", doc)
	}
	if got := string(doc.Nested[0]["big"]); got != "9007199254740993" {
		t.Errorf("integer became %s", got)
	}
	if got := fmt.Sprintf("%s %s", doc.Nested[0]["Authorization"], doc.Nested[0]["password"]); got != `["Basic [REDACTED]"] "[REDACTED]"` {
		t.Errorf("credentials became %s", got)
	}

	clean := "{\n  \"b\": 9007199254740993, \"a\": \"x < y\" }\n"
	if got := JSON(clean); got != clean {
		t.Errorf("clean document rewritten: %q", got)
	}
	if got := JSON("not json Password=abc"); got != "not json Password=[REDACTED]" {
		t.Errorf("plain text = %q", got)
	}
	if got := JSON(`{"a":"Password=abc","a":"x"}`); strings.Contains(got, "abc") || !json.Valid([]byte(got)) {
		t.Errorf("duplicate key leaks: %s", got)
	}
}

func TestErrorHidesMessageButKeepsIdentity(t *testing.T) {
	wrapped := fmt.Errorf("start Password=abc: %w", os.ErrNotExist)
	got := Error(wrapped)
	if strings.Contains(got.Error(), "abc") || !errors.Is(got, os.ErrNotExist) || errors.Unwrap(got) != nil {
		t.Fatalf("Error = %q, is=%v, unwrap=%v", got, errors.Is(got, os.ErrNotExist), errors.Unwrap(got))
	}
	plain := errors.New("exit status 1")
	if Error(plain) != plain || Error(nil) != nil {
		t.Fatal("clean errors must pass through unchanged")
	}
}

func TestEnvSecretsSelectsSensitiveEntries(t *testing.T) {
	got := EnvSecrets([]string{
		"API_TOKEN=tok-1", "Stripe__ApiKey=key-1", "ConnectionStrings__Default=Data Source=app.db",
		"DATABASE_URL=postgres://u:p%40ss@h/db", "APP_DSN=Server=x;Password=inner1",
		"KEYBOARD_LAYOUT=us-intl", "TLS_KEY_FILE=/etc/key.pem", "NODE_ENV=production", "EMPTY_TOKEN=", "PWD=/repo",
	})
	want := []string{
		"tok-1", "key-1", "Data Source=app.db",
		"postgres://u:p%40ss@h/db", "p%40ss", "p@ss", "Server=x;Password=inner1", "inner1",
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("EnvSecrets = %q\nwant %q", got, want)
	}
}

func TestConcurrentUse(t *testing.T) {
	const keep = "always-registered-secret"
	register(t, keep)
	var wg sync.WaitGroup
	for worker := range 8 {
		wg.Go(func() {
			for i := range 200 {
				own := fmt.Sprintf("worker-%d-secret-%d", worker, i)
				release := Register(own, keep)
				if got := String(own + " " + keep); got != Placeholder+" "+Placeholder {
					t.Errorf("worker %d saw %q", worker, got)
				}
				release()
			}
		})
	}
	wg.Wait()
}

func TestMaskingHostileTextStaysLinear(t *testing.T) {
	register(t, canary)
	for _, unit := range []string{`\`, "%25", "password=", `password="`, "bearer ", "authorization: ", "://", "&#", "A"} {
		started := time.Now()
		String(strings.Repeat(unit, (1<<20)/len(unit)))
		if took := time.Since(started); took > 20*time.Second {
			t.Errorf("1 MiB of %q took %s", unit, took)
		}
	}
}
