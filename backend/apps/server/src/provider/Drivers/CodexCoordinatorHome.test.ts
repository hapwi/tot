import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { prepareCodexCoordinatorHome } from "./CodexCoordinatorHome.ts";

function homes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-codex-home-"));
  const shared = path.join(root, "user-codex");
  const coordinator = path.join(root, "tot", "codex-home");
  fs.mkdirSync(shared, { recursive: true });
  return { root, shared, coordinator };
}

describe("prepareCodexCoordinatorHome", () => {
  it("links only the login and session folders, never the user's global setup", () => {
    const { root, shared, coordinator } = homes();
    for (const name of ["auth.json", "AGENTS.md", "AGENTS.override.md", "config.toml"])
      fs.writeFileSync(path.join(shared, name), name);
    for (const name of ["skills", "plugins", "rules", "memories"])
      fs.mkdirSync(path.join(shared, name));

    prepareCodexCoordinatorHome({ coordinatorHome: coordinator, sharedHome: shared });

    expect(fs.readdirSync(coordinator).sort()).toEqual([
      "archived_sessions",
      "auth.json",
      "sessions",
    ]);
    expect(fs.readlinkSync(path.join(coordinator, "auth.json"))).toBe(
      path.join(shared, "auth.json"),
    );
    expect(fs.readlinkSync(path.join(coordinator, "sessions"))).toBe(path.join(shared, "sessions"));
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

  it("refuses to use the user's own home as the coordinator home", () => {
    const { root, shared } = homes();
    expect(() =>
      prepareCodexCoordinatorHome({ coordinatorHome: shared, sharedHome: shared }),
    ).toThrow();
    fs.rmSync(root, { recursive: true, force: true });
  });
});
