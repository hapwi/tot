# On-device dictation

The composer microphone records a draft. **Finish dictation** transcribes it on the device and adds the words to the end of your existing draft. **Cancel dictation** discards the recording. Tot does not send the draft until you choose **Send**. Dictation does not use the Tot host, the Live Voice key, or a cloud fallback. Starting a chat session and sending a message still use your Tot connection.

## Set up on macOS or Linux

Tot does not bundle or download the desktop speech runtime or its model. Until both are available, **Dictate** reports what is missing before it requests microphone access.

1. Open **Settings › General › Dictation** on the device where you will record. Note the folder shown there.
2. Obtain [whisper.cpp 1.9.6](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) for this computer's operating system and architecture. If your platform has no matching binary, follow [the upstream build instructions](https://github.com/ggml-org/whisper.cpp/tree/v1.9.6#quick-start). Place the executable named `whisper-cli` in the dictation folder, with its runtime libraries available as required by your build. The executable needs permission to run. Only use a runtime you trust. Tot executes it locally without launching a shell.
3. Download [the English Whisper base model](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base.en.bin), about 142 MiB. Put it in the same folder with the exact filename `ggml-base.en.bin`. Its published SHA-256 is `a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002`.
4. Choose **Check files**. Tot checks for the executable and the model file. It verifies the executable version before opening the microphone. If it cannot run the model or decode the recording, it reports an error and leaves the existing draft intact.

On macOS, allow Tot to use the microphone under **System Settings › Privacy & Security › Microphone**. On Linux, Tot uses your default PipeWire or PulseAudio input, with ALSA as a fallback. The workspace keeps the existing chat and microphone permissions. Transcription itself does not require an internet connection after setup.

**Trim leading hesitations** is off by default. Turn it on to remove an opening "um" or "uh" when the model marks it as a pause. Tot does not rewrite sentences, remove interior words like "like" or "you know", or edit text already in the draft. Names, quoted text and transcription mistakes can still need a manual edit.

## Set up on iPhone

Dictation uses Apple's on-device Speech framework. If the model for your preferred supported language is missing, **Dictate** offers **Download speech model** before asking for microphone permission. This downloads the model from Apple without opening the microphone. After Tot reports the model is ready, tap **Dictate** again to record. If the device or language cannot use on-device recognition, dictation is unavailable.

## What to expect

The desktop app keeps the recording in memory and passes it to whisper.cpp over a local pipe. It starts the model when you finish, so the wait includes loading the model and recognizing the full clip. The upstream estimate for the base model is about 388 MB of memory. CPU, GPU support in your runtime build, recording length and background work affect latency. Expect transcription mistakes with names, code, background noise or speech outside the selected English model. Review the draft before sending it.

[whisper.cpp](https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/LICENSE) and the [Whisper weights](https://github.com/openai/whisper#license) use the MIT license. Tot's installer does not redistribute either component. Apple's iPhone assets are managed by the system and are not redistributed by Tot.
