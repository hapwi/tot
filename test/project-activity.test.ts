import test from "node:test";
import assert from "node:assert/strict";
import { projectActivityGroups, projectActivityLabel } from "../web/src/lib/chat/project-activity.ts";
import type { Projection } from "../web/src/lib/chat/projection.ts";
type Row = Projection["visibleTurnItems"][number];
const projects = [{ id: "tot", title: "Tot" }, { id: "nicolette", title: "Nicolette" }];
const row = (projectId: string, status = "running") => ({ item: { type: "dynamic_tool", input: { projectId }, status } }) as Row;

test("each identified project receives its own line and honest completion or failure wording", () => {
  const groups = projectActivityGroups([row("tot"), row("nicolette", "completed"), row("tot", "completed")], { projects, agents: [], tasks: [], works: [] });
  assert.equal(groups.length, 2);
  assert.equal(projectActivityLabel(groups[0]!.rows, groups[0]!.project), "Working in Tot");
  assert.equal(projectActivityLabel(groups[1]!.rows, groups[1]!.project), "Worked in Nicolette");
  assert.equal(projectActivityLabel([row("tot", "failed")], projects[0]), "Problem in Tot");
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
