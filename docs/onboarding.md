# First-run onboarding

Tot detects provider CLI availability and sign-in on its host. A detected provider is not a transferable login from another app or computer. Missing installation, disabled configuration and sign-in requirements are shown separately, with native commands and provider help. Custom CLI profiles require signing in with their configured executable and environment.

The model step recommends an available GPT-6.1 Terra and High reasoning when the host advertises them. Only supported models and reasoning choices appear. No model turn starts during setup. Projects and devices are optional next steps, with Back and Skip controls. The final action saves the model selection and opens Tot's conversation.

Projects can be registered by host folder or imported through T3 Code's supported read-only interface. See [project ownership and import](owned-projects.md). The devices step reuses Tot's native host controls for built-in Tailscale or the computer's existing Tailscale, sign-in, private HTTPS and device pairing. Setup can stay local. Changing an existing host network still uses its current controls and authorization gates.

Onboarding hides the conversation composer and workspace chrome only before the first conversation exists. Reconnecting an existing conversation does not turn it into first-run setup.

## Design reference

The visual refinement references [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): quiet chrome, restrained accents, clear type roles and consistent spacing. Tot keeps its own companion, components and product flow. Unslop is not installed or required at runtime.

## Verification limits

Local desktop and phone browser checks cover provider detection/defaults, the optional project-import panel, the devices step and Back navigation. Controlled fixtures cover the public project-list/OAuth contracts and composer footer/settings interactions. These checks do not establish fresh-machine provider login, real user-approved T3 import or new Tailscale pairing acceptance.
