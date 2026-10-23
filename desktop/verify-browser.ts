import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopVerification } from "./types.ts";
import { clipboard } from "electron";

/** Focused legacy Electron browser acceptance check. Run with an isolated desktop profile. Never sends chat. */
export async function verifyBrowser({
  window,
  tabs,
  directory,
  previewOrigin,
}: Pick<DesktopVerification, "window" | "tabs" | "directory"> & { previewOrigin: string }) {
  const js = async <T = unknown>(code: string): Promise<T> => {
    const result = await window.webContents.executeJavaScript(
      `(async()=>{try{return (${code})}catch(error){return {__browserCheckError: String(error.stack || error)}}})()`,
    );
    if (result?.__browserCheckError)
      throw new Error(`${code.slice(0, 160)}: ${result.__browserCheckError}`);
    return result as T;
  };
  const exists = (selector: string) => js(`!!document.querySelector(${JSON.stringify(selector)})`);
  const wait = async (check: () => unknown | Promise<unknown>, label: string) => {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (await check()) return;
      await delay(50);
    }
    throw new Error(`Browser check timed out: ${label}`);
  };
  const click = async (label: string) => {
    const target = `[...(document.querySelectorAll('[role="menuitem"]').length ? document.querySelectorAll('[role="menuitem"]') : document.querySelectorAll('button'))].find(b => !b.disabled && b.getClientRects().length && (b.getAttribute('aria-label')===${JSON.stringify(label)} || b.textContent.trim()===${JSON.stringify(label)} || ((b.getAttribute("role")==="menuitem" || b.tagName==="BUTTON") && b.textContent.trim().startsWith(${JSON.stringify(label)}))))`;
    await wait(() => js(`!!(${target})`), `enabled ${label}`);
    const rect = await js<{ x: number; y: number }>(
      `(()=>{const r=(${target}).getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`,
    );
    window.webContents.focus();
    window.webContents.sendInputEvent({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      ...rect,
    });
    window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...rect });
    await delay(80);
  };
  const address = async (value: string) => {
    await js(
      `(() => {const input=document.querySelector('input[aria-label="Search or enter address"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await delay(100);
    await js(
      `document.querySelector('input[aria-label="Search or enter address"]').closest('form').requestSubmit()`,
    );
  };
  const shot = async (name: string) => {
    await writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG());
  };
  await wait(() => js('!!document.querySelector("textarea")'), "Tot ready");
  await wait(() => exists('#workbench,button[aria-label="Show work area"]'), "work area control");
  if (await exists('button[aria-label="Show work area"]')) await click("Show work area");
  await wait(() => js('!!document.querySelector("#workbench")'), "work area");
  await click("Add to work area");
  await delay(150);
  await click("Browser");
  await wait(() => exists('input[aria-label="Search or enter address"]'), "direct browser address");
  assert.equal(await exists('input[aria-label="Open a browser for…"]'), false);
  assert.equal(await exists('select[aria-label="Preview project"]'), false);
  await wait(
    async () =>
      Boolean(
        await js('document.activeElement?.getAttribute("aria-label")==="Search or enter address"'),
      ) && !(await exists('[role="menu"][data-state="open"]')),
    "new tab address focus",
  );
  await delay(200);
  await shot("browser-new-tab.png");
  // Exercise the retained Electron surface explicitly; new user tabs use the shared host browser.
  await js(
    `window.totDesktop.createPreview({url:${JSON.stringify(previewOrigin)},origin:"popup"})`,
  );
  await wait(
    () =>
      [...tabs.values()].some(
        (t) => !t.state.loading && t.view.webContents.getURL() === previewOrigin + "/",
      ),
    "native page",
  );
  const tab = [...tabs.values()].find((t) => t.view.webContents.getURL() === previewOrigin + "/")!;
  const wc = tab.view.webContents;
  assert.equal(tab.state.projectId, null);
  await wc.executeJavaScript('document.querySelector("a").click()', true);
  await wait(() => wc.getURL().endsWith("/second") && !wc.isLoading(), "page link");
  await click("Back");
  await wait(() => wc.getURL() === previewOrigin + "/" && !wc.isLoading(), "Back");
  await click("Forward");
  await wait(() => wc.getURL().endsWith("/second") && !wc.isLoading(), "Forward");
  wc.focus();
  const previousClipboard = await clipboard.readText();
  try {
    await wc.executeJavaScript('navigator.clipboard.writeText("Tot browser verification")', true);
  } finally {
    await clipboard.writeText(previousClipboard);
  }
  wc.sendInputEvent({
    type: "keyDown",
    keyCode: "L",
    modifiers: [process.platform === "darwin" ? "meta" : "control"],
  });
  wc.sendInputEvent({
    type: "keyUp",
    keyCode: "L",
    modifiers: [process.platform === "darwin" ? "meta" : "control"],
  });
  await wait(
    () => js('document.activeElement?.getAttribute("aria-label")==="Search or enter address"'),
    "address shortcut from native page",
  );
  await address(`${previewOrigin}/fail`);
  await wait(() => tab.state.error && !tab.state.loading, "failed page status");
  await address(`${previewOrigin}/second`);
  await wait(
    () => wc.getURL().endsWith("/second") && !tab.state.loading && !tab.state.error,
    "recover after failed navigation",
  );
  await shot("browser-toolbar.png");
  await click("More browser controls");
  await wait(() => !tab.attached, "native page hides behind menu");
  await wait(
    async () =>
      await js(
        `Boolean(document.querySelector('img[alt="Browser page behind the open menu"]')?.naturalWidth)`,
      ),
    "browser image remains visible behind menu",
  );
  await shot("browser-menu.png");
  await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await wait(() => tab.attached, "native page returns after menu");
  const originalBounds = window.getBounds();
  window.setBounds({ ...originalBounds, width: 420, height: 800 });
  await delay(350);
  assert.equal(
    await js(
      `document.querySelector('input[aria-label="Search or enter address"]').getBoundingClientRect().width > 90`,
    ),
    true,
  );
  await shot("browser-narrow.png");
  window.setBounds(originalBounds);
  const isolated = await wc.executeJavaScript(
    "({node:typeof require,bridge:typeof window.totDesktop})",
  );
  assert.deepEqual(isolated, { node: "undefined", bridge: "undefined" });
  await writeFile(
    join(directory, "browser-native.json"),
    JSON.stringify(
      {
        independentBrowser: true,
        projectId: tab.state.projectId,
        navigation: true,
        clipboardWrite: true,
        addressShortcut: true,
        overlayHidesGuest: true,
        failedNavigationRecovery: true,
        isolation: isolated,
      },
      null,
      2,
    ),
  );
}
