import test from "node:test";
import assert from "node:assert/strict";
import { projectActivityGroups, projectActivityLabel } from "../web/src/lib/chat/project-activity.ts";
import type { Projection } from "../web/src/lib/chat/projection.ts";
type Row = Projection["visibleTurnItems"][number];
const projects = [{ id: "tot", title: "Tot" }, { id: "nicolette", title: "Nicolette" }];
const row = (projectId: string, status = "running") => ({ item: { type: "dynamic_tool", input: { projectId }, status } }) as Row;

test("each identified project receives its own activity line without inferring the project's outcome", () => {
  const groups = projectActivityGroups([row("tot"), row("nicolette", "completed"), row("tot", "completed")], { projects, agents: [], tasks: [], works: [] });
  assert.equal(groups.length, 2);
  assert.equal(projectActivityLabel(groups[0]!.rows, groups[0]!.project), "Working in Tot");
  assert.equal(projectActivityLabel(groups[1]!.rows, groups[1]!.project), "Worked in Nicolette");
  assert.equal(projectActivityLabel([row("tot", "failed")], projects[0]), "Worked in Tot");
});

test("intermediate tool failures do not override continuing or settled activity", () => {
  const command = { item: { type: "command_execution", status: "completed", exitCode: 1, outputIndicatesFailure: true } } as Row;
  const error = { item: { type: "error", status: "failed" } } as Row;
  assert.equal(projectActivityLabel([command, error, row("tot")], projects[0]), "Working in Tot");
  assert.equal(projectActivityLabel([command, error, row("tot", "completed")], projects[0]), "Worked in Tot");
  assert.equal(projectActivityLabel([row("tot", "interrupted")], projects[0]), "Stopped in Tot");
  assert.equal(projectActivityLabel([]), "Activity");
});

test("saved ownership can identify a project; unverified names and unknown explicit IDs cannot", () => {
  const rows = [
    { item: { type: "dynamic_tool", input: { workId: "work" }, status: "completed" } } as Row,
    { item: { type: "dynamic_tool", input: { query: "Nicolette", projectId: "unknown" }, status: "completed" } } as Row,
  ];
  const groups = projectActivityGroups(rows, { projects, agents: [], tasks: [], works: [{ id: "work", project_id: "tot" }] });
  assert.equal(groups[0]?.project?.id, "tot");
  assert.equal(groups[1]?.project, undefined);
});
