export function visualViewportBounds(layoutHeight: number, height: number, offsetTop: number) {
  // Fixed surfaces need layout-viewport coordinates. The standalone absolute shell converts
  // these to document coordinates in useVisualViewport without changing fixed portal offsets.
  // During keyboard animation Safari can also report an offset from the previous geometry.
  const top = Math.min(Math.max(0, offsetTop), Math.max(0, layoutHeight - height));
  return {
    top,
    height: Math.max(0, height),
    keyboard: layoutHeight - height > 120,
  };
}
