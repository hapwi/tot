import { useEffect, useState, useSyncExternalStore } from "react";
import { TerminalIcon, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getJson, post } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";

type Session = {
  terminalId: string;
  threadId: string;
  name: string;
  owner: string;
  project: string | null;
  status: string;
  exitCode: number | null;
};
type Sessions = { terminals: Session[]; canStop: boolean };

const activeCount = (data: Sessions) =>
  data.terminals.filter((row) => row.status === "running" || row.status === "starting").length;

function HostTerminalsMenu() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number>();
  const [data, setData] = useState<Sessions>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function load() {
      clearTimeout(timer);
      if (document.hidden || loading || controller.signal.aborted) return;
      loading = true;
      try {
        const next = await getJson<Sessions | { runningCount: number }>(
          open ? "/api/terminals" : "/api/terminals?count=1",
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          // Older hosts return the full list for either request.
          setCount("runningCount" in next ? next.runningCount : activeCount(next));
          if (open && "terminals" in next) setData(next);
          setError("");
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setCount(undefined);
          setData(undefined);
          setError(e instanceof Error ? e.message : "Could not load terminals.");
        }
      } finally {
        loading = false;
        if (!controller.signal.aborted && !document.hidden)
          timer = setTimeout(load, open ? 5000 : 30000);
      }
    }
    document.addEventListener("visibilitychange", load);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [open, refresh]);
  async function stop(row: Session) {
    setBusy(row.terminalId);
    try {
      await post("/api/terminals/stop", { threadId: row.threadId, terminalId: row.terminalId });
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stop terminal.");
    } finally {
      setBusy("");
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="floating"
          size="floating"
          aria-label={count == null ? "Agent terminals" : `Agent terminals, ${count} running`}
          title={count == null ? "Agent terminals" : `Agent terminals · ${count} running`}
          className="relative"
        >
          <TerminalIcon />
          {count != null && count > 0 && (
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
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh terminals"
            onClick={() => setRefresh((n) => n + 1)}
          >
            <RefreshCwIcon />
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="max-h-80 overflow-y-auto">
          {data?.terminals.map((row) => (
            <div
              key={row.terminalId}
              className="flex items-center gap-3 border-b px-3 py-2 last:border-0"
            >
              <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{row.name}</div>
                <div
                  className="truncate text-xs text-muted-foreground"
                  title={[row.project, row.owner].filter(Boolean).join(" · ")}
                >
                  {[row.project, row.owner].filter(Boolean).join(" · ")}
                </div>
                <div className="text-xs capitalize text-muted-foreground">
                  {row.status}
                  {row.exitCode != null && ` · Exit ${row.exitCode}`}
                </div>
              </div>
              {data.canStop && (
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
          ))}
          {(!data || !data.terminals.length) && !error && (
            <p role="status" className="px-3 py-3 text-xs text-muted-foreground">
              {data ? "No agent terminals." : "Loading terminals…"}
            </p>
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
