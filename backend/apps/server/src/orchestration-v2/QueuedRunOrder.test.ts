import { describe, expect, it } from "vite-plus/test";

import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

describe("queued run delivery order", () => {
  it("keeps automatic completion delivery ahead of visible queued messages", () => {
    const projection = {
      messages: [
        { id: "message:visible-first" },
        {
          id: "message:automatic",
          delegatedCompletion: {
            generation: 1,
            parentRunId: "run:parent",
            taskIds: ["task:child"],
          },
        },
        { id: "message:visible-second" },
      ],
      runs: [
        {
          id: "run:visible-first",
          threadId: "thread:queue",
          ordinal: 2,
          queuePosition: 1,
          status: "queued",
          userMessageId: "message:visible-first",
        },
        {
          id: "run:automatic",
          threadId: "thread:queue",
          ordinal: 4,
          queuePosition: 3,
          status: "queued",
          userMessageId: "message:automatic",
        },
        {
          id: "run:visible-second",
          threadId: "thread:queue",
          ordinal: 3,
          queuePosition: 2,
          status: "queued",
          userMessageId: "message:visible-second",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:automatic",
      "run:visible-first",
      "run:visible-second",
    ]);
  });

  it("lets waiting project chat inputs run before routine worker updates in FIFO order", () => {
    const threadId = "tot-project-bot:project";
    const tasks = { kind: "delegated_task", taskIds: ["task:worker"] };
    const messages = [
      { id: "report", createdBy: "agent", creationSource: "server",
        notification: { source: tasks, outcome: "updated", projectUpdate: "report" } },
      { id: "user-one", createdBy: "user" },
      { id: "worker-question", createdBy: "agent", creationSource: "server",
        notification: { source: tasks, outcome: "updated" } },
      { id: "coordination", createdBy: "agent", creationSource: "server",
        notification: { source: tasks, outcome: "updated", projectUpdate: "coordination" } },
      { id: "user-two", createdBy: "user" },
      { id: "completion", createdBy: "agent", delegatedCompletion: { generation: 1 } },
    ];
    const runs = messages.map(({ id }, index) => ({
      id: `run:${id}`, threadId, ordinal: index + 1, queuePosition: index + 1,
      status: "queued", userMessageId: id,
    }));
    const order = (id: string) => queuedRunsInDeliveryOrder({
      messages, runs: runs.map((run) => ({ ...run, threadId: id })),
    } as never).map((run) => run.userMessageId);

    expect(order(threadId)).toEqual([
      "completion", "user-one", "worker-question", "user-two", "report", "coordination",
    ]);
    expect(order("thread:worker")).toEqual([
      "completion", "report", "user-one", "worker-question", "coordination", "user-two",
    ]);
  });
});
