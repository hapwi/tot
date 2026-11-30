import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Store } from "../../src/store.ts";
import { sharedProjectWork } from "../../project-work/workspace.ts";

const store = new Store(process.argv[2]!);
process.once(
  "message",
  async (message: {
    actor: Parameters<typeof sharedProjectWork>[1];
    args: Record<string, unknown>;
    crash?: boolean | "snapshot";
  }) => {
    if (message.crash === "snapshot") {
      const set = store.set.bind(store);
      store.set = (key, value) => {
        set(key, value);
        if (key.startsWith("project-version:snapshot:")) process.exit(79);
      };
    } else if (message.crash) {
      const rename = fs.renameSync;
      fs.renameSync = (...args) => {
        rename(...args);
        process.exit(79);
      };
      syncBuiltinESMExports();
    }
    try {
      const { runProjectWork } = await import("../../project-work/actions.ts");
      process.send!({ value: await runProjectWork(store, message.actor, message.args) });
    } catch (error) {
      process.send!({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      store.close();
    }
  },
);
process.send!("ready");
