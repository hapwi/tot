// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { prepareCodexCoordinatorHome } from "./CodexCoordinatorHome.ts";
import { readNativeExtensionConfig } from "@t3tools/provider-core/server/nativeExtensions";
import { totCodexLaunchArgs, TOT_CODEX_HTTP_LAUNCH_ARGS } from "../../totCodexTransport.ts";

function homes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-codex-home-"));
  const shared = path.join(root, "user-codex");
  const coordinator = path.join(root, "tot", "codex-home");
  fs.mkdirSync(shared, { recursive: true });
  return { root, shared, coordinator };
}

describe("prepareCodexCoordinatorHome", () => {
  it("shares native plugins and scoped preferences without importing the user's global setup", () => {
    const { root, shared, coordinator } = homes();
    for (const name of ["auth.json", "AGENTS.md", "AGENTS.override.md"])
      fs.writeFileSync(path.join(shared, name), name);
    for (const name of ["skills", "plugins", "rules", "memories"])
      fs.mkdirSync(path.join(shared, name));

    const nativeConfig = `model_provider = "personal"\napproval_policy = "never"\n[features]\nplugins = true\napps = true\n[plugins."sample@fixture"]\nenabled = true\n[plugins."disabled@fixture"]\nenabled = false\n[plugins."t3@fixture"]\nenabled = true\n[apps.calendar]\nenabled = true\ndefault_tools_approval_mode = "prompt"\n[mcp_servers.docs]\ncommand = "docs-server"\n[mcp_servers.t3-code]\nurl = "https://separate-t3.invalid"\n`;
    fs.writeFileSync(path.join(shared, "config.toml"), nativeConfig);
    const result = prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });

    expect(fs.readdirSync(coordinator).sort()).toEqual([
      "archived_sessions",
      "auth.json",
      "config.toml",
      "plugins",
      "sessions",
    ]);
    const config = readNativeExtensionConfig(path.join(coordinator, "config.toml"));
    expect(config).toEqual({
      features: { plugins: true, apps: true },
      plugins: { "sample@fixture": { enabled: true }, "disabled@fixture": { enabled: false }, "t3@fixture": { enabled: false } },
      apps: { calendar: { enabled: true, default_tools_approval_mode: "prompt" } },
      mcp_servers: { docs: { command: "docs-server" } },
    });
    expect(result.customConfig).toBe(false);
    expect(totCodexLaunchArgs({ isolated: true, customConfig: result.customConfig })).toBe(TOT_CODEX_HTTP_LAUNCH_ARGS);
    expect(fs.readlinkSync(path.join(coordinator, "plugins"))).toBe(path.join(shared, "plugins"));
    expect(fs.readFileSync(path.join(shared, "config.toml"), "utf8")).toBe(nativeConfig);
    expect(fs.statSync(path.join(coordinator, "config.toml")).mode & 0o777).toBe(0o600);
    expect(fs.readlinkSync(path.join(coordinator, "auth.json"))).toBe(
      path.join(shared, "auth.json"),
    );
    expect(fs.readlinkSync(path.join(coordinator, "sessions"))).toBe(path.join(shared, "sessions"));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("refreshes changed and removed extension preferences while preserving Tot's custom route", () => {
    const { root, shared, coordinator } = homes();
    fs.writeFileSync(path.join(shared, "config.toml"), '[plugins."sample@fixture"]\nenabled = true\n');
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    const file = path.join(coordinator, "config.toml");
    // A real custom endpoint remains a Tot-local setting, outside imported tables.
    fs.writeFileSync(file, 'model_provider = "custom"\n[plugins."sample@fixture"]\nenabled = true\n');
    fs.writeFileSync(path.join(shared, "config.toml"), '[apps.calendar]\nenabled = false\n');
    expect(prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared }).customConfig).toBe(true);
    expect(readNativeExtensionConfig(file)).toEqual({ model_provider: "custom", apps: { calendar: { enabled: false } } });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("rejects malformed settings and a config symlink without exposing or overwriting the source", () => {
    const { root, shared, coordinator } = homes();
    fs.writeFileSync(path.join(shared, "config.toml"), "private-token = [broken-secret");
    expect(() => prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared })).toThrow("invalid TOML");
    fs.writeFileSync(path.join(shared, "config.toml"), "");
    fs.symlinkSync(path.join(shared, "config.toml"), path.join(coordinator, "config.toml"));
    expect(() => prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared })).toThrow("must not link");
    expect(fs.readFileSync(path.join(shared, "config.toml"), "utf8")).toBe("");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("returns a refreshed login an older Codex wrote in place of the link", () => {
    const { root, shared, coordinator } = homes();
    fs.writeFileSync(path.join(shared, "auth.json"), "old");
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    const local = path.join(coordinator, "auth.json");
    fs.rmSync(local);
    fs.writeFileSync(local, "rotated");
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(local, later, later);

    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });

    expect(fs.readFileSync(path.join(shared, "auth.json"), "utf8")).toBe("rotated");
    expect(fs.lstatSync(local).isSymbolicLink()).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("uses the native profile when an older Tot session already created its own plugin cache", () => {
    const { root, shared, coordinator } = homes();
    const old = path.join(coordinator, "plugins");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "local-data"), "preserved");
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    expect(fs.readlinkSync(old)).toBe(path.join(shared, "plugins"));
    const retained = fs.readdirSync(coordinator).find(name => name.startsWith(".tot-local-plugins-"));
    expect(fs.readFileSync(path.join(coordinator, retained!, "local-data"), "utf8")).toBe("preserved");
    // Repeated refreshes do not accumulate further retained directories.
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    expect(fs.readdirSync(coordinator).filter(name => name.startsWith(".tot-local-plugins-")).length).toBe(1);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("refuses to use the user's own home as the coordinator home", () => {
    const { root, shared } = homes();
    expect(() =>
      prepareCodexCoordinatorHome({ coordinatorHome: shared, sharedHome: shared }),
    ).toThrow();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("shares Codex's session index so a cold start does not index the whole history again", () => {
    const { root, shared, coordinator } = homes();
    for (const name of ["state_5.sqlite", "state_5.sqlite-wal", "thread_history_1.sqlite", "memories_1.sqlite", "logs_2.sqlite"])
      fs.writeFileSync(path.join(shared, name), `shared ${name}`);
    fs.mkdirSync(coordinator, { recursive: true });
    // An older Tot built its own index; it is kept aside, never overwritten or deleted.
    fs.writeFileSync(path.join(coordinator, "state_5.sqlite"), "tot index");
    fs.writeFileSync(path.join(coordinator, "state_5.sqlite-wal"), "tot journal");

    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });

    for (const name of ["state_5.sqlite", "thread_history_1.sqlite"])
      expect(fs.readlinkSync(path.join(coordinator, name))).toBe(path.join(shared, name));
    // Journals follow the database's real path; memories and logs stay Tot's own.
    for (const name of ["state_5.sqlite-wal", "memories_1.sqlite", "logs_2.sqlite"])
      expect(fs.existsSync(path.join(coordinator, name))).toBe(false);
    const aside = fs.readdirSync(coordinator).filter((name) => name.startsWith(".tot-local-state_5.sqlite-")).sort();
    expect(aside).toHaveLength(2);
    expect(fs.readFileSync(path.join(coordinator, aside[0]!), "utf8")).toBe("tot index");
    expect(fs.readFileSync(path.join(coordinator, aside[1]!), "utf8")).toBe("tot journal");

    // A later setup changes nothing, and a newer Codex version's index is linked when it appears.
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    fs.writeFileSync(path.join(shared, "state_6.sqlite"), "shared state_6");
    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });
    expect(fs.readlinkSync(path.join(coordinator, "state_6.sqlite"))).toBe(path.join(shared, "state_6.sqlite"));
    expect(fs.readdirSync(coordinator).filter((name) => name.startsWith(".tot-local-"))).toHaveLength(2);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
