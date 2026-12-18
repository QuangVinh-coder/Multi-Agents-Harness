const RELEASE_ATTRIBUTION_PATTERN =
	/\s+by\s+@[A-Za-z0-9-]+(?:\[bot\])?\s+in\s+(\[#\d+\]\(https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+\))\s*$/;
// The Markdown body writes the footer as a bare URL; notes converted from the
// HTML feed carry it as a "[v1...v2](url)" link.
const FULL_CHANGELOG_PATTERN =
	/^\*\*Full Changelog\*\*:\s+(?:\[[^\]]*\]\()?https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:compare|commits)\/\S+\s*$/i;
const RELEASE_LINK_PATTERN =
	/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:pull\/\d+|commit\/[0-9a-f]{7,40}|compare\/v\d+\.\d+\.\d+(?:-nightly\.\d{12})?\.\.\.v\d+\.\d+\.\d+(?:-nightly\.\d{12})?)$/i;

export function releaseNoteUrl(url: string): string {
	return RELEASE_LINK_PATTERN.test(url) ? url : "";
}

export function prepareDesktopReleaseNotes(notes: string): string {
	const lines = notes.split(/\r?\n/).flatMap((line) => {
		if (FULL_CHANGELOG_PATTERN.test(line.trim())) {
			return [];
		}
		return line.replace(RELEASE_ATTRIBUTION_PATTERN, " $1").trimEnd();
	});

	return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
