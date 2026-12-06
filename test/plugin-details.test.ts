import test from "node:test";
import assert from "node:assert/strict";
import { clearPluginDetails, loadPluginDetail } from "../web/src/lib/plugin-details.ts";

test("plugin details share pending reads, recover from failure, and recheck after installation", async (t) => {
  const nativeFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = nativeFetch;
    clearPluginDetails();
  });
  let reads = 0;
  let answer: (response: Response) => void = () => {};
  globalThis.fetch = async (_url, init) => {
    reads++;
    assert.ok(init?.signal, "a pending detail read must have a deadline");
    return new Promise((resolve) => {
      answer = resolve;
    });
  };
  let settled = false;
  const first = loadPluginDetail("fixture", "icloud@fixture");
  first.then(() => {
    settled = true;
  });
  assert.equal(loadPluginDetail("fixture", "icloud@fixture"), first);
  await Promise.resolve();
  assert.equal(reads, 1);
  assert.equal(settled, false);
  answer(Response.json({ installed: false, warning: null, setup: { state: "required" } }));
  assert.equal((await first).installed, false);
  assert.equal(settled, true);

  clearPluginDetails();
  globalThis.fetch = async (url) => {
    reads++;
    assert.match(String(url), /refresh=1/);
    return Response.json({ installed: true, warning: null, setup: { state: "required" } });
  };
  const installed = await loadPluginDetail("fixture", "icloud@fixture", true);
  assert.equal(installed.installed, true);
  assert.equal(installed.setup.state, "required");
  assert.equal(reads, 2);

  clearPluginDetails();
  globalThis.fetch = async () =>
    Response.json({ error: "Complete provider setup, then retry." }, { status: 502 });
  await assert.rejects(loadPluginDetail("fixture", "icloud@fixture"), /Complete provider setup/);
  globalThis.fetch = async () =>
    Response.json({ installed: true, warning: null, setup: { state: "unverified" } });
  assert.equal((await loadPluginDetail("fixture", "icloud@fixture")).setup.state, "unverified");

  clearPluginDetails();
  globalThis.fetch = async () => {
    throw new DOMException("fixture timeout", "TimeoutError");
  };
  await assert.rejects(loadPluginDetail("fixture", "icloud@fixture"), /timed out.*Retry/);

  clearPluginDetails();
  globalThis.fetch = async () =>
    Response.json({ warning: "Setup unavailable", setup: { state: "unavailable" } });
  assert.equal((await loadPluginDetail("fixture", "icloud@fixture")).setup.state, "unavailable");
  globalThis.fetch = async () => Response.json({ warning: null, setup: { state: "required" } });
  assert.equal((await loadPluginDetail("fixture", "icloud@fixture")).setup.state, "required");
});
