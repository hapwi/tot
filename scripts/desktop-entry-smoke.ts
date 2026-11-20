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
    await writeFile(
      harness,
      `
import { app, dialog, safeStorage } from 'electron';
app.setPath('appData', ${JSON.stringify(profile)});
app.disableHardwareAcceleration();
// This fixture has no saved credentials. Avoid prompting for the runner's OS keychain.
safeStorage.isEncryptionAvailable = () => false;
safeStorage.isAsyncEncryptionAvailable = async () => false;
dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
const timer = setTimeout(() => { console.error('Desktop entry never loaded its host.'); app.exit(1); }, 20000);
let crashedContents;
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', async () => {
    if (contents.getURL() !== ${JSON.stringify(`${origin}/`)}) return;
    try {
      const body = await contents.executeJavaScript('document.body.textContent');
      if (body !== 'Tot startup fixture') throw new Error('Unexpected desktop document.');
      if (!crashedContents) {
        crashedContents = contents;
        process.kill(contents.getOSProcessId(), "SIGKILL");
        return;
      }
      if (contents !== crashedContents) throw new Error('Expected the same window to recover.');
      clearTimeout(timer);
      console.log('Real desktop entry loaded its selected host. Chat recovered after renderer loss.');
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
      timeout: 30000,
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
