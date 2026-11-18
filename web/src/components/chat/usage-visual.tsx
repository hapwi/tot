import { useEffect, useMemo, useState } from "react";
import { useDirectChat } from "./chat-context";
import { LimitExtras, PoolSection, UsageDialog } from "@/components/usage";
import { Button } from "@/components/ui/button";
import { GaugeIcon } from "@/components/icons";
import { providerLabel } from "@/lib/provider-label";
import { usageVisualSnapshot, usageVisualView } from "@/lib/chat/usage-visual";
import type { TurnItem } from "@/lib/chat/projection";

const time = (value: string | number) =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export function UsageLimitsVisual({
  item,
  sourceThreadId,
}: {
  item: TurnItem;
  sourceThreadId: string;
}) {
  const session = useDirectChat();
  const [visual, setVisual] = useState(() =>
    usageVisualSnapshot(item.type === "dynamic_tool" ? item.output : null),
  );
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (visual || !session) return;
    let active = true;
    // Large outputs are withheld from the stream; the saved item still holds the snapshot.
    void session.thread.rpc
      .request("orchestration.getTurnItem", { threadId: sourceThreadId, itemId: item.id })
      .then(({ item: full }) => {
        if (!active) return;
        const found = usageVisualSnapshot(full?.type === "dynamic_tool" ? full.output : null);
        if (found) setVisual(found);
        else setError("These limits are unavailable.");
      })
      .catch(() => {
        if (active) setError("These limits could not load.");
      });
    return () => {
      active = false;
    };
  }, [session, item.id, sourceThreadId, visual]);
  // A snapshot is fixed; the clock only decides whether to call it history.
  const [now, setNow] = useState(() => Date.now());
  const view = useMemo(() => (visual ? usageVisualView(visual, now) : null), [visual, now]);
  const nextLabelChange = view?.nextLabelChange;
  useEffect(() => {
    if (nextLabelChange === undefined || !Number.isFinite(nextLabelChange)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(2_147_483_647, nextLabelChange - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [nextLabelChange, now]);
  if (!visual || !view)
    return (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {error ?? "Loading limits…"}
      </p>
    );
  const named = visual.drivers?.map((driver) => providerLabel(driver)).join(", ");
  return (
    <section
      aria-label={named ? `${named} subscription limits` : "Subscription limits"}
      data-slot="chat-usage-limits"
      className="my-3 flex flex-col gap-5 rounded-2xl border border-border/60 p-4"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
          <GaugeIcon className="size-4" />
          Subscription limits
        </span>
        <span className="tabular-nums">
          {view.historical ? "Snapshot from" : "Checked"} {time(view.readAt)}
        </span>
        {session ? (
          <Button
            size="xs"
            variant="ghost"
            className="ms-auto text-muted-foreground"
            onClick={() => setOpen(true)}
          >
            Open Usage
          </Button>
        ) : null}
      </header>
      {view.historical ? (
        <p role="note" className="-mt-3 text-xs text-muted-foreground">
          {view.resetSince
            ? "A reported reset time has passed since this snapshot."
            : "These bars show your limits at that time."}{" "}
          Open Usage for live limits.
        </p>
      ) : null}
      {view.empty ? (
        <p className="text-sm text-muted-foreground">
          {named
            ? `${named} reported no subscription limits.`
            : "No provider on this Tot host reported subscription limits."}
        </p>
      ) : null}
      {view.pools.map((pool) => (
        <PoolSection key={pool.driver} pool={pool} now={view.readAt} />
      ))}
      <LimitExtras links={view.links} notices={view.notices} />
      {/* Mounted on demand so history does not keep the live limits feed subscribed. */}
      {open ? <UsageDialog open onOpenChange={setOpen} /> : null}
    </section>
  );
}
