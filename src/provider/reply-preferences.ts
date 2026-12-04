import { rememberedReplyLength } from "../personal-memory.ts";
import type { Store } from "../store.ts";

export function replyPreferences(store: Store, preferences = store.get("preferences", {})) {
  const savedLength = !preferences.detailedReplies && rememberedReplyLength(store);
  const length = preferences.detailedReplies
    ? "Add useful details for substantial work."
    : savedLength
      ? `Saved length default: ${savedLength}.`
      : "Default to a short, conversational reply.";
  const progress = preferences.progressUpdates === false
    ? "Keep routine progress quiet; always surface real gates and failures."
    : "Report useful milestones during longer work.";
  return `${length} ${progress}`;
}
