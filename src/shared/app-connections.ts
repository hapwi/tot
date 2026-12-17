export type AppSession = {
  environmentId: string;
  threadId: string;
  providerInstanceId: string;
  title: string;
  supported: boolean;
  reason: string;
};
export const sessionKey = (
  session: Pick<AppSession, "environmentId" | "threadId" | "providerInstanceId">,
) => JSON.stringify([session.environmentId, session.threadId, session.providerInstanceId]);

export type AppConnectionView = {
  id: string;
  presetId: string | null;
  name: string;
  url: string;
  status: "disconnected" | "checking" | "needs-sign-in" | "connected" | "unavailable";
  detail: string;
  toolCount: number;
  toolNames?: string[];
  local?: boolean;
  source?: string;
  checkedAt: number | null;
  grants: string[];
};
export type AppConnectionsView = {
  connections: AppConnectionView[];
  discovered?: {
    id: string;
    name: string;
    source: string;
    local: boolean;
    detail: string;
    available: boolean;
  }[];
  presets: [];
  sessions: AppSession[];
  sessionError: string | null;
  callbackUrl: string;
};
