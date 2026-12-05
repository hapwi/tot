import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { unpublishedOrigin } from "./managedWorktreeOwner.ts";

it.effect.each(["absent", "existing", "default", "wrong-project", "multiple-push"] as const)(
  "records remote provenance only for an advertised unused branch (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const repo = "https://github.com/Owner/Repo.git";
      const read = (args: string[]) => {
        if (args.includes("get-url")) {
          if (args.includes("--push") && scenario === "multiple-push")
            return Effect.succeed(`${repo}\nhttps://github.com/owner/second.git`);
          if (args.includes("--push") && scenario === "wrong-project")
            return Effect.succeed("https://github.com/owner/second.git");
          return Effect.succeed(repo);
        }
        return Effect.succeed(
          `ref: refs/heads/${scenario === "default" ? "worker" : "main"}\tHEAD\n` +
            (scenario === "existing" ? `${"a".repeat(40)}\trefs/heads/worker\n` : ""),
        );
      };
      expect(yield* unpublishedOrigin(read, "worker")).toBe(
        scenario === "absent" ? "owner/repo" : null,
      );
    }),
);
