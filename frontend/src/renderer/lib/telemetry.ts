import { setAnalyticsOptedOut } from "./analytics-opt-out";
import { ARTIFACT_SESSION_SCOPES } from "./artifact-telemetry";
import { sanitizeSensitiveString } from "../../shared/telemetry-text";
import { ONBOARDING_EVENTS, sanitizeOnboardingProperties } from "./onboarding-telemetry-schema";
import { ORCHESTRATOR_SPAWN_SOURCES } from "./orchestrator-spawn-sources";
import { onboardingVariant } from "./onboarding-experiment";
import { APP_HIGHLIGHT_TARGETS } from "../../shared/app-highlight";
import { IMPORTABLE_AGENTS } from "./session-import-agents";
import { TOPBAR_ACTIONS, TOPBAR_VIEWS } from "./topbar-actions";
import { isUiUsageEvent, sanitizeUiUsageProperties } from "./ui-usage-registry";
import { EDITOR_IDS } from "../../shared/editor-handoff";
import type { TelemetryInstallContext } from "../../shared/telemetry";
import { captureExceptionToSentry } from "./sentry";
import { reserveException } from "./reported-errors";
import { installRendererErrorHandlers } from "../../shared/renderer-error-handlers";
import { PERFORMANCE_EVENTS, sanitizePerformanceProperties } from "./performance-telemetry-properties";
import { DAEMON_EXIT_REASONS } from "../../shared/daemon-exit-reason";
import { sanitizeExitFeedbackProperties } from "../../shared/exit-feedback";

export { sanitizeExitFeedbackProperties };

const TELEMETRY_SCHEMA_VERSION = 3;
const ACTIVE_STORAGE_KEY = "ao.telemetry.activeSlotsByDate";
const ROUTE_VIEW_STORAGE_KEY = "ao.telemetry.routeViewsByDate";
const UPDATE_FAILURE_STORAGE_KEY = "ao.telemetry.updateFailures.v1";
const POSTHOG_EVENT_NAME_ALIASES: Record<string, string> = {
	"ao.renderer.session_management_summary": "ao.v2.renderer.session_management_summary",
};

export const LEGACY_EVENT_NAMES: Record<string, string[]> = {
	"ao.app.active": ["ao.v2.app.active"],
	"ao.app.loaded": ["ao.renderer.loaded", "ao.v2.renderer.loaded"],
	"ao.routes.viewed": ["ao.renderer.route_viewed", "ao.v2.renderer.route_viewed"],
	"ao.requests.failed": ["ao.renderer.api_error", "ao.v2.renderer.api_error"],
	"ao.daemon.failed": ["ao.renderer.daemon_failure", "ao.v2.renderer.daemon_failure"],
	"ao.sessions.killed": ["ao.renderer.session_kill_succeeded"],
	"ao.sessions.kill_failed": ["ao.renderer.session_kill_failed"],
	"ao.orchestrators.spawned": ["ao.renderer.orchestrator_spawn_succeeded"],
	"ao.orchestrators.spawn_failed": ["ao.renderer.orchestrator_spawn_failed"],
	"ao.projects.added": ["ao.renderer.project_add_succeeded"],
	"ao.projects.add_failed": ["ao.renderer.project_add_failed"],
	"ao.projects.clone_failed": ["ao.renderer.project_clone_failed"],
	"ao.projects.removed": ["ao.renderer.project_removed"],
	"ao.tasks.created": ["ao.renderer.task_create_succeeded"],
	"ao.tasks.create_failed": ["ao.renderer.task_create_failed"],
	"ao.settings.saved": ["ao.renderer.settings_save_succeeded"],
	"ao.notifications.read": ["ao.renderer.notification_mark_read_succeeded"],
	"ao.notifications.opened": ["ao.renderer.notification_opened"],
	"ao.editor.opened": ["ao.renderer.open_in_editor_succeeded"],
	"ao.automations.create_opened": ["ao.renderer.automation_create_opened"],
	"ao.terminals.attach_failed": ["ao.renderer.terminal_attach_failed"],
	"ao.support.opened": ["ao.renderer.support_opened"],
	"ao.updates.failed": ["ao.renderer.update_failed"],
	"ao.usage.update_failures_daily": ["ao.renderer.update_failures_daily"],
	"ao.updates.downloaded": ["ao.renderer.update_downloaded"],
	"ao.mobile.connect_opened": ["ao.renderer.mobile_connect_opened"],
	"ao.mobile.bridge_toggled": ["ao.renderer.mobile_bridge_toggled"],
	"ao.artifacts.session_started": ["ao.renderer.artifact_create_succeeded"],
	"ao.artifacts.session_start_failed": ["ao.renderer.artifact_create_failed"],
};

let errorHandlersBound = false;
let telemetryContext: TelemetryProperties = {};
let installTimestampMs: number | undefined;
let installId = "";
let fallbackActiveDate = "";
let fallbackRouteViewDate = "";
let fallbackRouteViewSurfaces = new Set<string>();
let analyticsOptedOut = true;
let disabledEventMatchers: string[] = [];

const EVENTS_PER_NAME_PER_MINUTE = 5;
const EVENTS_PER_NAME_PER_DAY = 200;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const minuteWindows = new Map<string, { start: number; count: number }>();
const dayWindows = new Map<string, { start: number; count: number }>();

function reserveWindow(
	windows: Map<string, { start: number; count: number }>,
	name: string,
	now: number,
	size: number,
	limit: number,
): boolean {
	const window = windows.get(name);
	if (!window || now - window.start >= size) {
		windows.set(name, { start: now, count: 1 });
		return true;
	}
	if (window.count >= limit) return false;
	window.count += 1;
	return true;
}

export function reserveCapture(name: string, now = Date.now()): boolean {
	if (!reserveWindow(minuteWindows, name, now, MINUTE_MS, EVENTS_PER_NAME_PER_MINUTE)) return false;
	return reserveWindow(dayWindows, name, now, DAY_MS, EVENTS_PER_NAME_PER_DAY);
}

type PendingUpdateDay = { day: string; failure_count: number };

type UpdateFailureState = {
	streaks?: Record<string, number>;
	day?: string;
	dayCount?: number;
	pendingDays?: PendingUpdateDay[];
	pendingDay?: string;
	pendingCount?: number;
};

const PENDING_UPDATE_DAY_CAP = 14;

function utcDay(now: number): string {
	return new Date(now).toISOString().slice(0, 10);
}

function readUpdateFailureState(storage: DailyActiveStorage): UpdateFailureState {
	try {
		const parsed = JSON.parse(storage.getItem(UPDATE_FAILURE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
		if (parsed && typeof parsed.streaks === "object" && parsed.streaks !== null) return parsed as UpdateFailureState;
		const streaks: Record<string, number> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === "number" && Number.isFinite(value)) streaks[key] = value;
		}
		return { streaks };
	} catch {
		return { streaks: {} };
	}
}

function updateFailureKey(properties: TelemetryProperties): string {
	return [properties.phase, properties.error_category, properties.to_version ?? ""].join("|");
}

export function claimUpdateFailure(
	storage: DailyActiveStorage,
	properties: TelemetryProperties,
	now = Date.now(),
): { emit: boolean; extra: TelemetryProperties; streak?: boolean; daily?: TelemetryProperties; dailies?: TelemetryProperties[]; ackDaily: (day: string) => void; rollback: () => void } {
	const none = { emit: false, extra: {}, streak: false, ackDaily: () => undefined, rollback: () => undefined };
	const snapshot = storage.getItem(UPDATE_FAILURE_STORAGE_KEY);
	let restore = snapshot;
	const rollback = () => {
		if (restore === null) storage.removeItem?.(UPDATE_FAILURE_STORAGE_KEY);
		else storage.setItem(UPDATE_FAILURE_STORAGE_KEY, restore);
	};
	const ackDaily = (day: string) => {
		const state = restore === null ? {} : JSON.parse(restore) as UpdateFailureState;
		state.pendingDays = (state.pendingDays ?? []).filter((pending) => pending.day !== day);
		if (state.pendingDay === day) {
			delete state.pendingDay;
			delete state.pendingCount;
		}
		if (state.day === day) state.dayCount = 0;
		restore = JSON.stringify(state);
	};
	try {
		const state = readUpdateFailureState(storage);
		state.streaks ??= {};
		const day = utcDay(now);
		state.pendingDays ??= [];
		if (state.pendingDay && (state.pendingCount ?? 0) > 0) {
			state.pendingDays.push({ day: state.pendingDay, failure_count: state.pendingCount ?? 0 });
			delete state.pendingDay;
			delete state.pendingCount;
		}
		if (state.day && state.day !== day) {
			if ((state.dayCount ?? 0) > 0) {
				state.pendingDays.push({ day: state.day, failure_count: state.dayCount ?? 0 });
			}
			if (state.pendingDays.length > PENDING_UPDATE_DAY_CAP) {
				state.pendingDays = state.pendingDays.slice(-PENDING_UPDATE_DAY_CAP);
			}
			state.day = day;
			state.dayCount = 0;
		}
		if (!state.day) state.day = day;
		const key = updateFailureKey(properties);
		const streakOpen = state.streaks[key] !== undefined;
		state.dayCount = (state.dayCount ?? 0) + 1;
		if (!streakOpen) state.streaks[key] = now;
		const dailies = state.pendingDays.map((pending) => ({
			report: "daily" as const,
			day: pending.day,
			failure_count: pending.failure_count,
		}));
		const daily = dailies[0];
		if (dailies.length > 0) state.pendingDays = [];
		storage.setItem(UPDATE_FAILURE_STORAGE_KEY, JSON.stringify(state));
		if (streakOpen && dailies.length === 0) return none;
		return { emit: true, extra: {}, streak: !streakOpen, daily, dailies, ackDaily, rollback };
	} catch {
		return { emit: true, extra: {}, streak: true, ackDaily: () => undefined, rollback: () => undefined };
	}
}

export function clearUpdateFailures(storage: DailyActiveStorage, version: unknown): void {
	try {
		const state = readUpdateFailureState(storage);
		const suffix = `|${version ?? ""}`;
		for (const key of Object.keys(state.streaks ?? {})) {
			if (key.endsWith(suffix)) delete state.streaks?.[key];
		}
		storage.setItem(UPDATE_FAILURE_STORAGE_KEY, JSON.stringify(state));
	} catch {
		// A storage failure cannot affect the updater.
	}
}

export function clearCheckUpdateFailures(storage: DailyActiveStorage): void {
	try {
		const state = readUpdateFailureState(storage);
		for (const key of Object.keys(state.streaks ?? {})) {
			if (key.startsWith("check|")) delete state.streaks?.[key];
		}
		storage.setItem(UPDATE_FAILURE_STORAGE_KEY, JSON.stringify(state));
	} catch {
		// A storage failure cannot affect the updater.
	}
}

type TelemetryProperties = Record<string, unknown>;
type DailyActiveStorage = Pick<Storage, "getItem" | "setItem"> & { removeItem?: Storage["removeItem"] };
type DailyActiveEventTarget = {
	addEventListener: (type: string, listener: EventListener, options?: AddEventListenerOptions) => void;
	removeEventListener: (type: string, listener: EventListener, options?: EventListenerOptions) => void;
};

export type DailyActiveHeartbeatOptions = {
	storage?: DailyActiveStorage;
	now?: () => Date;
	capture: () => boolean | void | Promise<boolean | void>;
	window: DailyActiveEventTarget;
	document: DailyActiveEventTarget & Pick<Document, "visibilityState">;
};

export type ReleaseChannel = "stable" | "nightly" | "feature" | "unknown";

export function releaseChannelFrom(settings: { channel?: unknown; feature?: unknown } | null | undefined): ReleaseChannel {
	if (!settings) return "unknown";
	if (settings.feature != null) return "feature";
	if (settings.channel === "nightly") return "nightly";
	if (settings.channel === "latest") return "stable";
	return "unknown";
}

export type VersionChannel = "stable" | "nightly" | "rc" | "unknown";

export function versionChannelFrom(appVersion: string): VersionChannel {
	const v = appVersion.trim();
	if (!v || v === "unknown") return "unknown";
	return /-rc\./i.test(v) ? "rc" : /-nightly\./i.test(v) ? "nightly" : "stable";
}

export function buildTelemetryContext(
	appVersion: string,
	platform: string,
	channel: ReleaseChannel = "unknown",
	install?: TelemetryInstallContext,
	experimentCohort?: number,
): TelemetryProperties {
	const version = appVersion.trim() || "unknown";
	return {
		...(experimentCohort === undefined ? {} : { experiment_cohort: experimentCohort }),
		...(install
			? {
					arch: install.arch,
					...(install.osVersion ? { $os_version: install.osVersion } : {}),
					install_source: install.installSource,
					...(install.installedAt ? { installed_at: install.installedAt } : {}),
					is_ci: install.isCi,
					is_container: install.isContainer,
					...(install.machineIdHash ? { machine_id_hash: install.machineIdHash } : {}),
				}
			: {}),
		client: "desktop",
		app_version: version,
		ao_version: version,
		platform,
		release_channel: channel,
		version_channel: versionChannelFrom(version),
		build_mode: import.meta.env.DEV ? "dev" : "packaged",
		...(import.meta.env.VITE_AO_OFFICIAL_BUILD === "true" ? { official_build: true } : {}),
		telemetry_schema_version: TELEMETRY_SCHEMA_VERSION,
	};
}

export function setReleaseChannelContext(channel: ReleaseChannel): void {
	telemetryContext = { ...telemetryContext, release_channel: channel };
}

export function withOnboardingVariant(event: string, properties: TelemetryProperties): TelemetryProperties {
	if (!event.startsWith("ao.onboarding.") && event !== "ao.projects.added") return properties;
	const variant = onboardingVariant();
	return variant ? { ...properties, onboarding_variant: variant } : properties;
}

export function onboardingChatKillSwitchOff(): boolean {
	return false;
}

export function experimentCohort(): number | undefined {
	const cohort = telemetryContext.experiment_cohort;
	return typeof cohort === "number" ? cohort : undefined;
}

export function withTelemetryContext(properties: TelemetryProperties): TelemetryProperties {
	const currentAge = installTimestampMs === undefined ? undefined : Math.floor((Date.now() - installTimestampMs) / 86_400_000);
	return { ...telemetryContext, ...properties, ...(currentAge === undefined || currentAge < 0 ? {} : { days_since_install: currentAge }), $process_person_profile: false, install_id: installId };
}

export function isAnalyticsOptedOut(): boolean {
	return analyticsOptedOut;
}

export function stopPostHogForOptOut(_client?: unknown): void {}

export function resumePostHogAfterOptIn(_client?: unknown): void {}

export async function applyAnalyticsOptOut(optedOut: boolean): Promise<void> {
	analyticsOptedOut = optedOut;
	setAnalyticsOptedOut(optedOut);
	if (optedOut) {
		try {
			telemetryStorage()?.removeItem?.(UPDATE_FAILURE_STORAGE_KEY);
		} catch {
			// Storage is best-effort.
		}
	}
}

export function postHogEventName(event: string): string {
	return POSTHOG_EVENT_NAME_ALIASES[event] ?? event;
}

export function isDeniedEvent(event: string, denied: string[] = disabledEventMatchers): boolean {
	if (denied.length === 0) return false;
	const candidates = [event, postHogEventName(event), ...(LEGACY_EVENT_NAMES[event] ?? [])].map((name) => name.trim().toLowerCase());
	return denied.some((raw) => {
		const rule = raw.trim().toLowerCase();
		if (rule === "" || rule === "*") return false;
		if (rule.endsWith("*")) {
			const prefix = rule.slice(0, -1);
			return prefix !== "" && candidates.some((name) => name.startsWith(prefix));
		}
		return candidates.includes(rule);
	});
}

export function setDisabledEventsForTest(denied: string[]): void {
	disabledEventMatchers = denied;
}

export function reserveDailyActiveCapture(storage?: DailyActiveStorage, now = new Date()): boolean {
	const utcDate = now.toISOString().slice(0, 10);
	const reserveFallback = () => {
		if (fallbackActiveDate === utcDate) return false;
		fallbackActiveDate = utcDate;
		return true;
	};

	if (!storage) return reserveFallback();
	try {
		const raw = storage.getItem(ACTIVE_STORAGE_KEY);
		const parsed = raw ? (JSON.parse(raw) as { date?: unknown }) : {};
		if (parsed.date === utcDate) return false;
		storage.setItem(ACTIVE_STORAGE_KEY, JSON.stringify({ date: utcDate }));
		return true;
	} catch {
		return reserveFallback();
	}
}

function releaseDailyActiveCapture(storage?: DailyActiveStorage, now = new Date()): void {
	const utcDate = now.toISOString().slice(0, 10);
	if (fallbackActiveDate === utcDate) fallbackActiveDate = "";
	if (!storage) return;

	try {
		const raw = storage.getItem(ACTIVE_STORAGE_KEY);
		const parsed = raw ? (JSON.parse(raw) as { date?: unknown }) : {};
		if (parsed.date !== utcDate) return;
		storage.setItem(ACTIVE_STORAGE_KEY, JSON.stringify({ date: "" }));
	} catch {
		// The fallback reservation was already released above.
	}
}

export function reserveRouteViewCapture(
	storage: DailyActiveStorage | undefined,
	surface: string,
	now = new Date(),
): boolean {
	const normalizedSurface = surface.trim() || "unknown";
	const utcDate = now.toISOString().slice(0, 10);
	const reserveFallback = () => {
		if (fallbackRouteViewDate !== utcDate) {
			fallbackRouteViewDate = utcDate;
			fallbackRouteViewSurfaces = new Set<string>();
		}
		if (fallbackRouteViewSurfaces.has(normalizedSurface)) return false;
		fallbackRouteViewSurfaces.add(normalizedSurface);
		return true;
	};

	if (!storage) return reserveFallback();
	try {
		const raw = storage.getItem(ROUTE_VIEW_STORAGE_KEY);
		const parsed = raw ? (JSON.parse(raw) as { date?: unknown; surfaces?: unknown }) : {};
		const surfaces =
			parsed.date === utcDate && Array.isArray(parsed.surfaces)
				? parsed.surfaces.filter((value): value is string => typeof value === "string")
				: [];
		if (surfaces.includes(normalizedSurface)) return false;
		surfaces.push(normalizedSurface);
		storage.setItem(ROUTE_VIEW_STORAGE_KEY, JSON.stringify({ date: utcDate, surfaces }));
		return true;
	} catch {
		return reserveFallback();
	}
}

export function telemetryStorage(): DailyActiveStorage | undefined {
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

export function startDailyActiveHeartbeat({
	storage,
	now = () => new Date(),
	capture,
	window,
	document,
}: DailyActiveHeartbeatOptions): () => void {
	const maybeCapture = () => {
		const captureTime = now();
		if (!reserveDailyActiveCapture(storage, captureTime)) return;

		let result: boolean | void | Promise<boolean | void>;
		try {
			result = capture();
		} catch {
			releaseDailyActiveCapture(storage, captureTime);
			return;
		}
		void Promise.resolve(result).then(
			(captured) => {
				if (captured === false) releaseDailyActiveCapture(storage, captureTime);
			},
			() => releaseDailyActiveCapture(storage, captureTime),
		);
	};
	const onVisibilityChange = () => {
		if (document.visibilityState === "visible") {
			maybeCapture();
		}
	};
	const activityEvents = ["pointerdown", "keydown"] as const;
	const passiveOptions = { passive: true };

	maybeCapture();
	window.addEventListener("focus", maybeCapture);
	document.addEventListener("visibilitychange", onVisibilityChange);
	for (const event of activityEvents) {
		document.addEventListener(event, maybeCapture, passiveOptions);
	}

	return () => {
		window.removeEventListener("focus", maybeCapture);
		document.removeEventListener("visibilitychange", onVisibilityChange);
		for (const event of activityEvents) {
			document.removeEventListener(event, maybeCapture);
		}
	};
}

function routeSurface(pathname: string): string {
	if (pathname === "/") return "home";
	if (/^\/settings(?:\/|$)/.test(pathname)) return "global_settings";
	if (/^\/projects\/[^/]+\/sessions\/[^/]+$/.test(pathname)) return "session_detail";
	if (/^\/projects\/[^/]+(?:\/|$)/.test(pathname)) {
		if (/\/settings$/.test(pathname)) return "project_settings";
		return "project_board";
	}
	if (/^\/sessions\/[^/]+$/.test(pathname)) return "session_detail";
	if (/^\/automations(?:\/|$)/.test(pathname)) return "automations";
	if (/^\/artifacts(?:\/|$)/.test(pathname)) return "artifacts";
	return "other";
}

const AUTOMATION_SCHEDULE_PRESET_SET = new Set(["daily", "weekly", "custom"]);
const AUTOMATION_PROMPT_LENGTH_BUCKET_SET = new Set(["xs", "s", "m", "l", "xl"]);

export function automationPromptLengthBucket(prompt: string): string {
	const length = new TextEncoder().encode(prompt).length;
	if (length <= 80) return "xs";
	if (length <= 240) return "s";
	if (length <= 800) return "m";
	if (length <= 2000) return "l";
	return "xl";
}

async function sha256Hex(raw: string): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) return "redacted";
	const bytes = new TextEncoder().encode(raw);
	const digest = await subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashedTelemetryID(value: unknown): Promise<string | undefined> {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return sha256Hex(trimmed);
}

function sanitizePostHogValue(value: unknown): unknown {
	if (typeof value === "string") return sanitizeSensitiveString(value);
	if (Array.isArray(value)) return value.map((item) => sanitizePostHogValue(item));
	if (value instanceof Date) return value;
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, sanitizePostHogValue(nested)]));
	}
	return value;
}

export function sanitizePostHogEvent(event: Record<string, unknown>): Record<string, unknown> {
	return sanitizePostHogValue(event) as Record<string, unknown>;
}

export function sanitizeReplayRequestName(name: string): string {
	const withoutQuery = name.split("?")[0] ?? name;
	return sanitizeSensitiveString(withoutQuery);
}

async function sanitizeRendererContextProperties(properties?: TelemetryProperties): Promise<TelemetryProperties> {
	const safe: TelemetryProperties = {};
	if (typeof properties?.source === "string" && properties.source.trim() !== "") {
		safe.source = properties.source;
	}
	if (typeof properties?.operation === "string" && properties.operation.trim() !== "") {
		safe.operation = properties.operation;
	}
	if (typeof properties?.surface === "string" && properties.surface.trim() !== "") {
		safe.surface = properties.surface;
	}
	if (typeof properties?.unhandled === "boolean") {
		safe.unhandled = properties.unhandled;
	}
	const projectIDHash = await hashedTelemetryID(properties?.project_id);
	if (projectIDHash) {
		safe.project_id_hash = projectIDHash;
	}
	const sessionIDHash = await hashedTelemetryID(properties?.session_id);
	if (sessionIDHash) {
		safe.session_id_hash = sessionIDHash;
	}
	return safe;
}

function nonNegativeNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

const ORCHESTRATOR_SPAWN_SOURCE_SET = new Set<string>(ORCHESTRATOR_SPAWN_SOURCES);
const EDITOR_ID_SET = new Set<string>(EDITOR_IDS);
const OPEN_TARGET_KIND_SET = new Set(["editor", "file_manager", "terminal"]);
const TOPBAR_ACTION_SET = new Set<string>(TOPBAR_ACTIONS);
const SESSION_STATE_COUNT_KEYS = [
	...["working", "needs_input", "idle", "no_signal", "exited", "pr_open", "draft", "ci_failed", "review_pending", "changes_requested", "commented", "approved", "mergeable", "merged"].map((status) => `sessions_${status}`),
	"workers_live",
	"orchestrators_live",
	"oldest_needs_input_age_ms",
] as const;
const NOTIFICATION_TYPE_SET = new Set<string>(["needs_input", "ready_to_merge", "pr_merged", "pr_closed_unmerged", "review_completed", "review_changes_requested", "browser_approval"]);
const TOPBAR_VIEW_SET = new Set<string>(TOPBAR_VIEWS);
const SESSION_IMPORT_SURFACE_SET = new Set(["onboarding", "project_board"]);
const SESSION_IMPORT_SOURCE_SET = new Set(["home_folders", "onboarding", "project_offer", "project_dialog", "settings"]);
const SESSION_IMPORT_OPEN_OUTCOME_SET = new Set(["succeeded", "failed", "open_elsewhere"]);

function oneOf(value: unknown, allowed: readonly string[]): string | undefined {
	return typeof value === "string" && allowed.includes(value) ? value : undefined;
}

function sanitizeArtifactProperties(event: string, properties?: TelemetryProperties): TelemetryProperties {
	let candidates: TelemetryProperties = {};
	switch (event) {
		case "ao.artifacts.session_started":
			candidates = { scope: oneOf(properties?.scope, ARTIFACT_SESSION_SCOPES) };
			break;
		case "ao.artifacts.session_start_failed": {
			const code = properties?.error_code;
			const status = properties?.http_status;
			candidates = {
				scope: oneOf(properties?.scope, ARTIFACT_SESSION_SCOPES),
				error_code: typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined,
				http_status: typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined,
			};
			break;
		}
	}
	const safe: TelemetryProperties = {};
	for (const [key, value] of Object.entries(candidates)) if (value !== undefined) safe[key] = value;
	return safe;
}

function agentList(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const agents = value.split(",").filter((agent) => IMPORTABLE_AGENTS.has(agent));
	return agents.length ? agents.join(",") : undefined;
}

export async function sanitizeRendererProperties(
	event: string,
	properties?: TelemetryProperties,
): Promise<TelemetryProperties> {
	if (ONBOARDING_EVENTS.has(event)) return sanitizeOnboardingProperties(event, properties);
	if (PERFORMANCE_EVENTS.has(event)) return sanitizePerformanceProperties(event, properties);
	if (isUiUsageEvent(event)) return sanitizeUiUsageProperties(event, properties);
	const safe: TelemetryProperties = {};
	switch (event) {
		case "ao.app.active":
			if (properties?.channel === "renderer") safe.channel = "renderer";
			for (const key of SESSION_STATE_COUNT_KEYS) {
				const value = nonNegativeNumber(properties?.[key]);
				if (value !== undefined) safe[key] = Math.round(value);
			}
			break;
		case "ao.routes.viewed":
			if (typeof properties?.surface === "string" && properties.surface.trim() !== "") {
				safe.surface = properties.surface;
			}
			break;
		case "ao.app.loaded":
			break;
		case "ao.app.highlight_shown":
			if (typeof properties?.target === "string" && (APP_HIGHLIGHT_TARGETS as readonly string[]).includes(properties.target)) safe.target = properties.target;
			if (properties?.source === "onboarding_chat" || properties?.source === "session") safe.source = properties.source;
			if (properties?.outcome === "clicked" || properties?.outcome === "timed_out" || properties?.outcome === "not_visible") safe.outcome = properties.outcome;
			break;
		case "ao.exit_feedback.shown":
		case "ao.exit_feedback.answered":
		case "ao.exit_feedback.dismissed":
			Object.assign(safe, sanitizeExitFeedbackProperties(event, properties));
			break;
		case "ao.agents.missing":
			if (properties?.reason === "none_installed") safe.reason = properties.reason;
			break;
		case "ao.setup.checked":
			for (const key of ["git", "tmux", "gh", "gh_signed_in"] as const) {
				if (typeof properties?.[key] === "boolean") safe[key] = properties[key];
			}
			for (const key of ["agents_installed", "agents_signed_in"] as const) {
				const value = properties?.[key];
				if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100) safe[key] = value;
			}
			for (const key of ["agents_installed_ids", "agents_signed_in_ids"] as const) {
				const value = properties?.[key];
				if (typeof value === "string" && value.length <= 200 && /^(?:[a-z][a-z0-9-]{0,39}(?:,[a-z][a-z0-9-]{0,39})*)?$/.test(value)) safe[key] = value;
			}
			break;
		case "ao.agents.install_clicked":
			if (typeof properties?.agent === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(properties.agent)) safe.agent = properties.agent;
			break;
		case "ao.projects.added":
		case "ao.projects.removed":
		case "ao.tasks.created":
		case "ao.tasks.create_failed":
		case "ao.sessions.killed":
		case "ao.sessions.kill_failed":
		case "ao.settings.saved":
		case "ao.renderer.settings_save_failed": {
			const projectIDHash = await hashedTelemetryID(properties?.project_id);
			if (projectIDHash) safe.project_id_hash = projectIDHash;
			if ((event === "ao.tasks.create_failed" || event === "ao.tasks.created") && properties?.scope === "standalone") {
				safe.scope = "standalone";
			}
			break;
		}
		case "ao.orchestrators.spawned":
		case "ao.orchestrators.spawn_failed": {
			const projectIDHash = await hashedTelemetryID(properties?.project_id);
			if (projectIDHash) safe.project_id_hash = projectIDHash;
			if (typeof properties?.source === "string" && ORCHESTRATOR_SPAWN_SOURCE_SET.has(properties.source)) safe.source = properties.source;
			if (event === "ao.orchestrators.spawn_failed") {
				if (typeof properties?.error_code === "string" && /^[A-Z0-9_]+$/.test(properties.error_code)) safe.error_code = properties.error_code;
				if (typeof properties?.http_status === "number" && Number.isInteger(properties.http_status) && properties.http_status >= 400 && properties.http_status <= 599) safe.http_status = properties.http_status;
			}
			break;
		}
		case "ao.automations.create_opened":
			break;
		case "ao.renderer.automation_create_succeeded":
		case "ao.renderer.automation_create_failed": {
			const projectIDHash = await hashedTelemetryID(properties?.project_id);
			if (projectIDHash) safe.project_id_hash = projectIDHash;
			if (typeof properties?.schedule_preset === "string" && AUTOMATION_SCHEDULE_PRESET_SET.has(properties.schedule_preset)) {
				safe.schedule_preset = properties.schedule_preset;
			}
			if (typeof properties?.prompt_length_bucket === "string" && AUTOMATION_PROMPT_LENGTH_BUCKET_SET.has(properties.prompt_length_bucket)) {
				safe.prompt_length_bucket = properties.prompt_length_bucket;
			}
			break;
		}
		case "ao.artifacts.session_started":
		case "ao.artifacts.session_start_failed":
			Object.assign(safe, sanitizeArtifactProperties(event, properties));
			break;
		case "ao.session_imports.offer_shown":
			if (typeof properties?.surface === "string" && SESSION_IMPORT_SURFACE_SET.has(properties.surface)) safe.surface = properties.surface;
			break;
		case "ao.session_imports.scan_completed":
			if (properties?.outcome === "succeeded" || properties?.outcome === "failed") safe.outcome = properties.outcome;
			for (const key of ["candidate_count", "duration_ms"] as const) {
				const value = nonNegativeNumber(properties?.[key]);
				if (value !== undefined) safe[key] = value;
			}
			break;
		case "ao.session_imports.completed": {
			if (typeof properties?.source === "string" && SESSION_IMPORT_SOURCE_SET.has(properties.source)) safe.source = properties.source;
			for (const key of ["created_count", "existing_count", "failed_count", "folder_count"] as const) {
				const value = nonNegativeNumber(properties?.[key]);
				if (value !== undefined) safe[key] = value;
			}
			const agents = agentList(properties?.agents);
			if (agents) safe.agents = agents;
			break;
		}
		case "ao.session_imports.first_opened": {
			if (typeof properties?.outcome === "string" && SESSION_IMPORT_OPEN_OUTCOME_SET.has(properties.outcome)) safe.outcome = properties.outcome;
			if (typeof properties?.agent === "string" && IMPORTABLE_AGENTS.has(properties.agent)) safe.agent = properties.agent;
			if (typeof properties?.error_code === "string" && /^[A-Z0-9_]+$/.test(properties.error_code)) safe.error_code = properties.error_code;
			const duration = nonNegativeNumber(properties?.duration_ms);
			if (duration !== undefined) safe.duration_ms = duration;
			break;
		}
		case "ao.notifications.opened": {
			if (properties?.target === "pr" || properties?.target === "session" || properties?.target === "threads") safe.target = properties.target;
			if (typeof properties?.type === "string" && NOTIFICATION_TYPE_SET.has(properties.type)) safe.type = properties.type;
			if (properties?.channel === "in_app" || properties?.channel === "desktop_os") safe.channel = properties.channel;
			const idHash = await hashedTelemetryID(properties?.notification_id);
			if (idHash) safe.notification_id_hash = idHash;
			const sinceSent = nonNegativeNumber(properties?.ms_since_sent);
			if (sinceSent !== undefined) safe.ms_since_sent = Math.round(sinceSent);
			break;
		}
		case "ao.notifications.sent": {
			if (typeof properties?.type === "string" && NOTIFICATION_TYPE_SET.has(properties.type)) safe.type = properties.type;
			if (properties?.channel === "desktop_os") safe.channel = properties.channel;
			const idHash = await hashedTelemetryID(properties?.notification_id);
			if (idHash) safe.notification_id_hash = idHash;
			if (typeof properties?.held_out === "boolean") safe.held_out = properties.held_out;
			break;
		}
		case "ao.renderer.topbar_action_clicked":
			if (typeof properties?.action === "string" && TOPBAR_ACTION_SET.has(properties.action)) safe.action = properties.action;
			if (typeof properties?.view === "string" && TOPBAR_VIEW_SET.has(properties.view)) safe.view = properties.view;
			break;
		case "ao.notifications.read":
		case "ao.renderer.notification_mark_read_failed":
			if (properties?.scope === "single" || properties?.scope === "all") safe.scope = properties.scope;
			break;
		case "ao.daemon.failed":
			if (typeof properties?.daemon_state === "string") safe.daemon_state = properties.daemon_state;
			if (typeof properties?.code === "string") safe.code = properties.code;
			if (typeof properties?.exit_code === "number") safe.exit_code = properties.exit_code;
			if (typeof properties?.signal === "string") safe.signal = properties.signal;
			if (typeof properties?.exit_reason === "string" && (DAEMON_EXIT_REASONS as readonly string[]).includes(properties.exit_reason)) safe.exit_reason = properties.exit_reason;
			break;
		case "ao.requests.failed":
			if (typeof properties?.operation === "string") safe.operation = properties.operation;
			if (typeof properties?.error_category === "string") safe.error_category = properties.error_category;
			if (typeof properties?.status === "number") safe.status = properties.status;
			if (typeof properties?.error_code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(properties.error_code)) safe.error_code = properties.error_code;
			break;
		case "ao.terminals.attach_failed":
			if (properties?.reason === "open_timeout" || properties?.reason === "pane_error") {
				safe.reason = properties.reason;
			}
			break;
		case "ao.renderer.agents_available": {
			for (const key of ["installed_count", "authorized_count", "supported_count"] as const) {
				if (typeof properties?.[key] === "number") safe[key] = properties[key];
			}
			if (typeof properties?.authorized_agents === "string") safe.authorized_agents = properties.authorized_agents;
			break;
		}
		case "ao.editor.opened": {
			const projectIDHash = await hashedTelemetryID(properties?.project_id);
			if (projectIDHash) safe.project_id_hash = projectIDHash;
			if (typeof properties?.editor_id === "string" && EDITOR_ID_SET.has(properties.editor_id)) {
				safe.editor_id = properties.editor_id;
			}
			if (typeof properties?.target_kind === "string" && OPEN_TARGET_KIND_SET.has(properties.target_kind)) {
				safe.target_kind = properties.target_kind;
			}
			break;
		}
		case "ao.renderer.open_in_editor_failed": {
			const projectIDHash = await hashedTelemetryID(properties?.project_id);
			if (projectIDHash) safe.project_id_hash = projectIDHash;
			break;
		}
		case "ao.renderer.session_state_unknown":
			if (properties?.field === "status" || properties?.field === "activity") safe.field = properties.field;
			if (properties?.reason === "missing" || properties?.reason === "unrecognized") safe.reason = properties.reason;
			break;
		case "ao.projects.add_failed":
		case "ao.projects.clone_failed":
			if (typeof properties?.error_code === "string" && (/^[A-Z0-9_]+$/.test(properties.error_code) || properties.error_code === "unknown")) {
				safe.error_code = properties.error_code;
			}
			break;
		case "ao.usage.update_failures_daily":
			if (typeof properties?.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(properties.day)) safe.day = properties.day;
			if (typeof properties?.failure_count === "number" && Number.isFinite(properties.failure_count) && properties.failure_count >= 0) {
				safe.failure_count = properties.failure_count;
			}
			break;
		case "ao.updates.failed":
		case "ao.updates.downloaded":
		case "ao.renderer.update_unsupported":
			if (properties?.report === "daily") safe.report = "daily";
			if (typeof properties?.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(properties.day)) safe.day = properties.day;
			if (typeof properties?.failure_count === "number" && Number.isFinite(properties.failure_count) && properties.failure_count >= 0) {
				safe.failure_count = properties.failure_count;
			}
			if (typeof properties?.to_version === "string") safe.to_version = properties.to_version;
			if (typeof properties?.error_category === "string") safe.error_category = properties.error_category;
			if (properties?.phase === "check" || properties?.phase === "download") safe.phase = properties.phase;
			if (properties?.trigger === "automatic" || properties?.trigger === "manual") safe.trigger = properties.trigger;
			for (const key of ["differential_eligible", "fallback"] as const) {
				if (typeof properties?.[key] === "boolean") safe[key] = properties[key];
			}
			if (properties?.transfer_mode === "differential" || properties?.transfer_mode === "full") {
				safe.transfer_mode = properties.transfer_mode;
			}
			for (const key of ["transferred_bytes", "target_bytes"] as const) {
				const value = properties?.[key];
				if (typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
			}
			break;
		case "ao.mobile.connect_opened":
			if (typeof properties?.bridge_enabled === "boolean") safe.bridge_enabled = properties.bridge_enabled;
			break;
		case "ao.renderer.update_channel_changed":
			for (const key of ["from_channel", "to_channel"] as const) {
				const value = properties?.[key];
				if (value === "stable" || value === "nightly" || value === "feature" || value === "unknown") {
					safe[key] = value;
				}
			}
			break;
		case "ao.support.opened":
			break;
		case "ao.renderer.support_submitted":
			if (properties?.destination === "agent" || properties?.destination === "terminal" || properties?.destination === "clipboard" || properties?.destination === "github" || properties?.destination === "discord" || properties?.destination === "email") {
				safe.destination = properties.destination;
			}
			if (properties?.outcome === "succeeded" || properties?.outcome === "failed") safe.outcome = properties.outcome;
			break;
		case "ao.renderer.review_auto_review_toggled":
			if (typeof properties?.enabled === "boolean") safe.enabled = properties.enabled;
			break;
		case "ao.mobile.bridge_toggled":
			if (typeof properties?.enabled === "boolean") safe.enabled = properties.enabled;
			if (properties?.outcome === "succeeded" || properties?.outcome === "failed") safe.outcome = properties.outcome;
			break;
		case "ao.renderer.session_management_summary": {
			const numericKeys = [
				"measurement_schema_version",
				"window_duration_seconds",
				"orchestrator_active_seconds",
				"worker_active_seconds",
				"transition_orchestrator_to_worker_count",
				"transition_orchestrator_same_count",
				"transition_orchestrator_switch_count",
				"transition_worker_to_orchestrator_count",
				"transition_worker_same_count",
				"transition_worker_switch_count",
				"manual_worker_open_count",
				"direct_worker_chat_steer_count",
				"direct_worker_terminal_input_burst_count",
				"direct_worker_lifecycle_action_count",
				"pattern_orchestrator_worker_orchestrator_count",
				"pattern_orchestrator_multiple_workers_count",
			] as const;
			for (const key of numericKeys) {
				const value = properties?.[key];
				if (typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
			}
			if (typeof properties?.window_id === "string" && /^[0-9a-f-]{36}$/i.test(properties.window_id)) {
				safe.window_id = properties.window_id;
			}
			if (properties?.flush_reason === "interval" || properties?.flush_reason === "startup") {
				safe.flush_reason = properties.flush_reason;
			}
			break;
		}
	}
	return safe;
}

function exceptionName(error: unknown): string {
	if (error instanceof Error && error.name.trim() !== "") return error.name.trim();
	if (typeof error === "string") return "string";
	return "unknown";
}

export async function sanitizeRendererExceptionProperties(
	error: unknown,
	properties?: TelemetryProperties,
): Promise<TelemetryProperties> {
	const safe: TelemetryProperties = {
		error_name: exceptionName(error),
	};
	return { ...safe, ...(await sanitizeRendererContextProperties(properties)) };
}

export function bindRendererErrorHandlers() {
	if (errorHandlersBound) return;
	errorHandlersBound = true;
	installRendererErrorHandlers((error, source, event) => { void captureRendererException(error, { source, unhandled: true }, event); });
}

export function buildPostHogConfig(_distinctId: string, _identified = false): Record<string, unknown> {
	return {};
}

export function handOffExitFeedbackEvent(_event: Record<string, unknown>): boolean {
	return false;
}

export async function exitFeedbackAllowed(): Promise<boolean> {
	return false;
}

/** Product analytics (PostHog) are removed; this is a zero-network no-op. */
export async function initTelemetry(): Promise<boolean> {
	return false;
}

export function clearRendererTelemetryQueues(): void {}

export function applyRendererTelemetryPolicy(_enabled: boolean): void {}

export function captureRendererEventOnUnload(_event: string, _properties?: Record<string, unknown>): boolean {
	return false;
}

export async function captureRendererEvent(_event: string, _properties?: Record<string, unknown>): Promise<boolean> {
	return false;
}

export async function captureRendererException(error: unknown, properties?: Record<string, unknown>, event?: ErrorEvent): Promise<void> {
	if (!reserveException(error)) return;
	if (isDeniedEvent("$exception")) return;
	const source = typeof properties?.source === "string" ? properties.source : undefined;
	captureExceptionToSentry(error, {
		category: source === "react-error-boundary" || source === "route-error" ? "render_crash"
			: source === "window-error" || source === "script-load" ? "renderer_exception"
			: source === "unhandledrejection" ? "renderer_rejection" : undefined,
		code: source === "window-error" ? "WINDOW_ERROR"
			: source === "script-load" ? "RENDERER_SCRIPT_LOAD_FAILED"
			: source === "unhandledrejection" ? "UNHANDLED_REJECTION" : undefined,
		operation: typeof properties?.operation === "string" ? properties.operation : undefined,
		unhandled: properties?.unhandled === true,
	}, event);
}

export async function addRendererExceptionStep(_message: string, _properties?: Record<string, unknown>): Promise<void> {}

export { routeSurface };
