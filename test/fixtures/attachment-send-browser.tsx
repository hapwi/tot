import { useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { UserMessageRow } from "../../web/src/components/chat/user-message";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { ChatAcceptanceUnknown } from "../../web/src/lib/chat/rpc.ts";
import { nativeMessage, nativeProjection } from "../fixtures/native-projection.ts";
import "../../web/src/index.css";

const requests: unknown[] = [];
const messages: ReturnType<typeof nativeMessage>[] = [];
let accept: (() => void) | undefined;
let reject: ((error: Error) => void) | undefined;
let uploads = 0;
let failPreview = false;
const rpc = {
  checkConnection: async () => false,
  request: async (tag: string, input: unknown) => {
    if (tag === "attachments.createUploadUrl") {
      const id = `image-${++uploads}`;
      return {
        attachmentId: id,
        relativeUrl: `/api/attachments/upload/${id}`,
        expiresAt: Date.now() + 3600000,
      };
    }
    if (tag === "assets.createUrl" && failPreview) throw new Error("Preview connection lost");
    if (tag === "assets.createUrl")
      return { relativeUrl: "/fixture/image.png", expiresAt: Date.now() + 3600000 };
    if (tag === "orchestration.dispatchCommand") {
      requests.push(input);
      return new Promise((resolve, fail) => {
        accept = () => resolve({ sequence: 43 });
        reject = fail;
      });
    }
    if (tag === "orchestration.getThreadProjection") return nativeProjection({ messages });
    throw Error(`Unexpected fixture RPC ${tag}`);
  },
  subscribe: (_tag: string, _input: unknown, item: (value: unknown) => void) => {
    queueMicrotask(() => {
      item({ kind: "snapshot", snapshotSequence: 42, projection: nativeProjection({ messages }) });
      item({ kind: "synchronized" });
    });
    return { done: new Promise(() => {}), cancel() {} };
  },
  reset() {},
  close() {},
};
const session = new ChatSession("fixture", "thread", rpc as never, localStorage);
session.thread.start();
const shell = new TotStore();
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    coordinator: {
      backend: "tot-t3",
      selection: { modelId: "fixture" },
      composerCatalog: { providers: [], projects: [] },
    },
    selection: null,
  },
});
Object.assign(window, {
  sendFixture: {
    requests,
    state: () => session.getState(),
    accept: () => accept?.(),
    failPreview: (value: boolean) => {
      failPreview = value;
    },
    loseAcknowledgement: () => {
      const command = requests.at(-1) as { messageId: string; text: string; attachments: never[] };
      messages.push(
        nativeMessage(command.messageId, {
          threadId: "thread",
          role: "user",
          text: command.text,
          attachments: command.attachments,
        }),
      );
      reject?.(new ChatAcceptanceUnknown());
    },
    offline: () => session.thread.offline(),
    reconnect: () => session.thread.reconnect(),
  },
});
function Fixture() {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [error, setError] = useState("");
  const state = useSyncExternalStore(session.subscribe, session.getState);
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <section aria-label="Messages">
        {state.optimistic.map((message) => (
          <UserMessageRow
            key={message.command.messageId}
            messageId={message.command.messageId}
            text={message.command.text}
            attachments={message.command.attachments}
            phase={message.phase}
            localAttachments={message.localAttachments}
          />
        ))}
      </section>
      <DirectComposer
        editorRef={editorRef}
        attachRef={attachRef}
        onSubmitted={() => {}}
        onError={setError}
      />
      <output data-error>{error}</output>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider saved={{}}>
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          <Fixture />
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
