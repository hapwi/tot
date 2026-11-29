import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

/** Exercise the actual desktop entry point, including its window and reconnect setup.
 * The fixture has no provider, account, local service or persistent conversation.
 */
export async function smokeDesktopEntry(executable: string, desktop: string) {
  const directory = await mkdtemp(join(tmpdir(), "tot-desktop-entry-"));
  const server = createServer((req, res) => {
    if (req.url === "/api/workbench/capabilities?view=readiness") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ service: "tot-workbench", ready: true }));
    } else if (req.url === "/") {
      res.setHeader("content-type", "text/html");
      res.end("<!doctype html><title>Tot startup fixture</title><body>Tot startup fixture</body>");
    } else {
      res.writeHead(404).end();
    }
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No desktop fixture listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const profile = join(directory, "profile");
    await mkdir(profile);
    const harness = join(directory, "entry.mjs");
    const triggerUpdate = `(async () => {
      const notice = (phase) => ({
        instanceId: "fixture-host", request: { id: "update", version: "10.0.0", phase },
      });
      await window.totDesktop.observeHostUpdate(notice("installing"));
      await window.totDesktop.observeHostUpdate(null);
      void window.totDesktop.observeHostUpdate(notice("completed"));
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
let recoveryPhase = 'startup';
let crashedContents;
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', async () => {
    if (contents.getURL() !== ${JSON.stringify(`${origin}/`)}) return;
    try {
      const body = await contents.executeJavaScript('document.body.textContent');
      if (body !== 'Tot startup fixture') throw new Error('Unexpected desktop document.');
      if (recoveryPhase === 'startup') {
        recoveryPhase = 'acknowledge';
        step = 'triggering recovery';
        await contents.executeJavaScript(${JSON.stringify(triggerUpdate)});
        return;
      }
      if (!crashedContents) {
        step = 'waiting for the update view';
        const window = BrowserWindow.fromWebContents(contents);
        if (!window) throw new Error('No recovered desktop window.');
        const updateView = () => window.contentView.children.find(
          (view) => view.webContents?.getURL().endsWith('/service-screen.html'),
        );
        // The document event precedes serviceRecovery marking its page ready.
        for (let check = 0; check < 100; check++) {
          const view = updateView();
          const stage = view && await view.webContents.executeJavaScript(
            "document.getElementById('stage-label')?.textContent",
          );
          if (stage === 'Restoring your conversation') break;
          if (check === 99) throw new Error('Did not reach conversation recovery. Screen stage: ' + stage);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        if (contents.backgroundThrottling)
          throw new Error('The covered conversation cannot be throttled during recovery.');
        if (recoveryPhase === 'acknowledge') {
          step = 'acknowledging chat readiness';
          const acknowledged = await contents.executeJavaScript('window.totDesktop.reportConversationReady()');
          if (!acknowledged || updateView() || !contents.backgroundThrottling)
            throw new Error('The recovered document did not dismiss its update screen.');
          recoveryPhase = 'fallback';
          await contents.executeJavaScript(${JSON.stringify(triggerUpdate)});
          return;
        }
        // Reproduce a silent chat renderer. Verify Electron reveals the host page even
        // if the renderer never sends its readiness signal, with no click or restart.
        step = 'reopening without a chat signal';
        const deadline = Date.now() + 10000;
        while (updateView() && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 50));
        if (updateView() || !contents.backgroundThrottling)
          throw new Error('The loaded host stayed hidden after the chat deadline.');
        crashedContents = contents;
        step = 'recovering the renderer';
        process.kill(contents.getOSProcessId(), "SIGKILL");
        return;
      }
      if (contents !== crashedContents) throw new Error('Expected the same window to recover.');
      clearTimeout(timer);
      console.log('Real desktop entry loaded its selected host. Update recovery and renderer restart passed.');
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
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
        TOT_DESKTOP_DEV_URL: origin,
      },
      timeout: 35000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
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
