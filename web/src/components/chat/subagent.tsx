import { useState } from "react";
import { ChevronRightIcon } from "@/components/icons";
import { useDirectChat } from "./chat-context";
import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import type { TurnItem } from "@/lib/chat/projection";
import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { isRecord } from "../../../../src/shared/json.ts";

const statusDots: Record<ChatSubagent["status"], string> = {
  idle: "bg-muted-foreground/60",
  pending: "bg-muted-foreground/60",
  running: "bg-primary",
  waiting: "bg-(--tot-waiting)",
  completed: "bg-(--tot-settled)",
  failed: "bg-destructive",
  cancelled: "bg-muted-foreground/60",
  interrupted: "bg-muted-foreground/60",
};

export function SubagentActivity({
  item,
  child,
}: {
  item: Extract<TurnItem, { type: "subagent" }>;
  child?: ChatSubagent;
}) {
  const session = useDirectChat();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = child?.status ?? item.status;
  const active = ["idle", "pending", "running", "waiting"].includes(status);
  const title = child?.title || item.title || child?.prompt || item.prompt || "Subagent";
  const prompt = child?.prompt ?? item.prompt;
  const progress = child?.progress ?? item.progress;
  const result = child?.result ?? item.result;
  const selectionModel = child?.modelSelection?.model;
  const model = typeof selectionModel === "string" ? selectionModel : child?.model;
  const driver = child?.driver ?? item.driver;
  const provider = child?.providerInstanceId ?? item.providerInstanceId;
  const rawOptions = child?.modelSelection?.options;
  const options = deriveSubagentActivityOptions(rawOptions);
  const stop = async () => {
    if (!session || !item.runId || stopping) return;
    setStopping(true);
    setError(null);
    try {
      await session.thread.dispatch({
        type: "subagent.stop",
        commandId: crypto.randomUUID(),
        threadId: session.thread.threadId,
        runId: item.runId,
        subagentId: item.subagentId,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The subagent could not be stopped.");
    } finally {
      setStopping(false);
    }
  };
  return (
    <details className="group my-2 min-w-0 overflow-hidden tot-card tot-card-interactive text-xs motion-reduce:transition-none">
      <SubagentActivityDetails sectionState={{ driver, title, model, provider, status }} />
      <SubagentActivityDetails2
        sectionState={{
          options,
          prompt,
          progress,
          result,
          active,
          session,
          item,
          stopping,
          stop,
          error,
        }}
      />
    </details>
  );
}

function deriveSubagentActivityOptions(rawOptions: unknown): string {
  return (
    Array.isArray(rawOptions)
      ? rawOptions.filter(isRecord).map((option) => [option.id, option.value])
      : isRecord(rawOptions)
        ? Object.entries(rawOptions)
        : []
  )
    .filter(
      ([id, value]) =>
        typeof id === "string" && ["string", "boolean", "number"].includes(typeof value),
    )
    .map(([id, value]) => `${id}: ${String(value)}`)
    .join(", ");
}

function SubagentActivityDetails({
  sectionState,
}: {
  sectionState: {
    driver: string;
    title: string;
    model: string | null | undefined;
    provider: string;
    status:
      | "cancelled"
      | "idle"
      | "pending"
      | "running"
      | "waiting"
      | "completed"
      | "failed"
      | "interrupted";
  };
}) {
  const { driver, title, model, provider, status } = sectionState;
  return (
    <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2 focus-ring [&::-webkit-details-marker]:hidden">
      <ProviderIcon driverKind={driver} className="size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
        <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
        {(model || (provider && provider !== driver)) && (
          <span className="flex min-w-0 shrink-0 gap-2 text-muted-foreground sm:max-w-[40%]">
            {model && <span className="min-w-0 truncate">{model}</span>}
            {provider && provider !== driver && provider !== model && (
              <span className="min-w-0 truncate">{provider}</span>
            )}
          </span>
        )}
      </span>
      <span
        role="status"
        className="flex shrink-0 items-center gap-1.5 rounded-md bg-background/60 px-2 py-0.5 text-muted-foreground"
      >
        <span aria-hidden="true" className="relative flex size-1.5">
          {status === "running" && (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/70 motion-reduce:hidden" />
          )}
          <span className={`relative inline-flex size-1.5 rounded-full ${statusDots[status]}`} />
        </span>
        <span className="capitalize">{status}</span>
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
      />
    </summary>
  );
}

function SubagentActivityDetails2({
  sectionState,
}: {
  sectionState: {
    options: ReturnType<typeof deriveSubagentActivityOptions>;
    prompt: string;
    progress: string | null | undefined;
    result: string | null;
    active: boolean;
    session: ReturnType<typeof useDirectChat>;
    item: Parameters<typeof SubagentActivity>[0]["item"];
    stopping: boolean;
    stop: () => Promise<void>;
    error: string | null;
  };
}) {
  const { options, prompt, progress, result, active, session, item, stopping, stop, error } =
    sectionState;
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-border/60 px-3 py-2.5">
      {options && <p className="break-words text-muted-foreground">{options}</p>}
      {prompt && <p className="whitespace-pre-wrap break-words text-muted-foreground">{prompt}</p>}
      {progress && (
        <p role="status" className="whitespace-pre-wrap break-words">
          {progress}
        </p>
      )}
      {result && <Markdown text={result} resultCards />}
      {active && session && item.runId && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={stopping}
          onClick={() => void stop()}
        >
          {stopping ? "Stopping…" : "Stop subagent"}
        </Button>
      )}
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
