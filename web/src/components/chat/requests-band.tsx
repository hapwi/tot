import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { PendingInputPanel } from "@/components/pending-input";
import type { PendingInput } from "@/lib/api";
import { ChatApprovals } from "./requests";
import { BackgroundRequests, NativeQuestions } from "./background-requests";
import { BrowserSignInCards } from "./browser-sign-in";

/** The shared dock keeps a visible count and a way to reach requests below the scroll boundary. */
function RequestsBand({ children }: { children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const lastRequest = useRef<HTMLElement | null>(null);
  const [summary, setSummary] = useState({ count: 0, overflow: false, empty: true });
  useLayoutEffect(() => {
    const element = list.current!;
    const update = () => {
      const requests = [...element.querySelectorAll<HTMLElement>(".tot-request")];
      const count = requests.reduce(
        (total, request) => total + Number(request.dataset.requestCount ?? 1),
        0,
      );
      const overflow = element.scrollHeight > element.clientHeight + 1;
      const empty = !requests.length && !element.textContent?.trim();
      setSummary((previous) =>
        previous.count === count && previous.overflow === overflow && previous.empty === empty
          ? previous
          : { count, overflow, empty },
      );
    };
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const mutation = new MutationObserver(update);
    mutation.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-request-count"],
    });
    update();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);
  const nextRequest = () => {
    const element = list.current!;
    const requests = [...element.querySelectorAll<HTMLElement>(".tot-request")];
    const top = element.getBoundingClientRect().top;
    const previous = lastRequest.current ? requests.indexOf(lastRequest.current) : -1;
    const next =
      previous >= 0
        ? requests[(previous + 1) % requests.length]
        : (requests.find((request) => request.getBoundingClientRect().top > top + 8) ??
          requests[0]);
    if (!next) return;
    lastRequest.current = next;
    element.scrollTo({ top: element.scrollTop + next.getBoundingClientRect().top - top });
    next.focus({ preventScroll: true });
  };
  return (
    <>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {summary.count
          ? `${summary.count} ${summary.count === 1 ? "request" : "requests"} waiting`
          : ""}
      </span>
      <section
        aria-label="Requests waiting on you"
        hidden={summary.empty}
        className="tot-requests flex min-h-0 shrink flex-col overflow-hidden"
      >
        {summary.count > 1 && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
            <p className="text-xs font-medium text-(--tot-waiting)">
              {summary.count} requests waiting
            </p>
            {summary.overflow && (
              <Button
                variant="ghost"
                size="xs"
                className="min-h-11 md:min-h-7"
                onClick={nextRequest}
              >
                Next request <ChevronDownIcon aria-hidden />
              </Button>
            )}
          </div>
        )}
        <div ref={list} className="min-h-0 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </section>
    </>
  );
}

/** Both the real dock and its isolated browser fixture use this ordering and request band. */
export function ConversationRequests({
  directChat,
  name,
  environmentId,
  pendingInputs,
  onChanged,
}: {
  directChat: boolean;
  name: string;
  environmentId: string;
  pendingInputs: PendingInput[];
  onChanged: () => Promise<void>;
}) {
  return (
    <RequestsBand>
      <BrowserSignInCards />
      {directChat && <ChatApprovals owner={name} />}
      {directChat && <NativeQuestions title={name} />}
      <PendingInputPanel key={environmentId} requests={pendingInputs} onChanged={onChanged} />
      {directChat && <BackgroundRequests />}
    </RequestsBand>
  );
}
