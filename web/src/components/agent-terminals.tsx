import { useEffect, useState } from "react";
import { TerminalIcon, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getJson, post } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";
import { useSyncExternalStore } from "react";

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

function TerminalList() {
  const [data, setData] = useState<Sessions>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await getJson<Sessions>("/api/terminals", { signal: controller.signal });
        if (!controller.signal.aborted) {
          setData(next);
          setError("");
        }
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Could not load terminals.");
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 5000);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);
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
    <>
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
    </>
  );
}
export function AgentTerminalsMenu() {
  const [open, setOpen] = useState(false);
  const host = useSyncExternalStore(subscribeMachines, machineEpoch);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="floating"
          size="floating"
          aria-label="Agent terminals"
          title="Agent terminals"
        >
          <TerminalIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Agent terminals"
        className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      >
        {open && <TerminalList key={host} />}
      </PopoverContent>
    </Popover>
  );
}
