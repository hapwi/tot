import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { TotChatRuntime } from "../src/chat/runtime.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import { TotChatHandoff } from "../src/chat/handoff.ts";

// Offline app-owned setup. Never edit provider/T3 databases or manufacture a model turn.
const [command, json = "{}"] = process.argv.slice(2);
if (
  !["setup", "update", "status", "prepare", "acknowledge-idle", "activate", "cancel"].includes(
    command,
  )
)
  throw new Error(
    "Usage: node --env-file-if-exists=.env.local scripts/chat.ts setup|update|status|prepare|acknowledge-idle JSON|activate JSON|cancel JSON. Tot must be stopped.",
  );
const exec = promisify(execFile);
const state = await exec("systemctl", [
  "--user",
  "show",
  "tot-local.service",
  "-p",
  "ActiveState",
  "--value",
]);
if (state.stdout.trim() !== "inactive")
  throw new Error("Stop the Tot service at a safe boundary before offline setup.");
const directory =
  process.env.TOT_DATA_DIR ??
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "tot");
const store = new Store(directory),
  roles = new Connections(store);
const native = new ProviderCoordinator(
  store,
  roles.worker,
  directory,
  "http://127.0.0.1:4317",
  () => {},
);
native.stream = new WorkerStream(store, roles.worker, native, () => {});
const chat = new T3ChatCoordinator(
  store,
  roles.worker,
  directory,
  "http://127.0.0.1:4317",
  () => {},
);
chat.stream = native.stream;
const runtime = new TotChatRuntime(store, directory, resolve(import.meta.dirname, ".."));
const handoff = new TotChatHandoff(store, roles, native, chat, runtime, () => {});
try {
  const input = JSON.parse(json);
  if (command === "update" && chat.active() && native.stream.view().authenticated)
    await chat.discover();
  const result =
    command === "update"
      ? await runtime.install({
          update: true,
          heldSourceSha256:
            typeof input.heldSourceSha256 === "string" ? input.heldSourceSha256 : undefined,
        })
      : command === "status"
        ? handoff.view()
        : command === "setup"
          ? await handoff.setup()
          : command === "prepare"
            ? await handoff.prepare()
            : command === "acknowledge-idle"
              ? await handoff.acknowledgeIdle(input)
              : command === "activate"
                ? await handoff.activate({ ...input, resume: false })
                : handoff.cancel(input);
  // Only public, bounded setup/identity fields. Credentials stay inside app-owned storage.
  console.log(JSON.stringify(result, null, 2));
} finally {
  native.close();
  chat.close();
  store.db.close();
}
