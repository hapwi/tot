import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { runtimeSource } from "../src/runtime-source.ts";

const root = resolve(import.meta.dirname, "..");
const electronPath = join(root, "node_modules/electron/path.txt");
const executable = existsSync(electronPath)
  ? join(root, "node_modules/electron/dist", readFileSync(electronPath, "utf8").trim())
  : null;

test(
  "Mac window geometry survives two real Electron launches",
  {
    skip:
      process.platform !== "darwin"
        ? "Mac-only launch verification"
        : !executable && "Electron runtime is not installed",
    timeout: 45000,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "tot-mac-window-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(join(directory, "profile"));
    await writeFile(
      join(directory, "window-state.mjs"),
      runtimeSource(await readFile(join(root, "desktop/window-state.ts"), "utf8")),
    );
    await writeFile(
      join(directory, "main.mjs"),
      `
import { app, BrowserWindow, screen } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { readWindowState, initialWindowState, rememberWindowState } from './window-state.mjs';
const file = ${JSON.stringify(join(directory, "state.json"))};
const expectedFile = ${JSON.stringify(join(directory, "expected.json"))};
app.setPath('userData', ${JSON.stringify(join(directory, "profile"))});
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
 const primary = screen.getPrimaryDisplay().workArea;
 const phase = process.argv.at(-1);
 const state = initialWindowState(readWindowState(file), screen.getAllDisplays().map(d => d.workArea), primary);
 const { maximized, fullscreen, ...bounds } = state;
 const window = new BrowserWindow({ ...bounds, show: false, minWidth: 360, minHeight: 320, webPreferences: { sandbox: true } });
 rememberWindowState(window, file, state);
 window.once('ready-to-show', async () => {
  if (phase === 'save') {
   window.setBounds({ x: primary.x + 60, y: primary.y + 50, width: Math.min(880, primary.width - 100), height: Math.min(620, primary.height - 100) });
   await new Promise(resolve => setTimeout(resolve, 150));
   writeFileSync(expectedFile, JSON.stringify(window.getBounds()));
  } else {
   const expected = JSON.parse(readFileSync(expectedFile, 'utf8'));
   if (JSON.stringify(window.getBounds()) !== JSON.stringify(expected)) {
    console.error('Restored geometry differs', window.getBounds(), expected); app.exit(1); return;
   }
  }
  window.close();
 });
 await window.loadURL('data:text/html,<title>Tot window placement fixture</title><body>Window placement fixture</body>');
}).catch(error => { console.error(error); app.exit(1); });
`,
    );
    for (const phase of ["save", "restore"]) {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(executable!, [join(directory, "main.mjs"), phase], { env });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      t.after(() => {
        if (child.exitCode === null) child.kill();
      });
      const code = await new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("exit", resolve);
      });
      assert.equal(code, 0, `${phase}: ${output}`);
    }
    const actual = JSON.parse(await readFile(join(directory, "state.json"), "utf8"));
    const expected = JSON.parse(await readFile(join(directory, "expected.json"), "utf8"));
    for (const key of ["x", "y", "width", "height"]) assert.equal(actual[key], expected[key]);
  },
);
