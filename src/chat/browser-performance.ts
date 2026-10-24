/** Opt-in metadata only: never include arguments, identities, URLs or result bodies. */
export async function browserTiming<T>(
  phase: "verification" | "action" | "wait" | "observation" | "compound",
  run: () => Promise<T>,
): Promise<T> {
  if (process.env.TOT_BROWSER_PERFORMANCE !== "1") return run();
  const start = performance.now();
  let outcome = "error";
  try {
    const result = await run();
    outcome =
      result && typeof result === "object" && "isError" in result && result.isError
        ? "error"
        : "success";
    return result;
  } finally {
    console.info(
      JSON.stringify({
        metric: "tot.browser",
        phase,
        outcome,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
      }),
    );
  }
}
