import { useId } from "react";
import { Activity, Lock, ShieldAlert } from "@/components/app-icons";
import {
	STUDIO_GUILD_CATALOG,
	type HarnessBatchTrace,
	type HarnessReviewSnapshot,
} from "../lib/harness-grant-api";
import { extractEscapeHatchDetails } from "../lib/harness-trace-format";
import { EscapeHatchBadge } from "./HarnessStudioSharedBadges";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";

export function HarnessProtectedWriteOverrideCheckbox({
	checked,
	onChange,
	disabled = false,
	autoApproveActive,
	testId = "harness-grant-protected-write-checkbox",
}: {
	checked: boolean;
	onChange: (checked: boolean) => void;
	disabled?: boolean;
	autoApproveActive: boolean;
	testId?: string;
}) {
	const checkboxId = useId();
	const effectiveChecked = autoApproveActive ? false : checked;
	const effectiveDisabled = disabled || autoApproveActive;

	return (
		<div
			className="space-y-1 rounded border border-amber-500/35 bg-amber-500/8 p-2 text-[11px]"
			data-testid="harness-grant-protected-write-box"
		>
			<div className="flex items-start gap-2">
				<Checkbox
					id={checkboxId}
					checked={effectiveChecked}
					disabled={effectiveDisabled}
					onCheckedChange={(next) => {
						if (autoApproveActive) return;
						onChange(next === true);
					}}
					data-testid={testId}
					className="mt-0.5"
				/>
				<label
					htmlFor={checkboxId}
					className={`font-medium leading-4 ${
						effectiveDisabled ? "text-muted-foreground" : "text-foreground"
					}`}
				>
					Cho phép sửa tệp kiểm định (allowProtectedVerificationWrite) · chỉ phiên này
				</label>
			</div>
			<p className="flex items-start gap-1 text-[10px] text-amber-950 dark:text-amber-200">
				<ShieldAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
				<span>
					Cảnh báo: chỉ Owner duyệt trực tiếp qua loopback. Các tệp{" "}
					<code className="font-mono">.agents/packs/**</code> và{" "}
					<code className="font-mono">.harness/policy/**</code> luôn bị khóa vĩnh viễn.
				</span>
			</p>
			{autoApproveActive ? (
				<p
					className="flex items-start gap-1 text-[10px] font-medium text-muted-foreground"
					data-testid="harness-grant-protected-write-auto-disabled"
				>
					<Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
					<span>
						Đang bật Zero-Touch / Auto-Approve: tùy chọn này tự động tắt và bị khóa để chống lách
						luật tự động.
					</span>
				</p>
			) : null}
		</div>
	);
}

export function HarnessEscapeHatchCard({
	review,
	traces,
	onOpenTrace,
}: {
	review?: HarnessReviewSnapshot | null;
	traces?: ReadonlyArray<HarnessBatchTrace>;
	onOpenTrace?: () => void;
}) {
	const details = extractEscapeHatchDetails(review, traces);
	const code = details?.code ?? "ENV_BLOCKED";
	const summary =
		details?.summary ||
		"Phiên đã chủ động dừng có bằng chứng và chờ Owner quyết định hoặc bổ sung điều kiện.";

	return (
		<div
			className="space-y-1.5 rounded border border-indigo-500/45 bg-indigo-500/10 p-2 text-[11px] text-indigo-950 dark:border-indigo-400/45 dark:text-indigo-100"
			data-testid="harness-blocked-with-evidence-card"
			role="status"
		>
			<div className="flex flex-wrap items-center justify-between gap-1.5">
				<EscapeHatchBadge code={code} testId="harness-escape-hatch-badge" />
				<span
					className="rounded border border-emerald-600/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-950 dark:border-emerald-400/35 dark:text-emerald-200"
					data-testid="harness-escape-zero-penalty"
				>
					0 phạt bộ đếm lỗi
				</span>
			</div>

			<p className="break-words font-medium text-foreground" data-testid="harness-escape-summary">
				{summary}
			</p>

			{details?.missingPrerequisite ? (
				<div className="text-foreground" data-testid="harness-escape-missing">
					<span className="font-medium text-muted-foreground">Điều kiện còn thiếu: </span>
					<span className="break-words">{details.missingPrerequisite}</span>
				</div>
			) : null}

			{details && details.attemptedSteps.length > 0 ? (
				<div className="space-y-0.5" data-testid="harness-escape-steps">
					<span className="text-[10px] font-medium text-muted-foreground">Các bước đã thử:</span>
					<ul className="list-disc space-y-0.5 pl-4 text-foreground">
						{details.attemptedSteps.map((step, idx) => (
							<li key={`step-${idx}`} className="break-words">
								{step}
							</li>
						))}
					</ul>
				</div>
			) : null}

			{details && details.evidencePaths.length > 0 ? (
				<div className="space-y-0.5" data-testid="harness-escape-evidence-paths">
					<span className="text-[10px] font-medium text-muted-foreground">Tệp bằng chứng:</span>
					<ul className="space-y-0.5 font-mono text-[10px] text-foreground">
						{details.evidencePaths.map((p) => (
							<li key={p} className="break-all">
								{p}
							</li>
						))}
					</ul>
				</div>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-indigo-500/20 pt-1.5">
				<span className="text-[10px] text-muted-foreground">
					Gỡ vướng điều kiện rồi bấm Replay trong Trace hoặc chạy lại Harness để tiếp tục.
				</span>
				{onOpenTrace ? (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						data-testid="harness-escape-open-trace-btn"
						onClick={onOpenTrace}
					>
						<Activity className="size-3" aria-hidden="true" />
						<span>Mở Trace / Replay</span>
					</Button>
				) : null}
			</div>
		</div>
	);
}

export function HarnessGrantEditForm({
	scope, onScopeChange, role, onRoleChange, phase, onPhaseChange, guildId, onGuildIdChange,
	model, onModelChange, ownerOlId, onOwnerOlIdChange, allowProtectedWrite, onAllowProtectedWriteChange,
	autoApproveActive, busy, roles, onCancel, onSave,
}: {
	scope: string; onScopeChange: (v: string) => void;
	role: string; onRoleChange: (v: string) => void;
	phase: string; onPhaseChange: (v: string) => void;
	guildId: string; onGuildIdChange: (v: string) => void;
	model: string; onModelChange: (v: string) => void;
	ownerOlId: string; onOwnerOlIdChange: (v: string) => void;
	allowProtectedWrite: boolean; onAllowProtectedWriteChange: (v: boolean) => void;
	autoApproveActive: boolean; busy: boolean; roles: readonly string[];
	onCancel: () => void; onSave: () => void;
}) {
	return (
		<div className="space-y-2 rounded-md border border-border bg-surface p-2.5 text-xs">
			<div>
				<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-scope">Phạm vi (Scope)</label>
				<Input
					id="harness-grant-scope"
					onChange={(e) => onScopeChange(e.target.value)}
					placeholder="vd: backend/internal/httpd/controllers/harness_grants.go"
					value={scope}
				/>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<div>
					<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-role">Vai (Role)</label>
					<select
						className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
						id="harness-grant-role"
						onChange={(e) => onRoleChange(e.target.value)}
						value={role}
					>
						{roles.map((item) => <option key={item} value={item}>{item}</option>)}
					</select>
				</div>
				<div>
					<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-phase">Pha</label>
					<select
						className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
						id="harness-grant-phase"
						onChange={(e) => onPhaseChange(e.target.value)}
						value={phase}
					>
						<option value="PHASE_2">PHASE_2</option>
						<option value="PHASE_1">PHASE_1</option>
					</select>
				</div>
			</div>
			<div>
				<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-guild">Phòng ban Studio (Guild)</label>
				<select
					className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
					id="harness-grant-guild"
					onChange={(e) => onGuildIdChange(e.target.value)}
					value={guildId}
				>
					<option value="">Không gán phòng ban</option>
					{STUDIO_GUILD_CATALOG.map((g) => (
						<option key={g.id} value={g.id}>{g.code} · {g.label} ({g.id})</option>
					))}
				</select>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<div>
					<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-model">Model</label>
					<Input id="harness-grant-model" onChange={(e) => onModelChange(e.target.value)} placeholder="vd: gpt-5.4" value={model} />
				</div>
				<div>
					<label className="mb-1 block text-muted-foreground" htmlFor="harness-grant-ol">Mã OL</label>
					<Input id="harness-grant-ol" onChange={(e) => onOwnerOlIdChange(e.target.value)} placeholder="OL-2026-12-08-C09" value={ownerOlId} />
				</div>
			</div>
			<HarnessProtectedWriteOverrideCheckbox
				checked={allowProtectedWrite}
				onChange={onAllowProtectedWriteChange}
				disabled={busy}
				autoApproveActive={autoApproveActive}
			/>
			<div className="flex items-center justify-end gap-2 pt-1">
				<Button disabled={busy} onClick={onCancel} size="sm" type="button" variant="quiet">Hủy</Button>
				<Button data-testid="harness-grant-save-btn" disabled={busy} onClick={onSave} size="sm" type="button" variant="primary">Lưu Grant</Button>
			</div>
		</div>
	);
}

export function HarnessGrantViewTabs({
	activeTab,
	onTabChange,
	batchId,
}: {
	activeTab: "overview" | "trace";
	onTabChange: (tab: "overview" | "trace") => void;
	batchId?: string;
}) {
	if (!batchId) return null;
	return (
		<div
			className="mb-2 flex items-center gap-1 border-b border-border pb-1.5"
			role="tablist"
			aria-label="Chế độ xem Harness Inspector"
		>
			<Button
				type="button"
				role="tab"
				size="xs"
				variant="ghost"
				aria-selected={activeTab === "overview"}
				data-active={activeTab === "overview" ? "true" : undefined}
				data-testid="harness-grant-tab-overview"
				onClick={() => onTabChange("overview")}
			>
				Tổng quan
			</Button>
			<Button
				type="button"
				role="tab"
				size="xs"
				variant="ghost"
				aria-selected={activeTab === "trace"}
				data-active={activeTab === "trace" ? "true" : undefined}
				data-testid="harness-grant-tab-trace"
				onClick={() => onTabChange("trace")}
			>
				<Activity className="size-3" aria-hidden="true" />
				<span>Trace</span>
			</Button>
		</div>
	);
}
