import test from "node:test";
import assert from "node:assert/strict";
import { providerRecovery } from "../web/src/lib/chat/provider-recovery.ts";
import { coordinatorActivityCaption } from "../web/src/lib/chat/background-activity.ts";

test("stream disconnects show saved-input recovery without incorrectly asking for a login", () => {
  const failure = {
    class: "transport_error",
    code: "responseStreamDisconnected",
    message: "Broken pipe (os error 32)",
  };
  assert.match(providerRecovery(failure, true)!.detail, /message is saved/);
  assert.doesNotMatch(providerRecovery(failure, false)!.detail, /sign in/i);
  assert.equal(
    coordinatorActivityCaption({ type: "error", status: "running", retry: { attempt: 2 } }),
    "Reconnecting to the model",
  );
  assert.equal(coordinatorActivityCaption(), "Tot is working");
  assert.match(
    providerRecovery({ class: "permission_error", message: "401 Unauthorized" }, false)!.detail,
    /Settings → Providers/,
  );
});
