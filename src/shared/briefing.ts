/**
 * How Tot writes to the agents it directs: project workers, personas and child agents. Follows
 * Anthropic's and OpenAI's agent-prompting guidance: address the agent directly, give the goal
 * and why, the context it lacks, constraints and what done looks like, and state a change as the
 * current instruction instead of narrating the conversation that produced it.
 */
export const briefingGuidance =
  'Write to the agent as a direct instruction ("Fix…", "Find out…", "Add…"), never as a report about the conversation: no "The user says/wants/responded…", "User correction:" or "The user interrupted to add…". Give the goal and why it matters, the context the agent lacks (exact files, links, IDs, screenshots; quote the user\'s words only where the wording itself is the requirement), constraints, and what done looks like. A follow-up states only what changed and what to do now, written as if it had been part of the original instruction.';
