import test from "node:test";
import assert from "node:assert/strict";
import {
  onboardingReasoning,
  providerSetupStatus,
  readyForOnboarding,
  recommendedOnboardingChoice,
} from "../web/src/lib/onboarding.ts";
import type { Provider } from "../web/src/lib/api.ts";
import type { ProviderRow } from "../src/shared/provider-maintenance.ts";

const provider = {
  providerInstanceId: "my-codex",
  driverKind: "codex",
  canRunChildTask: true,
  models: [
    { id: "gpt-6.1-sol" },
    {
      id: "gpt-6.1-terra",
      options: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "low", label: "Low", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  ],
} satisfies Provider;
test("Tot recommends an advertised GPT-6.1 Terra and explicitly selects supported High reasoning", () => {
  assert.deepEqual(recommendedOnboardingChoice([provider]), {
    providerId: "my-codex",
    modelId: "gpt-6.1-terra",
  });
  assert.equal(onboardingReasoning(provider.models[1], true).value, "high");
  assert.equal(onboardingReasoning(provider.models[1], false).value, "low");
  assert.equal(
    recommendedOnboardingChoice([{ ...provider, models: [{ id: "another-model" }] }]),
    null,
  );
  assert.equal(
    onboardingReasoning(
      {
        id: "gpt-6.1",
        options: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [{ id: "medium", label: "Medium" }],
          },
        ],
      },
      true,
    ).value,
    "medium",
  );
});
test("native provider sign-in facts gate model selection without inventing a successful login", () => {
  const row = { installed: true, enabled: true, auth: "authenticated" } as ProviderRow;
  assert.equal(readyForOnboarding(provider, row), true);
  assert.equal(providerSetupStatus(row), "Signed in");
  assert.equal(readyForOnboarding(provider, { ...row, auth: "unauthenticated" }), false);
  assert.equal(readyForOnboarding(provider, { ...row, installed: false }), false);
  assert.equal(readyForOnboarding(provider, { ...row, enabled: false }), false);
  assert.equal(providerSetupStatus({ ...row, auth: "unknown" }), "Sign-in not verified");
  assert.equal(readyForOnboarding({ ...provider, models: [] }, row), false);
});
