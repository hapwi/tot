export interface ResultPreview {
  id: string;
  displayWorkId: string;
  workId: string;
  environmentId: string;
  projectId: string;
  threadId: string;
  runId: string;
  itemId: string;
  path: string;
  title: string;
  createdAt: string;
  workspaceKey?: string;
}
export type ResultPreviewInput = Pick<
  ResultPreview,
  "workId" | "threadId" | "runId" | "itemId" | "path"
> & { title?: string };
