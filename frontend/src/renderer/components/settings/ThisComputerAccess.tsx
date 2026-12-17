import { apiErrorException } from "../../lib/api-error-exception";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AoError } from "../../../../../packages/shared/telemetry/ao-error";
import { apiClient } from "../../lib/api-client";
import { Switch } from "../ui/switch";
import { fetchMobileStatus, mobileStatusQueryKey, mobileStatusRefetchInterval, tunnelUrl, waitForTunnel } from "./ConnectMobileContent";
import { InstallCloudflared } from "./InstallCloudflared";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";
import { UseTailscaleRow } from "./UseTailscaleSection";

type MobileStatus = Awaited<ReturnType<typeof fetchMobileStatus>>;

async function disableRemoteAccess() {
	const stopped = await apiClient.POST("/api/v1/mobile/disable");
	// Disable can report an error after the listener has already stopped.
	if (stopped.error && (await fetchMobileStatus()).enabled) throw apiErrorException(stopped.error);
}

/** Puts remote access back the way it was before a failed turn-on. */
async function restoreRemoteAccess(before: MobileStatus) {
	if (!before.enabled) await disableRemoteAccess();
	// Remote access that was already on stays on. A LAN-only bridge loses the
	// tunnel again but keeps its password, so a paired phone stays paired.
	if (before.enabled ? !before.noPublicTunnel : !before.useTailscale) return;
	const restored = before.useTailscale
		? await apiClient.POST("/api/v1/mobile/tailscale", { body: { enabled: true } })
		: await apiClient.POST("/api/v1/mobile/enable-lan-only");
	if (restored.error) throw apiErrorException(restored.error);
}

/**
 * Turns on the authenticated remote listener with its tunnel or Tailscale
 * endpoint so other devices can reach this computer directly.
 */
export function ThisComputerAccess() {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<boolean | null>(null);
	const [needsConnector, setNeedsConnector] = useState(false);
	const [error, setError] = useState("");

	const status = useQuery({
		queryKey: mobileStatusQueryKey,
		queryFn: fetchMobileStatus,
		refetchInterval: (query) => mobileStatusRefetchInterval(query.state.data),
	});

	const current = status.data;
	const on = Boolean(current?.enabled && (current.useTailscale || !current.noPublicTunnel));
	const loaded = current !== undefined;
	const loadError = status.error instanceof Error ? status.error.message : "";

	const turnOn = async () => {
		const before = await fetchMobileStatus();
		let shared = false;
		try {
			if (!before.enabled) {
				const started = await apiClient.POST("/api/v1/mobile/enable");
				if (started.error || !started.data) throw apiErrorException(started.error);
			}
			if (before.useTailscale) {
				const tailnet = (await apiClient.POST("/api/v1/mobile/tailscale", { body: { enabled: true } })).data?.securePairing;
				if (!tailnet?.active) throw new AoError("TAILSCALE_NOT_RUNNING", t("mobile.useTailscale.stopped"));
				shared = true;
				return;
			}
			const access = await apiClient.POST("/api/v1/mobile/remote-access");
			if (access.error) throw apiErrorException(access.error);
			const ready = await waitForTunnel(t("remote.shareThisComputerTimeout"));
			if (!ready) {
				setNeedsConnector(true);
				return;
			}
			shared = true;
		} finally {
			if (!shared) {
				await restoreRemoteAccess(before);
			}
		}
	};

	const turnOff = async () => {
		await disableRemoteAccess();
	};

	const change = (next: boolean) => {
		if (!current) return;
		setPending(next);
		setNeedsConnector(false);
		setError("");
		void (next ? turnOn() : turnOff())
			.catch((cause: unknown) => setError(cause instanceof Error && cause.message ? cause.message : t("remote.shareThisComputerFailed")))
			.finally(async () => {
				// Hold the requested position until the refreshed facts land, so the switch does not flicker back.
				await queryClient.invalidateQueries({ queryKey: mobileStatusQueryKey });
				setPending(null);
			});
	};

	// Enabled but not reachable: still starting, or the connector has failed.
	const unreachable = on && current !== undefined && !current.useTailscale && !tunnelUrl(current);
	const tunnelError = unreachable ? current?.tunnel?.lastError ?? "" : "";
	let description = t("remote.shareThisComputerDescription");
	if (pending === true || (unreachable && !tunnelError)) description = t("remote.shareThisComputerStarting");
	else if (on) description = t(current?.useTailscale ? "remote.shareThisComputerOnTailscale" : "remote.shareThisComputerOn", { name: current?.host || t("remote.thisComputer") });
	else if (current?.useTailscale) description = t("remote.shareThisComputerDescriptionTailscale", "Devices can open this computer through Tailscale.");
	const shownError = error || tunnelError || loadError;

	return (
		<SettingsSection title={t("remote.thisComputer")} grouped>
			<SettingsRow
				label={t("remote.shareThisComputer")}
				description={
					<>
						<span className="block" role="status">{description}</span>
						{needsConnector ? (
							<>
								<span className="mt-1 block">{t("remote.shareThisComputerNeedsCloudflared")}</span>
								<InstallCloudflared onInstalled={() => change(true)} />
							</>
						) : null}
						{shownError ? <span className="mt-1 block text-error" role="alert">{shownError}</span> : null}
					</>
				}
			>
				<Switch
					aria-label={t("remote.shareThisComputer")}
					checked={pending ?? on}
					disabled={!loaded || pending !== null}
					onCheckedChange={change}
				/>
			</SettingsRow>
			<UseTailscaleRow />
		</SettingsSection>
	);
}
