/**
 * How Tot writes to the agents it directs: project workers, personas and child agents. Follows
 * Anthropic's and OpenAI's agent-prompting guidance: address the agent directly, give the goal
 * and why, the context it lacks, constraints and what done looks like, and state a change as the
 * current instruction instead of narrating the conversation that produced it.
 */
export const briefingGuidance =
  "Lead with the job and its scope. Give the recipient only the context they lack, the allowed actions and limits, and what evidence will show it is done. Include what you already found, such as the files, cause and exact change, so the recipient does not repeat your investigation. Say whether to finish quickly or take the time the job needs, and pass on any real deadline. Keep exact copy, references and verified user quotes only when they carry a requirement or authority. An investigation is read-only unless the user asks for edits. A fix or PR does not authorize merging or release. For an existing owner, send just what changed, what to do next, and any limit needed to understand the change. Keep the same checkout, repository rules, approvals and holds.";

export const outcomeGuidance =
  "Scale effort to stakes and ambiguity. Have the owner verify a small edit. For substantial work, infer the goal, relevant context, observable quality criteria, likely disappointment and how to detect it. Decide routine details. Keep coupled work together, run independent deliverables in parallel when useful and choose one integration owner. Inspect the combined result. Give workers a concise, self-contained assignment with essential constraints. Keep the review plan private. On follow-up send only what changed. Correct gaps within scope. Review never grants approval.";

export const outcomeExamples =
  "Adapt checks to the job. Reproduce bugs and test recurrence. Exercise feature journeys, edge cases and integration. Judge rendered UI hierarchy, polish and responsiveness. Check marketing against audience and conversion. Watch film sequences for real motion, pacing and sound sync. Compare primary sources and rival explanations in research. Measure bottlenecks before and after optimization.";

export const projectActionAuthority =
  "Opening a PR grants no production authority. When the user says to merge an identified PR, verify checks, reviews and holds, then merge that PR without asking again. This includes the base branch’s automatic deployment to its established environment and audience. Verify that scope before merging. Stop for a conflicting limit, changed rollout or mandatory separate sign-off. A separate deployment command requires explicit approval for the target environment and audience. That approval covers routine effects needed by the approved workflow within that scope, such as its usual version record. Other production writes and real transactions require separate approval for the action and target. Preserve explicit prohibitions, stops and approval gates. If a limit conflicts with a required effect, hold only that step and report the conflict.";

export const projectVerificationGuidance =
  "Project verification. Keep explicit user checks, acceptance criteria and required repository gates. For a small, reversible, low-impact edit, inspect the changed diff or surface and stop if that proves the result. Do not add a test or run routine full suites, builds, lint or type checks when they add no evidence. For consequential changes, reproduce a reported regression when practical and exercise the affected behavior through its real entry point or an isolated fixture. Reuse existing coverage first. Add a test only for a realistic, meaningful failure not already covered. Assert observable behavior, not a copy of the implementation or a guarantee already provided by types or schemas. Report what was actually checked and any material gaps.";

/**
 * Names the early stops a worker should avoid, so finishing the outcome is the default and a stop
 * is reserved for something only Tot or the user can resolve.
 */
export const projectSubagentGuidance =
  "Do routine or tightly coupled work yourself. Use subagents when requested (including parallel investigations or ‘zerg it’), or when a specific independent investigation, check or implementation slice materially improves confidence or saves time. Use the fewest needed. This project worker policy replaces Hapstack’s on-request default. Respect stricter user, repository, provider and approval limits. Helpers do their own work without further delegation unless explicitly assigned.";

export const workerCompletionGuidance =
  "Finish the assigned outcome before you hand off. When the assignment starts with Outcome to review, hand off the inspectable result before any approved merge and wait for the lead to continue it. Check the actual deliverable against each lead criterion, fix gaps and leave inspectable evidence with exact paths, commands, links, measurements or timed samples as appropriate. Distinguish what you observed from remaining uncertainty. A plan, a partial sample, a failing check you can fix or a question the checkout can answer is not a stopping point. Stop early only for a real blocker, missing authority, an approval gate or a user stop, and say which one and what you tried.";

export const projectBuildStorageGuidance =
  "For storage-heavy builds or tests, use the project's existing compatible cache and an authorized idle QA device. Coordinate shared caches and devices instead of creating copies for each run. Keep results and release artifacts outside run scratch. After owned processes exit, remove only scratch created exclusively for that run. If ownership or liveness is uncertain, retain it. For storage reports, measure free space on the execution host and report the sizes of known output paths, which are active, and what was retained. Do not clean arbitrary project outputs or installed apps.";

export const matchesUserLines = (request: string, excerpt: string) =>
  `\n${request}\n`.includes(`\n${excerpt}\n`);

export function verifiedUserLines(excerpts: unknown, requests: readonly string[]): string[] {
  if (
    !Array.isArray(excerpts) ||
    excerpts.length > 4 ||
    excerpts.some((excerpt) =>
      typeof excerpt !== "string" ||
      !excerpt.trim() ||
      excerpt.length > 1_000 ||
      !requests.some((request) => matchesUserLines(request, excerpt))
    )
  )
    throw new Error("Quote exact complete lines from the selected user request for worker evidence.");
  return [...new Set(excerpts)];
}

// Native drafts append one JSON line for either a task or a list of tasks.
// Match the wire format only. Ordinary prose, including malformed tags, stays verbatim.
function isTaskMetadata(line: string): boolean {
  const match = /^<tot-task-reference(s?)>([^\r\n<]+)<\/tot-task-reference\1>$/.exec(line);
  if (!match) return false;
  try {
    const parsed: unknown = JSON.parse(match[2]!);
    const tasks = match[1] ? parsed : [parsed];
    return Array.isArray(tasks) && tasks.length > 0 && tasks.length <= 5 &&
      tasks.every(task => typeof task?.taskId === "string" && task.taskId.length > 0);
  } catch {
    return false;
  }
}

function attachmentEvidence(quotes: string[], requests: readonly string[], relayed: boolean) {
  const caption = "Review these attachments.";
  const omit = new Set<string>();
  for (const request of requests) {
    const lines = request.trimEnd().split(/\r?\n/);
    const visible = lines.filter((line, index) => {
      if ((relayed || index === lines.length - 1) && isTaskMetadata(line)) {
        omit.add(line);
        return false;
      }
      return true;
    });
    if (relayed || visible.join("\n").trim() === caption) omit.add(caption);
  }
  if (!omit.size) return quotes;
  // Keep separate excerpts on opposite sides of an omitted line. Never join
  // two distinct instructions or rewrite whitespace inside a genuine quote.
  const kept = quotes.flatMap(quote => {
    const parts = [""];
    for (const line of quote.split(/(?<=\n)/)) {
      if (omit.has(line.trimEnd())) parts.push("");
      else parts[parts.length - 1] += line;
    }
    return parts.length === 1 ? [quote] : parts.map(part => part.replace(/^[\r\n]+|[\r\n]+$/g, "")).filter(part => part.trim());
  });
  return [...new Set(kept)];
}

export function workerUserEvidence(
  excerpts: unknown,
  requests: readonly string[],
  attachmentSource?: "direct" | "redirect",
): string {
  // A standalone line quoted from a CRLF draft excludes its newline separator.
  const sources = attachmentSource ? requests.flatMap(text =>
    text.includes("\r\n") ? [text, text.replaceAll("\r\n", "\n")] : [text]) : requests;
  const quotes = verifiedUserLines(excerpts, sources);
  const verified = attachmentSource
    ? attachmentEvidence(quotes, requests, attachmentSource === "redirect")
    : quotes;
  return verified.length
    ? `User instructions (verbatim)\n${verified.map((excerpt) => JSON.stringify(excerpt)).join("\n")}`
    : "";
}

export const workerUiGuidance =
  "For UI work, understand the user’s goal, references and existing product. Choose a coherent visual direction that fits the task. Judge the rendered result for hierarchy, usability, accessibility, motion and fit at relevant sizes. Refine weak spots before handoff.";

/**
 * The standing delivery policy for project work: work locally, deliver through a PR, merge only
 * with the user's approval, and clean up after a merge without asking.
 */
export const projectDeliveryDefaults =
  "Commit checked changes on the assigned branch. Combined PR inputs stay local. Hand their SHAs and checks to the lead. For GitHub, the integration or standalone owner pushes the checked branch and opens or updates one clear PR. Opening or updating a PR needs no approval. Merging into the default branch needs the user's explicit approval for that merge. Separate release, deployment, installation or restart actions need their own approval. After merge, Tot retires verified managed checkouts and owned branches automatically. Preserve unique work, holds and unverified refs. On a shared repository, follow its contribution guide, PR template, CODEOWNERS and required reviews, and check your real access (for example gh repo view --json viewerPermission) instead of assuming you can push to it or merge. A user instruction or repository rule such as keep it local or don't push wins over these defaults.";

export const localGitHandoffGuidance =
  `For implementation in an assigned Tot Git checkout, inspect git status before editing and again at handoff. Commit only the checked changes you own on the assigned branch. Never include pre-existing staged changes, unrelated edits, secrets or generated files merely to make the tree clean. ${projectDeliveryDefaults} In your final reply, lead with one short, plain paragraph about what changed and any action the user needs to take. Put the checkout, branch, exact commit SHA, PR link and any remaining changes or reason you could not safely commit or open the PR below it.`;

/**
 * When a reply should be prose, a native result card or an inline visual.
 * Shared by every Tot provider surface so desktop and iPhone answers follow one rule.
 */
export const CHAT_PRESENTATION_GUIDE = [
  "Presentation choice. Text first. Check available evidence yourself. Lead with the outcome in plain words. Keep commands, commit and snapshot IDs, and check logs in worker details unless requested or needed to resolve a blocker.",
  "Weather is a card by default. Use a compact native tot-result weather card for sourced current conditions and forecasts, including a quick temperature check. Honor explicit requests for text only or a custom weather visual.",
  "Outside weather, answer simple lookups, confirmations, conversational replies and single facts in prose.",
  "For other answers, use a native result card or an inline html_render visual only when comparison, a pattern, dense data or the user's request makes the answer clearer; an explicit request for a chart, card or visual always gets one.",
  "For a simple requested card, prefer a native result card: use facts for short label/value rows or a one-value table for a repeated metric. Use one clear title. Each row has one label, optional meaningful artwork, and the value only. For picks, use the team nickname and put only the spread in the value; never repeat the team name or add unrequested odds or kickoff details.",
  "For a custom presentation, design an inline visual with html_preview and html_render even if a native layout exists; there is no preset category to pick or register. Use native tot-result layouts when their structured presentation is useful, such as an agenda or a matchup score.",
  "A preview alone is not delivery. Publish the custom visual in the current turn, including on repeats. If publish fails or the tool is unavailable, give a native card when it fits and be clear about what you could not show.",
  "Say each thing once: when a card or visual carries the data, prose adds only the takeaway, caveat or next step, never a restatement.",
  "Cards and visuals are read-only presentation. They grant no actions or approvals; built-in operational controls and receipts stay authoritative.",
].join(" ");

/** The open-ended design contract for inline html_render visuals. */
export const HTML_RENDER_DESIGN_GUIDE = [
  "Design. Choose the arrangement that fits this answer; different answers may look completely different.",
  "Give the page one strong focal point (the value, state or comparison the user asked about) at the largest size and weight, and set supporting details smaller in --muted-foreground.",
  "Keep chrome quiet: for a requested card, use at most one neutral surface, a short title, 12–16px padding and subtle dividers between rows when useful. For charts or diagrams, skip the outer card. No banner titles, decorative badges, nested boxes or repeated summaries.",
  "For compact lists, align artwork and labels at the start and values at the end. Keep rows around 36–44px when content fits; let them grow naturally for longer labels rather than shrinking the text.",
  "Use color for meaning and sparingly: one restrained accent from the theme tokens for the focal element or a real state (--success, --warning, --destructive), never decoration.",
  "Keep text at least 12px in token colors so contrast holds in dark and light.",
  "Reflow down to 320px: use flex-wrap or auto-fit grids, no fixed widths or horizontal scrolling, and check html_preview at width 320 (the chat inset is narrower than the phone screen). Size to content; no viewport-height placeholders.",
  "Use meaningful structure (headings, lists, tables, figure and figcaption) and give charts and glyphs an accessible name or text equivalent.",
  "For example, a weather answer could pair 58°F with a cloud glyph and Cloudy as one focal row, with Phoenix and the high and low small and quiet beneath.",
].join(" ");

export const reviewedCleanupGuidance =
  'An audit alone authorizes inspection only. When the user approves a specific cleanup plan (including “okay do it”), carry out that plan without asking again. Recheck tips, integration, worktree contents and active owners. Use tot_worktree_cleanup auto for eligible workers and assign targeted Git commands in tot_terminal to a worker for other approved clean, integrated worktrees and local branches. Skip changed, dirty, active, held or unique work and report exceptions. Never infer permission to force removal, delete remote branches or reset the primary checkout from that approval.';
