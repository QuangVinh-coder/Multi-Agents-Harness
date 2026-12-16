import { existsSync } from "node:fs";
import path from "node:path";
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from "electron";
// A tray-only catalog: importing the renderer's catalogs put every locale file
// (1.3 MB) into main.js. Regenerate with `node scripts/sync-tray-catalog.mjs`.
import { trayCatalogs, type TrayMessageKey } from "./tray-catalog.generated";
import type { AppLocale } from "../shared/ui-locale";

type MessageKey = TrayMessageKey;
type PluralMessageKey = TrayMessageKey extends infer Key extends string
	? Key extends `${infer Base}_${"one" | "other"}`
		? Base
		: never
	: never;

function catalogFor(locale: AppLocale): Record<TrayMessageKey, string> & Partial<Record<string, string>> {
	return trayCatalogs[locale] ?? trayCatalogs.en;
}
import type { TrayAttentionState, TrayAttentionZone, TrayOpenSessionTarget, TraySessionEntry } from "../shared/tray";

const MAX_MENU_SESSIONS = 8;

const zoneRank: Record<TrayAttentionZone, number> = { merge: 0, action: 1 };

const zoneLabelKey: Record<TrayAttentionZone, MessageKey> = { merge: "zone.merge", action: "zone.action" };

function format(template: string, vars: Record<string, string | number>): string {
	return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => String(vars[key] ?? match));
}

function trayIconPath(name = "trayIconTemplate.png"): string | undefined {
	const candidate = app.isPackaged
		? path.join(process.resourcesPath, name)
		: path.join(__dirname, "../../assets", name);
	return existsSync(candidate) ? candidate : undefined;
}

export type TrayController = {
	setState(state: TrayAttentionState): void;
	setLocale(locale: AppLocale): void;
	setAwakeState(active: boolean | null): void;
	clear(): void;
	dispose(): void;
};

export type TrayControllerOptions = {
	focusWindow: () => void;
	openSession: (target: TrayOpenSessionTarget) => void;
	quitCompletely: () => void;
	locale: AppLocale;
};

export function createTrayController(options: TrayControllerOptions): TrayController | null {
	const iconPath = trayIconPath();
	if (!iconPath) return null;
	const icon = nativeImage.createFromPath(iconPath);
	if (icon.isEmpty()) return null;
	icon.setTemplateImage(true);
	const awakeIconPath = trayIconPath("trayAwakeIconTemplate.png");
	const loadedAwakeIcon = awakeIconPath ? nativeImage.createFromPath(awakeIconPath) : icon;
	const awakeIcon = loadedAwakeIcon.isEmpty() ? icon : loadedAwakeIcon;
	awakeIcon.setTemplateImage(true);

	const tray = new Tray(icon);
	let sessions: TraySessionEntry[] = [];
	let awake: boolean | null = false;
	let lastAwake = false;
	let locale = options.locale;
	let catalog = catalogFor(locale);
	let lastIconKey: "awake" | "default" | undefined;
	let lastTitle: string | undefined;
	let lastTooltip: string | undefined;
	let lastMenuKey: string | undefined;

	const t = (key: MessageKey, vars?: Record<string, string | number>): string => {
		const raw = catalog[key] ?? key;
		return vars ? format(raw, vars) : raw;
	};

	const tPlural = (base: PluralMessageKey, count: number): string => {
		const form = new Intl.PluralRules(locale).select(count);
		return format(catalog[`${base}_${form}`] ?? catalog[`${base}_other`], { count });
	};

	const sessionItem = (entry: TraySessionEntry): MenuItemConstructorOptions => {
		const title = entry.title || t("tray.untitledSession");
		const label = entry.projectName ? `${title}  ·  ${entry.projectName}` : title;
		return {
			label: label.replaceAll("&", "&&"),
			click: () => options.openSession({ projectId: entry.projectId, sessionId: entry.sessionId }),
		};
	};

	const render = () => {
		const count = sessions.length;
		// A compact drawn cup stays legible without relying on font glyph sizing.
		const nextIconKey = lastAwake ? "awake" : "default";
		if (nextIconKey !== lastIconKey) {
			tray.setImage(lastAwake ? awakeIcon : icon);
			lastIconKey = nextIconKey;
		}
		const nextTitle = [lastAwake && awake === null ? "?" : "", count > 0 ? String(count) : ""].filter(Boolean).join(" ");
		if (nextTitle !== lastTitle) {
			tray.setTitle(nextTitle);
			lastTitle = nextTitle;
		}
		const awakeLabel = awake === true ? t("tray.awakeActive") : awake === null && lastAwake ? t("tray.awakeUnknown") : "";
		const nextTooltip = [count > 0 ? tPlural("tray.attentionTooltip", count) : "Orchestrator", awakeLabel].filter(Boolean).join(" — ");
		if (nextTooltip !== lastTooltip) {
			tray.setToolTip(nextTooltip);
			lastTooltip = nextTooltip;
		}

		const items: MenuItemConstructorOptions[] = [];
		let orderedTargets: string[] = [];
		if (awakeLabel) {
			items.push({ label: awakeLabel, enabled: false }, { type: "separator" });
		}
		if (count === 0) {
			items.push({ label: t("tray.empty"), enabled: false });
		} else {
			const ordered = [...sessions].sort(
				(a, b) => zoneRank[a.zone] - zoneRank[b.zone] || a.title.localeCompare(b.title),
			);
			orderedTargets = ordered.map((s) => `${s.projectId}\0${s.sessionId}`);
			const visible = ordered.slice(0, MAX_MENU_SESSIONS);
			const overflow = ordered.slice(MAX_MENU_SESSIONS);

			let lastZone: TrayAttentionZone | null = null;
			for (const entry of visible) {
				if (entry.zone !== lastZone) {
					if (lastZone !== null) items.push({ type: "separator" });
					items.push({ label: t(zoneLabelKey[entry.zone]), enabled: false });
					lastZone = entry.zone;
				}
				items.push(sessionItem(entry));
			}
			if (overflow.length > 0) {
				items.push({ type: "separator" });
				items.push({ label: `${t("tray.more")} (${overflow.length})`, submenu: overflow.map(sessionItem) });
			}
		}
		items.push({ type: "separator" });
		items.push({ label: t("tray.show"), click: () => options.focusWindow() });
		items.push({ label: t("tray.quit"), click: () => options.quitCompletely() });
		const nextMenuKey = JSON.stringify({ items, orderedTargets });
		if (nextMenuKey !== lastMenuKey) {
			tray.setContextMenu(Menu.buildFromTemplate(items));
			lastMenuKey = nextMenuKey;
		}
	};

	render();

	return {
		setState(state) {
			sessions = state.sessions ?? [];
			render();
		},
		setLocale(next) {
			locale = next;
			catalog = catalogFor(locale);
			render();
		},
		setAwakeState(active) {
			if (awake === active) return;
			awake = active;
			if (active !== null) lastAwake = active;
			render();
		},
		clear() {
			sessions = [];
			render();
		},
		dispose() {
			tray.destroy();
		},
	};
}
