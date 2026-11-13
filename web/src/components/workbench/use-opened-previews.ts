import { useEffect, useRef, type Dispatch } from "react";
import { useDesktop } from "@/state/desktop-store";
import { surfaces, type WorkbenchAction } from "@/lib/workbench";

/** Native requests and page popups join the same strip. A closed request tab is never recreated. */
export function useOpenedPreviews(dispatch: Dispatch<WorkbenchAction>) {
  const { snapshot } = useDesktop();
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!snapshot) return;
    const alive = new Set(snapshot.tabs.map((tab) => tab.id));
    for (const id of seen.current)
      if (!alive.has(id)) dispatch({ type: "close", id: `browser:${id}` });
    for (const tab of snapshot.tabs) {
      if (!seen.current.has(tab.id) && (tab.origin === "popup" || tab.origin === "tot"))
        dispatch({
          type: tab.origin === "popup" ? "open" : "register",
          surface: surfaces.browser(tab.id, false, tab.projectId),
        });
    }
    seen.current = alive;
  }, [snapshot, dispatch]);
}
