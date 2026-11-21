import AVFAudio
import Observation

@MainActor @Observable
final class VoiceMode: NSObject, AVSpeechSynthesizerDelegate {
    enum Presentation { case closed, expanded, minimized }

    private(set) var presentation: Presentation = .closed
    private(set) var muted = false
    private(set) var messageID: String?
    private(set) var caption = ""
    private var spoken: String?
    private var utteranceID: ObjectIdentifier?
    @ObservationIgnored private weak var store: TotStore?
    @ObservationIgnored private let dictation = ComposerDictation()
    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private var capture: Task<Void, Never>?
    #if DEBUG
    private let previewAudio = ProcessInfo.processInfo.environment["TOT_UI_VOICE_MODE_FIXTURE"] == "1"
    #endif

    override init() {
        super.init()
        synthesizer.usesApplicationAudioSession = false
        synthesizer.delegate = self
    }

    var speaking: Bool { utteranceID != nil }
    var orbWorking: Bool { messageID != nil || speaking }
    var status: String {
        if speaking { return "Tot is speaking" }
        if messageID != nil { return "Waiting for Tot" }
        if dictation.phase == .transcribing { return "Transcribing" }
        if muted { return "Microphone muted" }
        if dictation.phase == .recording { return "Listening" }
        #if DEBUG
        if previewAudio { return "Listening" }
        #endif
        return "Getting ready"
    }

    func open(name: String, store: TotStore) {
        self.store = store
        if presentation == .closed {
            muted = false
            caption = "Hey \(name), what can I help with today?"
            spoken = caption
        }
        presentation = .expanded
        advance()
    }

    func minimize() {
        guard presentation == .expanded else { return }
        presentation = .minimized
        stopCapture()
        stopSpeaking()
    }

    func end() {
        presentation = .closed
        stopCapture()
        stopSpeaking()
        messageID = nil
        caption = ""
        spoken = nil
        store = nil
    }

    func toggleMute() {
        muted.toggle()
        if muted { stopCapture() }
        else { advance() }
    }

    func receive(_ reply: VoiceReply) {
        guard messageID != nil else { return }
        messageID = nil
        switch reply {
        case .message(let text, let awaitInput):
            caption = VoiceReply.excerpt(text)
            muted = muted || awaitInput
        case .notice(let text):
            caption = text
            muted = true
        }
        spoken = caption
        advance()
    }

    func interrupted() {
        guard dictation.phase != .idle else { return }
        stopCapture()
        muted = true
        caption = "Audio was interrupted. Unmute when you’re ready."
    }

    private func advance() {
        guard presentation == .expanded, utteranceID == nil, messageID == nil else { return }
        #if DEBUG
        if previewAudio { spoken = nil; return }
        #endif
        if let spoken {
            let utterance = AVSpeechUtterance(string: spoken)
            utteranceID = ObjectIdentifier(utterance)
            synthesizer.speak(utterance)
        } else if !muted && capture == nil {
            startCapture()
        }
    }

    private func startCapture() {
        guard let store else { return }
        dictation.start(completion: nil) { [weak self, weak store] text in
            guard let self, let store, self.presentation == .expanded, !self.muted else { return }
            do {
                self.messageID = try store.sendVoiceMessage(text)
                self.caption = text
            } catch {
                self.muted = true
                self.caption = error.localizedDescription
            }
        }
        capture = Task { [weak self] in await self?.listenForPause() }
    }

    private func listenForPause() async {
        let clock = ContinuousClock()
        var recordingBegan: ContinuousClock.Instant?
        var lastSpeech: ContinuousClock.Instant?
        var audibleSamples = 0
        while !Task.isCancelled {
            do { try await Task.sleep(for: .milliseconds(100)) }
            catch { return }
            if dictation.phase == .recording {
                let now = clock.now
                let start = recordingBegan ?? now
                recordingBegan = start
                // Require more than a single transient peak before treating a sound as a turn.
                if dictation.microphoneLevel() >= 0.28 {
                    audibleSamples += 1
                    if audibleSamples >= 2 { lastSpeech = now }
                } else if lastSpeech == nil {
                    audibleSamples = 0
                }
                if let lastSpeech, lastSpeech.duration(to: now) >= .milliseconds(1200) || start.duration(to: now) >= .seconds(45) {
                    dictation.finish()
                } else if lastSpeech == nil && start.duration(to: now) >= .seconds(60) {
                    muted = true
                    caption = "Microphone paused. Unmute to keep talking."
                    stopCapture()
                }
            } else if dictation.phase == .idle {
                capture = nil
                if let notice = dictation.notice {
                    caption = notice
                    muted = true
                }
                advance()
                return
            }
        }
    }

    private func stopCapture() {
        capture?.cancel()
        capture = nil
        dictation.cancel()
    }

    private func stopSpeaking() {
        // Keep a partly spoken reply available when the user reopens the session.
        utteranceID = nil
        synthesizer.stopSpeaking(at: .immediate)
    }

    private func speechEnded(_ id: ObjectIdentifier) {
        guard utteranceID == id else { return }
        utteranceID = nil
        spoken = nil
        advance()
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in self?.speechEnded(id) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            guard let self, self.utteranceID == id else { return }
            self.muted = true
            self.speechEnded(id)
        }
    }
}
