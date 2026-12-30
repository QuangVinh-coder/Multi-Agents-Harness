package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// shellTestTimeout includes interpreter startup on busy Windows test hosts.
	shellTestTimeout = time.Minute
	// nativeFailureCode distinguishes an actual program's exit code from a shell error.
	nativeFailureCode = 7
)

func TestCommandShellPowerShellStatements(test *testing.T) {
	for _, shell := range []string{"powershell", "pwsh"} {
		_, lookupError := ResolveShellBinary(shell, runtime.GOOS)
		if lookupError != nil && (shell != "powershell" || runtime.GOOS != "windows") {
			require.ErrorIs(test, lookupError, ErrCommandShellUnavailable)
			continue
		}
		require.NoError(test, lookupError)
		nativeFailure := "node -e 'process.exit(7)'"
		if runtime.GOOS == "windows" {
			nativeFailure = "cmd /c exit 7"
		}
		for _, sample := range []struct {
			name, command, expected, forbidden string
			exitCode                           int
		}{
			{"session", "$value = 'one;two'; Write-Output $value; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Write-Output third", "one;two", "", 0},
			{"first", nativeFailure + "; Write-Output never", "", "never", nativeFailureCode},
			{"middle", "Write-Output first; " + nativeFailure + "; Write-Output never", "first", "never", nativeFailureCode},
			{"last", "Write-Output first; " + nativeFailure, "first", "", nativeFailureCode},
			{"explicit", nativeFailure + "; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Write-Output never", "", "never", nativeFailureCode},
			{"status", nativeFailure + "; if (-not $?) { Write-Output handled; exit $global:LASTEXITCODE }; Write-Output never", "handled", "never", nativeFailureCode},
			{"literal", nativeFailure + "; Write-Output 'never $LASTEXITCODE'", "", "never", nativeFailureCode},
			{"cmdlet", "Write-Error broken; Write-Output never", "broken", "never", 1},
			{"parse", "Write-Output never; if (", "", "never", 2},
			{"quoted", "Write-Output '&& || ;'; Write-Output third", "&& || ;", "", 0},
			{"environment", "Write-Output $env:SHELL_TEST_VISIBLE; Write-Output $env:SHELL_TEST_PRIVATE", "visible", "private", 0},
		} {
			test.Run(shell+"/"+sample.name, func(test *testing.T) {
				test.Setenv("SHELL_TEST_PRIVATE", "private")
				workspace := test.TempDir()
				result, runError := RunLintTestWithShell(test.Context(), workspace, shell, sample.command, "", []string{"SHELL_TEST_VISIBLE=visible"}, shellTestTimeout, nil)
				require.NoError(test, runError)
				require.Equal(test, sample.exitCode, result.ExitCode, result.Output)
				require.Equal(test, sample.exitCode == 0, result.Passed, result.Output)
				require.NotContains(test, result.Output, "#< CLIXML")
				if sample.expected != "" {
					require.Contains(test, result.Output, sample.expected)
				}
				if sample.forbidden != "" {
					require.NotContains(test, result.Output, sample.forbidden)
				}
				if sample.name == "session" || sample.name == "quoted" {
					require.Contains(test, result.Output, "third")
				}
				if sample.name == "parse" {
					require.NotEmpty(test, result.Output)
				}
				files, readError := os.ReadDir(workspace)
				require.NoError(test, readError)
				require.Empty(test, files)
			})
		}
	}
}

func TestCommandShellDispatchAndFirstFailure(test *testing.T) {
	for _, shell := range []string{"sh", "bash"} {
		_, lookupError := ResolveShellBinary(shell, runtime.GOOS)
		if lookupError != nil && shell == "bash" && runtime.GOOS != "windows" {
			require.ErrorIs(test, lookupError, ErrCommandShellUnavailable)
			continue
		}
		require.NoError(test, lookupError)
		command := "if false; then echo never; fi; false || echo first; sh -c 'exit 7'; echo never"
		result, runError := RunLintTestWithShell(test.Context(), test.TempDir(), shell, command, "echo never", nil, shellTestTimeout, nil)
		require.NoError(test, runError)
		require.False(test, result.Passed)
		require.Equal(test, nativeFailureCode, result.ExitCode, result.Output)
		require.Contains(test, result.Output, "first")
		require.NotContains(test, result.Output, "never")
		if shell == "bash" {
			result, runError = RunLintTestWithShell(test.Context(), test.TempDir(), shell, "false | true; echo never", "", nil, shellTestTimeout, nil)
			require.NoError(test, runError)
			require.False(test, result.Passed)
			require.NotContains(test, result.Output, "never")
		}
	}
	if runtime.GOOS == "windows" {
		result, runError := RunLintTestWithShell(test.Context(), test.TempDir(), "CMD", "echo first && echo last", "exit 7", nil, shellTestTimeout, nil)
		require.NoError(test, runError)
		require.Equal(test, nativeFailureCode, result.ExitCode)
		require.Contains(test, result.Output, "first")
		require.Contains(test, result.Output, "last")
	}
}

func TestCommandShellRefusesBeforeStartingEitherCheck(test *testing.T) {
	started := false
	_, runError := RunLintTestWithShell(test.Context(), test.TempDir(), "auto", "echo first", "echo $LASTEXITCODE", nil, shellTestTimeout, func(processID int) { started = true })
	require.ErrorIs(test, runError, ErrCommandShellMismatch)
	require.False(test, started)
	for _, host := range []string{"linux", "darwin"} {
		_, lookupError := ResolveShellBinary("cmd", host)
		require.ErrorIs(test, lookupError, ErrCommandShellUnavailable)
		require.ErrorContains(test, lookupError, host)
	}
	test.Setenv("PATH", test.TempDir())
	for _, shell := range []string{"powershell", "pwsh", "bash", "sh", "cmd"} {
		_, runError = RunLintTestWithShell(test.Context(), test.TempDir(), shell, "echo first", "", nil, shellTestTimeout, func(processID int) { started = true })
		require.ErrorIs(test, runError, ErrCommandShellUnavailable)
		require.ErrorContains(test, runError, shell)
		require.ErrorContains(test, runError, runtime.GOOS)
		require.False(test, started)
	}
}

func TestCommandShellSetupErrorsNeverPenalizeWorkers(test *testing.T) {
	for _, cause := range []error{ErrCommandShellMismatch, ErrCommandShellUnavailable} {
		failure := fmt.Errorf("timeout: %w", cause)
		require.False(test, IsTransientHarnessError(failure))
		require.True(test, isOwnerConfigOrPermissionError(failure))
		require.True(test, isRealAppConfigError(failure))
		require.False(test, isQuarantinableNodeFailure(test.Context(), failure))
	}
	checkFailure := errors.New("verification assertion failed")
	require.False(test, isRealAppConfigError(checkFailure))
	require.True(test, isQuarantinableNodeFailure(test.Context(), checkFailure))
}

func TestCommandShellReviewPreflightProtectsWorkerFiles(test *testing.T) {
	fixture := newVerificationFixture(test, store.HarnessAutonomyManualGrants, nil)
	requestContext := test.Context()
	workerFile := filepath.Join(fixture.dir, "app.txt")
	require.NoError(test, os.WriteFile(workerFile, []byte("finished work"), 0o600))
	coordinator := &Coordinator{Store: fixture.store}
	for _, label := range []string{"lintCmd", "testCmd", "realAppTestCmd", "holdoutVerificationCmd"} {
		commands := map[string]string{"lintCmd": "echo valid"}
		commands[label] = "echo $LASTEXITCODE"
		require.NoError(test, fixture.store.SetProjectHarnessCommands(requestContext, fixture.project, commands["lintCmd"], commands["testCmd"]))
		require.NoError(test, fixture.store.SetProjectRealAppTestCommand(requestContext, fixture.project, commands["realAppTestCmd"]))
		turns := 0
		snapshot, triggerError := fixture.trigger(coordinator, TriggerReviewInput{
			RequireInitialExec: true, HoldoutVerificationDir: test.TempDir(), HoldoutVerificationCmd: commands["holdoutVerificationCmd"],
			InitialExecFn: func(context.Context, InitialExecRequest) error {
				turns++
				return errors.New("unexpected worker turn")
			},
		})
		require.NoError(test, triggerError)
		require.Zero(test, turns, label)
		require.Equal(test, store.HarnessReviewStatusNeedsYou, snapshot.State.ReviewStatus)
		require.Contains(test, snapshot.State.NeedsYouReason, BlockerActorOwner)
		require.Contains(test, snapshot.State.NeedsYouReason, label)
		require.Empty(test, snapshot.Rounds)
		require.Zero(test, snapshot.State.LintAttempts)
		contents, readError := os.ReadFile(workerFile)
		require.NoError(test, readError)
		require.Equal(test, "finished work", string(contents))
	}
}

// writeShellTestPack declares a host-specific interpreter in the test project
// while leaving the installed packs unchanged.
func writeShellTestPack(test *testing.T, workspace string) string {
	test.Helper()
	shell := packs.CommandShellSh
	if runtime.GOOS == "windows" {
		shell = packs.CommandShellPowerShell
	}
	directory := filepath.Join(workspace, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	definition := "id: generic\nverification:\n  defaultCommands:\n    shell: " + shell + "\n"
	require.NoError(test, os.WriteFile(filepath.Join(directory, "generic.yaml"), []byte(definition), 0o600))
	return shell
}

func TestCommandShellCoordinatorAndHoldoutUsePack(test *testing.T) {
	fixture := newVerificationFixture(test, store.HarnessAutonomyManualGrants, nil)
	requestContext := test.Context()
	shell := writeShellTestPack(test, fixture.dir)
	command := "echo first; echo last"
	holdout := "echo verified > checked.txt"
	if shell == packs.CommandShellPowerShell {
		command = "Write-Output first; Write-Output last"
		holdout = "Set-Content checked.txt verified"
	}
	require.NoError(test, fixture.store.SetProjectHarnessCommands(requestContext, fixture.project, command, ""))
	base, snapshotError := captureWorktreeSnapshot(requestContext, fixture.dir)
	require.NoError(test, snapshotError)
	coordinator := &Coordinator{Store: fixture.store}
	directory := test.TempDir()
	var reviewPack string
	snapshot, triggerError := fixture.trigger(coordinator, TriggerReviewInput{
		BaseTreeSHA: base.TreeSHA, PackID: packs.PackIDGeneric,
		HoldoutVerificationDir: directory, HoldoutVerificationCmd: holdout,
		AutoQAFn: func(requestContext context.Context, request QARequest) (QAResult, error) {
			reviewPack = request.PackID
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "checked"}, nil
		},
	})
	require.NoError(test, triggerError)
	require.FileExists(test, filepath.Join(directory, "checked.txt"), snapshot.State.NeedsYouReason)
	require.Equal(test, packs.PackIDGeneric, reviewPack, snapshot.State.NeedsYouReason)
	var lintOutput string
	for _, round := range snapshot.Rounds {
		lintOutput += round.LintOutput
	}
	require.Contains(test, lintOutput, "first")
	require.Contains(test, lintOutput, "last")
}

func TestCommandShellSpecialistAndHoldoutUsePack(test *testing.T) {
	fixture := newVerificationFixture(test, store.HarnessAutonomyManualGrants, nil)
	requestContext := test.Context()
	orchestrator := &StudioDAGOrchestrator{Store: fixture.store}
	shell := writeShellTestPack(test, fixture.dir)
	lease, leaseError := orchestrator.leaseManager().Acquire(requestContext, AcquireWorkspaceLeaseRequest{
		ProjectID: fixture.project, SessionID: fixture.session, RunID: "shell-test", WorkspaceRoot: fixture.dir,
	})
	require.NoError(test, leaseError)
	defer func() {
		releaseError := lease.Release(context.WithoutCancel(requestContext))
		require.NoError(test, releaseError)
	}()
	directory := test.TempDir()
	command := "echo first; echo last"
	holdout := "echo verified > checked.txt"
	if shell == packs.CommandShellPowerShell {
		command = "Write-Output first; Write-Output last"
		holdout = "Set-Content checked.txt verified"
	}
	report := StudioNodeExecutionReport{}
	result, _, runError := orchestrator.runSpecialistLintAndHoldout(requestContext, StudioDAGRunRequest{
		ProjectID: fixture.project, WorkspaceRoot: fixture.dir, TestCmd: command,
		HoldoutVerificationDir: directory, HoldoutVerificationCmd: holdout,
	}, store.HarnessProjectPolicy{}, StudioSpecialistContext{commandShell: shell}, fixture.session, "shell-test", fixture.dir, "revision", lease, &report)
	require.NoError(test, runError)
	require.True(test, result.Passed, result.Output)
	require.Contains(test, result.Output, "last")
	require.FileExists(test, filepath.Join(directory, "checked.txt"))
	require.NotEmpty(test, report.RegisteredArts)
}

func TestCommandShellPostRepairChecksKeepRunPack(test *testing.T) {
	fixture := newVerificationFixture(test, store.HarnessAutonomyManualGrants, nil)
	orchestrator := &StudioDAGOrchestrator{Store: fixture.store}
	shell := writeShellTestPack(test, fixture.dir)
	command := "echo repaired > checked.txt"
	if shell == packs.CommandShellPowerShell {
		command = "Set-Content checked.txt repaired"
	}
	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "worker"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "reviewer"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "agy", Model: "tester"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "arbiter"},
	}
	var integratedPack string
	request := StudioDAGRunRequest{
		ProjectID: fixture.project, WorkspaceRoot: fixture.dir, BatchID: "shell-checks", PackID: packs.PackIDGeneric,
		TestCmd: command, SurfaceManifest: SurfaceManifest{ProjectID: string(fixture.project), PlaytestRPCAddr: "127.0.0.1:8080"},
		RunRedTeamHackerFn: func(requestContext context.Context, invocation RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
			if invocation.RoundNo == 1 {
				return RedTeamTurnOutput{Status: RedTeamStatusFail, Findings: []RedTeamRawFinding{{
					Title: "Missing answer", AttackVector: "empty report", PoCSteps: []string{"Read the empty report"},
				}}}, nil
			}
			return RedTeamTurnOutput{Status: RedTeamStatusPass}, nil
		},
		RedTeamRepairFn: func(context.Context, GuildRedTeamRepairOrder) (string, error) { return "repaired", nil },
		IntegratedUATFn: func(requestContext context.Context, invocation IntegratedUATInvocation) (IntegratedUATOutput, error) {
			integratedPack = invocation.PackID
			return IntegratedUATOutput{Passed: true}, nil
		},
	}
	result, _, revision, runError := orchestrator.RunPhase5BlackBoxRedTeam(test.Context(), request, store.HarnessProjectPolicy{PackID: packs.PackIDGoDaemon}, roles, store.HarnessQualityContract{}, "original")
	require.NoError(test, runError)
	require.True(test, result.Passed)
	require.Equal(test, "repaired", revision)
	require.Equal(test, packs.PackIDGeneric, integratedPack)
	contents, readError := os.ReadFile(filepath.Join(fixture.dir, "checked.txt"))
	require.NoError(test, readError)
	require.Equal(test, "repaired", strings.TrimSpace(string(contents)))
}

func TestCommandShellCTOApproveForwardsRunPack(test *testing.T) {
	fixture := newVerificationFixture(test, store.HarnessAutonomyManualGrants, nil)
	requestContext := test.Context()
	_, policyError := fixture.store.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{
		ProjectID: fixture.project,
		PackID:    packs.PackIDGoDaemon,
	})
	require.NoError(test, policyError)
	require.NoError(test, fixture.store.SetProjectHarnessCommands(requestContext, fixture.project, "echo lint", ""))
	base, snapshotError := captureWorktreeSnapshot(requestContext, fixture.dir)
	require.NoError(test, snapshotError)
	var verifiedPackID string
	coordinator := &Coordinator{
		Store:        fixture.store,
		RetryBackoff: time.Millisecond,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Digest: "lint-ok"}, nil
		},
		DefaultVerifyQARealAppFn: func(_ context.Context, request QARequest, _ QAResult) error {
			verifiedPackID = request.PackID
			return nil
		},
	}
	snapshot, triggerError := fixture.trigger(coordinator, TriggerReviewInput{
		BaseTreeSHA: base.TreeSHA,
		PackID:      packs.PackIDGeneric,
		AutoFixFn: func(context.Context, FixRequest) error {
			return nil
		},
		AutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusQAFail, Summary: "needs arbiter"}, nil
		},
		AutoCTOFn: func(context.Context, CTORequest) (CTOResult, error) {
			return CTOResult{Decision: CTODecisionApprove, Reason: "approved", Provider: "codex", Model: "arbiter"}, nil
		},
	})
	require.NoError(test, triggerError)
	require.Equal(test, store.HarnessReviewStatusQAPass, snapshot.State.ReviewStatus, snapshot.State.NeedsYouReason)
	require.Equal(test, packs.PackIDGeneric, verifiedPackID)
}
