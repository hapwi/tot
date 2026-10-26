export function visualViewportBounds(layoutHeight: number, height: number, offsetTop: number) {
  // The shell is fixed in layout-viewport coordinates, not document coordinates. Adding scrollY
  // here makes Safari's focus scroll move the app again, putting the composer below the keyboard.
  // During keyboard animation Safari can also report an offset from the previous geometry.
  const top = Math.min(Math.max(0, offsetTop), Math.max(0, layoutHeight - height));
  return {
    top,
    height: Math.max(0, height),
    keyboard: layoutHeight - height > 120,
  };
}
