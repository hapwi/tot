import { useState, useSyncExternalStore } from "react";
import { TerminalIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { post } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";

import { useAgentList, useStoreSelector } from "@/state/selectors";
import type { AgentTerminalSummary } from "../../../src/shared/agent-terminal-summary.ts";

function HostTerminalsMenu() {
  const data = useStoreSelector((state) => state.terminals);
  const agents = useAgentList();
  const rows = data?.terminals ?? [];
  const count = rows.filter((row) => row.status === "running" || row.status === "starting").length;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  async function stop(row: AgentTerminalSummary) {
    setError("");
    setBusy(row.terminalId);
    try {
      await post("/api/terminals/stop", { threadId: row.threadId, terminalId: row.terminalId });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stop terminal.");
    } finally {
      setBusy("");
    }
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="floating"
          size="floating"
          aria-label={`Agent terminals, ${count} running`}
          title={`Agent terminals · ${count} running`}
          className="relative"
        >
          <TerminalIcon />
          {count > 0 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-center text-ui-2xs leading-4 font-medium text-primary-foreground tabular-nums"
            >
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Agent terminals"
        className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      >
        <div className="flex h-10 items-center justify-between border-b px-3">
          <span className="text-sm font-medium">Terminals</span>
          {count > 0 && <span className="text-xs text-muted-foreground">{count} running</span>}
        </div>
        {error && (
          <p role="alert" className="px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="max-h-80 overflow-y-auto">
          {rows.map((row) => {
            const owner = agents.find((agent) => agent.threadId === row.threadId);
            const location = row.cwd.split(/[\\/]/).filter(Boolean).at(-1);
            const label = [...new Set([location, owner?.title].filter(Boolean))].join(" · ");
            return (
              <div
                key={JSON.stringify([row.threadId, row.terminalId])}
                className="flex items-center gap-3 border-b px-3 py-2 last:border-0"
              >
                <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{row.name}</div>
                  <div className="truncate text-xs text-muted-foreground" title={label}>
                    {label}
                  </div>
                  <div className="text-xs capitalize text-muted-foreground">
                    {row.status}
                    {row.exitCode != null && ` · Exit ${row.exitCode}`}
                  </div>
                </div>
                {data?.canStop && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!!busy}
                    aria-label={`Close ${row.name}`}
                    onClick={() => void stop(row)}
                  >
                    {busy === row.terminalId
                      ? "Closing…"
                      : row.status === "running" || row.status === "starting"
                        ? "Stop"
                        : "Close"}
                  </Button>
                )}
              </div>
            );
          })}
          {!rows.length && !error && (
            <div className="flex flex-col items-center gap-2 px-5 py-6 text-center">
              <span className="rounded-lg bg-muted p-2.5 text-muted-foreground">
                <TerminalIcon className="size-4" />
              </span>
              <p className="text-sm font-medium">No running agent terminals</p>
              <p className="text-xs text-muted-foreground">
                Terminals Tot starts will appear here.
              </p>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function AgentTerminalsMenu() {
  const host = useSyncExternalStore(subscribeMachines, machineEpoch);
  return <HostTerminalsMenu key={host} />;
}
