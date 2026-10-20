import type { InitializeParams } from "./generated/InitializeParams.ts";
import type { InitializeResponse } from "./generated/InitializeResponse.ts";
import type { GetAccountParams } from "./generated/v2/GetAccountParams.ts";
import type { GetAccountResponse } from "./generated/v2/GetAccountResponse.ts";
import type { LoginAccountParams } from "./generated/v2/LoginAccountParams.ts";
import type { LoginAccountResponse } from "./generated/v2/LoginAccountResponse.ts";
import type { ModelListParams } from "./generated/v2/ModelListParams.ts";
import type { ModelListResponse } from "./generated/v2/ModelListResponse.ts";
import type { ThreadReadParams } from "./generated/v2/ThreadReadParams.ts";
import type { ThreadReadResponse } from "./generated/v2/ThreadReadResponse.ts";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams.ts";
import type { ThreadStartResponse } from "./generated/v2/ThreadStartResponse.ts";
import type { ThreadResumeParams } from "./generated/v2/ThreadResumeParams.ts";
import type { ThreadResumeResponse } from "./generated/v2/ThreadResumeResponse.ts";
import type { TurnStartParams } from "./generated/v2/TurnStartParams.ts";
import type { TurnStartResponse } from "./generated/v2/TurnStartResponse.ts";
import type { TurnSteerParams } from "./generated/v2/TurnSteerParams.ts";
import type { TurnSteerResponse } from "./generated/v2/TurnSteerResponse.ts";
import type { TurnInterruptParams } from "./generated/v2/TurnInterruptParams.ts";
import type { TurnInterruptResponse } from "./generated/v2/TurnInterruptResponse.ts";

export type CodexMethods = {
  initialize: [
    Omit<InitializeParams, "capabilities"> & Partial<Pick<InitializeParams, "capabilities">>,
    InitializeResponse,
  ];
  "account/read": [GetAccountParams, GetAccountResponse];
  "account/login/start": [LoginAccountParams, LoginAccountResponse];
  "model/list": [ModelListParams, ModelListResponse];
  "thread/read": [ThreadReadParams, ThreadReadResponse];
  "thread/start": [ThreadStartParams, ThreadStartResponse];
  "thread/resume": [ThreadResumeParams, ThreadResumeResponse];
  "turn/start": [TurnStartParams, TurnStartResponse];
  "turn/steer": [TurnSteerParams, TurnSteerResponse];
  "turn/interrupt": [TurnInterruptParams, TurnInterruptResponse];
};
export type CodexMethod = keyof CodexMethods;
