@main
struct DictationWakeLockChecks {
    @MainActor
    static func main() {
        var disabled = false
        var changes: [Bool] = []
        let timer = DictationWakeLock.IdleTimer(read: { disabled }, write: {
            disabled = $0
            changes.append($0)
        })
        let mainChat = DictationWakeLock(timer: timer)
        var channelChat: DictationWakeLock? = DictationWakeLock(timer: timer)

        mainChat.update(recording: false, foreground: true)
        mainChat.update(recording: true, foreground: false)
        precondition(changes.isEmpty, "Preparation and inactive recording leave auto-lock alone")

        mainChat.update(recording: true, foreground: true)
        precondition(disabled, "Foreground recording disables auto-lock")
        mainChat.update(recording: true, foreground: false)
        precondition(!disabled, "Becoming inactive restores auto-lock")
        mainChat.update(recording: true, foreground: true)
        precondition(disabled, "Returning active during recording disables auto-lock again")
        mainChat.update(recording: false, foreground: true)
        precondition(!disabled, "Finishing capture restores auto-lock before transcription")
        mainChat.update(recording: false, foreground: false)
        precondition(changes == [true, false, true, false], "Repeated cleanup does not write the timer")

        mainChat.update(recording: true, foreground: true)
        channelChat?.update(recording: true, foreground: true)
        mainChat.update(recording: false, foreground: true)
        precondition(disabled, "Ending one recording does not release another owner's hold")
        channelChat = nil
        precondition(!disabled, "Teardown of the last owner restores auto-lock")

        disabled = true
        changes.removeAll()
        mainChat.update(recording: true, foreground: true)
        mainChat.update(recording: false, foreground: false)
        precondition(disabled && changes.isEmpty, "A pre-existing disabled idle timer is left untouched")
        print("Dictation wake lock lifecycle checks passed.")
    }
}
