import type { Model, ModelOption, Provider } from "./api.ts";
import type { ProviderRow } from "../../../src/shared/provider-maintenance.ts";

export type OnboardingChoice = { providerId: string; modelId: string };
export function readyForOnboarding(p: Provider, row?: ProviderRow): boolean {
  return (
    p.canRunChildTask &&
    p.models.length > 0 &&
    (!row || (row.enabled && row.installed && row.auth !== "unauthenticated"))
  );
}
export function recommendedOnboardingChoice(
  providers: readonly Provider[],
): OnboardingChoice | null {
  for (const id of ["gpt-6.1-terra", "gpt-6.1", "gpt-6.1-sol"]) {
    const provider = providers.find(
      (p) => p.driverKind === "codex" && p.models.some((m) => m.id === id),
    );
    if (provider) return { providerId: provider.providerInstanceId, modelId: id };
  }
  return null;
}
export function onboardingReasoning(model?: Model, recommended = false) {
  const option = model?.options?.find(
    (o): o is Extract<ModelOption, { type: "select" }> =>
      o.type === "select" && ["reasoningEffort", "effort", "thinkingLevel"].includes(o.id),
  );
  const choices = option?.options ?? [];
  const value =
    recommended && choices.some((o) => o.id === "high")
      ? "high"
      : (choices.find((o) => o.id === option?.currentValue)?.id ??
        choices.find((o) => o.isDefault)?.id ??
        choices[0]?.id);
  return { option, choices, value };
}
export function providerSetupStatus(row?: ProviderRow): string {
  if (!row) return "Not detected";
  if (!row.installed) return "Not installed";
  if (!row.enabled) return "Disabled in Tot";
  if (row.auth === "unauthenticated") return "Sign in needed";
  return row.auth === "authenticated" ? "Signed in" : "Sign-in not verified";
}
export const providerSignIn: Record<string, { command?: string; docs: string }> = {
  codex: { command: "codex login", docs: "https://developers.openai.com/codex/auth" },
  claudeAgent: {
    command: "claude auth login",
    docs: "https://code.claude.com/docs/en/authentication",
  },
  grok: { command: "grok login", docs: "https://docs.x.ai/build/cli/reference" },
  cursor: { command: "agent login", docs: "https://cursor.com/docs/cli/reference/authentication" },
  opencode: { docs: "https://opencode.ai/docs/providers/" },
  pi: { docs: "https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent" },
  muse: { docs: "https://meta-models.github.io/muse-code-sdk/" },
  antigravity: { docs: "https://antigravity.google/docs/home" },
};
