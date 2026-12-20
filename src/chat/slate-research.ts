import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Only slate assignments get a completion check. Status questions and
// ordinary conversation must not start new research.
export function slateRequest(instructions: string, request: string) {
  return /\bNFL\b/i.test(instructions) && /evidence matrix/i.test(instructions) &&
    /\b(run|analy[sz]e|research|finish|complete|do|review|give me|pick)\b[^\n]{0,100}\b(slate|games|picks|research|matchups)\b/i.test(request) &&
    !/\b(stop|cancel|pause|wait|status|progress|don't|do not|did you|have you|are you|only|just check)\b/i.test(request);
}

export function slateGuidance(file: string) {
  return [
    "Follow the saved slate workflow. Finish every available check before issuing or tracking picks. Preserve existing picks and timestamps.",
    `Save the dated evidence matrix in your persona folder at research/${file}. Use a separate '## Away at Home' heading for each game. Under each, include numeric team comparisons, Injuries, Usage, Countercase and source URLs. Check touchdown roles and prior results where required. Treat unpublished inactives separately.`,
    "Report Research coverage: N/M games on its own line and link the evidence. M is the entire eligible slate. Use 0/0 only if no games remain. If genuinely blocked after alternatives, or awaiting permission, end with Research blocked: and the specific reason. No separate unfinished notice is needed.",
  ].join(" ");
}

export function slateOutcome(reply: string, folder: string, file: string) {
  const plain = reply.replace(/[*_]/g, "");
  if (/^Research blocked: *\S.+/im.test(plain)) return "blocked";
  const coverage = /^Research coverage: *(\d+)\/(\d+) games\b/im.exec(plain);
  if (!coverage || coverage[1] !== coverage[2]) return "incomplete";
  const count = Number(coverage[1]);
  if (count === 0) return "completed";
  // The host chooses the path. Never follow a model-provided link or symlink.
  const directory = join(folder, "research");
  const path = join(directory, file);
  try {
    const info = lstatSync(path);
    if (!lstatSync(directory).isDirectory() || !info.isFile() || info.size > 2_000_000) return "incomplete";
    const games = new Set<string>();
    for (const section of readFileSync(path, "utf8").split(/^## +/m).slice(1)) {
      const heading = section.split("\n", 1)[0]!.trim().toLowerCase();
      if (/^.+ (at|@|vs\.?) .+$/.test(heading) &&
          /\d/.test(section) && /https?:\/\//.test(section) && /injur/i.test(section) &&
          /usage/i.test(section) && /countercase/i.test(section)) games.add(heading);
    }
    return games.size === count ? "completed" : "incomplete";
  } catch {
    return "incomplete";
  }
}
