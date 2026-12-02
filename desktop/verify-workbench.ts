import { isRecord, parseJson } from "../src/shared/json.ts";
import type { DesktopVerification } from "./types.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

export async function verifyWorkbench({
  window,
  tabs,
  directory,
  previewOrigin,
}: Pick<DesktopVerification, "window" | "tabs" | "directory"> & { previewOrigin: string }) {
  const js = async <T = unknown>(code: string): Promise<T> => {
    try {
      return (await window.webContents.executeJavaScript(code)) as T;
    } catch (error) {
      throw new Error(
        `${code.slice(0, 250)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const wait = async (predicate: () => unknown | Promise<unknown>, label: string) => {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (await predicate()) return;
      await delay(50);
    }
    const controls = await js(
      `[...document.querySelectorAll('#workbench button')].map(b=>b.getAttribute('aria-label')||b.textContent.trim()).slice(0,50)`,
    );
    throw new Error(`Workbench check timed out: ${label}; controls ${JSON.stringify(controls)}`);
  };
  const click = async (name: string, scope = "document", prefix = false) => {
    await js(
      `(()=>{const b=[...${scope}.querySelectorAll('button')].find(b=>${prefix ? `(b.getAttribute('aria-label')||'').startsWith(${JSON.stringify(name)})` : `(b.getAttribute('aria-label')===${JSON.stringify(name)}||b.textContent.trim()===${JSON.stringify(name)})`});if(!b)throw Error(${JSON.stringify(`Missing control ${name}`)});b.click()})()`,
    );
    await delay(100);
  };
  const setText = (text: string) =>
    js(
      `(()=>{const el=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));el.focus();el.setSelectionRange(7,7)})()`,
    );
  const same = () =>
    js(
      `window.__verificationEditor===document.querySelector('textarea') && document.querySelector('textarea').value==='Workbench verification draft. Not sent.'`,
    );
  const capture = async (name: string) => {
    await delay(250); // Let the native compositor paint newly attached guest views.
    const { stdout } = await exec("hyprctl", ["clients", "-j"]);
    const windows = parseJson(stdout);
    if (!Array.isArray(windows))
      throw new Error("The desktop returned an invalid window inventory.");
    const client: unknown = windows.find(
      (c: unknown) => isRecord(c) && c.pid === process.pid && c.title === "Tot",
    );
    if (
      !isRecord(client) ||
      !Array.isArray(client.at) ||
      client.at.length !== 2 ||
      !client.at.every((n) => typeof n === "number") ||
      !Array.isArray(client.size) ||
      client.size.length !== 2 ||
      !client.size.every((n) => typeof n === "number")
    )
      throw new Error("Own desktop window not found for capture.");
    await exec("grim", [
      "-g",
      `${client.at[0]},${client.at[1]} ${client.size[0]}x${client.size[1]}`,
      join(directory, name),
    ]);
  };
  window.setFullScreen(true);
  await wait(
    () => js('innerWidth>=1024 && !!document.querySelector("textarea")'),
    "desktop viewport",
  );
  // Recover only this harness's own interrupted draft, never a user's draft.
  if (
    await js(`document.querySelector('textarea').value==='Workbench verification draft. Not sent.'`)
  ) {
    await js(
      `document.querySelector('button[aria-label="Cancel reply"]')?.click();for(const b of document.querySelectorAll('button[aria-label^="Remove preview-"]'))b.click()`,
    );
    await setText("");
    await wait(
      () => js(`document.querySelectorAll('[data-slot="composer-image"]').length===0`),
      "previous verification draft cleanup",
    );
  }
  const initial = await js(
    `({draft:document.querySelector('textarea').value,files:document.querySelectorAll('[data-slot="composer-image"],[data-slot="composer-file"]').length,reply:!!document.querySelector('button[aria-label="Cancel reply"]')})`,
  );
  assert.deepEqual(
    initial,
    { draft: "", files: 0, reply: false },
    "Never overwrite a preexisting desktop draft.",
  );
  await js(`window.__verificationEditor=document.querySelector('textarea')`);
  await setText("Workbench verification draft. Not sent.");
  if (await js(`!!document.querySelector('button[aria-label="Open sidebar"]')`))
    await click("Open sidebar");
  await click("Tot,", "document", true);
  await click("Files", `document.querySelector('#workbench')`);
  await wait(
    () =>
      js(
        `document.querySelector('#workbench [data-view="files"]')?.getAttribute('aria-selected')==='true'`,
      ),
    "files tab committed",
  );
  if (
    await js(
      `!![...document.querySelectorAll('#workbench button')].find(b=>b.textContent.trim()==='Back to folder')`,
    )
  )
    await click("Back to folder", `document.querySelector('#workbench')`);
  await wait(
    () =>
      js(
        `!![...document.querySelectorAll('#workbench button')].find(b=>b.textContent.trim()==='README.md')`,
      ),
    "real file listing",
  );
  await click("README.md", `document.querySelector('#workbench')`);
  await wait(
    () => js(`document.querySelector('#workbench')?.textContent.includes('Your head developer')`),
    "real README source",
  );
  assert.equal(await same(), true);
  await capture("installed-files.png");
  await click("Changes", `document.querySelector('#workbench')`);
  await wait(
    () => js(`document.querySelector('#workbench')?.textContent.includes('@@')`),
    "actual Git diff",
  );
  assert.equal(await same(), true);
  await capture("installed-changes.png");
  await js(
    `document.querySelector('[data-slot="agents-dock"]>button[aria-expanded="false"]')?.click()`,
  );
  await wait(
    () => js(`!!document.querySelector('button[aria-label^="Open Tot chat UI"]')`),
    "live owner dock expanded",
  );
  await click("Open Tot chat UI", "document", true);
  await wait(
    () => js(`document.querySelector('#workbench')?.textContent.includes('Read-only')`),
    "real T3 agent thread",
  );
  assert.equal(await js(`document.querySelectorAll('#workbench textarea').length`), 0);
  assert.equal(await same(), true);
  await capture("installed-agent.png");
  await click("Preview");
  await wait(
    () => js(`!!document.querySelector('#workbench input[aria-label="Address"]')`),
    "native preview address",
  );
  await js(
    `(()=>{const el=document.querySelector('#workbench input[aria-label="Address"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(previewOrigin)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await js(
    `document.querySelector('#workbench input[aria-label="Address"]').closest('form').requestSubmit()`,
  );
  await wait(
    () => [...tabs.values()].some((tab) => tab.attached && !tab.state.loading),
    "native guest attached through UI",
  );
  const tab = [...tabs.values()].find((tab) => tab.attached);
  assert(tab);
  const host = await js<{ x: number; width: number }>(
    `document.querySelector('[data-preview-host]').getBoundingClientRect().toJSON()`,
  );
  const actual = tab.view.getBounds();
  assert.ok(Math.abs(host.x - actual.x) <= 1 && Math.abs(host.width - actual.width) <= 1);
  const project = await js(
    `fetch('/api/state').then(r=>r.json()).then(s=>s.discovery.projects.find(p=>p.title==='Tot').id)`,
  );
  assert.equal(tab.state.projectId, project);
  assert.equal(
    await tab.view.webContents.executeJavaScript("typeof window.totDesktop"),
    "undefined",
  );
  const counter = await tab.view.webContents.executeJavaScript(
    `(()=>{const r=document.querySelector('#count').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`,
  );
  tab.view.webContents.focus();
  assert.equal(tab.view.webContents.isFocused(), true);
  tab.view.webContents.sendInputEvent({
    type: "mouseDown",
    button: "left",
    clickCount: 1,
    ...counter,
  });
  tab.view.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    clickCount: 1,
    ...counter,
  });
  await wait(
    () =>
      tab.view.webContents.executeJavaScript(`document.querySelector('#count').textContent==='1'`),
    "native focused guest input",
  );
  assert.equal(
    await tab.view.webContents.executeJavaScript(`document.querySelector('#count').textContent`),
    "1",
  );
  assert.equal(await same(), true);
  await capture("installed-native-preview.png");
  await click("Attach screenshot to message");
  await wait(
    () =>
      js(
        `document.querySelectorAll('[data-slot="composer-image"]').length===1 && !document.querySelector('[aria-label^="Retry preview-"]') && !document.querySelector('[aria-label="Uploading attachments"]')`,
      ),
    "screenshot draft upload",
  );
  const captureName = await js<string | null>(
    `document.querySelector('button[aria-label^="Remove preview-"]')?.getAttribute('aria-label')`,
  );
  assert.ok(captureName);
  await click("Hide work area");
  await wait(() => !tab.attached, "guest hidden on pane close");
  assert.equal(tab.clip.getVisible(), false, "the hidden native layer cannot cover the shell");
  const replyButtons = await js<number>(
    `[...document.querySelectorAll('button')].filter(b=>(b.getAttribute('aria-label')||'').startsWith('Reply to Tot')).length`,
  );
  assert.ok(replyButtons > 0);
  await js(
    `[...document.querySelectorAll('button')].filter(b=>(b.getAttribute('aria-label')||'').startsWith('Reply to Tot')).at(-1).click()`,
  );
  await wait(
    () => js(`!!document.querySelector('button[aria-label="Cancel reply"]')`),
    "reply target",
  );
  const replyBefore = await js(`localStorage.getItem('tot:replyTo')`);
  window.webContents.send("tot:workbench-shortcut", "work-area");
  await wait(() => tab.attached, "native guest restored from Project Channels");
  assert.equal(tab.clip.getVisible(), true, "the native layer returns with the same tab");
  assert.equal(await same(), true);
  assert.equal(await js(`localStorage.getItem('tot:replyTo')`), replyBefore);
  assert.equal(await js(`document.querySelectorAll('[data-slot="composer-image"]').length`), 1);
  await capture("installed-draft-reply-image.png");
  const settings = await js<{ x: number; y: number }>(
    `(()=>{const r=document.querySelector('[aria-label="Run settings"]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`,
  );
  window.webContents.sendInputEvent({
    type: "mouseDown",
    button: "left",
    clickCount: 1,
    ...settings,
  });
  window.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    clickCount: 1,
    ...settings,
  });
  await wait(() => js(`!!document.querySelector('[role="menu"]')`), "settings menu open");
  await wait(() => !tab.attached, "native guest hidden behind popover");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await wait(() => tab.attached, "guest restored after popover");
  assert.equal(
    await tab.view.webContents.executeJavaScript(`document.querySelector('#count').textContent`),
    "1",
  );
  await capture("installed-native-restored.png");
  await click("Hide work area");
  await click("Cancel reply");
  await click(captureName);
  await setText("");
  await wait(
    () =>
      js(
        `document.querySelectorAll('[data-slot="composer-image"],[data-slot="composer-file"]').length===0`,
      ),
    "own draft cleanup",
  );
  await writeFile(
    join(directory, "workbench.json"),
    JSON.stringify(
      {
        actualInstalledDesktop: true,
        projectId: project,
        realFilesAndDiff: true,
        realAgentThread: true,
        preview: { kind: "WebContentsView", bounds: actual, projectBound: true, counter: 1 },
        composer: {
          sameDomNode: true,
          draftPreserved: true,
          imagePreserved: true,
          exactReplyIdPreserved: Boolean(replyBefore),
        },
        modalHidesGuest: true,
        noMessagesSent: true,
        noJobsStartedOrStopped: true,
        ownDraftCleaned: true,
      },
      null,
      2,
    ),
  );
}
