import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { usePreferences } from "@/components/preferences";
import { useDirectChat } from "@/components/chat/chat-context";
import {
  SETTLE_MS,
  SETTLE_WINDOW_MS,
  finishedRunSignatures,
  moodDelay,
  newlySettled,
  rawMood,
  type CompanionMood,
} from "@/lib/companion-mood";
import { usePersonas } from "@/lib/act-as";
import { usePendingInputs, useStoreSelector } from "@/state/selectors";
import { isTotWorking } from "../../../src/work-execution";
import { chatNeedsInput } from "../../../src/chat/request-state";
import { chatWorking } from "@/lib/chat/session";

const subscribeNothing = () => () => {};

/** Tot's own run waits on the user's approval or answer, from its live conversation. */
function useChatActivity() {
  const session = useDirectChat();
  const read = () => {
    const state = session?.getState();
    const local = Boolean(state && chatWorking(state));
    const incoming = local
      ? (state?.pending?.command.messageId ?? state?.accepted?.messageId)
      : undefined;
    return (chatNeedsInput(state?.projection, incoming) ? 1 : 0) | (local ? 2 : 0);
  };
  return useSyncExternalStore(session?.subscribe ?? subscribeNothing, read, read);
}

/**
 * The header companion's mood from native evidence: Tot's own run, pending questions and
 * approvals, its threads' runs and newly finished runs. Short blips never show, and an outcome settles once, after Tot's
 * report about it finishes, only while motion is allowed.
 */
export function useCompanionMood(working: boolean): CompanionMood {
  const { animate } = usePreferences();
  const pending = usePendingInputs();
  const personas = usePersonas();
  const agents = useStoreSelector((state) =>
    state.agentsError ? undefined : state.agents?.agents,
  );
  const ready = useStoreSelector((state) => state.loaded && !state.meta?.harnessPending);
  const foreground = useStoreSelector(
    (state) =>
      state.meta?.coordinator?.backend === "tot-t3" &&
      isTotWorking([], [], {
        ready: state.thread.ready,
        runs: state.thread.runs,
        session: state.meta.coordinator.session,
      }),
  );
  const activity = useChatActivity();
  const awaiting = Boolean(activity & 1);
  const local = Boolean(activity & 2);
  const raw = rawMood({
    personas,
    agents,
    foreground: ready && (foreground || local),
    waiting: awaiting || pending.length > 0,
    background: working,
  });
  const [shown, setShown] = useState<CompanionMood>(raw);
  useEffect(() => {
    if (raw === shown) return;
    const timer = setTimeout(() => setShown(raw), moodDelay(shown, raw));
    return () => clearTimeout(timer);
  }, [raw, shown]);

  const signatures = useMemo(() => finishedRunSignatures(agents).join("\n"), [agents]);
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
    // Consume a pending completion pulse once work ends; this is timed transition state.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setDue(null);
    // Start the bounded pulse only if the completion is still recent.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    if (raw === "idle" && Date.now() - due <= SETTLE_WINDOW_MS) setSettling(true);
  }, [due, raw]);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling]);
  if (raw === "waiting") return "waiting";
  return settling && animate && raw === "idle" ? "settled" : shown;
}
