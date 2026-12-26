import { GitBranch } from "@/components/app-icons";
import { branchTextOf, fileCountTextOf, folderNameOf, placeSummary, type HarnessPlace } from "../lib/harness-workplace";

/** One quiet line that says where a task works: folder, checked-out branch, and the number of uncommitted files. */
export function HarnessPlaceLabel({ place, testId }: { place: HarnessPlace; testId: string }) {
	const fileCountText = fileCountTextOf(place);
	return (
		<p
			className="flex min-w-0 items-center gap-1 text-[10.5px] text-muted-foreground"
			data-testid={testId}
			title={placeSummary(place)}
		>
			<GitBranch className="size-3 shrink-0" aria-hidden="true" />
			<span className="min-w-0 truncate font-mono">{place.folder}</span>
			<span aria-hidden="true">·</span>
			<span className="max-w-[50%] shrink-0 truncate font-mono text-foreground">{branchTextOf(place)}</span>
			{fileCountText ? (
				<>
					<span aria-hidden="true">·</span>
					<span className="shrink-0 tabular-nums">{fileCountText}</span>
				</>
			) : null}
		</p>
	);
}

/** The same facts in the branch line of a board card, which has its own branch icon and little room. */
export function HarnessCardPlaceLabel({ place }: { place: HarnessPlace }) {
	const parts = [branchTextOf(place), folderNameOf(place.folder), fileCountTextOf(place)].filter(Boolean);
	return (
		<span className="min-w-0 truncate text-muted-foreground" data-testid="board-card-place" title={placeSummary(place)}>
			{parts.join(" · ")}
		</span>
	);
}
