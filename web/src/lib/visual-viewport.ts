export function visualViewportBounds(layoutHeight: number, height: number, offsetTop: number) {
  // height and offsetTop already describe the same visual viewport. Subtracting
  // the pan from its height a second time collapses the app during keyboard focus.
  return {
    top: Math.max(0, offsetTop),
    height: Math.max(0, height),
    keyboard: layoutHeight - height > 120,
  };
}
