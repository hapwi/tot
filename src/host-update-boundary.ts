import type { Store } from "./store.ts";

type IdentityInput = {
  version: string;
  sourceCommit: string | null;
  workerEnvironmentId: string | null;
  projectExecution: "tot" | null;
};

/** Version and instance fields. No device list and no Tailscale inspection. */
export function hostIdentityView(store: Pick<Store, "get">, input: IdentityInput) {
  return {
    instanceId: store.get("pairing:instanceId") ?? null,
    chatEnvironmentId: store.get("chat-t3-runtime")?.environmentId ?? null,
    workerEnvironmentId: input.workerEnvironmentId,
    previousWorkerEnvironmentId: store.get("tot-project-import-source")?.environmentId ?? null,
    projectExecution: input.projectExecution,
    host: { version: input.version, sourceCommit: input.sourceCommit },
  };
}

/** The session fields the installer checks before it pauses work. No message history. */
export function hostUpdateBoundaryView(store: Pick<Store, "get">) {
  const current = store.get("chat-current-session");
  const session = current ? store.get(`chat-session:${current}`) : undefined;
  return {
    instanceId: store.get("pairing:instanceId") ?? null,
    coordinator: {
      backend: store.get("coordinator-backend") ?? null,
      session: session
        ? {
            environmentId: session.environmentId ?? null,
            state: session.state,
            activeRunId: session.activeRunId ?? null,
            activeInputId: session.activeInputId ?? null,
          }
        : null,
    },
  };
}
