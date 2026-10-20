// T3 shared/htmlRender measured-width selection, adapted to supported published refs.
import type { VisualArtifact } from "./api";
const clamp = (height: number) => Math.max(80, Math.min(2000, Math.ceil(height)));
function measured(heights: [number, number][], width: number) {
  const above = heights.findIndex(([w]) => w >= width);
  const high = above < 0 ? heights.length - 1 : above;
  const low = heights[high][0] === width ? high : Math.max(0, high - 1);
  return Math.max(heights[low][1], heights[high][1]);
}
export function artifactHeight(artifact: VisualArtifact, width: number, runtime?: number) {
  const heights = artifact.heights;
  const cap = heights?.length && measured(heights, 728) > artifact.height ? artifact.height : 2000;
  return clamp(
    Math.min(cap, runtime ?? (heights?.length ? measured(heights, width) : artifact.height)),
  );
}
