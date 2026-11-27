# Shared skills in Tot

Tot's shared catalog is independent of Codex and Claude's own skill folders. Tot, saved personas, project bots and native workers look up the same skill IDs through `tot_skills`. Search returns names, descriptions and revisions. Read opens the selected revision's `SKILL.md`, or a single relative reference, asset or script. The catalog captures active imports at first lookup for a request. Updating an import does not change a request that already looked it up.

## Use a built-in skill

Ask Tot or a worker to use shadcn or Hapstack. Tot includes the official shadcn/ui skill from its pinned upstream revision. `builtin:shadcn` is its shared catalog ID. The existing shadcn tools also serve its pinned instructions and the shadcn registry.

Hapstack stays in its existing versioned bundle. When enabled, Tot resolves `hapstack:hap-mode`, `hapstack:ship` and the other bundled skills from the current request's workflow pin. If you tell a worker to “ship and release this,” it uses that pin and the repository’s own release policy. It must establish what “this” refers to, observe the current delivery permissions and report what actually shipped. A skill does not grant new publishing, deployment or installation authority.

## Add a skill from a folder

1. On the **Tot host**, obtain the skill directory from a source you trust. For a Git repository, check out the revision you want and pick the directory containing `SKILL.md`. Review its instructions, bundled code and prerequisites. For a Convex skill, select the specific skill folder that describes the Convex job you want, not the root of the provider plugin.
2. From the Tot checkout, import the whole directory:

   ```sh
   node src/shared-skills-cli.ts install /path/to/convex-expert
   ```

   This is a local operator command. Use the same `TOT_DATA_DIR` as the host if it differs from the default. To see what was activated, run `node src/shared-skills-cli.ts list`.
3. Ask Tot, a persona or a native project worker to use `shared:convex-expert` on a relevant task. Nothing needs to be added to the provider's own configuration. Other clients connected to the same Tot host use its catalog.

Tot copies the full directory to `<Tot data>/skills/versions/<digest>/package/` and updates that skill's active reference. It does not execute an installer or copy provider credentials. Re-importing the original folder restores its exact version. Older imports remain available to requests that pinned them.

Portable Agent Skills folders work across supported Tot providers. Claude-only hooks, provider plugin registrations, MCP connectors and provider-specific permissions do not transfer. Install required integrations separately. A legacy worker outside the Tot host cannot run a host-local path. A pinned package must be available in the environment that executes it.

## Run and check

For an imported script under `scripts/`, the read result includes the command arguments for Tot's checked runner. Run it with the working directory the skill specifies and only if the current request authorizes its effects. The runner verifies the entire pinned package before using Bash, Python or Node to execute the exact declared file. It does not elevate permissions or install dependencies.

The `tot_skills` check action reports changed or missing imported files without running scripts or fixing files. If you want a nightly check, explicitly set up a Tot routine to call it and report any findings by skill and revision. It is off by default. Use repository checks and approved action gates for rules that must be enforced regardless of what an agent remembers. The catalog runner does not replace the provider's shell sandbox and cannot police unrelated shell commands.
