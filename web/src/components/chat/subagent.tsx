import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { useDirectChat } from "./chat-context";
import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import type { TurnItem } from "@/lib/chat/projection";
import { ProviderIcon } from "@/components/provider-icon";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";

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
  const model = child?.modelSelection?.model ?? child?.model;
  const provider = child?.providerInstanceId ?? item.providerInstanceId;
  const options = child?.modelSelection?.options
    ?.map((option) => `${option.id}: ${String(option.value)}`)
    .join(", ");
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
    <details className="group my-2 min-w-0 rounded-lg border border-border/60 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <ProviderIcon driverKind={child?.driver ?? item.driver} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="block truncate text-muted-foreground">
            {[model, options, provider, status].filter(Boolean).join(" · ")}
          </span>
        </span>
        {active && (
          <span role="status" aria-label={`${provider} subagent ${status}`}>
            <Spinner aria-hidden role="presentation" className="motion-reduce:animate-none" />
          </span>
        )}
        <ChevronRightIcon className="size-3.5 shrink-0 group-open:rotate-90" />
      </summary>
      <div className="flex min-w-0 flex-col gap-2 border-t border-border/60 px-3 py-2">
        {prompt && (
          <p className="whitespace-pre-wrap break-words text-muted-foreground">{prompt}</p>
        )}
        {progress && (
          <p role="status" className="whitespace-pre-wrap break-words">
            {progress}
          </p>
        )}
        {result && <Markdown text={result} />}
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
    </details>
  );
}
