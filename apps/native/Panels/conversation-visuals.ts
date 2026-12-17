import type { Projection } from "../../../native-viewers/src/lib/chat/projection";
import { isUsageVisualItem, usageVisualSnapshot, usageVisualView } from "../../../native-viewers/src/lib/chat/usage-visual";
import { isRoutineVisualItem, routineVisualSnapshot } from "../../../native-viewers/src/lib/chat/routine-visual";
import { scheduledTiming } from "../../../native-viewers/src/lib/routine-presentation";
import { providerLabel } from "../../../native-viewers/src/lib/provider-label";
import { imageGenerationState } from "../../../src/shared/image-generation";
import { isPublishedHtmlItem, publishedHtmlReference } from "../../../native-viewers/src/lib/chat/visual";

type Item = Projection["visibleTurnItems"][number]["item"];
export type VisualKind = "usage" | "routines" | "image" | "html";

export function visualKind(item: Item): VisualKind | null {
  if (imageGenerationState(item)) return "image";
  if (isPublishedHtmlItem(item)) return "html";
  if (isUsageVisualItem(item)) return "usage";
  if (isRoutineVisualItem(item)) return "routines";
  return null;
}

/** Pass only UI fields across the bridge. Tool outputs and routine prompts stay out of the chat. */
export function visualContent(kind: VisualKind, item: Item) {
  if (kind === "image") return { image: imageGenerationState(item) };
  if (item.type !== "dynamic_tool") return null;
  if (kind === "html") {
    const html = publishedHtmlReference(item.output);
    return html ? { html } : null;
  }
  if (kind === "usage") {
    const captured = usageVisualSnapshot(item.output);
    if (!captured) return null;
    const view = usageVisualView(captured, Date.parse(captured.readAt));
    const dates = view.pools.flatMap((pool) => pool.windows.flatMap((window) =>
      window.resets.map((reset) => reset.at).filter((at) => at > view.readAt)));
    return {
      usage: {
        checkedAt: captured.readAt,
        firstResetAt: dates.length ? Math.min(...dates) / 1000 : null,
        pools: view.pools.map((pool) => ({
          id: pool.driver,
          label: providerLabel(pool.driver),
          windows: pool.windows.map((window) => ({
            id: window.id,
            label: window.label,
            remaining: window.remainingPercent,
            nextResetAt: window.resets[0] ? window.resets[0].at / 1000 : null,
          })),
        })),
        notices: view.notices.map(({ subject, message }) => ({ subject, message })),
        links: [],
      },
    };
  }
  const captured = routineVisualSnapshot(item.output);
  if (!captured) return null;
  return {
    routines: {
      checkedAt: captured.checkedAt,
      total: captured.total,
      entries: captured.data.routines.map((routine) => {
        let timing: string | undefined;
        try { timing = scheduledTiming(routine); } catch { /* A saved schedule can be incomplete. */ }
        return { id: routine.id, title: routine.title, enabled: routine.enabled, timing };
      }),
    },
  };
}
