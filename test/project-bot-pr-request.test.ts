import assert from "node:assert/strict";
import test from "node:test";
import { projectBotRequest } from "../src/chat/app-connection-gateway.ts";
import { allowsOpeningPullRequest } from "../src/chat/pull-request-tools.ts";

const store = (values: Record<string, string>) => ({ get: (key: string) => values[key] ?? null }) as never;

test("work a project bot starts from its own conversation carries the user's words to the PR gate", () => {
  const receipt = JSON.stringify(["session", 1, "env", null, "bot", "okay ship and release this please", null, []]);
  const text = projectBotRequest(store({ "project-bot-input:message-1": receipt }), "message-1");
  assert.equal(text, "okay ship and release this please");
  assert.ok(allowsOpeningPullRequest(text!));
  const held = JSON.stringify(["session", 1, "env", null, "bot", "fix it but don't open a PR yet"]);
  assert.equal(allowsOpeningPullRequest(projectBotRequest(store({ "project-bot-input:m": held }), "m")!), false);
  assert.equal(projectBotRequest(store({}), "missing"), undefined, "no receipt grants nothing");
  assert.equal(projectBotRequest(store({ "project-bot-input:bad": "{" }), "bad"), undefined);
});
