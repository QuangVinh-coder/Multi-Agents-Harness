package harnessloop

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// projectStub is a store that knows one project.
type projectStub domain.ProjectRecord

func (p projectStub) GetProject(context.Context, string) (domain.ProjectRecord, bool, error) {
	return domain.ProjectRecord(p), true, nil
}

func writeDevVars(t *testing.T, dir, text string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(dir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".dev.vars"), []byte(text), 0o600))
}

const devVarsKey = "-----BEGIN PRIVATE KEY-----\nMIIEvQx7Lm2VtKp9Wz4NbTq3\nR8fYh3Jd5k2Tn8w9Zc6Vb1Xs\n-----END PRIVATE KEY-----"

// devVars uses every notation that dotenv files know.
var devVars = "\ufeff# local settings, SECRET_IN_COMMENT=nothing\r\n" +
	"PAYMENT_SECRET_KEY=\"pay_canary_Xw83kQ0zLr5VtYb7\"\r\n" +
	"export SESSION_TOKEN = 'sess-canary-41b7e09d5c2a'   # expires\r\n" +
	"SMTP_PASSWORD=Zq12!Pw9x#Lm2v\r\n" +
	"SMTP_PASSPHRASE=river copper # window\r\n" +
	"BACKTICK_TOKEN=`tick-Canary \"5512\"`\r\n" +
	"QUOTED_PASSWORD=\"say \\\"Canary\\\" 77\"\r\n" +
	"SIGNING=\"" + strings.ReplaceAll(devVarsKey, "\n", `\n`) + "\"\r\n" +
	"OTHER_KEY=\"" + strings.ReplaceAll(devVarsKey, "Q", "P") + "\"\r\n" +
	"DATABASE_URL=postgres://app:Hq8%40Wz3Lk5@127.0.0.1:5432/shop\r\n" +
	"UPSTREAM: zX9kQ2mT7vB4nR1sL6pD\r\n" +
	"GREETING=\"hello\"\nLOG_LEVEL=debug\nAPI_URL=http://localhost:8787/v1\nPORT=8787\nEMPTY_TOKEN=\nREGION=weur-1\nMODE=development-server\nFEATURE_FLAGS=checkout,search,login\n"

func TestProjectVerificationEnv_MasksDevVars(t *testing.T) {
	secrets := []string{
		"pay_canary_Xw83kQ0zLr5VtYb7", "sess-canary-41b7e09d5c2a", "Zq12!Pw9x#Lm2v", "river copper", `tick-Canary "5512"`, `say "Canary" 77`, `say \"Canary\" 77`,
		devVarsKey, "MIIEvQx7Lm2VtKp9Wz4NbTq3", "R8fYh3Jd5k2Tn8w9Zc6Vb1Xs", "MIIEvPx7Lm2VtKp9Wz4NbTq3", "postgres://app:Hq8%40Wz3Lk5@127.0.0.1:5432/shop", "Hq8@Wz3Lk5",
		"zX9kQ2mT7vB4nR1sL6pD", "nested-Canary-20261223", "worker-Canary-7r5t",
	}
	const ordinary = "hello from weur-1, debug mode of the development-server on http://localhost:8787/v1, port 8787, checkout,search,login, nothing deeper, skipped-Value-8 too-deep-Value-9"
	for name, projectEnv := range map[string]map[string]string{"no project settings": nil, "project settings": {"API_TOKEN": "settings-Canary-5512"}} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			writeDevVars(t, root, devVars)
			writeDevVars(t, filepath.Join(root, "services", "api"), "NESTED_TOKEN=nested-Canary-20261223\n")
			require.NoError(t, os.MkdirAll(filepath.Join(root, "a", "b", "c", "d"), 0o755))
			require.NoError(t, os.WriteFile(filepath.Join(root, "a", "b", "c", ".DEV.VARS"), []byte("WORKER_TOKEN=worker-Canary-7r5t"), 0o600))
			writeDevVars(t, filepath.Join(root, "a", "b", "c", "d"), "DEEP_TOKEN=too-deep-Value-9\n")
			writeDevVars(t, filepath.Join(root, "node_modules", "pkg"), "PKG_TOKEN=skipped-Value-8\n")
			// The clock of a bubble shows when the values stop being masked.
			synctest.Test(t, func(t *testing.T) {
				project := projectStub{ID: "proj", Path: root, Config: domain.ProjectConfig{Env: projectEnv}}
				env, release, err := ProjectVerificationEnv(context.Background(), project, "proj", []string{"HARNESS_X=1"})
				require.NoError(t, err)
				require.Len(t, env, 1+len(projectEnv), "the file must add nothing to the environment of the command")
				check := func(when string, masked bool) {
					t.Helper()
					for _, secret := range secrets {
						for _, form := range []string{secret, url.QueryEscape(secret), base64.StdEncoding.EncodeToString([]byte("me:" + secret))} {
							if !masked && strings.Contains(form, "://") {
								continue // the password in an address is recognized without the file
							}
							if got := secretredact.String("a " + form + " b"); strings.Contains(got, form) == masked {
								t.Errorf("%s: %q became %q", when, form, got)
								break
							}
						}
					}
					require.Equal(t, ordinary, secretredact.String(ordinary), when)
				}
				check("while the command runs", true)
				release()
				time.Sleep(secretRedactionGrace - time.Second)
				check("before the grace period ends", true)
				time.Sleep(2 * time.Second)
				synctest.Wait()
				check("after the grace period", false)
			})
		})
	}
}

// TestCoordinatorLint_MasksDevVars prints the file from a verification command,
// in the project's own folder and in a worktree next to it.
func TestCoordinatorLint_MasksDevVars(t *testing.T) {
	ctx := context.Background()
	const token = "sess-canary-41b7e09d5c2a"
	for name, inPlace := range map[string]bool{"in place": true, "worktree": false} {
		t.Run(name, func(t *testing.T) {
			f := newVerificationFixture(t, store.HarnessAutonomyManualGrants, nil)
			require.NoError(t, os.WriteFile(filepath.Join(f.dir, ".git", "info", "exclude"), []byte(".dev.vars\n"), 0o600))
			writeDevVars(t, f.dir, "SESSION_TOKEN="+token+"\n")
			if !inPlace {
				project, found, err := f.store.GetProject(ctx, string(f.project))
				require.NoError(t, err)
				require.True(t, found)
				project.Path = t.TempDir()
				writeDevVars(t, project.Path, "SESSION_TOKEN="+token+"\n")
				require.NoError(t, f.store.UpsertProject(ctx, project))
			}
			require.NoError(t, f.store.SetProjectHarnessCommands(ctx, f.project, "", helperCommand(t)+" -- print-dev-vars"))
			_, err := f.trigger(&Coordinator{Store: f.store}, TriggerReviewInput{})
			require.NoError(t, err)
			snap, err := f.store.GetHarnessReviewSnapshot(ctx, f.session)
			require.NoError(t, err)
			stored := fmt.Sprintf("%+v", snap)
			require.Contains(t, stored, "the file says SESSION_TOKEN="+secretredact.Placeholder)
			require.NotContains(t, stored, token[5:13])
		})
	}
}
