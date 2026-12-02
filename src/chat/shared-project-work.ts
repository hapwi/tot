// Host MCP adapter. Project state and local execution live in the project-work module.
import type { McpTool } from "../shared/worker-mcp.ts";
export * from "../../foundry/workspace.ts";

export const sharedWorkTool: McpTool = {
  name: "tot_shared_work",
  description:
    'For new agent calls, pass format: "compact". Use format: "legacy" if you need the original response. ' +
    "Collaborate in this isolated checkout. The owner opens one managed workspace. Use assign with self:true for work you can do directly without launching a contributor. Assign exact files to another worker only for independent work. To continue saved changes from a withdrawn assignment, assign with its sourceId and include every changed path. The original brief, stream and prerequisites carry forward unless explicitly changed. Review and integrate each handoff locally. Use discuss with text and optional assignment id to talk to the team. In compact mode, start discussion with after: 0 and pass the returned nextAfter for the next page. Omit after on other actions unless you want one page of new peer messages. Legacy replies include recent peer messages. Use before on discussion to page backward. Contributors report progress, read any assignment and propose versions of their own files. status lists owners, paths, versions and evidence. On a managed board, use compact status with sinceRevision to skip an unchanged board. inspect reads a working file. read with id returns the assignment brief. Add path for file metadata and versions. On managed boards, compact inspect and file read return metadata unless you ask for a byte range with offset or length. For file changes, write creates or replaces text (version null creates a file). On managed boards use edit with version, oldText and newText to change a unique passage without resending the file, remove with path and version to delete the file, or chunk to upload binary or large content. handoff needs evidence. integrate, withdraw and finish need the observed board revision. close preserves withdrawn work for retry. When no retry or follow-up is needed, execute the closeout returned by close to retire a disposable workspace. To retire this exact disposable managed workspace, call close with retire=true, its observed revision and snapshot, and closure evidence. A retained result explains what still requires the board. New teams start from files in the registered project, including new local source. The first open after a project reset uses local main. Choose source remote-default only when that base was requested. Reopening an existing workspace keeps its original source. Otherwise open takes live paths, a full sourceCommit with optional exact paths, or a sibling workspace to fork. To retry an empty or withdrawn source-only board, send the corrected inputs with its observed revision. To continue an earlier reviewed request, also supply its exact snapshot. For a correction to a finished but unpublished local review, use continue with its exact revision and snapshot. It preserves the reviewed history and reuses the workspace. Integrate creates one atomic snapshot. history lists snapshots. tree lists paths at a snapshot. restore with snapshot, evidence and revision appends a recovery snapshot after resolving outstanding work. check with revision and command runs in a disposable snapshot. materialize returns a fresh local directory for review. For dependency installs use the stable folder returned by update-preview. Send the exact folder, snapshot and command to the project bot using message-project. Queued means the project bot will report its terminal result asynchronously. export with revision provides a binary Git patch after finish. workspaces lists this request’s boards. import-handoff needs new id, workspace, sourceId, sourceRevision and destination revision. chunk writes up to 192 KiB as base64 in text with byte offset, version and final. remove proposes a deletion. For project run requests inspect commands and use run-command or stop-command with its exact ID in the combined preview. Use preview-status and update-preview with explicit completed ids, revision and previewVersion to assemble a stable dev-server folder. Prepare with the user's approval of the displayed preview. Only the host can independently verify an originating user request to ship without an additional preview review. This applies to finished, passing publication groups only. Preserve explicit review and hold gates. No tool argument can supply that authority. Use stream and dependsOn on assignments. When asked to publish, plan-publication with the selected ids and revision groups connected work. Review membership and included dependencies. Run check with each group and command, then prepare-publication with that group and the live token. trace-group retrieves assignments, checks, preparations and observed PR or release receipts. publication-status reads the live remote default and local refs. If preparation reports a changed base, the existing integration owner calls reconcile-publication with group, snapshot, revision and the new live token. This works in the same managed workspace without shell write access. A release worker already in an exact reviewed fork supplies the original workspace too, then uses the new group in its own workspace. Clean changes carry forward. For conflicts, repeat with path to see the three versions and resolutions to resolve only those paths. For the returned group, run the relevant checks and update-preview with that group alone. The new selection does not inherit checks or approval. Do not retry the old release or ask for filesystem access. After finish, prepare-publication with its token and board revision stages the patch on a fresh private feature branch at that exact remote tip. No action commits or pushes.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: {
        enum: [
          "workflow",
          "open",
          "workspaces",
          "history",
          "restore",
          "tree",
          "materialize",
          "message-project",
          "check",
          "commands",
          "run-command",
          "stop-command",
          "preview-status",
          "update-preview",
          "recover-preview",
          "plan-publication",
          "trace-group",
          "publication-status",
          "prepare-publication",
          "reconcile-publication",
          "export",
          "import-handoff",
          "chunk",
          "remove",
          "status",
          "assign",
          "inspect",
          "read",
          "write",
          "edit",
          "progress",
          "discuss",
          "discussion",
          "handoff",
          "revise",
          "withdraw",
          "integrate",
          "reconcile",
          "finish",
          "continue",
          "close",
        ],
      },
      id: { type: "string", description: "Stable assignment name, unique in this checkout." },
      title: { type: "string", description: "Short assignment label." },
      format: {
        type: "string",
        enum: ["compact", "legacy"],
        description:
          "Pass compact on new agent calls for one JSON text result. Legacy or omitted preserves the original response.",
      },
      before: { type: "integer", minimum: 1, description: "Earlier discussion page cursor." },
      after: {
        type: "integer",
        minimum: 0,
        description:
          "On discussion in either format, pass 0 to start or nextAfter to continue. On other actions, requests one page of new discussion only in compact mode.",
      },
      sinceRevision: {
        type: "integer",
        minimum: 0,
        description: "Last observed revision of this managed board. Compact status skips the full board if unchanged.",
      },
      brief: {
        type: "string",
        maxLength: 64000,
        description:
          "Required for new assignments. Complete instructions delivered to the contributor, including exact outputs, constraints and acceptance checks.",
      },
      self: { type: "boolean", description: "On assign, reserve these paths for the managed workspace owner without launching a contributor." },
      target: {
        type: "object",
        description:
          "Native worker target with providerInstanceId, model and optional options. Choose a contributor driver advertised by this host, or omit to inherit the integration owner’s exact selection.",
      },
      paths: { type: "array", items: { type: "string" } },
      source: { enum: ["working-tree", "remote-default"], description: "Import the current project files, including non-ignored new app files. To expand an untouched partial import, open again with its current revision and omit paths." },
      sourceCommit: {
        type: "string",
        description:
          "For managed open, the full Git commit ID already present in the registered repository. Reads only that commit. Omit paths to import its complete tree. Use the observed revision to reseed an empty or withdrawn source-only workspace.",
      },
      workspace: {
        type: "string",
        description: "Exact sibling workspace from workspaces, for open, read or import-handoff.",
      },
      sourceId: { type: "string" },
      sourceRevision: { type: "integer" },
      snapshot: { type: "string" },
      retire: { type: "boolean", description: "With close, remove this exact managed board and its directory if disposable." },
      whole: { type: "boolean", description: "Preview the whole finished and reviewed workspace." },
      previewVersion: {
        type: "integer",
        description: "Observed preview generation, or zero for a new preview.",
      },
      together: {
        type: "array",
        items: { type: "string" },
        description:
          "Selected assignments to review together for one additional purpose, with evidence explaining why.",
      },
      stream: {
        type: "string",
        description: "Shared review purpose. Independent purposes can be separate PRs.",
      },
      dependsOn: {
        type: "array",
        items: { type: "string" },
        description: "Prerequisite assignment IDs.",
      },
      ids: {
        type: "array",
        items: { type: "string" },
        description: "Integrated assignments selected for publication planning.",
      },
      group: { type: "string", description: "Exact group ID from plan-publication or reconcile-publication." },
      resolutions: {
        type: "object",
        description: "Exact conflicted paths only. Values: take-current, take-reviewed, or an object with replacement text or a unique find and replace in the current file. Use with reconcile-publication.",
        additionalProperties: {
          anyOf: [
            { enum: ["take-current", "take-reviewed"] },
            { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
            { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } }, required: ["find", "replace"], additionalProperties: false },
          ],
        },
      },
      port: {
        type: ["integer", "null"],
        description: "Verified service HTTP port, or null for a background process.",
      },
      command: {
        type: "string",
        description:
          "Command to run in a disposable, network-isolated copy of the selected snapshot.",
      },
      token: {
        type: "string",
        description: "Observed publication-status token for the precise remote and default tip.",
      },
      offset: {
        type: "integer",
        description: "Zero-based byte offset for a file read or a chunk upload. Count bytes before base64 encoding.",
      },
      length: {
        type: "integer",
        minimum: 1,
        maximum: 192 * 1024,
        description: "Byte count for a compact managed file range. Defaults to 16 KiB when only offset is set.",
      },
      final: { type: "boolean" },
      path: { type: "string" },
      oldText: { type: "string", description: "On edit, literal text that occurs exactly once in the observed file." },
      newText: { type: "string", description: "On edit, literal replacement. An empty string removes the matched text." },
      text: { type: "string" },
      git: {
        type: "object",
        description:
          "Observed head, branch and index from status. reconcile acknowledges Git movement on the same branch after review.",
      },
      bases: {
        type: "object",
        description:
          "For a conflicting revise, the observed working hash (or null) for each changed path.",
      },
      version: { type: ["string", "null"] },
      revision: { type: "integer" },
      evidence: { type: "string" },
    },
  },
};

export const projectReviewTool: McpTool = {
  name: "tot_foundry_review",
  description: "Audit saved Foundry work in place with audit. For a whole-project audit, use summary:true for one compact inventory. If nextAudit is returned, call it directly and keep going until nextCursor is null. This is continuation, not a blocker or something the user needs to approve. Supply snapshots from the user when known and releaseTag for an independently verified release comparison. This compares saved bytes against the remote default branch and exact tag without a worker or new workspace. A diverged file is not a confirmed merge conflict. When asked to clean up history, use archive with exact workspace heads from audit. It hides verified finished work and unused workspaces with no changes. It preserves anything active, stopped or not verified on the default branch. Use unarchive to restore an entry. For an explicit request to delete all Foundry work in the project, call discard once with scope: all and no other arguments. The host checks every workspace, including history, and returns what was deleted and kept. When asked to discard the current worker’s Foundry snapshot, pause the worker if requested, then call discard with no scope or snapshot. The host identifies its workspace even after a pause. For an explicit request naming one workspace, audit it and call discard with its exact head. Discard removes the workspace, saved draft records and private preview. It preserves active work, other paused workers, other workspace references, and linked or prepared reviews. It never changes the repository or purges shared immutable snapshots. For publication, use list to find the exact owner, group and snapshot, reconcile if the base moved, then check the returned group in Foundry's isolated runner. For an authorized release use open-pr with the exact checked group, title and body. Tot verifies the user's actual chat instruction and opens the PR from the prepared tree. No Workspace approval or Git worker is needed. Link the returned PR. This tool never merges, tags or releases.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { enum: ["audit", "archive", "unarchive", "discard", "list", "reconcile", "check", "preview", "prepare", "open-pr"] },
      snapshots: { type: "array", maxItems: 12, items: { type: "string" }, description: "Exact saved snapshot IDs. For audit only, omit to read the workspace inventory." },
      scope: { enum: ["all"], description: "Discard only: requires the user's explicit request to delete all saved Foundry work in this project. Do not combine with other fields." },
      summary: { type: "boolean", description: "Audit a larger batch of workspace heads without per-file examples." },
      cursor: { type: "string", description: "nextCursor from the preceding audit page. Do not combine with explicit snapshots." },
      fileOffset: { type: "integer", minimum: 0, description: "nextOffset from the exact audit file result to read the next text page." },
      releaseTag: { type: "string", description: "Optional release tag to verify at the registered remote and compare during audit." },
      title: { type: "string", description: "Pull request title for open-pr." },
      body: { type: "string", description: "Optional pull request description for open-pr." },
      owner: { type: "string" },
      group: { type: "string" },
      snapshot: { type: "string" },
      path: { type: "string", description: "For audit, inspect one changed text file in one exact snapshot. For reconcile, show one conflict." },
      baseCommit: { type: "string", description: "Exact remote commit returned with the conflicts." },
      resolutions: {
        type: "object",
        description: "Only conflicted paths. Use take-current, take-reviewed, {text}, or {find, replace}.",
      },
      command: { type: "string", description: "Relevant check for this exact snapshot, run in the isolated checker." },
    },
  },
};

export const projectPreviewTool: McpTool = {
  name: "tot_project_preview",
  description:
    "Manage this project's combined development preview. List workspaces, their verified commands and service output. Omit owner for the default workspace or pass an exact listed owner. Starting a declared command creates the workspace preview if needed. For a Foundry preview, run its exact dev server, backend or alias command here. Use tot_terminal for ordinary project checkout servers. If a Convex watcher or other command is missing, identify the missing project script or imported literal alias. Services share private loopback. Use open with a verified project dev URL to show the running app in the requesting browser. Stop one named service without stopping its peers.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["commands", "run-command", "stop-command", "open"] },
      url: { type: "string", description: "For open, the verified development URL including the requested route." },
      owner: { type: "string" },
      port: {
        type: ["integer", "null"],
        description: "Verified service HTTP port, or null for a background process.",
      },
      command: { type: "string" },
    },
    required: ["action"],
  },
};
