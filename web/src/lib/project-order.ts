import type { Project, RecentProjectActivity } from "@/lib/api";
import { isScratch } from "@/lib/scratch-project";

/** Latest observed T3 thread activity, with scratch last and catalog order for ties. */
export function orderProjectsByActivity(
  projects: readonly Project[],
  activity: RecentProjectActivity | undefined,
): Project[] {
  return projects
    .map((project, index) => {
      const at = Date.parse(activity?.latestByProject[project.id] ?? "");
      return { project, index, at: Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY };
    })
    .sort((a, b) => {
      const group = Number(isScratch(a.project)) - Number(isScratch(b.project));
      if (group) return group;
      if (a.at !== b.at) return b.at - a.at;
      return a.index - b.index;
    })
    .map((item) => item.project);
}
