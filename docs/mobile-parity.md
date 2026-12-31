# Mobile surfaces

The iPhone app connects to the same Tot host as desktop. This inventory describes the redesigned source and its paired-host requirements. The iPhone build and release schedule is independent of desktop.

| Area | Native iPhone |
| --- | --- |
| Conversation | SwiftUI timeline, native Markdown, paginated history, live activity, multi-task references, photos and files, replies, prompt suggestions, persona selection and addressing, inline questions and approvals in their owning threads |
| Composer | Liquid Glass controls, protected drafts and retry receipts, shared saved prompts with attachments and context, workflow preparation, model favorites and worker defaults |
| Channels | Search the drawer for projects, personas, loaded Tot messages and available workers, including previously loaded settled workers. Use `@` for workers or `>` for tools. Search loaded messages inside a project or persona from its title menu, or use the search button in Tot chat or a worker thread. Open Chats and Review from the drawer. Open the project menu to manage its team or knowledge. Full-control devices can edit instructions and manage text documents. |
| Context | On-demand context reports for the main conversation, project and persona chats and worker threads. Expand categories for details and inspect the last 20 turns. In Main, expand a request for input and cache counts by lead and thread. |
| Tasks | Active, Up next and Done views, schedules, reviews, follow-through, proof links, worker threads, questions and approvals |
| Results | Worker and project outcomes, pull requests, release cards, thread-bound previews, published HTML, images and video |
| Management | Projects, Personas, Routines, Hapstack, Providers, Apps & connections, devices, host updates, theme selection and custom style controls use SwiftUI pages with shared Rune editors for provider accounts, apps, workspaces and host networking |
| Personal settings | Host theme colors, companion, instructions and preferences, model settings, native notifications and pairing |
| Provider limits | The desktop chart icon in chat and the Provider limits row in Settings open account windows, reset times, provider notices, external links and confirmed reset credits with full-control access |
| Browser | Separate on-device WebKit browser. Desktop Work area, its remote browser and host workspace editing are excluded. |

Native SwiftUI surfaces consume the bundled host theme palette. Custom CSS applies to web content. The phone’s notification permission, stored credentials, keyboard, and app updates belong to iOS. Host administration and provider sign-in retain their existing host and provider requirements. Use a matching host build for saved file transfers, context-bearing messages, persona messages with photos, and account limits.

The focused iPhone UI test `NativeSettingsTests/testNativeSettingsSections` opens all nine host-backed Settings destinations on a paired device. Live provider-account changes need separate account evidence. [Native build instructions](../apps/native/README.md)

The standalone mobile web interface is retired. Its browser keyboard fixtures do not validate the native iPhone app.
