import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { GitCommandError } from "@t3tools/contracts";

const Owner = Schema.Struct({
  projectId: Schema.String,
  threadId: Schema.String,
  branch: Schema.String,
  unpublishedOrigin: Schema.NullOr(Schema.String),
});
const codec = Schema.fromJsonString(Owner);
export type ManagedWorktreeOwner = typeof Owner.Type;

type GitRead = (args: string[]) => Effect.Effect<string, GitCommandError>;

const ownershipFile = (read: GitRead) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const gitDir = (yield* read(["rev-parse", "--absolute-git-dir"])).trim();
    const commonDir = (yield* read([
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ])).trim();
    if (path.dirname(path.resolve(gitDir)) !== path.resolve(commonDir, "worktrees")) return null;
    return path.join(gitDir, "tot-managed-owner.json");
  });

export const readManagedWorktreeOwner = (read: GitRead) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* ownershipFile(read);
    if (!file || !(yield* fs.exists(file))) return null;
    return yield* Schema.decodeUnknownEffect(codec)(yield* fs.readFileString(file));
  }).pipe(Effect.orElseSucceed(() => null));

export const githubOrigin = (url: string) =>
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i
    .exec(url)?.[1]
    ?.toLowerCase() ?? null;

export const unpublishedOrigin = (read: GitRead, branch: string) =>
  Effect.gen(function* () {
    const fetch = githubOrigin((yield* read(["remote", "get-url", "origin"])).trim());
    const push = githubOrigin(
      (yield* read(["remote", "get-url", "--push", "--all", "origin"])).trim(),
    );
    if (!fetch || fetch !== push) return null;
    const advertisement = yield* read([
      "ls-remote",
      "--symref",
      "origin",
      "HEAD",
      `refs/heads/${branch}`,
    ]);
    const defaultBranch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertisement)?.[1];
    return defaultBranch &&
      defaultBranch !== branch &&
      !advertisement.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`))
      ? fetch
      : null;
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.orElseSucceed(() => null),
  );

export const writeManagedWorktreeOwner = (read: GitRead, owner: ManagedWorktreeOwner) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* ownershipFile(read);
    if (!file) return;
    // Git discards this directory when the worktree is removed. A reused path has no receipt.
    const temporary = `${file}.next`;
    yield* fs.writeFileString(temporary, yield* Schema.encodeEffect(codec)(owner));
    yield* fs.rename(temporary, file);
  }).pipe(Effect.ignoreCause({ log: true }));
