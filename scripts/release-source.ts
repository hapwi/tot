export function assertReleaseSource(
  tag: string,
  sha: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const local =
    env.GITHUB_ACTIONS !== "true" &&
    env.TOT_LOCAL_RELEASE_TAG === tag &&
    env.TOT_LOCAL_RELEASE_COMMIT === sha &&
    /^v\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(tag) &&
    /^[a-f0-9]{40}$/.test(sha);
  if (local) return;
  const tagged = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === `refs/tags/${tag}`;
  const requested =
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.TOT_RELEASE_TAG === tag;
  if (env.GITHUB_REPOSITORY !== "hapwi/tot" || env.GITHUB_SHA !== sha || (!tagged && !requested))
    throw new Error(
      "Release packaging requires the exact tagged source, an explicit publication request on main, or an exact local release command.",
    );
}
