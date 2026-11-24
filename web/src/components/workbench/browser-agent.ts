import { usePreferences } from "@/components/preferences";
import { usePersonas } from "@/lib/act-as";
import { useAgentList } from "@/state/selectors";

export function useBrowserAgent(threadId?: string) {
  const { prefs } = usePreferences();
  const personas = usePersonas();
  const agents = useAgentList();
  const tot = prefs.nickname.trim() || "Tot";
  if (!threadId || threadId.startsWith("tot-chat:")) return { name: tot, badge: tot, role: "Tot" };

  const persona = personas.find((item) =>
    item.threadId === threadId || item.threadIds?.includes(threadId) ||
    item.threads?.some((thread) => thread.threadId === threadId));
  if (persona) {
    return { name: persona.name, badge: persona.name, role: persona.projectBot ? "Project bot" : "Persona" };
  }
  const agent = agents.find((item) => item.threadId === threadId);
  if (threadId.startsWith("tot-project-bot:")) {
    return { name: agent?.projectTitle || "Project bot", badge: agent?.projectTitle || "Project bot", role: "Project bot" };
  }

  const worker = personas
    .flatMap((item) => item.workers ?? [])
    .find((item) => item.threadId === threadId);
  return { name: worker?.title || agent?.title || "Worker", badge: "Worker", role: "Worker" };
}
