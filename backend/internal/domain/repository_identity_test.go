package domain

import "testing"

func TestCanonicalRepositoryValidation(t *testing.T) {
	for _, tc := range []struct {
		name, origin, canonical string
		valid                   bool
	}{
		{"legacy", "", "", true},
		{"authenticated checkout origin", "https://git-user:token@github.com/alice/repo.git", "https://github.com/acme/repo", true},
		{"github fork", "git@github.com:alice/repo.git", "https://github.com/acme/repo", true},
		{"cross host", "https://github.com/alice/repo", "https://corp.ghe.io/acme/repo", false},
		{"cross provider", "https://github.com/alice/repo", "https://git.example.com/group/repo", false},
		{"no origin", "", "https://github.com/acme/repo", false},
		{"remote name", "https://github.com/alice/repo", "upstream", false},
		{"PR URL", "https://github.com/alice/repo", "https://github.com/acme/repo/pull/7", false},
		{"query", "https://github.com/alice/repo", "https://github.com/acme/repo?x=y", false},
		{"credentials", "https://github.com/alice/repo", "https://user:secret@github.com/acme/repo", false},
		{"traversal", "https://github.com/alice/repo", "https://github.com/acme/../repo", false},
		{"encoded namespace", "https://github.com/alice/repo", "https://github.com/acme%2fsub/repo", false},
		{"port", "https://github.com/alice/repo", "https://github.com:8443/acme/repo", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := ProjectConfig{CanonicalRepoURL: tc.canonical}
			if err := cfg.ValidateCanonicalRepository(tc.origin); (err == nil) != tc.valid {
				t.Fatalf("validation = %v, valid=%v", err, tc.valid)
			}
		})
	}
}

func TestRepositoryKeyMatchesTheSameRepositoryHoweverWritten(t *testing.T) {
	want := "github.com/acme/app"
	for _, raw := range []string{
		"git@github.com:Acme/App.git", "https://github.com/acme/app", "https://github.com/Acme/App.git/", "ssh://git@github.com/acme/app",
		// The same repository through www., GitHub's SSH-over-HTTPS host and an explicit port.
		"https://www.github.com/Acme/App", "ssh://git@ssh.github.com:443/acme/app.git", "https://github.com:443/acme/app", "http://WWW.GitHub.com/acme/app.git",
	} {
		if got := RepositoryKey(raw); got != want {
			t.Errorf("RepositoryKey(%q) = %q, want %q", raw, got, want)
		}
	}
	if got := RepositoryKey("https://git.example.com/Group/Sub/Repo.git"); got != "git.example.com/Group/Sub/Repo" {
		t.Errorf("generic git key = %q, want case kept", got)
	}
	if got := RepositoryKey("ssh://git@www.Git.example.com:2222/Group/Repo"); got != "git.example.com/Group/Repo" {
		t.Errorf("generic git key with www. and a port = %q, want the host alone", got)
	}
	if got := RepositoryKey("/Users/me/code/app"); got != "" {
		t.Errorf("local path key = %q, want empty", got)
	}
}
