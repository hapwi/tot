import { randomUUID } from "node:crypto";
import { isRecord } from "../shared/json.ts";

export const BROWSER_SIGN_IN = "tot_browser_request_sign_in";
export const browserSignInTool = {
  name: BROWSER_SIGN_IN,
  description:
    "Open a private sign-in card in Tot chat for an existing owned tab. On Rune supply just tabId. Wait for the user to hand back the tab after signing in privately. On other browsers with a standard HTTPS POST form pass CSS selectors for the form's visible password or one-time-code field and, if needed, username field. The user sees the verified site and submits the form once. The tool never returns their values. Continue after submission by inspecting the site. For unsupported sign-in flows, ask the user to sign in in the tab itself. Never request credentials as a chat message.",
  inputSchema: {
    type: "object",
    required: ["tabId"],
    additionalProperties: false,
    properties: {
      tabId: { type: "string" },
      kind: { type: "string", enum: ["password", "code"] },
      secretSelector: { type: "string" },
      usernameSelector: { type: "string" },
    },
  },
} as const;

export type BrowserSignInCard = {
  id: string;
  origin: string;
  title: string;
  kind: "password" | "code";
  username: boolean;
  handoff?: boolean;
};
type Result = "waitingForUser" | "submitted" | "declined" | "expired" | "unavailable";
type Values = { secret: string; username?: string };
type Request = {
  card: BrowserSignInCard;
  owner: string;
  finish: (result: Result) => void;
  submit: (values: Values, assertAccess: () => void) => Promise<boolean>;
  answering: boolean;
};

/** Only metadata is projected into chat. Answers exist for the duration of the browser operation. */
export class BrowserSignInRequests {
  private readonly pending = new Map<string, Request>();
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  view() {
    return [...this.pending.values()].filter(({ card }) => !card.handoff).map(({ card }) => card);
  }

  desktopCards() {
    return [...this.pending.values()].map(({ owner, card }) => ({ ...card, threadId: owner }));
  }

  ask(
    owner: string,
    card: Omit<BrowserSignInCard, "id">,
    submit: Request["submit"],
  ): Promise<Result> {
    if (
      this.pending.size >= 8 ||
      [...this.pending.values()].some((request) => request.owner === owner)
    )
      throw new Error("A sign-in is already pending. Wait for the existing private card.");
    const id = randomUUID();
    return new Promise((resolve) => {
      const finish = (result: Result) => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        this.changed();
        resolve(result);
      };
      const timer = setTimeout(() => finish("expired"), 180_000);
      timer.unref();
      this.pending.set(id, { card: { ...card, id }, owner, finish, submit, answering: false });
      this.changed();
    });
  }

  async answer(args: unknown, assertAccess: () => void) {
    assertAccess();
    const request = isRecord(args) && typeof args.id === "string" && this.pending.get(args.id);
    if (!request || request.answering)
      throw new Error("This sign-in request is no longer available.");
    if (isRecord(args) && args.action === "decline") {
      request.finish("declined");
      return { status: "declined" };
    }
    if (!isRecord(args)) throw new Error("Choose a private request.");
    if (request.card.handoff) {
      if (args.action !== "open" || args.secret !== undefined || args.username !== undefined)
        throw new Error("Open the private page without sending credentials.");
    } else if (
      args.action !== "submit" || typeof args.secret !== "string" || !args.secret.length ||
      args.secret.length > 2048 || (request.card.username &&
        (typeof args.username !== "string" || !args.username.trim() || args.username.length > 254))
    ) throw new Error("Enter the requested sign-in details.");
    request.answering = true;
    const ensurePending = () => {
      assertAccess();
      if (this.pending.get(request.card.id) !== request) throw new Error("Sign-in request ended.");
    };
    let status: Result = "unavailable";
    try {
      const submitted = await request.submit(
        {
          secret: request.card.handoff ? "" : String(args.secret),
          ...(request.card.username ? { username: String(args.username) } : {}),
        },
        ensurePending,
      );
      if (submitted) status = request.card.handoff ? "waitingForUser" : "submitted";
    } catch {
      // Browser and transport errors can contain input arguments. Return a fixed message.
    } finally {
      request.finish(status);
    }
    return { status };
  }
}

type Target = {
  url: string;
  kind: BrowserSignInCard["kind"];
  secretSelector: string;
  usernameSelector?: string;
  documentStart?: number;
};

// Runs in the browser. Keep the URL and form checks inside the same execution as submission.
function signInPage(target: Target, values?: Values) {
  if (
    window.location.href !== target.url ||
    window.top !== window ||
    (target.documentStart !== undefined && performance.timeOrigin !== target.documentStart)
  )
    return false;
  const input = (selector: string) => {
    const matches = document.querySelectorAll(selector);
    const field = matches.length === 1 ? matches[0] : null;
    return field instanceof HTMLInputElement &&
      !field.matches(":disabled") &&
      !field.readOnly &&
      field.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      ? field
      : null;
  };
  const secret = input(target.secretSelector);
  const form = secret?.form;
  if (
    !form ||
    !secret.name ||
    (target.kind === "password"
      ? secret.type !== "password" || secret.autocomplete === "new-password"
      : secret.autocomplete !== "one-time-code") ||
    form.method.toLowerCase() !== "post"
  )
    return false;
  const action = new URL(form.action, window.location.href);
  if (action.origin !== window.location.origin || action.protocol !== "https:") return false;
  const username = target.usernameSelector ? input(target.usernameSelector) : null;
  if (
    target.usernameSelector &&
    (!username?.name ||
      username.form !== form ||
      username === secret ||
      (username.type !== "email" &&
        (username.type !== "text" || username.autocomplete !== "username")))
  )
    return false;
  if (!values) return performance.timeOrigin;

  // Submit the validated native POST directly. Do not dispatch page input handlers or expose
  // values in a snapshot between filling and submission. Restore the prior DOM values at once.
  const previousSecret = secret.value,
    previousUsername = username?.value ?? "";
  try {
    secret.value = values.secret;
    if (username && values.username !== undefined) username.value = values.username;
    if (!secret.validity.valid || (username && !username.validity.valid)) return false;
    HTMLFormElement.prototype.submit.call(form);
    return true;
  } finally {
    secret.value = previousSecret;
    if (username) username.value = previousUsername;
  }
}

export function signInExpression(target: Target, values?: Values) {
  return `(() => { try { return (${signInPage.toString()})(${JSON.stringify(target)}, ${JSON.stringify(values ?? null)}); } catch { return false; } })()`;
}
