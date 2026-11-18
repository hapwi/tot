import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { HapstackUpdates, HAPSTACK_REPOSITORY } from "../src/hapstack-updates.ts";
import { readHapstackContents } from "../src/hapstack-contents.ts";

const files = (version: string) =>
  new Map(
    Object.entries({
      "plugin.json": JSON.stringify({ name: "hapstack", version, repository: HAPSTACK_REPOSITORY }),
      "package.json": JSON.stringify({ name: "hapstack", version }),
      ".claude-plugin/plugin.json": JSON.stringify({ name: "hapstack", version }),
      "skills/hap-mode/SKILL.md": [
        "---",
        "name: hap-mode",
        "description: Route engineering tasks",
        "  to playbooks. Use for hap-mode.",
        "---",
        "[Runtime](references/runtime.md)",
        "- **Bug fix.** Reproduce and fix a defect. More detail here.",
        "- **Pause safely.** Suspend work cleanly. File: `playbooks/pause-safely.md`.",
      ].join("\n"),
      "skills/hap-mode/references/runtime.md":
        "Project .agent-workflow/hapstack.md overrides hapstack/config.md.",
      "skills/hap-mode/playbooks/bug-fix.md": "### Bug fix\n\nSteps.",
      "skills/hap-mode/playbooks/pause-safely.md": "### Pause safely\n\nSteps.",
      "skills/hap-mode/references/principles/prove-it-works.md":
        "# Prove It Works\n\n**When:** Apply after a task. Then more.\n",
      "skills/setup-hapstack/SKILL.md":
        "---\nname: setup-hapstack\ndescription: 'Configure it.'\n---",
      "skills/setup-hapstack/references/configuration.md": "Project settings override global.",
      LICENSE: "MIT",
    }).map(([name, text]) => [name, Buffer.from(text)]),
  );

test("Hapstack settings list what the active installed bundle contains", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-hapstack-contents-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const manager = new HapstackUpdates(store, dir, () => {}, {
    resolve: async () => "b".repeat(40),
    download: async () => files("0.9.0"),
  });
  await manager.check();
  const view = manager.view();
  assert.equal(view.version, "0.9.0");
  assert.deepEqual(view.contents, {
    skills: [
      { name: "hap-mode", title: "hap-mode", description: "Route engineering tasks to playbooks." },
      { name: "setup-hapstack", title: "setup-hapstack", description: "Configure it." },
    ],
    playbooks: [
      { name: "bug-fix", title: "Bug fix", description: "Reproduce and fix a defect." },
      { name: "pause-safely", title: "Pause safely", description: "Suspend work cleanly." },
    ],
    principles: [
      { name: "prove-it-works", title: "Prove It Works", description: "Apply after a task." },
    ],
  });
});

test("the vendored fallback bundle lists its real skills, playbooks and principles", () => {
  const contents = readHapstackContents(new URL("../vendor/hapstack/", import.meta.url).pathname);
  assert.ok(contents.skills.some((skill) => skill.name === "hap-mode" && skill.description));
  assert.ok(contents.playbooks.some((playbook) => playbook.title === "Bug fix"));
  assert.ok(contents.playbooks.every((playbook) => playbook.description));
  assert.ok(contents.principles.every((principle) => principle.description));
});
