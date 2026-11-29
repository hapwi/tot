import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bundledClient } from "../desktop/client-assets.ts";

const session = {
  id: "fixture-session",
  environmentId: "fixture-environment",
  threadId: "fixture-thread",
  state: "idle",
};
const selection = {
  providerId: "codex",
  providerTitle: "Codex",
  modelId: "fixture-model",
  modelTitle: "Fixture model",
  options: {},
  environmentId: session.environmentId,
};
const snapshot = {
  instanceId: "fixture-host",
  service: { version: "10.0.0" },
  projectExecution: "tot",
  connection: null,
  discovery: null,
  selection,
  coordinator: { backend: "tot-t3", nativeClient: true, session, selection },
};
const notice = (phase: "installing" | "completed") => ({
  instanceId: "fixture-host",
  request: { id: "update", version: "10.0.0", phase },
});
/** Exercise the actual desktop entry point, including its window and reconnect setup.
 * The fixture has no provider, account, local service or persistent conversation.
 */
export async function smokeDesktopEntry(executable: string, desktop: string) {
  const directory = await mkdtemp(join(tmpdir(), "tot-desktop-entry-"));
  const client = join(desktop, "client");
  let origin = "";
  let assets: Awaited<ReturnType<typeof bundledClient>>;
  let receiptChecks = 0;
  let finishBootstrap!: () => void;
  const holdBootstrap = () =>
    new Promise<void>((resolve) => {
      finishBootstrap = resolve;
    });
  let bootstrap = holdBootstrap();
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", origin);
      const json = (value: unknown) =>
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (req.url === "/api/workbench/capabilities?view=readiness")
        return json({ service: "tot-workbench", ready: true });
      if (url.pathname === "/fixture/open-chat") {
        finishBootstrap();
        return json({ ok: true });
      }
      if (url.pathname === "/fixture/hold-chat") {
        bootstrap = holdBootstrap();
        return json({ ok: true });
      }
      if (url.pathname === "/api/host-app-update") {
        return json({
          ...notice("completed"),
          // A completed receipt cannot win until the exact host app and backend have landed.
          appVersion: ++receiptChecks === 1 ? "9.0.0" : "10.0.0",
          backendVersion: "10.0.0",
        });
      }
      if (url.pathname === "/api/chat/bootstrap") {
        req.resume();
        // The window must open independently of this request and the conversation stream.
        await bootstrap;
        return json({
          native: true,
          environmentId: session.environmentId,
          threadId: session.threadId,
          shell: { ...snapshot, harnessPending: true },
        });
      }
      if (url.pathname === "/api/state") return json(snapshot);
      const file = await assets({ url: url.href, method: req.method ?? "GET" });
      if (file) {
        return res
          .writeHead(file.status, Object.fromEntries(file.headers))
          .end(Buffer.from(await file.arrayBuffer()));
      }
      res.writeHead(404, { "content-type": "application/json" }).end("{}");
    })().catch((error) => res.destroy(error));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No desktop fixture listener.");
    origin = `http://127.0.0.1:${address.port}`;
    assets = await bundledClient(client, origin);
    const profile = join(directory, "profile");
    await mkdir(profile);
    const harness = join(directory, "entry.mjs");
    const triggerUpdate = `(async () => {
      await window.totDesktop.observeHostUpdate(${JSON.stringify(notice("installing"))});
      await window.totDesktop.observeHostUpdate(null);
    })()`;
    await writeFile(
      harness,
      `
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
app.setPath('appData', ${JSON.stringify(profile)});
app.disableHardwareAcceleration();
// This fixture has no saved credentials. Avoid prompting for the runner's OS keychain.
safeStorage.isEncryptionAvailable = () => false;
safeStorage.isAsyncEncryptionAvailable = async () => false;
dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
let step = 'loading host';
const timer = setTimeout(() => { console.error('Desktop entry timed out while ' + step); app.exit(1); }, 25000);
let navigationCount = 0;
let crashedContents;
const waitUntil = async (predicate, timeout = 3000) => {
  const deadline = Date.now() + timeout;
  do {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw new Error('Timed out while ' + step);
};
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', ({ level, message }) => {
    if (level === 'error') console.error(message);
  });
  contents.on('did-finish-load', async () => {
    if (contents.getURL() !== ${JSON.stringify(`${origin}/`)}) return;
    try {
      const navigation = ++navigationCount;
      const window = BrowserWindow.fromWebContents(contents);
      if (!window) throw new Error('No desktop window.');
      const updateView = () => window.contentView.children.find(
        (view) => view.webContents?.getURL().endsWith('/service-screen.html'),
      );
      step = 'revealing the loaded page before chat catches up';
      await waitUntil(() => window.isVisible() && !updateView() && contents.backgroundThrottling);
      const hasComposer = () => contents.executeJavaScript('!!document.querySelector("[data-chat-composer-form]")');
      if (await hasComposer()) throw new Error('The fixture did not hold back the conversation.');
      step = 'rendering native chat after the window is visible';
      await fetch(${JSON.stringify(origin)} + '/fixture/open-chat');
      await waitUntil(hasComposer);
      if (navigation < 3) await fetch(${JSON.stringify(origin)} + '/fixture/hold-chat');
      if (navigation === 1) {
        step = 'checking the update receipt without renderer confirmation';
        await contents.executeJavaScript(${JSON.stringify(triggerUpdate)});
        if (!updateView()) throw new Error('The pending host update did not show recovery.');
      } else if (navigation === 2) {
        crashedContents = contents;
        step = 'recovering the renderer';
        process.kill(contents.getOSProcessId(), "SIGKILL");
      } else {
        if (contents !== crashedContents) throw new Error('Expected the same window to recover.');
        clearTimeout(timer);
        console.log('Real desktop entry loaded its selected host. Window reveal, update recovery and renderer restart passed.');
        app.exit(0);
      }
    } catch (error) {
      console.error(error);
      console.error(await contents.executeJavaScript('document.body.innerText.slice(0, 600)').catch(() => ''));
      app.exit(1);
    }
  });
});
await import(${JSON.stringify(pathToFileURL(join(desktop, "main.js")).href)});
`,
    );
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(TOT_|T3_|T3CODE_|ELECTRON_RUN_AS_NODE|APPIMAGE|APPDIR)/.test(key),
      ),
    );
    const result = await promisify(execFile)(executable, [harness], {
      env: {
        ...environment,
        HOME: directory,
        XDG_CONFIG_HOME: profile,
        XDG_DATA_HOME: join(directory, "data"),
        TOT_DESKTOP_SERVICE: origin,
      },
      timeout: 35000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
    if (receiptChecks !== 2) throw new Error("The desktop did not wait for the exact host app and backend versions.");
    if (!result.stdout.includes("Real desktop entry loaded its selected host."))
      throw new Error("Desktop entry exited without loading the selected host.");
    console.log(result.stdout.trim());
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await smokeDesktopEntry(resolve(process.argv[2]), resolve(process.argv[3]));
