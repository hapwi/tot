import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import type { McpTool } from "./shared/worker-mcp.ts";

const text = { type: "string", minLength: 1, maxLength: 256 };
const body = { type: "string", maxLength: 4000 };
const tags = { type: "array", items: text, maxItems: 12 };
const target = { key: text, projectId: text };
const offset = { type: "integer", minimum: 0 };
function tool(
  name: string,
  description: string,
  properties: object,
  required: string[] = [],
): McpTool {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}
export const issueTools = [
  tool(
    "create_issue",
    "File a local issue in Tot Tasks. Filing records an item for later and does not launch work. Use the registered project ID when known.",
    { projectId: text, title: text, body, labels: tags, assignees: tags },
    ["title"],
  ),
  tool(
    "list_issues",
    "Search local Tot issues. Defaults to open issues; use nextOffset for another page.",
    { projectId: text, query: text, state: { enum: ["open", "closed", "all"] }, offset },
  ),
  tool(
    "read_issue",
    "Read a Tot issue and a page of its comments by its canonical Tasks key.",
    { ...target, offset },
    ["key"],
  ),
  tool(
    "comment_on_issue",
    "Add a local comment to a Tot issue. Comments do not send messages to workers or external trackers.",
    { ...target, body },
    ["key", "body"],
  ),
  tool(
    "set_issue_state",
    "Open or close the local issue. This changes its filing status only. Execution, approvals, and shipment evidence have their own controls.",
    { ...target, state: { enum: ["open", "closed"] } },
    ["key", "state"],
  ),
  tool(
    "link_issue",
    "Associate a Tot issue with the current thread or an accepted worker in its project.",
    { ...target, threadId: text },
    ["key"],
  ),
  tool(
    "unlink_issue",
    "Remove the issue association from the selected thread; its work and issue record are retained.",
    { ...target, threadId: text },
    ["key"],
  ),
  tool(
    "list_thread_issues",
    "List the Tot issues associated with this thread or a selected project worker.",
    { threadId: text, projectId: text, offset },
  ),
];
export const isIssueTool = (name: string) => issueTools.some((tool) => tool.name === name);
export const isIssueRead = (name: string) =>
  ["list_issues", "read_issue", "list_thread_issues"].includes(name);
export interface TaskIssue {
  key: string;
  projectId: string;
  title: string;
  body: string;
  labels: string[];
  assignees: string[];
  state: "open" | "closed";
  updatedAt: string;
  commentCount: number;
  lastComment?: string;
  closedAt?: string;
  links: { threadId: string; environmentId: string }[];
}
interface IssueScope {
  sourceId: string;
  environmentId: string;
  threadId: string;
  projectId: string;
  /** Only the coordinator may select another registered project or its accepted worker. */
  coordinator: boolean;
}
const digest = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
const string = (value: unknown, max = 256) => {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error("Invalid issue text or identifier.");
  return value.trim();
};
function names(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) throw new Error("Use at most 12 names.");
  return [...new Set(value.map((item) => string(item, 80)))];
}
function summary(issue: TaskIssue) {
  return {
    key: issue.key,
    title: issue.title,
    projectId: issue.projectId,
    state: issue.state,
    commentCount: issue.commentCount,
    updatedAt: issue.updatedAt,
  };
}
export function taskIssueCommand(
  store: Store,
  scope: IssueScope,
  name: string,
  args: Record<string, unknown>,
) {
  const spec = issueTools.find((tool) => tool.name === name);
  if (!spec) throw new Error("Unknown issue operation.");
  const properties = spec.inputSchema!.properties as Record<string, unknown>;
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)))
    throw new Error("Unsupported local issue argument.");
  const project = args.projectId === undefined ? scope.projectId : string(args.projectId);
  if (
    project !== scope.projectId &&
    (!scope.coordinator ||
      (!store.get("discovery")?.projects?.some((p) => p.id === project) &&
        !store.db.prepare("SELECT 1 FROM work WHERE project_id=? LIMIT 1").get(project)))
  )
    throw new Error("Choose a project registered with Tot.");
  const page = args.offset ?? 0;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0)
    throw new Error("Invalid issue page offset.");
  const now = new Date().toISOString();
  const thread = args.threadId === undefined ? scope.threadId : string(args.threadId);
  function checkThread(projectId?: string) {
    if (thread === scope.threadId) return;
    if (
      !scope.coordinator ||
      !store.db
        .prepare(`SELECT 1 FROM settings, json_each(settings.value) AS worker
      WHERE settings.key GLOB 'workers:*' AND json_extract(worker.value,'$.threadId')=?
      AND json_extract(worker.value,'$.environmentId')=? AND (? IS NULL OR json_extract(worker.value,'$.projectId')=?) LIMIT 1`)
        .get(thread, scope.environmentId, projectId ?? null, projectId ?? null)
    )
      throw new Error("Choose the current thread or an accepted worker in the issue's project.");
  }
  const linkPrefix = "task-issue-link:" + digest(scope.environmentId, thread) + ":";
  const issueKey = (key: string) => "task-issue:" + key;
  if (!scope.coordinator && !isIssueRead(name))
    throw new Error("Ask Tot to update its local task tracker.");
  if (name === "list_issues" || name === "list_thread_issues") {
    const linked = name === "list_thread_issues";
    if (linked) checkThread(args.projectId === undefined ? undefined : project);
    const query = args.query === undefined ? "" : string(args.query).toLowerCase();
    const state = args.state ?? (linked ? "all" : "open");
    if (state !== "all" && state !== "open" && state !== "closed")
      throw new Error("Invalid issue state.");
    const projectFilter = scope.coordinator && args.projectId === undefined ? null : project;
    const rows = store.db
      .prepare(`SELECT i.value, json_extract(t.value,'$.title') AS renamed FROM settings i
      LEFT JOIN settings t ON t.key='task-title:' || json_extract(i.value,'$.key')
      WHERE i.key GLOB 'task-issue:*'
      AND (? IS NULL OR json_extract(i.value,'$.projectId')=?)
      AND (?='all' OR json_extract(i.value,'$.state')=?)
      AND instr(lower(coalesce(json_extract(t.value,'$.title'), json_extract(i.value,'$.title')) || ' ' || json_extract(i.value,'$.body') || ' ' || json_extract(i.value,'$.key')), ?) > 0
      AND (? IS NULL OR EXISTS (SELECT 1 FROM settings l WHERE l.key=? || json_extract(i.value,'$.key')))
      ORDER BY json_extract(i.value,'$.updatedAt') DESC, i.key LIMIT 11 OFFSET ?`)
      .all(
        projectFilter,
        projectFilter,
        state,
        state,
        query,
        linked ? linkPrefix : null,
        linkPrefix,
        page,
      );
    return {
      issues: rows
        .slice(0, 10)
        .map((row) =>
          summary({
            ...JSON.parse(String(row.value)),
            ...(row.renamed ? { title: String(row.renamed) } : {}),
          }),
        ),
      nextOffset: rows.length > 10 ? page + 10 : null,
    };
  }
  function findIssue(key: string) {
    const issue = store.get<TaskIssue>(issueKey(key));
    if (
      !issue ||
      ((!scope.coordinator || args.projectId !== undefined) && issue.projectId !== project)
    )
      throw new Error("No matching local issue in this project.");
    const rename = store.get(`task-title:${key}`);
    return rename?.title ? { ...issue, title: rename.title } : issue;
  }
  if (name === "read_issue") {
    const key = string(args.key);
    const issue = findIssue(key);
    const rows = store.db
      .prepare("SELECT value FROM settings WHERE key GLOB ? ORDER BY key DESC LIMIT 5 OFFSET ?")
      .all("task-issue-comment:" + key + ":*", page);
    return {
      ...issue,
      links: issue.links.slice(0, 20),
      linkCount: issue.links.length,
      states: ["open", "closed"],
      comments: rows.slice(0, 4).map((row) => JSON.parse(String(row.value))),
      nextOffset: rows.length > 4 ? page + 4 : null,
    };
  }
  return store.transaction(() => {
    if (name === "create_issue") {
      const title = string(args.title);
      const description =
        args.body === undefined || args.body === "" ? "" : string(args.body, 4000);
      const labels = names(args.labels),
        assignees = names(args.assignees);
      const key = "issue-" + digest(scope.environmentId, scope.sourceId, project, title);
      const existing = store.get<TaskIssue>(issueKey(key));
      if (existing) {
        if (
          existing.body !== description ||
          JSON.stringify(existing.labels) !== JSON.stringify(labels) ||
          JSON.stringify(existing.assignees) !== JSON.stringify(assignees)
        )
          throw new Error(
            "This request already filed an issue with that title and different details. Read it before continuing.",
          );
        return summary(findIssue(key));
      }
      const issue: TaskIssue = {
        key,
        title,
        body: description,
        labels,
        assignees,
        projectId: project,
        state: "open",
        updatedAt: now,
        commentCount: 0,
        links: [{ threadId: scope.threadId, environmentId: scope.environmentId }],
      };
      store.put("work", {
        id: key,
        project_id: project,
        coordinator_id: "tot",
        request: description || title,
        prompt: "",
        status: "filed",
        created_at: now,
        updated_at: now,
      });
      store.set("task-identity:" + key, {
        id: key,
        title,
        request: description || title,
        createdAt: now,
      });
      store.set(issueKey(key), issue);
      store.set(linkPrefix + key, true);
      return summary(issue);
    }
    const key = string(args.key);
    const issue = findIssue(key);
    if (name === "link_issue" || name === "unlink_issue") {
      checkThread(issue.projectId);
      const wasLinked = !!store.get(linkPrefix + key);
      if (name === "link_issue" && !wasLinked) {
        store.set(linkPrefix + key, true);
        issue.links.push({ threadId: thread, environmentId: scope.environmentId });
      } else if (name === "unlink_issue" && wasLinked) {
        store.delete(linkPrefix + key);
        issue.links = issue.links.filter(
          (link) => link.threadId !== thread || link.environmentId !== scope.environmentId,
        );
      } else return { key, threadId: thread, wasLinked, linked: name === "link_issue" };
      issue.updatedAt = now;
      store.set(issueKey(key), issue);
      return { key, threadId: thread, wasLinked, linked: name === "link_issue" };
    }
    if (name === "comment_on_issue") {
      const comment = string(args.body, 2000);
      const receipt =
        "task-issue-receipt:" + key + ":" + digest(scope.environmentId, scope.sourceId, comment);
      if (store.get(receipt)) return summary(issue);
      issue.commentCount++;
      issue.lastComment = comment.slice(0, 300);
      store.set("task-issue-comment:" + key + ":" + String(issue.commentCount).padStart(12, "0"), {
        body: comment,
        createdAt: now,
        threadId: scope.threadId,
      });
      store.set(receipt, true);
    } else {
      if (args.state !== "open" && args.state !== "closed") throw new Error("Use open or closed.");
      if (issue.state === args.state) return summary(issue);
      issue.state = args.state;
      if (args.state === "closed") issue.closedAt = now;
      else delete issue.closedAt;
    }
    issue.updatedAt = now;
    store.set(issueKey(key), issue);
    return summary(issue);
  });
}
