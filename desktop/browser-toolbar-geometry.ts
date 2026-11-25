/** The top gutter belongs to the browser only across the work area's width. */
export function macToolbarHoverContains(
  pointer: { x: number; y: number },
  toolbar: { x: number; y: number; width: number; height: number },
  windowTop: number,
) {
  return pointer.x >= toolbar.x &&
    pointer.x < toolbar.x + toolbar.width &&
    pointer.y >= windowTop &&
    pointer.y < toolbar.y + Math.max(18, toolbar.height);
}
