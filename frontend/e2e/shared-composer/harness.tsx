import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { appI18n } from "../../src/renderer/i18n";
import { TooltipProvider } from "../../src/renderer/components/ui/tooltip";
import { ChatComposer } from "../../src/renderer/components/chat/ChatComposer";
import { QueuedMessageDock, type QueuedMessage } from "../../src/renderer/components/chat/QueuedMessageDock";
import "../../src/renderer/styles.css";

const messages: QueuedMessage[] = ["helloo", "hi", "check the result"].map((text, index) => ({
	turnId: `queued-${index}`,
	message: { id: `message-${index}`, turnId: `queued-${index}`, kind: "message", role: "user", origin: "human", streaming: false, text, sequence: index, revision: 0, createdAt: "2026-10-27T00:00:00Z" },
}));
function Harness() {
	return <main className="cursor-chat-surface mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-end gap-6 p-6">
		<ChatComposer onSend={() => {}} queuedDock={<QueuedMessageDock messages={messages} onCancelQueuedTurn={async () => {}} />} />
	</main>;
}
createRoot(document.getElementById("root")!).render(<I18nextProvider i18n={appI18n}><TooltipProvider><Harness /></TooltipProvider></I18nextProvider>);
