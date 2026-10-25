import { createContext } from "react";

export const LocalNavigationContext = createContext<{
  thread: (id: string, environmentId?: string) => void;
  browser?: (url: string) => Promise<void>;
  preview: (id: string) => Promise<void>;
  activity: (workId: string) => void;
  work: (workId: string) => void;
  refine: (workId: string, title: string) => void;
} | null>(null);
