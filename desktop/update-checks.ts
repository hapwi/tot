/** Start after the workbench connects; short retries recover temporary startup outages. */
export function backgroundUpdateChecks(check: () => Promise<"done" | "waiting" | "retry">) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let closed = false;
  let retries = 0;
  const schedule = (delay: number) => {
    if (closed) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const result = await check().catch(() => "retry" as const);
      if (result === "waiting") schedule(5000);
      else if (result === "retry" && retries++ < 3) schedule(5000);
      else {
        retries = 0;
        schedule(4 * 60 * 60 * 1000);
      }
    }, delay);
  };
  return {
    ready() {
      if (started || closed) return;
      started = true;
      schedule(15000);
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
