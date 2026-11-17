/** Focused real-Electron check; uses a disposable profile and synthetic credentials only. */
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stageDesktopSource } from "../../scripts/source-build.ts";

const directory = await mkdtemp(join(tmpdir(), "tot-passkey-electron-"));
try {
  const source = join(directory, "source");
  const output = join(directory, "staged");
  await mkdir(source);
  await writeFile(join(source, "package.json"), '{"type":"module"}');
  await writeFile(join(source, "main.ts"), "export {};\n");
  for (const name of ["browser-input-preload.cts", "browser-passkey-bridge.ts"])
    await writeFile(
      join(source, name),
      await readFile(new URL(`../../desktop/${name}`, import.meta.url), "utf8"),
    );
  await stageDesktopSource(source, output);
  await writeFile(
    join(directory, "main.cjs"),
    `
    const { app, BrowserWindow } = require("electron");
    const { createServer } = require("node:http");
    const path = require("node:path");
    app.setPath("userData", path.join(__dirname, "profile"));
    app.disableHardwareAcceleration();
    let server;
    const timer = setTimeout(() => { console.error("Passkey fixture timed out"); app.exit(1); }, 15000);
    app.whenReady().then(async () => {
      server = createServer((req, res) => res.end('<!doctype html><title>Synthetic passkey check</title>'));
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "staged/browser-input-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, additionalArguments: ["--tot-browser-passkeys"] } });
      win.webContents.on("preload-error", (_event, _path, error) => { console.error(error); app.exit(1); });
      win.webContents.ipc.handle("tot:passkey-get", (_event, options) => {
        if (!(options.challenge instanceof Uint8Array) || options.challenge[0] !== 7) throw new Error("Challenge lost across isolation");
        return { success: true, data: { credentialId: "AQ", clientDataJSON: "Ag", authenticatorData: "Aw", signature: "BA", userHandle: null } };
      });
      await win.loadURL("http://127.0.0.1:" + server.address().port);
      const result = await win.webContents.executeJavaScript('(async () => { const c = await navigator.credentials.get({ publicKey: { challenge: new Uint8Array([7]) } }); return { credential: c instanceof PublicKeyCredential, assertion: c.response instanceof AuthenticatorAssertionResponse, signature: [...new Uint8Array(c.response.signature)], json: c.toJSON(), conditional: await PublicKeyCredential.isConditionalMediationAvailable(), node: typeof require }; })()');
      if (!result.credential || !result.assertion || result.signature[0] !== 4 || result.json.id !== "AQ" || result.conditional || result.node !== "undefined") throw new Error(JSON.stringify(result));
      console.log("PASS: sandboxed isolated preload, typed challenge, credential prototypes, buffers, JSON and capability reporting");
      clearTimeout(timer); win.destroy(); server.close(); app.quit();
    }).catch(error => { console.error(error); app.exit(1); });
  `,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const executable =
    process.platform === "darwin"
      ? "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
      : "node_modules/electron/dist/electron";
  const { stdout } = await promisify(execFile)(
    resolve(executable),
    [
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      join(directory, "main.cjs"),
    ],
    { env, timeout: 20000 },
  );
  console.log(stdout.trim());
} finally {
  await rm(directory, { recursive: true, force: true });
}
