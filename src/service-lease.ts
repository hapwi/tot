/** Only app-supervised processes get a private stdin lease. Legacy services still use /dev/null. */
export function watchServiceLease(stop: () => void) {
  if (process.env.TOT_APP_SERVICE_LEASE !== "1") return;
  process.stdin.once("end", stop);
  process.stdin.resume();
}
