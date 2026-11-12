import type { Store } from "./store.ts";

/** How long an unsent internal control may wait before a sweep may retire it. */
export const UNSENT_CONTROL_MS = 60 * 60 * 1000;

/**
 * Internal control rows carry one worker event or unfinished-request check to Tot. A control that
 * was never sent and that no pending wake can still send is only clutter: a later attempt made its
 * own control. Retire it with a reason instead of leaving it queued forever. Sent controls, and any
 * control a live wake still refers to, are left alone.
 */
export function retireUnsentControls(store: Store, now = Date.now()) {
  const cutoff = new Date(now - UNSENT_CONTROL_MS).toISOString();
  const rows = store.db
    .prepare(
      `SELECT work.id FROM work
       WHERE work.status='queued' AND work.run_id IS NULL AND work.updated_at < ?
       AND (work.id GLOB 'control-*' OR work.id GLOB 'request-control-*')
       AND NOT EXISTS (SELECT 1 FROM settings input WHERE input.key='provider-input:' || work.id)
       AND NOT EXISTS (
         SELECT 1 FROM settings control JOIN worker_wakes wake
           ON json_extract(wake.value,'$.event.key')=json_extract(control.value,'$.eventKey')
         WHERE control.key='worker-control:' || work.id
         AND wake.phase IN ('pending','dispatching','uncertain','accepted'))
       LIMIT 200`,
    )
    .all(cutoff)
    .map((row) => String(row.id));
  if (!rows.length) return 0;
  const at = new Date(now).toISOString();
  store.transaction(() => {
    for (const id of rows) {
      const work = store.all("work", "id=?", id)[0];
      if (!work || work.status !== "queued" || work.run_id) continue;
      store.put("work", {
        ...work,
        status: "cancelled",
        result: "Retired: internal coordination that was never sent; a later attempt replaced it.",
        updated_at: at,
      });
    }
  });
  return rows.length;
}
