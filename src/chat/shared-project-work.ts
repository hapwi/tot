// Host MCP adapter. Project state and local execution live in the project-work module.
import type { McpTool } from "../shared/worker-mcp.ts";
export * from "../../foundry/workspace.ts";

export const sharedWorkTool: McpTool = {
  name: "tot_shared_work",
  description:
    "Collaborate in this isolated checkout. The integration owner opens a team, assigns exact files with a short title and a complete contributor brief, reviews handoffs and explicitly integrates them locally. Use discuss with text and optional assignment id to talk to the team. Recent workspaceMessages accompany workspace tool replies as peer input. Use discussion for history and pass its before cursor to read older messages. Contributors report progress, read any assignment and propose versions of their own files. status lists owners, paths, versions and evidence. inspect reads a working file. read with id returns the assignment brief. Add path for the file's base and proposed text. write needs the last observed version (null for a new file). handoff needs evidence. integrate, withdraw and finish need the observed board revision. New Git teams start from the remote default branch pinned at open. With no configured remote, or with source set to working-tree, open imports tracked working files including edits. Reopening an existing workspace keeps its original source. Otherwise open takes live paths, a full sourceCommit with optional exact paths, or a sibling workspace to fork. To retry an empty or withdrawn source-only board, send the corrected inputs with its observed revision. To continue an earlier reviewed request, also supply its exact snapshot. Integrate creates one atomic snapshot. history lists snapshots. tree lists paths at a snapshot. restore with snapshot, evidence and revision appends a recovery snapshot after resolving outstanding work. check with revision and command runs in a disposable snapshot. materialize returns a fresh directory for manual review. export with revision provides a binary Git patch after finish. workspaces lists this request’s boards. import-handoff needs new id, workspace, sourceId, sourceRevision and destination revision. chunk writes up to 192 KiB as base64 in text with byte offset, version and final. remove proposes a deletion. For project run requests inspect commands and use run-command or stop-command with its exact ID in the combined preview. Use preview-status and update-preview with explicit completed ids, revision and previewVersion to assemble a stable dev-server folder. Ask the user to approve the displayed preview before preparation. Use stream and dependsOn on assignments. When asked to publish, plan-publication with the selected ids and revision groups connected work. Review membership and included dependencies. Run check with each group and command, then prepare-publication with that group and the live token. trace-group retrieves assignments, checks, preparations and observed PR or release receipts. publication-status reads the live remote default and local refs. After finish, prepare-publication with its token and board revision stages the patch on a fresh private feature branch at that exact remote tip. No action commits or pushes.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: {
        enum: [
          "open",
          "workspaces",
          "history",
          "restore",
          "tree",
          "materialize",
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
          "export",
          "import-handoff",
          "chunk",
          "remove",
          "status",
          "assign",
          "inspect",
          "read",
          "write",
          "progress",
          "discuss",
          "discussion",
          "handoff",
          "revise",
          "withdraw",
          "integrate",
          "reconcile",
          "finish",
          "close",
        ],
      },
      id: { type: "string", description: "Stable assignment name, unique in this checkout." },
      title: { type: "string", description: "Short assignment label." },
      before: { type: "integer", minimum: 1, description: "Earlier discussion page cursor." },
      brief: {
        type: "string",
        maxLength: 64000,
        description:
          "Required for new assignments. Complete instructions delivered to the contributor, including exact outputs, constraints and acceptance checks.",
      },
      target: {
        type: "object",
        description:
          "Native worker target with providerInstanceId, model and optional options. Choose a supported Codex or Claude Agent instance, or omit to inherit the integration owner’s exact selection.",
      },
      paths: { type: "array", items: { type: "string" } },
      source: { enum: ["working-tree"], description: "Use the registered checkout including local edits when this is the requested source." },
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
      group: { type: "string", description: "Exact publication group ID from plan-publication." },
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
      offset: { type: "integer" },
      final: { type: "boolean" },
      path: { type: "string" },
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
