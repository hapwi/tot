export function visualViewportBounds(layoutHeight: number, height: number, offsetTop: number) {
  const top = Math.max(0, Math.min(offsetTop, layoutHeight))
  return { top, height: Math.max(0, Math.min(height, layoutHeight - top)), keyboard: layoutHeight - height > 120 }
}
