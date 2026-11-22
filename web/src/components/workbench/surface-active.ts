import { createContext, useContext } from "react";

/** True for the shown surface. Kept-alive surfaces are mounted but hidden; they pause polling and hide native views. */
export const SurfaceActiveContext = createContext(true);
export const useSurfaceActive = () => useContext(SurfaceActiveContext);
export const BrowserToolbarContext = createContext({
  target: null as HTMLDivElement | null,
  show: () => {},
  setMenuOpen: (_open: boolean) => {},
});
