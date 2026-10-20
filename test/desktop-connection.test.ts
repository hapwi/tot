import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

test("a remote desktop starts without a host default and retains only the selected exact origin", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-desktop-connection-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  assert.ok(platform);
  const override = process.env.TOT_DESKTOP_SERVICE;
  delete process.env.TOT_DESKTOP_SERVICE;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const handlers = new Map<
    string,
    (event: unknown, input: unknown) => Promise<Record<string, unknown>>
  >();
  const windows: SetupWindow[] = [];
  class SetupWindow {
    events = new Map<string, () => void>();
    webContents = { id: 1, mainFrame: { url: "" }, setWindowOpenHandler() {}, on() {} };
    constructor() {
      windows.push(this);
    }
    on(name: string, handler: () => void) {
      this.events.set(name, handler);
    }
    async loadFile(path: string) {
      this.webContents.mainFrame.url = pathToFileURL(path).href;
    }
    close() {
      const closed = this.events.get("closed");
      assert.ok(closed);
      closed();
    }
  }
  Reflect.set(globalThis, "__totTestElectron", {
    app: { getPath: () => directory },
    ipcMain: {
      on() {},
      handle: (
        name: string,
        handler: (event: unknown, input: unknown) => Promise<Record<string, unknown>>,
      ) => handlers.set(name, handler),
      removeHandler: (name: string) => handlers.delete(name),
    },
    BrowserWindow: SetupWindow,
  });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(
        specifier === "electron"
          ? "data:text/javascript,export const {app,ipcMain,BrowserWindow}=globalThis.__totTestElectron"
          : specifier,
        context,
      );
    },
  });
  t.after(() => {
    hook.deregister();
    Object.defineProperty(process, "platform", platform);
    if (override === undefined) delete process.env.TOT_DESKTOP_SERVICE;
    else process.env.TOT_DESKTOP_SERVICE = override;
    Reflect.deleteProperty(globalThis, "__totTestElectron");
    rmSync(directory, { recursive: true, force: true });
  });
  const { savedConnection, chooseConnection } = await import("../desktop/connection.ts");
  assert.equal(await savedConnection(), null);
  const chosen = chooseConnection(null, null);
  const setup = windows.at(-1);
  const handle = handlers.get("tot:connection:1");
  assert.ok(handle && setup);
  const event = { sender: setup.webContents, senderFrame: setup.webContents.mainFrame };
  assert.equal((await handle(event, null)).origin, "");
  for (const value of [
    "http://127.0.0.1:4317",
    "http://remote.example.test",
    "https://tot.example.test/path",
    "https://user:secret@tot.example.test",
  ]) {
    assert.ok((await handle(event, value)).error);
  }
  await assert.rejects(
    handle({ ...event, sender: {} }, "https://other.example.test"),
    /only available in the local setup window/,
  );
  assert.deepEqual(await handle(event, "https://tot.example.test"), { ok: true });
  assert.deepEqual(await chosen, { mode: "remote", origin: "https://tot.example.test" });
  assert.deepEqual(await savedConnection(), { mode: "remote", origin: "https://tot.example.test" });
});
