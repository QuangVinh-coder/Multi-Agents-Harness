package cli

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// resolveSessionPRRef resolves a PR reference for a session's claim. A
// session with no project, a bot's worker, has no project repo to resolve a
// number against here: the daemon resolves it against the session's own repos.
func (c *commandContext) resolveSessionPRRef(ctx context.Context, ref, projectID string) (string, error) {
	if strings.TrimSpace(projectID) == "" {
		if isNumericPRRef(strings.TrimSpace(ref)) {
			return strings.TrimPrefix(strings.TrimSpace(ref), "#"), nil
		}
		return c.resolvePRRef(ctx, ref, projectDetails{})
	}
	project, err := c.fetchProjectDetails(ctx, projectID)
	if err != nil {
		return "", err
	}
	return c.resolvePRRef(ctx, ref, project)
}

func (c *commandContext) resolvePRRef(ctx context.Context, ref string, project projectDetails) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", usageError{errors.New("PR reference must be a PR/MR URL or a number")}
	}
	if isNumericPRRef(ref) {
		repo := strings.TrimSpace(project.Repo)
		if project.Config != nil && project.Config.CanonicalRepoURL != "" {
			repo = project.Config.CanonicalRepoURL
		}
		if repo == "" {
			// The daemon must not shell out to external CLIs from its loopback API;
			// when the durable project record lacks repo_origin_url, the thin CLI
			// does the one-off gh lookup from the registered project checkout and
			// sends the daemon a normalized URL.
			out, err := c.deps.CommandOutputInDir(ctx, project.Path, "gh", "repo", "view", "--json", "url", "-q", ".url")
			if err != nil || strings.TrimSpace(string(out)) == "" {
				return "", usageError{errors.New("gh not available; pass the full PR URL")}
			}
			repo = strings.TrimSpace(string(out))
		}
		host, owner, name, err := cliRepoFromURL(repo)
		if err != nil {
			return "", usageError{errors.New("PR reference must be a PR/MR URL or a number")}
		}
		n, _ := strconv.Atoi(strings.TrimPrefix(ref, "#"))
		return cliPRURLFromParts(host, owner, name, n), nil
	}
	host, owner, name, n, err := cliParsePRURL(ref)
	if err != nil || host == "" || owner == "" || name == "" || n <= 0 {
		return "", usageError{errors.New("PR reference must be a PR/MR URL or a number")}
	}
	return cliPRURLFromParts(host, owner, name, n), nil
}

func isNumericPRRef(ref string) bool {
	ref = strings.TrimPrefix(strings.TrimSpace(ref), "#")
	n, err := strconv.Atoi(ref)
	return err == nil && n > 0
}

// cliPRURLFromParts constructs the canonical GitHub PR URL.
func cliPRURLFromParts(host, owner, repo string, number int) string {
	return fmt.Sprintf("https://%s/%s/%s/pull/%d", host, owner, repo, number)
}

func cliParsePRURL(raw string) (host, owner, name string, number int, err error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", "", "", 0, err
	}
	if !strings.EqualFold(u.Scheme, "https") || u.Hostname() == "" || u.User != nil || u.RawPath != "" {
		return "", "", "", 0, errors.New("not https")
	}
	host = u.Host
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")

	// GitHub: /owner/repo/pull/N → 4 parts, parts[2] == "pull"
	if isCLIGitHubHost(host) && len(parts) == 4 && parts[2] == "pull" {
		n, parseErr := strconv.Atoi(parts[3])
		if parseErr != nil || n <= 0 {
			return "", "", "", 0, errors.New("bad number")
		}
		return host, parts[0], strings.TrimSuffix(parts[1], ".git"), n, nil
	}

	return "", "", "", 0, errors.New("not a GitHub PR URL")
}

func cliRepoFromURL(raw string) (host, owner, name string, err error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", "", "", errors.New("empty repo")
	}
	if strings.HasPrefix(raw, "git@") {
		rest := strings.TrimPrefix(raw, "git@")
		colonIdx := strings.Index(rest, ":")
		if colonIdx < 0 {
			return "", "", "", errors.New("bad ssh remote")
		}
		host = rest[:colonIdx]
		path := rest[colonIdx+1:]
		parts := strings.Split(strings.TrimSuffix(path, ".git"), "/")
		if len(parts) < 2 {
			return "", "", "", errors.New("bad repo")
		}
		for _, seg := range parts {
			if seg == "" {
				return "", "", "", errors.New("bad repo")
			}
		}
		name = parts[len(parts)-1]
		owner = strings.Join(parts[:len(parts)-1], "/")
		return host, owner, name, nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", "", "", err
	}
	host = u.Host
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) < 2 {
		return "", "", "", errors.New("bad repo")
	}
	for _, seg := range parts {
		if seg == "" {
			return "", "", "", errors.New("bad repo")
		}
	}
	name = strings.TrimSuffix(parts[len(parts)-1], ".git")
	owner = strings.Join(parts[:len(parts)-1], "/")
	return host, owner, name, nil
}

func isCLIGitHubHost(host string) bool {
	if hostname, _, err := net.SplitHostPort(host); err == nil {
		host = hostname
	}
	host = strings.ToLower(host)
	return host == "github.com" || host == "www.github.com" || host == "api.github.com" ||
		strings.HasSuffix(host, ".github.com") || strings.HasSuffix(host, ".ghe.io")
}
