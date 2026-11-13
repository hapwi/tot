import test from "node:test";
import assert from "node:assert/strict";
import { closedHostPort } from "../scripts/host-install.ts";

test("only a refused connection counts as a free host port", () => {
  const refused = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4317"), {
      code: "ECONNREFUSED",
    }),
  });
  const redirect = new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
  assert.equal(closedHostPort(refused), true);
  assert.equal(closedHostPort(redirect), false);
  assert.equal(closedHostPort(new Error("boom")), false);
});
