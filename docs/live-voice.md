# Live Voice

Live Voice opens a separate call above Tot on Rune desktop and iPhone. You can keep using Main while a call is open. The call shows live captions for each speaker separately from the settled transcript. **End** closes the call panel and stops the microphone. A status in chat shows that Tot is preparing an overview in the background. Tot posts one overview with a phone icon, the duration, takeaways, and open items. It is not a transcript and does not start a Main reply. The host holds the OpenAI key and manages the voice connection.

On Rune desktop, open the sidebar and select the phone beside **Tot chat** to start Live Voice. The microphone in the composer is for dictation instead.

## Dictate a draft

[On-device dictation](dictation.md) adds text to your editable draft without starting a call or sending the recording to a service. Dictation and Live Voice have separate setup.

## How Tot talks on a call

Live Voice uses OpenAI Realtime and defaults to GPT-Realtime 2.1.

- Realtime leads the call. For ordinary conversation it receives the original speech alongside the finalized transcript, unless overlapping audio needed echo filtering. It uses the last spoken answer for short reactions such as “Wait, what?” and can keep talking while a lookup is pending. The call stays bound to your authorized Tot session.
- Project updates use the registered project lead’s latest report and activity. If there’s no report and the lead is idle, voice can ask that lead for a read-only briefing. A report describes what the lead last said. Ask about shipment to check release evidence.
- Weather uses the city you name or your saved workspace weather location. If public web search fails, a connected Codex provider can retry the public query in an ephemeral session with web search and no shell, external tools or project checkout. It prefers Terra 6.1 when available and otherwise uses the selected Codex model. This can consume Codex usage. The call transcript is not included in that lookup.
- At call start and on each conversational or summarized reply, Realtime receives Tot’s name and role, the saved caller name if available, a fresh host clock reading, and saved standing rules. If you start from a registered project, the call also knows that project and its registered path if available. This does not change where requests are sent or what they can do.
- Tot can answer from those facts directly. If you ask which tasks are open or what is running, it checks the current project work it can access on the host. It says when it cannot verify the current list, even if it had a snapshot at the start.
- Recall or save personal memory, check open PRs or registered project files, inspect or pause/resume/create time-based routines, check provider usage limits, search current public web info, or delegate with a direct “ask Name to …” request. You don't need to say “Ask Main” for those. You can explicitly hand work to Main. Interactive browser tabs, connected third-party apps, shell/code/git/PR/deploy execution outside a named project bot, routine deletion or webhooks, persona creation/editing, visuals, and permission approvals also stay in Main chat and use Main's regular intake. A feasibility question doesn't approve a change. For slow work, Tot gives a short acknowledgement at a pause, then speaks meaningful verified updates and the result.
- Ask which projects are registered to hear the host’s project list. A clear request like “Ask Calendar to fix the date picker” can go straight to that registered project bot, and “Ask Coach for my top priority” can go to a saved Act As persona. Voice delegation follows the same project authorization, self-source app-control protection, named-project conflict checks, verified user-evidence forwarding, stops, pending-approval holds, and idempotency rules as text chat. If a name matches more than one checkout or both a project and a persona, Tot asks which one. While the project bot or persona works, the call stays open for conversation and speaks the actual settled result back once at the next pause.
- Ask for the latest published Tot release or what an exact Tot version changed to hear the verified version and notes from GitHub. This read-only lookup does not wait for Main or report what is installed. If the release cannot be verified, Tot says so.
- Plain questions about today's date or the time use Tot's host clock. Tot identifies the host's time zone unless you name a supported zone such as UTC. Live Voice does not receive the device's location or time zone. Name a city for a forecast if Tot does not know which one you mean.
- Say “Put that in Main chat” to share a finished call-only answer without asking for it again. If the request already went through Main, its answer is already there and isn't posted twice.
- Results are spoken like a person, not read from the chat. Tot leads with the outcome in a sentence or two and keeps facts that change the answer or what you do next: status, versions, numbers, risks, blockers, caveats or a decision you need to make. Project detail stays in its project conversation. If you ask for details, Tot explains more aloud.
- A finished weather card is spoken as a short summary with any alert.
- Tot never grants approvals or reads their controls aloud. Answer any permission request in the conversation where it was raised.
- A project handoff is confirmed once the project bot accepts it. That does not mean a worker started or finished. If delivery can’t be confirmed, Tot says so and does not resend automatically. When the bot’s final answer is available during the call, Tot speaks it once at the next pause. You can follow the project in Channels after the call.
- A new call waits for you to speak. Recent exchanges can help with a follow-up, but they are not part of the opening instructions.

### What the call and Main show

The call keeps spoken turns in order, even when caption fragments arrive late or repeat. Partial captions are visible while you talk. Non-speech markers, such as a transcribed sigh, are not treated as words. The call keeps settled exchanges separate from Main. Words captured just before End can appear in the overview, but are not dispatched as a new request.

At the end, Tot asks Main’s selected text model to synthesize the recent captured turns into a short overview, decisions, takeaways, and open items. This is a separate request with no tools or access to Main history. Tot filters suspected credentials before sending the text. It does not send audio, put the transcript in Main, or save the transcript for retry. The next real Main turn can use the posted overview as context.

If the selected provider cannot run the tool-free request or synthesis fails, the call-ended item says no overview was generated. Tot does not use excerpts as a fallback. If posting is interrupted, the host retries the same item in the original Main conversation without running the model again. The call can close while the host finishes. Main shows the result when ready.

## Snooze

On desktop and iPhone, a call snoozes after about 2 minutes without your words or Tot's speech, even while a lookup or project bot is still working. It never snoozes while Tot is speaking or you're mid-sentence.

- Snoozed, the host closes its Realtime session and the app stops capturing your microphone. The card shows **Snoozed · Mic off**. A snoozed call isn't connected to OpenAI and isn't billed.
- Replies remain available in chat. If a finished project result is waiting to be heard, the card shows **Result ready**.
- **Speak when ready:** when a finished project result from this call is available, Tot reconnects briefly with your microphone still off, speaks the result once, and snoozes again after the audio has played out. The card shows **Speaking a result · Mic off**. That short connection is billed. Progress updates, other chats and retries never reconnect. If the result can't be spoken, it stays ready for Wake. Tot uses Realtime’s response completion and the audio length to estimate when playback has finished.
- **Wake** reconnects the same call and keeps its recent exchanges, transcript, and requests in progress. It doesn't send earlier requests again, and it speaks any ready result once. Selecting Wake while a result is being announced keeps that connection and turns the microphone on when the result finishes.
- **End** while snoozed finishes the call without reopening the audio connection.

## Use your own OpenAI API key

Live Voice uses your OpenAI project API key. The project needs access to the Realtime voice model and the configured transcription model. ChatGPT subscriptions and Codex sign-in don't provide this key or guarantee model access. [OpenAI project model permissions](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform), [ChatGPT and API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)

### In Settings (recommended)

1. In Rune desktop on the computer that hosts Tot, open **Settings › Providers**.
2. Under **Live Voice**, paste the key into the **OpenAI API key** field, then select **Save**.

The next call uses the key. You don't have to restart Tot. To replace the key, save a new one. To delete it, select **Remove**.

The host saves the key in `<data dir>/voice/openai-api-key` with mode `0600`, in a directory with mode `0700`. The default data directory is `$XDG_DATA_HOME/tot`, or `~/.local/share/tot`. `TOT_DATA_DIR` overrides it. The field clears as soon as you save. The host reports only whether a key is set and where it comes from. It never returns, logs or repeats the key, even when the key is rejected.

Only the hosting desktop or a paired device with full control can change the key.

### From a terminal

On a host without Rune desktop, write the file directly. The key is read without echo, and it stays out of your shell history:

```sh
read -rs KEY && printf '%s' "$KEY" | install -Dm600 /dev/stdin "${TOT_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/tot}/voice/openai-api-key"; unset KEY
```

### Environment variable

If `TOT_OPENAI_VOICE_API_KEY` is set in the host's environment, it replaces any saved key, and Settings shows **From environment**. Unset the variable to use the saved key. The environment variable has these limitations:

- Tot reads it only at startup, so changing it requires a restart.
- The host passes its environment to the processes it starts, so the key can reach provider and project processes.
- The managed Linux user service (`tot-local.service`) passes only selected variables to the host, and this one isn't among them.

Use the saved key unless you need to override it for one run.

## Models

Under **Settings → Providers → Live Voice** on desktop or iPhone, choose **GPT-Realtime 2.1** or **Use host default**. Both devices use the choice saved on the host. A saved GPT-Live 1.1 choice is treated as GPT-Realtime 2.1. The OpenAI API key and your chat model do not change. Settings changes apply to new calls. If you change the setting during an open or snoozed call, that call keeps its original model.

**Use host default** uses `gpt-realtime-2.1` unless the host supplies a Realtime model through `TOT_OPENAI_VOICE_MODEL`. The retired `gpt-live` engine setting is accepted for compatibility, and old `gpt-live-…` model overrides use the Realtime default. Realtime uses `gpt-transcribe` unless `TOT_OPENAI_VOICE_TRANSCRIBE_MODEL` is set. [OpenAI GPT-Realtime 2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)

The host connects to OpenAI over WebSocket and streams audio as it arrives, using the `marin` output voice. Realtime uses semantic turn detection with its default eagerness and near-field noise reduction. It detects turns, but Tot decides when to speak and which reply to cancel. On interruption, Tot clears queued playback and cancels the exact reply once OpenAI has assigned it a response ID. The key stays on the host. [OpenAI Realtime conversations guide](https://developers.openai.com/api/docs/guides/realtime-conversations) · [OpenAI voice activity detection](https://developers.openai.com/api/docs/guides/realtime-vad)

On Realtime, Tot routes lookups as soon as their final transcript is ready in spoken order. A lookup can run while an earlier reply is pending or playing. Tot waits for a quiet gap to speak and leads with the answer when it is ready. If a lookup or Main request is still working after about 2 seconds, Tot can give one short acknowledgement without repeating it on nearby turns, and cancels it before playback if the answer arrives first. Cutting off that update does not discard the answer.

On models that support reasoning effort, verified readbacks and tool-result summaries use minimal effort, and conversational turns use low effort. Deeper project updates and research are not voice-tool turns. They are submitted to this call’s Main Tot chat. Conversational turns can still use the supported voice tools (`get_host_time`, `recall_memory`, `remember_fact`, `list_projects`, `get_open_tasks`, `get_running_work`, `list_pull_requests`, `read_project_file`, `list_routines`, `manage_routine`, `list_personas`, `get_usage_limits`, `get_release_notes`, `search_web`, `send_to_project`, `send_to_persona`, `share_to_main_chat`, and `ask_main_tot`). Every host tool call enforces Tot's permissions, verbatim caller evidence on writes, stops, pending approvals, credential filtering, and idempotency before executing. [OpenAI Realtime prompting guide](https://developers.openai.com/api/docs/guides/voice-prompting)

## Usage

OpenAI charges for Realtime usage. An open connection can consume tokens, including audio input and output. A snoozed call uses no Realtime session unless Tot connects briefly to announce a project result. [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

Main, project bots, and workers still use their own configured providers to handle work. Replies generated entirely on the call don't use the chat provider. The post-call overview uses a separate text request. Voice does not change the selected chat model, skip approvals, or add provider quota.

On a development host, `TOT_HARNESS_PERFORMANCE=1` records numeric Realtime transcription and readback usage. These events omit audio, text, IDs and keys. They are not a billing statement or a measure of your remaining allowance.

## Limitations

- Web and PWA clients don't support Live Voice.
- On Linux, Rune uses the current default desktop microphone and output through PipeWire's PulseAudio service or PulseAudio when available. It falls back to ALSA without a desktop audio server.
- Rune filters low-frequency rumble from call input. This does not remove nearby voices or replace hardware echo cancellation. iPhone keeps its built-in voice processing.
- To interrupt Tot, start talking. Noise annotations and matching speaker echoes do not count as caller words. On iPhone, the host waits for transcribed words instead of stopping at the first activity cue. If transcription arrives after you pause, the interruption can take longer. **Mute** silences only your microphone.
- Desktop audio has no echo cancellation. While Tot speaks, Rune holds microphone audio back and listens locally for voiced speech. If your voice stays about 10 dB louder than Tot's echo for a fifth of a second, Rune opens the microphone with your first words. That local cue stops Realtime playback. Loud external speakers can still mask your voice. Try headphones or lower the volume.
- The iPhone app has no settings field for the key. Set the key on the host.
