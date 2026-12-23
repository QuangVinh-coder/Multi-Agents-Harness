package daemon

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	realAppSecret  = "daemon/Secret+0123456789=="
	ordinaryRecord = `msg="ordinary record" sha=ddb11772ddf37a29307b93eb03ff51aaa2313805 rev=snap:0123456789abcdef took=1.5s note="password: required"`
)

// secretForms are the ways the tests below print realAppSecret.
func secretForms() []string {
	return []string{realAppSecret, url.QueryEscape(realAppSecret), base64.StdEncoding.EncodeToString([]byte("me:" + realAppSecret))}
}

func requireMasked(t *testing.T, label, text string) {
	t.Helper()
	// Pieces count as leaks too. The first four Base64 characters are only "me:".
	encoded := base64.StdEncoding.EncodeToString([]byte("me:" + realAppSecret))
	for _, form := range append(secretForms(), realAppSecret[:9], realAppSecret[9:], encoded[4:20]) {
		if strings.Contains(text, form) {
			t.Errorf("%s still holds the secret as %q", label, form)
		}
	}
	if !strings.Contains(text, secretredact.Placeholder) {
		t.Errorf("%s holds no masked value: %s", label, text)
	}
}

// TestHelperRedactionProcess runs in a child process: as a daemon writing its
// log, or as a project's real-app command.
func TestHelperRedactionProcess(t *testing.T) {
	if slices.Contains(os.Args, "print-dev-vars") {
		data, _ := os.ReadFile(".dev.vars")
		fmt.Printf("the file says %s", data)
		_ = os.WriteFile(filepath.Join(os.Getenv(envHarnessEvidenceDir), "calls.log"), append([]byte("used "), data...), 0o600)
		os.Exit(1)
	}
	forms := strings.Join(secretForms(), " ")
	switch os.Getenv("REDACTION_HELPER") {
	case "":
		return
	case "log":
		secretredact.Register(realAppSecret)
		log, openFile := newDaemonLogger()
		openFile(os.Getenv("REDACTION_LOG_DIR"))
		log.Error("command failed "+forms, "err", errors.New(forms), "header", "Authorization: Basic dXNlcjpwYXNz")
		log.Info("ordinary record", "sha", "ddb11772ddf37a29307b93eb03ff51aaa2313805", "rev", "snap:0123456789abcdef", "took", 1500*time.Millisecond, "note", "password: required")
		slog.Warn("from the default logger " + forms)
	case "realapp":
		dir := os.Getenv(envHarnessEvidenceDir)
		fmt.Println("flag="+os.Getenv("PROJECT_FLAG"), forms)
		_ = os.WriteFile(filepath.Join(dir, "run.log"), []byte(forms), 0o600)
		_ = os.WriteFile(filepath.Join(dir, "result.json"), []byte(`{"count":9007199254740993,"out":"`+forms+`"}`), 0o600)
		_ = os.WriteFile(filepath.Join(dir, "shot.png"), []byte("\x89PNG "+realAppSecret), 0o600)
		if size := os.Getenv("REDACTION_HUGE_LOG"); size != "" {
			_ = os.WriteFile(filepath.Join(dir, "huge.log"), nil, 0o600)
			_ = os.Truncate(filepath.Join(dir, "huge.log"), 65<<20)
		}
		if os.Getenv("REDACTION_FAIL") != "" {
			os.Exit(1)
		}
	}
	os.Exit(0)
}

func redactionHelperCommand(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return `"` + filepath.ToSlash(exe) + `" -test.run=TestHelperRedactionProcess`
}

func TestDaemonLogAndStderrMaskSecrets(t *testing.T) {
	dataDir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=TestHelperRedactionProcess")
	cmd.Env = append(os.Environ(), "REDACTION_HELPER=log", "REDACTION_LOG_DIR="+dataDir)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("logging process: %v", err)
	}
	logged := readLog(t, filepath.Join(dataDir, daemonLogName))
	for label, text := range map[string]string{daemonLogName: logged, "stderr": stderr.String()} {
		requireMasked(t, label, text)
		if strings.Contains(text, "dXNlcjpwYXNz") {
			t.Errorf("%s holds an unregistered Authorization credential", label)
		}
		if !strings.Contains(text, ordinaryRecord) {
			t.Errorf("%s changed an ordinary record: %s", label, text)
		}
		if !strings.Contains(text, "command failed "+secretredact.Placeholder) {
			t.Errorf("%s lost the failure record: %s", label, text)
		}
	}
	if !strings.Contains(stderr.String(), "from the default logger "+secretredact.Placeholder) {
		t.Errorf("default logger record missing from stderr: %s", stderr.String())
	}
}

func TestTeeLogWriterReportsTheWholeRecordAsWritten(t *testing.T) {
	t.Cleanup(secretredact.Register(realAppSecret))
	var stderr, file bytes.Buffer
	record := []byte("x " + realAppSecret + "\n")
	n, err := teeLogWriter{stderr: &stderr, file: &file}.Write(record)
	if err != nil || n != len(record) {
		t.Fatalf("Write = %d, %v; want %d, nil", n, err, len(record))
	}
	if want := "x " + secretredact.Placeholder + "\n"; stderr.String() != want || file.String() != want {
		t.Fatalf("copies = %q and %q, want %q", stderr.String(), file.String(), want)
	}
	if !bytes.Contains(record, []byte(realAppSecret)) {
		t.Fatal("Write modified the caller's buffer")
	}
}

type realAppFixture struct {
	store    *sqlite.Store
	dataDir  string
	worktree string
	session  domain.SessionID
	req      harnessloop.QARequest
}

const realAppProject = domain.ProjectID("proj-restart")

// newRealAppFixture seeds a committed change under QA in a project that
// configures the helper as its real-app command and env as its variables.
func newRealAppFixture(t *testing.T, env map[string]string) realAppFixture {
	t.Helper()
	ctx := context.Background()
	f := realAppFixture{dataDir: t.TempDir()}
	store, err := openStore(config.Config{DataDir: f.dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	f.store = store
	var baseRev string
	f.worktree, baseRev = initTestGitWorktree(t)
	f.session = seedDaemonHarnessSession(t, store, f.worktree, baseRev)

	project, found, err := store.GetProject(ctx, string(realAppProject))
	if err != nil || !found {
		t.Fatalf("get project: found=%v err=%v", found, err)
	}
	project.Config.Env = env
	if err := store.UpsertProject(ctx, project); err != nil {
		t.Fatal(err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, realAppProject, redactionHelperCommand(t)+" -- --password="+realAppSecret); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.worktree, "main.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"add", "."}, {"commit", "-m", "change"}} {
		if out, err := exec.Command("git", append([]string{"-C", f.worktree}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	rev, _, err := harnessloop.ComputeWorktreeRevision(ctx, f.worktree)
	if err != nil {
		t.Fatal(err)
	}
	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: f.session, RunID: "run-redact", Stage: sqlitestore.HarnessStageQA, Revision: rev,
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol", ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatal(err)
	}
	f.req = harnessloop.QARequest{SessionID: f.session, RunID: "run-redact", QARoundID: round.ID, Revision: rev, WorktreePath: f.worktree}
	return f
}

func realAppEnv(extra ...string) map[string]string {
	env := map[string]string{
		"REDACTION_HELPER": "realapp", "PROJECT_FLAG": "flag-from-settings", "PROJECT_API_TOKEN": realAppSecret,
		"HARNESS_DATA_DIR": "forged",
	}
	for _, name := range extra {
		env[name] = "1"
	}
	return env
}

func TestRealAppEvidenceIsMaskedBeforeItIsHashed(t *testing.T) {
	ctx := context.Background()
	f := newRealAppFixture(t, realAppEnv())
	if err := buildHarnessVerifyQARealAppFn(f.store, f.dataDir)(ctx, f.req, harnessloop.QAResult{}); err != nil {
		t.Fatalf("real-app verification: %v", err)
	}
	arts, err := f.store.ListHarnessEvidenceArtifactsForRun(ctx, f.session, "run-redact")
	if err != nil || len(arts) != 4 {
		t.Fatalf("artifacts = %d, %v; want report, run.log, result.json, shot.png", len(arts), err)
	}
	for _, art := range arts {
		sum, err := computeHarnessRunnerFileSHA256(art.FilePath)
		if err != nil || sum != art.SHA256 {
			t.Errorf("%s: registered hash %s does not match the file (%s, %v)", art.FilePath, art.SHA256, sum, err)
		}
		if strings.Contains(fmt.Sprintf("%+v", art), realAppSecret) {
			t.Errorf("artifact record of %s holds the secret", filepath.Base(art.FilePath))
		}
		data, err := os.ReadFile(art.FilePath)
		if err != nil {
			t.Fatal(err)
		}
		switch name := filepath.Base(art.FilePath); name {
		case "shot.png":
			if string(data) != "\x89PNG "+realAppSecret {
				t.Errorf("image changed to %q", data)
			}
		case realAppRunnerReportName:
			requireMasked(t, name, string(data))
			requireMasked(t, "report metrics", art.MetricsJSON)
			var report harnessRunnerEvidenceReport
			if err := json.Unmarshal(data, &report); err != nil {
				t.Fatalf("report: %v", err)
			}
			if !report.Passed || !strings.Contains(report.OutputTail, "flag=flag-from-settings") || !strings.Contains(report.Command, "--password="+secretredact.Placeholder) {
				t.Errorf("unexpected report: %+v", report)
			}
		case "result.json":
			requireMasked(t, name, string(data))
			if !json.Valid(data) || !strings.Contains(string(data), "9007199254740993") {
				t.Errorf("result.json damaged: %s", data)
			}
		default:
			requireMasked(t, name, string(data))
		}
	}
}

func TestRealAppFailureMessageIsMasked(t *testing.T) {
	f := newRealAppFixture(t, realAppEnv("REDACTION_FAIL"))
	err := buildHarnessVerifyQARealAppFn(f.store, f.dataDir)(context.Background(), f.req, harnessloop.QAResult{})
	if err == nil {
		t.Fatal("a failing real-app command must fail verification")
	}
	requireMasked(t, "failure message", err.Error())
}

func TestRealAppEvidenceFailsClosedWhenItCannotBeMasked(t *testing.T) {
	f := newRealAppFixture(t, realAppEnv("REDACTION_HUGE_LOG"))
	err := buildHarnessVerifyQARealAppFn(f.store, f.dataDir)(context.Background(), f.req, harnessloop.QAResult{})
	if !errors.Is(err, secretredact.ErrEvidenceNotRedacted) {
		t.Fatalf("err = %v, want ErrEvidenceNotRedacted", err)
	}
	arts, err := f.store.ListHarnessEvidenceArtifactsForRun(context.Background(), f.session, "run-redact")
	if err != nil || len(arts) != 0 {
		t.Fatalf("registered %d artifacts (%v), want none", len(arts), err)
	}
}

func TestIntegratedUATHandsMaskedOutputToReviewer(t *testing.T) {
	ctx := context.Background()
	run := func(f realAppFixture) (harnessloop.IntegratedUATOutput, *realSQLiteReviewLauncher) {
		t.Helper()
		if _, err := f.store.UpsertHarnessProductionDAGNodes(ctx, realAppProject, "batch-redact", []sqlitestore.UpsertHarnessProductionDAGNodeInput{{
			ID: "node-redact", BatchID: "batch-redact", ProjectID: realAppProject, SessionID: f.session,
			PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec, GuildID: sqlitestore.HarnessGuildGameplayUI,
			Title: "node", TaskPrompt: "task", AllowedFilesScope: "main.go", SeqOrder: 1,
		}}); err != nil {
			t.Fatal(err)
		}
		launcher := &realSQLiteReviewLauncher{store: f.store}
		out, err := buildHarnessIntegratedUATFnWithReviewer(f.store, launcher, nil, nil, nil, f.dataDir)(ctx, harnessloop.IntegratedUATInvocation{
			ProjectID: realAppProject, BatchID: "batch-redact", RunID: "uat-redact", WorkspaceRoot: f.worktree, Revision: f.req.Revision,
		})
		if err != nil {
			t.Fatalf("integrated UAT: %v", err)
		}
		return out, launcher
	}

	out, launcher := run(newRealAppFixture(t, realAppEnv()))
	if !out.Passed || len(launcher.spawned) != 1 {
		t.Fatalf("passed=%v reviewers=%d summary=%s", out.Passed, len(launcher.spawned), out.Summary)
	}
	requireMasked(t, "UAT summary", out.Summary)
	spec := launcher.spawned[0]
	requireMasked(t, "reviewer output tail", spec.HarnessQA.ReportSummary)
	if !strings.Contains(spec.HarnessQA.ReportSummary, "flag=flag-from-settings") {
		t.Errorf("project settings did not reach the UAT command: %s", spec.HarnessQA.ReportSummary)
	}
	prompt, _ := reviewcore.BuildHarnessQAPrompt(spec)
	requireMasked(t, "reviewer prompt", prompt)

	out, launcher = run(newRealAppFixture(t, realAppEnv("REDACTION_HUGE_LOG")))
	if out.Passed || len(launcher.spawned) != 0 || !strings.Contains(out.Summary, "could not be redacted") {
		t.Fatalf("unmaskable evidence: passed=%v reviewers=%d summary=%s", out.Passed, len(launcher.spawned), out.Summary)
	}
}

// TestIntegratedUATMasksEvidenceWithoutASession covers a batch that has no
// session to register evidence for, and a command that cannot start: files in
// the evidence directory must be masked all the same.
func TestIntegratedUATMasksEvidenceWithoutASession(t *testing.T) {
	ctx := context.Background()
	run := func(f realAppFixture) (harnessloop.IntegratedUATOutput, error) {
		return buildHarnessIntegratedUATFnWithReviewer(f.store, nil, nil, nil, nil, f.dataDir)(ctx, harnessloop.IntegratedUATInvocation{
			ProjectID: realAppProject, BatchID: "batch-no-session", RunID: "uat-no-session", WorkspaceRoot: f.worktree, Revision: f.req.Revision,
		})
	}
	evidence := func(f realAppFixture) string {
		return filepath.Join(f.dataDir, "harness-runner-evidence", string(realAppProject), "uat-no-session", "run.log")
	}

	f := newRealAppFixture(t, realAppEnv())
	if out, err := run(f); err != nil || !out.Passed {
		t.Fatalf("passed=%v err=%v summary=%s", out.Passed, err, out.Summary)
	}
	data, err := os.ReadFile(evidence(f))
	if err != nil {
		t.Fatal(err)
	}
	requireMasked(t, "run.log", string(data))

	out, err := run(newRealAppFixture(t, realAppEnv("REDACTION_HUGE_LOG")))
	if err != nil || out.Passed || !strings.Contains(out.Summary, "could not be redacted") {
		t.Errorf("unmaskable evidence: passed=%v err=%v summary=%s", out.Passed, err, out.Summary)
	}

	f = newRealAppFixture(t, realAppEnv())
	broken := filepath.Join(t.TempDir(), "tool.exe")
	for path, content := range map[string]string{broken: "not a program", evidence(f): strings.Join(secretForms(), " ")} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.store.SetProjectRealAppTestCommand(ctx, realAppProject, `"`+filepath.ToSlash(broken)+`"`); err != nil {
		t.Fatal(err)
	}
	if out, err := run(f); err == nil || out.Passed {
		t.Errorf("a command that cannot start: passed=%v err=%v", out.Passed, err)
	}
	if data, err = os.ReadFile(evidence(f)); err != nil {
		t.Fatal(err)
	}
	requireMasked(t, "run.log after a failed start", string(data))
}

// TestDevVarsAreMaskedInEvidence lets the real-app command print the .dev.vars
// file it was given: its own in the project's folder, a copy in a worktree.
// Values stay registered for a while after a run, so each case has its own.
func TestDevVarsAreMaskedInEvidence(t *testing.T) {
	ctx := context.Background()
	for name, secret := range map[string]string{"in place": "dv_7Hq2mXc9TzRb4KpW1sLd", "worktree": "dv_Nf6Yt3Gv8JwQe5ZaU0rB"} {
		inPlace := name == "in place"
		file := "PAYMENT_SECRET_KEY=\"" + secret + "\"\nGREETING=hello\n"
		f := newRealAppFixture(t, nil)
		project, found, err := f.store.GetProject(ctx, string(realAppProject))
		if err != nil || !found {
			t.Fatalf("get project: found=%v err=%v", found, err)
		}
		if !inPlace {
			project.Path = t.TempDir()
		}
		err = errors.Join(
			f.store.UpsertProject(ctx, project),
			os.WriteFile(filepath.Join(project.Path, ".dev.vars"), []byte(file), 0o600),
			os.WriteFile(filepath.Join(f.worktree, ".git", "info", "exclude"), []byte(".dev.vars\n"), 0o600),
			f.store.SetProjectRealAppTestCommand(ctx, realAppProject, redactionHelperCommand(t)+" -- print-dev-vars"),
		)
		if err != nil {
			t.Fatal(err)
		}
		texts := map[string]string{}
		if err := buildHarnessVerifyQARealAppFn(f.store, f.dataDir)(ctx, f.req, harnessloop.QAResult{}); err != nil {
			texts["failure message"] = err.Error()
		}
		out, err := buildHarnessIntegratedUATFnWithReviewer(f.store, nil, nil, nil, nil, f.dataDir)(ctx, harnessloop.IntegratedUATInvocation{
			ProjectID: realAppProject, BatchID: "batch-dev-vars", RunID: "uat-dev-vars", WorkspaceRoot: f.worktree, Revision: f.req.Revision,
		})
		if err != nil {
			t.Fatal(err)
		}
		texts["UAT summary"] = out.Summary
		files, err := filepath.Glob(filepath.Join(f.dataDir, "harness-runner-evidence", string(realAppProject), "*", "*"))
		if err != nil || len(files) != 3 {
			t.Fatalf("%s: evidence files %v, %v; want the report and two logs", name, files, err)
		}
		for _, path := range files {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			texts[filepath.Base(filepath.Dir(path))+" "+filepath.Base(path)] = string(data)
		}
		if len(texts) != 5 {
			t.Errorf("%s: checked %d texts, want 5", name, len(texts))
		}
		for label, text := range texts {
			requireNoPieces(t, name+": "+label, text, secret)
			if !strings.Contains(text, "GREETING=hello") {
				t.Errorf("%s: %s lost an ordinary setting: %s", name, label, text)
			}
		}
		if _, err := os.Stat(filepath.Join(f.worktree, ".dev.vars")); (err == nil) != inPlace {
			t.Errorf("%s: the file in the worktree: %v", name, err)
		}
	}
}

// requireNoPieces checks that text shows no part of a secret, even when line
// breaks interrupt it, and that something was masked.
func requireNoPieces(t *testing.T, label, text string, secrets ...string) {
	t.Helper()
	flat := strings.Join(strings.Fields(text), "")
	for _, secret := range secrets {
		for i := 0; i+8 <= len(secret); i++ {
			if strings.Contains(flat, secret[i:i+8]) {
				t.Errorf("%s still holds %q:\n%s", label, secret[i:i+8], text)
				break
			}
		}
	}
	if !strings.Contains(text, secretredact.Placeholder) {
		t.Errorf("%s holds no masked value:\n%s", label, text)
	}
}

// runFailingScript lets the real-app command be a PowerShell script that fails.
// It returns the failure message and the content of every evidence file.
func runFailingScript(t *testing.T, env map[string]string, script string) map[string]string {
	t.Helper()
	f := newRealAppFixture(t, env)
	if err := f.store.SetProjectRealAppTestCommand(context.Background(), realAppProject, powerShellCommand(t, script)); err != nil {
		t.Fatal(err)
	}
	failure := buildHarnessVerifyQARealAppFn(f.store, f.dataDir)(context.Background(), f.req, harnessloop.QAResult{})
	if failure == nil {
		t.Fatal("a failing real-app command must fail verification")
	}
	texts := map[string]string{"failure message": failure.Error()}
	arts, err := f.store.ListHarnessEvidenceArtifactsForRun(context.Background(), f.session, "run-redact")
	if err != nil {
		t.Fatal(err)
	}
	for _, art := range arts {
		data, err := os.ReadFile(art.FilePath)
		if err != nil {
			t.Fatal(err)
		}
		name, text := filepath.Base(art.FilePath), string(data)
		if bytes.HasPrefix(data, []byte{0xff, 0xfe}) { // Windows PowerShell writes UTF-16
			units := make([]uint16, len(data)/2-1)
			for i := range units {
				units[i] = binary.LittleEndian.Uint16(data[2+2*i:])
			}
			text = string(utf16.Decode(units))
		}
		if name == realAppRunnerReportName {
			var report harnessRunnerEvidenceReport
			if err := json.Unmarshal(data, &report); err != nil {
				t.Fatal(err)
			}
			text = report.OutputTail
		}
		texts[name] = text
	}
	return texts
}

func powerShellCommand(t *testing.T, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fail.ps1")
	if err := os.WriteFile(path, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	return `powershell -NoProfile -ExecutionPolicy Bypass -File "` + filepath.ToSlash(path) + `"`
}

// TestPowerShellErrorsDoNotLeakWrappedSecrets runs Windows PowerShell 5.1, which
// wraps error records at the console width and shortens the thrown text.
func TestPowerShellErrorsDoNotLeakWrappedSecrets(t *testing.T) {
	if runtime.GOOS != "windows" {
		return
	}
	ctx := context.Background()
	const script = `throw "Dang nhap that bai tai https://api.example.invalid/v1/login voi khoa $env:PROJECT_VALUE$env:PROJECT_API_KEY"`
	command := powerShellCommand(t, script)
	for name, key := range map[string]string{
		"short": "sk_canary_0123456789abcdefABCDEF0123456789xyzW",
		"long":  "eyJjYW5hcnki." + strings.Repeat("Ab3dEf6hIj9_", 25) + ".s1gn-Canary0123456789",
	} {
		// The same text under a harmless name shows that PowerShell wraps it here
		// and that masking leaves ordinary wrapped output alone.
		plain, err := harnessloop.RunLintTestWithEnv(ctx, t.TempDir(), "", command, []string{"PROJECT_VALUE=" + key}, time.Minute, nil)
		if err != nil || plain.Passed {
			t.Fatalf("%s: passed=%v err=%v", name, plain.Passed, err)
		}
		if strings.Count(strings.Join(strings.Fields(plain.Output), ""), key) <= strings.Count(plain.Output, key) {
			t.Fatalf("%s: PowerShell did not wrap the value, so this test proves nothing:\n%s", name, plain.Output)
		}
		secret, err := harnessloop.RunLintTestWithEnv(ctx, t.TempDir(), "", command, []string{"PROJECT_API_KEY=" + key}, time.Minute, nil)
		if err != nil {
			t.Fatal(err)
		}
		requireNoPieces(t, name+": command output", secret.Output, key)
		if !strings.Contains(secret.Output, "FullyQualifiedErrorId") || !strings.Contains(secret.Output, "Dang nhap that bai tai") {
			t.Errorf("%s: the rest of the error is gone:\n%s", name, secret.Output)
		}
		texts := runFailingScript(t, map[string]string{"PROJECT_API_KEY": key}, script)
		if len(texts) != 2 {
			t.Errorf("%s: %d texts, want the failure message and the runner report", name, len(texts))
		}
		for label, text := range texts {
			requireNoPieces(t, name+": "+label, text, key)
		}
	}
}

// TestPowerShellStreamPrefixesDoNotLeakSecrets pipes the streams of a script,
// after which Windows PowerShell starts every line of a long message with
// "WARNING: ", also inside a secret.
func TestPowerShellStreamPrefixesDoNotLeakSecrets(t *testing.T) {
	if runtime.GOOS != "windows" {
		return
	}
	const password = "Zq77!Pw-Canary-2026"
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6I" + strings.Repeat("Qx7Lm2VtK", 30) + ".c2lnQmFzZXNpZ25hdHVyZQ"
	env := map[string]string{"PROJECT_JWT": jwt, "PROJECT_PASSWORD": password}
	texts := runFailingScript(t, env, `$DebugPreference = "Continue"
& {
  Write-Warning "Máy chủ https://api.example.invalid/v1/login trả lời 401 cho khóa $env:PROJECT_JWT, hãy kiểm tra lại"
  Write-Debug "User Id=sa;Password=$env:PROJECT_PASSWORD, header $env:PROJECT_JWT was refused by the gateway"
  Write-Output "short line"
} *>&1 | Tee-Object -FilePath (Join-Path $env:AO_HARNESS_EVIDENCE_DIR "tee.log")
Write-Warning "sent $env:PROJECT_JWT"
throw "Khong ket noi duoc CSDL: Server=db.example.invalid,1433;User Id=sa;Password=$env:PROJECT_PASSWORD"`)
	if len(texts) != 3 {
		t.Fatalf("%d texts, want the failure message, the runner report, and tee.log", len(texts))
	}
	for label, text := range texts {
		requireNoPieces(t, label, strings.NewReplacer("WARNING: ", "", "DEBUG: ", "").Replace(text), password, jwt)
	}
	report := texts[realAppRunnerReportName]
	for _, want := range []string{"WARNING: ", "DEBUG: ", "short line", "was refused by the gateway", "FullyQualifiedErrorId"} {
		if !strings.Contains(report, want) {
			t.Errorf("runner report lacks %q:\n%s", want, report)
		}
	}
}

// TestPowerShellUnregisteredCredentialsDoNotLeak is the same for credentials
// that no setting holds, so that only their surroundings give them away.
func TestPowerShellUnregisteredCredentialsDoNotLeak(t *testing.T) {
	if runtime.GOOS != "windows" {
		return
	}
	const (
		password = "Unreg!Pw-Canary-2026"
		bearer   = "ghx_UnregOpaqueCanary0123456789abcdefWXYZ"
	)
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6I" + strings.Repeat("Qx7Lm2VtK", 30) + ".c2lnQmFzZXNpZ25hdHVyZQ"
	texts := runFailingScript(t, nil, `$text = "Request to https://api.example.invalid/v1/orders was rejected, headers sent: Authorization: Bearer `+bearer+`"
Write-Warning $text
Write-Warning "The gateway at https://api.example.invalid/v1/login answered 401 to a client that sent the header Bearer `+jwt+`"
Set-Content -Path (Join-Path $env:AO_HARNESS_EVIDENCE_DIR "run.log") -Value $text, "retry with `+bearer+`"
throw "Khong ket noi duoc CSDL: Server=db.example.invalid,1433;Database=game;User Id=sa;Password=`+password+`"`)
	if len(texts) != 3 {
		t.Fatalf("%d texts, want the failure message, the runner report, and run.log", len(texts))
	}
	for label, text := range texts {
		requireNoPieces(t, label, text, password, bearer, jwt)
	}
	report := strings.Join(strings.Fields(texts[realAppRunnerReportName]), "")
	for _, want := range []string{"Authorization:Bearer" + secretredact.Placeholder, "theheaderBearer" + secretredact.Placeholder, "Password=" + secretredact.Placeholder, "..." + secretredact.Placeholder + ":String", "KhongketnoiduocCSDL"} {
		if !strings.Contains(report, want) {
			t.Errorf("runner report lacks %q:\n%s", want, texts[realAppRunnerReportName])
		}
	}
}

// TestEvidenceIsMaskedWhenTheReportCannotBeWritten blocks the report's name
// with a directory.
func TestEvidenceIsMaskedWhenTheReportCannotBeWritten(t *testing.T) {
	ctx := context.Background()
	f := newRealAppFixture(t, nil)
	t.Cleanup(secretredact.Register(realAppSecret))
	for name, huge := range map[string]bool{"maskable": false, "unmaskable": true} {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, realAppRunnerReportName), 0o755); err != nil {
			t.Fatal(err)
		}
		logs := []string{"a.log", "z.log"}
		for _, log := range logs {
			if err := os.WriteFile(filepath.Join(dir, log), []byte(strings.Join(secretForms(), " ")), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if huge {
			path := filepath.Join(dir, "huge.log")
			if err := errors.Join(os.WriteFile(path, nil, 0o600), os.Truncate(path, 65<<20)); err != nil {
				t.Fatal(err)
			}
		}
		arts, err := captureHarnessRunnerEvidenceArtifacts(ctx, f.store, realAppProject, f.session, "run-redact", f.req.QARoundID, "", f.req.Revision, "", dir, "cmd", harnessloop.LintTestResult{Passed: true}, time.Second)
		if err == nil || !strings.Contains(err.Error(), "write ") || len(arts) != 0 {
			t.Errorf("%s: %d artifacts, err = %v; want none and the write error", name, len(arts), err)
		}
		if got := errors.Is(err, secretredact.ErrEvidenceNotRedacted); got != huge {
			t.Errorf("%s: reports unmasked evidence = %v (%v)", name, got, err)
		}
		for _, log := range logs {
			data, err := os.ReadFile(filepath.Join(dir, log))
			if err != nil {
				t.Fatal(err)
			}
			requireMasked(t, name+" "+log, string(data))
		}
	}
}
