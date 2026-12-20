import { postsIntoMainChat, readsMainChat, spokenMainRequest, spokenProjectRequest } from "./project-request.ts";
import {
  clockVoiceAnswer,
  externalLookupQuestion,
  openTasksQuestion,
  scopedVoiceAnswer,
  type VoiceSessionContext,
} from "./session-context.ts";
import { normalized } from "./spoken-input.ts";
import { liveWorkProject, liveWorkQuestion } from "./work-status-question.ts";

export type VoiceRoute =
  | { kind: "direct_reply"; answer: string; cue: true }
  | { kind: "open_tasks" }
  | { kind: "running_work"; projectName?: string }
  | { kind: "release_notes"; version: string }
  | { kind: "shipped_update"; projectName?: string }
  | { kind: "project_update"; projectName: string }
  | { kind: "weather"; city?: string }
  | { kind: "project_inventory" }
  | { kind: "project_handoff"; name: string }
  | { kind: "share_to_main" }
  | { kind: "main_chat"; lookup: "external" | null }
  | { kind: "voice_agent" };

export type VoiceToolCapabilities = {
  openTasks: boolean;
  runningWork: boolean;
  releaseNotes: boolean;
  shippedUpdate?: boolean;
  projectUpdate?: boolean;
  weatherLocation?: boolean;
  pullRequestDetail?: boolean;
  projects: boolean;
  searchWeb: boolean;
  shareToMain: boolean;
  memory?: boolean;
  rememberFact?: boolean;
  projectFiles?: boolean;
  pullRequests?: boolean;
  routines?: boolean;
  manageRoutines?: boolean;
  personas?: boolean;
  delegatePersona?: boolean;
  usageLimits?: boolean;
  readMainChat?: boolean;
  postToMain?: boolean;
};

export type RealtimeToolProperty =
  | { type: "string"; description: string; enum?: readonly string[] }
  | { type: "boolean"; description: string }
  | { type: "integer"; description: string; enum?: readonly number[]; minimum?: number; maximum?: number }
  | { type: "array"; description: string; items: { type: "string" | "integer" } };

export type RealtimeFunctionTool = {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, RealtimeToolProperty>;
    required?: string[];
    additionalProperties: false;
  };
};

export function exactReleaseQuestion(text: string): string | null {
  const plain = text.trim().replace(/[’‘]/gu, "'").replace(/[.!?]+$/u, "").replace(
    /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )+/iu, "",
  ).replace(/(?:,? please)$/iu, "");
  const version = "(?:the )?(?:tot )?(?:(?:version|release|update) )?v?(\\d+\\.\\d+\\.\\d+)";
  const match =
    new RegExp(`^(?:what(?:'s| is| was)? (?:new|changed) in|what(?:'s| is) in) ${version}$`, "iu").exec(plain)
    ?? new RegExp(`^what did ${version} change$`, "iu").exec(plain)
    ?? new RegExp(`^(?:tell me|read|give me|what are) (?:the )?(?:published )?release notes (?:for|of) ${version}$`, "iu").exec(plain);
  return match?.slice(1).find(Boolean) ?? null;
}

const WEATHER_WITHOUT_CITY =
  /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )*(?:what(?:'s| is)|check|look up|tell me) (?:the )?(?:current |latest )?(?:weather|forecast)(?: today| tomorrow| right now| outside)?(?:,? please)?[.!?]*$/iu;

const COMMAND_PREFACE =
  /^(?:(?:okay|ok|hey|so|please|tot|wait|and|also|now)[, ]+|(?:can|could|would) you )+/iu;

const DIRECT_MAIN_COMMAND =
  /^(?:deploy|ship|publish|install|uninstall|restart|merge|rebase|commit|push|revert|delete|remove|approve|cancel|abort|stop)\b|^(?:check|run|fix|debug|inspect|read|open|edit|update|change|review|verify|check on) (?:the |my |our |this )?(?:[\w'-]+ ){0,2}(?:build|tests?|logs?|branch|repo|repository|diff|code|browser|tab|simulator|deployment|release)\b|^(?:run|fix|debug|open|edit|update|change|review|verify) (?:the |my |our |this )?(?:[\w'-]+ ){0,2}(?:pr|pull request|files?)\b|^(?:did the build pass|how did the build go|is the build green|how long did the build take|what(?:'s| is) the status|status|the tests|what about the tests)\b/iu;

const DIRECT_READ_PR_COMMAND =
  /^(?:check|inspect|read|check on) (?:the |my |our |this )?(?:[\w'-]+ ){0,2}(?:pr|pull request)s?\b/iu;

const DIRECT_READ_FILE_COMMAND =
  /^(?:check|inspect|read|check on) (?:the |my |our |this )?(?:[\w'-]+ ){0,2}files?\b/iu;

const EXPLICIT_EXTERNAL_PROJECT =
  /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )*(?:ask|tell|message|send a message to) .+|what(?:'s| is) the latest in /iu;

/**
 * Older hosts use Main for project research. Tool-capable calls handle it directly.
 */
export function deeperMainWork(text: string) {
  const question = normalized(text).replace(COMMAND_PREFACE, "").replace(/[.!?]+$/gu, "").trim();
  if (!question) return false;
  if (/^what(?:'s| is| was) the latest (?:thing |news |word |update )?(?:in|on|from|about|for|of) /iu.test(question)) return true;
  if (/^what(?:'s| is| was) going on (?:in|on|with) /iu.test(question)) return true;
  if (/^(?:any |the latest )?(?:updates?|status|progress) (?:on|for|from) /iu.test(question)) return true;
  if (/^(?:give me|tell me|show me|do you have|have you got) (?:an? |any |the )?(?:latest|(?:(?:latest|current) )?(?:updates?|status(?: update)?|progress)) (?:in|on|for|from|about) /iu.test(question)) return true;
  if (/^(?:catch me up on|check in with) /iu.test(question)) return true;
  if (/^(?:ask|tell|message) (?!main\b).+ (?:for|about) (?:the |an |a )?(?:latest |current )?(?:update|status|progress)\b/iu.test(question)) return true;
  if (/^(?:research|look into|dig into|coordinate with|follow up with) /iu.test(question)) return true;
  return false;
}

function isDirectMainCommand(text: string, capabilities: VoiceToolCapabilities) {
  const command = normalized(text).replace(COMMAND_PREFACE, "").trim();
  if (!command) return false;
  if (DIRECT_MAIN_COMMAND.test(command)) return true;
  if (!capabilities.pullRequests && DIRECT_READ_PR_COMMAND.test(command)) return true;
  if (!capabilities.projectFiles && DIRECT_READ_FILE_COMMAND.test(command)) return true;
  return false;
}

/**
 * High-confidence host routing table. Ordinary conversation, reasoning, and follow-ups default to
 * `voice_agent`, where Realtime answers directly or invokes its own supported host tools.
 */
export function routeVoiceTurn(
  text: string,
  options: {
    directCue: string | null;
    context: VoiceSessionContext | null;
    wallNow: () => number;
    timeZone: string;
    capabilities: VoiceToolCapabilities;
    active: boolean;
    hasObserve: boolean;
    hasRecentProject?: boolean;
    followingShippedUpdate?: boolean;
    recognizesReleaseProject?(name: string): boolean;
  },
): VoiceRoute {
  const { directCue, context, wallNow, timeZone, capabilities, active, hasObserve } = options;
  const immediate = directCue ?? scopedVoiceAnswer(text, context) ?? clockVoiceAnswer(text, wallNow, timeZone);
  if (immediate) return { kind: "direct_reply", answer: immediate, cue: true };

  if (capabilities.shippedUpdate) {
    const question = normalized(text).replace(COMMAND_PREFACE, "").replace(/^no[, ]+/u, "").trim();
    const request = question.split(/\bi (?:mean|meant)[, ]+/u).at(-1)!;
    const named =
      /^(?:what(?:'s| is| was) (?:the )?)?latest (?:tot (?:release|update)|update (?:in|on|for|of) tot)$/iu.test(request) ? [request, "Tot"] :
      /^(?:what(?:'s| is| was) (?:the )?)?latest (?:shipped update|(?:(?:shipped|published) )?release)(?: (?:in|on|for|of) (.+))?$/iu.exec(request) ??
      /^what(?:'s| is| was) (?:the )?latest (?:thing (?:that )?)?(?:(?:we |you |was )?shipped|(?:was )?released)(?: (?:in|on|for) (.+))?$/iu.exec(request) ??
      /^what (?:actually )?(?:shipped|was shipped|got shipped|did (?:we|you) (?:last )?ship)(?: last| most recently)?(?: (?:in|on|for|to) (.+?)(?: last)?)?$/iu.exec(request);
    if (named) return { kind: "shipped_update", projectName: named[1] };
    if (options.followingShippedUpdate) {
      const switchProject = /^(?:what about|how about) (?:(?:in|for) )?(.+)$/iu.exec(question)?.[1];
      const project = switchProject ?? question;
      if (options.recognizesReleaseProject?.(project) ?? Boolean(switchProject))
        return { kind: "shipped_update", projectName: project };
    }
  }

  if (openTasksQuestion(text)) return options.hasRecentProject
    ? { kind: "voice_agent" }
    : { kind: "open_tasks" };

  if (capabilities.runningWork) {
    if (liveWorkQuestion(text) && !options.hasRecentProject) return { kind: "running_work" };
    const projectName = liveWorkProject(text);
    if (projectName) return { kind: "running_work", projectName };
  }

  if (capabilities.releaseNotes) {
    const version = exactReleaseQuestion(text);
    if (version) return { kind: "release_notes", version };
    const question = normalized(text).replace(COMMAND_PREFACE, "").trim();
    if (/^(?:what(?:'s| is| was) (?:the )?(?:latest tot (?:release|version|update)|latest (?:release|version|update) (?:of|for) tot)|what(?:'s| is) new in (?:the )?latest tot (?:release|update))$/iu.test(question))
      return { kind: "release_notes", version: "latest" };
  }

  // Explicit Main references are separate from ordinary in-call follow-ups.
  if (capabilities.readMainChat && readsMainChat(text)) return { kind: "voice_agent" };
  if (capabilities.postToMain && postsIntoMainChat(text)) return { kind: "voice_agent" };

  const mainIntent = spokenMainRequest(text);
  if (mainIntent === "display") return { kind: "share_to_main" };
  if (mainIntent === "main") return { kind: "main_chat", lookup: null };

  const projectIntent = spokenProjectRequest(text);
  if (projectIntent && capabilities.projects) {
    return projectIntent.kind === "inventory"
      ? { kind: "project_inventory" }
      : { kind: "project_handoff", name: projectIntent.name };
  }

  if (capabilities.searchWeb && capabilities.weatherLocation) {
    const weather = /^(?:what(?:'s| is)|how(?:'s| is)|check|look up|tell me|give me) (?:the )?(?:current |latest )?(?:weather|forecast)(?: like)?(?: today| tomorrow| right now| outside)?(?: (?:in|for) ([\p{L} ,.'-]{2,80}?))?(?: today| tomorrow| right now)?[.?!]*$/iu
      .exec(text.trim().replace(COMMAND_PREFACE, ""));
    if (weather) return { kind: "weather", city: weather[1]?.trim() };
  }

  if (externalLookupQuestion(text)) {
    if (!capabilities.searchWeb || (WEATHER_WITHOUT_CITY.test(text.trim()) && !capabilities.memory)) {
      return { kind: "main_chat", lookup: "external" };
    }
    return { kind: "voice_agent" };
  }

  if (capabilities.projectUpdate) {
    const question = normalized(text).replace(COMMAND_PREFACE, "");
    const project = /^(?:what(?:'s| is| was) (?:the )?latest(?: update)? (?:in|on|from|for)|(?:give me |tell me )?(?:an? |any )?(?:updates?|status|progress) (?:on|for|from)|catch me up on) (.+)$/iu.exec(question)?.[1];
    if (project && (/ project$/u.test(project) || options.recognizesReleaseProject?.(project)))
      return { kind: "project_update", projectName: project };
  }
  if (deeperMainWork(text)) return capabilities.projectUpdate
    ? { kind: "voice_agent" } : { kind: "main_chat", lookup: null };

  if (isDirectMainCommand(text, capabilities) || (!capabilities.projects && EXPLICIT_EXTERNAL_PROJECT.test(text.trim()))) {
    return { kind: "main_chat", lookup: null };
  }

  // While closing a call without call-only observation, preserve late words via Main's intake.
  if (!active && !hasObserve) return { kind: "main_chat", lookup: null };

  return { kind: "voice_agent" };
}

/** Supported OpenAI Realtime `function` tools bound strictly to live host capabilities. */
export function voiceRealtimeTools(capabilities: VoiceToolCapabilities): RealtimeFunctionTool[] {
  const tools: RealtimeFunctionTool[] = [
    {
      type: "function",
      name: "get_host_time",
      description:
        "Read the Tot host's live clock right now. Use when the caller asks for the current date or time and you need a fresh reading or a specific IANA time zone such as UTC or America/New_York.",
      parameters: {
        type: "object",
        properties: {
          time_zone: {
            type: "string",
            description: "Optional IANA time zone or UTC explicitly named by the caller.",
          },
        },
        additionalProperties: false,
      },
    },
  ];
  if (capabilities.memory) {
    tools.push({
      type: "function",
      name: "recall_memory",
      description:
        "Recall saved Tot personal memory, preferences (such as weather.location or reply.length), decisions, commitments, stored notes, and matching Main chat history. Read-only; scoped to workspace and registered projects.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Optional keyword or exact key such as weather.location, owner.name, or a topic.",
          },
          project: {
            type: "string",
            description: "Optional registered project name to narrow recall to.",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.rememberFact) {
    tools.push({
      type: "function",
      name: "remember_fact",
      description:
        "Save, correct, or forget one durable personal fact, preference (such as weather.location or reply.length), profile detail (such as owner.name), decision, commitment, or project fact that the caller explicitly stated in this turn. Evidence must quote the caller's exact words from this turn. Never save secrets, greetings, or moods.",
      parameters: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description: "Stable lowercase dot/dash key such as owner.name, weather.location, reply.length, or project.stack.",
          },
          category: {
            type: "string",
            enum: ["profile", "preference", "decision", "commitment", "project"],
            description: "Fact category (required unless forget is true).",
          },
          value: {
            type: "string",
            description: "Concise non-secret durable fact value (required unless forget is true).",
          },
          evidence: {
            type: "string",
            description: "Contiguous verbatim quote from the caller's words in this turn authorizing this memory change.",
          },
          project: {
            type: "string",
            description: "Optional registered project name when this fact belongs to a specific project.",
          },
          correction: {
            type: "boolean",
            description: "True when the caller explicitly corrected or changed an existing saved fact.",
          },
          forget: {
            type: "boolean",
            description: "True only when the caller explicitly asked to forget this saved key.",
          },
        },
        required: ["key", "evidence"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.projects) {
    tools.push({
      type: "function",
      name: "list_projects",
      description:
        "List authorized projects registered on this Tot host, with optional search query and pagination.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Optional partial project name, folder, or repository filter.",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Optional zero-based offset for pagination.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "Optional page size (defaults to 50, up to 100).",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.openTasks) {
    tools.push({
      type: "function",
      name: "get_open_tasks",
      description:
        "Fetch fresh open tasks from the Tot host. Pass a named project or one established earlier in the call. Omit only for the call's active project or when asking about the workspace.",
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "Registered project name or folder." } },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.runningWork) {
    tools.push({
      type: "function",
      name: "get_running_work",
      description:
        "Check work running right now. Never use for what's new, shipped, released, merged, or what changed in a completed update.",
      parameters: {
        type: "object",
        properties: {
          project_name: {
            type: "string",
            description: "Optional registered project name to filter status to.",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.projectUpdate) tools.push({
    type: "function",
    name: "get_project_update",
    description: "Read the latest reports and current activity from one registered project lead without starting work. Use for project news and follow-ups. A report is not independent proof of shipment.",
    parameters: { type: "object", properties: { project: { type: "string", description: "Name of the registered project." } }, required: ["project"], additionalProperties: false },
  });
  if (capabilities.shippedUpdate) tools.push({
    type: "function",
    name: "get_shipped_update",
    description: "Read the latest published release and what changed for a named registered project. If no publication can be verified, check the latest merged PR, clearly labeled as merged only. Do not ask for permission to perform either read.",
    parameters: { type: "object", properties: {
      project: { type: "string", description: "Use the project most recently named by the caller. Omit only for an unambiguous follow-up to the last release lookup or the active project." },
    }, additionalProperties: false },
  });
  if (capabilities.pullRequestDetail) tools.push({
    type: "function",
    name: "read_pull_request",
    description: "Read the description of a PR already found by list_pull_requests. Use it immediately when asked what changed. A merge is not a published release.",
    parameters: { type: "object", properties: {
      project: { type: "string", description: "Exact registered project from the matching list result." },
      number: { type: "integer", minimum: 1, description: "PR number from that project's list result." },
    }, required: ["project", "number"], additionalProperties: false },
  });
  if (capabilities.pullRequests) {
    tools.push({
      type: "function",
      name: "list_pull_requests",
      description:
        "Read live pull requests from Tot's registered project repositories. Read-only; never lists unregistered repos or merges PRs.",
      parameters: {
        type: "object",
        properties: {
          project: {
            type: "string",
            description: "Registered project name, folder, or repo. Omit only for the active project or an explicit cross-project request.",
          },
          all_projects: {
            type: "boolean",
            description: "Set true only when the caller asks to check across registered projects.",
          },
          state: {
            type: "string",
            enum: ["open", "merged", "closed", "all"],
            description: "PR state filter. Defaults to open (or merged when merged_since is set).",
          },
          merged_since: {
            type: "string",
            description: "Optional ISO timestamp with offset (for merged PRs since that time).",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "Maximum number of PRs to return (defaults to 8).",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.projectFiles) {
    tools.push({
      type: "function",
      name: "read_project_file",
      description:
        "Read-only inspection of a registered project's local checkout: list a directory or read a text file by relative path. Never edits or deletes files and refuses credential-bearing text.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "read"],
            description: "Whether to list a directory or read a text file.",
          },
          project: {
            type: "string",
            description: "Registered project name (optional if the call already has an active project).",
          },
          path: {
            type: "string",
            description: "Relative path inside the registered project checkout. Omit for root listing.",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Optional character offset to continue reading a long file.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.routines) {
    tools.push({
      type: "function",
      name: "list_routines",
      description:
        "List Tot-owned scheduled and event-driven routines, or inspect recent run history for a routine. Read-only.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Optional exact routine ID to inspect.",
          },
          include_history: {
            type: "boolean",
            description: "True to inspect recent routine runs instead of just definitions.",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.manageRoutines) {
    tools.push({
      type: "function",
      name: "manage_routine",
      description:
        "Pause or resume an existing Tot routine, or create a simple time-based routine (once, fixed_time, or interval) from an explicit caller scheduling instruction. Evidence must quote the caller's exact scheduling words from this turn. Routine deletion and webhook/file-watch routines stay in Main chat.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["create", "pause", "resume"],
            description: "Authorized routine operation.",
          },
          id: {
            type: "string",
            description: "Exact routine ID for pause or resume.",
          },
          title: {
            type: "string",
            description: "Routine title (required for create; may also identify an existing routine for pause/resume if unambiguous).",
          },
          prompt: {
            type: "string",
            description: "Authorized work prompt for create.",
          },
          schedule_type: {
            type: "string",
            enum: ["once", "fixed_time", "interval"],
            description: "Time schedule type for create.",
          },
          run_at: {
            type: "string",
            description: "Future ISO timestamp with UTC offset for schedule_type=once.",
          },
          time_of_day: {
            type: "string",
            description: "HH:MM 24-hour local time for schedule_type=fixed_time.",
          },
          weekdays: {
            type: "array",
            items: { type: "integer" },
            description: "Optional weekday numbers 0 (Sunday) through 6 (Saturday) for fixed_time.",
          },
          every_minutes: {
            type: "integer",
            minimum: 1,
            maximum: 1440,
            description: "Interval in minutes for schedule_type=interval.",
          },
          time_zone: {
            type: "string",
            description: "Optional IANA time zone for create; defaults to the host time zone.",
          },
          persona: {
            type: "string",
            description: "Optional Act As persona /command owner for create (cannot combine with project).",
          },
          project: {
            type: "string",
            description: "Optional registered project name owner for create (cannot combine with persona).",
          },
          evidence: {
            type: "string",
            description: "Contiguous verbatim quote from the caller's scheduling instruction in this turn.",
          },
        },
        required: ["action", "evidence"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.personas) {
    tools.push({
      type: "function",
      name: "list_personas",
      description:
        "List user-created Act As personas on this Tot host, or pass a persona name or /command to read its recent thread status and replies. Read-only.",
      parameters: {
        type: "object",
        properties: {
          persona: {
            type: "string",
            description: "Optional persona name or /command to read recent messages from.",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.usageLimits) {
    tools.push({
      type: "function",
      name: "get_usage_limits",
      description:
        "Read this Tot host's provider account limits, reset windows, and optional recorded token/cost totals. Read-only; missing or stale windows are unknown.",
      parameters: {
        type: "object",
        properties: {
          days: {
            type: "integer",
            enum: [1, 7, 30, 90],
            description: "Optional day window for recorded token/cost usage.",
          },
          providers: {
            type: "array",
            items: { type: "string" },
            description: "Optional provider driver names such as codex, claude, cursor, antigravity.",
          },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.releaseNotes) {
    tools.push({
      type: "function",
      name: "get_release_notes",
      description: "Verify Tot's published Stable release and notes on GitHub. Use for release questions, not for installed versions or project PRs.",
      parameters: {
        type: "object",
        properties: {
          version: {
            type: "string",
            description: "Exact Tot SemVer, for example 2.4.0, or 'latest' for the latest published Stable release.",
          },
        },
        required: ["version"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.searchWeb) {
    tools.push({
      type: "function",
      name: "search_web",
      description:
        "Search the public web for current external facts such as news, documentation, pricing, software releases, or weather for a named city. Read-only; never use for private repos or host actions.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Focused public web search query.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.projects) {
    tools.push({
      type: "function",
      name: "send_to_project",
      description:
        "Delegate an explicit user-authorized request directly to one registered project bot by ID or name. Never use for hypotheticals, conversational questions, or unauthorized actions.",
      parameters: {
        type: "object",
        properties: {
          project: {
            type: "string",
            description: "Registered project ID, project bot ID, project name or folder name.",
          },
          request: {
            type: "string",
            description: "The caller's exact bounded request for that project bot.",
          },
        },
        required: ["project", "request"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.delegatePersona) {
    tools.push({
      type: "function",
      name: "send_to_persona",
      description:
        "Delegate an explicit user-authorized request directly to one saved user-created Act As persona by name or /command. Its reply appears in chat under its name. Use send_to_project for software project bots instead.",
      parameters: {
        type: "object",
        properties: {
          persona: {
            type: "string",
            description: "Saved Act As persona name or /command.",
          },
          request: {
            type: "string",
            description: "The caller's exact bounded request for that persona.",
          },
        },
        required: ["persona", "request"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.readMainChat) {
    tools.push({
      type: "function",
      name: "read_main_chat",
      description:
        "Read the latest messages in the separate Main chat when the caller refers to it, including what the caller typed, pasted or attached there, and what Main chat answered or finished. Read-only.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "How many recent messages to read, 1 to 12. Default 6." },
        },
        additionalProperties: false,
      },
    });
  }
  if (capabilities.postToMain) {
    tools.push({
      type: "function",
      name: "post_to_main_chat",
      description:
        "Post text into Main chat as a note from you, without starting a Main chat turn. Use it for anything better read than heard (lists, links, code, steps, drafts) or when the caller asks you to put something in the chat.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "The exact Markdown text to post." },
        },
        required: ["text"],
        additionalProperties: false,
      },
    });
  }
  if (capabilities.shareToMain) {
    tools.push({
      type: "function",
      name: "share_to_main_chat",
      description:
        "Post the most recent finished call-only answer into Main chat as a passive note without starting a Main chat model turn.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    });
  }
  tools.push({
    type: "function",
    name: "ask_main_tot",
    description:
      "Hand off only when the caller explicitly requests Main or execution needs a capability missing from this call, such as interactive desktop browser tabs, connected third-party apps, shell or code execution outside a named project bot, visuals, persona editing, routine deletion, or an approval. Say nothing in that response. Never use it for ordinary conversation or a question another voice tool can verify.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Brief reason why Main Tot is required.",
        },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  });
  return tools;
}
