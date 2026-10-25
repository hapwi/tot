import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { usePreferences } from "@/components/preferences";
import { useDirectChat } from "@/components/chat/chat-context";
import { useWorkSummary } from "@/components/work-summary";
import {
  SETTLE_MS,
  SETTLE_WINDOW_MS,
  backgroundWorking,
  moodDelay,
  needsUser,
  newlySettled,
  rawMood,
  type CompanionMood,
} from "@/lib/companion-mood";
import { settledSignatures } from "@/lib/outcomes";
import { usePendingInputs, useStoreSelector } from "@/state/selectors";
import { isTotWorking } from "../../../src/work-execution";

const subscribeNothing = () => () => {};

/** Tot's own run waits on the user's approval or answer, from its live conversation. */
function useChatAwaitingUser() {
  const session = useDirectChat();
  const read = () =>
    Boolean(
      session?.thread
        .getState()
        .projection?.runtimeRequests.some((request) => request.status === "pending"),
    );
  return useSyncExternalStore(session?.thread.subscribe ?? subscribeNothing, read, read);
}

/**
 * The header companion's mood from evidence: Tot's own run, open decisions, background task work
 * and newly landed outcomes. Short blips never show, and an outcome settles once, after Tot's
 * report about it finishes, only while motion is allowed.
 */
export function useCompanionMood(working: boolean): CompanionMood {
  const { animate } = usePreferences();
  const items = useWorkSummary();
  const pending = usePendingInputs();
  const ready = useStoreSelector(
    (state) => state.loaded && !state.meta?.harnessPending && Boolean(state.meta?.workSummary),
  );
  const foreground = useStoreSelector(
    (state) =>
      state.meta?.coordinator?.backend === "tot-t3" &&
      isTotWorking([], [], {
        ready: state.thread.ready,
        runs: state.thread.runs,
        session: state.meta.coordinator.session,
      }),
  );
  const awaiting = useChatAwaitingUser();
  const raw = ready
    ? rawMood({
        // A run held on the user's approval or answer is waiting, not working.
        foreground: foreground && !awaiting,
        waiting: awaiting || needsUser(items, pending),
        background: (working && !foreground) || backgroundWorking(items),
      })
    : working
      ? "working"
      : "idle";
  const [shown, setShown] = useState<CompanionMood>(raw);
  useEffect(() => {
    if (raw === shown) return;
    const timer = setTimeout(() => setShown(raw), moodDelay(shown, raw));
    return () => clearTimeout(timer);
  }, [raw, shown]);

  const signatures = useMemo(() => settledSignatures(items).join("\n"), [items]);
  const seen = useRef<Set<string> | null>(null);
  const [due, setDue] = useState<number | null>(null);
  useEffect(() => {
    if (!ready) return;
    const next = signatures ? signatures.split("\n") : [];
    const fresh = newlySettled(seen.current, next);
    seen.current = new Set([...(seen.current ?? []), ...next]);
    if (fresh.length && animate) setDue(Date.now());
  }, [ready, signatures, animate]);
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (due === null || raw === "working") return;
    setDue(null);
    if (Date.now() - due <= SETTLE_WINDOW_MS) setSettling(true);
  }, [due, raw]);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling]);
  return settling && animate && raw !== "working" ? "settled" : shown;
}
