// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";

import { buildGrokAcpSpawnInput } from "./acpSupport.ts";

let root = "";
const saved = { ...process.env };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-grok-isolation-"));
  fs.mkdirSync(path.join(root, "workspace"));
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:1";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = path.join(root, "instructions.txt");
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Tot coordinator Grok isolation", () => {
  it("shares native extensions but isolates Tot from unrelated Grok configuration", () => {
    const userHome = path.join(root, "user-grok");
    fs.mkdirSync(path.join(userHome, "bin"), { recursive: true });
    fs.mkdirSync(path.join(userHome, "skills"));
    for (const name of ["auth.json", "AGENTS.md", "requirements.toml"])
      fs.writeFileSync(path.join(userHome, name), name);
    fs.writeFileSync(path.join(userHome, "config.toml"), 'model = "personal-model"\n[plugins]\npaths = ["/fixture/plugin"]\n');

    const spawn = buildGrokAcpSpawnInput(null, path.join(root, "workspace"), {
      GROK_HOME: userHome,
    });
    const isolated = spawn.env?.GROK_HOME;
    assert.strictEqual(isolated, path.join(root, "provider-isolation", "grok"));
    assert.deepEqual(fs.readdirSync(isolated!).sort(), [
      "auth.json",
      "bin",
      "config.toml",
      "plugins",
      "requirements.toml",
      "sessions",
    ]);
    assert.include(fs.readFileSync(path.join(isolated!, "config.toml"), "utf8"), '"/fixture/plugin"');
    assert.notInclude(fs.readFileSync(path.join(isolated!, "config.toml"), "utf8"), "personal-model");
  });

  it("keeps the user's Grok home for project threads", () => {
    const spawn = buildGrokAcpSpawnInput(null, "/some/project", { GROK_HOME: "/users/grok" });
    assert.strictEqual(spawn.env?.GROK_HOME, "/users/grok");
  });
});
