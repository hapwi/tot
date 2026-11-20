import { app, BrowserWindow, WebContentsView, session } from "electron";
import { createInterface } from "node:readline";
import { DeviceBrowser } from "../../desktop/device-browser.ts";

const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");

app.setPath("userData", process.env.TOT_TAB_CHECK_DIR!);
app.commandLine.appendSwitch("disable-gpu");
void app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({ show: false });
    const pages = new Map<string, WebContentsView>();
    const profile = session.fromPartition("persist:tab-close-check");
    await profile.cookies.set({
      url: "https://example.com",
      name: "retained",
      value: "fixture-sign-in",
    });
    const bridge = new DeviceBrowser({
      origin: "http://isolated.invalid",
      fetchHost: fetch,
      identityFile: "unused",
      label: "Isolated device",
      create: async () => {
        throw Error("No new tabs during management");
      },
      pages: () => [...pages].map(([id, win]) => ({ id, wc: win.webContents })),
      closePage: async (id) => {
        const page = pages.get(id)!;
        window.contentView.removeChildView(page);
        page.webContents.close();
        pages.delete(id);
      },
      changed: () => {},
    });
    bridge.connection = new AbortController();
    bridge.send = (event) => {
      send({ event });
    };
    for (const [id, owner] of [
      ["tot", "thread"],
      ["persona", "tot-persona:fantasy"],
      ["unrelated", "user"],
      ["stale", "thread"],
    ]) {
      const win = new WebContentsView({ webPreferences: { session: profile, sandbox: true } });
      window.contentView.addChildView(win);
      pages.set(id!, win);
      await win.webContents.loadURL(
        `data:text/html,<title>Private account for ${id}</title><input value="private-${id}">`,
      );
      bridge.attach({ id: id!, wc: win.webContents }, { threadId: owner!, tabId: `tab-${id}` });
    }
    createInterface({ input: process.stdin }).on("line", async (line) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      try {
        if (message.command) {
          await bridge.command(message.command as Record<string, unknown>);
        } else if (message.action === "inspect") {
          send({
            responseId: message.id,
            result: {
              remaining: [...pages.keys()],
              cookies: await profile.cookies.get({ url: "https://example.com" }),
              text:
                pages.get("unrelated") &&
                (await pages
                  .get("unrelated")!
                  .webContents.executeJavaScript("document.querySelector('input').value")),
            },
          });
        } else if (message.action === "busy") {
          bridge.attached.get(String(message.pageId))!.humanAt = Date.now();
          send({ responseId: message.id, result: true });
        } else if (message.action === "idle") {
          bridge.attached.get(String(message.pageId))!.humanAt = 0;
          send({ responseId: message.id, result: true });
        } else if (message.action === "protect") {
          await pages
            .get(String(message.pageId))!
            .webContents.executeJavaScript("void (window.onbeforeunload=()=>false)");
          send({ responseId: message.id, result: true });
        } else if (message.action === "unprotect") {
          await pages
            .get(String(message.pageId))!
            .webContents.executeJavaScript("window.onbeforeunload=null");
          send({ responseId: message.id, result: true });
        } else if (message.action === "navigate") {
          await pages.get(String(message.pageId))!.webContents.loadURL("data:text/html,changed");
          send({ responseId: message.id, result: true });
        } else if (message.action === "manual-close") {
          pages.get(String(message.pageId))!.webContents.close();
          window.contentView.removeChildView(pages.get(String(message.pageId))!);
          pages.delete(String(message.pageId));
          send({ responseId: message.id, result: true });
        } else if (message.action === "automation-busy") {
          const tab = bridge.attached.get(String(message.pageId))!;
          bridge.relay(tab).receive(
            JSON.stringify({
              id: 99,
              sessionId: "t3-preview-page",
              method: "Runtime.evaluate",
              params: {
                expression: "new Promise(resolve => setTimeout(resolve, 500))",
                awaitPromise: true,
              },
            }),
          );
          await new Promise((resolve) => setTimeout(resolve, 30));
          send({ responseId: message.id, result: true });
        } else if (message.action === "quit") {
          bridge.stop();
          app.exit(0);
        }
      } catch (error) {
        send({ responseId: message.id, error: String(error) });
      }
    });
    send({ ready: true });
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
