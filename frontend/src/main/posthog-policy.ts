/** Product analytics export to PostHog is permanently disabled in this build. */
export function desktopPostHogEnabled(
	_env: Record<string, string | undefined>,
	_isPackaged: boolean,
	_projectKey: string,
	_exists: (file: string) => boolean,
): boolean {
	return false;
}
