import { execFile } from "node:child_process";
import { mkdtemp, mkdir, copyFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { stageDesktopSource } from "../../scripts/source-build.ts";

const directory = await mkdtemp(join(tmpdir(), "tot-browser-profile-"));
try {
  const source = join(directory, "source");
  const staged = join(directory, "staged");
  await mkdir(source);
  await writeFile(join(source, "package.json"), '{"type":"module"}');
  await writeFile(join(source, "main.ts"), 'import "./browser-passwords.ts";\n');
  for (const file of [
    "browser-profile.ts",
    "browser-passwords.ts",
    "floating-video.ts",
    "video-picture-in-picture.ts",
  ])
    await copyFile(new URL(`../../desktop/${file}`, import.meta.url), join(source, file));
  await stageDesktopSource(source, staged);
  await writeFile(
    join(directory, "entry.cjs"),
    'void import("./main.mjs").catch((error) => { console.error(error); require("electron").app.exit(1); });\n',
  );
  await writeFile(
    join(directory, "main.mjs"),
    `
    import assert from "node:assert/strict";
    import { app, BrowserWindow, WebContentsView, session, screen, Menu, dialog } from "electron";
    import { existsSync } from "node:fs";
    import { join } from "node:path";
    import { checkpointBrowserUpdate, restoreBrowserUpdate, readBrowserProfile } from "./staged/browser-profile.js";
    import { BrowserPasswords } from "./staged/browser-passwords.js";
    import { createFloatingBrowser } from "./staged/floating-video.js";
    import { videoPictureInPicture } from "./staged/video-picture-in-picture.js";

    app.setPath("userData", join(import.meta.dirname, "profile"));
    app.disableHardwareAcceleration();
    // Exercise the boundary without unlocking a real desktop keyring.
    const storage = {
      encryptString: (value) => Buffer.from(value).reverse(),
      decryptString: (value) => Buffer.from(value).reverse().toString(),
    };
    const waitFor = async (probe) => {
      for (let i = 0; i < 80; i++) {
        if (await probe()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Fixture did not observe the browser operation.");
    };
    await app.whenReady();
    const profile = session.fromPartition("persist:tot-browser-profile-fixture");
    const other = session.defaultSession;
    await profile.cookies.set({ url: "https://secure.test", name: "session", value: "fixture", httpOnly: true, secure: true });
    await other.cookies.set({ url: "https://other.test", name: "unrelated", value: "other-profile" });
    const probe = new WebContentsView({ webPreferences: { session: profile, sandbox: true } });
    probe.webContents.debugger.attach("1.3");
    const checkpoint = join(import.meta.dirname, "checkpoint");
    await checkpointBrowserUpdate(profile, checkpoint, storage, "1.0.1", async () => {
      const { cookies } = await probe.webContents.debugger.sendCommand("Network.getAllCookies");
      assert.ok(cookies.some((cookie) => cookie.name === "session"));
      assert.ok(!cookies.some((cookie) => cookie.name === "unrelated"));
      return [...cookies, { ...cookies[0], name: "partitioned", partitionKey: { topLevelSite: "https://other.test" } }];
    });
    probe.webContents.close();
    await profile.cookies.remove("https://secure.test", "session");
    await restoreBrowserUpdate(profile, checkpoint, storage, "1.0.1");
    const [restored] = await profile.cookies.get({});
    assert.equal(restored.name, "session");
    assert.equal(restored.value, "fixture");
    assert.equal(restored.session, true);
    assert.equal(restored.httpOnly, true);
    assert.equal((await profile.cookies.get({})).length, 1);
    assert.equal(existsSync(checkpoint), false);

    profile.protocol.handle("https", () => new Response(
      '<!doctype html><form method="post"><input type="email" autocomplete="username"><input type="password" autocomplete="current-password"><button>Sign in</button></form>',
      { headers: { "Content-Type": "text/html" } }
    ));
    const window = new BrowserWindow({ show: false, webPreferences: { session: profile, contextIsolation: true, sandbox: true } });
    let items;
    Menu.buildFromTemplate = (template) => {
      items = template;
      return { popup() {} };
    };
    dialog.showMessageBox = async () => ({ response: 1 });
    const path = join(import.meta.dirname, "passwords");
    const vault = new BrowserPasswords(path, storage);
    await window.loadURL("https://secure.test");
    const contents = window.webContents;
    await contents.executeJavaScript('document.querySelector("[type=email]").value = "test@example.test"; document.querySelector("[type=password]").value = "synthetic-password";');
    await vault.open(contents, window, () => true);
    items.find((item) => item.label === "Save password from this form…").click();
    await waitFor(() => existsSync(path));
    assert.equal(readBrowserProfile(path, storage)[0].origin, "https://secure.test");
    await window.loadURL("https://unrelated.test");
    await vault.open(contents, window, () => true);
    assert.ok(!items.some((item) => item.label?.startsWith("Fill")));
    await window.loadURL("https://secure.test");
    await vault.open(contents, window, () => true);
    items.find((item) => item.label === "Fill test@example.test").click();
    await waitFor(() => contents.executeJavaScript('document.querySelector("[type=password]").value === "synthetic-password"'));
    assert.equal(await contents.executeJavaScript('document.querySelector("[type=email]").value'), "test@example.test");
    console.log("Verified the update checkpoint and exact-origin password save and fill in Electron.");

    const guest = new WebContentsView({ webPreferences: { session: profile, sandbox: true, backgroundThrottling: false } });
    window.contentView.addChildView(guest);
    guest.setBounds({ x: 0, y: 0, width: 320, height: 480 });
    await guest.webContents.loadURL('data:text/html,<main style="height:2000px">Feed fixture</main>');
    const active = [];
    const toggleVideo = videoPictureInPicture(guest.webContents, (value) => active.push(value));
    assert.equal(await toggleVideo(() => true), "unavailable");
    assert.deepEqual(active, []);
    await guest.webContents.executeJavaScript("(" + (async () => {
      window.playerState = "unchanged";
      const canvas = document.createElement("canvas");
      canvas.width = 180;
      canvas.height = 320;
      const context = canvas.getContext("2d");
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = canvas.captureStream(10);
      document.body.prepend(video);
      const draw = setInterval(() => context.fillRect(0, 0, 180, 320), 25);
      await video.play();
      clearInterval(draw);
    }).toString() + ")()", true);
    let player;
    assert.equal(await toggleVideo(() => true, async (ratio) => {
      assert.equal(ratio, 9 / 16);
      const floating = createFloatingBrowser(window, { ratio });
      floating.attach(guest, () => window.contentView.addChildView(guest));
      player = floating.window;
      return true;
    }), "opened");
    assert.ok(player);
    assert.equal(player.isAlwaysOnTop(), true);
    assert.ok(!window.contentView.children.includes(guest));
    assert.ok(player.contentView.children.includes(guest));
    if (process.platform === "linux") {
      const area = screen.getDisplayMatching(window.getBounds()).workArea;
      const bounds = player.getBounds();
      assert.equal(bounds.x + bounds.width + 16, area.x + area.width);
      assert.equal(bounds.y + bounds.height + 16, area.y + area.height);
    }
    await guest.webContents.executeJavaScript('scrollTo(0, 300)');
    player.close();
    assert.ok(window.contentView.children.includes(guest));
    assert.equal(await guest.webContents.executeJavaScript('window.playerState'), "unchanged");
    assert.equal(await guest.webContents.executeJavaScript('scrollY'), 300);
    console.log("Verified quiet handling of pages without video and a live guest moving to and from the floating window.");

    const second = new WebContentsView({ webPreferences: { sandbox: true } });
    window.contentView.addChildView(second);
    await second.webContents.loadURL('data:text/html,<button onclick="this.textContent = &quot;Clicked&quot;">A different page</button>');
    const floating = createFloatingBrowser(window, {
      ratio: 1.5,
      onAction: (action) => {
        assert.equal(action, "tabs");
        floating.attach(second, () => window.contentView.addChildView(second));
      },
    });
    floating.attach(guest, () => window.contentView.addChildView(guest));
    floating.window.show();
    floating.window.focus();
    await waitFor(() => floating.window.isFocused());
    const [toolbar] = floating.window.contentView.children;
    await waitFor(() => toolbar.webContents.executeJavaScript('document.querySelector(".tabs") !== null'));
    await toolbar.webContents.executeJavaScript('document.querySelector(".tabs").click()', true);
    await waitFor(() => floating.window.contentView.children.includes(second));
    assert.ok(window.contentView.children.includes(guest));
    assert.equal(await guest.webContents.executeJavaScript('window.playerState'), "unchanged");
    assert.equal(await guest.webContents.executeJavaScript('scrollY'), 300);
    assert.ok(second.getBounds().y > 0);
    await second.webContents.executeJavaScript('document.querySelector("button").click()', true);
    assert.equal(await second.webContents.executeJavaScript('document.querySelector("button").textContent'), "Clicked");
    floating.window.close();
    assert.ok(window.contentView.children.includes(second));
    assert.equal(await second.webContents.executeJavaScript('document.querySelector("button").textContent'), "Clicked");
    console.log("Verified the floating browser toolbar switches live tabs and preserves page interaction.");
    second.webContents.close();
    guest.webContents.close();
    window.destroy();
    app.exit(0);
  `,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron =
    process.platform === "darwin"
      ? "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
      : "node_modules/electron/dist/electron";
  const { stdout } = await promisify(execFile)(
    resolve(electron),
    [
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      join(directory, "entry.cjs"),
    ],
    { env, timeout: 20000 },
  );
  console.log(stdout.trim());
} finally {
  await rm(directory, { recursive: true, force: true });
}
