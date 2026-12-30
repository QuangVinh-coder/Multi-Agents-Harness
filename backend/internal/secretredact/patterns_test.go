package secretredact

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

const (
	nextLineToken    = "glx_7Rk2pVq9TzWm4NsYb6HcJd8LfXg3Ea5Uo1Ki"
	nextLinePassword = "Mua-Thu!Ha9Noi@77"
	nextLineBasic    = "ZGVwbG95LWJvdDpLeDcjbVEyIXZSOSR0VzR6"
)

// nextLineJWT fills two lines of a console and leaves 60 characters.
var nextLineJWT = "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9." + strings.Repeat("Qx7Lm2VtKp9Wz4Nb", 12) + "." + strings.Repeat("cR8fYh3Jd5", 6) + "k2Tn8w9Z"

// TestTokenOnTheNextLineIsMasked covers what Windows PowerShell does to a value
// that nobody registered: it moves the value to the next line as a whole, or
// fills whole lines with it.
func TestTokenOnTheNextLineIsMasked(t *testing.T) {
	jwt := nextLineJWT
	if len(jwt) != 119+119+60 {
		t.Fatalf("the JWT has %d characters", len(jwt))
	}
	for text, want := range map[string]string{
		// The line ends right after the keyword.
		"sent Authorization: Bearer \r\n" + nextLineToken + " and stopped":       "sent Authorization: Bearer \r\n" + Placeholder + " and stopped",
		"the client sent Bearer\n" + nextLineToken + "\nnext line":               "the client sent Bearer\n" + Placeholder + "\nnext line",
		"WARNING: sent Bearer \nWARNING: " + nextLineToken + ", retrying":        "WARNING: sent Bearer \nWARNING: " + Placeholder + ", retrying",
		"WARNING: sent Bearer \nWARNING: \r\n\r\n  " + nextLineToken + " end":    "WARNING: sent Bearer \nWARNING: \r\n\r\n  " + Placeholder + " end",
		"VERBOSE: Authorization: Basic \nVERBOSE: " + nextLineBasic + " refused": "VERBOSE: Authorization: Basic \nVERBOSE: " + Placeholder + " refused",
		"headers sent: Bearer \r\n" + unregisteredToken + " refused":             "headers sent: Bearer \r\n" + Placeholder + " refused",
		"DEBUG: Authorization:\nDEBUG: " + nextLineToken + " refused":            "DEBUG: Authorization:\nDEBUG: " + Placeholder + " refused",
		"Server=db;User Id=sa;Password=\r\n   " + nextLinePassword + ";Encrypt":  "Server=db;User Id=sa;Password=\r\n   " + Placeholder + ";Encrypt",
		"Gửi yêu cầu với tiêu đề Bearer \r\n" + nextLineToken + " bị từ chối":    "Gửi yêu cầu với tiêu đề Bearer \r\n" + Placeholder + " bị từ chối",
		// The value fills the rest of its line, and lines after it.
		"sent Bearer " + jwt[:80] + "\n" + jwt[80:] + " and stopped":                                                         "sent Bearer " + Placeholder + " and stopped",
		"sent Bearer " + jwt[:80] + " \r\n   " + jwt[80:200] + " \r\n   " + jwt[200:] + " (x)":                               "sent Bearer " + Placeholder + " (x)",
		"WARNING: sent Bearer \r\n" + jwt[:119] + "\nWARNING: \r\n" + jwt[119:238] + "\nWARNING: " + jwt[238:] + " roi dung": "WARNING: sent Bearer \r\n" + Placeholder + " roi dung",
		"Pwd=" + jwt[:60] + "\nWARNING: " + jwt[60:160] + "\nnext line":                                                      "Pwd=" + Placeholder + "\nnext line",
		"Authorization: Basic " + jwt[:60] + "\r\n" + jwt[60:160] + "\r\nnext line":                                          "Authorization: Basic " + Placeholder + "\r\nnext line",
		"WARNING: sent Bearer ey\nWARNING: " + jwt[2:122] + "\nnext line":                                                    "WARNING: sent Bearer " + Placeholder + "\nnext line",
		"DEBUG: Authorization: Bearer e\nDEBUG: \n" + jwt[1:121] + "\nDEBUG: next line":                                      "DEBUG: Authorization: Bearer " + Placeholder + "\nDEBUG: next line",
		// Lines can end a few letters after a dot of the token.
		"DEBUG: sent Bearer \r\n" + jwt[:37] + "ey\nDEBUG: \n" + jwt[39:159] + "\nnext line": "DEBUG: sent Bearer \r\n" + Placeholder + "\nnext line",
		"sent Bearer " + jwt[:60] + "\n" + jwt[60:150] + ".dj\n" + jwt[150:200] + " end":     "sent Bearer " + Placeholder + " end",
		// A copy elsewhere is known from then on, also when lines break it.
		"sent Bearer \r\n" + nextLineToken + "\nretry " + nextLineToken[:9] + "\n" + nextLineToken[9:] + " end": "sent Bearer \r\n" + Placeholder + "\nretry " + Placeholder + " end",
		"sent Bearer " + jwt[:80] + "\n" + jwt[80:] + " x\ncopy " + jwt + " end":                                "sent Bearer " + Placeholder + " x\ncopy " + Placeholder + " end",
		"Bearer " + nextLineToken + "\n" + jwt[60:160] + "\ncopy " + nextLineToken:                              "Bearer " + Placeholder + "\ncopy " + Placeholder,
	} {
		got := String(text)
		if got != want {
			t.Errorf("String(%q)\n got %q\nwant %q", text, got, want)
		}
		if again := String(got); again != got {
			t.Errorf("masking %q again gives %q", got, again)
		}
	}
}

// ordinaryStarts begin an ordinary line of a build or test log.
var ordinaryStarts = []string{
	"src/Net/GatewayClient.cs(12,5): error CS1002: ; expected", `Assets\Scripts\Login.cs(88,13): error CS0103: The name 'x' does not exist`,
	"main_test.go:42: expected 200, got 401", "ERROR: 3 of 16 checks failed", "npm ERR! code ELIFECYCLE",
	`    at GatewayClient.Send() in D:\src\GatewayClient.cs:line 88`, "    login_test.go:88: want 200", "Traceback (most recent call last):",
	"FAIL: TestLogin", "exit status 1", "AssertionError: expected 401 to equal 200", "GatewayTests.cs:line 17", "\tmain_test.go:42: boom",
	"[ERROR] build failed", "--- FAIL: TestLogin (0.01s)", `{"level":"error","code":17}`, "The build failed in LoginTests",
	"login_test.go:15: want 200, got 401", "2026-12-23T04:05:06.789Z INFO next request", "ddb11772ddf37a29307b93eb03ff51aaa2313805 is the commit",
	"123e4567-e89b-12d3-a456-426614174000 is the request", "TestLoginV2ReturnsTheTokenOfUser7AndStopsAfterwards (0.01s)", "https://example.invalid/Docs/V2/Login7?page=3",
	"Assets/Prefabs/Player2026/Weapons/SwordOfLevel3/Blade.prefab: missing script", "GatewayClientForServer2026Tests.Designer.cs(17,3): warning CS0649",
	"sha256:9f3a7c1be4d2086f5a9b0c7d3e1f82649f3a7c1be4d2086f5a9b0c7d3e1f8264 pulled", "Kiểm tra đăng nhập thất bại ở bước 12",
	"index-BkT3xQ9zLr5VtYb7Nc2Md8Hf4Jw6Ks1Pn0Rg.js was written", "/c/Users/player/AppData/Local/Temp/4dD6e29A11e152B8/4582E6fb-f3E0-4147-bB12-745d041E4265 is full",
	"/nix/store/9Krlz8vny65Gdc8s7kPb6lkx8Cd02c25B-default-builder is missing", "~/.cache/Kx3pQ9zLr5VtYb7Nc2Md8Hf4Jw6Ks1Pn0Rg/Qx7Lm2VtKp9W",
}

// TestTheLineAfterACredentialStays checks that a complete credential ends with
// its line, whatever its length is and whatever follows.
func TestTheLineAfterACredentialStays(t *testing.T) {
	credentials := map[string]string{
		"Authorization: Bearer glx_7Rk2pVq9TzWm4NsYb6HcJd8Lf":   "Authorization: Bearer " + Placeholder,
		"Password=" + nextLinePassword:                          "Password=" + Placeholder,
		"Authorization: Basic ZGVwbG95LWJvdDpLeDcjbVEyIXZS":     "Authorization: Basic " + Placeholder,
		"lease hlt_9f3a7c1be4d2086f5a9b0c7d3e1f8264":            "lease " + Placeholder,
		"open postgres://bob:" + nextLinePassword + "@db.local": "open postgres://bob:" + Placeholder + "@db.local",
	}
	announced := []string{"the client sent Bearer", "sent Authorization: Basic ", "Enter password: ", "User Id=sa;Password=", "the header is Authorization:"}
	for _, before := range []string{"gateway 401, ", "2026-12-23 [gateway] request to https://api.example.invalid/v1/orders was rejected with status 401, "} {
		for _, newline := range []string{"\n", "\r\n", " \r\n", "\nWARNING: ", "\nWARNING: \n"} {
			for _, next := range ordinaryStarts {
				for credential, masked := range credentials {
					text := before + credential + newline + next + "\n"
					if got, want := String(text), before+masked+newline+next+"\n"; got != want {
						t.Errorf("String(%q)\n got %q\nwant %q", text, got, want)
					}
				}
				for _, keyword := range announced {
					text := before + keyword + newline + next + "\n"
					if got := String(text); got != text {
						t.Errorf("String(%q)\n got %q\nwant it unchanged", text, got)
					}
				}
			}
		}
	}
}

// TestValuesEndWithTheirString masks JSON as text, whose messages can end
// within a value or right before it.
func TestValuesEndWithTheirString(t *testing.T) {
	for text, want := range map[string]string{
		`{"msg":"sent {\"password\": \"Zq7!Kx9p","code":17}`:                    `{"msg":"sent {\"password\": \"` + Placeholder + `","code":17}`,
		`{"out":"{\"msg\":\"sent Password: \\\"Zq7!Kx9p\",\"code\":17}","n":2}`: `{"out":"{\"msg\":\"sent Password: \\\"` + Placeholder + `\",\"code\":17}","n":2}`,
		`{"msg":"lacks \"password\":","code":17}`:                               `{"msg":"lacks \"password\":","code":17}`,
		`body := "{\"password\":" + quoted + "}"`:                               `body := "{\"password\":" + quoted + "}"`,
		`{"msg":"sent {\"password\":\"Zq7!\\\"Kx9p\"}","code":17}`:              `{"msg":"sent {\"password\":\"` + Placeholder + `\"}","code":17}`,
	} {
		if got := String(text); got != want {
			t.Errorf("String(%s)\n got %s\nwant %s", text, got, want)
		}
	}
}

func TestLongOrdinaryLinesStayUnchanged(t *testing.T) {
	const filler = "lorem ipsum dolor sit amet consectetur "
	ends := []string{
		"the user forgot the password", "the policy checks the password:", "requests are sent without a bearer", "the server expects Bearer",
		"the scheme is Bearer or Basic", "missing Authorization:", "the header is called Authorization", "see https://", "the prefix is hlt_", "stop",
		"wrong pass", "it was a", "set the pwd", "asks for password=", "expects Authorization: Bearer",
	}
	starts := []string{
		"and the test went on with the next step as usual", "token is required for this route, so the test stops here", "word was reset by the user and then checked again",
		"authentication failed for 3 of 12 users in the last run", "must be at least 8 characters long and hold a digit", "required", "", "    + CategoryInfo          : NotSpecified: (:) [], X",
		"2026-12-22 12:00:01 INFO server started on port 8080", "tokens are rotated each day", "--- PASS: TestPasswordReset (0.01s)", "[12:00:01] done", "error: 3 tests failed",
	}
	for _, width := range []int{79, 80, 100, 119, 120, 200} {
		for _, end := range ends {
			for _, start := range starts {
				first := strings.Repeat(filler, 6)[:width-1-len(end)] + " " + end
				for _, newline := range []string{"\n", "\r\n", " \n", "\n    "} {
					text := first + newline + start + "\n" + first + "\n"
					if got := String(text); got != text {
						t.Errorf("ordinary text changed\nfrom %q\n  to %q", text, got)
					}
				}
			}
		}
	}
	// Source code hides a value that ends a line, and nothing of the next line.
	const value = "    return connect(host, port, database, user, options, timeout, Password=Zq12!Pw-Canary,"
	const code = value + "\n    retries=3)\n"
	if got, want := String(code), strings.Replace(code, "Zq12!Pw-Canary,", Placeholder, 1); got != want {
		t.Errorf("source code became %q, want %q", got, want)
	}
	for _, text := range []string{
		fmt.Sprintf("%s\n%s\n", strings.Repeat("=", 119), strings.Repeat("-", 119)),
		"\tcase requestscope.CredentialPassword:\n\t\ta.devices.TouchShared(mobilebridge.SharedAccount, now)\n\tcase requestscope.Other:\n",
		"see the manual for the passwords of all the test servers of this product and\nthe bearer\nof this ticket\n",
		strings.Repeat("the password policy, the bearer scheme and the authorization header are described in the manual of this product\n", 50),
	} {
		if got := String(text); got != text {
			t.Errorf("ordinary text changed\nfrom %q\n  to %q", text, got)
		}
	}
}

func TestHostileLinesStayLinear(t *testing.T) {
	long := strings.Repeat("x", 90)
	for _, unit := range []string{
		"password=" + long + "\n", "bearer \n" + long + "\n", "authorization: " + long + " \n", long + "p\nassword=", "://" + long + "\n", "password " + long + " " + long + "\n", `password=` + long + `\n`,
		"password=", "password=\n", "bearer \n", "authorization:\nWARNING: ", "\nWARNING: ", `\nWARNING: `, nextLineToken + nextLineToken + "\n", "bearer " + nextLineToken + "\n",
	} {
		started := time.Now()
		String(strings.Repeat(unit, (1<<20)/len(unit)))
		if took := time.Since(started); took > 10*time.Second {
			t.Errorf("1 MiB of %q took %s", unit, took)
		} else {
			t.Logf("%.20q %s", unit, took)
		}
	}
	// One value that goes on over every line of the text.
	text := "Bearer " + nextLineToken + strings.Repeat("\n"+nextLineToken+nextLineToken, 1<<14)
	started := time.Now()
	if got := String(text); got != "Bearer "+Placeholder {
		t.Errorf("a value of %d lines became %.200q", 1<<14, got)
	}
	if took := time.Since(started); took > 10*time.Second {
		t.Errorf("a value of %d lines took %s", 1<<14, took)
	}
}

// TestTheRestOfATokenCountsItsPadding cuts a Base64 credential so that the next
// line holds a rest right around the shortest one that is recognized.
func TestTheRestOfATokenCountsItsPadding(t *testing.T) {
	const (
		first = "sent Authorization: Basic Zq81LmWx03TyRb7u"
		rest  = "6Ja2n4t7tbn7ImxFLeVlAKKO30ggK3Kfk4T8ZApQ5sWd"
		lost  = "sent Authorization: Basic " + Placeholder
	)
	ordinary := []string{
		strings.Repeat("=", 60), "a == b", "done=", "x==", "index-BkT3xQ9zLr5VtYb7Nc2Md8Hf4Jw6Ks1Pn0Rg.js==", "Assets/Prefabs/Player2026/Weapons/SwordOfLevel3/Blade.prefab=",
		"TestLoginV2ReturnsTheTokenOfUser7AndStopsAfterwards==", "9f3a7c1be4d2086f5a9b0c7d3e1f82649f3a7c1b==",
		rest[:37] + "===", rest[:38] + "=.", rest[:39] + ".", rest[:39] + "?!",
	}
	for _, newline := range []string{"\n", "\r\n", "\r\nWARNING: "} {
		for length := 38; length <= 44; length++ {
			for padding := range 3 {
				next := rest[:length-padding] + "=="[:padding]
				for _, after := range []string{"", " refused", newline + "next line"} {
					text, want := first+newline+next+after, lost+after
					if length < minRestLen {
						want = lost + newline + next + after
					}
					if got := String(text); got != want {
						t.Errorf("%d characters, %d of them padding: String(%q)\n got %q\nwant %q", length, padding, text, got, want)
					}
				}
			}
		}
		for _, next := range ordinary {
			if got, want := String(first+newline+next+"\nend"), lost+newline+next+"\nend"; got != want {
				t.Errorf("the line %q after a credential became %q", next, got)
			}
		}
	}
}
