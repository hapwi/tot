# Live Voice

Live Voice lets you talk with the main Tot chat from Rune desktop or the iPhone app. The Tot host runs each call. It relays audio to the OpenAI Realtime API, sends each spoken request to the chat in order, and reads Tot's reply back. Clients never receive the OpenAI key.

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

## Limitations

- Web and PWA clients don't support Live Voice.
- On desktop, there is no echo cancellation. The microphone pauses while Tot speaks.
- The iPhone app has no settings field for the key. Set the key on the host.
