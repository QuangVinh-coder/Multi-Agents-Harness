// Package hostenv holds the one list of host variables that a program working
// for a project may inherit: its lint, test, and real-app commands, and the
// tool servers of its connectors. Everything else such a program needs is
// declared by the Owner.
package hostenv

import (
	"runtime"
	"strings"
)

// Allowed names, in upper case, every variable that may be inherited. Each one
// locates a tool, a user folder, or a cache, or describes the machine. Anything
// that can hold a credential (tokens, keys, proxy URLs), inject options
// (NODE_OPTIONS, GOFLAGS), or address the Harness itself (AO_*) must stay out.
var Allowed = nameSet(`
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

func nameSet(names string) map[string]bool {
	set := make(map[string]bool)
	for _, name := range strings.Fields(names) {
		set[name] = true
	}
	return set
}

// Filter returns the entries of environ that may be inherited. Names match
// regardless of case on Windows, as the system does; npm reads its
// npm_config_* names in either case everywhere.
func Filter(environ []string) []string {
	out := make([]string, 0, len(environ))
	for _, entry := range environ {
		name, _, ok := strings.Cut(entry, "=")
		if !ok || name == "" {
			continue
		}
		foldCase := runtime.GOOS == "windows" || strings.HasPrefix(name, "npm_config_")
		if Allowed[name] || foldCase && Allowed[strings.ToUpper(name)] {
			out = append(out, entry)
		}
	}
	return out
}
