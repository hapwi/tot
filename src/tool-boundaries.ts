import { isIssueTool } from "./task-issues.ts";
export const isReadTool = (name: string) =>
  name === "read_pull_request_guide" ||
  name === "ci_logs" ||
  /(?:_read|_list|_status|_capabilities|_search|_wait)$/.test(name) ||
  /^(?:list_|get_)/.test(name);
export const isPullRequestWatchTool = (name: string) =>
  name === "watch_pull_request" || name === "unwatch_pull_request";
export const isPullRequestWatchRead = (name: unknown) =>
  name === "tot_pr_read" || name === "tot_pull_requests" || name === "list_thread_pull_requests";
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
const nativeDeviceTools = new Set(["device_list", "device_open", "device_screenshot", "device_close"]);

/** Native setup can register folders; project execution retains its contract/lifecycle boundaries. */
export const nativeToolAllowed = (name: string) =>
  !isIssueTool(name) &&
  (isReadTool(name) || isPullRequestWatchTool(name) || parentTools.has(name) || nativeDeviceTools.has(name) || /^(preview_|html_|tot_browser_)/.test(name));
export const projectToolAllowed = (name: string) =>
  !isIssueTool(name) && (isReadTool(name) || projectTools.has(name));
export const toolBoundaryMessage =
  "Use Tot's contract-bound project route, verified cleanup, question or stop controls for that mutation. Raw thread/workspace/schedule mutations are unavailable through this gateway.";

/** Project leads manage assignments and read their evidence. Execution belongs to workers even when the user grants full access. */
export function projectBotExecutionTool(name: string) {
  return name === "t3_project_create" || name === "tot_office" || name === "tot_project_dev_server" ||
    /^(?:app_|tot_browser_|preview_|html_|device_|browser_|git_|workspace_|t3_workspace_|t3_project_file)/.test(name);
}
