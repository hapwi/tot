import test from "node:test";
import assert from "node:assert/strict";
import { briefingGuidance } from "../src/shared/briefing.ts";
import { projectTool } from "../src/chat/tool-routing.ts";
import { coordinatorTools } from "../src/provider/coordinator.ts";
import { actAsTools } from "../src/act-as.ts";

test("every tool Tot uses to brief an agent asks for direct instructions, not narrated conversation", () => {
  assert.match(briefingGuidance, /never as a report about the conversation/);
  assert.match(briefingGuidance, /"The user says\/wants\/responded…"/);
  assert.match(briefingGuidance, /what done looks like/);
  for (const name of ["t3_thread_send", "t3_thread_launch"]) {
    const description = projectTool({ name, description: "", inputSchema: {} } as never).description;
    assert.ok(description?.includes(briefingGuidance), name);
    assert.doesNotMatch(description!, /\$\{briefingGuidance\}/);
  }
  const prepare = coordinatorTools.find((tool) => tool.name === "tot_prepare_brief")!;
  assert.ok(prepare.description?.includes(briefingGuidance));
  const send = (actAsTools[0]!.inputSchema as { properties: { message: { description: string } } })
    .properties.message.description;
  assert.match(send, /passed on as the request itself/);
  assert.match(send, /never wrap it as "The user says\/wants…"/);
});
