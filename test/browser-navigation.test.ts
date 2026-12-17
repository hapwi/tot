import test from "node:test";
import assert from "node:assert/strict";
import { browserUrl } from "../src/desktop-support/guards.ts";

test("a remote-connected browser can open this computer's explicit local page without embedding Tot", () => {
  assert.equal(
    browserUrl("http://localhost:5173", "https://tot.example.com"),
    "http://localhost:5173/",
  );
  assert.equal(
    browserUrl("http://127.0.0.1:3000", "https://tot.example.com"),
    "http://127.0.0.1:3000/",
  );
  assert.throws(() => browserUrl("https://tot.example.com", "https://tot.example.com"));
  assert.throws(() => browserUrl("http://localhost:4317", "http://127.0.0.1:4317"));
});
