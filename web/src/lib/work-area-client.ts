import { getJson, post, type Agent } from "./api";
import { machineEpoch, apiFetch } from "./machines";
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
let tokenEpoch = -1;
let tokenUntil = 0;
export function acceptWorkAreaClient(client: { clientToken: string }) {
  token = client.clientToken;
  tokenEpoch = machineEpoch();
  tokenUntil = Date.now() + 25000;
}
let registration: Promise<string> | null = null;
let context = { open: false, projectId: null as string | null };
export function setWorkAreaContext(next: typeof context) {
  context = next;
}
export function messageClientToken(): Promise<string> {
  return token && tokenEpoch === machineEpoch() && Date.now() < tokenUntil
    ? Promise.resolve(token)
    : totClientToken();
}
export function totClientToken(): Promise<string> {
  if (registration) return registration;
  const epoch = machineEpoch();
  const request = post<{ clientToken: string }>("/api/workbench/client", {
    clientToken: token,
    nativePreview: Boolean(window.totDesktop),
    visible: !document.hidden,
    ...context,
  })
    .then((result) => {
      if (epoch !== machineEpoch())
        throw new Error("The selected Tot host changed before sending.");
      acceptWorkAreaClient(result);
      return result.clientToken;
    })
    .finally(() => {
      if (registration === request) registration = null;
    });
  registration = request;
  return request;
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
