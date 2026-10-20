import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { NativeComposerBoundary } from "virtual:native-composer-boundary";
import { TotStore, TotStoreContext } from "@/state/tot-store";
import { AgentThreadView } from "@/components/agent-thread";
import { RunningAgents } from "@/components/running-agents";
import { PreferencesProvider } from "@/components/preferences";
import { PendingInputPanel } from "@/components/pending-input";
import { useVisualViewport } from "@/hooks/use-visual-viewport";
import type { PendingInput } from "@/lib/api";
import "virtual:native-style.css";
import "@/index.css";

const request: PendingInput = {
  key: "fixture:worker:request",
  environmentId: "fixture",
  threadId: "worker",
  requestId: "request",
  schemaHash: "synthetic-schema",
  title: "Plan the mobile question form",
  projectTitle: "Synthetic project",
  status: "pending",
  firstSeenAt: "2026-10-19T00:00:00Z",
  questions: [
    {
      id: "choice",
      header: "Approach",
      question: "Which approach should the worker use for the mobile question form?",
      allowCustomAnswer: true,
      options: [
        {
          label: "Keep the form above the composer (Recommended)",
          value: " native value ",
          description:
            "Use a readable card with a scrollable question body and keep the action available while the keyboard is open.",
        },
        {
          label: "Use a separate view",
          description: "Open the question in its own screen before returning to the conversation.",
        },
        {
          label: "A long provider label",
          description:
            "LongUnbrokenProviderTextThatMustWrapWithoutWideningThePhoneQuestionFormOrHidingItsControls",
        },
      ],
    },
    {
      id: "parts",
      header: "Details",
      question: "Which details matter? Select all that apply.",
      multiSelect: true,
      allowCustomAnswer: false,
      options: [
        { label: "Touch-friendly choices", value: " touch " },
        { label: "Keyboard and focus behavior", value: "focus" },
      ],
    },
    {
      id: "text",
      header: "Notes",
      question: "What should the worker know before continuing?",
      options: [],
      initialAnswer: "  Keep this exact draft.\n",
      allowCustomAnswer: true,
    },
  ],
};

function NativeFixture({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => {
    const node = host.current!;
    const root = createRoot(node);
    const observer = new MutationObserver(() => {
      const element = node.querySelector("[data-tot-agent-slot]");
      if (element) {
        setSlot(element);
        observer.disconnect();
      }
    });
    observer.observe(node, { childList: true, subtree: true });
    root.render(<NativeComposerBoundary />);
    return () => {
      observer.disconnect();
      root.unmount();
    };
  }, []);
  return (
    <>
      <div ref={host} />
      {slot && createPortal(children, slot)}
    </>
  );
}

function Fixture() {
  useVisualViewport();
  const [requests, setRequests] = useState([request]);
  const [mode, setMode] = useState("success");
  const [payload, setPayload] = useState("No answer submitted");
  const store = useMemo(() => {
    const value = new TotStore(),
      snapshot = value.getState();
    const next = {
      ...snapshot,
      pendingInputs: requests,
      agents: {
        agents: [
          {
            threadId: "worker",
            title: "0.4.0-alpha.4 · Plan the mobile question form",
            targetVersion: "0.4.0-alpha.4",
            projectId: null,
            projectTitle: "Synthetic project",
            providerInstanceId: "synthetic",
            driverKind: "codex",
            model: "fixture",
            status: "running",
            updatedAt: null,
            startedAt: null,
            requestedAt: null,
            runId: "synthetic-run",
            parentThreadId: null,
            ownedByTot: true,
          },
        ],
        paused: [],
        errors: [],
        projectActivity: undefined,
      },
    };
    value.getState = () => next;
    return value;
  }, [requests]);
  const native = new URLSearchParams(location.search).has("native");
  // Only this page's synthetic requests are handled. Nothing reaches a Tot/T3 API.
  window.fetch = async (input, init) => {
    const path = String(input);
    if (path.startsWith("/api/agent?"))
      return Response.json({
        thread: {
          threadId: "worker",
          title: "Plan the mobile question form",
          projectId: "synthetic",
          status: "completed",
          latestRunId: "synthetic-run",
        },
        recentRuns: [{ runId: "synthetic-run", status: "completed" }],
        items: [
          {
            itemId: "synthetic-report",
            position: 1,
            type: "assistant_message",
            createdBy: "agent",
            runId: "synthetic-run",
            text: "Synthetic project · Mobile questions · result · local-review\nThe local UI work is ready for review. Shipment remains separate.",
          },
        ],
        hasMore: false,
        historyBefore: null,
        artifacts: [],
      });
    if (path === "/api/pending-input") {
      setRequests((current) =>
        current.map((item) => ({ ...item, status: "pending", error: null })),
      );
      return Response.json({});
    }
    if (path !== "/api/pending-input/answer") throw Error("This fixture blocks network requests.");
    setPayload(String(init?.body));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (mode === "error") {
      setRequests((current) =>
        current.map((item) => ({
          ...item,
          status: "unverified",
          error: "Synthetic connection failure. Check the question before retrying.",
        })),
      );
      return Response.json(
        { error: "Synthetic connection failure. Draft retained." },
        { status: 503 },
      );
    }
    setRequests([]);
    return Response.json({ status: mode === "resolved" ? "resolved" : "answered", sequence: 42 });
  };
  if (new URLSearchParams(location.search).has("agent"))
    return (
      <TotStoreContext value={store}>
        <PreferencesProvider saved={{}}>
          <div className="tot-viewport flex flex-col">
            <AgentThreadView
              agent={store.getState().agents!.agents[0]}
              onBack={() => {}}
              environmentKey="synthetic"
            />
          </div>
        </PreferencesProvider>
      </TotStoreContext>
    );
  return (
    <TotStoreContext value={store}>
      <PreferencesProvider saved={{}}>
        <div className="tot-viewport flex flex-col bg-background text-foreground">
          <div className="flex flex-wrap items-center gap-2 p-3 text-xs">
            <label>
              Fixture response{" "}
              <select
                aria-label="Fixture response"
                value={mode}
                onChange={(e) => setMode(e.target.value)}
              >
                <option value="success">Success</option>
                <option value="error">Error</option>
                <option value="resolved">Resolved elsewhere</option>
              </select>
            </label>
            <button onClick={() => setRequests([request])}>Restore question</button>
            <button onClick={() => setRequests([])}>Resolve elsewhere</button>
            <output className="sr-only" aria-label="Synthetic answer payload">
              {payload}
            </output>
          </div>
          <div className="flex-1" />
          <div
            data-fixture-dock
            className={`mx-auto flex min-h-0 w-full max-w-3xl flex-col px-2 pb-2 ${native ? "absolute inset-x-0 bottom-0" : ""}`}
            style={native ? undefined : { maxHeight: "calc(100% - 5rem)" }}
          >
            {native ? (
              <NativeFixture>
                <PendingInputPanel requests={requests} onChanged={async () => {}} />
                <RunningAgents projects={[]} onOpen={() => {}} onChanged={async () => {}} native />
              </NativeFixture>
            ) : (
              <>
                <PendingInputPanel requests={requests} onChanged={async () => {}} />
                <div
                  className="mt-2 shrink-0 rounded-xl border bg-background p-3"
                  data-fixture-composer
                >
                  <label className="text-sm">
                    Conversation composer
                    <textarea
                      aria-label="Conversation composer"
                      className="block h-11 w-full text-base"
                      placeholder="Synthetic composer"
                    />
                  </label>
                </div>
              </>
            )}
          </div>
        </div>
      </PreferencesProvider>
    </TotStoreContext>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
