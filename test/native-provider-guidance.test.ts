import { callSharedSkill } from "../src/shared-skills.ts";
import { Store } from "../src/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { totChatApplicationInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";

test("Tot, personas and workers prefer observed provider capabilities before browser login", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-provider-guidance-"));
  const prior = {
    gateway: process.env.TOT_CHAT_GATEWAY_URL,
    instructions: process.env.TOT_CHAT_INSTRUCTIONS_FILE,
  };
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4617/chat/mcp";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = join(directory, "instructions.txt");
  writeFileSync(process.env.TOT_CHAT_INSTRUCTIONS_FILE, "Tot's configured coordinator role.");
  t.after(() => {
    for (const [name, value] of [
      ["TOT_CHAT_GATEWAY_URL", prior.gateway],
      ["TOT_CHAT_INSTRUCTIONS_FILE", prior.instructions],
    ]) {
      if (value === undefined) delete process.env[name!];
      else process.env[name!] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [threadId, workspace] of [
    ["tot-chat:main", join(directory, "workspace")],
    ["tot-persona:planner", join(directory, "workspace")],
    ["project-worker", join(directory, "repository")],
  ]) {
    const instructions = totChatApplicationInstructions(workspace, threadId);
    assert.match(instructions, /connected apps, plugins and native web\/search tools/);
    assert.match(instructions, /native tool search or the current tool catalog/);
    assert.match(instructions, /website login is separate from a provider app connection/);
    assert.match(instructions, /page text may include controls behind a dialog/);
    assert.match(instructions, /inspect the same tab before retrying/);
    if (threadId === "tot-chat:main") {
      assert.match(
        instructions,
        /Start an authorized action with its tool before claiming it started/,
      );
      assert.match(instructions, /send project requests without introductory commentary/);
      assert.match(instructions, /Follow the next instruction on each tot_act_as receipt/);
      assert.match(instructions, /Acknowledge a new assignment once after acceptance/);
    } else {
      assert.doesNotMatch(instructions, /Work acceptance and handoff/);
    }
    assert.match(
      instructions,
      /respect disabled tools, account permissions, task scope and user stops/,
    );
    assert.match(
      instructions,
      /retain those exact references in apps when saving a routine or persona/,
    );
    assert.match(instructions, /tot_context kind=apps/);
    assert.match(instructions, /not authentication or permission grants/);
    assert.equal(instructions.split("Provider tools.").length, 2);
    assert.match(instructions, /Native result cards/);
    assert.match(instructions, /Presentation choice\. Text first\./);
    assert.match(instructions, /weather card for sourced current conditions and forecasts, including a quick temperature check/);
    assert.match(instructions, /Keep quick weather cards brief and omit unavailable fields/);
    assert.doesNotMatch(instructions, /whether it will rain today, can stay one sentence/);
    assert.match(instructions, /even if a native layout exists; there is no preset category to pick or register/);
    assert.match(instructions, /prose adds only the takeaway, caveat or next step, never a restatement/);
    assert.doesNotMatch(instructions, /Use a matching card for sourced, structured answers in chat/);
    if (threadId === "tot-chat:main") assert.match(instructions, /one strong focal point/);
    assert.match(instructions, /tot_skills action=read id=tot:result-cards/);
    assert.doesNotMatch(instructions, /agenda: \{|score: \{/);
    assert.match(instructions, /Cards grant no new permissions/);
  }
  const store = new Store(directory);
  t.after(() => store.close());
  const guide = callSharedSkill(store, "fixture", { action: "read", id: "tot:result-cards" }).content[0]!.text;
  assert.throws(() => callSharedSkill(store, "fixture", { action: "read", id: "tot:result-cards", file: "../x" }));
  assert.match(guide, /routine and persona results/);
  assert.match(guide, /Use any accurate sports source/);
  assert.match(guide, /Score cards show the result only/);
  assert.doesNotMatch(guide, /include boxScore|boxScore\.groups|boxScore\.expanded/);
  assert.match(
    guide,
    /source URLs are internal provenance metadata, not visible source footers or outbound actions/,
  );
  assert.match(
    guide,
    /Match the requested teams, calendar date, season and user timezone/,
  );
  for (const workspace of [join(directory, "workspace"), join(directory, "repository"), undefined]) {
    const instructions = totChatApplicationInstructions(workspace, "thread:delegated-task:fixture");
    assert.doesNotMatch(instructions, /Native result cards|Presentation choice|agenda: \{/);
    const bytes = Buffer.byteLength(instructions);
    assert.ok(bytes < 10_000, `Worker prompt for ${workspace ?? "no workspace"} used ${bytes} bytes`);
    if (workspace === join(directory, "repository")) {
      assert.match(instructions, /Do routine or tightly coupled work yourself/);
    } else {
      assert.match(instructions, /Perform the assigned task yourself/);
    }
    assert.match(instructions, /Preserve permissions, stops and scope/);
    assert.match(instructions, /native tool search or the current tool catalog/);
    assert.match(instructions, /inspect the same tab before retrying/);
    assert.match(instructions, /A timeout is an unknown outcome until reconciled/);
    assert.match(instructions, /Return verified findings, sources and assigned artifacts to the lead/);
  }
  delete process.env.TOT_CHAT_GATEWAY_URL;
  assert.doesNotMatch(
    totChatApplicationInstructions(join(directory, "repository"), "external-worker"),
    /Provider tools\./,
  );
});
