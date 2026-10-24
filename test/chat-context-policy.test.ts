import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, readdir, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeSessionInstructions } from "../src/chat/session-instructions.ts";

test("native runtime carries Tot policy once while workspace files remain a small compatibility hint", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-single-policy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const policy = "Unique Tot role and request ownership. ".repeat(240);
  const instructionsFile = join(directory, "instructions.txt");
  await writeSessionInstructions({ workspace: directory, instructionsFile }, { text: policy });
  assert.equal(await readFile(instructionsFile, "utf8"), policy);
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const hint = await readFile(join(directory, file), "utf8");
    assert.ok(Buffer.byteLength(hint) < 500);
    assert.ok(!hint.includes(policy));
    assert.match(hint, /permissions, stops and approval gates/);
  }
  await mkdir(join(directory, "apps/server/src"), { recursive: true });
  for (const patch of (await readdir("vendor/tot-chat/patches")).filter(x => x.endsWith(".patch")).sort()) {
    const sections = (await readFile(join("vendor/tot-chat/patches", patch), "utf8")).split(/(?=^--- (?:a\/|\/dev\/null))/m);
    const scoped = sections.filter(section => section.includes("+++ b/apps/server/src/totChat.ts\n")).join("");
    if (!scoped) continue;
    execFileSync("patch", ["--batch", "--forward", "-p1"], { cwd: directory, input: scoped, stdio: ["pipe", "pipe", "pipe"] });
  }
  const path = join(directory, "apps/server/src/totChat.ts");
  const helper = (await readFile(path, "utf8")).replace('import { totChatApplicationInstructions } from "@t3tools/provider-core/server/runtimeInstructions";', `const totChatApplicationInstructions = () => ${JSON.stringify(policy)};`);
  await writeFile(path, helper);
  const { totChatDeveloperInstructions, totChatAdditionalContext } = await import(pathToFileURL(path).href);
  const mode = "Upstream collaboration mode instructions";
  assert.equal(totChatDeveloperInstructions(mode), mode);
  assert.equal(totChatDeveloperInstructions(undefined), undefined);
  const entries = Object.values(totChatAdditionalContext(mode)) as {value:string}[];
  assert.equal(entries.map(x => x.value).join(""), policy);
  assert.ok(entries.every(x => Buffer.byteLength(x.value) <= 1500));
  assert.ok(!entries.some(x => x.value.includes(mode)), "Do not duplicate mode instructions in application context");
});
