import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { aoBridge } from "../../lib/bridge";
import { collectReportProblemDiagnostics, formatReportProblemDiagnostics, startProblemReport } from "../../lib/report-problem";
import { useShell } from "../../lib/shell-context";
import { captureRendererEvent } from "../../lib/telemetry";
import { Button } from "../ui/button";

export function ReportProblemContent({ active }: { active: boolean }) {
	const { t } = useTranslation();
	const { daemonStatus } = useShell();
	const [opening, setOpening] = useState(false);
	const [copying, setCopying] = useState(false);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [diagnosticsText, setDiagnosticsText] = useState<string | null>(null);
	useEffect(() => {
		if (!active) return;
		void captureRendererEvent("ao.support.opened");
		setCopied(false);
		let cancelled = false;
		void collectReportProblemDiagnostics().then((diagnostics) => {
			if (!cancelled) setDiagnosticsText(formatReportProblemDiagnostics(diagnostics));
		});
		return () => { cancelled = true; };
	}, [active]);
	const report = async () => {
		setOpening(true);
		setError(null);
		const failure = await startProblemReport(daemonStatus.state);
		setOpening(false);
		if (failure) setError(failure);
	};
	const copyDiagnostics = async () => {
		setCopying(true);
		setError(null);
		try {
			const text = diagnosticsText ?? formatReportProblemDiagnostics(await collectReportProblemDiagnostics());
			await aoBridge.clipboard.writeText(text);
			setCopied(true);
			void captureRendererEvent("ao.renderer.support_submitted", { destination: "clipboard", outcome: "succeeded" });
		} catch {
			setCopied(false);
			setError(t("report.copyFailed"));
			void captureRendererEvent("ao.renderer.support_submitted", { destination: "clipboard", outcome: "failed" });
		} finally {
			setCopying(false);
		}
	};
	return (
		<div className="flex flex-col items-start gap-3">
			<p className="text-sm text-muted-foreground">{t("report.description")}</p>
			<div className="flex flex-wrap items-center gap-2">
				<Button disabled={!active || opening} onClick={() => void report()}>
					{t(opening ? "report.opening" : "report.action")}
				</Button>
				<Button disabled={!active || copying} variant="outline" onClick={() => void copyDiagnostics()}>
					{t(copied ? "report.diagnosticsCopied" : "report.copyDiagnostics")}
				</Button>
			</div>
			{error ? <p role="alert" className="text-sm text-error">{error}</p> : null}
		</div>
	);
}
