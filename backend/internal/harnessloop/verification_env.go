package harnessloop

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

// secretRedactionGrace keeps a secret masked after the run or lease that used
// it ends, because its output and log records can still arrive late.
const secretRedactionGrace = 10 * time.Minute

// hostEnvAllowlist names, in upper case, every daemon environment variable that
// project verification commands inherit. Each one locates a tool, a user
// folder, or a cache, or describes the machine. Anything that can hold a
// credential (tokens, keys, proxy URLs), inject options (NODE_OPTIONS,
// GOFLAGS), or address the Harness itself (AO_*) must stay out: a project that
// needs such a variable declares it in its own settings.
var hostEnvAllowlist = envNameSet(`
	PATH HOME SHELL USER LOGNAME USERNAME TMPDIR TEMP TMP TZ TERM COLORTERM NO_COLOR FORCE_COLOR CI
	LANG LANGUAGE LC_ALL LC_CTYPE LC_COLLATE LC_MESSAGES LC_MONETARY LC_NUMERIC LC_TIME
	PATHEXT SYSTEMROOT WINDIR COMSPEC SYSTEMDRIVE OS COMPUTERNAME USERDOMAIN SESSIONNAME PSMODULEPATH DRIVERDATA
	USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA ALLUSERSPROFILE PUBLIC
	PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432
	NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 PROCESSOR_IDENTIFIER PROCESSOR_LEVEL PROCESSOR_REVISION
	XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_RUNTIME_DIR
	DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS
	LD_LIBRARY_PATH SDKROOT DEVELOPER_DIR SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS
	GOROOT GOPATH GOBIN GOCACHE GOMODCACHE GOTMPDIR GOENV GOTOOLCHAIN CGO_ENABLED
	CARGO_HOME RUSTUP_HOME RUSTUP_TOOLCHAIN
	JAVA_HOME JDK_HOME MAVEN_HOME M2_HOME GRADLE_USER_HOME ANDROID_HOME ANDROID_SDK_ROOT ANDROID_USER_HOME
	DOTNET_ROOT DOTNET_ROOT(X86) DOTNET_ROOT_X64 DOTNET_CLI_HOME DOTNET_CLI_TELEMETRY_OPTOUT DOTNET_NOLOGO
	NUGET_PACKAGES NUGET_HTTP_CACHE_PATH
	NODE_PATH NVM_DIR NVM_HOME NVM_SYMLINK NVM_BIN VOLTA_HOME FNM_DIR FNM_MULTISHELL_PATH PNPM_HOME COREPACK_HOME
	NPM_CONFIG_CACHE NPM_CONFIG_PREFIX YARN_CACHE_FOLDER BUN_INSTALL DENO_DIR PLAYWRIGHT_BROWSERS_PATH
	PYTHONHOME PYTHONPATH PYTHONUTF8 PYTHONIOENCODING VIRTUAL_ENV CONDA_PREFIX PYENV_ROOT PIP_CACHE_DIR UV_CACHE_DIR
	DOCKER_HOST DOCKER_CONTEXT
	HARNESS_ENABLE_AGY_ACCOUNTS`)

func envNameSet(names string) map[string]bool {
	set := make(map[string]bool)
	for _, name := range strings.Fields(names) {
		set[name] = true
	}
	return set
}

// allowedHostEnv returns the entries of environ that verification commands may
// inherit. Names match regardless of case on Windows, as the system does; npm
// reads its npm_config_* names in either case everywhere.
func allowedHostEnv(environ []string) []string {
	out := make([]string, 0, len(environ))
	for _, entry := range environ {
		name, _, ok := strings.Cut(entry, "=")
		if !ok || name == "" {
			continue
		}
		upper := strings.ToUpper(name)
		foldCase := runtime.GOOS == "windows" || strings.HasPrefix(name, "npm_config_")
		if hostEnvAllowlist[name] || foldCase && hostEnvAllowlist[upper] {
			out = append(out, entry)
		}
	}
	return out
}

// verificationCommandEnv is the complete environment of a verification command:
// the allowed host variables with overrides on top.
func verificationCommandEnv(overrides []string) []string {
	return mergeEnvOverrides(allowedHostEnv(os.Environ()), overrides)
}

// composeVerificationEnv puts Harness variables on top of the project's own.
// A project cannot set names reserved for the Harness.
func composeVerificationEnv(projectEnv map[string]string, harnessEnv []string) []string {
	out := make([]string, 0, len(projectEnv)+len(harnessEnv))
	for name, value := range projectEnv {
		upper := strings.ToUpper(name)
		if strings.HasPrefix(upper, "AO_") || strings.HasPrefix(upper, "HARNESS_") {
			continue
		}
		out = append(out, name+"="+value)
	}
	sort.Strings(out)
	return mergeEnvOverrides(out, harnessEnv)
}

// ProjectVerificationEnv returns the overrides for a project's lint, test,
// holdout, and real-app commands: the variables the Owner declared in project
// settings, then harnessEnv. The result can hold secrets and must never reach
// a prompt; its secret values and those of the project's .dev.vars files, which
// commands read on their own, stay masked from output and logs until release is
// called and a grace period has passed. release is never nil.
func ProjectVerificationEnv(ctx context.Context, anyStore any, projectID domain.ProjectID, harnessEnv []string) (env []string, release func(), err error) {
	noop := func() {}
	projects, ok := anyStore.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	})
	if !ok || strings.TrimSpace(string(projectID)) == "" {
		return harnessEnv, noop, nil
	}
	project, found, err := projects.GetProject(ctx, string(projectID))
	if err != nil {
		return nil, noop, fmt.Errorf("read project environment for verification: %w", err)
	}
	if !found {
		return harnessEnv, noop, nil
	}
	secrets, err := devVarsSecrets(project.Path)
	if err != nil {
		return nil, noop, fmt.Errorf("read the secrets to mask in verification output: %w", err)
	}
	env = harnessEnv
	if len(project.Config.Env) > 0 {
		env = composeVerificationEnv(project.Config.Env, harnessEnv)
		secrets = append(secrets, secretredact.EnvSecrets(env)...)
	}
	unmask := secretredact.Register(secrets...)
	return env, func() { time.AfterFunc(secretRedactionGrace, unmask) }, nil
}
