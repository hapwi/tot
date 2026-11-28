import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { runtimeSource } from "../src/runtime-source.ts";
import { hostInstallStages } from "../src/shared/host-update.ts";
import type { ServiceScreenState } from "../desktop/types.ts";

const html = await readFile(new URL("../desktop/service-screen.html", import.meta.url), "utf8");
const script = runtimeSource(
  await readFile(new URL("../desktop/service-screen-ui.ts", import.meta.url), "utf8"),
);

function mount() {
  const elements = new Map<string, ReturnType<typeof fake>>();
  function fake(id: string) {
    const attributes = new Map<string, string>();
    const classes = new Set(
      html.match(new RegExp(`id="${id}"[^>]*class="([^"]*)"`))?.[1].split(" "),
    );
    return {
      id,
      textContent: "",
      hidden: new RegExp(`id="${id}"[^>]*\\shidden[\\s>]`).test(html),
      disabled: false,
      dataset: {} as Record<string, string>,
      style: { width: "" },
      classList: {
        toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)),
        contains: (name: string) => classes.has(name),
      },
      setAttribute: (name: string, value: string) => void attributes.set(name, value),
      removeAttribute: (name: string) => void attributes.delete(name),
      getAttribute: (name: string) => attributes.get(name) ?? null,
      addEventListener: () => {},
    };
  }
  let push: (state: ServiceScreenState & { progress?: number }) => void = () => {};
  const document = {
    title: "",
    getElementById(id: string) {
      assert.match(html, new RegExp(`id="${id}"`), `service-screen.html is missing #${id}`);
      if (!elements.has(id)) elements.set(id, fake(id));
      return elements.get(id);
    },
  };
  const window = {
    totServiceScreen: {
      subscribe: (callback: typeof push) => void (push = callback),
      read: () => new Promise(() => {}),
      action: async () => {},
    },
    addEventListener: () => {},
  };
  runInNewContext(script, { document, window, URL });
  const get = (id: string) => document.getElementById(id)!;
  const visibleText = () =>
    [document.title, ...elements.values()]
      .filter((node) => typeof node === "string" || !node.hidden)
      .map((node) => (typeof node === "string" ? node : node.textContent))
      .join("\n");
  return {
    render: (state: ServiceScreenState & { progress?: number }) => push(state),
    get,
    visibleText,
    document,
  };
}

const local = {
  origin: "http://127.0.0.1:4317",
  checking: true,
  error: "",
  canOpenTailscale: false,
};

test("updating shows a short stage, honest indeterminate progress and no address or controls", () => {
  const screen = mount();
  for (const detail of Object.values(hostInstallStages)) {
    screen.render({ ...local, updating: true, detail });
    const bar = screen.get("bar");
    assert.equal(screen.get("title").textContent, "Updating Tot");
    assert.equal(screen.get("progress").hidden, false);
    assert.equal(bar.dataset.mode, "indeterminate");
    assert.equal(bar.getAttribute("aria-valuenow"), null);
    assert.equal(bar.getAttribute("aria-valuetext"), screen.get("stage-label").textContent);
    assert.notEqual(
      screen.get("stage-label").textContent,
      detail,
      `no friendly label for: ${detail}`,
    );
    assert.ok(screen.get("stage-label").textContent.length <= 32);
    assert.equal(screen.get("recovery").hidden, true);
    assert.doesNotMatch(screen.visibleText(), /127\.0\.0\.1|4317/);
  }
  screen.render({ ...local, updating: true, detail: hostInstallStages.stopping });
  assert.equal(screen.get("stage-label").textContent, "Saving your work");
  assert.doesNotMatch(screen.visibleText(), /Step \d+ of/);
  screen.render({ ...local, updating: true, detail: "Loading http://127.0.0.1:4317/private/path" });
  assert.equal(screen.get("stage-label").textContent, "Getting ready");
  assert.doesNotMatch(screen.visibleText(), /127\.0\.0\.1|4317|private\/path/);
});

test("post-update sync has distinct copy and a way into the app if chat is slow", () => {
  const screen = mount();
  screen.render({ ...local, updating: true, detail: "Restoring your conversation" });
  assert.equal(screen.get("stage-label").textContent, "Restoring your conversation");
  assert.match(screen.get("hint").textContent, /host is ready/);
  assert.equal(screen.get("open-app").hidden, true);
  screen.render({ ...local, checking: false, updateRecovery: "host" });
  assert.equal(screen.get("title").textContent, "The update is taking longer");
  assert.equal(screen.get("open-app").hidden, true);
  screen.render({
    ...local,
    checking: false,
    updateRecovery: "conversation",
    canOpenApp: true,
    canOpenTailscale: true,
  });
  assert.equal(screen.get("title").textContent, "Your conversation is taking longer");
  assert.equal(screen.get("open-app").hidden, false);
  assert.equal(screen.get("retry").disabled, false);
  assert.equal(screen.get("tailscale").hidden, true);
  assert.equal(screen.get("change").hidden, true);
  assert.equal(screen.get("details").hidden, true);
});

test("a measured percentage becomes determinate progress", () => {
  const screen = mount();
  screen.render({ ...local, updating: true, detail: hostInstallStages.backend, progress: 42.4 });
  const bar = screen.get("bar");
  assert.equal(bar.dataset.mode, "determinate");
  assert.equal(bar.getAttribute("aria-valuenow"), "42");
  assert.equal(screen.get("fill").style.width, "42.4%");
  screen.render({ ...local, updating: true, detail: hostInstallStages.host });
  assert.equal(bar.dataset.mode, "indeterminate");
  assert.equal(bar.getAttribute("aria-valuenow"), null);
});

test("connecting hides the address and disabled recovery controls", () => {
  const screen = mount();
  screen.render(local);
  assert.equal(screen.get("title").textContent, "Connecting to Tot");
  assert.equal(screen.get("recovery").hidden, true);
  assert.equal(screen.get("progress").hidden, false);
  assert.doesNotMatch(screen.visibleText(), /127\.0\.0\.1|4317/);
});

test("a real failure keeps recovery actions and connection details", () => {
  const screen = mount();
  screen.render({
    origin: "https://tot.example.ts.net",
    checking: false,
    error: "connect ECONNREFUSED",
    canOpenTailscale: true,
  });
  assert.equal(screen.get("recovery").hidden, false);
  assert.equal(screen.get("progress").hidden, true);
  assert.equal(screen.get("retry").disabled, false);
  assert.equal(screen.get("change").disabled, false);
  assert.equal(screen.get("tailscale").hidden, false);
  assert.equal(screen.get("details").hidden, false);
  assert.equal(
    screen.get("error").textContent,
    "Address: tot.example.ts.net\n\nconnect ECONNREFUSED",
  );
  screen.render({
    origin: "https://tot.example.ts.net",
    checking: true,
    error: "connect ECONNREFUSED",
    canOpenTailscale: true,
  });
  assert.equal(screen.get("recovery").hidden, false);
  assert.equal(screen.get("retry").disabled, true);
  assert.equal(screen.get("retry").textContent, "Checking…");
});
