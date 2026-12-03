import { getJson, post, type Agent } from "./api";
import { machineEpoch, apiFetch } from "./machines";
import type { ChangeTarget } from "./workbench";
import type { DesktopBridge } from "./workbench-bridge";

export type WorkAreaTarget =
  | { kind: "conversation" }
  | { kind: "removeProject"; projectId: string }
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
let registeredDesktop = false;
let registeredBrowserClient: string | undefined;
let context = { open: false, projectId: null as string | null };
export function setWorkAreaContext(next: typeof context) {
  context = next;
}
function requestingBrowser(bridge: DesktopBridge | undefined) {
  return bridge?.getBrowserClientId
    ? bridge.getBrowserClientId()
    : bridge?.getState().then((state) => state.browserClientId);
}
export async function messageClientToken(): Promise<string> {
  const browserClientId = await requestingBrowser(window.totDesktop);
  return token &&
    tokenEpoch === machineEpoch() &&
    Date.now() < tokenUntil &&
    (!window.totDesktop ||
      (registeredDesktop && browserClientId === registeredBrowserClient))
    ? token
    : totClientToken();
}
export function totClientToken(): Promise<string> {
  if (registration) return registration;
  const epoch = machineEpoch();
  let browserClientId: string | undefined;
  const native = window.totDesktop;
  const request = Promise.resolve(requestingBrowser(native))
    .then((id) => {
      browserClientId = id;
      return post<{ clientToken: string }>("/api/workbench/client", {
        clientToken: token,
        nativePreview: Boolean(native),
        browserClientId: id,
        visible: !document.hidden,
        ...context,
      });
    })
    .then(async (result) => {
      const current = await requestingBrowser(window.totDesktop);
      if (
        Boolean(native) !== Boolean(window.totDesktop) ||
        current !== browserClientId
      )
        throw new Error(
          "The desktop browser changed before sending. Try again from this computer.",
        );
      if (epoch !== machineEpoch())
        throw new Error("The selected Tot host changed before sending.");
      registeredDesktop = Boolean(window.totDesktop);
      registeredBrowserClient = browserClientId;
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
function selectedThread(
  threadId: string,
  environmentId?: string,
  selectedAgent?: Agent,
): WorkAreaTarget | null {
  // The agent menu already has the authorized row. Detail reads belong inside its opened panel.
  if (
    selectedAgent?.threadId === threadId &&
    (selectedAgent.environmentId ?? undefined) === environmentId
  )
    return { kind: "worker", threadId, environmentId, agent: selectedAgent };
  return null;
}
export async function resolveLocalThread(
  threadId: string,
  environmentId?: string,
  selectedAgent?: Agent,
): Promise<WorkAreaTarget> {
  const selected = selectedThread(threadId, environmentId, selectedAgent);
  if (selected) return selected;
  const query = new URLSearchParams({ threadId });
  if (environmentId) query.set("environmentId", environmentId);
  return getJson<WorkAreaTarget>(`/api/workbench/thread?${query}`);
}

export function createThreadNavigation(
  open: (target: WorkAreaTarget) => void,
  onError: (error: Error) => void,
  knownAgent?: (threadId: string, environmentId?: string) => Agent | undefined,
) {
  let selection = 0;
  return (threadId: string, environmentId?: string, agent?: Agent) => {
    const current = ++selection;
    const epoch = machineEpoch();
    const known = agent ?? knownAgent?.(threadId, environmentId);
    const selected = selectedThread(
      threadId,
      environmentId ?? known?.environmentId ?? undefined,
      known,
    );
    if (selected) {
      open(selected);
      return;
    }
    void resolveLocalThread(threadId, environmentId)
      .then((target) => {
        if (current === selection && epoch === machineEpoch()) open(target);
      })
      .catch((error) => {
        if (current === selection && epoch === machineEpoch()) onError(error);
      });
  };
}
