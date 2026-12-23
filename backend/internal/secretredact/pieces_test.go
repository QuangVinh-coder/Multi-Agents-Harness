package secretredact

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"path/filepath"
	"strings"
	"testing"
)

const (
	pieceToken = "glx_7Rk2pVq9TzWm4NsYb6HcJd8LfXg3Ea5Uo1Ki"
	pieceHex   = "9f3a7c1be4d2086f5a9b0c7d3e1f8264"
)

func TestPiecesOfTokensAreMaskedWhereverTheyStand(t *testing.T) {
	register(t, pieceToken, pieceHex, `Kx"3pQ<9zL&r5V\tYb7/N+c2Md9Hf`, "Zx4Qn8Wd3kPv5Jt6Rb")
	encoded := base64.StdEncoding.EncodeToString([]byte("me:" + pieceToken))
	for name, tc := range map[string]struct{ text, want string }{
		"timestamps":        {"2026-12-23 01:02:03 key glx_7Rk2pVq9TzW\n2026-12-23 01:02:03 m4NsYb6HcJd8LfXg3Ea5Uo1Ki", "2026-12-23 01:02:03 key " + Placeholder + "\n2026-12-23 01:02:03 " + Placeholder},
		"container prefix":  {"web_1 | WARNING: glx_7Rk2pVq9TzWm4N\nweb_1 | WARNING: \nweb_1 | sYb6HcJd8LfXg3Ea5Uo1Ki end", "web_1 | WARNING: " + Placeholder + "\nweb_1 | WARNING: \nweb_1 | " + Placeholder + " end"},
		"npm prefix":        {"npm ERR! glx_7Rk2pVq9Tz\nnpm ERR! Wm4NsYb6HcJd8LfXg3Ea5Uo1Ki", "npm ERR! " + Placeholder + "\nnpm ERR! " + Placeholder},
		"colors":            {"\x1b[33mglx_7Rk2pVq9TzWm4NsY\x1b[0m\x1b[1mb6HcJd8LfXg3Ea5Uo1Ki\x1b[0m", "\x1b[33m" + Placeholder + "\x1b[0m\x1b[1m" + Placeholder + "\x1b[0m"},
		"table":             {"| glx_7Rk2pVq9TzW |\n| m4NsYb6HcJd8LfX |\n| g3Ea5Uo1Ki      |", "| " + Placeholder + " |\n| " + Placeholder + " |\n| " + Placeholder + "      |"},
		"cut column":        {"user  key glx_7Rk2pV\nother key none", "user  key " + Placeholder + "\nother key none"},
		"cut end":           {"key=glx_7Rk2", "key=" + Placeholder},
		"middle part":       {"found (pVq9TzWm) in it", "found (" + Placeholder + ") in it"},
		"JSON strings":      {`["glx_7Rk2pVq9TzWm4NsY", "b6HcJd8LfXg3Ea5Uo1Ki"]`, `["` + Placeholder + `", "` + Placeholder + `"]`},
		"log records":       {`{"msg":"glx_7Rk2pVq9TzWm4NsY"}` + "\n" + `{"msg":"b6HcJd8LfXg3Ea5Uo1Ki"}`, `{"msg":"` + Placeholder + `"}` + "\n" + `{"msg":"` + Placeholder + `"}`},
		"hex":               {"sum 7c1be4d2086f5a9b…", "sum " + Placeholder + "…"},
		"letters next to …": {"(glx_7Rk2...LfXg3Ea5Uo1Ki:String)", "(" + Placeholder + "..." + Placeholder + ":String)"},
		"escaped":           {`{"m":"a pQ\u003c9zL\u0026r5V b"}`, `{"m":"a ` + Placeholder + ` b"}`},
		"escaped twice":     {`"{\"m\":\"a Kx\\\"3pQ<9zL b\"}"`, `"{\"m\":\"a ` + Placeholder + ` b\"}"`},
		"percent":           {"/x?t=pQ%3C9zL%26r5V&n=1", "/x?t=" + Placeholder + "&n=1"},
		"entities":          {"<e m='pQ&lt;9zL&#38;r5V'/>", "<e m='" + Placeholder + "'/>"},
		"Base64":            {"b64 " + encoded[4:20] + "\n01:02:03 " + encoded[20:36], "b64 " + Placeholder + "\n01:02:03 " + Placeholder},
		"after a backslash": {`{"m":"C:\\8Wd3kPv5J","n":"C:\\\\Qn8Wd3kPv5J"}`, `{"m":"C:\\` + Placeholder + `","n":"C:\\\\` + Placeholder + `"}`},
		"after an escape":   {`{"m":"1\n8Wd3kPv5J"}`, `{"m":"1\n` + Placeholder + `"}`},
		"between escapes":   {`{"m":"C:\\\u0026r5V\\tYb7/\\"}`, `{"m":"C:\\` + Placeholder + `\\"}`},
	} {
		got := String(tc.text)
		if got != tc.want {
			t.Errorf("%s: %q\n got %q\nwant %q", name, tc.text, got, tc.want)
		}
		if again := String(got); again != got {
			t.Errorf("%s: masking %q again gives %q", name, got, again)
		}
	}
}

// TestPiecesLeaveOrdinaryTextAlone registers values made of ordinary words,
// numbers, and addresses.
func TestPiecesLeaveOrdinaryTextAlone(t *testing.T) {
	register(t,
		"GameServer-Database-Production-Main", "sk_canary_0123456789abcdefABCDEF0123456789xyzW", "correct horse battery staple 2026",
		"postgres://bob:Xy7Kp2Qm9Rt4Wz8Lb3@127.0.0.1:5432/database2026", "Server=127.0.0.1;Database=shop2026;User Id=gameuser01;Password=Vb6Nq1Zx8Cw3Le5T",
		"DefaultEndpointsProtocol=https;AccountName=gameuser01;AccountKey=Lp7+Rk2/Vq9TzWm4NsYb6HcJd8LfXg3Ea5Uo1Ki==;EndpointSuffix=core.windows.net",
		"https://hooks.example.invalid/services/T0123/B0123", "/home/player/projects/game2026/secret.txt", `C:\Users\player\projects\game2026\secret.txt`, "short-Val1",
	)
	for _, text := range []string{
		"GameServer started, Database ready, Production build", "commit ddb11772ddf37a29307b93eb03ff51aaa2313805 snap:0123456789abcdef id 89abcdef",
		"the horse battery staple 2026 is correct", "http://127.0.0.1:5432/database2026 and Database=shop2026;User Id=gameuser01;",
		"see https://hooks.example.invalid/services/ for help", "/home/player/projects/game2026/src/main.go:12", `C:\Users\player\projects\game2026\src\main.go:12`,
		"short-Va l1", "%2B%2F%3D%2B%2F%3D%2B%2F%3D", "sk_canary tests",
	} {
		if got := String(text); got != text {
			t.Errorf("%q became %q, want it unchanged", text, got)
		}
	}
	// The secret part of an address or a connection string counts on its own.
	for text, want := range map[string]string{
		"01:02 7Kp2Qm9Rt4\n01:03 Wz8Lb3 end":         "01:02 " + Placeholder + "\n01:03 Wz8Lb3 end",
		"login with 6Nq1Zx8Cw3Le5T... failed":        "login with " + Placeholder + "... failed",
		"AccountName=gameuser01;AccountKey=Lp7+Rk…":  "AccountName=gameuser01;AccountKey=Lp7+Rk…",
		"01:02 AccountKey=Lp7+Rk2/V\n01:03 q9TzWm4N": "01:02 AccountKey=" + Placeholder + "\n01:03 " + Placeholder,
		"GameServer-Database-Production is loaded":   Placeholder + " is loaded",
	} {
		if got := String(text); got != want {
			t.Errorf("%q became %q, want %q", text, got, want)
		}
	}
}

func TestPathsAndTokensAreToldApart(t *testing.T) {
	for _, value := range []string{"/Kx3pQ9zLr5VtYb7Nc2Md", "~Kx3pQ9zLr5VtYb7Nc2Md", `\Kx3pQ9zLr5VtYb7Nc2Md`, "//3pQ9zLr5VtYb7Nc2Md", "/ab/Kx3pQ9zLr5VtYb7Nc2Md==", "/rsca/Uua/Bsqlc8w1/MeX1Y1i+bOqw==",
		"/Q/dntivIR+X/JCU+gsJRRkxh/jvJILaPBDRxnrSGkQ==", "/N/fZMWCIxrlxfQuRbBjRmmhLpbJz68jwooCW", "/k3x9q7z2m4p8w1v5t6r0", "ops/Kx3pQ9zLr5VtYb7Nc2Md.json"} {
		release := Register(value)
		if got := String("a " + value[len(value)-17:] + " b"); got != "a "+Placeholder+" b" {
			t.Errorf("a piece of %q is left: %q", value, got)
		}
		release()
	}
	for _, value := range []string{"/run/secrets/db1/token2026", "~/keys/service-account2026", `C:\keys\service\token2026`, `\\server1\share\token2026`, "/etc/token-2026.json",
		"/Users/player/AppData/Token2026", "../shop/keys/token-2026.pem", "deploy/keys/token-2026.pem"} {
		release := Register(value)
		text := "a " + value[len(value)-17:] + " b"
		if got := String(text); got != text {
			t.Errorf("a piece of the path %q was masked: %q", value, got)
		}
		if got := String("open " + value + ": denied"); got != "open "+Placeholder+": denied" {
			t.Errorf("the path %q as a whole became %q", value, got)
		}
		release()
	}
}

func TestLooksRandom(t *testing.T) {
	for value, want := range map[string]bool{
		pieceToken: true, pieceHex: true, "k3x9q7z2m4p8w1v5t6r0": true, "Kx+pQ/zLrVtYbNcMd9HfWq==": true, "hVkQwZrTnBxLpMsDcFgJ": true,
		"development-server-2": false, "eu-west-1.compute.example.com": false, "claude-3-5-sonnet-20241022": false, "checkout,search,login": false,
		"/run/secrets/db1/token2026": false, "http://localhost:8787/v1/Kx3pQ9zLr5": false, "TestUserLogin_WithTwoSessions2": false, "Kx3pQ9zLr5": false,
	} {
		if LooksRandom(value) != want {
			t.Errorf("LooksRandom(%q) = %v", value, !want)
		}
	}
}

// TestWrappedValuesLeaveNothingBehind breaks values of every kind, in every
// encoding, with what Windows PowerShell puts between the lines of a console.
func TestWrappedValuesLeaveNothingBehind(t *testing.T) {
	checkWrapped(t, rand.New(rand.NewPCG(4, 1)), 6)
}

func checkWrapped(t *testing.T, r *rand.Rand, rounds int) {
	surroundings := [][2]string{
		{"Upload with the key ", " failed\r\nnext line"}, {"WARNING: Tải lên bằng khóa ", " bị máy chủ từ chối, hãy thử lại"},
		{"(", ")"}, {"chìa khóa: '", "'\n"}, {"", ""}, {"line one\r\n", "\r\nline two"},
	}
	for _, kind := range secretKinds {
		for _, enc := range encodings {
			for range rounds {
				value := kind.make(r)
				release := Register(value)
				parts := breakAt(r, enc.encode(value), pick(r, 2, 2, 3, 5, 400))
				var wrapped strings.Builder
				for i, part := range parts {
					if i > 0 {
						if enc.name == "raw" && r.IntN(2) == 0 {
							part = strings.TrimPrefix(part, " ") // word wrapping drops the blank
						}
						wrapped.WriteString(consoleGap(r))
					}
					wrapped.WriteString(part)
				}
				record, around := pick(r, records...), pick(r, surroundings...)
				if strings.Contains(value, "Password=") {
					around = surroundings[r.IntN(2)] // that pattern reads up to a blank
				}
				before, after := record.encode(around[0]), record.encode(around[1])
				text := before + record.encode(wrapped.String()) + after
				got := String(text)
				rest, intact := strings.CutPrefix(got, before)
				if intact {
					rest, intact = strings.CutSuffix(rest, after)
				}
				leftover := strings.Replace(rest, Placeholder, "", 1)
				masked := leftover == "" && rest != ""
				if enc.rest > 0 {
					masked = leftover != rest && len(consoleGaps.ReplaceAllString(leftover, "")) <= enc.rest
				}
				if !intact || !masked || newJudge(value).revealed(got) != "" {
					t.Fatalf("%s as %s in %s: %q\nis left of %q\nin %q", kind.name, enc.name, record.name, got, value, text)
				}
				if again := String(got); again != got {
					t.Fatalf("masking %q again gives %q", got, again)
				}
				release()
			}
		}
	}
}

// TestBrokenTokensRevealNoPiece breaks tokens with anything else and drops
// parts of them.
func TestBrokenTokensRevealNoPiece(t *testing.T) {
	checkBroken(t, rand.New(rand.NewPCG(4, 2)), 14)
}

func checkBroken(t *testing.T, r *rand.Rand, rounds int) {
	checked := 0
	for _, kind := range secretKinds {
		if !kind.token {
			continue
		}
		for _, enc := range encodings {
			for range rounds {
				value := kind.make(r)
				release := Register(value)
				judge := newJudge(value)
				record := pick(r, records...)
				if strings.HasPrefix(enc.name, "JSON") {
					record = records[0]
				}
				var text strings.Builder
				type part struct{ start, end int }
				var gaps []part
				gap := func(s string) {
					s = record.encode(s)
					gaps = append(gaps, part{text.Len(), text.Len() + len(s)})
					text.WriteString(s)
				}
				gap("Gửi yêu cầu bằng khóa ")
				for i, piece := range breakAt(r, enc.encode(value), pick(r, 1, 2, 3, 4, 7)) {
					if i > 0 {
						gap(strangeGap(r))
					}
					if i > 0 && r.IntN(4) == 0 {
						continue // a tool cut this part
					}
					text.WriteString(record.encode(piece))
				}
				gap(pick(r, " was refused by the gateway", "\n", "...", " |", "\" }", " bị từ chối"))

				if judge.revealed(text.String()) != "" {
					checked++
				}
				got := String(text.String())
				if piece := judge.revealed(got); piece != "" {
					t.Fatalf("%s as %s in %s: %q of %q is left in\n%q\nfrom\n%q", kind.name, enc.name, record.name, piece, value, got, text.String())
				}
				if again := String(got); again != got {
					t.Fatalf("masking %q again gives %q", got, again)
				}
				// What stands between the pieces stays. A few characters next to
				// a piece may continue the value by chance.
				for _, s := range findSpans(text.String()) {
					for _, g := range gaps {
						if from, to := max(s.start, g.start), min(s.end, g.end); from < to && len(strings.TrimSpace(decodeEscapes(decodeEscapes(text.String()[from:to])))) > 3 {
							t.Fatalf("%s as %s: %q was masked in %q", kind.name, enc.name, text.String()[from:to], text.String())
						}
					}
				}
				release()
			}
		}
	}
	if checked < rounds*len(encodings) {
		t.Fatalf("only %d texts showed a piece before masking, so this proves nothing", checked)
	}
}

func TestBrokenValuesAreMaskedByEveryEntryPoint(t *testing.T) {
	register(t, pieceToken)
	for text, want := range map[string]string{
		"web_1 | sent glx_7Rk2pVq9TzWm4N\nweb_1 | sYb6HcJd8LfXg3Ea5Uo1Ki, máy chủ từ chối\n":                  "web_1 | sent " + Placeholder + "\nweb_1 | " + Placeholder + ", máy chủ từ chối\n",
		"WARNING: sent glx_7Rk2pVq9TzWm4N\nWARNING: \r\nsYb6HcJd8LfXg3\nWARNING: Ea5Uo1Ki, máy chủ từ chối\n": "WARNING: sent " + Placeholder + ", máy chủ từ chối\n",
	} {
		if got := String(text); got != want {
			t.Fatalf("String = %q, want %q", got, want)
		}
		if got := string(Bytes([]byte(text))); got != want {
			t.Errorf("Bytes = %q", got)
		}
		if got := Error(errors.New(text)); got.Error() != want {
			t.Errorf("Error = %q", got)
		}
		for limit := range len(text) + 1 {
			if got, _ := Prefix(text, limit); !strings.HasPrefix(want, got) || len(got) > limit {
				t.Fatalf("Prefix(%d) = %q, want a start of %q", limit, got, want)
			}
		}
		document := func(out, part, key string) string {
			raw, err := json.Marshal(map[string]any{"out": out, "parts": []string{part, "x"}, key: 9007199254740993})
			if err != nil {
				t.Fatal(err)
			}
			return string(raw)
		}
		raw, wantJSON := document(text, pieceToken[20:], pieceToken[5:]), document(want, Placeholder, Placeholder)
		if got := JSON(raw); got != wantJSON {
			t.Errorf("JSON\n got %s\nwant %s", got, wantJSON)
		}
		// Two documents in one text are masked as text and stay valid too.
		if got := String(raw + "\n" + raw); got != wantJSON+"\n"+wantJSON {
			t.Errorf("String of JSON lines\n got %s\nwant %s", got, wantJSON)
		}
		dir := t.TempDir()
		files := map[string][2][]byte{
			"run.log": {[]byte(text), []byte(want)}, "redirected.txt": {utf16LE(text), utf16LE(want)}, "out.json": {[]byte(raw), []byte(wantJSON)},
		}
		for name, data := range files {
			writeFile(t, filepath.Join(dir, name), data[0])
		}
		if err := EvidenceDir(dir); err != nil {
			t.Fatal(err)
		}
		for name, data := range files {
			if got := readFile(t, filepath.Join(dir, name)); string(got) != string(data[1]) {
				t.Errorf("%s = %q, want %q", name, got, data[1])
			}
		}
	}
}
