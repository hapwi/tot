import type { ThreadFrame } from "@/lib/live-thread";
import { readHostUpdateNotice } from "../../../src/shared/host-update.ts";
export type Machine = {
  protocol?: string;
  instanceId: string;
  endpoint: string;
  origin: string;
  label: string;
  deviceLabel: string;
  deviceId: string;
  accessToken: string;
  scopes: string[];
  expiresAt: number | null;
};
declare const __TOT_HOSTED__: boolean;
export const hosted = typeof __TOT_HOSTED__ !== "undefined" && __TOT_HOSTED__;
const RECORDS_KEY = "tot:machines:v1";
const SELECTED_KEY = "tot:selected-machine:v1";
let epoch = 0;
const listeners = new Set<() => void>();
let controller = new AbortController();
export function savedMachines(): Machine[] {
  try {
    return JSON.parse(localStorage.getItem(RECORDS_KEY) ?? "[]").filter(
      (record: Machine) =>
        record.instanceId &&
        record.deviceId &&
        record.origin === location.origin &&
        record.endpoint === endpointOrigin(record.endpoint),
    );
  } catch {
    return [];
  }
}
let selected: Machine | null =
  typeof window === "undefined"
    ? null
    : (savedMachines().find((record) => record.deviceId === localStorage.getItem(SELECTED_KEY)) ??
      null);
export const currentMachine = () => selected;
export const canUseNativeClient = () =>
  !selected || (selected.endpoint === location.origin && selected.scopes.includes("work:manage"));
export const machineEpoch = () => epoch;
export const subscribeMachines = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const machineStorageKey = (key: string) =>
  selected ? `${key}:machine:${selected.instanceId}@${selected.endpoint}` : key;
export function selectMachine(machine: Machine | null) {
  controller.abort();
  controller = new AbortController();
  selected = machine;
  epoch++;
  if (machine) localStorage.setItem(SELECTED_KEY, machine.deviceId);
  else localStorage.removeItem(SELECTED_KEY);
  for (const listener of listeners) listener();
}
export function rememberMachine(record: Machine) {
  const records = savedMachines().filter((saved) => saved.deviceId !== record.deviceId);
  localStorage.setItem(RECORDS_KEY, JSON.stringify([...records, record]));
  selectMachine(record);
}
export function forgetMachine(record: Machine) {
  localStorage.setItem(
    RECORDS_KEY,
    JSON.stringify(savedMachines().filter((saved) => saved.deviceId !== record.deviceId)),
  );
  if (selected?.deviceId === record.deviceId) selectMachine(null);
}
export function endpointOrigin(value: string) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (!hosted &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Use the machine’s exact HTTPS origin.");
  return url.origin;
}
export async function pairMachine(invitation: unknown, deviceLabel: string) {
  const input = invitation as {
    protocol: string;
    endpoint: string;
    instanceId: string;
    origin: string;
    code: string;
    expiresAt: number;
  };
  if (
    input?.protocol !== "tot-pairing-v1" ||
    input.origin !== location.origin ||
    input.expiresAt <= Date.now() ||
    typeof input.instanceId !== "string" ||
    !/^[\w-]{43}$/.test(input.code)
  )
    throw new Error("This invitation is expired or belongs to another website.");
  const endpoint = endpointOrigin(input.endpoint);
  const response = await fetch(`${endpoint}/pairing/exchange`, {
    method: "POST",
    mode: "cors",
    credentials: endpoint === location.origin ? "same-origin" : "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", "X-Tot-Instance": input.instanceId },
    body: JSON.stringify({ code: input.code, deviceLabel }),
  });
  const record = await response.json();
  if (!response.ok) throw new Error(record.error ?? "The machine refused pairing.");
  if (
    record.instanceId !== input.instanceId ||
    record.endpoint !== endpoint ||
    record.origin !== location.origin ||
    !/^[\w-]{43}$/.test(record.accessToken) ||
    typeof record.deviceId !== "string" ||
    !Array.isArray(record.scopes)
  )
    throw new Error("Pairing identity did not match the invitation.");
  rememberMachine(record);
}
export function machineRequest(
  path: string,
  machine = selected,
): { url: string; headers: Record<string, string>; machine: Machine | null; signal: AbortSignal } {
  if (!/^\/(api|pairing)\//.test(path) || path.startsWith("//"))
    throw new Error("Only local Tot API paths are supported.");
  if (hosted && !machine) throw new Error("Pair a machine to continue.");
  return {
    url: machine ? `${endpointOrigin(machine.endpoint)}${path}` : path,
    headers: machine
      ? { Authorization: `Bearer ${machine.accessToken}`, "X-Tot-Instance": machine.instanceId }
      : {},
    machine,
    signal: controller.signal,
  };
}
// The bundled iPhone settings pages use the paired native client. The web process
// receives device metadata only. Keychain credentials never enter JavaScript.
let panelFetch: typeof apiFetch | undefined;
export function connectNativePanels(
  machine: Omit<Machine, "accessToken">,
  transport: typeof apiFetch,
) {
  selectMachine({ ...machine, accessToken: "" });
  panelFetch = transport;
}
export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  if (panelFetch) return panelFetch(path, options);
  const target = machineRequest(path);
  const response = await fetch(target.url, {
    ...options,
    // A paired host can also be this page's origin. Its native chat session still needs cookies
    // for work-area linking, just as its WebSocket does. Never send cookies to another host.
    credentials:
      target.machine &&
      (typeof location === "undefined" || target.machine.endpoint !== location.origin)
        ? "omit"
        : "same-origin",
    redirect: "error",
    cache: options.cache ?? "no-store",
    signal: options.signal ? AbortSignal.any([target.signal, options.signal]) : target.signal,
    headers: { ...Object.fromEntries(new Headers(options.headers)), ...target.headers },
  });
  if (target.machine && response.status === 401) {
    if (selected?.deviceId === target.machine.deviceId) selectMachine(null);
    throw new Error("Machine access expired or was revoked. Pair again from the host.");
  }
  if (
    target.machine &&
    response.ok &&
    response.headers.get("x-tot-instance") !== target.machine.instanceId
  )
    throw new Error("The response came from a different Tot instance.");
  return response;
}
/** What an SSE `change` frame says changed. An empty event (`{}`) means "everything": refetch the full snapshot. */
export type ChangeEvent = {
  revision?: number;
  scopes?: string[];
  workIds?: string[];
  threadIds?: string[];
};

function parseThread(frame: string): ThreadFrame | null {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  try {
    const value = JSON.parse(data);
    return value && typeof value === "object" && typeof value.type === "string"
      ? (value as ThreadFrame)
      : null;
  } catch {
    return null;
  }
}
function parseChange(frame: string): ChangeEvent {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data) return {};
  try {
    const value = JSON.parse(data);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const strings = (list: unknown) =>
      Array.isArray(list)
        ? list.filter((item): item is string => typeof item === "string")
        : undefined;
    // The service sends both spellings: {rev, topics} and the aliases {revision, scopes}.
    const revision = [value.rev, value.revision].find(
      (item): item is number => typeof item === "number" && Number.isFinite(item),
    );
    const scopes = strings(value.topics) ?? strings(value.scopes),
      workIds = strings(value.workIds),
      threadIds = strings(value.threadIds);
    return {
      ...(revision === undefined ? {} : { revision }),
      ...(scopes ? { scopes } : {}),
      ...(workIds ? { workIds } : {}),
      ...(threadIds ? { threadIds } : {}),
    };
  } catch {
    return {};
  }
}

export function subscribeChanges(
  onChange: (event: ChangeEvent) => void,
  onLive: (live: boolean) => void,
  onThread: (frame: ThreadFrame) => void = () => {},
  native = false,
  onTerminals: (
    state: import("../../../src/shared/agent-terminal-summary.ts").AgentTerminalState,
  ) => void = () => {},
  onHostUpdate: (
    notice: import("../../../src/shared/host-update.ts").HostUpdateNotice,
  ) => void = () => {},
) {
  const abort = new AbortController();
  let retry: ReturnType<typeof setTimeout>;
  const run = async () => {
    try {
      const response = await apiFetch(native ? "/api/events?native=1" : "/api/events", {
        signal: abort.signal,
        headers: { Accept: "text/event-stream" },
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream"))
        throw new Error("Event connection refused.");
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      onLive(true);
      let buffer = "";
      while (!abort.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value.replace(/\r\n/g, "\n");
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (event.split("\n").some((line) => line === "event: thread")) {
            const frame = parseThread(event);
            if (frame) onThread(frame);
          } else if (event.startsWith("event: agent-terminals\n")) {
            const raw = event.split("\n").find((line) => line.startsWith("data:"));
            if (raw) {
              const state = JSON.parse(raw.slice(5));
              if (Array.isArray(state?.terminals) && typeof state.canStop === "boolean")
                onTerminals(state);
            }
          } else if (event.startsWith("event: host-update\n")) {
            const raw = event.split("\n").find((line) => line.startsWith("data:"));
            const notice = raw && readHostUpdateNotice(JSON.parse(raw.slice(5)));
            if (notice) onHostUpdate(notice);
          } else if (event.split("\n").some((line) => line.startsWith("data:")))
            onChange(parseChange(event));
        }
        // A thread snapshot can carry an in-progress reply, so allow more than a change notice.
        if (buffer.length > 4 * 1024 * 1024) throw new Error("Event frame too large.");
      }
    } catch {
      /* Reconnect through the same authenticated machine after a transient disconnect. */
    }
    onLive(false);
    if (!abort.signal.aborted) retry = setTimeout(run, 2000);
  };
  void run();
  return () => {
    abort.abort();
    clearTimeout(retry);
    onLive(false);
  };
}
