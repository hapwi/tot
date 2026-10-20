import { createContext, type ReactNode } from "react";
import type { AddContext, Surface, WorkbenchState } from "@/lib/workbench";

export type NativeWorkArea = {
  bench: WorkbenchState;
  add: AddContext;
  render: (surface: Surface) => ReactNode;
  visibility: (open: boolean, id: string | null) => void;
  /** T3 closed these tabs and selected `activeId` (a Tot view) or something of its own (`null`). */
  closed: (ids: string[], activeId: string | null) => void;
};
export const NativeWorkAreaContext = createContext<NativeWorkArea | null>(null);
export const nativeWorkAreaViews = ["files", "changes", "changelog", "pull-requests"] as const;
export type NativeWorkAreaView = (typeof nativeWorkAreaViews)[number];
