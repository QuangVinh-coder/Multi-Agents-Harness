package secretredact

import (
	"encoding/base64"
	"encoding/json"
	"net/url"
	"strings"
	"testing"
)

const (
	unregisteredPassword = "Unreg!Pw-Canary-2026"
	unregisteredToken    = "ghx_UnregOpaqueCanary0123456789abcdefWXYZ"
)

func TestRecognizedCredentialIsMaskedEverywhereInTheText(t *testing.T) {
	const seen = "Server=db;User Id=sa;Password=" + unregisteredPassword + "\nAuthorization: Bearer " + unregisteredToken + "\n"
	const masked = "Server=db;User Id=sa;Password=" + Placeholder + "\nAuthorization: Bearer " + Placeholder + "\n"
	for text, want := range map[string]string{
		"login " + unregisteredPassword + " failed":                              "login " + Placeholder + " failed",
		"token=<" + unregisteredToken + ">":                                      "token=<" + Placeholder + ">",
		"+ Error : ...User Id=sa;Passwor \r\n   d=Unreg!Pw-Ca \r\n   nary-2026":  "+ Error : ...User Id=sa;Passwor \r\n   d=" + Placeholder,
		"headers sent: Bearer \r\n" + unregisteredToken:                          "headers sent: Bearer \r\n" + Placeholder,
		"(Khong ket noi d...!Pw-Canary-2026:String) [], X":                       "(Khong ket noi d..." + Placeholder + ":String) [], X",
		"(ghx_UnregOpaque...):":                                                  "(" + Placeholder + "...):",
		"/login?p=" + url.QueryEscape(unregisteredPassword) + "&x":               "/login?p=" + Placeholder + "&x",
		"b64 " + base64.StdEncoding.EncodeToString([]byte(unregisteredPassword)): "b64 " + Placeholder,
	} {
		for _, order := range [][2]string{{seen + text, masked + want}, {text + "\n" + seen, want + "\n" + masked}} {
			got := String(order[0])
			if got != order[1] {
				t.Errorf("String(%q)\n got %q\nwant %q", order[0], got, order[1])
			}
			if again := String(got); again != got {
				t.Errorf("masking %q again gives %q", got, again)
			}
		}
	}
	// Knowledge ends with the call: nothing reaches the registry.
	if alone := "login " + unregisteredPassword; String(alone) != alone {
		t.Errorf("a later text was masked: %q", String(alone))
	}
	for text, want := range map[string]string{
		// Punctuation or encoding of the context is not part of the value.
		"sent Bearer abc123DEF456. Then abc123DEF456 again": "sent Bearer [REDACTED] Then [REDACTED] again",
		"postgres://bob:p%40ss-w0rd9@db/app and p@ss-w0rd9": "postgres://bob:[REDACTED]@db/app and [REDACTED]",
		"Password=Secret!Canary-Value; Secret!Canary-Value": "Password=[REDACTED]; [REDACTED]",
	} {
		if got := String(text); got != want {
			t.Errorf("String(%q)\n got %q\nwant %q", text, got, want)
		}
	}
}

func TestOrdinaryRecognizedValuesDoNotSpread(t *testing.T) {
	for _, value := range []string{
		"postgres", "hunter", "abc", "abc123", "secret", "changeme", "development", "production", "test-results", "access_token_value",
		"20261222", "1234567890", "127.0.0.1", "2026-12-22",
		"/run/secrets/db1", `C:\keys\db1.txt`, "$env:DB_PASS1", "${DB_PASS1}", "%DB_PASS1%", "@password1", "args[0].password", "getPassword1()",
		"ConfigurationManager.AppSettings", "two words1",
	} {
		rest := "\nstep " + value + " finished, see " + value + " and " + value + "...\n"
		got := String("Server=db;Password=" + value + ";Database=x" + rest)
		if want := "Server=db;Password=" + Placeholder + ";Database=x" + rest; got != want {
			t.Errorf("%q spread:\n got %q\nwant %q", value, got, want)
		}
	}
	const report = "ok  \texample/auth\t0.51s\nenter password: \nBearer token is missing\npassword: required\n--- PASS: TestToken2026 (0.00s)\n"
	if got := String(report); got != report {
		t.Errorf("ordinary report became %q", got)
	}
}

func TestPrefixAndJSONSpreadLikeString(t *testing.T) {
	// The telling context lies past the limit, the bare copy before it.
	text := "copy " + unregisteredPassword + strings.Repeat(".", 100) + "\nPassword=" + unregisteredPassword
	got, truncated := Prefix(text, 60)
	if want := String(text)[:60-len(unregisteredPassword)+len(Placeholder)]; !truncated || got != want {
		t.Errorf("Prefix = %q, %v; want %q", got, truncated, want)
	}

	raw, err := json.Marshal(map[string]any{
		"a_copy":  "login " + unregisteredPassword + " failed",
		"b_list":  []any{"(x...!Pw-Canary-2026:String)", "wrapped Unreg!Pw-Ca\n  nary-2026", unregisteredToken},
		"c_auth":  map[string]any{"Authorization": "Bearer " + unregisteredToken},
		"d_login": map[string]any{"password": unregisteredPassword, "user": "postgres"},
		"e_plain": "postgres 9007199254740993", unregisteredToken: json.Number("9007199254740993"),
	})
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"[REDACTED]":9007199254740993,"a_copy":"login [REDACTED] failed","b_list":["(x...[REDACTED]:String)","wrapped [REDACTED]","[REDACTED]"],` +
		`"c_auth":{"Authorization":"Bearer [REDACTED]"},"d_login":{"password":"[REDACTED]","user":"postgres"},"e_plain":"postgres 9007199254740993"}`
	if got := JSON(string(raw)); got != want {
		t.Errorf("JSON\n got %s\nwant %s", got, want)
	}
	// A duplicate key hides the telling field from the decoder, not from the text.
	if got := JSON(`{"a":"Password=` + unregisteredPassword + `","a":"copy ` + unregisteredPassword + `"}`); got != `{"a":"copy [REDACTED]"}` {
		t.Errorf("duplicate key: %s", got)
	}
	clean := `{ "password": "postgres1", "note": "postgres" }`
	if got := JSON(clean); got != `{"note":"postgres","password":"[REDACTED]"}` {
		t.Errorf("a common word spread: %s", got)
	}
}
