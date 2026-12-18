# Hapstack

<img src="assets/hapstack-logo.png" alt="Hapstack stacked H logo" width="112" />

Hapstack is a portable engineering workflow plugin built from Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack), with reusable React diagnostics, project-aware shipping, and PR workflow ideas from Theo Browne's [tstack](https://github.com/t3dotgg/tstack).

Use **hap-mode** as the entry point. It routes a task to the right skill or playbook. **patch to 100** uses the bundled patcher. **ship this** uses the bundled ship. **full send** takes one change all the way to a merged PR while you are away, and **full stop** does the same but leaves the merge to you. Other requests use the adapted pstack workflows and engineering principles.

## Install

With Bun and Git installed, run:

~~~bash
bunx github:hapwi/hapstack
~~~

The launcher checks the current CLI release before running a command. A cached launcher hands off to a newer CLI using its exact Git commit, preserving your arguments and terminal prompts. If the check is unavailable, it reports that and uses the cached CLI. Plugin updates still require confirmation.

If Bun cached an installer from before 0.4.1, refresh that short-command entry once:

~~~bash
bunx "github:hapwi/hapstack#$(git ls-remote https://github.com/hapwi/hapstack.git HEAD | cut -f1)" refresh-cli
~~~

This refreshes only the owned Bun cache entry whose sole dependency is the unqualified Hapstack GitHub source. It does not clear other packages or install plugins. Targeted cache migration requires a platform that reports the current user's file ownership. After the refresh, use `bunx github:hapwi/hapstack` and `bunx github:hapwi/hapstack status` normally. On other platforms, use the commit-pinned command until Bun refreshes its old cache. The current help header shows `Hapstack 0.9.0`.

This installs Hapstack as **one native plugin per provider**, using the Codex and Claude Code plugin managers. Both selected providers need a plugin-capable CLI. It does not copy the bundled skills into your standalone skill folders or replace your personal patcher/ship. Each host owns the plugin cache, namespace, and enabled state. No Hapstack npm publication or MCP server is required.

Use `--agent codex` or `--agent claude-code` to select one provider. `--list` lists bundled skills without installing. `--help` shows options.

The installer shows one aligned row per provider, first its current state and then what changed, with colors and a spinner in supported terminals. It compares actual host versions with the selected source and asks once before updating existing installations. The default answer is No. Use `--yes` to approve updates unattended; redirected input skips updates without that flag. Fresh installations still run when requested. Existing skill links also require confirmation before being refreshed.

~~~bash
bunx github:hapwi/hapstack status
bunx github:hapwi/hapstack uninstall
~~~

Status shows a checking spinner beside the Hapstack header, then each provider's host-reported version and whether it is up to date, out of date, or disabled. Outdated installations offer an interactive **Update now? [y/N]** prompt; declining leaves installations and the private record unchanged and prints the `bunx github:hapwi/hapstack` command for updating later. Use `status --yes` to approve updates unattended. Redirected status output stays read-only without `--yes`; `status --json` is always read-only. GitHub checks resolve the source to an exact commit before reading its version; local sources use their manifest. Offline or unsupported sources show "Update unknown". If the installer itself is older than the source, fetch a fresh installer before updating skill links.

Use `status --json` for machine-readable results and `--verbose` for host logs and diagnostic paths. Colors are disabled for redirected output, `TERM=dumb`, or `NO_COLOR`. Uninstall delegates to the native plugin manager. Settings, backups, and marketplace registrations remain; remove a registration separately only when you no longer want it as an install source.

### Native host commands

The Codex equivalent is:

~~~bash
codex plugin marketplace add hapwi/hapstack
codex plugin add hapstack@hapstack
codex plugin remove hapstack@hapstack
~~~

For Claude Code:

~~~bash
claude plugin marketplace add hapwi/hapstack
claude plugin install hapstack@hapstack
claude plugin uninstall hapstack@hapstack
~~~

The repository includes both catalogs and a Claude compatibility manifest alongside the portable root manifest. A catalog makes Hapstack installable from this repository; it does not place it in a host's universal public directory. ChatGPT desktop clients that support local marketplaces can browse the registered Codex source; availability and permissions depend on that client. The setup skill is declared as OpenAI onboarding, so supported clients can offer it after installation.

### Skill-only clients and project installs

For a client without native plugins, explicitly use tracked skill links:

~~~bash
bunx github:hapwi/hapstack --skills
bunx github:hapwi/hapstack --agent cursor
bunx github:hapwi/hapstack --project
~~~

Global linked installs keep a single bundle under `$XDG_DATA_HOME/hapstack/packages/` or `~/.local/share/hapstack/packages/`. Only discovery links go into each selected provider's skill folder. Project installs keep the bundle and record under `.agents/hapstack/` and use links in that project. `--project` selects this compatibility path rather than changing a global plugin installation. Add that generated directory and provider links to your project's ignore rules if you want the installation to stay local.

Linked installs always use the running installer’s bundle. `--source` for linked installation accepts only the default repository or the running package directory. Run the installer from the intended checkout to use a different bundle. Status compares against the selected update source separately from installed provenance (`installedSource` is `bundled` for new linked installs). It checks expected links, targets, skill files and backup presence without hashing every file. A damaged or incomplete installation returns a nonzero status. Inspect `status --verbose`, then rerun the same install to repair or uninstall to restore. A replaced path or missing backup needs attention before an update.

The private global receipt is `$XDG_STATE_HOME/hapstack/install.json` or `~/.local/state/hapstack/install.json`. It records owned links, bundle hashes, source/version, and original backups. Same-name skills are backed up before replacement, preserving symlinks and relative targets. Older backups made by following links cannot recover the original link text. Uninstall removes only links still pointing to their recorded targets and restores originals. Replaced links and edited bundles are preserved and reported. Do not publish receipts or backups: they can contain private paths or customized skills. `--backup-dir PATH` changes the backup destination. Uninstall does not remove setup preferences or backups. Use the same scope and providers for status/removal; for example, `uninstall --project --agent cursor`.

### Migrate a 0.2 copied installation

First run the new native installer. Then supply the original backup directory printed by the old installer:

~~~bash
bunx github:hapwi/hapstack migrate --legacy-backup /path/to/original-backup
~~~

Migration requires recorded native installs for the selected providers. It archives only standalone directories whose entire contents match the recorded 0.2.0 fingerprints or the current bundled skills, then restores original same-name skills where that backup contains them. Changed or unrelated skills and untracked symlinks remain in place and are reported. The archived copies and original backups remain private. Resolve non-matching skills individually instead of treating their names as proof of ownership. Do not manually delete every skill matching the catalogue.

On Tot, an enabled pinned Hapstack workflow is resolved through `tot_skills`. Check the reported revision before assuming a local plugin update changed the pin. The [Tot runtime mapping](skills/hap-mode/references/runtime.md#tot) covers project workers, PRs, history, browser and device controls.

Start a new agent session after installation or migration. T3 Code uses the selected provider's plugin/skill discovery; this package does not add a T3 MCP server. Native skill names may be plugin-qualified in the picker. Choose Hapstack's `hap-mode`, which routes to its bundled siblings even when you have personal skills with the same names. If a T3/provider version doesn't surface native plugin skills, use the tracked skill-link install after uninstalling that provider's native plugin. Discovery in a running session is not guaranteed.

## Setup

For a native Codex plugin in T3 Code or Codex:

~~~text
$hapstack:setup-hapstack
$hapstack:hap-mode patch to 100
$hapstack:hap-mode ship this
$hapstack:hap-mode patch to 100 then ship
~~~

For linked standalone skills, use `$setup-hapstack` and `$hap-mode` instead. For a native Claude plugin, use `/hapstack:setup-hapstack` and `/hapstack:hap-mode patch to 100`. On other hosts use the supported picker form, which may be plugin-qualified. Exact picker syntax and persistent modes are host features.

Setup detects capabilities, discovers available models, lets you choose a reasoning budget and role/panel models, and selects delegation, tooling, versioning, and optional nightly preferences. It writes user settings outside the package. Project `.agent-workflow/hapstack.md` takes precedence over global `$XDG_CONFIG_HOME/hapstack/config.md` or `~/.config/hapstack/config.md`. Paths resolve for the current operator. See [configuration](skills/setup-hapstack/references/configuration.md).

Without setup, use the current model, delegation on request, existing tooling, and the repository's versioning policy. Setup does not migrate project tools, activate automations, send messages, or change the current chat's model. Model-role choices apply to permitted delegates through supported host APIs. No specific paid model is required.

## Included

- **32 skills.** hap-mode, patcher, and ship are the core. The changelog skill keeps a concise public changelog. It records meaningful product changes, checks what the next release still needs, and proposes cleanup across past releases. The rest cover understanding (how, why, teach, recall), design and review (architect, interrogate, blast-radius), verification (tdd, control-ui, control-cli), writing and cleanup (unslop, deslop, no-comments), and long-running work.
- **24 engineering principles** under [hap-mode/references/principles](skills/hap-mode/references/principles/). hap-mode reads the ones a task needs. They no longer appear as separate skills in your picker.
- **21 playbooks** under hap-mode, including Full send, Babysit, and Opening a PR.
- Agent briefs, the ten-part guide, a plan checker, and a worktree audit helper.

Compared with pstack, Hapstack drops arena, swarm, make-bot-ui, the Benny automation pack, the orchestration and autopilot playbooks, and their TypeScript helpers. Updating a linked install removes the links for those retired skills and restores any original skill they replaced. See [the catalogue](CATALOG.md) and [the guide](docs/guide/README.md). An [interactive catalogue](docs/catalogue.html) is included for browsing locally in a web browser.

## How the mode routes work

`patch`, `patcher`, and React Doctor target-score requests route to patcher. Patcher works locally with the same agent, preserves the existing framework/package manager/linter, and runs its explicitly requested diagnosis, Improve audit, or fix-to-score workflow. Optional tooling and policy setup require their own selection.

`full send` runs the [Full send playbook](skills/hap-mode/playbooks/full-send.md): finish the change, prove it, review it, open the PR, babysit it, and merge it through ship once the merge gate passes. `full stop` stops at merge-ready. Only direct requests for these modes select the workflow. [Existing approval gates and verification limits](skills/hap-mode/references/runtime.md#full-send-and-full-stop) still apply. Proof, the merge gate, and the rules for when to ask come from tstack's `full-send`.

`ship` and `release` route to one shared flow with version and changelog tracking. For authorized shipping, it follows a supplied target version or selects the recommended version from project policy and included changes without a routine question. It reports the rationale, preserves prerelease progression and repository gates, and asks only for unresolved compatibility or conflicting release-policy decisions. It preserves the project's authoritative changelog or establishes `CHANGELOG.md`, accumulates Unreleased changes, and moves only released changes into a dated version entry. Changelogs and release notes follow [the changelog writing guide](skills/changelog/references/writing.md). Use New, Improved, and Fixed for meaningful user-facing changes. Leave out instructions for readers and internal work with no concrete user impact. Editing released entries requires an explicit rewrite request. Optional nightly support defaults off; when enabled, stable promotion uses an exact tested published candidate commit through existing or separately authorized infrastructure. Development pushes and build artifacts remain separate from releases. Ship resolves the actual remote/default branch, follows repository gates, preserves unrelated work, and performs proven-merged cleanup. Shipping is separate from deployment, registry publishing, and messages. The inherited independent-verification shipping recipe is retained for an explicit verification request; ship still owns delivery.

Other tasks use the matching playbook. Named multi-agent skills can run parallel investigations or review when authorized and supported. A combined patch-and-ship task ships only after the patch acceptance criteria succeed; a blocked score is never reported as 100.

## Portability and prerequisites

[The runtime contract](skills/hap-mode/references/runtime.md) maps imported host concepts to actual available APIs and takes precedence over host-specific notation in the retained recipes.

- Ordinary explanations and local work need only the current agent and relevant project tools.
- Patcher's numeric React Doctor score needs React source and a supported package runner; upstream score/network availability can limit verification.
- Shipping needs Git and the correct forge tools/authentication. GitHub workflows use gh. Other hosts use their supported tools.
- Tot and T3 use their advertised delegation, PR and scheduling tools when present. Another host uses its native equivalents. Missing tools are reported, not invented.
- Bun is needed only to run the plan checker's tests. The plan checker itself runs on Node.
- The worktree audit needs Bash, Git, and its documented system utilities. It uses no default private transcript directory. An operator can supply HAPSTACK_TRANSCRIPTS_DIR for the selected workspace.
- Persistent jobs and schedules need separately authorized setup and available scheduler controls.

A public repo or portable manifest does not prove every workflow works on every host. This first version validates package metadata, references, discovery, and selected changed helpers; live multi-provider workflows and publishing to third-party services need their own authorized use and evidence.

## Updates and attribution

This is an independent adaptation, not an official Cursor or pstack release. [UPSTREAM](UPSTREAM) pins the source revision. Upstream changes are incorporated deliberately so they do not overwrite Hapstack's routing, user settings, or portable patcher/ship behavior. Native installation keeps personal skills separate; migration restores originals replaced by the earlier copy installer.

MIT licensed. [LICENSE](LICENSE) retains upstream copyright. [CREDITS.md](CREDITS.md) records the original authorship and adaptation. No private conversation, machine directory, credentials, or user configuration belongs in this repository.

