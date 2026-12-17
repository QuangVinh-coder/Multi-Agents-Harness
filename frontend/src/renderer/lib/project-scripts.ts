/**
 * Local project Setup/Cleanup script helpers and GitHub repository URL parsing.
 */

export type ScriptStepDraft = { command: string; folder: string; timeout?: string };

export const DEFAULT_SETUP_STEP_TIMEOUT_MINUTES = 30;
export const MIN_SCRIPT_STEP_TIMEOUT_MINUTES = 1;
export const MAX_SCRIPT_STEP_TIMEOUT_MINUTES = 120;

const timedScriptCommandPattern = /^# ao-timeout: ([0-9]{1,4})m\r?\n/;

/**
 * The stored step with its own time limit; one without (undefined) is the
 * command as is and runs with its kind's default.
 */
export function timedScriptCommand(minutes: number | undefined, command: string): string {
	if (minutes === undefined || minutes <= 0) return command;
	return `# ao-timeout: ${minutes}m\n${command}`;
}

/** Splits a stored step into its time limit in minutes (undefined when it sets none) and the rest. */
export function parseTimedScriptCommand(stored: string): { minutes?: number; command: string } {
	const match = timedScriptCommandPattern.exec(stored);
	if (!match) return { command: stored };
	return { minutes: Number(match[1]), command: stored.slice(match[0].length) };
}

/**
 * A typed time limit as whole minutes: undefined for "" (the default), null
 * when it is not a whole number from MIN to MAX.
 */
export function scriptStepTimeoutMinutes(text: string | undefined): number | undefined | null {
	const value = (text ?? "").trim();
	if (value === "") return undefined;
	if (!/^[0-9]+$/.test(value)) return null;
	const minutes = Number(value);
	return minutes >= MIN_SCRIPT_STEP_TIMEOUT_MINUTES && minutes <= MAX_SCRIPT_STEP_TIMEOUT_MINUTES ? minutes : null;
}

function timeoutText(minutes: number | undefined): Pick<ScriptStepDraft, "timeout"> {
	return minutes === undefined ? {} : { timeout: String(minutes) };
}

/** A stored local step as the editor holds it. */
export function parseLocalScriptStep(stored: string): ScriptStepDraft {
	const { minutes, command } = parseTimedScriptCommand(stored);
	return { command, folder: "", ...timeoutText(minutes) };
}

/** The stored form of a local step: its command with the time limit typed for it. */
export function serializeLocalScriptStep(step: ScriptStepDraft): string {
	return timedScriptCommand(scriptStepTimeoutMinutes(step.timeout) ?? undefined, step.command);
}

/** owner/name of a GitHub repository URL, or undefined when it is not one. */
export function gitHubFullName(repoUrl: string): string | undefined {
	try {
		const url = new URL(repoUrl.trim());
		if (url.protocol !== "https:" || !/^(www\.)?github\.com$/i.test(url.hostname)) return undefined;
		const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
		if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
		return `${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
	} catch {
		return undefined;
	}
}
