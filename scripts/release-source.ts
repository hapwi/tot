export function assertReleaseSource(
  tag: string,
  sha: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const tagged = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === `refs/tags/${tag}`;
  const requested =
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.TOT_RELEASE_TAG === tag;
  if (env.GITHUB_REPOSITORY !== "hapwi/tot" || env.GITHUB_SHA !== sha || (!tagged && !requested))
    throw new Error(
      "Release packaging requires the exact tagged source or an explicit publication request on main.",
    );
}
