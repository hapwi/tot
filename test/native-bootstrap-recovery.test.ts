import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

test("native startup can cancel a suspended bootstrap, then recover the same conversation without bypassing authentication", async (t) => {
  const controller = new AbortController();
  const fixture = {
    request: () => ({
      url: "https://tot.example/api/chat/bootstrap",
      headers: {},
      signal: controller.signal,
    }),
  };
  Reflect.set(globalThis, "__totBootstrapFixture", fixture);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/web/src/lib/native-bootstrap.ts")) {
        if (specifier === "./machines")
          return next(
            "data:text/javascript,export const machineRequest=globalThis.__totBootstrapFixture.request",
            context,
          );
        if (specifier === "./api")
          return next(
            "data:text/javascript,export class ApiError extends Error {constructor(message,status){super(message);this.status=status}}",
            context,
          );
        if (specifier === "./work-area-client")
          return next("data:text/javascript,export const acceptWorkAreaClient=()=>{}", context);
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totBootstrapFixture");
  });
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: false } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const { openNativeConversation } = await import("../web/src/lib/native-bootstrap.ts");
  let phase = "suspended";
  const identity = { environmentId: "existing-host", threadId: "existing-thread" };
  t.mock.method(globalThis, "fetch", async (_url: any, options: any) => {
    assert.equal(options?.credentials, "same-origin");
    assert.ok(options.signal instanceof AbortSignal);
    if (phase === "suspended")
      return new Promise<Response>((_resolve, reject) => {
        options.signal!.addEventListener(
          "abort",
          () => reject(new DOMException("Cancelled stale startup", "AbortError")),
          { once: true },
        );
      });
    if (phase === "auth")
      return Response.json({ error: "Authentication required" }, { status: 401 });
    return Response.json({
      native: true,
      ...identity,
      shell: { coordinator: { session: identity }, harnessPending: true },
    });
  });
  const retired = new AbortController();
  const pending = openNativeConversation(retired.signal);
  retired.abort();
  await assert.rejects(pending, /Cancelled stale startup/);
  phase = "auth";
  await assert.rejects(
    openNativeConversation(),
    (error) => (error as { status: number }).status === 401,
  );
  phase = "reachable";
  const recovered = await openNativeConversation();
  assert.deepEqual(recovered?.coordinator?.session, identity);
});
