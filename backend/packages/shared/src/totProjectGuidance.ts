/**
 * How Tot writes to the agents it directs: project workers, personas and child agents. Follows
 * Anthropic's and OpenAI's agent-prompting guidance: address the agent directly, give the goal
 * and why, the context it lacks, constraints and what done looks like, and state a change as the
 * current instruction instead of narrating the conversation that produced it.
 */
export const briefingGuidance =
  'Write to the worker like a teammate. Start with the action and where it applies. Include only context the worker needs, such as a repro, file, URL or screenshot. Preserve exact UI copy, references and constraints. Turn vague feedback into something the worker can see or test. Skip generic criteria and choose the smallest useful verification. Leave implementation choices to the worker unless the request specifies how. For a follow-up send just the new instruction, without narrating who said it. Example: “When the email is blank, keep the form open and show ‘Enter your email’ below the field. Check that entering an email clears the message.”';

export const workerUiGuidance =
  "For UI work, start from the user's reference, the existing interface and its components. Choose the primary action and visual hierarchy first. Use one clear title and plain labels. Cut eyebrows, redundant subtitles, decorative badges and nested cards. Keep text that helps users navigate, act or recover. Inspect the changed surface at the relevant sizes when tools and scope permit; report what you actually saw or could not verify. Use your own Tot browser tab for requested visual checks and close it when finished.";
