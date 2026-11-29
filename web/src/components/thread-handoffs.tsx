import { useContext, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { confirmedStop } from "@/lib/confirmed-stop";
import { post } from "@/lib/api";
import { useStoreSelector } from "@/state/selectors";
import type { ChatRpc } from "@/lib/chat/rpc";
import type { ChatMethods } from "../../../src/shared/chat-contracts.ts";
import type { ChatSubagent } from "../../../src/chat/contracts.ts";

const labels: Record<ChatSubagent["status"], string> = {
  idle: "Queued",
  pending: "Starting",
  running: "Running",
  waiting: "Waiting",
  completed: "Complete",
  failed: "Failed",
  cancelled: "Stopped",
  interrupted: "Stopped",
};
const active = new Set(["pending", "running", "waiting"]);

type Run = ChatMethods["orchestration.handoffRuns"]["output"][number];
const runLabels: Record<Run["status"], string> = {
  preparing: "Starting", starting: "Starting", queued: "Queued", running: "Running", waiting: "Waiting",
  completed: "Complete", interrupted: "Stopped", cancelled: "Stopped", failed: "Failed", rolled_back: "Rolled back",
};
const liveStatus = (run: Run) => ["preparing", "starting", "running", "waiting"].includes(run.status);

export function ThreadHandoffs({
  rpc,
  environmentId,
  threadId,
  liveRunId,
  runId,
  tasks,
  canStop,
}: {
  rpc: ChatRpc;
  environmentId: string;
  threadId: string;
  liveRunId?: string;
  runId?: string;
  tasks: readonly ChatSubagent[];
  canStop: boolean;
}) {
  const navigation = useContext(LocalNavigationContext);
  const [open, setOpen] = useState(false);
  const [stop, setStop] = useState<{ runId: string; tasks?: ChatSubagent[] } | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const liveAgents = useStoreSelector((state) => (open ? state.agents?.agents : undefined));
  const handoffs = tasks.filter((task) => task.origin === "app_owned").slice(-8);
  const lookup = JSON.stringify(handoffs.filter((task) => active.has(task.status) || task.status === "idle").map((task) => task.id));
  const [read, setRead] = useState<{ key: string; runs: Run[] } | null>(null);
  const key = JSON.stringify([environmentId, threadId, lookup]);
  useEffect(() => {
    if (!open || lookup === "[]") return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const taskIds: string[] = JSON.parse(lookup);
    const refresh = async () => {
      try {
        const runs = await rpc.request("orchestration.handoffRuns", { threadId, taskIds });
        if (!current) return;
        setRead({ key, runs });
        if (runs.some((run) => liveStatus(run) || run.status === "queued") || runs.length < taskIds.length)
          timer = setTimeout(refresh, 10000);
      } catch {
        if (current) setRead({ key, runs: [] });
      }
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [open, rpc, key, lookup, threadId]);
  const runs = read?.key === key ? read.runs : undefined;
  const canStopTask = (task: ChatSubagent) => {
    const run = runs?.find((row) => row.taskId === task.id);
    return active.has(task.status) && run?.ownsRun && liveStatus(run);
  };
  const related = handoffs.filter((task) => task.runId === runId && canStopTask(task)).slice(-6);
  const confirm = (exactRun: string, tasks?: ChatSubagent[]) => {
    setOpen(false);
    setNotice(null);
    setStop({ runId: exactRun, tasks });
  };
  const submit = async () => {
    if (!stop || pending) return;
    setPending(true);
    const target = { threadId, runId: stop.runId, environmentId };
    try {
      if (stop.tasks) {
        const result = await post<{ outcomes: { status: string; error?: string }[] }>(
          "/api/agent/stop-handoffs",
          { ...target, taskIds: stop.tasks.map((task) => task.id) },
        );
        const failed = result.outcomes.filter((item) => item.status === "unconfirmed");
        setNotice(
          failed.length
            ? `${failed.length} stop requests could not be confirmed. ${failed[0]?.error ?? ""}`
            : result.outcomes.some((item) => item.status === "pending")
              ? "Stop requested. The task status will update when it is confirmed."
              : "Selected handoffs have stopped or already finished.",
        );
      } else {
        await confirmedStop("/api/agent/stop", { ...target, stopMode: "stop" });
        setNotice("This run has stopped.");
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The stop could not be confirmed.");
    } finally {
      setPending(false);
    }
  };

  if (!handoffs.length && !liveRunId && !stop) return null;
  return (
    <>
      {handoffs.length > 0 && (
        <Popover open={open} onOpenChange={(next) => { setRead(null); setOpen(next); }}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="xs">
              Handoffs · {handoffs.length}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label="Task handoffs"
            className="max-h-80 w-80 max-w-[calc(100vw-2rem)] gap-1.5 overflow-y-auto"
          >
            {handoffs.map((task) => {
              const title = task.title || "Delegated task";
              const predecessor = task.predecessorTaskId;
              const live = liveAgents?.find(
                (agent) =>
                  agent.threadId === task.childThreadId && agent.environmentId === environmentId,
              );
              const run = runs?.find((row) => row.taskId === task.id);
              let status = labels[task.status];
              if (active.has(task.status) || task.status === "idle") {
                if (!run) status = runs ? "Status unavailable" : "Checking…";
                else if (run.status === "queued" && run.held) status = "On hold";
                else if (liveStatus(run) && live?.runId === run.runId && live.attention) status = "Waiting for you";
                else status = runLabels[run.status];
              }
              return (
                <details key={task.id} className="rounded-md border px-2.5 py-1.5">
                  <summary className="cursor-pointer text-xs">
                    <span className="font-medium">{title}</span>
                    <span className="ml-2 text-muted-foreground">{status}</span>
                  </summary>
                  {task.runId !== runId && (
                    <p className="mt-1 text-xs text-muted-foreground">Earlier request</p>
                  )}
                  {predecessor && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Builds on{" "}
                      {tasks.find((earlier) => earlier.id === predecessor)?.title ||
                        "an earlier worker's commit"}
                      .
                    </p>
                  )}
                  {(task.result || task.progress) && (
                    <p className="mt-1 whitespace-pre-wrap break-words text-xs">
                      {(task.result || task.progress)?.slice(0, 1600)}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {task.childThreadId && navigation && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setOpen(false);
                          navigation.thread(task.childThreadId!, environmentId);
                        }}
                      >
                        Open task
                      </Button>
                    )}
                    {canStop && task.runId && task.childThreadId && canStopTask(task) && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => confirm(task.runId!, [task])}
                      >
                        Stop handoff
                      </Button>
                    )}
                  </div>
                </details>
              );
            })}
            {canStop && runId && related.length > 1 && (
              <Button variant="outline" size="xs" onClick={() => confirm(runId, related)}>
                Stop {related.length} active handoffs
              </Button>
            )}
          </PopoverContent>
        </Popover>
      )}
      {canStop && liveRunId && (
        <Button variant="ghost" size="xs" onClick={() => confirm(liveRunId)}>
          Stop run
        </Button>
      )}
      <Dialog
        open={stop !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setStop(null);
        }}
      >
        <DialogContent showCloseButton={!pending}>
          <DialogTitle>{stop?.tasks ? "Stop handoffs?" : "Stop this run?"}</DialogTitle>
          <DialogDescription>
            {stop?.tasks
              ? "The handoffs below will stop. The parent and other assignments can continue."
              : "This stops the selected run and ends its pending result delivery. Handoffs have separate stop controls."}
          </DialogDescription>
          {stop?.tasks && (
            <ul className="list-disc space-y-1 pl-4 text-xs">
              {stop.tasks.map((task) => (
                <li key={task.id}>{task.title || "Delegated task"}</li>
              ))}
            </ul>
          )}
          {notice && (
            <p role="status" className="text-xs">
              {notice}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setStop(null)}>
              {notice ? "Close" : "Keep working"}
            </Button>
            <Button variant="destructive" disabled={pending} onClick={() => void submit()}>
              {pending ? "Stopping…" : notice ? "Check stop" : "Stop selected work"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
