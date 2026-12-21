import { useMemo, useState } from "react";
import {
	STUDIO_GUILD_CATALOG,
	studioGuildInfo,
	useHarnessExperienceMemories,
	useSeedHarnessExperienceMemories,
	type HarnessExperienceMemory,
} from "../../lib/harness-grant-api";
import { Button } from "../ui/button";
import { CloseButton } from "../ui/close-button";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "../ui/sheet";
import { SettingsOptionMenu, type SettingsOption } from "./SettingsOptionMenu";

function memoryStatusBadgeClass(status: string): string {
	if (status.toUpperCase() === "PROMOTED") {
		return "border-emerald-600/45 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400/45 dark:text-emerald-200";
	}
	return "border-amber-600/45 bg-amber-500/15 text-amber-950 dark:border-amber-400/45 dark:text-amber-200";
}

export function HarnessExperienceMemoryDrawer({
	projectId,
	projectName,
	open,
	onOpenChange,
}: {
	projectId: string;
	projectName: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [guildFilter, setGuildFilter] = useState<string>("ALL");
	const [seededNotice, setSeededNotice] = useState(false);
	const memoriesQuery = useHarnessExperienceMemories({
		projectId,
		guildId: guildFilter === "ALL" ? undefined : guildFilter,
		enabled: open && Boolean(projectId),
	});
	const seedMemories = useSeedHarnessExperienceMemories(projectId);

	const guildFilterOptions = useMemo<SettingsOption<string>[]>(
		() => [
			{ value: "ALL", label: "Tất cả phòng ban (01–12)" },
			...STUDIO_GUILD_CATALOG.map((guild) => ({
				value: guild.id,
				label: `${guild.code} · ${guild.label}`,
			})),
		],
		[],
	);

	const filteredMemories = useMemo<HarnessExperienceMemory[]>(() => {
		const list = memoriesQuery.data ?? [];
		if (guildFilter === "ALL") return list;
		return list.filter((item) => item.guildId === guildFilter);
	}, [guildFilter, memoriesQuery.data]);
	const memoriesLoadError =
		memoriesQuery.error instanceof Error ? memoriesQuery.error.message : null;

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent
				side="right"
				showCloseButton={false}
				className="w-full max-w-lg gap-0 p-0 sm:max-w-lg"
				data-testid="studio-experience-drawer"
			>
				<SheetHeader className="flex flex-row items-start justify-between gap-3 border-b border-border px-4 py-3">
					<div className="min-w-0 flex-1">
						<SheetTitle className="text-sm font-semibold text-foreground">
							Sổ tay Kinh nghiệm (Experience Memory)
						</SheetTitle>
						<SheetDescription className="text-xs text-muted-foreground">
							Dự án: {projectName || projectId} · Bài học chưng cất từ QA &amp; Black-Box Red-Team.
						</SheetDescription>
					</div>
					<SheetClose asChild>
						<CloseButton aria-label="Đóng Sổ tay Kinh nghiệm" size="icon-sm" />
					</SheetClose>
				</SheetHeader>

				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
					<span className="text-xs font-medium text-muted-foreground">Phòng ban (Guild)</span>
					<div className="flex flex-wrap items-center gap-1.5">
						<SettingsOptionMenu
							aria-label="Lọc theo phòng ban"
							value={guildFilter}
							options={guildFilterOptions}
							onChange={setGuildFilter}
						/>
						<Button
							type="button"
							size="xs"
							variant="secondary"
							data-testid="studio-experience-seed-btn"
							disabled={seedMemories.isPending || !projectId}
							onClick={() => {
								setSeededNotice(false);
								seedMemories.mutate(projectId, {
									onSuccess: () => setSeededNotice(true),
								});
							}}
						>
							<span>{seedMemories.isPending ? "Đang nạp…" : "Nạp 9 bài học gốc"}</span>
						</Button>
					</div>
				</div>

				{seedMemories.error instanceof Error ? (
					<div
						className="border-b border-border bg-rose-500/10 px-4 py-2 text-xs text-rose-950 dark:text-rose-200"
						role="alert"
					>
						{seedMemories.error.message}
					</div>
				) : seededNotice ? (
					<div
						className="border-b border-border bg-emerald-500/10 px-4 py-2 text-xs text-emerald-950 dark:text-emerald-200"
						data-testid="studio-experience-seed-success"
						role="status"
					>
						Đã nạp bài học kinh nghiệm gốc của Studio.
					</div>
				) : null}

				<div
					className="flex-1 space-y-2.5 overflow-y-auto p-4"
					data-testid="studio-experience-list"
				>
					{memoriesQuery.isLoading ? (
						<p className="text-xs text-muted-foreground">Đang tải sổ tay kinh nghiệm…</p>
					) : memoriesLoadError ? (
						<p
							className="text-xs text-destructive"
							data-testid="studio-experience-error"
							role="alert"
						>
							Không thể tải sổ tay kinh nghiệm: {memoriesLoadError}
						</p>
					) : filteredMemories.length === 0 ? (
						<p className="text-xs text-muted-foreground" data-testid="studio-experience-empty">
							Chưa có bài học kinh nghiệm nào cho bộ lọc hiện tại.
						</p>
					) : (
						filteredMemories.map((memory) => {
							const guildInfo = studioGuildInfo(memory.guildId);
							return (
								<article
									key={memory.id}
									className="space-y-1.5 rounded-md border border-border bg-surface p-3 text-xs"
									data-testid={`experience-memory-card-${memory.id}`}
								>
									<div className="flex flex-wrap items-center justify-between gap-1.5">
										<span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-foreground">
											{guildInfo ? `${guildInfo.code} · ${guildInfo.id}` : memory.guildId}
										</span>
										<div className="flex items-center gap-1.5">
											<span
												className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground tabular-nums"
												data-testid={`experience-hit-count-${memory.id}`}
											>
												Hit ×{memory.hitCount}
											</span>
											<span
												className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${memoryStatusBadgeClass(memory.status)}`}
												data-testid={`experience-status-${memory.id}`}
											>
												{memory.status}
											</span>
										</div>
									</div>
									<div>
										<span className="font-medium text-muted-foreground">Triệu chứng: </span>
										<span className="text-foreground">{memory.symptom}</span>
									</div>
									{memory.rootCause ? (
										<div>
											<span className="font-medium text-muted-foreground">Nguyên nhân gốc: </span>
											<span className="text-foreground">{memory.rootCause}</span>
										</div>
									) : null}
									<div>
										<span className="font-medium text-muted-foreground">Quy tắc phòng vệ: </span>
										<span className="text-foreground">{memory.guardrailRule}</span>
									</div>
									{memory.promotedGateCmd ? (
										<div className="rounded bg-background/80 px-2 py-1 font-mono text-[11px] text-foreground">
											Gate: {memory.promotedGateCmd}
										</div>
									) : null}
								</article>
							);
						})
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
}
