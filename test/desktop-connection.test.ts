import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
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
  const cookies: Record<string, unknown>[] = [];
  const invitationPath = join(directory, "invitation.json");
  writeFileSync(
    invitationPath,
    JSON.stringify({
      protocol: "tot-pairing-v1",
      endpoint: "https://tot.example.test",
      origin: "https://tot.example.test",
      instanceId: "existing-linux-instance",
      code: "a".repeat(43),
      expiresAt: Date.now() + 300000,
    }),
  );
  Reflect.set(globalThis, "__totHostSetupCalls", 0);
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
    app: { getPath: () => directory, isPackaged: true },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [invitationPath] }) },
    session: {
      defaultSession: {
        cookies: {
          set: async (cookie: Record<string, unknown>) => {
            cookies.push(cookie);
          },
        },
      },
    },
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
      if (specifier.endsWith("local-host.ts"))
        return next(
          "data:text/javascript,export async function setupLocalHost(){globalThis.__totHostSetupCalls++;return {mode:'host',origin:'http://127.0.0.1:4317'}}",
          context,
        );
      return next(
        specifier === "electron"
          ? "data:text/javascript,export const {app,ipcMain,BrowserWindow,dialog,session}=globalThis.__totTestElectron"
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
    Reflect.deleteProperty(globalThis, "__totHostSetupCalls");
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
  assert.equal(Reflect.get(globalThis, "__totHostSetupCalls"), 0);
  t.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(String(input), "https://tot.example.test/pairing/exchange");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("origin"), "https://tot.example.test");
    assert.equal(headers.get("x-tot-instance"), "existing-linux-instance");
    return Response.json({
      instanceId: "existing-linux-instance",
      endpoint: "https://tot.example.test",
      accessToken: "b".repeat(43),
      expiresAt: Date.now() + 86400000,
    });
  });
  const imported = chooseConnection();
  const importingWindow = windows.at(-1)!;
  assert.deepEqual(
    await handlers.get("tot:connection:1")!(
      { sender: importingWindow.webContents, senderFrame: importingWindow.webContents.mainFrame },
      "invitation",
    ),
    { ok: true },
  );
  assert.deepEqual(await imported, { mode: "remote", origin: "https://tot.example.test" });
  assert.equal(cookies.length, 1);
  assert.equal(cookies[0].httpOnly, true);
  assert.equal(cookies[0].secure, true);
  assert.equal(
    readFileSync(join(directory, "connection.json"), "utf8").includes("accessToken"),
    false,
  );
  assert.equal(Reflect.get(globalThis, "__totHostSetupCalls"), 0);
  const hosted = chooseConnection();
  const hostingWindow = windows.at(-1)!;
  assert.deepEqual(
    await handlers.get("tot:connection:1")!(
      { sender: hostingWindow.webContents, senderFrame: hostingWindow.webContents.mainFrame },
      "host",
    ),
    { ok: true },
  );
  assert.deepEqual(await hosted, { mode: "host", origin: "http://127.0.0.1:4317" });
  assert.deepEqual(await savedConnection(), { mode: "host", origin: "http://127.0.0.1:4317" });
  assert.equal(Reflect.get(globalThis, "__totHostSetupCalls"), 1);
});
