# On-device dictation

The composer microphone records a draft. **Finish dictation** transcribes it on the device and adds the words to the end of your existing draft. **Cancel dictation** discards the recording. Tot does not send the draft until you choose **Send**. Dictation does not use the Tot host, the Live Voice key, or a cloud fallback. Starting a chat session and sending a message still use your Tot connection.

## Set up on macOS or Linux

1. Click the microphone in the composer and choose **Download**, or open **Settings › General › Dictation** and choose **Download model**.
2. Tot downloads the English speech model once (731 MB) and checks its size and SHA-256 before installing it. You can cancel and retry. Setup leaves the microphone off.
3. Click the microphone again to dictate. Words appear as you speak. Finish to append them to the draft, or cancel to keep the draft unchanged.

The desktop app includes [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) and downloads [Parakeet Unified English 0.6B Q8_0 from Handy Computer](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf), a conversion of NVIDIA’s model under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Existing local whisper.cpp 1.9.6 installations with `ggml-base.en.bin` still work without the download. Whisper transcribes at Finish and has no live preview.

On macOS, allow Tot to use the microphone under **System Settings › Privacy & Security › Microphone**. On Linux, Tot uses your default PipeWire or PulseAudio input, with ALSA as a fallback. The workspace keeps the existing chat and microphone permissions. Transcription itself does not require an internet connection after setup.

**Remove filler words** is off by default. Turn it on in **Settings › General › Dictation** to clean up English dictation on this device. If you enabled **Trim leading hesitations**, the same switch now covers the whole recording. The live preview stays verbatim. On Finish, “Um, can you uh check that?” becomes “Can you check that?” Tot leaves your existing draft alone and keeps phrases such as “like” and “you know”. Turn cleanup off for literal transcription, especially when dictating names or code.

## Set up on iPhone

Dictation uses Apple's on-device Speech framework. If the model for your preferred supported language is missing, **Dictate** offers **Download speech model** before asking for microphone permission. This downloads the model from Apple without opening the microphone. After Tot reports the model is ready, tap **Dictate** again to record. If the device or language cannot use on-device recognition, dictation is unavailable.

## What to expect

Tot Speech processes audio in memory. It starts buffering when the microphone opens, including while the model loads. It filters high-frequency noise on higher-rate inputs and processes 80 ms audio blocks as you speak. Finish cuts off new audio immediately and lets the recognizer complete the last words. The engine keeps model weights available for 90 seconds after dictation, with a fresh recognition session for each draft. Recognition speed varies with your device and other running workloads. Review names and code before sending.
