import { useEffect, useSyncExternalStore } from "react";
import type { Project } from "./api.ts";
import { apiFetch, currentMachine } from "./machines.ts";

export type ProjectIconEntry =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "missing"; retryAt: number };

const LOADING: ProjectIconEntry = { status: "loading" };
const NONE: ProjectIconEntry = { status: "missing", retryAt: Infinity };
const RETRY_MS = 15000;
const MISSING_RETRY_MS = 60000;
const TIMEOUT_MS = 30000;
const CONCURRENCY = 4;
const PERSIST_KEY = "tot:project-icons:v1";
const PERSIST_MAX_BYTES = 256 * 1024;
const PERSIST_MAX_ENTRIES = 64;

const entries = new Map<string, ProjectIconEntry>();
const lastReadyKeys = new Map<string, string>();
const requestedKeys = new Map<string, string>();
const settled = new Set<string>();
const inflight = new Set<string>();
const queue: (() => Promise<void>)[] = [];
const listeners = new Set<() => void>();
let running = 0;

let persisted: Record<string, string> | undefined;
function readPersisted() {
  if (persisted) return persisted;
  try {
    const value = JSON.parse(localStorage.getItem(PERSIST_KEY) ?? "{}");
    persisted = value && typeof value === "object" ? value : {};
  } catch {
    persisted = {};
  }
  return persisted!;
}
function writePersisted(key: string, url: string | null) {
  const saved = readPersisted();
  delete saved[key];
  if (url) saved[key] = url;
  const keys = Object.keys(saved);
  for (const old of keys.slice(0, Math.max(0, keys.length - PERSIST_MAX_ENTRIES)))
    delete saved[old];
  try {
    localStorage.setItem(PERSIST_KEY, JSON.stringify(saved));
  } catch {
    // Storage is only a head start; the live fetch still supplies the icon.
  }
}

// Project ids are environment-local; host/account, path and version all bound the cached bytes.
function projectKey(project: Project) {
  const machine = currentMachine();
  return JSON.stringify([
    machine?.instanceId,
    machine?.endpoint,
    machine?.deviceId,
    project.environmentId,
    project.id,
  ]);
}

function iconKey(project: Project) {
  return JSON.stringify([projectKey(project), project.faviconPath, project.faviconVersion]);
}

function set(key: string, entry: ProjectIconEntry) {
  const previous = entries.get(key);
  if (
    previous?.status === "ready" &&
    previous.url.startsWith("blob:") &&
    (entry.status !== "ready" || entry.url !== previous.url)
  )
    URL.revokeObjectURL(previous.url);
  entries.set(key, entry);
  for (const listener of listeners) listener();
}

/** The icon last seen on this browser is shown at once, then revalidated by one fetch per session. */
function entryFor(key: string): ProjectIconEntry | undefined {
  const known = entries.get(key);
  if (known) return known;
  const saved = readPersisted()[key];
  if (typeof saved !== "string" || !saved.startsWith("data:image/")) return undefined;
  const entry: ProjectIconEntry = { status: "ready", url: saved };
  entries.set(key, entry);
  return entry;
}

async function toDataUrl(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return `data:${blob.type.startsWith("image/") ? blob.type : "image/png"};base64,${btoa(binary)}`;
}

// A load event (unlike decode()) settles even while the page is not being painted.
async function displayable(blob: Blob) {
  const persistable = blob.size <= PERSIST_MAX_BYTES;
  // The icon cache owns successful URLs; set() releases replacements, and the catch below releases failed decodes.
  // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
  const url = persistable ? await toDataUrl(blob) : URL.createObjectURL(blob);
  try {
    if (typeof Image !== "undefined") {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("The project icon is not a valid image."));
        image.src = url;
      });
    }
    return { url, persistable };
  } catch (error) {
    if (!persistable) URL.revokeObjectURL(url);
    throw error;
  }
}

/** Keeps a shown icon; otherwise shows the folder until a scheduled retry fetches it again. */
function retryLater(key: string, identity: string, project: Project, delay: number) {
  if (entries.get(key)?.status === "ready") return;
  set(key, { status: "missing", retryAt: Date.now() + delay });
  const timer: unknown = setTimeout(() => {
    if (projectKey(project) === identity && requestedKeys.get(identity) === key)
      requestProjectIcon(project);
  }, delay + 50);
  (timer as { unref?: () => void }).unref?.();
}

async function load(key: string, identity: string, project: Project) {
  try {
    if (key !== iconKey(project)) return;
    const query = new URLSearchParams({ projectId: project.id });
    if (project.environmentId) query.set("environmentId", project.environmentId);
    if (project.faviconVersion) query.set("version", project.faviconVersion);
    const machine = currentMachine();
    if (machine) query.set("cacheAccount", machine.deviceId);
    const path = `/api/project-icon?${query}`;
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const cache = project.faviconVersion ? "force-cache" : "no-cache";
    // Local icons skip apiFetch's credential-less pool: the app's long-lived streams hold its sockets and would queue every icon behind them.
    const response = currentMachine()
      ? await apiFetch(path, { signal, cache })
      : await fetch(path, { signal, cache });
    if (!response.ok) {
      // A host that is starting or reconnecting answers 404 until it knows its projects again.
      // Keep a shown icon and ask again later instead of settling on the folder for the session.
      retryLater(key, identity, project, MISSING_RETRY_MS);
      return;
    }
    settled.add(key);
    const { url, persistable } = await displayable(await response.blob());
    const current = entries.get(key);
    const requested = requestedKeys.get(identity);
    if (requested === key || entries.get(requested ?? "")?.status !== "ready")
      lastReadyKeys.set(identity, key);
    if (current?.status === "ready" && current.url === url) return;
    if (persistable) writePersisted(key, url);
    set(key, { status: "ready", url });
  } catch {
    settled.delete(key);
    retryLater(key, identity, project, RETRY_MS);
  } finally {
    inflight.delete(key);
  }
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    running++;
    void queue.shift()!().finally(() => {
      running--;
      pump();
    });
  }
}

/** Starts at most one fetch per project icon; a transient failure is retried after a short wait. */
export function requestProjectIcon(project: Project | undefined) {
  if (!project?.faviconPath || project.location === "remote") return;
  const key = iconKey(project);
  const projectIdentity = projectKey(project);
  requestedKeys.set(projectIdentity, key);
  const entry = entryFor(key);
  if (entry?.status === "ready") lastReadyKeys.set(projectIdentity, key);
  if (inflight.has(key) || settled.has(key)) return;
  if (entry?.status === "missing" && entry.retryAt > Date.now()) return;
  if (!entry || entry.status === "missing") set(key, LOADING);
  inflight.add(key);
  queue.push(() => load(key, projectIdentity, project));
  pump();
}

export function prefetchProjectIcons(projects: readonly Project[]) {
  for (const project of projects) requestProjectIcon(project);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `missing` means the project has no usable icon, so callers show the folder fallback at once. */
export function peekProjectIcon(project: Project | undefined): ProjectIconEntry {
  if (!project || project.location === "remote") return NONE;
  const current = project.faviconPath ? (entryFor(iconKey(project)) ?? LOADING) : NONE;
  if (current.status === "ready") return current;
  const previous = entries.get(lastReadyKeys.get(projectKey(project)) ?? "");
  return previous?.status === "ready" ? previous : current;
}

export function useProjectIcon(project: Project | undefined): ProjectIconEntry {
  const key = project ? iconKey(project) : null;
  // This cache owns request deduplication, retries and a four-request concurrency limit.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect
  useEffect(() => {
    requestProjectIcon(project);
  }, [key, project]);
  return useSyncExternalStore(subscribe, () => peekProjectIcon(project));
}

/** Warms every known icon as soon as discovery lists it, so rows that mount later paint it at once. */
export function usePrefetchProjectIcons(projects: readonly Project[]) {
  // Warm the same deduplicated cache; this is not a second fetching layer.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect
  useEffect(() => {
    prefetchProjectIcons(projects);
  }, [projects]);
}

export function markProjectIconBroken(project: Project) {
  const key = iconKey(project);
  settled.delete(key);
  writePersisted(key, null);
  set(key, { status: "missing", retryAt: Date.now() + RETRY_MS });
}
