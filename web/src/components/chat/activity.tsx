import { useEffect, useState } from "react";
import { ChevronRightIcon, WrenchIcon } from "lucide-react";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import { Markdown } from "@/components/markdown";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useDirectChat } from "./chat-context";

type Row = Projection["visibleTurnItems"][number];
const format = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : JSON.stringify(value, null, 2);
function Detail({ row }: { row: Row }) {
  const session = useDirectChat()!;
  const [full, setFull] = useState<TurnItem | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void session.thread.rpc
      .request("orchestration.getTurnItem", {
        threadId: row.sourceThreadId,
        itemId: row.sourceItemId,
      })
      .then((result) => {
        if (active) setFull(result.item as TurnItem | null);
      })
      .catch(() => {
        if (active) setError("Activity details could not load.");
      });
    return () => {
      active = false;
    };
  }, [session, row.sourceThreadId, row.sourceItemId, row.item.status]);
  useEffect(() => {
    if (row.item.type !== "command_execution" || !["running", "pending"].includes(row.item.status))
      return;
    const stream = session.thread.rpc.subscribe(
      "orchestration.subscribeCommandOutput",
      { threadId: row.sourceThreadId, itemId: row.sourceItemId },
      (frame) =>
        setOutput((previous) =>
          frame.kind === "replace" ? frame.text : (previous ?? "") + frame.text,
        ),
    );
    void stream.done.catch(() => setError("Live output is paused; the conversation is retained."));
    return () => stream.cancel();
  }, [session, row.sourceThreadId, row.sourceItemId, row.item.type, row.item.status]);
  const item = full ?? row.item;
  const text =
    "text" in item ? format(item.text) : item.type === "proposed_plan" ? item.markdown : "";
  const input = "input" in item ? format(item.input) : "";
  const result = output ?? ("output" in item ? format(item.output) : "");
  return (
    <div className="min-w-0 py-2 text-foreground">
      {text && <Markdown text={text} />}{" "}
      {input && (
        <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {input}
        </pre>
      )}
      {result && (
        <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {result}
        </pre>
      )}
      {!text && !input && !result && (
        <pre className="max-h-80 overflow-auto font-mono text-xs whitespace-pre-wrap break-words">
          {format(
            "changes" in item
              ? item.changes
              : "items" in item
                ? item.items
                : "questions" in item
                  ? item.questions
                  : (item.title ?? item.type.replaceAll("_", " ")),
          )}
        </pre>
      )}
      {error && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
function Entry({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1">
        {row.item.title ||
          (row.item.type === "dynamic_tool"
            ? row.item.toolName
            : row.item.type.replaceAll("_", " "))}{" "}
        <span className="text-muted-foreground/70">{row.item.status}</span>
      </summary>
      {open && <Detail row={row} />}
    </details>
  );
}
export function Activity({ rows }: { rows: Row[] }) {
  const [open, setOpen] = useState(false);
  const running = rows.some(({ item }) => ["running", "pending", "waiting"].includes(item.status));
  return (
    <div className="py-1 text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex max-w-full items-center gap-2 rounded-md py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {running ? <Spinner /> : <WrenchIcon className="size-3.5" />}
        <span>
          {running ? "Working" : `${rows.length} ${rows.length === 1 ? "activity" : "activities"}`}
        </span>
        <ChevronRightIcon className={cn("size-3.5", open && "rotate-90")} />
      </button>
      {open && (
        <div className="mt-1 space-y-2 border-l pl-3">
          {rows.map((row) => (
            <Entry key={`${row.sourceThreadId}:${row.sourceItemId}`} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}
