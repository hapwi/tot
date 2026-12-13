import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";

it.effect(
  "native project follow-ups retain atomic delivery, command identity and resume selection",
  () => {
    const projectId = ProjectId.make("project"),
      threadId = ThreadId.make("worker");
    const run = { id: RunId.make("accepted-run"), status: "running" } as OrchestrationV2Run;
    const calls: ThreadManagement.ThreadManagementSendInput[] = [];
    const service = Layer.mock(ThreadManagement.ThreadManagementService)({
      sendToThread: (input) => {
        calls.push(input);
        return Effect.succeed({
          run,
          message: { attachments: [] },
          delivery: input.mode === "queue" ? "queued" : "steered",
        } as unknown as ThreadManagement.ThreadManagementSendResult);
      },
    });
    return Effect.gen(function* () {
      for (const mode of ["auto", "queue", "steer", "restart"] as const) {
        const input = {
          projectId,
          threadId,
          commandId: CommandId.make(`command-${mode}`),
          messageId: MessageId.make(`message-${mode}`),
          text: "Continue the accepted task",
          mode,
          resumeRunId: RunId.make("original-run"),
        };
        const result = yield* ThreadMessageIntake.sendProjectMessage(input);
        assert.deepEqual(calls.at(-1), {
          ...input,
          attachments: [],
          createdBy: "user",
          creationSource: "server",
        });
        assert.deepEqual(result, {
          threadId,
          messageId: input.messageId,
          runId: run.id,
          status: "running",
          delivery: mode === "queue" ? "queued" : "steered",
        });
      }
    }).pipe(Effect.provide(
      Layer.merge(service, ServerConfig.layerTest(process.cwd(), { prefix: "tot-message-intake-" }))
        .pipe(Layer.provideMerge(NodeServices.layer)),
    ));
  },
);
