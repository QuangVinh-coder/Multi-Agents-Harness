package harnessloop

import (
	"context"
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/hostenv"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

// secretRedactionGrace keeps a secret masked after the run or lease that used
// it ends, because its output and log records can still arrive late.
const secretRedactionGrace = 10 * time.Minute

// hostEnvAllowlist is the shared list of host variables that project
// verification commands inherit. A project that needs another variable declares
// it in its own settings.
var hostEnvAllowlist = hostenv.Allowed

// verificationCommandEnv is the complete environment of a verification command:
// the allowed host variables with overrides on top.
func verificationCommandEnv(overrides []string) []string {
	return mergeEnvOverrides(hostenv.Filter(os.Environ()), overrides)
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
// settings, then harnessEnv without the lease token: such a command runs code
// the AI wrote. The result can hold secrets and must never reach
// a prompt; its secret values and those of the project's .dev.vars files, which
// commands read on their own, stay masked from output and logs until release is
// called and a grace period has passed. release is never nil.
func ProjectVerificationEnv(ctx context.Context, anyStore any, projectID domain.ProjectID, harnessEnv []string) (env []string, release func(), err error) {
	noop := func() {}
	harnessEnv = withoutLeaseToken(harnessEnv)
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

// withoutLeaseToken returns a copy of env that does not hold the raw lease token.
func withoutLeaseToken(env []string) []string {
	return slices.DeleteFunc(slices.Clone(env), isLeaseToken)
}

func isLeaseToken(entry string) bool {
	name, _, _ := strings.Cut(strings.TrimSpace(entry), "=")
	return strings.EqualFold(name, HarnessLeaseEnvToken)
}
