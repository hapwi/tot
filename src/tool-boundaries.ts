import { isIssueTool } from "./task-issues.ts";
export const isReadTool = (name: string) =>
  name === "read_pull_request_guide" ||
  /(?:_read|_list|_status|_capabilities|_search|_wait)$/.test(name) ||
  /^(?:list_|get_)/.test(name);
const parentTools = new Set([
  "delegate_task",
  "task_status",
  "task_cancel",
  "request_secret",
  "t3_thread_send",
  "t3_project_create",
  "link_pull_request",
  "link_pull_requests",
]);
const projectTools = new Set([
  "t3_thread_launch",
  "t3_thread_send",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
]);

/** Native setup can register folders; project execution retains its contract/lifecycle boundaries. */
export const nativeToolAllowed = (name: string) =>
  !isIssueTool(name) &&
  (isReadTool(name) || parentTools.has(name) || /^(preview_|html_|tot_browser_)/.test(name));
export const projectToolAllowed = (name: string) =>
  !isIssueTool(name) && (isReadTool(name) || projectTools.has(name));
export const toolBoundaryMessage =
  "Use Tot's contract-bound project route, verified cleanup, question or stop controls for that mutation. Raw thread/workspace/schedule mutations are unavailable through this gateway.";
