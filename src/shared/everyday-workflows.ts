/** These are editable requests, never permission to send, book, or change external data. */
export const everydayWorkflows = [
  {
    id: "day",
    title: "Plan my day",
    requires: "Calendar and tasks",
    description: "Bring together commitments, deadlines and unfinished work.",
    prompt:
      "Help me plan today using the calendar, tasks and project context you can actually access. Check connection readiness first and explain missing access. Identify today's commitments, conflicts and the three most useful priorities. Link to your sources. Do not change events or tasks.",
  },
  {
    id: "meeting",
    title: "Prepare for a meeting",
    requires: "Calendar and meeting notes",
    description: "Find the context, open decisions and follow-ups for an upcoming meeting.",
    prompt:
      "Prepare me for my next meeting. Check available calendar and notes connections, find the actual meeting, summarize relevant previous decisions and unfinished follow-ups, and draft a short agenda with source links. Ask which meeting only if the available context is ambiguous. Do not send invitations or messages.",
  },
  {
    id: "inbox",
    title: "Triage my inbox",
    requires: "Email",
    description: "Find messages needing attention and prepare replies for review.",
    prompt:
      "Review recent email through a connected email service. First verify that access works. Highlight messages needing my response, commitments and approaching deadlines, with source links. Draft replies for my review. Do not send, archive, delete, mark read or change messages.",
  },
  {
    id: "document",
    title: "Review a document",
    requires: "An attachment or connected document service",
    description: "Turn a document into a clear summary, decisions and next steps.",
    prompt:
      "Help me review a document. Use the document I attach or identify, and verify you can read it. Summarize the key points, decisions, risks and concrete next steps with references to the source. Flag missing or uncertain information. Do not edit or share the original document.",
  },
  {
    id: "research",
    title: "Research a decision",
    requires: "Web research",
    description: "Compare options with current sources and explain the trade-offs.",
    prompt:
      "Help me research a decision. Ask what decision I am making if I have not provided it, then compare the relevant options using current primary sources. Explain trade-offs, uncertainties and your recommendation, with links. Do not purchase, subscribe or contact anyone.",
  },
] as const;
