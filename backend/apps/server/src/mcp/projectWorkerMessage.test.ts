import { describe, expect, it } from "@effect/vitest";
import { projectWorkerMessage } from "./projectWorkerMessage.ts";

const diagnostic = (state: "failed" | "unknown" | "blocked" | "recovered", observation: string) => ({
  state,
  request: "Verify the deployment against the approved project.",
  action: "read_deployment",
  observation,
  evidence: "The exact read returned the recorded observation.",
  recovery: "Checked the retained receipt without retrying the deployment.",
  nextStep: "Reconcile the exact deployment receipt before taking any other action.",
});

describe("project worker diagnostic delivery", () => {
  for (const [state, observation] of [
    ["failed", "read_deployment exited 2: Not a deployment ID."],
    ["unknown", "read_deployment timed out; the provider did not confirm the outcome."],
    ["blocked", "Approval denied for deploy; the operation did not run."],
    ["blocked", "HTTP 403 from the deployment endpoint."],
  ] as const) {
    it(`keeps unresolved evidence actionable even for display-only progress: ${observation}`, () => {
      const result = projectWorkerMessage({ message: "Deployment check", projectUpdate: "progress", projectDiagnostic: diagnostic(state, observation) });
      expect(result.update).toBe("report");
      expect(result.text).toContain(`Observed result: ${observation}`);
      expect(result.text).toContain("Request: Verify the deployment against the approved project.");
      expect(result.text).toContain("Attempted action: read_deployment");
      expect(result.text).toContain("Evidence: The exact read returned the recorded observation.");
      expect(result.text).toContain("Recovery tried: Checked the retained receipt without retrying the deployment.");
      expect(result.text).toContain("Next step: Reconcile the exact deployment receipt before taking any other action.");
    });
  }

  it("preserves explicit progress and action messages without guessing from prose", () => {
    const message = "The status changed.";
    expect(projectWorkerMessage({ message, projectUpdate: "progress" })).toEqual({ text: message, update: "progress" });
    expect(projectWorkerMessage({ message })).toEqual({ text: message, update: "report" });
    expect(projectWorkerMessage({ message, projectUpdate: "coordination" })).toEqual({ text: message, update: "coordination" });
  });

  it("records a verified recovered retry without waking and redacts copied credentials", () => {
    const result = projectWorkerMessage({
      message: "Retried the read. api_key=should-not-leak",
      projectDiagnostic: {
        ...diagnostic("recovered", "The retry returned HTTP 200 and the expected deployment ID."),
        evidence: "https://api.example.test/deployments?token=should-not-leak",
        nextStep: "None. The requested verification passed.",
      },
    });
    expect(result.update).toBe("note");
    expect(result.text).toContain("HTTP 200 and the expected deployment ID.");
    expect(result.text).toContain("Evidence: https://api.example.test/deployments");
    expect(result.text).not.toContain("should-not-leak");
  });
});
