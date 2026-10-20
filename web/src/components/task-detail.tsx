import { useContext } from "react";
import { ListChecksIcon, MessageCircleIcon, PaperclipIcon } from "lucide-react";
import type { WorkSummaryItem } from "@/lib/api";
import { providerLabel } from "@/lib/provider-label";
import { taskReference, taskWorking, taskStatus } from "@/lib/task-presentation";
import { LocalNavigationContext } from "@/components/workbench/local-navigation";
import { SurfaceHeader } from "@/components/workbench/surface-header";
import { StateMark } from "@/components/work-summary";
import { ProviderIcon } from "@/components/provider-icon";
import { ProjectFavicon } from "@/components/agent-task";
import { useDiscoveryProjects, useAgentList } from "@/state/selectors";
import { Button } from "@/components/ui/button";

export function TaskDetail({ task }: { task: WorkSummaryItem }) {
  const navigation = useContext(LocalNavigationContext);
  const agents = useAgentList();
  const threads = task.threads.map((thread) => {
    const known = agents.find((agent) => agent.threadId === thread.threadId);
    return {
      ...thread,
      title: thread.title || known?.title || "Worker thread",
      driverKind: thread.provider?.driverKind ?? known?.driverKind ?? null,
      providerName:
        thread.provider?.name ??
        (known?.driverKind ? providerLabel(known.driverKind) : "Provider not reported"),
      model: thread.model ?? known?.model,
    };
  });
  const project = useDiscoveryProjects().find((item) => item.id === task.projectId);
  const attach = () => {
    window.dispatchEvent(new CustomEvent("tot-task-reference", { detail: taskReference(task) }));
    window.dispatchEvent(new Event("tot-close-native-panel"));
  };
  return (
    <article className="flex h-full min-h-0 flex-col" aria-label={task.title}>
      <SurfaceHeader
        title={task.title}
        actions={
          <Button variant="ghost" size="sm" onClick={attach}>
            <PaperclipIcon data-icon="inline-start" />
            Discuss task
          </Button>
        }
      />
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <StateMark state={taskStatus(task)} />
          <span>{task.label}</span>
          {taskWorking(task) && !["working", "checking"].includes(taskStatus(task)) && (
            <>
              <StateMark state="working" />
              <span>Working</span>
            </>
          )}
          <ProjectFavicon project={project} className="ml-auto size-4" />
          <span>{task.project || "Workspace"}</span>
        </div>
        {task.reason && <p>{task.reason}</p>}
        {(task.activity || task.progress) && (
          <p className="text-muted-foreground">{task.activity || task.progress}</p>
        )}
        {task.next && <p className="text-muted-foreground">{task.next}</p>}
        {task.nextWake && (
          <p className="text-muted-foreground">
            Next check{" "}
            {new Date(task.nextWake.at).toLocaleString([], { timeZone: task.nextWake.timeZone })} ·{" "}
            {task.nextWake.timeZone}. {task.nextWake.reason}
          </p>
        )}
        {task.asked && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">Your request</summary>
            <p className="mt-2 whitespace-pre-wrap">{task.asked}</p>
          </details>
        )}
        {task.remaining.length > 0 && (
          <ul className="space-y-2">
            {task.remaining.map((item, index) => (
              <li key={index} className="flex items-start gap-2">
                <ListChecksIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <span>
                  {item.title}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {item.gate.replaceAll("-", " ")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {task.threads.length > 0 && (
          <section aria-label="Worker threads" className="space-y-1">
            <h3 className="text-xs font-medium text-muted-foreground">Threads</h3>
            {threads.map((thread) => (
              <button
                key={thread.threadId}
                type="button"
                onClick={() => navigation?.thread(thread.threadId)}
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                <MessageCircleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{thread.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[thread.providerName, thread.model, thread.status.replaceAll("_", " ")]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <ProviderIcon
                  driverKind={thread.driverKind}
                  label={thread.providerName}
                  className="size-4"
                />
              </button>
            ))}
          </section>
        )}
        {task.pullRequests.length > 0 && (
          <section aria-label="Pull requests" className="space-y-2">
            <h3 className="text-xs font-medium text-muted-foreground">Pull requests</h3>
            {task.pullRequests.map((pr) => (
              <a
                key={pr.id}
                className="block rounded-md text-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                href={pr.url}
                target="_blank"
                rel="noreferrer"
              >
                {pr.title || `${pr.repository} #${pr.number}`}
                <span className="ml-2 text-xs text-muted-foreground">{pr.state}</span>
              </a>
            ))}
          </section>
        )}
        {task.shipments.length > 0 && (
          <section aria-label="Versions" className="space-y-2">
            <h3 className="text-xs font-medium text-muted-foreground">Versions</h3>
            {task.shipments.map((shipment, index) => (
              <p key={index}>
                {shipment.commitUrl ? (
                  <a
                    href={shipment.commitUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    {shipment.version || "Recorded delivery"}
                  </a>
                ) : (
                  shipment.version || "Recorded delivery"
                )}
                <span className="ml-2 text-xs text-muted-foreground">
                  {shipment.shippedAt ? "Shipped" : "Not shipped"}
                </span>
              </p>
            ))}
          </section>
        )}
        {task.result && <p className="whitespace-pre-wrap">{task.result}</p>}
      </div>
    </article>
  );
}
