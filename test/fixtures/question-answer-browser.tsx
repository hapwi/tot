import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PendingInputPanel } from "../../web/src/components/pending-input";
import type { PendingInput } from "../../web/src/lib/api";
import "../../web/src/index.css";

const kind = new URLSearchParams(location.search).get("question");
const choice = {
  id: "answer",
  header: "Scope",
  question: "Which option?",
  options: [
    { label: "One", value: "one" },
    { label: "Two", value: "two" },
  ],
};
const request: PendingInput = {
  key: "isolated-question",
  requestId: "request",
  schemaHash: "fixture-schema",
  environmentId: "fixture",
  threadId: "worker",
  firstSeenAt: "2026-11-02T00:00:00Z",
  title: "Question delivery fixture",
  status: "pending",
  questions:
    kind === "single"
      ? [choice]
      : kind === "multi"
        ? [{ ...choice, multiSelect: true }]
        : kind === "flow"
          ? [
              { ...choice, id: "first" },
              { ...choice, id: "second", question: "And the second?" },
            ]
          : [
              {
                id: "answer",
                header: "Scope",
                question: "What should change?",
                options: [],
                initialAnswer: "Keep the scope.",
              },
            ],
};

function Fixture() {
  const repeat = location.search.includes("repeat") || location.search.includes("stale-refresh");
  const [requests, setRequests] = useState(
    repeat
      ? [request, { ...request, key: "second-question", requestId: "second-request" }]
      : [request],
  );
  const [mounted, setMounted] = useState(true);
  const refreshes = useRef(0);
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <button onClick={() => setMounted(!mounted)}>Toggle panel</button>
      {mounted && (
        <PendingInputPanel
          requests={requests}
          onChanged={async () => {
            document.documentElement.dataset.nativeAcknowledged = String(performance.now());
            const refresh = ++refreshes.current;
            const stale = location.search.includes("stale-refresh") && refresh === 1;
            const late = location.search.includes("late-refresh-error");
            await new Promise((resolve) => setTimeout(resolve, stale ? 1500 : late ? 4500 : 500));
            if (stale || late) throw Error("Delayed refresh unavailable");
            if (location.search.includes("refresh-error")) throw Error("Refresh unavailable");
            if (!repeat) setRequests([]);
          }}
        />
      )}
      <label>
        Main chat draft
        <input aria-label="Main chat draft" className="block border p-2" />
      </label>
    </main>
  );
}

localStorage.clear();
createRoot(document.getElementById("root")!).render(<Fixture />);
