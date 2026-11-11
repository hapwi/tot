# Personas as specialists

A persona is a reusable specialist with a focused job, durable instructions and reference files, private work threads, access to the current provider's available tools, and optional user-authorized routines. Its role does not grant new account permissions. Tot remains the project lead and the place where results and requests return.

The product reference is Grok Bot's [template guide](https://x.ai/bot/guides/templates-for-grok-bot) and [specialist workflow guide](https://x.ai/bot/guides/grok-bot-101). Their reusable-blueprint pattern informs this direction: define the job and workflow, retain useful context, identify integrations, and make adding or adapting a specialist understandable. A persona being saved does not prove every service is authenticated.

For Tot, the usable specialist contract is:

- A clear name, command and one-sentence job description.
- Instructions covering inputs/context, tools, workflow, completion criteria, reporting and boundaries.
- Related work resumes its exact private thread. Independent jobs may use another registered root; routines keep their own work history.
- Native apps/plugins and available tools are preferred before browser fallback. Browser logins belong to the exact connected computer.
- Current work, requests for input, failed saves and completed saves have distinct states. An existing thread is not evidence of a currently running job.
- Persona output appears once under that persona's identity. Dispatch receipts are operational state, not another user-facing promise that a visible reply will arrive later.
- Explicit persona commands and addressed names take precedence over an older selection. Ambiguous names are resolved by Tot rather than routed silently to an unrelated specialist.
- Natural requests such as “ask Code Reviewer to check this” call that specialist without requiring a slash command. Mentions and questions about a persona or extension stay with Tot for interpretation. Persona handoffs skip extra narration, retain relevant reply context and let the specialist answer directly.
- A selected `/command` stays attached across follow-up messages and reloads until removed or switched. An explicit question addressed to Tot can still reach Tot without discarding that selection.
- Personas can discover saved peers and consult them for a bounded advisory task. Tot owns the native helper and retains its exact task/thread receipt; the requesting persona incorporates the result. Helpers receive the saved skill and explicitly supplied context, without private history, account grants or recursive delegation. A request can consult up to three different peers once each. This requires native delegation support from the active provider.
- Select apps with `@` during setup to retain their exact native provider/profile references. Tot can save the same references in a persona or routine; references are tool preferences and grant no new permissions. The current scope is your own personas created through Tot, without a public template library or marketplace.

Creation and review use one updating card. A successful matching save receipt or a matching newly saved inventory record establishes Saved; prose alone does not. Saving/editing does not automatically schedule work or publish a template. Private histories, reference notes, logins and credentials stay private. Community discovery, template import/export and public sharing are separate future capabilities, not implemented or implied by these changes.

The chat and settings treatment follows [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): neutral surfaces, compact identity, readable content, consistent spacing and meaningful state rather than repeated decorative cards.
