import { createHash } from "node:crypto";
import { safeMemoryText } from "../personal-memory.ts";
import { isRecord } from "../shared/json.ts";

export const VOICE_SEARCH_ENDPOINT = "https://api.openai.com/v1/responses";
export const DEFAULT_VOICE_SEARCH_MODEL = "gpt-5-mini";
const SEARCH_TIMEOUT_MS = 15_000;
const MAX_QUERY_CHARS = 400;
const MAX_RESULT_CHARS = 1_200;
const MAX_SOURCES = 3;

const SEARCH_INSTRUCTIONS = [
  "Answer the caller's live web search query in 1 to 3 concise, natural spoken sentences using current verified web search results.",
  "Lead with the answer and include key dates, numbers, locations, or caveats that change the answer.",
  "Never fabricate results, guess unverified current facts, or claim you performed any action beyond reading public web results.",
].join(" ");

export type VoiceSearchSource = { title: string; url: string };
export type VoiceSearchResult =
  | { ok: true; text: string; sources: VoiceSearchSource[] }
  | { ok: false; error: string };

export function voiceSearchModel(env: NodeJS.ProcessEnv = process.env) {
  const configured = env.TOT_OPENAI_VOICE_SEARCH_MODEL?.trim();
  if (!configured) return DEFAULT_VOICE_SEARCH_MODEL;
  if (!/^gpt-(?:5|4\.1|4o)(?:-[\w.-]+)?$/u.test(configured)) return DEFAULT_VOICE_SEARCH_MODEL;
  return configured;
}

function searchFailure(status: number | undefined) {
  if (status === 401 || status === 403 || status === 404)
    return "This OpenAI key can’t run web search right now.";
  if (status === 429) return "Web search is rate-limited right now. Try again in a moment.";
  return "I couldn’t complete that web search right now.";
}

function extractOutput(payload: unknown): { text: string; sources: VoiceSearchSource[] } {
  if (!isRecord(payload)) return { text: "", sources: [] };
  const parts: string[] = [];
  const sources: VoiceSearchSource[] = [];
  const seenUrls = new Set<string>();
  const addSource = (title: unknown, url: unknown) => {
    if (sources.length >= MAX_SOURCES || typeof url !== "string" || !/^https?:\/\/\S+$/iu.test(url)) return;
    if (seenUrls.has(url)) return;
    seenUrls.add(url);
    const cleanTitle = typeof title === "string" ? title.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 120) : "";
    sources.push({ title: cleanTitle || url, url });
  };
  if (Array.isArray(payload.output)) {
    for (const item of payload.output) {
      if (!isRecord(item) || item.type !== "message" || !Array.isArray(item.content)) continue;
      for (const block of item.content) {
        if (!isRecord(block)) continue;
        if (typeof block.text === "string" && block.text.trim()) parts.push(block.text.trim());
        if (Array.isArray(block.annotations)) {
          for (const annotation of block.annotations) {
            if (!isRecord(annotation) || annotation.type !== "url_citation") continue;
            addSource(annotation.title, annotation.url);
          }
        }
      }
    }
  }
  const raw = (typeof payload.output_text === "string" && payload.output_text.trim())
    ? payload.output_text.trim()
    : parts.join(" ").trim();
  const text = raw.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, MAX_RESULT_CHARS);
  return { text, sources };
}

export function openAIVoiceWebSearch(
  readKey: () => string | undefined,
  instanceId: string,
  options: {
    endpoint?: string;
    model?: string;
    timeoutMs?: number;
    fetch?: typeof globalThis.fetch;
  } = {},
) {
  const endpoint = options.endpoint ?? VOICE_SEARCH_ENDPOINT;
  const model = options.model ?? voiceSearchModel();
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const safetyIdentifier = createHash("sha256").update(instanceId).digest("hex");

  return async function searchWeb(rawQuery: string, callerSignal?: AbortSignal): Promise<VoiceSearchResult> {
    const query = rawQuery.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, MAX_QUERY_CHARS);
    if (!query) return { ok: false, error: "Tell me what you want me to search for." };
    if (!safeMemoryText(query))
      return { ok: false, error: "I won’t search the web with text that may contain a credential." };
    const key = readKey()?.trim();
    if (!key) return { ok: false, error: "Web search needs an OpenAI API key on the Tot host." };
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          instructions: SEARCH_INSTRUCTIONS,
          input: query,
          tools: [{ type: "web_search" }],
          tool_choice: "auto",
          store: false,
          safety_identifier: safetyIdentifier,
          ...(model.startsWith("gpt-5") ? { reasoning: { effort: "low" } } : {}),
        }),
        signal,
      });
      if (!response.ok) return { ok: false, error: searchFailure(response.status) };
      const payload = await response.json();
      const { text, sources } = extractOutput(payload);
      if (!text || !safeMemoryText(text))
        return { ok: false, error: "I couldn’t get a verified web search result right now." };
      return { ok: true, text, sources };
    } catch {
      return { ok: false, error: "I couldn’t complete that web search right now." };
    }
  };
}
