import { useCallback, useLayoutEffect, useRef } from "react";

/** A callback with a fixed identity that always runs the latest closure, so memoized children skip re-rendering. */
export function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
