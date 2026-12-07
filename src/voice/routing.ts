import { spokenMainRequest, spokenProjectRequest } from "./project-request.ts";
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
  | { kind: "project_inventory" }
  | { kind: "project_handoff"; name: string }
  | { kind: "share_to_main" }
  | { kind: "main_chat"; lookup: "external" | null }
  | { kind: "voice_agent" };

export type VoiceToolCapabilities = {
  openTasks: boolean;
  runningWork: boolean;
  releaseNotes: boolean;
  projects: boolean;
  searchWeb: boolean;
  shareToMain: boolean;
};

export type RealtimeFunctionTool = {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string"; description: string }>;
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
  /^(?:deploy|ship|publish|install|uninstall|restart|merge|rebase|commit|push|revert|delete|remove|approve|cancel|abort|stop)\b|^(?:check|run|fix|debug|inspect|read|open|edit|update|change|review|verify|check on) (?:the |my |our |this )?(?:[\w'-]+ ){0,2}(?:build|tests?|logs?|pr|pull request|branch|repo|repository|diff|code|files?|browser|tab|simulator|deployment|release)\b|^(?:did the build pass|how did the build go|is the build green|how long did the build take|what(?:'s| is) the status|status|the tests|what about the tests)\b/iu;

const EXPLICIT_EXTERNAL_PROJECT =
  /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )*(?:ask|tell|message|send a message to) .+|what(?:'s| is) the latest in /iu;

function isDirectMainCommand(text: string) {
  const command = normalized(text).replace(COMMAND_PREFACE, "").trim();
  return Boolean(command) && DIRECT_MAIN_COMMAND.test(command);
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
  },
): VoiceRoute {
  const { directCue, context, wallNow, timeZone, capabilities, active, hasObserve } = options;
  const immediate = directCue ?? scopedVoiceAnswer(text, context) ?? clockVoiceAnswer(text, wallNow, timeZone);
  if (immediate) return { kind: "direct_reply", answer: immediate, cue: true };

  if (openTasksQuestion(text)) return { kind: "open_tasks" };

  if (capabilities.runningWork) {
    if (liveWorkQuestion(text)) return { kind: "running_work" };
    const projectName = liveWorkProject(text);
    if (projectName) return { kind: "running_work", projectName };
  }

  if (capabilities.releaseNotes) {
    const version = exactReleaseQuestion(text);
    if (version) return { kind: "release_notes", version };
  }

  const mainIntent = spokenMainRequest(text);
  if (mainIntent === "display") return { kind: "share_to_main" };
  if (mainIntent === "main") return { kind: "main_chat", lookup: null };

  const projectIntent = spokenProjectRequest(text);
  if (projectIntent && capabilities.projects) {
    return projectIntent.kind === "inventory"
      ? { kind: "project_inventory" }
      : { kind: "project_handoff", name: projectIntent.name };
  }

  if (externalLookupQuestion(text)) {
    if (!capabilities.searchWeb || WEATHER_WITHOUT_CITY.test(text.trim())) {
      return { kind: "main_chat", lookup: "external" };
    }
    return { kind: "voice_agent" };
  }

  if (isDirectMainCommand(text) || (!capabilities.projects && EXPLICIT_EXTERNAL_PROJECT.test(text.trim()))) {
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
  if (capabilities.projects) {
    tools.push({
      type: "function",
      name: "list_projects",
      description: "List the projects currently registered on this Tot host.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    });
  }
  if (capabilities.openTasks) {
    tools.push({
      type: "function",
      name: "get_open_tasks",
      description:
        "Fetch the fresh current list of open tasks from the Tot host. Always call this instead of relying on call-start snapshots.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    });
  }
  if (capabilities.runningWork) {
    tools.push({
      type: "function",
      name: "get_running_work",
      description:
        "Check currently running project threads and recent worker runs on the Tot host, optionally filtered to one named project.",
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
  if (capabilities.releaseNotes) {
    tools.push({
      type: "function",
      name: "get_release_notes",
      description: "Read published Tot release notes for an exact SemVer version such as 2.4.0.",
      parameters: {
        type: "object",
        properties: {
          version: {
            type: "string",
            description: "Exact Tot SemVer version, for example 2.4.0.",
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
        "Delegate an explicit user-authorized request directly to one registered project bot by name. Never use for hypotheticals, conversational questions, or unauthorized actions.",
      parameters: {
        type: "object",
        properties: {
          project: {
            type: "string",
            description: "Registered project name or folder name.",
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
      "Escalate the caller's request to Main Tot ONLY when it genuinely needs Main's tools, local repo/file inspection or edits, browser or connected apps, saved Main chat history/memory, saved default weather location, or an action governed by Main approvals. Do not call for ordinary conversation, brainstorming, explanations, or questions answerable with the other voice tools.",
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
