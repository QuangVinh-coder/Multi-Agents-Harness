package cli

import "testing"

func TestCLIParsePRURL(t *testing.T) {
	cases := []struct {
		name      string
		raw       string
		wantHost  string
		wantOwner string
		wantRepo  string
		wantNum   int
		wantErr   bool
	}{
		{"github", "https://github.com/owner/repo/pull/42", "github.com", "owner", "repo", 42, false},
		{"gitlab rejected", "https://gitlab.com/castai/ctxd/-/merge_requests/9", "", "", "", 0, true},
		{"not https", "http://github.com/owner/repo/pull/1", "", "", "", 0, true},
		{"bad number", "https://github.com/owner/repo/pull/abc", "", "", "", 0, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			host, owner, repo, num, err := cliParsePRURL(tc.raw)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil")
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if host != tc.wantHost {
				t.Errorf("host = %q, want %q", host, tc.wantHost)
			}
			if owner != tc.wantOwner {
				t.Errorf("owner = %q, want %q", owner, tc.wantOwner)
			}
			if repo != tc.wantRepo {
				t.Errorf("repo = %q, want %q", repo, tc.wantRepo)
			}
			if num != tc.wantNum {
				t.Errorf("num = %d, want %d", num, tc.wantNum)
			}
		})
	}
}

func TestCLIRepoFromURL(t *testing.T) {
	cases := []struct {
		name      string
		raw       string
		wantHost  string
		wantOwner string
		wantRepo  string
		wantErr   bool
	}{
		{"github https", "https://github.com/owner/repo.git", "github.com", "owner", "repo", false},
		{"github https no suffix", "https://github.com/owner/repo", "github.com", "owner", "repo", false},
		{"ssh single group", "git@github.com:owner/repo.git", "github.com", "owner", "repo", false},
		{"empty", "", "", "", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			host, owner, repo, err := cliRepoFromURL(tc.raw)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil")
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if host != tc.wantHost {
				t.Errorf("host = %q, want %q", host, tc.wantHost)
			}
			if owner != tc.wantOwner {
				t.Errorf("owner = %q, want %q", owner, tc.wantOwner)
			}
			if repo != tc.wantRepo {
				t.Errorf("repo = %q, want %q", repo, tc.wantRepo)
			}
		})
	}
}
