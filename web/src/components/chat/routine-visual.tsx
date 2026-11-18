import { useEffect, useState } from "react";
import { useDirectChat } from "./chat-context";
import { ScheduledTasks } from "@/components/tasks-scheduled";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getJson, type RoutinesResponse } from "@/lib/api";
import { routineVisualSnapshot } from "@/lib/chat/routine-visual";
import type { TurnItem } from "@/lib/chat/projection";

const summary = (data: RoutinesResponse) => {
  const on = data.routines.filter((routine) => routine.enabled).length;
  const count = data.routines.length;
  return `${count} ${count === 1 ? "routine" : "routines"} · ${on} on`;
};

/**
 * The routines a tot_routine list returned, shown with the Tasks menu's own controls. The captured
 * read appears first; edits and toggles use the host's live routines through the same endpoint.
 */
export function RoutinesVisual({
  item,
  sourceThreadId,
}: {
  item: TurnItem;
  sourceThreadId: string;
}) {
  const session = useDirectChat();
  const [snapshot, setSnapshot] = useState(() =>
    routineVisualSnapshot(item.type === "dynamic_tool" ? item.output : null),
  );
  const [live, setLive] = useState<RoutinesResponse | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  useEffect(() => {
    if (snapshot || !session) return;
    let active = true;
    // Large outputs are withheld from the stream; the saved item still holds the read.
    void session.thread.rpc
      .request("orchestration.getTurnItem", { threadId: sourceThreadId, itemId: item.id })
      .then(({ item: full }) => {
        if (!active) return;
        const found = routineVisualSnapshot(full?.type === "dynamic_tool" ? full.output : null);
        if (found) setSnapshot(found);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [session, item.id, sourceThreadId, snapshot]);
  useEffect(() => {
    let active = true;
    getJson<RoutinesResponse>("/api/routines?includeHistory=1")
      .then((data) => {
        if (active) setLive(data);
      })
      .catch((reason: unknown) => {
        if (active)
          setLiveError(reason instanceof Error ? reason.message : "Could not load routines.");
      });
    return () => {
      active = false;
    };
  }, []);
  const data = live ?? snapshot?.data ?? null;
  return (
    <section aria-label="Routines" data-slot="tot-routines-visual" className="my-1 w-full max-w-md">
      <Card className="tot-card gap-2 ring-0">
        <CardHeader>
          <CardTitle className="text-body">Routines</CardTitle>
          {data && (
            <CardDescription className="text-ui">
              {summary(data)}
              {!live && snapshot && snapshot.total > snapshot.data.routines.length
                ? ` · showing ${snapshot.data.routines.length} of ${snapshot.total}`
                : ""}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          <ScheduledTasks
            data={data}
            onChange={setLive}
            readOnly={!live}
            loadError={
              !data
                ? liveError
                : live
                  ? null
                  : liveError &&
                    "Showing the routines as read; changes are unavailable until they load."
            }
            onAdd={() =>
              window.dispatchEvent(
                new CustomEvent("tot-compose", { detail: "Set up a routine that " }),
              )
            }
          />
        </CardContent>
      </Card>
    </section>
  );
}
