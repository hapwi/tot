import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

export type AppHostOwner = { instanceId: string; dataDir: string; unitSha256: string };
export function appHostOwner(receipt: unknown, unit: string): AppHostOwner {
  const value = receipt as Partial<AppHostOwner> & { product?: string };
  if (
    !value ||
    value.product !== "Tot" ||
    typeof value.instanceId !== "string" ||
    !value.instanceId ||
    typeof value.dataDir !== "string" ||
    !isAbsolute(value.dataDir) ||
    typeof value.unitSha256 !== "string" ||
    createHash("sha256").update(unit).digest("hex") !== value.unitSha256
  )
    throw new Error("The local Tot service no longer matches its installation. It was preserved.");
  return { instanceId: value.instanceId, dataDir: value.dataDir, unitSha256: value.unitSha256 };
}

type Command = {
  id: string;
  action: "start" | "install" | "prepare-update" | "stop";
  instanceId?: string;
};

/** A new helper has an empty owner. Stop only the instance the desktop remembered. */
export function ownerForStop(
  memory: AppHostOwner | null,
  requested: string | null | undefined,
  installed: AppHostOwner | null,
): AppHostOwner {
  if (memory) {
    if (!installed || JSON.stringify(installed) !== JSON.stringify(memory))
      throw new Error("The hosting app no longer owns this local Tot service. It was preserved.");
    return memory;
  }
  if (!requested) throw new Error("The hosting app has no recorded Tot instance to stop.");
  if (!installed || installed.instanceId !== requested)
    throw new Error("The hosting app no longer owns this local Tot service. It was preserved.");
  return installed;
}
export type HostSessionReply =
  | { id: string; kind: "result"; value: unknown }
  | { id: string; kind: "progress"; text: string }
  | { id: string; kind: "error"; message: string; stderr?: string };

/** A private parent/child channel owns only this app's local Tot services.
 * Finish an accepted install before stopping, including if the desktop crashes.
 */
export function appHostSession(
  channel: {
    receive: (listener: (message: unknown) => void) => void;
    disconnected: (listener: () => void) => void;
    connected?: () => boolean;
    send: (message: HostSessionReply) => void;
    finish: (failed: boolean) => void;
  },
  operations: {
    start: () => Promise<unknown>;
    install: (progress: (text: string) => void) => Promise<unknown>;
    prepareUpdate?: () => Promise<unknown>;
    stop: (instanceId?: string) => Promise<void>;
  },
) {
  let pending = Promise.resolve();
  let closing = false;
  const stops = new Set<string>();
  const stop = (id?: string, instanceId?: string) => {
    if (id) stops.add(id);
    if (closing) return;
    closing = true;
    void pending.then(async () => {
      try {
        await operations.stop(instanceId);
        for (const id of stops) channel.send({ id, kind: "result", value: null });
        channel.finish(false);
      } catch (error) {
        for (const id of stops) channel.send({ id, kind: "error", message: String(error) });
        stops.clear();
        if (channel.connected?.()) closing = false;
        else channel.finish(true);
      }
    });
  };
  channel.disconnected(() => stop());
  channel.receive((message) => {
    if (!message || typeof message !== "object") return;
    const { id, action, instanceId } = message as Partial<Command>;
    if (
      typeof id !== "string" ||
      !id ||
      !["start", "install", "prepare-update", "stop"].includes(action ?? "")
    )
      return;
    if (action === "stop") return stop(id, typeof instanceId === "string" ? instanceId : undefined);
    if (closing) return channel.send({ id, kind: "error", message: "Tot is shutting down." });
    pending = pending.then(async () => {
      try {
        if (closing) throw new Error("Tot is shutting down.");
        const value =
          action === "start"
            ? await operations.start()
            : action === "prepare-update"
              ? await operations.prepareUpdate!()
              : await operations.install((text) => channel.send({ id, kind: "progress", text }));
        channel.send({ id, kind: "result", value });
      } catch (error) {
        channel.send({
          id,
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          ...(error &&
          typeof error === "object" &&
          "stderr" in error &&
          typeof error.stderr === "string"
            ? { stderr: error.stderr.slice(-65536) }
            : {}),
        });
      }
    });
  });
}
