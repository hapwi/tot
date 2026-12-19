import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callSharedSkill, installSharedSkill } from "../src/shared-skills.ts";
import { localSkills } from "../src/local-skills.ts";
import { totSkillInvocation } from "../backend/packages/shared/src/totSkillInvocation.ts";
import type { ChatCatalog } from "../src/chat/contracts.ts";
import { Store } from "../src/store.ts";

test("shared skills keep versioned instructions, references and runnable files in one package", (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-shared-skills-"));
  const source = join(root, "fixture-skill");
  const store = new Store(join(root, "data"));
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(source, "references"), { recursive: true });
  mkdirSync(join(source, "scripts"));
  writeFileSync(
    join(source, "SKILL.md"),
    "---\nname: fixture-skill\ndescription: >-\n  Read the project fixture.\n  Use its helper (the `fx` CLI).\n---\nRead references/check.md and run scripts/check.mjs.\n",
  );
  writeFileSync(join(source, "references/check.md"), "original rules");
  writeFileSync(
    join(source, "scripts/check.mjs"),
    "import { readFileSync } from 'node:fs';\nconsole.log(readFileSync(new URL('../references/check.md', import.meta.url), 'utf8'), process.argv[2]);\n",
  );
  const first = installSharedSkill(store.directory, source);
  const search = (request: string, query: string) =>
    JSON.parse(
      callSharedSkill(store, request, {
        action: "search",
        query,
      }).content[0]!.text,
    ).skills;
  const read = (request: string, file?: string, id = first.id) =>
    callSharedSkill(store, request, { action: "read", id, file });
  assert.equal(search("request", "fixture helper")[0].revision, first.revision);
  assert.equal(search("request", "fixture-skill")[0].documentedCommand, "fx");
  assert.equal(search("request", "shadcn")[0].id, "builtin:shadcn");
  assert.match(read("request", undefined, "builtin:shadcn").content[1]!.text, /shadcn/i);
  assert.match(
    read("request", "../hap-mode/references/runtime.md", "hapstack:ship").content[1]!.text,
    /runtime/i,
  );
  assert.throws(() => read("request", "../../../SOURCE.json", "hapstack:ship"));
  assert.throws(() => read("request", "../SKILL.md"));
  assert.equal(read("request", "references/check.md").content[1]!.text, "original rules");
  const script = read("request", "scripts/check.mjs");
  assert.ok(script.structuredContent && "revision" in script.structuredContent);
  assert.equal(script.structuredContent.revision, first.revision);
  const cli = fileURLToPath(new URL("../src/shared-skills-cli.ts", import.meta.url));
  const args = [cli, "run", first.revision, "scripts/check.mjs", "--", "argument with spaces"];
  const options = {
    encoding: "utf8" as const,
    cwd: root,
    env: { ...process.env, TOT_DATA_DIR: store.directory },
  };
  assert.equal(
    execFileSync(process.execPath, args, options).trim(),
    "original rules argument with spaces",
  );

  writeFileSync(join(source, "references/check.md"), "new rules");
  const next = installSharedSkill(store.directory, source);
  assert.notEqual(next.revision, first.revision);
  assert.equal(read("request", "references/check.md").content[1]!.text, "original rules");
  assert.equal(read("next", "references/check.md").content[1]!.text, "new rules");
  writeFileSync(join(first.directory, "references/check.md"), "tampered");
  assert.throws(() => read("request", "references/check.md"), /approved revision/);
  assert.equal(spawnSync(process.execPath, args, options).status, 1);
  assert.match(
    callSharedSkill(store, "request", { action: "check" }).content[0]!.text,
    /no longer matches/,
  );
  assert.deepEqual(callSharedSkill(store, "next", { action: "check" }).structuredContent, {
    checked: 1,
    findings: [],
  });

  symlinkSync(join(root, "data"), join(source, "external"));
  assert.throws(() => installSharedSkill(store.directory, source), /links and special files/);
  store.set("preferences", { hapstack: false });
  assert.deepEqual(search("next", "hapstack:"), []);
});

test("all included Hapstack skills invoke from the shipped local release, without fetching", (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-bundled-skills-"));
  const store = new Store(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const noNetwork = t.mock.method(globalThis, "fetch", () => { throw new Error("Offline"); });
  const invoke = (id: string) => {
    const result = callSharedSkill(store, "offline", { action: "invoke", id });
    const content = result.structuredContent;
    assert.ok(content && "invoked" in content);
    return { ...result, structuredContent: content };
  };
  const page = (offset: number) => JSON.parse(callSharedSkill(store, "offline", { action: "search", offset }).content[0]!.text);
  const first = page(0), second = page(first.nextOffset);
  const skills = [...first.skills, ...second.skills].filter(({ id }) => id.startsWith("hapstack:"));
  assert.equal(skills.length, 34);
  assert.equal(new Set(skills.map(({ id }) => id)).size, 34);
  for (const { id } of skills) {
    const result = invoke(id);
    assert.equal(result.structuredContent?.id, id);
    assert.equal(result.structuredContent?.invoked, true);
    assert.equal(result.structuredContent?.local, true);
    assert.equal(result.structuredContent?.revision, "49d3875f16c94025d5bbe041ec626e54151878b6");
    assert.match(result.content[1]!.text, /^---/);
  }
  assert.equal(invoke("catchup").structuredContent?.id, "hapstack:catch-up");
  assert.equal(invoke("ship").structuredContent?.id, "hapstack:ship");
  assert.throws(() => invoke("not-installed"), /not available/);
  assert.throws(() => callSharedSkill(store, "offline", { action: "invoke", id: "ship", file: "../LICENSE" }), /supporting files/);
  assert.equal(noNetwork.mock.callCount(), 0);
  store.set("preferences", { hapstack: false });
  assert.throws(() => invoke("catchup"), /not available/);
  assert.equal(invoke("builtin:shadcn").structuredContent?.id, "builtin:shadcn");
});

test("personal, project and installed provider skills coexist with the bundled pin", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "tot-local-skills-"));
  const cwd = join(home, "workspace");
  const profile = join(home, ".codex");
  const store = new Store(join(home, "data"));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  function make(root: string, name: string) {
    const dir = join(root, "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: A test skill\n---\nUse this.`);
    return dir;
  }
  const personal = make(join(home, ".agents"), "hex");
  make(join(cwd, ".agents"), "demo");
  symlinkSync(personal, join(cwd, ".agents/skills/escape"));
  make(profile, "ship");
  const disabled = make(profile, "disabled");
  const remote = join(profile, "plugins/cache/openai-curated-remote/juice");
  const juice = make(join(remote, "1.0.2"), "juice");
  writeFileSync(join(juice, "guide.md"), "local guide");
  writeFileSync(join(remote, "1.0.2/plugin.json"), JSON.stringify({ name: "juice", version: "1.0.2" }));
  const provider = {
    driver: "codex", runtimePaths: { homePath: profile },
    skills: [{ name: "disabled", path: join(disabled, "SKILL.md"), enabled: false }],
    workspaceSnapshots: [{ cwd: join(home, "other"), skills: [{ name: "other", path: join(personal, "SKILL.md"), enabled: true }] }],
  } as unknown as ChatCatalog["providers"][number];
  assert.deepEqual((await localSkills({ provider, home })).map(s => s.id), ["agents:hex", "provider:ship"]);
  writeFileSync(join(remote, ".codex-remote-plugin-install.json"), JSON.stringify({ remote_plugin_id: "juice" }));
  const skills = await localSkills({ provider, home, cwd });
  assert.deepEqual(skills.map(s => s.id), ["project:demo", "agents:hex", "provider:ship", "provider:juice:juice"]);
  const invoke = (id: string) => {
    const result = callSharedSkill(store, "request", { action: "invoke", id }, skills).structuredContent;
    assert.ok(result && "id" in result);
    return result;
  };
  assert.equal(invoke("juice")?.id, "provider:juice:juice");
  assert.equal(invoke("juice:juice")?.id, "provider:juice:juice");
  assert.equal(invoke("ship")?.id, "hapstack:ship");
  const read = (file: string) => callSharedSkill(store, "request", { action: "read", id: "juice", file }, skills);
  assert.equal(read("./guide.md").content[1]!.text, "local guide");
  assert.throws(() => read("../../plugin.json"));
  assert.equal(totSkillInvocation("$juice:juice redesign this"), "juice:juice");
  assert.equal(totSkillInvocation("/skill:hex annotate this"), "hex");
  assert.equal(totSkillInvocation("$PATH is missing"), null);
});
