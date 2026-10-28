// "No project" threads run in a scratch folder: T3's ~/.t3/scratch, or the bundled backend's
// backend-data/scratch. Neither is a repository the user asked Tot to track.
export const isScratchWorkspace = (workspaceRoot: string | null | undefined) =>
  /[\\/](?:\.t3|backend-data)[\\/]scratch[\\/]?$/.test(workspaceRoot ?? "");
