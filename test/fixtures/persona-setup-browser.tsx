import { useState } from "react";
import { createRoot } from "react-dom/client";
import { directTimelineRows } from "../../web/src/lib/chat/timeline-rows";
import { PersonaSetupReply } from "../../web/src/components/chat/persona-setup";
import { Markdown } from "../../web/src/components/markdown";
import type { Projection } from "../../web/src/lib/chat/projection";
import "../../web/src/index.css";

const persona = {
  id: "code-reviewer",
  name: "Code Reviewer",
  instructions: "Review code for defects.",
};
const user = {
  id: "request",
  messageId: "request",
  type: "user_message",
  runId: "creating",
  text: "Create a coding persona",
  startedAt: "2026-11-11T10:00:00Z",
};
const progress = {
  id: "progress",
  messageId: "progress",
  type: "assistant_message",
  runId: "creating",
  text: "I’ll create a coding persona.",
  streaming: true,
};
const draft = {
  id: "draft",
  messageId: "draft",
  type: "assistant_message",
  runId: "creating",
  text: "Review this persona draft before I save it. It reviews code for bugs and security risks. Confirm?",
  streaming: false,
};
const confirm = {
  id: "confirm",
  messageId: "confirm",
  type: "user_message",
  runId: "saving",
  text: "Yes, save it",
};
const save = {
  id: "save",
  type: "dynamic_tool",
  toolName: "mcp__tot__tot_act_as",
  runId: "saving",
  status: "completed",
  input: JSON.stringify({ action: "save", id: persona.id }),
  output: JSON.stringify({ structuredContent: persona }),
};
const done = {
  id: "done",
  messageId: "done",
  type: "assistant_message",
  runId: "saving",
  text: "Created **Code Reviewer**. It reviews code for bugs, security risks and maintainability.",
  streaming: false,
};
function App() {
  const [stage, setStage] = useState("creating");
  (window as unknown as { advanceSetup: (value: string) => void }).advanceSetup = setStage;
  const items =
    stage === "creating"
      ? [user, progress]
      : stage === "review"
        ? [user, progress, draft]
        : stage === "failed"
          ? [
              user,
              progress,
              draft,
              confirm,
              { ...save, status: "failed" },
              { ...done, text: "The persona could not be saved." },
            ]
          : [user, progress, draft, confirm, save, done];
  const projected = items.map((item, position) => ({
    item,
    position,
    sourceThreadId: "fixture",
    sourceItemId: item.id,
    visibility: "local",
  })) as Projection["visibleTurnItems"];
  const rows = directTimelineRows(projected);
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      {rows.map((row) =>
        row.kind === "message" && row.setup && row.row.item.type === "assistant_message" ? (
          <PersonaSetupReply key={row.key} setup={row.setup}>
            <Markdown text={row.row.item.text} />
          </PersonaSetupReply>
        ) : null,
      )}
      <textarea
        aria-label="Main draft"
        defaultValue="Retained draft"
        className="rounded-lg border p-3"
      />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
