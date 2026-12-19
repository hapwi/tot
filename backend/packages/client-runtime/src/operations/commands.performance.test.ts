import {
  CommandId,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2RpcSchemas,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Crypto from "@t3tools/shared/crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as RpcMessage from "effect/rpc/RpcMessage";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import * as RpcSession from "../rpc/session.ts";
import { v2Projection, v2ThreadId } from "../state/orchestrationV2TestFixtures.ts";
import { startThreadTurn } from "./commands.ts";

const MAX_CURRENT_SEND_RPC_JSON_BYTES = 1_024;

const RPC_TRACE_CONTEXT = {
  traceId: "0".repeat(32),
  spanId: "0".repeat(16),
  sampled: true,
} as const;

const encodeDispatchCommandInput = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2RpcSchemas.dispatchCommand.input),
);
const encodeDispatchCommandOutput = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2RpcSchemas.dispatchCommand.output),
);

function encodedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function encodedRpcRequestBytes(input: {
  readonly requestId: number;
  readonly tag: string;
  readonly payload: unknown;
}): number {
  const request = {
    _tag: "Request",
    id: input.requestId,
    tag: input.tag,
    payload: input.payload,
    ...RPC_TRACE_CONTEXT,
    headers: [],
  } satisfies RpcMessage.RequestEncoded;
  return encodedBytes(request);
}

function encodedRpcSuccessBytes(input: {
  readonly requestId: number;
  readonly value: unknown;
}): number {
  const response = {
    _tag: "Exit",
    requestId: input.requestId,
    exit: { _tag: "Success", value: input.value },
  } satisfies RpcMessage.ResponseExitEncoded;
  return encodedBytes(response);
}

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-perf"),
  label: "Performance fixture",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const layerTestCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => new Uint8Array(size),
    digest: (_algorithm, data) => Effect.succeed(data),
  }),
);

const makeSupervisor = Effect.fn("CommandPerformance.makeSupervisor")(function* (input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly projectionRequests: Array<unknown>;
  readonly commands: OrchestrationV2Command[];
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (requestInput: unknown) =>
      Effect.sync(() => {
        input.projectionRequests.push(requestInput);
        return input.projection;
      }),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession.RpcSession = {
    client,
    initialConfig: Effect.succeed({
      environment: {
        capabilities: {
          repositoryIdentity: true,
          serverResolvedCommandContext: true,
        },
      },
    } as never),
    subscribeServerConfig: (requestInput) => client.subscribeServerConfig(requestInput),
    ready: Effect.void,
    probe: Effect.void,
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
});

describe("routine command transport budget", () => {
  it.effect("dispatches an implicit-auto message without a full projection round trip", () =>
    Effect.gen(function* () {
      const projection = v2Projection;
      const projectionRequests: unknown[] = [];
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({
        projection,
        projectionRequests,
        commands,
      });

      const receipt = yield* startThreadTurn({
        commandId: CommandId.make("perf-send"),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make("message-perf"),
          role: "user",
          text: "continue",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        titleSeed: "continue",
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      const command = commands[0]!;
      if (command.type !== "message.dispatch") {
        throw new Error(`Expected message.dispatch, received ${command.type}`);
      }
      if (!("sequence" in receipt)) {
        throw new Error("Expected a dispatch receipt");
      }
      const currentDispatchRequestRpcJsonBytes = encodedRpcRequestBytes({
        requestId: 1,
        tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
        payload: encodeDispatchCommandInput(command),
      });
      const receiptRpcJsonBytes = encodedRpcSuccessBytes({
        requestId: 1,
        value: encodeDispatchCommandOutput(receipt),
      });
      const currentRpcJsonBytes = currentDispatchRequestRpcJsonBytes + receiptRpcJsonBytes;

      expect(projectionRequests).toEqual([]);
      expect(command).toMatchObject({
        type: "message.dispatch",
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      });
      expect(currentRpcJsonBytes).toBeLessThanOrEqual(MAX_CURRENT_SEND_RPC_JSON_BYTES);
    }).pipe(Effect.provide(layerTestCrypto)),
  );
});
