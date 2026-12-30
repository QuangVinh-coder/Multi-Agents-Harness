package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

var (
	// ErrCommandShellMismatch asks the owner to correct the command or pack before a worker starts.
	ErrCommandShellMismatch = errors.New("verification command syntax does not match configured shell")
	// ErrCommandShellUnavailable asks the owner to install the selected interpreter on this host.
	ErrCommandShellUnavailable = errors.New("configured verification command shell is unavailable on this host")
)

// isCommandShellError identifies setup problems that retries and code repairs cannot fix.
func isCommandShellError(commandError error) bool {
	return errors.Is(commandError, ErrCommandShellMismatch) || errors.Is(commandError, ErrCommandShellUnavailable)
}

// ValidateCommandForShell checks one command without requiring a local installation.
func ValidateCommandForShell(commandShell, hostOperatingSystem, command string) error {
	return ValidateProjectCommandForShell(commandShell, hostOperatingSystem, "command", command)
}

// ValidateProjectCommandForShell names the incompatible setting so the owner can fix it.
func ValidateProjectCommandForShell(commandShell, hostOperatingSystem, commandLabel, commandText string) error {
	syntaxError := packs.ValidateCommandSyntaxForShell(commandShell, hostOperatingSystem, commandLabel, commandText)
	if syntaxError != nil {
		return fmt.Errorf("%w: %w", ErrCommandShellMismatch, syntaxError)
	}
	return nil
}

// ValidateEffectiveCommandsForShell refuses an unavailable shell or the first
// incompatible setting in a stable order before the run spends a worker turn.
func ValidateEffectiveCommandsForShell(commandShell, hostOperatingSystem string, commands map[string]string) error {
	_, resolutionError := ResolveShellBinary(commandShell, hostOperatingSystem)
	if resolutionError != nil {
		return resolutionError
	}
	for _, label := range slices.Sorted(maps.Keys(commands)) {
		commandError := ValidateProjectCommandForShell(commandShell, hostOperatingSystem, label, commands[label])
		if commandError != nil {
			return commandError
		}
	}
	return nil
}

// ResolveShellBinary finds only the requested interpreter. The empty result
// reserves the existing direct-executable fast path for host defaults.
func ResolveShellBinary(commandShell, hostOperatingSystem string) (string, error) {
	shell := packs.NormalizeCommandShell(commandShell)
	if shell == "" {
		return "", nil
	}
	if !packs.IsValidCommandShell(shell) {
		return "", fmt.Errorf("%w: unsupported pack shell on %s", ErrCommandShellUnavailable, hostOperatingSystem)
	}
	unavailable := fmt.Errorf("%w: %s on %s", ErrCommandShellUnavailable, shell, hostOperatingSystem)
	if shell == packs.CommandShellCmd && hostOperatingSystem != "windows" {
		return "", unavailable
	}
	if hostOperatingSystem == "windows" && (shell == packs.CommandShellSh || shell == packs.CommandShellBash) {
		binary := windowsPOSIXShell(shell)
		if binary == "" {
			return "", unavailable
		}
		return binary, nil
	}
	binary, lookupError := exec.LookPath(shell)
	if lookupError != nil {
		return "", unavailable
	}
	return binary, nil
}

// windowsPOSIXShell finds Git for Windows even when only git's cmd directory
// is on PATH. The System32 and WindowsApps launchers can start WSL instead.
func windowsPOSIXShell(shell string) string {
	directories := filepath.SplitList(os.Getenv("PATH"))
	gitBinary, lookupError := exec.LookPath("git")
	if lookupError == nil {
		gitRoot := filepath.Dir(filepath.Dir(gitBinary))
		directories = append(directories, filepath.Join(gitRoot, "bin"), filepath.Join(gitRoot, "usr", "bin"))
	}
	for _, directory := range directories {
		// WARNING: A relative entry could execute a project file as the interpreter.
		if !filepath.IsAbs(directory) {
			continue
		}
		name := filepath.Base(directory)
		// WARNING: Skip System32 and WindowsApps so Windows WSL launcher stubs
		// never hijack Git/POSIX sh or bash resolution.
		if strings.EqualFold(name, "System32") || strings.EqualFold(name, "WindowsApps") {
			continue
		}
		binary, binaryError := exec.LookPath(filepath.Join(directory, shell+".exe"))
		if binaryError == nil {
			return binary
		}
	}
	return ""
}

// RunLintTestWithShell checks both commands before running either. Lint and
// tests share the timeout, masked output buffer and allowlisted environment.
func RunLintTestWithShell(
	requestContext context.Context,
	worktreePath, commandShell, lintCommand, testCommand string,
	environmentOverrides []string,
	timeout time.Duration,
	onStart func(processID int),
) (LintTestResult, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return LintTestResult{}, errors.New("worktree path is required")
	}
	shell := packs.NormalizeCommandShell(commandShell)
	binary, resolutionError := ResolveShellBinary(shell, runtime.GOOS)
	if resolutionError != nil {
		return LintTestResult{}, resolutionError
	}
	steps := []struct{ name, command string }{{"lint", lintCommand}, {"test", testCommand}}
	for _, step := range steps {
		syntaxError := ValidateProjectCommandForShell(shell, runtime.GOOS, step.name+"Cmd", step.command)
		if syntaxError != nil {
			return LintTestResult{}, syntaxError
		}
	}
	if timeout > 0 {
		var cancel context.CancelFunc
		requestContext, cancel = context.WithTimeout(requestContext, timeout)
		defer cancel()
	}

	// WARNING: Keep masking active until the last output and error have been copied.
	defer secretredact.Register(secretredact.EnvSecrets(environmentOverrides)...)()
	output := &limitedBuffer{maxBytes: maxLintTestOutputBytes}
	environment := verificationCommandEnv(environmentOverrides)
	for _, step := range steps {
		if strings.TrimSpace(step.command) == "" {
			continue
		}
		exitCode, launchError := runVerificationStep(requestContext, worktreePath, shell, binary, step.command, environment, output, onStart)
		if requestContext.Err() != nil {
			masked := output.String()
			return LintTestResult{
				Output: masked, Digest: sha256Hex(masked), ExitCode: exitCode,
				TimedOut: errors.Is(requestContext.Err(), context.DeadlineExceeded), Killed: true,
			}, nil
		}
		if launchError != nil {
			return LintTestResult{}, fmt.Errorf("start %s command: %w", step.name, secretredact.Error(launchError))
		}
		if exitCode != 0 {
			masked := output.String()
			return LintTestResult{ExitCode: exitCode, Output: masked, Digest: sha256Hex(masked)}, nil
		}
	}
	return LintTestResult{Passed: true, Output: output.String()}, nil
}

// runVerificationStep distinguishes a failed check from a launch failure.
// Only a check that started can supply the worker's failure result.
func runVerificationStep(
	requestContext context.Context,
	worktreePath, shell, binary, commandText string,
	environment []string, output *limitedBuffer, onStart func(processID int),
) (exitCode int, executionError error) {
	if requestContext.Err() != nil {
		return verificationFailure, requestContext.Err()
	}
	var command *exec.Cmd
	switch shell {
	case "":
		command = shellCommand(requestContext, commandText)
	case packs.CommandShellCmd:
		command = aoprocess.CommandContext(requestContext, binary, "/C", commandText)
	case packs.CommandShellSh:
		command = aoprocess.CommandContext(requestContext, binary, "-e", "-c", commandText)
	case packs.CommandShellBash:
		command = aoprocess.CommandContext(requestContext, binary, "-e", "-o", "pipefail", "-c", commandText)
	case packs.CommandShellPowerShell, packs.CommandShellPwsh:
		directory, directoryError := powerShellScriptDirectory(worktreePath)
		if directoryError != nil {
			return verificationFailure, directoryError
		}
		// WARNING: The child needs these private files through Wait, including on cancellation.
		defer func() {
			// Preserve the first failing step's exit code even if cleanup also fails.
			cleanupError := os.RemoveAll(directory)
			if cleanupError != nil && executionError == nil && exitCode == 0 {
				executionError = fmt.Errorf("remove private verification scripts: %w", cleanupError)
			}
		}()
		var scriptError error
		command, scriptError = powerShellCommand(requestContext, binary, commandText, directory)
		if scriptError != nil {
			return verificationFailure, scriptError
		}
	default:
		return verificationFailure, ErrCommandShellUnavailable
	}
	command.Dir = worktreePath
	command.Env = environment
	command.Stdout = output
	command.Stderr = output
	aoprocess.ConfigureTreeCancellation(command)
	command.WaitDelay = verificationPipeGrace
	startError := command.Start()
	if startError != nil {
		if shell != "" && errors.Is(startError, os.ErrNotExist) {
			return verificationFailure, fmt.Errorf("%w: %s on %s", ErrCommandShellUnavailable, shell, runtime.GOOS)
		}
		return verificationFailure, startError
	}
	if onStart != nil && command.Process != nil {
		onStart(command.Process.Pid)
	}
	waitError := command.Wait()
	if waitError == nil {
		return 0, nil
	}
	var exitError *exec.ExitError
	if errors.As(waitError, &exitError) {
		return exitError.ExitCode(), nil
	}
	return verificationFailure, nil
}

// verificationFailure marks a failed check when the operating system supplies no exit status.
const verificationFailure = 1

// verificationPipeGrace bounds the wait for output pipes held open by descendants.
const verificationPipeGrace = 2 * time.Second

// powerShellScriptDirectory keeps the command and its generated script outside
// the working tree so verification cannot change the revision being reviewed.
func powerShellScriptDirectory(worktreePath string) (string, error) {
	workspace, pathError := filepath.Abs(worktreePath)
	if pathError != nil {
		return "", pathError
	}
	workspace, pathError = filepath.EvalSymlinks(workspace)
	if pathError != nil {
		return "", pathError
	}
	parent, temporaryError := filepath.EvalSymlinks(os.TempDir())
	if temporaryError != nil {
		return "", temporaryError
	}
	if isSubpathOrEqualOS(parent, workspace) {
		parent = filepath.Dir(workspace)
		if parent == workspace {
			return "", errors.New("PowerShell needs a temporary directory outside the project")
		}
	}
	return os.MkdirTemp(parent, "harness-ps-*")
}

// powerShellCommand keeps command text out of the process arguments and the
// environment. File mode avoids encoded-command progress records on stderr.
func powerShellCommand(requestContext context.Context, binary, commandText, directory string) (*exec.Cmd, error) {
	rawCommandPath := filepath.Join(directory, "raw_command.txt")
	bootstrapPath := filepath.Join(directory, "bootstrap.ps1")
	compiledPath := filepath.Join(directory, "compiled.ps1")
	// WARNING: The command can contain private project settings. Pre-create the
	// compiled file too so PowerShell preserves its owner-only permissions.
	for path, contents := range map[string]string{
		rawCommandPath: commandText, bootstrapPath: "\ufeff" + powerShellBootstrap, compiledPath: "",
	} {
		writeError := os.WriteFile(path, []byte(contents), 0o600)
		if writeError != nil {
			return nil, writeError
		}
	}
	return aoprocess.CommandContext(requestContext, binary,
		"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", bootstrapPath, rawCommandPath, compiledPath), nil
}

// powerShellBootstrap parses the complete script before any user code runs.
// Insert checks at native statement boundaries, keeping comments, quoted
// separators, script parameters and nested control flow intact in one session.
const powerShellBootstrap = `param($rawCommandPath, $compiledScriptPath)
$ErrorActionPreference = 'Stop'
$global:LASTEXITCODE = 0
$commandText = [IO.File]::ReadAllText($rawCommandPath, [Text.Encoding]::UTF8)
$parsedTokens = $null
$parseErrors = $null
$scriptTree = [System.Management.Automation.Language.Parser]::ParseInput($commandText, [ref]$parsedTokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) {
    foreach ($parseError in $parseErrors) {
        [Console]::Error.WriteLine($parseError.Message)
    }
    exit 2
}
# WARNING: Inspect $? first. A comparison with LASTEXITCODE can replace that status.
$checkStatus = @'
if (-not $? -and $global:LASTEXITCODE -eq 0) { exit 1 }
if ($global:LASTEXITCODE -ne 0) { exit $global:LASTEXITCODE }
'@
$compiled = [Text.StringBuilder]::new()
$position = 0
foreach ($block in @($scriptTree.BeginBlock, $scriptTree.ProcessBlock, $scriptTree.EndBlock)) {
    if ($null -eq $block) { continue }
    $statements = $block.Statements
    for ($index = 0; $index -lt $statements.Count; $index++) {
        if ($index + 1 -lt $statements.Count) {
            # Leave the status untouched for an explicit check in the next statement.
            $statusReference = $statements[$index + 1].Find({
                param($expression)
                $expression -is [System.Management.Automation.Language.VariableExpressionAst] -and
                    $expression.VariablePath.UserPath -in @('LASTEXITCODE', 'global:LASTEXITCODE', '?')
            }, $true)
            if ($null -ne $statusReference) { continue }
        }
        $endOffset = $statements[$index].Extent.EndOffset
        [void]$compiled.AppendLine($commandText.Substring($position, $endOffset - $position))
        [void]$compiled.AppendLine($checkStatus)
        $position = $endOffset
    }
}
[void]$compiled.AppendLine($commandText.Substring($position))
# Windows PowerShell 5.1 needs a byte order mark to recognize UTF-8 script files.
[IO.File]::WriteAllText($compiledScriptPath, $compiled.ToString(), [Text.UTF8Encoding]::new($true))
& $compiledScriptPath
if (-not $? -and $global:LASTEXITCODE -eq 0) { exit 1 }
exit $global:LASTEXITCODE
`
