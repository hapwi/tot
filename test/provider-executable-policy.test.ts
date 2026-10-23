import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { automaticLauncher, bootstrapDiscovery } from "../src/provider/executable-policy.ts";
import type { ProviderConfiguration } from "../src/shared/settings.ts";

test("automatic discovery follows the stable host launcher while bootstrap migration preserves intentional pins", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-provider-launcher-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, ".local/bin");
  mkdirSync(bin, { recursive: true });
  const launcher = join(bin, "codex");
  writeFileSync(launcher, "#!/bin/sh\nexit 0\n");
  chmodSync(launcher, 0o700);
  assert.equal(automaticLauncher("codex", directory, "/old/mise/bin"), launcher);
  const original = {
    executable: "/mise/installs/codex/0.163.0/bin/codex",
    executableSha256: "hash",
    home: "/user/.codex",
    launchArgv: [],
    customModels: [{ id: "custom" }],
    source: {
      kind: "t3-public-settings",
      settingsMode: "implicit-default",
      providerInstanceId: "codex",
    },
  } as unknown as ProviderConfiguration;
  const handoff = {
    providerId: "codex",
    source: "existing-Tot-authorized-CLI-profile",
    executableSha256: "hash",
  };
  const config = {
    binaryPath: original.executable,
    homePath: original.home,
    launchArgs: "",
    customModels: original.customModels,
  };
  assert.equal(bootstrapDiscovery(original, handoff, "codex", config, null), true);
  assert.equal(
    bootstrapDiscovery(original, handoff, "codex", config, {
      mode: "pinned",
      launcher: original.executable,
    }),
    false,
  );
  assert.equal(
    bootstrapDiscovery(
      { ...original, source: { ...original.source, settingsMode: "explicit" } },
      handoff,
      "codex",
      config,
      null,
    ),
    false,
  );
  assert.equal(
    bootstrapDiscovery(
      original,
      handoff,
      "codex",
      { ...config, binaryPath: "/intentional/codex" },
      null,
    ),
    false,
  );
  assert.equal(
    bootstrapDiscovery(
      original,
      { ...handoff, executableSha256: "different" },
      "codex",
      config,
      null,
    ),
    false,
  );
});
