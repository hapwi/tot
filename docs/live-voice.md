# Live Voice

Live Voice opens a separate call above Tot on Rune desktop and iPhone. You can keep using Main while a call is open. The call shows live captions for each speaker separately from the settled transcript. **End** closes the call panel and stops the microphone. A status in chat shows that Tot is preparing an overview in the background. Tot posts one overview with a phone icon, the duration, takeaways, and open items. It is not a transcript and does not start a Main reply. The host holds the OpenAI key and manages the voice connection.

On Rune desktop, open the sidebar and select the phone beside **Tot chat** to start Live Voice. The microphone in the composer is for dictation instead.

## Dictate a draft

[On-device dictation](dictation.md) adds text to your editable draft without starting a call or sending the recording to a service. Dictation and Live Voice have separate setup.

## How Tot talks on a call

Live Voice defaults to OpenAI's GPT-Live 1.1 (`gpt-live-1.1`) with Marin, GPT-Live’s default voice. GPT-Realtime has its own voice and turn-taking behavior.

- GPT-Live answers ordinary conversation, general explanations and follow-ups grounded in the call or recent context without starting a text-model turn. Your saved preferred name wins over a formal name. If Tot has no name for you, it asks what to call you.
- Realtime can also answer general explanations and clarify recent replies within the call. Requests to look up current information or do work still use Tot’s authorized tools.
- At call start, both voice models receive Tot’s name and role, the saved caller name if available, the host clock, and saved standing rules. If you start from a registered project, the call also knows that project and its registered path if available. This does not change where requests are sent or what they can do.
- Tot can answer from those facts directly. If you ask which tasks are open, it checks the current project work it can access. It says when it cannot verify the current list, even if it had a list at the start.
- Ask about a project, request a lookup, or tell Tot what you want it to do. You don't need to say “Ask Main.” Requests that need Main's tools use its regular intake and appear there with their results. Main can coordinate under its normal permissions, approvals, and stop rules. A feasibility question doesn't approve a change. For slow work, Tot gives a short acknowledgement at a pause, then speaks meaningful verified updates and the result.
- Ask which projects are registered to hear the host’s project list. A clear request like “Ask Calendar to fix the date picker” can go straight to that registered project bot. If the project name matches more than one checkout, Tot asks which one.
- Ask what an exact Tot version changed to hear its published release notes. This read-only lookup does not wait for Main. If the release cannot be verified, Tot says so.
- Plain questions about today's date or the time use Tot's host clock. Tot identifies the host's time zone unless you name a supported zone such as UTC. Live Voice does not receive the device's location or time zone. Name a city for a forecast if Tot does not know which one you mean.
- Say “Put that in Main chat” to share a finished call-only answer without asking for it again. If the request already went through Main, its answer is already there and isn't posted twice.
- GPT-Live is asked to listen without interjections and let you finish your thought. The model decides when to speak. A pause does not stop the waveform or mean a reply is coming. You can keep talking or interrupt to correct something.
- Results are spoken like a person, not read from the chat. Tot leads with the outcome in a sentence or two and keeps facts that change the answer or what you do next: status, versions, numbers, risks, blockers, caveats or a decision you need to make. Project detail stays in its project conversation. If you ask for details, Tot explains more aloud.
- A finished weather card is spoken as a short summary with any alert.
- Tot never grants approvals or reads their controls aloud. Answer any permission request in the conversation where it was raised.
- A project handoff is confirmed once the project bot accepts it. That does not mean a worker started or finished. If delivery can’t be confirmed, Tot says so and does not resend automatically. When the bot’s final answer is available during the call, Tot speaks it once at the next pause. You can follow the project in Channels after the call.
- When you start a call after a break of 30 minutes or more, Tot opens with a short greeting using your saved name if available. If you speak first, Tot answers you instead. Wake uses the latest exchanges and pending requests in this call only. New calls do not send earlier call transcripts or Main history as opening context.

### What the call and Main show

The call keeps spoken turns in order, even when caption fragments arrive late or repeat. Partial captions are visible while you talk. Non-speech markers, such as a transcribed sigh, are not treated as words. The call keeps settled exchanges separate from Main. Words captured just before End can appear in the overview, but are not dispatched as a new request.

At the end, Tot asks Main’s selected text model to synthesize the recent captured turns into a short overview, decisions, takeaways, and open items. This is a separate request with no tools or access to Main history. Tot filters suspected credentials before sending the text. It does not send audio, put the transcript in Main, or save the transcript for retry. The next real Main turn can use the posted overview as context.

If the selected provider cannot run the tool-free request or synthesis fails, the call-ended item says no overview was generated. Tot does not use excerpts as a fallback. If posting is interrupted, the host retries the same item in the original Main conversation without running the model again. The call can close while the host finishes. Main shows the result when ready. An OpenAI disconnect can leave the call snoozed for Wake without posting or repeating work.

## Snooze

On desktop and iPhone, a GPT-Live call snoozes after about 2 minutes without your words or Tot's speech, even while a lookup or project bot is still working. It never snoozes while Tot is speaking or you're mid-sentence.

- Snoozed, the host closes its GPT-Live session and the app stops capturing your microphone. The card shows **Snoozed · Mic off**. A snoozed call isn't connected to OpenAI and isn't billed.
- Results that arrive while snoozed stay with the call or project, and the card shows **Result ready**.
- If Tot can’t confirm it spoke a reply, select **Retry audio** in the notice, or select **Wake** after the call snoozes. This asks Voice to speak the same verified reply without resending the task. A failed readback doesn’t start another paid session on its own.
- **Speak when ready:** when a request from this call finishes, Tot reconnects briefly with your microphone still off, speaks the result once, and snoozes again after the audio has played out. The card shows **Speaking a result · Mic off**. That short connection is billed. Progress updates, other chats and retries never reconnect. If the result can't be spoken, it stays ready for Wake. The end of playback is estimated from the audio sent; GPT-Live reports no playback timing.
- **Wake** starts a fresh GPT-Live session with the call's last few exchanges and any requests still in progress. It doesn't send earlier requests again, and it speaks any ready result once. Selecting Wake while a result is being announced turns that connection into the call.
- **End** while snoozed finishes the call without reopening the audio connection.

## Use your own OpenAI API key

Live Voice uses your own OpenAI project API key for either model. The project needs access to the selected API and model, and Realtime also uses the configured transcription model. ChatGPT subscriptions and Codex sign-in don't provide this key or guarantee model access. [OpenAI project model permissions](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform), [ChatGPT and API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)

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

Open **Settings → Providers → Live Voice** on Rune desktop or iPhone to choose **GPT-Live 1.1** (`gpt-live-1.1`) or **GPT-Realtime 2.1** (`gpt-realtime-2.1`). The choice is saved on the host and applies to new calls on both devices. An open or snoozed call keeps the model it started with. Switching models doesn't change the key or your chat model.

**Use host default** is the initial setting. It uses GPT-Live 1.1 unless the host has configured `TOT_OPENAI_VOICE_ENGINE` or `TOT_OPENAI_VOICE_MODEL`. Use this setting to restore existing environment overrides after comparing models. Realtime uses `gpt-transcribe` unless `TOT_OPENAI_VOICE_TRANSCRIBE_MODEL` is set, and doesn't support snooze. A call uses one engine and one paid session at a time. Tot never falls back from one engine to the other. [GPT-Live 1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1), [GPT-Realtime 2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)

GPT-Live decides when to speak from continuous input audio. Its WebSocket has no per-reply completion or interruption event. Tot queues the PCM in order and uses transcript offsets for chat, not as playback markers. Realtime has separate voice activity, response completion, and cancellation events. OpenAI recommends WebRTC for new voice integrations. Tot's host-mediated WebSocket keeps its current native audio path and the API key on the host. [OpenAI GPT-Live migration guide](https://developers.openai.com/api/docs/guides/live-migration), [OpenAI WebSocket guide](https://developers.openai.com/api/docs/guides/voice-websockets), [OpenAI Realtime conversations guide](https://developers.openai.com/api/docs/guides/realtime-conversations)

On Realtime, Tot routes lookups as soon as their final transcript is ready in spoken order. A lookup can run while an earlier reply is pending or playing. Tot waits for a quiet gap to speak and leads with the answer when it is ready. If a lookup takes longer, Tot can give one short progress update without repeating it on nearby turns. Cutting off that update does not discard the answer.

## Usage

GPT-Live bills by call duration, per second, not by token. The active rate covers the whole connected time: speech, silence and time spent waiting for a lookup. Muting your microphone doesn't pause billing. OpenAI's lower standby rate applies only to WebRTC sessions; Tot connects from the host over WebSocket, so it doesn't apply. That's why a quiet call snoozes on desktop and iPhone. [GPT-Live costs](https://developers.openai.com/api/docs/guides/voice-latency-cost), [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

Tot doesn't ask OpenAI to store call recordings (`store: false`).

The selected Tot chat provider separately handles each request GPT-Live hands to Main Tot, and its tools. Project bots and workers still use their configured providers. Conversational replies on the call don't use the chat provider. The post-call overview uses a separate text request. Voice does not change the selected chat model, skip approvals, or add provider quota.

On a development host, `TOT_HARNESS_PERFORMANCE=1` records one numeric `tot.voice.usage` event per GPT-Live session from OpenAI's final duration snapshot (`seconds`, `activeSeconds`, `pausedSeconds`). These omit audio, text, IDs and keys. These events are observations, not a billing statement or a measure of your remaining allowance.

## Limitations

- Web and PWA clients don't support Live Voice.
- On Linux, Rune uses the current default desktop microphone and output through PipeWire's PulseAudio service or PulseAudio when available. It falls back to ALSA without a desktop audio server.
- Rune filters low-frequency rumble from call input. This does not remove nearby voices or replace hardware echo cancellation. iPhone keeps its built-in voice processing.
- To interrupt Tot, start talking. With GPT-Live, the host waits for words that overlap the current reply before clearing queued playback. Noise annotations and matching speaker echoes do not count as caller words. With Realtime on iPhone, the host waits for transcribed words instead of stopping at the first activity cue. If transcription arrives after you pause, the interruption can take longer. **Mute** silences only your microphone.
- Desktop audio has no echo cancellation. While Tot speaks, Rune holds microphone audio back and listens locally for voiced speech. If your voice stays about 10 dB louder than Tot's echo for a fifth of a second, Rune opens the microphone with your first words. That local cue alone does not stop GPT-Live. Loud external speakers can still mask your voice. Try headphones or lower the volume.
- The iPhone app has no settings field for the key. Set the key on the host.
