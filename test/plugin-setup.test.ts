import test from "node:test";
import assert from "node:assert/strict";
import { pluginSetup, codexSetupUrl } from "../src/plugin-setup.ts";
import { pluginFixture } from "./fixtures/provider-plugins.ts";

const id = "icloud-calendar@openai-curated-remote";
const url = "https://chatgpt.com/apps/icloud-calendar/connector_6a99cb684648819088fe4d6a0e373614";
const apps = [
  { id: "connector_6a99cb684648819088fe4d6a0e373614", name: "iCloud Calendar", installUrl: url },
];

test("iCloud installation exposes the real secure setup and never implies authenticated readiness", () => {
  const setup = pluginSetup({
    id,
    installed: true,
    authPolicy: "ON_INSTALL",
    apps,
    unavailable: false,
  });
  assert.equal(setup.state, "required");
  assert.deepEqual(setup.links[0], { label: "Set up iCloud Calendar", url });
  assert.match(
    setup.instructions.join(" "),
    /primary Apple Account email.*Apple app-specific password/,
  );
  assert.match(setup.instructions.join(" "), /Never.*share a password in chat/);
  assert.match(setup.detail, /has not verified account access/);
  assert.match(setup.sessionNotice, /next turn, without a new chat/);
});

test("missing details retain iCloud recovery instructions and provider-owned setup links", () => {
  const setup = pluginSetup({ id, installed: true, apps: [], unavailable: true });
  assert.equal(setup.state, "unavailable");
  assert.match(setup.detail, /Retry/);
  assert.equal(setup.links[0]?.url, url);
});

test("plugins with authentication on use remain unverified after a successful metadata read", () => {
  const setup = pluginSetup({
    id: "sample@market",
    installed: true,
    authPolicy: "ON_USE",
    apps: [],
    unavailable: false,
  });
  assert.equal(setup.state, "unverified");
  assert.match(setup.detail, /configuration, account sign-in and tool approvals/);
});

test("setup links cannot carry credentials or send the user to an arbitrary host", () => {
  for (const value of [
    "javascript:alert(1)",
    "http://chatgpt.com/apps/test",
    "https://chatgpt.com.evil.test/apps/test",
    "https://secret@chatgpt.com/apps/test",
    "https://chatgpt.com/apps/test?token=secret",
    "https://chatgpt.com/apps/test#secret",
    "https://chatgpt.com:8443/apps/test",
    "https://chatgpt.com/logout",
  ])
    assert.equal(codexSetupUrl(value), null, value);
  assert.equal(codexSetupUrl(url), url);
});

test("other providers expose native setup without extracting or storing any credentials", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  await f.manager.change(await f.request(), true);
  const detail = await f.manager.detail("fixture", "sample@fixture");
  assert.equal(detail.installed, true);
  assert.equal(detail.setup.state, "unverified");
  assert.match(detail.setup.instructions.join(" "), /\/mcp.*\/reload-plugins/);
  assert.equal(detail.setup.links[0]?.url, "https://code.claude.com/docs/en/plugins/cli-reference");
  assert.doesNotMatch(JSON.stringify(detail), /token|password|fixture-secret/);
});

test("native installation confirmation does not wait for another marketplace metadata read", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const run = f.manager.host.run!;
  let changed = false;
  f.manager.host.run = async (command) => {
    if (changed && command.args[1] === "marketplace")
      throw new Error("Post-install marketplace is unavailable");
    const result = await run(command);
    if (command.args[1] === "install" && !command.args.includes("--help")) changed = true;
    return result;
  };
  const result = await f.manager.change(await f.request(), true);
  assert.equal(result.outcome, "confirmed");
  assert.equal(
    result.view?.entries.find((entry) => entry.id === "sample@fixture")?.state,
    "installed",
  );
  const install = f.calls.findIndex(
    (command) => command.args[1] === "install" && !command.args.includes("--help"),
  );
  assert.equal(
    f.calls.slice(install + 1).some((command) => command.args[1] === "marketplace"),
    false,
  );
});
