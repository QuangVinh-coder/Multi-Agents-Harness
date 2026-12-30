import { LoaderCircle } from "@/components/app-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccountBadge } from "./AccountBadge";
import { accountLetters } from "../lib/account-identity";
import { agentAccountChoiceOption, agentAccountProviderFor, isAgentAccountProviderSupported, oneRowPerLogin, useAgentAccountActions, useAgentAccountLabel, useAgentAccounts, useSessionAgentAccounts } from "../hooks/useAgentAccounts";
import { interfaceTransitionIsActive, useSessionInterfaceTransitionStatus } from "../hooks/useSessionInterfaceTransition";
import { LOCAL_HOST } from "../lib/hosts";
import type { WorkspaceSession } from "../types/workspace";
import type { AccountChoice } from "./chat/AgentSwitchPicker";
import { ConfirmDialog } from "./ConfirmDialog";
import { AccountLimits } from "./settings/AgentAccountsSection";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

/** The account a session's agent runs under, and the move to another account.
 * A move is the session's durable controller handoff: the agent restarts in the
 * same conversation on the new account, or stays on the old one if that fails.
 * Moving a working agent stops its turn after asking, through `dialog`. */
export function useSessionAccountSwitch(session: WorkspaceSession, sessionHostId = session.hostId) {
	const { t } = useTranslation();
	const hostId = sessionHostId === LOCAL_HOST ? undefined : sessionHostId;
	const provider = agentAccountProviderFor(session.provider);
	// Only a live Claude Code or Codex session on a daemon has an account to show.
	const shown = Boolean(provider) && !session.isTerminated;
	const shownId = shown ? session.id : undefined;
	const accounts = useAgentAccounts(shown, hostId);
	const current = useSessionAgentAccounts(shownId, hostId);
	const actions = useAgentAccountActions(hostId);
	const label = useAgentAccountLabel(shown, hostId);
	const { transition } = useSessionInterfaceTransitionStatus(shownId, hostId);
	const [message, setMessage] = useState("");
	const [confirming, setConfirming] = useState<string | null>(null);
	const accountMove = transition?.targetAccountId ? transition : undefined;
	const moving = interfaceTransitionIsActive(accountMove);
	const settledPhase = accountMove && !moving ? accountMove.phase : undefined;

	// Per session, the move whose settled binding has been read again. Kept by id rather than by
	// comparing the move's time with the read's: the move's time is the daemon's clock, and a remote
	// host's can run ahead. Keyed by session because the inspector keeps this hook across a session
	// switch, so a late reread of the previous session must not mark the current one's move.
	const [readMoves, setReadMoves] = useState<Readonly<Record<string, string>>>({});
	// The binding commits at the end of the move; reread it once the move settles.
	useEffect(() => {
		if (!settledPhase || !accountMove) return;
		const moveId = accountMove.id;
		const sessionId = session.id;
		// A failed reread still ends the wait, so the chip never stays on the target for good.
		void Promise.resolve(actions.refreshSession(sessionId)).finally(() =>
			setReadMoves((read) => (read[sessionId] === moveId ? read : { ...read, [sessionId]: moveId })));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [settledPhase, accountMove?.id, session.id]);

	// The account the session is on, as far as the chat can tell: a move's target from the moment it
	// starts, and once it completes until the saved binding is read again. Reading only the binding
	// left the composer's chip on the old account until something else reread it. A failed move falls
	// back to the binding.
	const savedId = provider ? current.data?.[provider] : undefined;
	const completedMoveUnread = settledPhase === "completed" && readMoves[session.id] !== accountMove?.id;
	const currentId = (moving || completedMoveUnread) && accountMove?.targetAccountId ? accountMove.targetAccountId : savedId;
	const providerAccounts = useMemo(() => provider ? (accounts.data ?? []).filter((account) => account.provider === provider) : [], [accounts.data, provider]);
	const options = useMemo(() => oneRowPerLogin(providerAccounts, currentId), [currentId, providerAccounts]);
	const letters = useMemo(() => accountLetters(providerAccounts), [providerAccounts]);
	const account = options.find((option) => option.id === currentId);
	const working = session.activity?.state === "active" || session.activity?.state === "blocked";
	// "Moved from … to …" answers the move; the next message makes it history.
	const messagedSinceMove = Boolean(accountMove && session.lastUserMessageAt &&
		Date.parse(session.lastUserMessageAt) > Date.parse(accountMove.updatedAt));

	const move = async (accountId: string, stopTurn = false) => {
		if (accountId === currentId) return;
		// A working agent may only be waiting on the old account's limit; moving
		// stops that turn, so ask first.
		if (working && !stopTurn) {
			setConfirming(accountId);
			return;
		}
		setConfirming(null);
		setMessage("");
		try {
			await actions.switchSession(session.id, accountId, stopTurn);
		} catch (err) {
			setMessage(err instanceof Error ? err.message : String(err));
		}
	};


	const status = moving
		? t("settings.agentAccounts.switching", { email: label(accountMove?.targetAccountId) })
		: settledPhase === "completed" && accountMove?.targetAccountId === currentId && !messagedSinceMove
			? t("settings.agentAccounts.moved", { from: label(accountMove?.sourceAccountId), to: label(currentId) })
			: settledPhase === "failed" || settledPhase === "recovery_required"
				? accountMove?.errorDetail || t("settings.agentAccounts.switchFailed")
				: "";

	const moveRef = useRef(move);
	moveRef.current = move;
	// A signed-in subscription or an API key account with its key takes a session;
	// the daemon refuses a move to a folder logged in some other way.
	const choice = useMemo<AccountChoice | undefined>(() => {
		if (!shown || !provider || !isAgentAccountProviderSupported(provider, accounts.data)) return undefined;
		return {
			options: options.map((option) => agentAccountChoiceOption(option, options, t, letters)),
			value: currentId,
			onPick: (id) => void moveRef.current(id),
			disabled: moving || options.length < 2,
		};
	}, [accounts.data, currentId, letters, moving, options, provider, shown, t]);

	const dialog = confirming ? <ConfirmDialog open
		title={t("settings.agentAccounts.stopAndMoveTitle")}
		description={session.activity?.state === "blocked"
			? t("settings.agentAccounts.stopAndMoveDeciding", { email: label(confirming) })
			: t("settings.agentAccounts.stopAndMoveWorking", { email: label(confirming) })}
		confirmLabel={t("settings.agentAccounts.stopAndMove")}
		onConfirm={() => void move(confirming, true)}
		onOpenChange={(open) => { if (!open) setConfirming(null); }}
	/> : null;

	return {
		shown,
		choice,
		account,
		accountsLoaded: accounts.data !== undefined,
		currentLoaded: current.data !== undefined,
		moving,
		status,
		dialog,
		error: message,
		clearError: () => setMessage(""),
	};
}

/** The account the session's agent runs under, its limits, and the move to
 * another account. */
export function SessionAccountSummary({ session, hostId }: { session: WorkspaceSession; hostId?: string }) {
	const { t } = useTranslation();
	const { shown, choice, account, accountsLoaded, currentLoaded, moving, status, dialog, error } = useSessionAccountSwitch(session, hostId ?? session.hostId);
	const selectedOption = choice?.options.find((option) => option.id === choice.value);
	if (!shown || !choice) return null;
	if (accountsLoaded && (choice.options.length === 0 || (choice.options.length < 2 && currentLoaded && !selectedOption))) return null;

	return <section className="mt-3 border-t border-(--color-border-settings-input) pt-3" data-testid="session-account-summary">
		<div className="flex items-center justify-between gap-3">
			<p className="text-xs text-muted-foreground">{t("settings.agentAccounts.sessionAccount")}</p>
			<div className="flex min-w-0 items-center gap-2">
				{moving ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
				{choice.options.length < 2
					? <p className="max-w-56 truncate text-sm text-secondary-foreground">{choice.options.find((option) => option.id === choice.value)?.label}</p>
					: <Select value={choice.value ?? ""} disabled={choice.disabled} onValueChange={choice.onPick}>
						<SelectTrigger size="sm" className="max-w-56" aria-label={t("settings.agentAccounts.sessionAccount")}><SelectValue /></SelectTrigger>
						<SelectContent align="end">
							{choice.options.map((option) => <SelectItem key={option.id} value={option.id} textValue={option.label} disabled={option.disabled}>
								<span className="flex min-w-0 items-center gap-2">
									<AccountBadge provider={session.provider} accountProvider={agentAccountProviderFor(session.provider) ?? undefined} name={option.name} email={option.email} color={option.color} letters={option.letters} />
									<span className="truncate">{option.label}</span>
								</span>
							</SelectItem>)}
						</SelectContent>
					</Select>}
			</div>
		</div>
		{error ? <p className="mt-2 text-xs text-muted-foreground" role="status">{error}</p> : null}
		{status ? <p className="mt-2 text-xs text-muted-foreground" role="status">{status}</p> : null}
		{account ? <AccountLimits account={account} /> : null}
		{dialog}
	</section>;
}
