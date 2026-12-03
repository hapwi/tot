import { useEffect, useLayoutEffect, useRef } from "react";
import { post } from "@/lib/api";
import {
  pendingWorkAreaActions,
  setWorkAreaContext,
  totClientToken,
  type WorkAreaTarget,
} from "@/lib/work-area-client";
import { surfaces, type Surface, type WorkbenchState } from "@/lib/workbench";
import { useSharedBrowsers } from "./shared-browser-context";
import { desktopBridge } from "@/lib/workbench-bridge";

export function surfaceForTarget(
  target: Exclude<WorkAreaTarget, { kind: "conversation" } | { kind: "preview" }>,
): Surface {
  switch (target.kind) {
    case "removeProject":
      throw new Error("Open Projects in Settings to review and confirm removal.");
    case "worker":
      return surfaces.agent(target.agent);
    case "assignment":
      return surfaces.work(target.workId);
    case "coordinator":
      return surfaces.coordinator(target.workId);
    case "project":
      return surfaces.project(
        target.projectId,
        target.view,
        "",
        null,
        target.workspace,
        target.scope,
      );
    case "changelog":
      return surfaces.project(target.projectId, "changelog", "", null, target.workspace);
    case "file":
      return surfaces.file(target.projectId, target.path, target.workspace);
  }
}
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
export function useWorkAreaActions(
  bench: WorkbenchState,
  environment: string,
  open: (surface: Surface) => void,
  conversation: () => void,
  onError: (message: string) => void,
  enabled = true,
) {
  const browsers = useSharedBrowsers();
  const live = useRef({ bench, open, conversation, onError });
  useLayoutEffect(() => {
    live.current = { bench, open, conversation, onError };
  }, [bench, open, conversation, onError]);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false,
      busy = false;
    const handled = new Map<
      string,
      { status: "accepted" | "failed"; surfaceId?: string; tabId?: string; error?: string }
    >();
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const now = live.current.bench,
          active = now.surfaces.find((s) => s.id === now.activeId);
        setWorkAreaContext({
          open: now.open,
          projectId:
            active && "projectId" in active
              ? active.projectId
              : active?.kind === "agent"
                ? (active.agent.projectId ?? null)
                : null,
        });
        const clientToken = await totClientToken();
        if (document.hidden || stopped) return;
        for (const request of await pendingWorkAreaActions(clientToken)) {
          if (stopped || document.hidden) break;
          let result = handled.get(request.requestId);
          if (!result) {
            try {
              await post("/api/workbench/action/check", {
                clientToken,
                requestId: request.requestId,
              });
              if (stopped || document.hidden) break;
              const target = request.target;
              let surfaceId = "conversation",
                tabId: string | undefined;
              if (target.kind === "conversation") live.current.conversation();
              else if (target.kind === "preview" && browsers) {
                const tab = await browsers.open(target.url);
                tabId = tab.tabId;
                const surface = surfaces.browser(browsers.key(tab), false, target.projectId);
                surfaceId = surface.id;
                live.current.open(surface);
              } else if (target.kind === "preview") {
                const bridge = desktopBridge();
                if (!bridge) throw new Error("This app cannot show a desktop preview.");
                const existing = await bridge.getState();
                const snapshot = existing.tabs.some((tab) => tab.requestId === request.requestId)
                  ? existing
                  : await bridge.createPreview({
                      url: target.url,
                      projectId: target.projectId,
                      origin: "tot",
                      requestId: request.requestId,
                      activate: true,
                    });
                tabId = snapshot.tabs.find((tab) => tab.requestId === request.requestId)?.id;
                if (!tabId)
                  throw new Error("The desktop did not confirm the requested preview identity.");
                const surface = surfaces.browser(tabId, false, target.projectId);
                surfaceId = surface.id;
                live.current.open(surface);
              } else {
                const surface = surfaceForTarget(target);
                surfaceId = surface.id;
                live.current.open(surface);
              }
              await frame();
              await frame();
              const deadline = Math.min(request.expiresAt, Date.now() + 15000);
              let ready = false;
              while (!stopped && !document.hidden && Date.now() < deadline) {
                if (surfaceId === "conversation") {
                  ready = Boolean(
                    document.querySelector(".tot-composer-dock textarea") ||
                    document
                      .querySelector<HTMLIFrameElement>('iframe[title="Tot Code thread"]')
                      ?.contentDocument?.querySelector('[data-testid="composer-editor"]'),
                  );
                  break;
                }
                const current = live.current.bench;
                if (!current.open || current.activeId !== surfaceId)
                  throw new Error("The user moved away before this view was acknowledged.");
                const panel =
                  document.querySelector("#workbench-surface") ??
                  document
                    .querySelector<HTMLIFrameElement>('iframe[title="Tot Code thread"]')
                    ?.contentDocument?.querySelector("#workbench-surface");
                const failure = panel?.querySelector("[data-work-area-error]");
                if (failure)
                  throw new Error(
                    failure.textContent?.slice(0, 500) || "This view could not load.",
                  );
                if (
                  target.kind === "preview" ||
                  panel?.querySelector('[data-work-area-ready="true"]')
                ) {
                  ready = true;
                  break;
                }
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
              if (!ready || stopped || document.hidden)
                throw new Error(
                  "Tot did not observe the requested view open in this visible client.",
                );
              result = { status: "accepted", surfaceId, tabId };
            } catch (error) {
              result = {
                status: "failed",
                error: error instanceof Error ? error.message : "The Tot view could not open.",
              };
              live.current.onError(result.error!);
            }
            handled.set(request.requestId, result);
          }
          await post("/api/workbench/action/ack", {
            clientToken,
            requestId: request.requestId,
            ...result,
          });
        }
      } catch {
        /* A lost acknowledgement retries its result, never its navigation. */
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2500);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [environment, enabled, browsers]);
}
