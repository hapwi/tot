/** The hosting app notices a queued update on this interval. Checker hands the update to its launcher immediately. */
export const hostControllerPollMs = 1000;

/** This app notices a finished host receipt and starts its own update on this interval. */
export const updatePlanPollMs = 1000;

/** Pause between reconnect attempts while the restarted host is not answering yet. */
export const hostReconnectWaitMs = 500;
