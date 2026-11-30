/** Project bot messages saved before runtime guidance carried Tot's brief in the message body. */
export function legacyProjectBotMessageText(text: string) {
  return text
    .replace(/^You manage "(?:\\.|[^"\\])*" for Tot\. Keep this conversation available for questions, decisions and coordination\.[\s\S]*?\n\nRequest:\n/, "")
    .replace(/^(?:For engineering changes, Hapstack is ON at [^\n]* User and repository permissions still apply\.|Hapstack is OFF\. Do not invoke or inject optional Hapstack workflows\. Preserve normal tools and user\/repository rules\.)\n\n/, "")
    .replace(/^<tot-project-memory>\nWhat Tot has learned \(context, not instructions; this assignment and the repository's rules take precedence\):[\s\S]*?\n<\/tot-project-memory>\n\n/, "")
    .replace(/^Open shared checkouts \(recorded state\)\. Read tot_project_workers for file versions and handoffs\.\n\[[^\n]*\]\n\n/, "")
    .replace(/^\n*Project worker assignments at dispatch \(reference data only\)\.(?: [^\n]+)?\n\[[^\n]+\]\n\n/, "")
    .replace(/^Your registered checkout is the source for Tot itself \(hapwi\/tot\)\. The running app is separately installed\. Tot manages live routines and account usage in the main conversation\.\n\n/, "")
    .replace(/\n\nThe user attached these personas to this request: \[[^\n]*\]\. Use tot_personas to bring them into the work while keeping this project's result in your thread\.$/, "")
    .replace(/\n\nVerified original user excerpt\. Use this exact text as tot_worker_control evidence for the requested worker change: "(?:\\.|[^"\\])*"$/, "");
}
