package harnessloop

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

// runPowerShell runs script in Windows PowerShell 5.1 through the Harness, with
// env as the settings of the project, and also with os/exec alone, which shows
// what the command itself prints.
func runPowerShell(t *testing.T, script string, env ...string) (res LintTestResult, plain string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "run.ps1")
	require.NoError(t, os.WriteFile(path, []byte(script), 0o600))
	command := `powershell -NoProfile -ExecutionPolicy Bypass -File "` + filepath.ToSlash(path) + `"`

	var output bytes.Buffer
	cmd := shellCommand(t.Context(), command)
	cmd.Dir, cmd.Env = t.TempDir(), verificationCommandEnv(nil)
	cmd.Stdout, cmd.Stderr = &output, &output
	_ = cmd.Run() // the script may end with an error

	res, err := RunLintTestWithEnv(t.Context(), t.TempDir(), "", command, env, 2*time.Minute, nil)
	require.NoError(t, err)
	return res, output.String()
}

const (
	psPassword = "Canary!Pw-Zq77-2026"
	psToken    = "glx_7Rk2pVq9TzWm4NsYb6HcJd8LfXg3Ea5Uo1Ki"
	psBasic    = "ZGVwbG95LWJvdDpLeDcjbVEyIXZSOSR0VzR6"
)

var psJWT = "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6I" + strings.Repeat("Qx7Lm2VtK", 30) + ".c2lnQmFzZXNpZ25hdHVyZQ"

// requireNoPiece checks that output shows no run of length characters of a
// secret, whatever line breaks and stream prefixes stand inside it.
func requireNoPiece(t *testing.T, output string, length int, secrets ...string) {
	t.Helper()
	joined := joinConsoleLines(output)
	for _, secret := range secrets {
		for i := 0; i+length <= len(secret); i++ {
			require.NotContains(t, joined, secret[i:i+length], "output:\n%s", output)
		}
	}
}

func joinConsoleLines(output string) string {
	return strings.Join(strings.Fields(regexp.MustCompile(`\n(WARNING|VERBOSE|DEBUG): `).ReplaceAllString(output, "\n")), "")
}

// TestPowerShellOutputMasksWrappedRegisteredValues prints secrets at every
// distance from the edge of the console, so that the line break falls on each
// part of them.
func TestPowerShellOutputMasksWrappedRegisteredValues(t *testing.T) {
	res, plain := runPowerShell(t, `
$pad = "lorem ipsum dolor sit amet " * 8
foreach ($i in 38..112) {
  Write-Warning ($pad.Substring(0, $i) + " got Bearer `+psToken+`")
  Write-Warning ($pad.Substring(0, $i) + " User Id=sa;Password=`+psPassword+`")
}
foreach ($i in 90..104) { Write-Warning ($pad.Substring(0, $i) + " got Bearer `+psJWT+`") }
foreach ($i in 40, 54, 73, 76, 84) {
  foreach ($text in "Authorization: Bearer `+psToken+`", "Authorization: Basic `+psBasic+`", "User Id=sa;Password=`+psPassword+`") {
    try { throw $pad.Substring(0, $i) + $text } catch { $_ | Out-Default }
  }
}
Write-Output "ordinary line"
throw "Khong ket noi duoc may chu: Authorization: Bearer `+psJWT+`"
`, "MY_PASSWORD="+psPassword, "MY_TOKEN="+psToken, "MY_BASIC_AUTH="+psBasic, "MY_JWT="+psJWT)
	require.False(t, res.Passed)
	require.NotContains(t, res.Output, "[truncated]")
	for what, pattern := range map[string]string{
		"a word pushed down":               `Bearer \r?\n` + psToken,
		"the blank after the keyword":      `Bearer\r?\n \r?\neyJ`,
		"a value that fills whole lines":   `\n[A-Za-z0-9.]{119}\r?\n[A-Za-z0-9.]{119}\r?\n`,
		"a value cut in an error record":   `Password=Canary[^\n]{0,14} \r?\n   [^ ]`,
		"a keyword cut in an error record": `(Authori|Bear|Passw)[a-z]{0,6} \r?\n   [a-z]`,
	} {
		require.Regexp(t, regexp.MustCompile(pattern), plain, "PowerShell did not print %s, so this test proves nothing", what)
	}
	requireNoPiece(t, res.Output, 6, psPassword, psToken, psBasic, psJWT)
	joined := joinConsoleLines(res.Output)
	const before = "UserId=sa;Password="
	printed := strings.Count(joinConsoleLines(plain), before+psPassword)
	require.GreaterOrEqual(t, printed, 80)
	require.Equal(t, printed, strings.Count(joined, before+secretredact.Placeholder), res.Output)
	for _, want := range []string{"ordinaryline", "gotBearer" + secretredact.Placeholder, "Authorization:Basic" + secretredact.Placeholder, "..." + secretredact.Placeholder + ":String", "Khongketnoiduocmaychu", "FullyQualifiedErrorId"} {
		require.Contains(t, joined, want)
	}
}

// pipedStreams prints the same messages on three streams, for every distance
// from the edge of the console, through the two pipelines after which Windows
// PowerShell starts every line of a wrapped message with the name of its stream.
func pipedStreams(message string) string {
	return `
$pad = "lorem ipsum dolor sit amet " * 8
$DebugPreference = "Continue"; $VerbosePreference = "Continue"
$steps = {
  foreach ($i in 60..100) {
    Write-Warning ($pad.Substring(0, $i) + "` + message + `")
    if ($i % 8 -eq 0) { Write-Verbose ($pad.Substring(0, $i) + "` + message + `"); Write-Debug ($pad.Substring(0, $i) + "` + message + `") }
  }
}
& $steps *>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot "tee.log")
& $steps *>&1 | Out-Host
Write-Output "ERROR: the step failed"
exit 1
`
}

func TestPowerShellStreamPrefixesInsideRegisteredValues(t *testing.T) {
	res, plain := runPowerShell(t, pipedStreams("the client sent "+psJWT+" roi dung"), "MY_JWT="+psJWT)
	require.False(t, res.Passed)
	require.NotContains(t, res.Output, "[truncated]")
	for _, stream := range []string{"WARNING", "VERBOSE", "DEBUG"} {
		inside := regexp.MustCompile(`[A-Za-z0-9.]{40}\r?\n` + stream + `: (\r?\n)?[A-Za-z0-9.]{20}`)
		require.Regexp(t, inside, plain, "PowerShell did not put a prefix inside the value, so this test proves nothing")
	}
	require.Regexp(t, regexp.MustCompile(`[A-Za-z0-9.]{40}\r?\nWARNING: \r?\n[A-Za-z0-9.]{40}`), plain, "no prefix stands alone on a line")
	requireNoPiece(t, res.Output, 6, psJWT)
	// Everything but the value is still there.
	want := strings.ReplaceAll(joinConsoleLines(plain), psJWT, secretredact.Placeholder)
	require.Equal(t, 2*(41+2*5), strings.Count(want, "theclientsent"+secretredact.Placeholder+"roidung"))
	require.Equal(t, want, joinConsoleLines(res.Output))
}

// TestPowerShellOutputMasksUnregisteredCredentials covers the two shapes in
// which PowerShell separates a credential from the keyword that gives it away:
// the value moves to the next line, or it fills whole lines.
func TestPowerShellOutputMasksUnregisteredCredentials(t *testing.T) {
	for name, secret := range map[string]string{"moved down": psToken, "whole lines": psJWT} {
		res, plain := runPowerShell(t, pipedStreams("headers sent: Authorization: Bearer "+secret+" roi dung")+`throw "never reached"`)
		require.False(t, res.Passed)
		require.NotContains(t, res.Output, "[truncated]")
		require.Regexp(t, regexp.MustCompile(`Bearer \r?\n(WARNING: )?(\r?\n)?`+secret[:20]), plain, "PowerShell did not separate the value from its keyword, so this test proves nothing")
		length := 8
		if secret == psJWT {
			require.Regexp(t, regexp.MustCompile(`[A-Za-z0-9.]{40}\r?\nWARNING: (\r?\n)?[A-Za-z0-9.]{40}`), plain)
			length = 40 // its last line can be too short to be recognized
		}
		requireNoPiece(t, res.Output, length, secret)
		require.Contains(t, joinConsoleLines(res.Output), "Bearer"+secretredact.Placeholder, name)
		require.Contains(t, res.Output, "roi dung", name)
		require.Contains(t, res.Output, "ERROR: the step failed", name)
	}
}

// TestVerificationCommandsKeepTheOrdinaryConsole guards against giving commands
// a console of another size: tables then fill the output limit with blanks and
// push out the reason of a failure.
func TestVerificationCommandsKeepTheOrdinaryConsole(t *testing.T) {
	dir := t.TempDir()
	for i := range 25 {
		require.NoError(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("result-%02d.txt", i)), []byte("x"), 0o600))
	}
	res, plain := runPowerShell(t, `
Get-ChildItem -LiteralPath '`+dir+`'
Get-ChildItem -LiteralPath '`+dir+`' | Format-Wide
"Out-String length: $((Get-ChildItem -LiteralPath '`+dir+`' | Out-String).Length)"
"console width: $($Host.UI.RawUI.BufferSize.Width)"
"ERROR: 3 of 25 results are wrong"
exit 1
`)
	require.False(t, res.Passed)
	require.Contains(t, res.Output, "ERROR: 3 of 25 results are wrong")
	require.Contains(t, res.Output, "result-24.txt")
	require.Contains(t, plain, "Out-String length: ")
	require.Equal(t, plain, res.Output, "the Harness must not change what a command prints")
	require.Less(t, len(res.Output), 16<<10)
}

// TestProjectVerificationEnv_NeedsReadableDevVars locks the file as an editor
// can. No command may run while its secrets cannot be masked.
func TestProjectVerificationEnv_NeedsReadableDevVars(t *testing.T) {
	root := t.TempDir()
	writeDevVars(t, root, "SESSION_TOKEN=sess-canary-41b7e09d5c2a\n")
	name, err := syscall.UTF16PtrFromString(filepath.Join(root, ".dev.vars"))
	require.NoError(t, err)
	lock, err := syscall.CreateFile(name, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	require.NoError(t, err)
	project := projectStub{ID: "proj", Path: root}
	_, release, err := ProjectVerificationEnv(t.Context(), project, "proj", nil)
	require.ErrorContains(t, err, "secrets to mask")
	release()
	require.NoError(t, syscall.CloseHandle(lock))
	_, release, err = ProjectVerificationEnv(t.Context(), project, "proj", nil)
	require.NoError(t, err)
	release()
}
