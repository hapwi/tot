import { createContext } from "react";
import type { Agent } from "./api";

export const LocalNavigationContext = createContext<{
  thread: (id: string, environmentId?: string, selectedAgent?: Agent) => void;
  browser?: (url: string) => Promise<void>;
  preview: (id: string) => Promise<void>;
  activity: (workId: string) => void;
  work: (workId: string) => void;
  refine: (workId: string, title: string) => void;
  /** An accepted worker's own changes, in its thread workspace. */
  workspacePreview?: (projectId:string)=>void;
  changes?: (projectId: string, threadId: string) => void;
} | null>(null);
