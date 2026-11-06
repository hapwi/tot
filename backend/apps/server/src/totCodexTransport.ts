import type * as Schema from "effect/Schema";

export const TOT_CODEX_HTTP_PROVIDER = "tot_openai_http";
export const isTotCodexConversation = (threadId: string | null | undefined) =>
  Boolean(process.env.TOT_CHAT_GATEWAY_URL && /^(tot-chat|tot-background):/.test(threadId ?? ""));

// Resume validates the process provider before considering per-thread overrides. Keep this
// default on every launch of Tot's isolated coordinator, never in the user's Codex config.
export const TOT_CODEX_HTTP_LAUNCH_ARGS = `-c 'model_provider="tot_openai_http"' -c 'model_providers.tot_openai_http={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false,supports_standalone_web_search=true}'`;

export function totCodexLaunchArgs(input: {
  isolated: boolean;
  customConfig: boolean;
  launchArgs?: string;
  environment?: NodeJS.ProcessEnv;
}): string | undefined {
  if (!input.isolated || input.customConfig || input.launchArgs?.trim() ||
    input.environment?.T3CODE_CODEX_LAUNCH_ARGS?.trim() || input.environment?.OPENAI_BASE_URL)
    return input.launchArgs;
  return TOT_CODEX_HTTP_LAUNCH_ARGS;
}

/** Keep OpenAI auth, model and endpoint selection; change only its stream transport. */
export function totCodexHttpTransport(configuredProvider: string, customEndpoint = false): {
  modelProvider?: string;
  config: Record<string, Schema.Json>;
} {
  if (!["openai", TOT_CODEX_HTTP_PROVIDER].includes(configuredProvider) || customEndpoint)
    return { config: {} };
  return {
    modelProvider: TOT_CODEX_HTTP_PROVIDER,
    config: {
      model_provider: TOT_CODEX_HTTP_PROVIDER,
      [`model_providers.${TOT_CODEX_HTTP_PROVIDER}`]: {
        name: "OpenAI", wire_api: "responses", requires_openai_auth: true,
        supports_websockets: false, supports_standalone_web_search: true,
      },
    },
  };
}
