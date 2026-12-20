import type { Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { projectAuthorized } from "../connections.ts";
import { routingFactText, safeMemoryText } from "../personal-memory.ts";
import {
  addressesTot,
  namesRecipient,
  personaInvocation,
} from "../shared/persona-routing.ts";
import { isRecord } from "../shared/json.ts";

const compact = (value: string, limit: number) =>
  safeMemoryText(value) && !/(?:https?:\/\/|\S+@\S+|\b\d{3,}[- .]\d{3,})/i.test(value)
    ? value.replace(/\s+/g, " ").trim().slice(0, limit)
    : "";

export function routingCapabilities(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 8 ||
    value.some((label) => typeof label !== "string" || !routingFactText(label))
  )
    throw new Error("Use up to eight short, non-sensitive expertise labels.");
  return [...new Set((value as string[]).map((label) => label.trim()))];
}

type RoutingEntry = {
  id: string;
  name: string;
  role: "Project bot" | "Persona";
  description: string;
  projectId?: string;
  selfSource?: true;
  repository?: string;
  folder?: string;
  capabilities: string[];
  knowledge: string[];
  knowledgeSource?: "approved project memory";
  source: "project registration" | "persona settings";
  updatedAt: string;
};

/** Derived on demand. Never retain a routing cache across revocations or read private history. */
export function specialistIndex(
  store: Store,
  recipients: readonly Persona[],
  environmentId: string | undefined,
) {
  const now = new Date().toISOString();
  const visible = environmentId
    ? recipients.filter(
        (recipient) =>
          !recipient.projectId || projectAuthorized(store, recipient.projectId, environmentId),
      )
    : recipients.filter((recipient) => !recipient.projectId);
  const scopes = [...new Set(visible.flatMap(({ projectId }) => (projectId ? [projectId] : [])))];
  const facts = scopes.length
    ? store
        .statement(
          `SELECT scope,value,updated_at FROM (
      SELECT scope,value,updated_at,ROW_NUMBER() OVER(PARTITION BY scope ORDER BY updated_at DESC, key) AS position
      FROM memory_facts
      WHERE key GLOB 'routing.*' AND category='project' AND status='current'
        AND json_extract(source, '$.routing')=1
        AND json_extract(source, '$.kind') IN ('user','correction')
        AND scope IN (SELECT value FROM json_each(?))
    ) WHERE position <= 3 ORDER BY updated_at DESC`,
        )
        .all(JSON.stringify(scopes))
    : [];
  return visible.flatMap((recipient): RoutingEntry[] => {
    const name = compact(recipient.name, 60);
    if (!name) return [];
    const notes = facts.filter(
      (row) => row.scope === recipient.projectId && routingFactText(row.value),
    );
    const capabilities = (recipient.capabilities ?? []).filter(routingFactText).slice(0, 8);
    return [
      {
        id: recipient.id,
        name,
        role: recipient.projectBot ? "Project bot" : "Persona",
        description: compact(recipient.description, 180),
        ...(recipient.projectId ? { projectId: recipient.projectId } : {}),
        ...(recipient.selfSource ? { selfSource: true as const } : {}),
        ...(recipient.projectIdentity?.repository
          ? { repository: recipient.projectIdentity.repository }
          : {}),
        ...(recipient.projectIdentity?.folder ? { folder: recipient.projectIdentity.folder } : {}),
        capabilities,
        knowledge: notes.map((row) => String(row.value)),
        ...(notes.length ? { knowledgeSource: "approved project memory" as const } : {}),
        source: recipient.projectBot ? "project registration" : "persona settings",
        updatedAt: [recipient.updatedAt || now, ...notes.map((row) => String(row.updated_at))]
          .sort()
          .at(-1)!,
      },
    ];
  });
}

export type ProjectNames = {
  id: string;
  name: string;
  selfSource?: true;
  folder?: string;
  repository?: string;
};
const tokens = (value: string): string[] => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** A registered project's identity for exact named-project matching: title, checkout folder and repository. */
export function projectIdentity(project: {
  id: string;
  title?: string;
  workspaceRoot?: unknown;
  repositoryIdentity?: unknown;
}): ProjectNames {
  const identity = project.repositoryIdentity;
  const repository =
    isRecord(identity) && typeof identity.canonicalKey === "string"
      ? identity.canonicalKey
      : undefined;
  const folder =
    typeof project.workspaceRoot === "string"
      ? project.workspaceRoot
          .split(/[\\/]+/)
          .filter(Boolean)
          .at(-1)
      : undefined;
  return {
    id: project.id,
    name: project.title ?? "",
    ...(repository === "github.com/hapwi/tot" ? { selfSource: true as const } : {}),
    ...(folder ? { folder } : {}),
    ...(repository ? { repository } : {}),
  };
}

/** A project's exact names, separators ignored: title, checkout folder, repository and owner/repo. */
function projectNames(project: ProjectNames, explicit = false) {
  const repository = project.repository?.split("/").filter(Boolean) ?? [];
  const names = [project.name, project.folder, repository.at(-1), repository.slice(-2).join(" ")]
    .flatMap((name) => (name ? [tokens(name)] : []))
    // One short word ("app", "web") is too common to identify a project on its own.
    .filter((name) => name.length >= 2 || (name.length === 1 && (explicit || name[0]!.length >= 5)));
  return [...new Map(names.map((name) => [name.join(" "), name])).values()];
}
const windows = (words: string[], size: number) =>
  Array.from({ length: Math.max(0, words.length - size + 1) }, (_, index) =>
    words.slice(index, index + size),
  );
// A link supplies context by default. Only a standalone destination or a direct
// request to work on the linked repository should constrain the project ID.
function routingReferences(text: string) {
  const references = new Set<string>();
  const targets = new Set<string>();
  for (const match of text.matchAll(/(?<![\w.-])(?:https?:\/\/)?(?:api\.github\.com\/repos|github\.com)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?=[/#?\s)"'`]|[.,;:!]*(?:\s|$))/giu)) {
    const repository = `github.com/${match[1]}/${match[2]}`.toLowerCase();
    const before = text.slice(0, match.index).trimEnd();
    const after = text.slice(match.index + match[0].length);
    const standalone = !before && /^\S*\s*$/.test(after);
    const direct = /\b(?:review|inspect|check|fix|edit|update|modify|audit|merge|work on)(?:\s+(?:this|the|that|repo|repository|project|pr|pull request|issue))*[\s:(]*$/i.test(before);
    if ((standalone || direct) && !/^\/releases\/latest\b/i.test(after)) targets.add(repository);
    else references.add(repository);
  }
  for (const target of targets) references.delete(target);
  return { references, urls: [...targets] };
}

/** Resolve each mention independently. A longer alias only shadows the words it covers. */
function namedProjects<T extends ProjectNames>(text: string, projects: readonly T[], links = routingReferences(text)) {
  const { references, urls } = links;
  // Match a forge URL by its full identity. A repository basename alone can name a fork.
  const prose = tokens(text.replace(/https?:\/\/[^\s)]+|(?:api\.github\.com\/repos|github\.com)\/[^\s)]+/gi, " "));
  const spans: { project: T; start: number; end: number }[] = [];
  for (const project of projects) {
    if (project.repository && references.has(project.repository.toLowerCase())) continue;
    for (const name of projectNames(project)) {
      const identity = name.join("");
      for (let start = 0; start < prose.length; start++) {
        if (!identity.startsWith(prose[start]!)) continue;
        let phrase = "";
        for (let end = start; end < prose.length; end++) {
          phrase += prose[end]!;
          if (!identity.startsWith(phrase)) break;
          if (phrase === identity && (identity.length >= 5 || end - start + 1 === name.length))
            spans.push({ project, start, end });
        }
      }
    }
  }
  const ids = new Set<string>();
  let through = -1, from = -1;
  for (const span of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (span.end > through) {
      through = span.end;
      from = span.start;
      ids.add(span.project.id);
    } else if (span.end === through && span.start === from) ids.add(span.project.id);
  }
  // A distinctive trailing part of a longer title can identify the project
  // conversationally ("pickem" for "NFL Pick’em"). Full names take priority.
  const inferred = !ids.size && !urls.length;
  if (inferred) {
    const hints = new Set<string>();
    for (let start = 0; start < prose.length; start++) {
      const cue = /^(?:on|in|for|into|to|fix|check|test|verify|update|review)$/.test(prose[start - 1] ?? "");
      for (let end = start; end < Math.min(start + 3, prose.length); end++) {
        const hint = prose.slice(start, end + 1).join("");
        if (hint.length < 5 || hint.length > 80 || ignored.has(hint)) continue;
        if (cue || prose[end + 1] === "project" || (start === 0 && end === prose.length - 1))
          hints.add(hint);
      }
    }
    // Allow one adjacent transposition in a distinctive name. Exact hints win.
    const transposed = new Set<string>();
    for (const hint of hints) {
      if (hint.length < 6) continue;
      for (let i = 0; i < hint.length - 1; i++)
        transposed.add(hint.slice(0, i) + hint[i + 1]! + hint[i]! + hint.slice(i + 2));
    }
    const possible = new Set<string>();
    for (const project of projects) {
      if (project.repository && references.has(project.repository.toLowerCase())) continue;
      const aliases = projectNames(project);
      const suffixes = aliases.flatMap(alias => alias.map((_, i) => alias.slice(i).join("")));
      if (suffixes.some(name => hints.has(name))) ids.add(project.id);
      else if (suffixes.some(name => transposed.has(name))) possible.add(project.id);
    }
    if (!ids.size) for (const id of possible) ids.add(id);
  }
  const named = projects.filter(project => ids.has(project.id) ||
    (project.repository && urls.includes(project.repository.toLowerCase())));
  return { named, urls, references, inferred, ambiguous: inferred && ids.size > 1, unknown: urls.find(url => !projects.some(project => project.repository?.toLowerCase() === url)) };
}

/** A question names one recipient and confers no implementation authority. */
export function explicitlyAskedProject(request: string, projects: readonly ProjectNames[]) {
  if (!/^\p{L}/u.test(request)) return;
  // A direct question can follow local instructions. Keep the full verified
  // message for context, but require one unambiguous recipient across it.
  const clauses = request.split(/(?<=[.!?;])\s+|(?<=[\p{L}\p{N}]) *\n\s*/u);
  let recipient: string | undefined;
  for (const clause of clauses) {
    if (!/^\p{L}/u.test(clause)) continue;
    const lead = tokens(clause).join(" ")
      .replace(/^(?:also )?(?:(?:can|could|would) (?:you|we) )?(?:please )?(?:also )?/, "");
    if (/\b(?:and|then|also) (?:ask|have|tell|check with|find out from|send to)\b/.test(lead)) return;
    const ask = lead.match(/^(?:ask|check with|find out from) (.+)$/);
    if (!ask) continue;
    const question = ask[1]!.match(/^(.+?) (?:for|about|what|waht|which|how|when|where|why|whether|if|who|to explain|to clarify|to confirm|to describe) .+$/);
    if (!question || recipient) return;
    recipient = assignmentProjectName(question[1]!, projects);
    if (!recipient) return;
  }
  return recipient;
}

export function explicitlyAssignedProject(request: string, projects: readonly ProjectNames[]) {
  if (!/^\p{L}/u.test(request)) return;
  const lead = tokens(request).join(" ").replace(/^(?:(?:can|could) (?:you|we) |would you )?(?:please )?/, "");
  const destination = lead.replace(/^(?:(?:ask|have) |i (?:want|need|would like) |(?:assign|route|send|pass|delegate|hand off) (?:this|it|the task|the work) to |hand (?:this|it) off to )/, "");
  const named = destination.match(/^(.+?) to (?!not |never )\p{L}.+/u)?.[1];
  // "Have <project> update the page" takes the bare verb, even when the
  // object later contains "to" (for example, "change the title to ...").
  const have = lead.startsWith("have ") && destination.match(
    /^(.+?) (?:build|create|design|fix|implement|update|improve|change|edit|add|replace|review|check|handle|do|make|work on) (?!not |never ).+/,
  );
  const project = (have && have[1]) || named || destination.match(/^(.+? project) (?:build|create|design|fix|implement|update) .+/)?.[1];
  if (!project || (lead === destination && !project.endsWith(" project"))) return;
  const recipient = assignmentProjectName(project, projects);
  // Do not forward a combined instruction addressed to another bot as well.
  if (recipient && projects.some((other) => other.id !== recipient &&
      projectNames(other, true).some((name) => {
        const phrase = name.join(" ");
        return [phrase, name.join("")].some((alias) =>
          ["ask", "have"].some((verb) => destination.includes(` ${verb} ${alias} `) ||
            destination.includes(` ${verb} the ${alias} `)));
      }))) return;
  return recipient;
}

export function assignmentProjectName(subject: string, projects: readonly ProjectNames[], allowOneMissingLetter = false) {
  const name = tokens(subject).join(" ").replace(/^the /, "");
  const alias = name.replace(/ (?:project bot|project|bot)$/, "");
  const compact = alias.replaceAll(" ", "");
  const matches = projects.filter((project) => projectNames(project, true).some((words) =>
    words.join(" ") === name || words.join(" ") === alias ||
      (compact.length >= 5 && words.join("") === compact)));
  if (matches.length || !allowOneMissingLetter || !/^[a-z]{8,}$/.test(compact))
    return matches.length === 1 ? matches[0]!.id : undefined;
  const near = projects.filter((project) => projectNames(project, true).some((words) => {
    const value = words.join("");
    if (value.length !== compact.length + 1) return false;
    const index = [...compact].findIndex((character, index) => character !== value[index]);
    return index === -1 || value.slice(index + 1) === compact.slice(index);
  }));
  return near.length === 1 ? near[0]!.id : undefined;
}

export function mentionsAssignmentProject(text: string, project: ProjectNames) {
  const words = tokens(text);
  return projectNames(project, true).some((name) => {
    const compact = name.join("");
    return windows(words, name.length).some((part) => part.join(" ") === name.join(" ")) ||
      (compact.length >= 5 && words.includes(compact));
  });
}

/** "t3 tot checker" against "yogi-tot-checker": same length, one word swapped. */
function nearName(words: string[], project: ProjectNames) {
  for (const name of projectNames(project)) {
    if (name.length < 3) continue;
    const near = windows(words, name.length).find(
      (window) => window.filter((word, index) => word === name[index]).length === name.length - 1,
    );
    if (near) return near.join(" ");
  }
  return undefined;
}
const lookupGuidance = (named: string) =>
  `Resolve "${named}" before any handoff. Call tot_context kind=projects with query set to the name or exact checkout path: named.registered lists exact title, folder or repository matches, and named.localCheckouts lists same-named checkouts beside registered projects on this host with their git origin. If neither answers, use your read-only host tools to locate the named local checkout and verify its folder and git remote origin. A project tool that only covers registered projects is not the limit of your host access. Use only an exact registered match and name its verified repository in the handoff. If the verified checkout is not registered, say so and offer to register it; never register it or pick a similarly named project yourself. If it is still ambiguous, ask one short question naming the candidates. Do the lookup now rather than promising it.`;

/**
 * Exact named-project identity wins over word overlap, and a near name is never the same
 * project. Returns why a handoff to `project` does not fit the request, or null.
 */
export function projectHandoffConflict(
  request: string,
  project: ProjectNames,
  projects: readonly ProjectNames[],
): string | null {
  const plain = request.split(/\n\n<tot-act-as>/, 1)[0]!;
  const words = tokens(plain.replace(/https?:\/\/\S+/gi, " "));
  const { named, urls, ambiguous, inferred, references } = namedProjects(plain, projects);
  if (ambiguous) return `Multiple projects match. No handoff was sent. Ask which project the user means: ${named.map(item => item.name).join(", ")}.`;
  if (named.some(candidate => candidate.id === project.id)) return null;
  const label = [project.name, project.repository].filter(Boolean).join(", ");
  if (project.repository && urls.length && !urls.includes(project.repository.toLowerCase()))
    return `This request references ${urls.join(", ")}, not ${label}. No handoff was sent. ${lookupGuidance(urls[0]!)}`;
  // Suggestions cannot overrule a registered destination chosen in context.
  if (inferred && project.repository && references.has(project.repository.toLowerCase()) && named.length)
    return `This request cites ${label} as a reference. No handoff was sent. Check the intended project against the conversation.`;
  const other = !inferred && named.find(candidate => !candidate.selfSource);
  if (other)
    return `This request names ${other.name}, not ${label}. No handoff was sent. Send it to the exactly named project instead.`;
  const near = nearName(words, project);
  if (near)
    return `This request names "${near}", which is not ${label}. No handoff was sent. ${lookupGuidance(near)}`;
  return null;
}

const ignored = new Set(
  "could would should help with this that about when and the for need please from what can you want into just use make using work update check change review task project persona like".split(
    " ",
  ),
);
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+-]{2,}/gu) ?? []).filter(
      (word) => !ignored.has(word),
    ),
  );
function matches(query: Set<string>, label: string) {
  return [...words(label)].filter((word) => query.has(word)).length;
}

/** Identify requests about the host's own supported controls before matching a repository. */
export function appControlTools(request: string): string | null {
  const text = request.split(/\n\n<tot-act-as>/, 1)[0]!;
  if (/\b(?:not|isn.t|isnt) (?:a change (?:in|to) |about |working (?:in|on) )(?:the )?(?:tot (?:source |code )?project|tot repo|source code)\b/i.test(text))
    return "tot_context for app settings; tot_routine for a saved routine";
  if (/\b(?:tot (?:source|project|repository)|source files?|code change|build (?:a |the )?feature|repo(?:sitory)?|codebase|source code|implementation|implement|unit tests?|regression tests?|pull request|scheduler (?:code|bug)|add support for)\b/i.test(text))
    return null;
  if (/t3-context:\/\/v1\/tot-routine\/|\b(?:my |our |the |this |that |saved |existing |claude |codex )routine\b|\b(?:schedule|pause|resume|delete|edit|update|create|list|show)\b.{0,55}\b(?:routines?|timers?|reminders?)\b/i.test(text))
    return "tot_routine list/history to inspect the saved schedule and policy, tot_usage for provider resets, and tot_routine update for an authorized change";
  if (/\b(?:claude|codex|provider|usage|quota|allowance)\b.{0,65}\b(?:reset|limits?)\b|\b(?:weekly|five.hour|5.hour)\b.{0,55}\breset\b|\b(?:my|our) (?:usage|quota|limits?)\b/i.test(text))
    return "tot_usage for account windows and reset times";
  if (/\b(?:tot.s|my|your|the app.s) (?:settings|theme|appearance|preferences|memory)\b|\bwhat can you do (?:in|within) (?:tot|the app)\b/i.test(text))
    return "the available Tot tools: tot_context for settings, connected apps or memory, tot_ui_theme for appearance, and tot_remember for durable preferences";
  return null;
}

export function routeSpecialists(
  entries: readonly RoutingEntry[],
  request: string,
  selection: { id?: string; projectId?: string } = {},
) {
  // Approved topics are used to score a route. Keep their wording out of model tool history.
  const candidate = ({
    knowledge: _knowledge,
    knowledgeSource: _source,
    folder: _folder,
    ...entry
  }: RoutingEntry) => entry;
  const explicit = (entry: RoutingEntry | undefined) => {
    const projects = entries.filter(item => item.role === "Project bot");
    const mentions = entry?.projectId && !selection.id ? namedProjects(request.slice(0, 4000), projects) : null;
    // Selection is a destination, not permission to forward other projects' instructions.
    const single = mentions && !mentions.unknown && mentions.named.every(project => project.id === entry?.id);
    return {
      status: entry ? ("explicit" as const) : ("fallback" as const),
      recipient: entry ? candidate(entry) : undefined,
      ...(single ? { matchedBy: "project" as const } : {}),
      alternatives: [],
    };
  };
  if (selection.id) return explicit(entries.find((entry) => entry.id === selection.id));
  const plain = request.split(/\n\n<tot-act-as>/, 1)[0]!.slice(0, 4000);
  // A tool title leading a sentence ("Use X …") is also valid persona syntax.
  // Keep referenced projects out of that shortcut and the later topic ranking.
  const links = routingReferences(plain);
  const candidates = entries.filter(entry => !entry.repository || !links.references.has(entry.repository.toLowerCase()));
  const invocation = personaInvocation(plain, candidates);
  const invoked = invocation.type === "invoke" ? candidates.find(entry => entry.id === invocation.id) : undefined;
  if (invoked?.role === "Persona" || invocation.type === "create") return explicit(invoked);
  const hostTools = appControlTools(plain);
  if (selection.projectId) {
    const selected = entries.find(entry => entry.role === "Project bot" && entry.projectId === selection.projectId);
    return explicit(hostTools && selected?.selfSource ? undefined : selected);
  }
  if (invoked) return explicit(invoked);
  const source = candidates.filter(entry => entry.selfSource);
  if (!hostTools && source.length === 1 && /\b(?:hapwi\/tot(?![.\w-])|tot(?:['’]s)? (?:source(?: code)?|repo(?:sitory)?|codebase))\b/i.test(plain) &&
      /\b(?:edit|add|fix|implement|build|develop|change|review|inspect|test|work on)\b/i.test(plain))
    return explicit(source[0]);
  if (
    addressesTot(plain) ||
    candidates.some((entry) => namesRecipient(plain, entry.name))
  )
    return explicit(undefined);
  const projects = candidates.filter(
    (entry) => entry.role === "Project bot" && !entry.selfSource && entry.projectId,
  );
  const { named, unknown, inferred } = namedProjects(plain, projects, links);
  if (unknown) return { ...explicit(undefined), alternatives: named.map(candidate), lookup: lookupGuidance(unknown) };
  if (named.length === 1)
    return { status: "matched" as const, recipient: candidate(named[0]!), alternatives: [],
      // An inferred recipient still needs the coordinator to supply user evidence.
      ...(!inferred ? { matchedBy: "project" as const } : {}) };
  if (inferred && named.length > 1)
    return { ...explicit(undefined), alternatives: named.map(candidate),
      lookup: "Several registered projects fit this shorthand. Use the conversation to resolve the destination or ask which one." };
  const prose = plain.replace(/https?:\/\/\S+/gi, " ");
  const near = projects.flatMap((entry) => {
    const phrase = named.length ? undefined : nearName(tokens(prose), entry);
    return phrase ? [{ entry, phrase }] : [];
  });
  if (named.length > 1 || near.length)
    return {
      status: "fallback" as const,
      recipient: undefined,
      alternatives: (named.length ? named : near.map(({ entry }) => entry)).map(candidate),
      lookup: lookupGuidance(near[0]?.phrase ?? named.map((entry) => entry.name).join(" or ")),
    };
  const terms = words(prose);
  const ranked = candidates
    .filter(entry => !entry.selfSource || !hostTools)
    .map((entry) => ({
      entry,
      score:
        matches(terms, entry.name) * 3 +
        Math.min(matches(terms, entry.description), 3) +
        Math.max(0, ...entry.capabilities.map((label) => matches(terms, label) * 3)) +
        Math.max(0, ...entry.knowledge.map((label) => matches(terms, label) * 3)),
    }))
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
  const first = ranked[0];
  const clear = first && (!ranked[1] || first.score >= ranked[1].score + 3);
  return {
    status: clear ? ("matched" as const) : ("fallback" as const),
    recipient: clear ? candidate(first.entry) : undefined,
    alternatives: (clear ? ranked.slice(1) : ranked).map(({ entry }) => candidate(entry)),
  };
}
