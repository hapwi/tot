import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  appHostSession,
  appHostOwner,
  ownerForStop,
  type AppHostOwner,
} from "../src/app-host-session.ts";
import { serviceFile, serviceStart, serviceStop } from "../src/host-service.ts";
import { Store } from "../src/store.ts";
import { TotChatRuntime } from "../src/chat/runtime.ts";

if (!process.send || !process.connected)
  throw new Error("A hosting Tot app must own this session.");
const root = resolve(import.meta.dirname, "..");
const exec = promisify(execFile);
const send = process.send.bind(process);
let owner: AppHostOwner | null = null;
async function installedOwner() {
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library/Application Support/tot-host")
      : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "tot-host");
  let receipt: unknown;
  try {
    receipt = JSON.parse(await readFile(join(base, "installation.json"), "utf8"));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
  let unit: string;
  try {
    unit = await readFile(serviceFile("tot-local.service"), "utf8");
  } catch (error) {
    // A host still on its systemd or launchd unit has no supervisor spec until the install that
    // moves it under the app runs; the installer verifies that legacy unit itself.
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
  return appHostOwner(receipt, unit);
}
async function ownInstalledHost() {
  const installed = await installedOwner();
  if (!installed || (owner && installed.instanceId !== owner.instanceId))
    throw new Error("The hosting app's local Tot instance changed. Its services were preserved.");
  owner = installed;
}
appHostSession(
  {
    receive: (listener) => process.on("message", listener),
    disconnected: (listener) => {
      process.once("disconnect", listener);
      process.once("SIGINT", listener);
      process.once("SIGTERM", listener);
    },
    connected: () => process.connected,
    send: (message) => {
      if (process.connected) send(message, () => {});
    },
    finish: (failed) => {
      process.exitCode = failed ? 1 : 0;
      if (process.connected) process.disconnect?.();
    },
  },
  {
    start: async () => {
      await ownInstalledHost();
      await serviceStart("tot-local.service");
      return owner;
    },
    prepareUpdate: async () => {
      await ownInstalledHost();
      // Stop intake before inspecting its final input receipts. No new user or
      // background dispatch can race the authoritative native pause boundary.
      await serviceStop("tot-local.service");
      let store: Store | undefined;
      try {
        store = new Store(owner!.dataDir);
        const runtime = store.get("chat-t3-runtime");
        if (runtime && store.get("coordinator-backend") === "tot-t3") {
          const unit = serviceFile("tot-chat.service");
          if (
            runtime.unitPath !== unit ||
            createHash("sha256")
              .update(await readFile(unit))
              .digest("hex") !== runtime.unitSha256
          )
            throw new Error("The bundled Tot engine service changed. It was preserved.");
          await new TotChatRuntime(store, owner!.dataDir, root).updateBoundary(runtime, {
            pauseActive: true,
          });
        }
      } catch (error) {
        // A refused update leaves the original app and work available for the
        // user to resolve the decision, opt-out or uncertain delivery.
        try {
          await serviceStart("tot-local.service");
        } catch (restoreError) {
          throw new AggregateError(
            [error, restoreError],
            "Tot could not prepare the update or restore its existing host.",
          );
        }
        throw error;
      } finally {
        store?.close();
      }
      return owner;
    },
    install: async (progress) => {
      const installed = await installedOwner();
      if (installed) {
        if (owner && installed.instanceId !== owner.instanceId)
          throw new Error("The Tot host changed.");
        owner = installed;
      }
      const child = exec(join(root, "bin/node"), [join(root, "scripts/host-install.ts")], {
        cwd: root,
        timeout: 600000,
        maxBuffer: 65536,
      });
      child.child.stderr?.on("data", (chunk: Buffer) => progress(chunk.toString()));
      let stdout: string;
      try {
        ({ stdout } = await child);
      } catch (error) {
        // Retain the installer's actual failure while still owning a verified rollback.
        try {
          await ownInstalledHost();
        } catch {}
        throw error;
      }
      await ownInstalledHost();
      return JSON.parse(stdout.trim().split("\n").at(-1)!);
    },
    stop: async (instanceId?: string) => {
      const installed = await installedOwner();
      owner = ownerForStop(owner, instanceId, installed);
      let stopNative = false;
      const db = new DatabaseSync(join(owner.dataDir, "tot.sqlite"), { readOnly: true });
      try {
        const row = db.prepare("SELECT value FROM settings WHERE key='chat-t3-runtime'").get();
        const runtime = row && JSON.parse(String(row.value));
        if (runtime) {
          const unit = serviceFile("tot-chat.service");
          if (
            runtime.unitPath !== unit ||
            typeof runtime.unitSha256 !== "string" ||
            createHash("sha256")
              .update(await readFile(unit))
              .digest("hex") !== runtime.unitSha256
          )
            throw new Error("The bundled Tot engine service changed. It was preserved.");
          stopNative = true;
        }
      } finally {
        db.close();
      }
      // Stop intake first so it cannot restart the bundled native engine during shutdown.
      await serviceStop("tot-local.service");
      if (stopNative) await serviceStop("tot-chat.service");
    },
  },
);
