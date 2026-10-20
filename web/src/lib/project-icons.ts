import { useEffect, useSyncExternalStore } from "react";
import type { Project } from "./api.ts";
import { apiFetch, currentMachine, subscribeMachines } from "./machines.ts";

export type ProjectIconEntry =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "missing"; retryAt: number };

const LOADING: ProjectIconEntry = { status: "loading" };
const NONE: ProjectIconEntry = { status: "missing", retryAt: Infinity };
const RETRY_MS = 15000;
const entries = new Map<string, ProjectIconEntry>();
const listeners = new Set<() => void>();

// Project ids are only unique within one T3 environment, and a changed favicon path means a new asset.
function iconKey(project: Project) {
  const machine = currentMachine();
  return JSON.stringify([machine?.instanceId, machine?.endpoint, project.id, project.faviconPath]);
}

function set(key: string, entry: ProjectIconEntry) {
  entries.set(key, entry);
  for (const listener of listeners) listener();
}

async function decoded(blob: Blob) {
  const url = URL.createObjectURL(blob);
  try {
    if (typeof Image !== "undefined") {
      const image = new Image();
      image.src = url;
      await image.decode();
    }
    return url;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function load(key: string, project: Project, pending: ProjectIconEntry) {
  try {
    const response = await apiFetch(
      `/api/project-icon?projectId=${encodeURIComponent(project.id)}`,
      {
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      if (entries.get(key) === pending) set(key, NONE);
      return;
    }
    const url = await decoded(await response.blob());
    if (entries.get(key) === pending) set(key, { status: "ready", url });
    else URL.revokeObjectURL(url);
  } catch {
    if (entries.get(key) === pending)
      set(key, { status: "missing", retryAt: Date.now() + RETRY_MS });
  }
}

/** Starts at most one fetch per project icon; a transient failure is retried after a short wait. */
export function requestProjectIcon(project: Project | undefined) {
  if (!project?.faviconPath) return;
  const key = iconKey(project);
  const entry = entries.get(key);
  if (entry && (entry.status !== "missing" || entry.retryAt > Date.now())) return;
  const pending: ProjectIconEntry = { status: "loading" };
  entries.set(key, pending);
  void load(key, project, pending);
}

export function prefetchProjectIcons(projects: readonly Project[]) {
  for (const project of projects) requestProjectIcon(project);
}

function reset() {
  for (const entry of entries.values())
    if (entry.status === "ready") URL.revokeObjectURL(entry.url);
  entries.clear();
  for (const listener of listeners) listener();
}
subscribeMachines(reset);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `none` means the project has no usable icon, so callers show the folder fallback at once. */
export function peekProjectIcon(project: Project | undefined): ProjectIconEntry {
  return project?.faviconPath ? (entries.get(iconKey(project)) ?? LOADING) : NONE;
}

export function useProjectIcon(project: Project | undefined): ProjectIconEntry {
  useEffect(() => {
    requestProjectIcon(project);
  }, [project?.id, project?.faviconPath]);
  return useSyncExternalStore(subscribe, () => peekProjectIcon(project));
}

/** Warms every known icon as soon as discovery lists it, so rows that mount later paint it at once. */
export function usePrefetchProjectIcons(projects: readonly Project[]) {
  useEffect(() => {
    prefetchProjectIcons(projects);
  }, [projects]);
}

export function markProjectIconBroken(project: Project) {
  set(iconKey(project), { status: "missing", retryAt: Date.now() + RETRY_MS });
}
