export function visualViewportBounds(layoutHeight: number, height: number, offsetTop: number, documentScroll = 0) {
  // height and offsetTop already describe the same visual viewport. Subtracting
  // the pan from its height a second time collapses the app during keyboard focus.
  return {
    top: Math.max(0, offsetTop + documentScroll),
    height: Math.max(0, height),
    keyboard: layoutHeight - height > 120,
  };
}
