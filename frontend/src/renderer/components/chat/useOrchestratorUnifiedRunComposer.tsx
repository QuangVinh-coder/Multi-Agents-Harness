import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useHarnessUnifiedRunController } from "../../hooks/useHarnessUnifiedRunController";
import type { HarnessUnifiedRunMode } from "../../lib/harness-grant-api";
import type { ChatComposerSubmitOverride } from "./ChatComposer";
import { OrchestratorUnifiedRunBar, type OrchestratorComposerMode } from "./OrchestratorUnifiedRunBar";
import {
	OrchestratorUnifiedRunStatusStrip,
	OrchestratorUnifiedRunTraceSheet,
} from "./OrchestratorUnifiedRunStatusStrip";

const ATTACHMENTS_IGNORED_NOTICE =
	"Tệp đính kèm / trích dẫn / /btw chỉ gửi trong chế độ Chat (giữ nguyên draft khi chuyển lại Chat).";
const ACTIVE_RUN_PLACEHOLDER =
	"Đang có lượt Unified Run hoạt động — bấm nút Dừng ngay tại đây để dừng, hoặc theo dõi ở thanh trạng thái phía trên";

export interface OrchestratorUnifiedRunComposerResult {
	modeBar?: ReactNode;
	statusStrip?: ReactNode;
	submitOverride?: ChatComposerSubmitOverride;
	traceSheet?: ReactNode;
}

export function useOrchestratorUnifiedRunComposer({
	projectId,
	sessionId,
	onOrchestratorRestarted,
}: {
	projectId?: string;
	sessionId: string;
	onOrchestratorRestarted?: (newSessionId: string) => void;
}): OrchestratorUnifiedRunComposerResult {
	const enabled = Boolean(projectId);
	const [mode, setMode] = useState<OrchestratorComposerMode>("chat");
	const [fullStudioRunMode, setFullStudioRunMode] = useState<HarnessUnifiedRunMode>("step");
	const [configOpen, setConfigOpen] = useState(false);
	const [traceOpen, setTraceOpen] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);

	const controller = useHarnessUnifiedRunController({
		projectId,
		enabled,
		rootSessionId: sessionId,
	});
	const resetStartErrorRef = useRef(controller.resetStartError);
	resetStartErrorRef.current = controller.resetStartError;

	useEffect(() => {
		setMode("chat");
		setFullStudioRunMode("step");
		setConfigOpen(false);
		setTraceOpen(false);
		setSubmitError(null);
		resetStartErrorRef.current();
	}, [projectId, sessionId]);

	const handleModeChange = useCallback((next: OrchestratorComposerMode) => {
		setMode(next);
		setSubmitError(null);
		resetStartErrorRef.current();
		if (next === "chat") setConfigOpen(false);
	}, []);

	const handleFullStudioRunModeChange = useCallback((next: HarnessUnifiedRunMode) => {
		setFullStudioRunMode(next);
		setSubmitError(null);
		resetStartErrorRef.current();
	}, []);

	const openTrace = useCallback(() => setTraceOpen(true), []);

	const startRun = controller.startRun;
	const isActive = controller.isActive;
	const isPending = controller.start.isPending;
	const effectiveError = submitError ?? controller.startError;
	const stopMutate = controller.stop.mutate;
	const activeBatchId = isActive ? controller.latestRun?.batchId : undefined;
	const isStopping = controller.isStopping;

	const submitOverride = useMemo<ChatComposerSubmitOverride | undefined>(() => {
		if (!enabled || mode === "chat") return undefined;
		// While a Unified Run is active, the composer's own Play button morphs into Stop.
		const stopOverride: Partial<ChatComposerSubmitOverride> = activeBatchId
			? {
					onStop: () => stopMutate(activeBatchId),
					stopping: isStopping,
					stopLabel: "Dừng Unified Run",
					stoppingLabel: "Đang dừng Unified Run…",
				}
			: {};

		if (mode === "quick") {
			return {
				...stopOverride,
				mode: "quick",
				allowEmpty: true,
				disabled: isActive,
				pending: isPending,
				placeholder: isActive
					? ACTIVE_RUN_PLACEHOLDER
					: "Nhấn Enter hoặc bấm chạy để khởi chạy Quick (Pha 3) cho các task đã Grant…",
				submitLabel: "Chạy Quick (Pha 3)",
				pendingLabel: "Đang khởi chạy Quick…",
				error: effectiveError,
				attachmentsIgnoredNotice: ATTACHMENTS_IGNORED_NOTICE,
				onSubmit: async () => {
					setSubmitError(null);
					try {
						await startRun({
							preset: "quick",
							runMode: "step",
							includeOvernightGuardrails: false,
						});
						setConfigOpen(false);
						return { clearDraft: false };
					} catch (error) {
						setSubmitError(error instanceof Error ? error.message : String(error));
						throw error;
					}
				},
			};
		}

		if (mode === "standard") {
			return {
				...stopOverride,
				mode: "standard",
				allowEmpty: true,
				disabled: isActive,
				pending: isPending,
				placeholder: isActive
					? ACTIVE_RUN_PLACEHOLDER
					: "Nhập mục tiêu (Brief) để chạy Standard (Pha 1–4), hoặc để trống nếu dự án đã có batch/DAG sẵn…",
				submitLabel: "Chạy Standard (Pha 1–4)",
				pendingLabel: "Đang khởi chạy Standard…",
				error: effectiveError,
				attachmentsIgnoredNotice: ATTACHMENTS_IGNORED_NOTICE,
				onSubmit: async (text) => {
					setSubmitError(null);
					try {
						await startRun({
							preset: "standard",
							runMode: "unattended",
							brief: text,
							includeOvernightGuardrails: false,
						});
						setConfigOpen(false);
						return { clearDraft: true };
					} catch (error) {
						setSubmitError(error instanceof Error ? error.message : String(error));
						throw error;
					}
				},
			};
		}

		const isOvernight = fullStudioRunMode === "unattended";
		return {
			...stopOverride,
			mode: "full-studio",
			allowEmpty: true,
			disabled: isActive,
			pending: isPending,
			placeholder: isActive
				? ACTIVE_RUN_PLACEHOLDER
				: isOvernight
					? "Nhập mục tiêu (Brief) để chạy Full Studio Overnight (Pha 1–6 tự chạy kèm trần an toàn)…"
					: "Nhập mục tiêu (Brief) để chạy Full Studio Step (Pha 1–6 dừng duyệt từng pha)…",
			submitLabel: isOvernight
				? "Chạy Full Studio Overnight (Pha 1–6)"
				: "Chạy Full Studio Step (Pha 1–6)",
			pendingLabel: "Đang khởi chạy Full Studio…",
			error: effectiveError,
			attachmentsIgnoredNotice: ATTACHMENTS_IGNORED_NOTICE,
			onSubmit: async (text) => {
				setSubmitError(null);
				try {
					await startRun({
						preset: "full-studio",
						runMode: fullStudioRunMode,
						brief: text,
						includeOvernightGuardrails: isOvernight,
					});
					setConfigOpen(false);
					return { clearDraft: true };
				} catch (error) {
					setSubmitError(error instanceof Error ? error.message : String(error));
					throw error;
				}
			},
		};
	}, [activeBatchId, effectiveError, enabled, fullStudioRunMode, isActive, isPending, isStopping, mode, startRun, stopMutate]);

	if (!enabled) {
		return {};
	}

	return {
		modeBar: (
			<OrchestratorUnifiedRunBar
				mode={mode}
				onModeChange={handleModeChange}
				fullStudioRunMode={fullStudioRunMode}
				onFullStudioRunModeChange={handleFullStudioRunModeChange}
				configOpen={configOpen}
				onConfigOpenChange={setConfigOpen}
				controller={controller}
				onOrchestratorRestarted={onOrchestratorRestarted}
			/>
		),
		statusStrip: (
			<OrchestratorUnifiedRunStatusStrip
				mode={mode}
				controller={controller}
				onOpenTrace={openTrace}
			/>
		),
		submitOverride,
		traceSheet: (
			<OrchestratorUnifiedRunTraceSheet
				open={traceOpen}
				onOpenChange={setTraceOpen}
				controller={controller}
			/>
		),
	};
}
