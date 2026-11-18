import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

test("desktop sends register its own browser identity and reject unavailable local state without host fallback", async (t) => {
  const requests: Record<string, unknown>[] = [];
  let finishRegistration: (() => void) | undefined;
  let holdRegistration = false;
  const fixture = {
    post: async (_path: string, input: Record<string, unknown>) => {
      requests.push(input);
      if (holdRegistration)
        await new Promise<void>((resolve) => {
          finishRegistration = resolve;
        });
      return { clientToken: `client-${requests.length}` };
    },
  };
  Reflect.set(globalThis, "__totBrowserClientFixture", fixture);
  Reflect.set(globalThis, "window", {
    totDesktop: { getState: async () => ({ browserClientId: "mac-instance" }) },
  });
  Reflect.set(globalThis, "document", { hidden: false });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/web/src/lib/work-area-client.ts")) {
        if (specifier === "./api")
          return next(
            "data:text/javascript,export const post=globalThis.__totBrowserClientFixture.post;export const getJson=async()=>{}",
            context,
          );
        if (specifier === "./machines")
          return next(
            "data:text/javascript,export const machineEpoch=()=>0;export const apiFetch=async()=>{}",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    for (const key of ["__totBrowserClientFixture", "window", "document"])
      Reflect.deleteProperty(globalThis, key);
  });
  const client = await import("../web/src/lib/work-area-client.ts");
  await client.messageClientToken();
  assert.equal(requests[0]?.browserClientId, "mac-instance");
  assert.equal(requests[0]?.nativePreview, true);
  assert.notEqual(requests[0]?.sharedBrowser, true);
  await client.messageClientToken();
  assert.equal(requests.length, 1);
  window.totDesktop!.getState = async () => ({ browserClientId: "new-mac-instance" }) as never;
  await client.messageClientToken();
  assert.equal(requests[1]?.browserClientId, "new-mac-instance");
  window.totDesktop!.getState = async () => {
    throw Error("Local browser unavailable");
  };
  await assert.rejects(client.messageClientToken(), /Local browser unavailable/);
  assert.equal(requests.length, 2, "failed local registration never becomes a host request");
  let browserClientId = "mac-with-local-identity";
  window.totDesktop!.getBrowserClientId = async () => browserClientId;
  await client.messageClientToken();
  assert.equal(requests[2]?.browserClientId, browserClientId, "no full-state request is needed");
  browserClientId = "mac-before-registration";
  holdRegistration = true;
  const pending = client.totClientToken();
  while (!finishRegistration) await new Promise((resolve) => setImmediate(resolve));
  browserClientId = "mac-after-registration";
  finishRegistration();
  await assert.rejects(pending, /desktop browser changed/);
  holdRegistration = false;
  Reflect.set(globalThis, "window", {});
  await client.totClientToken();
  assert.equal(requests.at(-1)?.nativePreview, false);
  assert.equal(requests.at(-1)?.browserClientId, undefined);
});
