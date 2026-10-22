import { getJson, post, type Agent } from "./api";
import { apiFetch } from "./machines";
import type { ChangeTarget } from "./workbench";

export type WorkAreaTarget =
  | { kind: "conversation" }
  | { kind: "worker"; threadId: string; agent: Agent; environmentId?: string }
  | { kind: "assignment" | "coordinator"; workId: string }
  | {
      kind: "project";
      projectId: string;
      view: "files" | "changes";
      workspace: ChangeTarget;
      scope: "branch" | "working-tree";
    }
  | { kind: "changelog"; projectId: string; workspace: ChangeTarget }
  | { kind: "file"; projectId: string; path: string; workspace: ChangeTarget }
  | { kind: "preview"; projectId: string; url: string };
export type WorkAreaAction = {
  requestId: string;
  target: WorkAreaTarget;
  environmentId: string;
  expiresAt: number;
  status: string;
};
let token: string | undefined;
export function acceptWorkAreaClient(client: { clientToken: string }) {
  token = client.clientToken;
}
let registration: Promise<string> | null = null;
let context = { open: false, projectId: null as string | null };
export function setWorkAreaContext(next: typeof context) {
  context = next;
}
export function totClientToken(): Promise<string> {
  if (registration) return registration;
  registration = post<{ clientToken: string }>("/api/workbench/client", {
    clientToken: token,
    nativePreview: Boolean(window.totDesktop),
    visible: !document.hidden,
    ...context,
  })
    .then((result) => {
      token = result.clientToken;
      return token;
    })
    .finally(() => {
      registration = null;
    });
  return registration;
}
export async function pendingWorkAreaActions(clientToken: string): Promise<WorkAreaAction[]> {
  const response = await apiFetch("/api/workbench/actions", {
    headers: { "x-tot-client": clientToken },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Tot actions are unavailable.");
  return result.requests;
}
export async function resolveLocalThread(threadId: string, environmentId?: string) {
  const query = new URLSearchParams({ threadId });
  if (environmentId) query.set("environmentId", environmentId);
  return getJson<WorkAreaTarget>(`/api/workbench/thread?${query}`);
}
