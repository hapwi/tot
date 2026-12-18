import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CURRENT, PREVIOUS, hash, versionOf } from "./policy.mjs";

const script = fileURLToPath(new URL("./policy.mjs", import.meta.url));
const template = readFileSync(new URL("../assets/changelog-AGENTS.md", import.meta.url), "utf8");
const v3 = readFileSync(new URL("./fixtures/policy-v3.md", import.meta.url), "utf8");
const v4 = readFileSync(new URL("./fixtures/policy-v4.md", import.meta.url), "utf8");
const v5 = readFileSync(new URL("./fixtures/policy-v5.md", import.meta.url), "utf8");
const v6 = readFileSync(new URL("./fixtures/policy-v6.md", import.meta.url), "utf8");

function withAgents(content, check) {
	const dir = mkdtempSync(join(tmpdir(), "changelog-policy-"));
	const file = join(dir, "AGENTS.md");
	if (content !== null) writeFileSync(file, content);
	const run = (...args) => {
		const result = spawnSync(process.execPath, [script, file, ...args], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	try { check({ file, run }); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the template's version label, recorded hash, and history agree", () => {
	const message = "The changelog policy template changed. Bump its version label, move the old CURRENT hash into PREVIOUS, and record the new hash in CURRENT.";
	assert.equal(hash(template), CURRENT.hash, message);
	assert.equal(versionOf(template), CURRENT.version, message);
	assert.equal(Math.max(...PREVIOUS.values()), CURRENT.version - 1, message);
	assert(!PREVIOUS.has(CURRENT.hash), message);
	assert(template.includes(`Hapstack changelog policy, version ${CURRENT.version}.`), "The visible label must match the marker version.");
});

test("reports a missing policy without creating one", () => {
	withAgents(null, ({ run }) => assert.equal(run("--update"), "missing: no Hapstack changelog policy (latest is v7)"));
	withAgents("# Project rules\n", ({ file, run }) => {
		assert.match(run("--update"), /^missing/);
		assert.equal(readFileSync(file, "utf8"), "# Project rules\n");
	});
});

for (const [version, policy] of [[4, v4], [5, v5], [6, v6]]) {
	test(`updates an untouched v${version} block and keeps the rest of the file`, () => {
		const projectRules = (block) => `# Project rules\n\nUse tabs.\n\n${block.trim()}\nMore rules.\n`;
		withAgents(projectRules(policy), ({ file, run }) => {
			assert.equal(run(), `outdated: v${version} can update to v7`);
			assert.equal(readFileSync(file, "utf8"), projectRules(policy));
			assert.equal(run("--update"), `updated: v${version} to v7`);
			assert.equal(readFileSync(file, "utf8"), projectRules(template));
			assert.equal(run(), "current: v7");
		});
	});
}

test("never overwrites a customized block", () => {
	const editedOld = v3.replace("Create it if missing.", "Create it if missing. Our app is called Lumen.");
	withAgents(editedOld, ({ file, run }) => {
		assert.equal(run("--update"), "customized: edited from unknown version; v7 is available to review");
		assert.equal(readFileSync(file, "utf8"), editedOld);
	});
	const editedV6 = v6.replace("file if it is missing.", "file if it is missing. Our app is called Lumen.");
	withAgents(editedV6, ({ file, run }) => {
		assert.equal(run("--update"), "customized: edited from v6; v7 is available to review");
		assert.equal(readFileSync(file, "utf8"), editedV6);
	});
});

test("leaves a newer policy alone", () => {
	const newer = template.replace("policy v7 -->", "policy v9 -->");
	withAgents(newer, ({ file, run }) => {
		assert.equal(run("--update"), "newer: v9 is newer than this Hapstack (v7); left alone");
		assert.equal(readFileSync(file, "utf8"), newer);
	});
});

test("treats line-ending and trailing-space differences as untouched", () => {
	withAgents(v3.replace(/\n/g, "  \r\n"), ({ run }) => assert.equal(run(), "outdated: v3 can update to v7"));
});

test("refuses to guess the range of a malformed block", () => {
	const doubled = `${v3}\n${template}`;
	withAgents(doubled, ({ file, run }) => {
		assert.match(run("--update"), /^malformed/);
		assert.equal(readFileSync(file, "utf8"), doubled);
	});
});

test("runs when the skill is installed through a symlink", () => {
	const dir = mkdtempSync(join(tmpdir(), "changelog-policy-link-"));
	try {
		symlinkSync(dirname(dirname(script)), join(dir, "changelog"), "dir");
		writeFileSync(join(dir, "AGENTS.md"), v3);
		const result = spawnSync(process.execPath, [join(dir, "changelog/scripts/policy.mjs"), join(dir, "AGENTS.md")], { encoding: "utf8" });
		assert.equal(result.stdout.trim(), "outdated: v3 can update to v7");
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
