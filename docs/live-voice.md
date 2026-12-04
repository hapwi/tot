# Live Voice

Live Voice lets you talk with the main Tot chat from Rune desktop or the iPhone app. Every spoken turn goes to the same Main Tot conversation, in order and exactly once, and the call speaks Tot's new results as they arrive. Clients never receive the OpenAI key.

## How Tot talks on a call

- Tot speaks in the first person, in short sentences, without apologies, introductions or repeating your request.
- A bare greeting, audio check or thanks gets an immediate short reply, using the name Tot already has for you, if any. Tot's chat reply to that turn matches what it said aloud.
- If a request is still running about 1.6 seconds after Tot receives it, Tot says once that it's working on it. It doesn't claim the work started or finished.
- Each new result is recapped once. A project handoff is confirmed only after the project bot accepts it, using the bot's registered name.
- Follow-ups such as "what happened with that?" go to the same Main Tot conversation, which resolves them from its own history and tools. Recaps also quote up to three recent exchanges, starting with the last exchange in that chat, as context only.
- Starting a call sends no history to OpenAI and plays nothing until you speak.

Ask for a quick update or tell Tot what to do. When you ask it to start project work, Tot acknowledges you and sends the request through the project's bot. Tot confirms the handoff once the project bot accepts it, or tells you what's blocking it. Worker results and approvals still use the normal chat and project controls.

## Use your own OpenAI API key

Live Voice uses your own OpenAI API key (BYOK). The key needs access to the Realtime API.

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

The default models are `gpt-realtime-2.1` for the call and `gpt-transcribe` for transcription. `TOT_OPENAI_VOICE_MODEL` and `TOT_OPENAI_VOICE_TRANSCRIBE_MODEL` override them.

## Usage

OpenAI charges the voice API key for committed transcription and for Realtime speech. Short replies and recaps use supplied text only, without the microphone audio or prior Realtime turns. A recap includes at most three short recent exchanges. An open Realtime connection and silence rejected by voice detection are not billed as generated speech or committed transcription. A single Realtime session still has a 60-minute provider maximum. [Realtime cost guide](https://developers.openai.com/api/docs/guides/voice-latency-cost?voice-api=realtime), [Realtime sessions](https://developers.openai.com/api/docs/guides/realtime-conversations)

The selected Tot chat provider separately handles each spoken request and its tools. Project bots and workers still use their configured providers. Tot sends a shorter digest of recent outcomes with voice turns and can look up older work when needed. Voice does not change the selected chat model, skip approvals, or add provider quota.

Tot uses minimal reasoning on supported Realtime 2 models. The recap is grounded in complete sentences from the chat, up to 900 characters of source prose, then leaves the rest in chat. The first available sentence does not wait for a complete reply. If you want to try a lower-priced voice model, set `TOT_OPENAI_VOICE_MODEL=gpt-realtime-2.1-mini` on a development host. Check its voice and interruption behavior for your setup. Tot does not switch models automatically. [Realtime client events](https://developers.openai.com/api/reference/resources/realtime/client-events), [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

On a development host, `TOT_HARNESS_PERFORMANCE=1` records numeric `tot.voice.usage` events when OpenAI reports them. These show committed transcription seconds or tokens and readback input, cached input and output tokens. They omit audio, text, IDs and keys. These events are observations, not a billing statement or a measure of your remaining allowance.

## Limitations

- Web and PWA clients don't support Live Voice.
- On Linux, Rune uses the current default desktop microphone and output through PipeWire's PulseAudio service or PulseAudio when available. It falls back to ALSA without a desktop audio server.
- To interrupt Tot, start talking. **Mute** silences only your microphone. Tot keeps speaking, and anything you said before muting is still sent. On iPhone, iOS voice processing removes Tot's voice from the microphone, so you can talk over it at any time.
- Desktop audio has no echo cancellation. While Tot speaks, Rune keeps the microphone from the host and listens locally for voiced speech. Short noises such as coughs, taps and clicks don't interrupt Tot. If your voice stays about 10 dB louder than Tot's echo for a fifth of a second, Tot stops and the microphone opens, keeping your first words. With headphones or typical laptop speakers this works at a normal speaking voice. On loud external speakers, Tot's echo can mask your voice and Tot keeps talking. Use headphones, lower the volume, or end the call.
- The iPhone app has no settings field for the key. Set the key on the host.
