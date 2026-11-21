import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStoreSelector } from "@/state/selectors";
import { apiFetch, machineRequest } from "@/lib/machines";
import type { BrowserSignInCard } from "../../../../src/chat/browser-sign-in";

const endpoint = "/api/browser-sign-in/answer";

export function BrowserSignInCards() {
  const requests = useStoreSelector((state) => state.meta?.browserSignIns);
  return requests?.map((request) => <SignInCard key={request.id} request={request} />);
}

function SignInCard({ request }: { request: BrowserSignInCard }) {
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const answer = async (action: "submit" | "decline", data?: FormData) => {
    if (busy.current || done) return;
    busy.current = true;
    setSending(true);
    setError("");
    try {
      const url = new URL(machineRequest(endpoint).url, window.location.href);
      if (
        action === "submit" &&
        url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
        throw new Error("Insecure connection");
      const response = await apiFetch(endpoint, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { "content-type": "application/json", "x-tot-request": "1" },
        body: JSON.stringify({
          id: request.id,
          action,
          secret: data?.get("secret"),
          username: data?.get("username"),
        }),
      });
      if (!response.ok) throw new Error("Private request refused");
      setDone(true);
    } catch {
      setError("Couldn’t send this private answer. Check your connection and request.");
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    event.currentTarget.reset();
    void answer("submit", data);
  };
  if (done) return null;
  return (
    <form
      aria-label="Private browser sign-in"
      className="tot-request space-y-2 border-b px-3 py-2"
      onSubmit={submit}
      tabIndex={-1}
    >
      <p className="text-sm font-medium">
        Sign in to <bdi className="break-all">{request.origin}</bdi>
      </p>
      <p className="text-xs text-muted-foreground">
        {request.title} is waiting. Tot sends these details once to the open sign-in page.
      </p>
      {request.username && (
        <Input
          name="username"
          aria-label="Username or email"
          placeholder="Username or email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
        />
      )}
      <Input
        name="secret"
        type="password"
        autoComplete="off"
        maxLength={2048}
        required
        aria-label={request.kind === "code" ? "One-time code" : "Password"}
        placeholder={request.kind === "code" ? "One-time code" : "Password"}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={sending}
          onClick={() => void answer("decline")}
        >
          Decline
        </Button>
        <Button type="submit" size="sm" disabled={sending}>
          Sign in privately
        </Button>
      </div>
    </form>
  );
}
