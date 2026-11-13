type Failure = { class: string; code?: string | null; message: string };

/** Diagnose from provider evidence, never infer an expired login from a broken stream. */
export function providerRecovery(failure: Failure, retrying: boolean) {
  if (failure.class === "transport_error" || failure.code === "responseStreamDisconnected")
    return {
      title: retrying ? "Reconnecting to the model" : "The model connection stopped",
      detail: retrying
        ? "Your message is saved. Tot is reconnecting to continue this response; you don’t need to send it again."
        : "Your conversation is saved. Check your connection, then ask Tot to continue. If this keeps happening, check the provider connection in Settings.",
    };
  if (
    /\b(401|unauthorized|authentication failed|not authenticated|login required|token expired|expired token)\b/i.test(
      failure.message,
    )
  )
    return {
      title: "Provider sign-in needed",
      detail:
        "Open Settings → Providers and sign in to this provider again, then continue your saved request.",
    };
  if (failure.code === "serverOverloaded")
    return {
      title: "Model at capacity",
      detail: "The provider is busy. Your request is saved; try continuing shortly.",
    };
  return null;
}
