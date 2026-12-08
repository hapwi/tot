import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isolatedDevBrowserFixture } from "../src/chat/agent-terminals.ts";
import { devEnvironment, devOptions, localConnection } from "../scripts/desktop-dev.ts";

test("a forwarded dev window uses local authorization and pins its host before launch", () => {
  const instance = "9ba5ce71-2c16-43cf-83a4-6754b4b149a0";
  assert.deepEqual(devOptions(["--connect", "40651", instance]), {
    mode: "connect",
    port: 40651,
    instanceId: instance,
  });
  const record = localConnection("http://127.0.0.1:40651", instance);
  assert.equal(record.localInstanceId, instance);
  assert.equal(record.endpoint, "http://127.0.0.1:40651");
  assert.equal(
    "instanceId" in record,
    false,
    "an instance header triggers the paired-device guard",
  );
  assert.throws(() => devOptions(["--host-only", "--mac", "-F"]));
  assert.throws(() => devOptions(["--connect", "0", instance]));
});

test("the dev host ignores inherited production paths and transport credentials", () => {
  const env = devEnvironment("/tmp/dev-fixture", [40651, 40652], {
    HOME: "/home/dev",
    TOT_DATA_DIR: "/prod/data",
    TOT_CHAT_GATEWAY_KEY: "not-for-dev",
    TOT_SUPERVISOR: "/prod/supervisor",
    TOT_PUBLIC_ORIGIN: "https://production.example",
    CODEX_HOME: "/prod/codex",
  });
  assert.equal(env.TOT_DATA_DIR, "/tmp/dev-fixture/host");
  assert.equal(env.TOT_SUPERVISOR, "/tmp/dev-fixture/supervisor");
  assert.equal(env.TOT_RUNE_DEV_BROWSER_CHECK, "http://127.0.0.1:40651/dev/browser-check");
  assert.equal(Object.hasOwn(env, "TOT_PUBLIC_ORIGIN"), false);
  assert.equal(Object.hasOwn(env, "TOT_CHAT_GATEWAY_KEY"), false);
  assert.equal(Object.hasOwn(env, "CODEX_HOME"), false);
});

test("a dev preview can open its own forwarded fixture, not other loopback routes", () => {
  const env = { TOT_DEV_HOST: "1", TOT_PORT: "40651" };
  const allowed = (url: string) => isolatedDevBrowserFixture(new URL(url), env);
  assert.equal(allowed("http://127.0.0.1:40651/dev/browser-check?view=box-score"), true);
  assert.equal(allowed("http://127.0.0.1:40651/api/state"), false);
  assert.equal(allowed("http://127.0.0.1:4317/dev/browser-check"), false);
  assert.equal(allowed("http://secret@127.0.0.1:40651/dev/browser-check"), false);
  assert.equal(
    isolatedDevBrowserFixture(new URL("http://127.0.0.1:40651/dev/browser-check"), {}),
    false,
  );
});
