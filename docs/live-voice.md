# Live Voice

Live Voice lets you talk with the main Tot chat from Rune desktop or the iPhone app. The call is saved in the Main Tot conversation. Requests are handled in spoken order and the call reads back verified updates at a quiet gap. Clients never receive the OpenAI key: the Tot host holds the GPT-Live connection.

On Rune desktop, open the sidebar and select the phone beside **Tot chat** to start Live Voice. The microphone in the composer is for dictation instead.

## Dictate a draft

[On-device dictation](dictation.md) adds text to your editable draft without starting a call or sending the recording to a service. Dictation and Live Voice have separate setup.

## How Tot talks on a call

Live Voice uses OpenAI's GPT-Live 1.1 (`gpt-live-1.1`) with Marin, GPT-Live’s default voice. Realtime rollback keeps its own voice.

- GPT-Live answers ordinary conversation, general explanations and follow-ups grounded in the call or recent context without starting a Main Tot turn. Your saved preferred name wins over a formal name. If Tot has no name for you, it asks what to call you.
- Ask which projects are registered to hear the host’s project list. A clear request like “Ask Calendar to fix the date picker” goes straight to that registered project bot, with your words preserved in Main Tot. If the project name matches more than one checkout, Tot asks which one. Requests that need more conversation context, a lookup, or other tools still go through Main Tot. All routes keep the existing permissions and stop rules.
- GPT-Live is asked to listen without interjections and let you finish your thought. The model decides when to speak. The call says **Waiting for a reply** after it hears your words and before reply audio arrives. You can keep talking or interrupt to correct something.
- Results are spoken like a person, not read from the chat. Tot leads with the outcome in a sentence or two and keeps facts that change the answer or what you do next: status, versions, numbers, risks, blockers, caveats or a decision you need to make. Supporting detail stays in the chat. If you ask for details, Tot explains more aloud.
- A finished weather card is spoken as a short summary with any alert.
- Tot asks you to use the chat only for a permission request or question that holds that request. Approvals stay in the chat; Tot never reads their controls.
- A project handoff is confirmed once the project bot accepts it. That does not mean a worker started or finished. If delivery can’t be confirmed, Tot says so and does not resend automatically. When the bot’s answer arrives in chat, Tot speaks it once at the next pause.
- When you start a call after a break of 30 minutes or more, Tot opens with a short greeting using your saved name if available. If you speak first, Tot answers you instead. A quick return or Wake can use the latest exchanges in that same Main Tot conversation, including a posted project reply. Old chat is not sent as opening context, and Tot doesn’t greet again or resubmit earlier requests.

### What the chat shows

GPT-Live sends your words as timed fragments, not finished turns. Tot groups them into one message per spoken thought, across a thinking pause or a quick "mm-hmm" from Tot. A message is saved when GPT-Live answers or hands the request to Main Tot, never just because you went quiet. Late or repeated fragments land in the right message once.

- A request handed to Main Tot is saved as your message, and Main Tot's reply follows as usual. A request sent directly to a project is saved without starting a Main Tot reply.
- A conversational exchange is saved as your message and Tot's spoken reply. No Main Tot reply is generated for it.
- Words you say just before ending the call are saved, but not acted on.

## Snooze

On desktop and iPhone, a GPT-Live call snoozes after about 2 minutes without your words or Tot's speech, even while Main Tot or a project bot is still working. It never snoozes while Tot is speaking or you're mid-sentence.

- Snoozed, the host closes its GPT-Live session and the app stops capturing your microphone. The card shows **Snoozed · Mic off**. A snoozed call isn't connected to OpenAI and isn't billed.
- Results that arrive while snoozed stay in the chat, and the card shows **Result ready**.
- If Tot can’t confirm a readback, select **Try reading again** during the call or **Wake** after it snoozes. This asks Voice to speak the same verified reply without resending the task. A failed readback doesn’t start another paid session on its own.
- **Speak when ready:** when a request from this call finishes, Tot reconnects briefly with your microphone still off, speaks the result once, and snoozes again after the audio has played out. The card shows **Speaking a result · Mic off**. That short connection is billed. Progress updates, other chats and retries never reconnect. If the result can't be spoken, it stays ready for Wake. The end of playback is estimated from the audio sent; GPT-Live reports no playback timing.
- **Wake** starts a fresh GPT-Live session with the call's last few exchanges and any requests still in progress. It doesn't send earlier requests again, and it speaks any ready result once. Selecting Wake while a result is being announced turns that connection into the call.
- **End** while snoozed removes the card without connecting.

## Use your own OpenAI API key

Live Voice uses your own OpenAI API key (BYOK). The key needs access to GPT-Live (`gpt-live-1.1`).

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

The default is GPT-Live 1.1 (`gpt-live-1.1`) over the host's GPT-Live WebSocket, with the Marin voice. `TOT_OPENAI_VOICE_MODEL` overrides the model and must name a GPT-Live model.

To roll back to the previous Realtime engine, set `TOT_OPENAI_VOICE_ENGINE=realtime` on the host and restart it. It uses `gpt-realtime-2.1` and `gpt-transcribe`, overridable with `TOT_OPENAI_VOICE_MODEL` and `TOT_OPENAI_VOICE_TRANSCRIBE_MODEL`, and behaves as in Tot 1.8.0, without snooze. A call uses one engine and one paid session at a time. Tot never falls back from one engine to the other.

GPT-Live decides when to speak from continuous input audio. Its WebSocket has no per-reply completion or interruption event. Tot queues the PCM in order and uses transcript offsets for chat, not as playback markers. Realtime rollback has separate VAD, response completion, and cancellation events. OpenAI recommends WebRTC for new voice integrations. Tot's host-mediated WebSocket keeps its current native audio path and the API key on the host. [OpenAI GPT-Live migration guide](https://developers.openai.com/api/docs/guides/live-migration), [OpenAI WebSocket guide](https://developers.openai.com/api/docs/guides/voice-websockets), [OpenAI Realtime conversations guide](https://developers.openai.com/api/docs/guides/realtime-conversations)

## Usage

GPT-Live bills by call duration, per second, not by token. The active rate covers the whole connected time: speech, silence and time spent waiting for Main Tot. Muting your microphone doesn't pause billing. OpenAI's lower standby rate applies only to WebRTC sessions; Tot connects from the host over WebSocket, so it doesn't apply. That's why a quiet call snoozes on desktop and iPhone. [GPT-Live costs](https://developers.openai.com/api/docs/guides/voice-latency-cost), [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

Tot doesn't ask OpenAI to store call recordings (`store: false`).

The selected Tot chat provider separately handles each request GPT-Live hands to Main Tot, and its tools. Project bots and workers still use their configured providers. Conversational replies on the call don't use the chat provider. Voice does not change the selected chat model, skip approvals, or add provider quota.

On a development host, `TOT_HARNESS_PERFORMANCE=1` records one numeric `tot.voice.usage` event per GPT-Live session from OpenAI's final duration snapshot (`seconds`, `activeSeconds`, `pausedSeconds`). These omit audio, text, IDs and keys. These events are observations, not a billing statement or a measure of your remaining allowance.

## Limitations

- Web and PWA clients don't support Live Voice.
- On Linux, Rune uses the current default desktop microphone and output through PipeWire's PulseAudio service or PulseAudio when available. It falls back to ALSA without a desktop audio server.
- Rune filters low-frequency rumble from call input. This does not remove nearby voices or replace hardware echo cancellation. iPhone keeps its built-in voice processing.
- To interrupt Tot, start talking. GPT-Live decides when to yield. Any speech already in the device's queue can finish playing. Tot does not clear that queue based on late captions or a pause in audio packets. **Mute** silences only your microphone. Tot keeps speaking, and anything you said before muting is still sent. On iPhone, iOS voice processing helps keep speaker audio out of the microphone.
- Desktop audio has no echo cancellation. While Tot speaks, Rune keeps the microphone from the host and listens locally for voiced speech. Short noises such as coughs, taps and clicks don't count. If your voice stays about 10 dB louder than Tot's echo for a fifth of a second, Rune opens the microphone with your first words, and GPT-Live decides whether to yield. Rune doesn't stop Tot on that local cue alone. On loud external speakers, Tot's echo can mask your voice and Tot keeps talking. Use headphones, lower the volume, or end the call. Desktop echo cancellation is a separate follow-up; it hasn't been added or validated.
- The iPhone app has no settings field for the key. Set the key on the host.
