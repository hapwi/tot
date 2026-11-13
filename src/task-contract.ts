import { isAbsolute } from "node:path";
import { isRecord } from "./shared/json.ts";

/** Outcome requirements, not permission to execute them. Stored on each dispatch receipt. */
export interface TaskContract {
  version: 1;
  workId: string;
  projectId: string;
  workspaceRoot: string;
  goal: string;
  scope: string[];
  constraints: string[];
  doneWhen: string[];
  requiredEvidence: { checks: "required" | "not-applicable"; reason?: string; commands?: string[] };
  /** Reads the project and changes no files, so it holds no checkout and needs no worktree. */
  readOnly?: true;
}

const text = { type: "string", minLength: 1, maxLength: 2400 };
const lines = { type: "array", minItems: 1, maxItems: 20, items: text };
export const taskContractSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { const: 1 },
    workId: text,
    projectId: text,
    workspaceRoot: text,
    goal: text,
    scope: { ...lines, maxItems: 64 },
    constraints: lines,
    doneWhen: { ...lines, maxItems: 10 },
    requiredEvidence: {
      type: "object",
      additionalProperties: false,
      properties: {
        checks: { enum: ["required", "not-applicable"] },
        reason: text,
        commands: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: { type: "string", minLength: 1, maxLength: 300 },
        },
      },
      required: ["checks"],
    },
    readOnly: { const: true },
  },
  required: [
    "version",
    "workId",
    "projectId",
    "workspaceRoot",
    "goal",
    "scope",
    "constraints",
    "doneWhen",
    "requiredEvidence",
  ],
};

const bounded = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 2400;
const list = (value: unknown, max: number): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= max && value.every(bounded);

export function checkedTaskContract(
  value: unknown,
  binding: Pick<TaskContract, "workId" | "projectId" | "workspaceRoot">,
): TaskContract {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !bounded(value.workId) ||
    !bounded(value.projectId) ||
    !bounded(value.workspaceRoot) ||
    value.workId !== binding.workId ||
    value.projectId !== binding.projectId ||
    value.workspaceRoot !== binding.workspaceRoot ||
    !isAbsolute(value.workspaceRoot) ||
    !bounded(value.goal) ||
    !list(value.scope, 64) ||
    value.scope.some(
      (file) => file.length > 240 || isAbsolute(file) || file.split("/").includes(".."),
    ) ||
    !list(value.constraints, 20) ||
    !list(value.doneWhen, 10) ||
    !isRecord(value.requiredEvidence) ||
    !["required", "not-applicable"].includes(String(value.requiredEvidence.checks)) ||
    (value.requiredEvidence.reason !== undefined && !bounded(value.requiredEvidence.reason)) ||
    (value.requiredEvidence.commands !== undefined &&
      (!list(value.requiredEvidence.commands, 8) ||
        value.requiredEvidence.commands.some(
          (command) => command.length > 300 || /[\r\n]/.test(command),
        ))) ||
    (value.requiredEvidence.checks === "not-applicable" &&
      value.requiredEvidence.commands !== undefined) ||
    (value.requiredEvidence.checks === "not-applicable" &&
      !bounded(value.requiredEvidence.reason)) ||
    (value.readOnly !== undefined && value.readOnly !== true)
  )
    throw new Error(
      "Provide a version 1 task contract for this exact work/project/root, with goal, relative scope, constraints, doneWhen and required evidence; not-applicable checks need a reason.",
    );
  return {
    version: 1,
    ...binding,
    goal: value.goal.trim(),
    scope: [...value.scope],
    constraints: value.constraints.map((line) => line.trim()),
    doneWhen: value.doneWhen.map((line) => line.trim()),
    requiredEvidence: {
      checks: value.requiredEvidence.checks as TaskContract["requiredEvidence"]["checks"],
      ...(value.requiredEvidence.commands
        ? {
            commands: (value.requiredEvidence.commands as string[]).map((command) =>
              command.trim(),
            ),
          }
        : {}),
      ...(value.requiredEvidence.reason
        ? { reason: String(value.requiredEvidence.reason).trim() }
        : {}),
    },
    ...(value.readOnly === true ? { readOnly: true as const } : {}),
  };
}

export function assertContractScope(contract: TaskContract, files: string[] = ["*"]) {
  if (JSON.stringify([...contract.scope].sort()) !== JSON.stringify([...new Set(files)].sort()))
    throw new Error("The task contract scope must match the reserved writer files.");
}
