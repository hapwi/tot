// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDirectChat } from "./chat-context";
import { useAgentList, useAgentsError, useDiscoveryProjects } from "@/state/selectors";
import { ProviderIcon } from "@/components/provider-icon";
import { ProjectFavicon } from "@/components/agent-task";
import { usePreferences } from "@/components/preferences";
import { providerLabel } from "@/lib/provider-label";
import { backgroundActivity, type BackgroundActivityItem } from "@/lib/chat/background-activity";
import { cn } from "@/lib/utils";
import { ActivityPresentation } from "@/lib/chat/activity-presentation";

const subscribeNothing = () => () => {};
const noChat = () => null;

/** Subscriptions live here, so activity never ticks or re-renders the shell or editor. */
export function BackgroundActivity() {
  const session = useDirectChat();
  const chat = useSyncExternalStore(
    session?.thread.subscribe ?? subscribeNothing,
    session?.thread.getState ?? noChat,
    session?.thread.getState ?? noChat,
  );
  const agents = useAgentList();
  const projects = useDiscoveryProjects();
  const agentsError = useAgentsError();
  const { animate, prefs } = usePreferences();
  const projection = chat?.projection;
  const run = projection?.runs.findLast((item) =>
    ["queued", "preparing", "starting", "running", "waiting"].includes(item.status),
  );
  const provider = projection?.providerThreads.find((item) => item.id === run?.providerThreadId);
  const name = prefs.nickname.trim() || "Tot";
  const rows = backgroundActivity({
    children: projection?.subagents ?? [],
    agents,
    projects,
    chatEnvironmentId: session?.environmentId,
    latestRunId: projection?.runs.at(-1)?.id,
    chatLive: chat?.status === "live",
    agentsLive: !agentsError,
    coordinator: run ? {
      id: session!.thread.threadId,
      title: name,
      driver: typeof provider?.driver === "string" ? provider.driver : null,
      model: run.modelSelection.model,
      status: run.status,
      request: projection?.messages.find((item) => item.id === run.userMessageId)?.text ?? "",
      latest: projection?.turnItems.some((item) =>
        item.runId === run.id && item.type === "compaction" && item.status === "running")
        ? { type: "compaction", status: "running" } : undefined,
    } : undefined,
  });
  return <BackgroundActivityCards rows={rows} animate={animate} name={name} />;
}

export function BackgroundActivityCards({
  rows,
  animate,
  name,
}: {
  rows: BackgroundActivityItem[];
  animate: boolean;
  name: string;
}) {
  const [presentation] = useState(() => new ActivityPresentation());
  const [shown, setShown] = useState(rows);
  const latest = useRef(rows);
  latest.current = rows;
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      setShown(presentation.update(latest.current, Date.now()));
      const deadline = presentation.nextRemoval();
      if (deadline !== null) timer = setTimeout(update, Math.max(0, deadline - Date.now()));
    };
    update();
    return () => clearTimeout(timer);
  }, [rows, presentation]);
  if (!shown.length) return null;
  return (
    <section aria-label="Background activity" data-slot="background-activity" className="contents">
      <ul className="contents">
        {shown.map((row) => (
          <ActivityCard key={row.id} row={row} animate={animate} name={name} />
        ))}
      </ul>
    </section>
  );
}

function ActivityCard({
  row,
  animate,
  name,
}: {
  row: BackgroundActivityItem;
  animate: boolean;
  name: string;
}) {
  const label = row.label;
  const card = useRef<HTMLLIElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [cardWidth, setCardWidth] = useState<number>();
  useLayoutEffect(() => {
    let current = true;
    const update = () => {
      if (!current || !card.current || !measure.current) return;
      const style = getComputedStyle(card.current);
      const iconWidth = card.current.querySelector("[data-activity-icon]")?.getBoundingClientRect().width ?? 14;
      const next = Math.ceil(
        measure.current.getBoundingClientRect().width +
          iconWidth +
          parseFloat(style.columnGap) +
          parseFloat(style.paddingLeft) +
          parseFloat(style.paddingRight) +
          parseFloat(style.borderLeftWidth) +
          parseFloat(style.borderRightWidth),
      );
      setCardWidth((value) => (value === next ? value : next));
    };
    update();
    void document.fonts.ready.then(update);
    return () => {
      current = false;
    };
  }, [label]);
  return (
    <li
      ref={card}
      style={{
        width: cardWidth,
        transition: animate && !row.attention ? "width 200ms ease-in-out" : "none",
      }}
      className="tot-activity-card relative inline-flex h-7 max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2 text-[11px] motion-reduce:transition-none!"
      data-motion={animate ? "on" : "off"}
      title={[row.title, row.model, row.detail].filter(Boolean).join("\n")}
    >
      <span data-activity-icon className="inline-flex size-3.5 shrink-0 items-center justify-center">
        {row.project ? <ProjectFavicon project={row.project} className="size-3.5" /> : <ProviderIcon
          driverKind={row.driver}
          label={providerLabel(row.driver)}
          className="size-3.5"
        />}
      </span>
      <span
        role="status"
        aria-label={`${name}, ${row.title}: ${label}`}
        className={cn("min-w-0", row.attention ? "text-(--tot-waiting)" : "text-foreground/80")}
      >
        <span
          ref={measure}
          className={cn("block w-max whitespace-nowrap", !row.attention && "tot-activity-text")}
          data-motion={row.spinning && animate ? "on" : "off"}
        >
          {label}
        </span>
      </span>
    </li>
  );
}
