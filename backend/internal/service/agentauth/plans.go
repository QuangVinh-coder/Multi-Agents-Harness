package agentauth

import (
	"strings"
)

// plans is the code-reviewed authentication allowlist in stable Harness
// settings order. Commands must be added here, never supplied by clients.
var plans = []Plan{
	loginMenuPlan("claude-code", "claude-login", nil, "Log in to Claude Code", []string{"claude", "auth", "login"}, "Choose Claude subscription, Anthropic Console, SSO, or setup token", "https://code.claude.com/docs/en/installation"),
	loginMenuPlan("codex", "codex-login", []string{"--use-default-credential-store"}, "Log in to Codex", []string{"codex", "login"}, "Choose ChatGPT, device code, API key, or access token", "https://github.com/openai/codex"),
	agyLoginPlan(),
}

// guidedStep is one reviewed move through a native CLI's login screens: once
// readyText is on screen, the step types its command (a fixed slash command,
// then Enter) and presses its keys in order. Keys are limited to the auth
// terminal's reviewed actions ("previous", "next", "select") and commands to
// plain slash commands written in the plan, so no free-form or UI-supplied
// input ever reaches the CLI. An optional step is skipped when the next
// step's screen shows without it. After a restart step the CLI is closed and
// started afresh once a fresh auth check no longer finds the old sign-in.
type guidedStep struct {
	readyText string
	command   string
	keys      []string
	optional  bool
	restart   bool
}

// loginURLRule allows a sign-in link the CLI prints in its hidden terminal to
// be shown in the panel: https on exactly this host, under this path prefix,
// carrying every required query parameter. The required parameters keep a
// link cut short by a missed line wrap out of the panel.
type loginURLRule struct {
	host          string
	pathPrefix    string
	requiredQuery []string
}

// agyLoginPlan drives Agy's own login menu from the background UI. Agy has no
// login subcommand: a signed-out `agy` shows "Select login method" (Google
// OAuth, or a Google Cloud project, which then asks for its Google Cloud
// sign-in method), opens the browser itself and prints the link. The menu is
// arrow-key only, and Agy stays open in its chat view after signing in, so the
// sign-in finishes when Agy's auth probe passes rather than when it exits.
// Only macOS and Windows have a sign-in probe (Agy's Keychain or Credential
// Manager entry); elsewhere Agy keeps the plain native sign-in, which finishes
// when the user leaves Agy.
func agyLoginPlan() Plan {
	p := plan("agy", ActionLogin, "Log in to Agy", []string{"agy"}, "Choose Google account or Google Cloud project", "https://github.com/google-antigravity/antigravity-cli")
	p.guidedMethods = map[string][]guidedStep{
		// Agy 1.5+ heads its menu with "Continue with Google Cloud" (which
		// leads to a billing model choice) and moves Google OAuth under
		// "Other sign-in options". Open that submenu when it is offered; an
		// older Agy lists Google OAuth first, so the optional step is skipped.
		agyGoogleMethod: {
			{readyText: agyOtherSignIn, keys: []string{"next", "select"}, optional: true},
			{readyText: agyGoogleOAuth, keys: []string{"select"}},
		},
		agyCloudMethod: {
			{readyText: "Select login method", keys: []string{"next", "select"}},
			{readyText: "Continue with Google Cloud", keys: []string{"select"}},
		},
	}
	p.signInKeepsRunning = true
	// Agy prints state last, so a link missing it was cut short.
	p.loginURLRules = []loginURLRule{{host: "accounts.google.com", pathPrefix: "/o/oauth2/", requiredQuery: []string{"client_id", "redirect_uri", "response_type", "state"}}}
	p.guidedPlatforms = []string{"darwin", "windows"}
	// Signed in, Agy skips its login menu: it signs in silently, asks whether
	// to trust the (fresh, empty) working folder, then opens its chat. It has
	// /logout but no /login, and after /logout it flashes its login menu and
	// returns to the chat signed out. So a login over an existing sign-in
	// replaces it: trust the folder, sign out, start a fresh agy (which shows
	// the menu and waits), then walk the menu as usual.
	p.signedInScreens = []string{agyTrustPrompt, agyChatPrompt}
	// Google's callback page shows an authorization code to paste back into
	// Agy, which waits for it under the sign-in link.
	p.codePrompt = "paste the authorization code below"
	p.codeRejected = "Got an error:"
	// Agy 1.4.11+ asks for a billing model (Gemini subscription or Pay As
	// You Go) after a Google Cloud sign-in. AO does not choose who pays, so
	// the login ends there rather than waiting on a menu nobody can see.
	p.unsupportedScreens = []string{agyBillingPrompt}
	p.signOutSteps = []guidedStep{
		{readyText: agyTrustPrompt, keys: []string{"select"}, optional: true},
		{readyText: agyChatPrompt, command: "/logout", restart: true},
	}
	// An Antigravity account is an agy folder: its guided sign-in runs there,
	// with the folder the account catalog names (see AccountLoginMethod).
	p.accountFolders = true
	return p
}

const (
	agyTrustPrompt   = "Do you trust the contents of this project?"
	agyChatPrompt    = "? for shortcuts"
	agyBillingPrompt = "Select billing model:"
	agyOtherSignIn   = "Other sign-in options"
	agyGoogleOAuth   = "Google OAuth"
	agyGoogleMethod  = "browser"
	agyCloudMethod   = "cloud_project"
)

func loginMenuPlan(agentID, launcher string, launcherArgs []string, title string, command []string, guidance, docs string) Plan {
	p := plan(agentID, ActionLogin, title, command, guidance, docs)
	p.launcher = launcher
	p.launcherArgs = launcherArgs
	return p
}

var planByAgentID = func() map[string]Plan {
	out := make(map[string]Plan, len(plans))
	for _, plan := range plans {
		out[plan.AgentID] = plan
	}
	return out
}()

func plan(agentID string, action Action, title string, command []string, guidance, docs string) Plan {
	logout := logoutCommand(agentID)
	return Plan{
		LogoutCommand:    strings.Join(logout, " "),
		logoutCommand:    logout,
		AgentID:          agentID,
		Action:           action,
		LaunchMode:       LaunchTerminal,
		DisplayCommand:   strings.Join(command, " "),
		Guidance:         guidance,
		DocumentationURL: docs,
		command:          command,
		title:            title,
	}
}

// nativeLogoutCommand completes a logout argv whose account scope lives in the
// harness's own state when the logout runs.
func nativeLogoutCommand(_ string, command []string) []string {
	return command
}

// Only documented CLI subcommands belong here. An absent entry explicitly
// means unsupported; do not infer logout from login or delete credential files.
func logoutCommand(agentID string) []string {
	switch agentID {
	case "claude-code":
		return []string{"claude", "auth", "logout"}
	case "codex":
		return []string{"codex", "logout"}
	default:
		return nil
	}
}
