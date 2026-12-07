// Provider-facing names are separate from the persisted protocol and tool activity identities.
const nativeSuffixes = new Set([
  "attachment_discard", "attachment_prepare_upload", "environment_preferences_update", "environment_read",
  "pending_request", "pending_request_list", "pending_request_read", "pending_request_respond",
  "preview_close", "preview_list", "project_clone", "project_create", "project_delete",
  "project_list", "project_read", "project_update", "queue", "queue_cancel", "queue_edit",
  "queue_list", "queue_promote_to_steer", "queue_read", "queue_reorder", "thread_configuration",
  "thread_configure", "thread_fork", "thread_interrupt", "thread_launch", "thread_list",
  "thread_merge_back", "thread_read", "thread_search", "thread_send", "thread_send_attachments",
  "thread_transfer", "thread_transfers", "thread_update", "thread_wait", "workflow_stop",
  "worktree_handoff", "worktree_list", "worktree_status",
]);

export function totToolName(name: string) {
  if (name === "t3_thread_organize") return "tot_native_thread_organize";
  if (name === "worker_t3_thread_organize") return "tot_worker_native_thread_organize";
  if (name.startsWith("worker_t3_")) return "tot_worker_" + name.slice(10);
  if (name.startsWith("t3_")) return "tot_" + name.slice(3);
  return name;
}

export function nativeTotToolName(name: string) {
  if (name === "tot_native_thread_organize") return "t3_thread_organize";
  if (name === "tot_worker_native_thread_organize") return "worker_t3_thread_organize";
  if (name.startsWith("tot_worker_") && nativeSuffixes.has(name.slice(11))) return "worker_t3_" + name.slice(11);
  if (name.startsWith("tot_") && nativeSuffixes.has(name.slice(4))) return "t3_" + name.slice(4);
  return name;
}

export function totToolWording(text: string) {
  return text.replace(/\b(?:worker_)?t3_[a-z0-9_]+\b/gu, totToolName)
    .replace(/\bT3 Code\b/gu, "Tot")
    .replace(/\bT3\b/gu, "the host");
}
