// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDirectChat } from "./chat-context";
import { useAgentList, useAgentsError, useDiscoveryProjects } from "@/state/selectors";
import { ProviderIcon } from "@/components/provider-icon";
import { Companion } from "@/components/companion";
import { ProjectFavicon } from "@/components/agent-task";
import { usePreferences } from "@/components/preferences";
import { providerLabel } from "@/lib/provider-label";
import { backgroundActivity, groupBackgroundActivity, type BackgroundActivityItem } from "@/lib/chat/background-activity";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ActivityPresentation } from "@/lib/chat/activity-presentation";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import type { CompanionMood } from "@/lib/companion-mood";
import { chatNeedsInput } from "../../../../src/chat/request-state";
import { chatWorking } from "@/lib/chat/session";

const subscribeNothing = () => () => {};
const noChat = () => null;

/** Subscriptions live here, so activity never ticks or re-renders the shell or editor. */
export function BackgroundActivity() {
  const session = useDirectChat();
  const chat = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getState ?? noChat,
    session?.getState ?? noChat,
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
  const model = run?.modelSelection.model;
  const local = Boolean(chat && chatWorking(chat));
  const mood = useCompanionMood(Boolean(run) || local);
  const name = prefs.nickname.trim() || "Tot";
  const rows = backgroundActivity({
    children: projection?.subagents ?? [],
    agents,
    projects,
    chatEnvironmentId: session?.environmentId,
    latestRunId: projection?.runs.at(-1)?.id,
    chatLive: chat?.status === "live",
    agentsLive: !agentsError,
    coordinator: run || local ? {
      id: session!.thread.threadId,
      title: name,
      driver: typeof provider?.driver === "string" ? provider.driver : null,
      model: typeof model === "string" ? model : "",
      status: run?.status ?? "starting",
      request: projection?.messages.find((item) => item.id === run?.userMessageId)?.text ?? "",
      latest: projection?.turnItems.some((item) =>
        item.runId === run?.id && item.type === "compaction" && item.status === "running")
        ? { type: "compaction", status: "running" } : undefined,
    } : undefined,
  });
  // Tot's run is waiting on the user's approval or answer, not working.
  const incoming = local ? chat?.pending?.command.messageId ?? chat?.accepted?.messageId : undefined;
  const awaiting = chatNeedsInput(projection, incoming);
  const coordinator = rows.find((row) => row.id.startsWith("coordinator:"));
  if (coordinator && local && (chat?.pending?.phase === "sending" || !run))
    Object.assign(coordinator, { label: chat?.pending?.phase === "sending" ? "Sending…" : "Waiting for response" });
  if (awaiting) {
    if (coordinator) Object.assign(coordinator, {
      label: "Needs you", spinning: false, attention: true,
    });
  }
  // The main header is covered while the work area is open. Keep Tot visible for an actual
  // decision or one brief finish there too; idle adds no extra card.
  if (!rows.some((row) => row.id.startsWith("coordinator:")) &&
      (mood === "waiting" || mood === "settled")) rows.unshift({
    id: `coordinator:${session?.thread.threadId ?? "tot"}`,
    title: name,
    driver: null,
    model: null,
    label: mood === "waiting" ? "Needs you" : "All set",
    spinning: false,
    attention: mood === "waiting",
    detail: null,
  });
  return (
    <BackgroundActivityCards rows={rows} animate={animate} name={name} awaiting={awaiting} mood={mood} />
  );
}

export function BackgroundActivityCards({
  rows,
  animate,
  name,
  awaiting = false,
  mood,
}: {
  rows: BackgroundActivityItem[];
  animate: boolean;
  name: string;
  /** The compact Tot looks to the user while its run waits on them. */
  awaiting?: boolean;
  mood?: CompanionMood;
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
        {groupBackgroundActivity(shown).map((group) => (
          <ActivityCard key={group.id} row={group.row} members={group.members} animate={animate} name={name} awaiting={awaiting} mood={mood} />
        ))}
      </ul>
    </section>
  );
}

function ActivityCard({
  row,
  members,
  animate,
  name,
  awaiting,
  mood,
}: {
  row: BackgroundActivityItem;
  members: BackgroundActivityItem[];
  animate: boolean;
  name: string;
  awaiting: boolean;
  mood?: CompanionMood;
}) {
  const label = members.length > 1 ? `${row.label} · ${members.length}` : row.label;
  const card = useRef<HTMLButtonElement>(null);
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
    <li className="flex shrink-0 list-none">
      <Popover>
        <PopoverTrigger asChild>
    <button
      type="button"
      disabled={!row.project}
      ref={card}
      style={{
        width: cardWidth,
        transition: animate && !row.attention ? "width 200ms ease-in-out" : "none",
      }}
      className="tot-activity-card relative inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none!"
      data-motion={animate ? "on" : "off"}
      title={members.map((member) => [member.title, member.model, member.detail].filter(Boolean).join("\n")).join("\n\n")}
    >
      <span data-activity-icon className={cn("inline-flex shrink-0 items-center justify-center", row.id.startsWith("coordinator:") ? "size-6" : "size-3.5")}>
        {row.project ? <ProjectFavicon project={row.project} className="size-3.5" /> : row.id.startsWith("coordinator:") ? <Companion className="size-6" mood={mood ?? (awaiting ? "waiting" : row.spinning ? "working" : "idle")} label={name} /> : <ProviderIcon
          driverKind={row.driver}
          label={providerLabel(row.driver)}
          className="size-3.5"
        />}
      </span>
      <span
        role="status"
        aria-label={`${name}, ${row.project?.title ?? row.title}: ${row.label}${members.length > 1 ? `, ${members.length} threads` : ""}`}
        className={cn("min-w-0", row.attention ? "text-(--tot-waiting)" : "text-foreground/80")}
      >
        <span
          ref={measure}
          className={cn("block w-max whitespace-nowrap", !row.attention && "tot-activity-text")}
          data-motion={members.some((member) => member.spinning) && animate ? "on" : "off"}
        >
          {label}
        </span>
      </span>
    </button>
        </PopoverTrigger>
        {row.project && <PopoverContent side="top" align="start" className="max-h-64 max-w-[calc(100vw-2rem)] overflow-y-auto" aria-label={`${row.project.title} threads`}>
          <ul className="flex flex-col gap-3">
            {members.map((member) => <li key={member.id} className="flex items-start gap-2">
              <ProviderIcon driverKind={member.driver} label={providerLabel(member.driver)} className="mt-0.5 size-3.5 shrink-0" />
              <div className="min-w-0 text-xs">
                <p className="break-words text-foreground">{member.title}</p>
                {member.attention && <p className="mt-0.5 text-(--tot-waiting)">{member.label}</p>}
              </div>
            </li>)}
          </ul>
        </PopoverContent>}
      </Popover>
    </li>
  );
}
