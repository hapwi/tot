import type { WebContents } from "electron";
import type { DesktopSnapshot } from "../web/src/lib/workbench-bridge.ts";
import type { DesktopVerification } from "./types.ts";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { capturePage } from "./capture.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

export async function verifyDesktop({
  window,
  tabs,
  bounds,
  snapshot,
  directory,
}: DesktopVerification) {
  await mkdir(directory, { recursive: true });
  const fixture = createServer((req, res) => {
    if (req.url === "/fail") {
      res.destroy();
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      `<!doctype html><html><body style="margin:0;background:#eaf4f1;color:#183a31;font:20px system-ui;padding:40px"><h1>Tot native project preview</h1><p>${req.url === "/second" ? "Second page" : "Local browser guest"}</p><button id="count" onclick="this.textContent=Number(this.textContent)+1" style="font:inherit;padding:12px 24px">0</button><p><a href="/second">Second page</a></p></body></html>`,
    );
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const js = <T = unknown>(source: string): Promise<T> =>
    window.webContents.executeJavaScript(source) as Promise<T>;
  const loaded = (wc: WebContents) =>
    wc.isLoading()
      ? new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Preview load timed out")), 10000);
          wc.once("did-stop-loading", () => {
            clearTimeout(timer);
            resolve();
          });
        })
      : Promise.resolve();
  try {
    if (process.env.TOT_DESKTOP_VERIFY_BROWSER === "1") {
      const { verifyBrowser } = await import("./verify-browser.ts");
      await verifyBrowser({ window, tabs, directory, previewOrigin: origin });
      return;
    }
    await js(
      `new Promise((resolve,reject)=>{const ready=()=>{if(document.querySelector('textarea')){observer.disconnect();clearTimeout(timer);resolve(true)}};const observer=new MutationObserver(ready);const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Tot composer did not load'))},15000);observer.observe(document.body,{childList:true,subtree:true});ready()})`,
    );
    assert.equal(await js("typeof window.totDesktop.createPreview"), "function");
    const initial = await js<DesktopSnapshot>(
      `window.totDesktop.createPreview({url:${JSON.stringify(origin)}})`,
    );
    const id = initial.activeTabId;
    assert(id);
    const tab = tabs.get(id);
    assert(tab);
    const wc = tab.view.webContents;
    await loaded(wc);
    const isolation = await wc.executeJavaScript(
      "({bridge:typeof window.totDesktop,node:typeof require,url:location.href})",
    );
    assert.equal(isolation.bridge, "undefined");
    assert.equal(isolation.node, "undefined");
    bounds({ tabId: id, visible: true, bounds: { x: 600, y: 130, width: 760, height: 500 } });
    assert.equal(tab.attached, true);
    await wc.executeJavaScript('document.querySelector("#count").click()');
    assert.equal(await wc.executeJavaScript('document.querySelector("#count").textContent'), "1");
    await writeFile(join(directory, "native-guest.png"), (await capturePage(wc)).toPNG());
    await writeFile(
      join(directory, "desktop-window.png"),
      (await capturePage(window.webContents)).toPNG(),
    );
    try {
      const { stdout } = await exec("hyprctl", ["clients", "-j"]);
      const client = JSON.parse(stdout).find(
        (client: { pid: number; title: string }) =>
          client.pid === process.pid && client.title === "Tot",
      );
      if (client)
        await exec("grim", [
          "-g",
          `${client.at[0]},${client.at[1]} ${client.size[0]}x${client.size[1]}`,
          join(directory, "native-composited.png"),
        ]);
    } catch (error) {
      console.log(
        `Native compositor capture unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await js(
      `window.totDesktop.command({type:'navigate',tabId:${JSON.stringify(id)},url:${JSON.stringify(`${origin}/second`)}})`,
    );
    await loaded(wc);
    assert.equal(snapshot().tabs[0].canGoBack, true);
    await js(`window.totDesktop.command({type:'back',tabId:${JSON.stringify(id)}})`);
    await loaded(wc);
    assert.equal(new URL(wc.getURL()).pathname, "/");
    await assert.rejects(
      js(
        `window.totDesktop.command({type:'navigate',tabId:${JSON.stringify(id)},url:'file:///etc/passwd'})`,
      ),
    );
    bounds({ tabId: id, visible: false, bounds: { x: 600, y: 130, width: 760, height: 500 } });
    assert.equal(tab.attached, false);
    await js(`window.totDesktop.command({type:'close',tabId:${JSON.stringify(id)}})`);
    assert.equal(snapshot().tabs.length, 0);
    if (process.env.TOT_DESKTOP_VERIFY_WORKBENCH === "1") {
      const { verifyWorkbench } = await import("./verify-workbench.ts");
      await verifyWorkbench({ window, tabs, directory, previewOrigin: origin });
    }
    await writeFile(
      join(directory, "runtime.json"),
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          electron: process.versions.electron,
          windowTitle: window.getTitle(),
          service: window.webContents.getURL(),
          isolation,
          nativeGuest: true,
          navigationBackClose: true,
          boundsHide: true,
          unsafeNavigationRejected: true,
          backendSpawned: false,
        },
        null,
        2,
      ),
    );
    console.log(`Desktop runtime verified. Evidence ${directory}`);
  } catch (error) {
    await writeFile(
      join(directory, "failure-window.png"),
      (await window.webContents.capturePage()).toPNG(),
    ).catch(() => {});
    await writeFile(
      join(directory, "error.txt"),
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    throw error;
  } finally {
    fixture.close();
    window.close();
  }
}
