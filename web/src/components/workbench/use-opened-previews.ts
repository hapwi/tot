import { useEffect, useRef, type Dispatch } from "react";
import { useDesktop } from "@/state/desktop-store";
import { surfaces, type WorkbenchAction } from "@/lib/workbench";

/** Native requests and page popups join the same strip. A closed request tab is never recreated. */
export function useOpenedPreviews(dispatch: Dispatch<WorkbenchAction>) {
  const { snapshot } = useDesktop();
  const seen = useRef(new Map<string, string | undefined>());
  const workAreaSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!snapshot) return;
    if (
      snapshot.workAreaSessionId &&
      workAreaSession.current &&
      snapshot.workAreaSessionId !== workAreaSession.current
    ) {
      dispatch({ type: "reset" });
      seen.current.clear();
    }
    workAreaSession.current = snapshot.workAreaSessionId;
    const alive = new Map(snapshot.tabs.map((tab) => [tab.id, tab.revealRequestId]));
    for (const id of seen.current.keys())
      if (!alive.has(id)) dispatch({ type: "close", id: `browser:${id}` });
    for (const tab of snapshot.tabs) {
      if (tab.revealRequestId && tab.revealRequestId !== seen.current.get(tab.id)) {
        dispatch({ type: "open", surface: surfaces.browser(tab.id, false, tab.projectId) });
      } else if (
        !seen.current.has(tab.id) &&
        (tab.retainedOnReload || tab.origin === "popup" || tab.origin === "tot")
      )
        dispatch({
          type: tab.origin === "popup" && !tab.retainedOnReload ? "open" : "register",
          surface: surfaces.browser(tab.id, false, tab.projectId),
        });
    }
    seen.current = alive;
  }, [snapshot, dispatch]);
}
