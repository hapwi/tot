import AVFAudio
import Observation
import Speech
import SwiftUI
import UIKit

/// Apple supplies the language model. The recording is temporary and never enters the attachment queue.
@MainActor @Observable
final class ComposerDictation: NSObject, AVAudioRecorderDelegate {
    enum Phase { case idle, preparing, recording, transcribing }

    enum Notice {
        case missingModel
        case message(String)

        var text: String {
            switch self {
            case .missingModel:
                "Download the speech model from Apple before dictating. Dictation audio stays on this iPhone."
            case .message(let text):
                text
            }
        }

        var offersDownload: Bool {
            if case .missingModel = self { return true }
            return false
        }
    }
    private(set) var phase = Phase.idle {
        didSet { updateDisplay() }
    }
    private static let idleTimer = DictationWakeLock.IdleTimer(
        read: { UIApplication.shared.isIdleTimerDisabled },
        write: { UIApplication.shared.isIdleTimerDisabled = $0 }
    )
    @ObservationIgnored private lazy var wakeLock = DictationWakeLock(timer: Self.idleTimer)
    private var sceneIsActive = false
    private var audioObservers: [NSObjectProtocol] = []
    var notice: Notice?
    private var operation: Task<Void, Never>?
    private var sessionID: UUID?
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var ownsAudioSession = false
    private var transcriber: SpeechTranscriber?
    private var insert: ((String) -> Void)?
    #if DEBUG
    private var previewText: String?

    func startPreview(text: String, insert: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        self.insert = insert
        previewText = text
        phase = .recording
    }
    #endif

    func start(insert: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        let id = UUID()
        sessionID = id
        self.insert = insert
        notice = nil
        phase = .preparing
        operation = Task { [weak self] in
            do {
                let module = try await Self.speechModule()
                let status = await AssetInventory.status(forModules: [module])
                try Task.checkCancellation()
                guard let self, sessionID == id else { return }
                if status == .unsupported {
                    throw TotError.message("On-device dictation is unavailable for your preferred languages.")
                }
                guard status == .installed else {
                    cancel()
                    notice = .missingModel
                    return
                }
                guard await AVAudioApplication.requestRecordPermission() else {
                    throw TotError.message("Allow microphone access for Tot in iPhone Settings to dictate.")
                }
                try Task.checkCancellation()
                guard sessionID == id else { return }
                let session = AVAudioSession.sharedInstance()
                // Interrupt media while recording and let iOS route the microphone, including Bluetooth hands-free.
                try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothHFP])
                do {
                    try session.setActive(true)
                } catch {
                    throw TotError.message("The microphone is busy or unavailable. Finish any call or Siri request and try again.")
                }
                ownsAudioSession = true
                guard session.isInputAvailable else {
                    throw TotError.message("iOS hasn’t made a microphone available to Tot. Try the iPhone microphone or a headset that supports calls.")
                }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("tot-dictation-" + id.uuidString + ".caf")
                recordingURL = url
                let recorder = try AVAudioRecorder(url: url, settings: [
                    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000,
                    AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16
                ])
                recorder.isMeteringEnabled = true
                recorder.delegate = self
                self.recorder = recorder
                guard recorder.record(forDuration: 300) else { throw TotError.message("The microphone could not start. Try again.") }
                transcriber = module
                observeAudioSession(session, id: id)
                phase = .recording
            } catch {
                guard let self, sessionID == id, !Task.isCancelled else { return }
                fail(error.localizedDescription)
            }
        }
    }

    func prepareSpeechModel() {
        guard phase == .idle else { return }
        let id = UUID()
        sessionID = id
        notice = nil
        phase = .preparing
        operation = Task { [weak self] in
            do {
                let module = try await Self.speechModule()
                try Task.checkCancellation()
                if let download = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                    try Task.checkCancellation()
                    try await download.downloadAndInstall()
                }
                let status = await AssetInventory.status(forModules: [module])
                try Task.checkCancellation()
                guard let self, sessionID == id else { return }
                cancel()
                notice = status == .installed
                    ? .message("The speech model is ready. Tap Dictate to start recording.")
                    : .message("The speech model isn’t ready yet. Try again in a moment.")
            } catch {
                guard let self, sessionID == id, !Task.isCancelled else { return }
                fail("Couldn’t prepare the speech model. Check your connection and try again.")
            }
        }
    }

    private static func speechModule() async throws -> SpeechTranscriber {
        guard SpeechTranscriber.isAvailable else {
            throw TotError.message("On-device dictation is unavailable on this iPhone.")
        }
        for identifier in Locale.preferredLanguages {
            if let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) {
                return SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
            }
        }
        throw TotError.message("On-device dictation is unavailable for your preferred languages.")
    }

    func sceneChanged(_ phase: ScenePhase) {
        sceneIsActive = phase == .active
        if phase == .background { cancel() }
        else { updateDisplay() }
    }

    private func updateDisplay() {
        wakeLock.update(recording: phase == .recording, foreground: sceneIsActive)
    }

    private func observeAudioSession(_ session: AVAudioSession, id: UUID) {
        let center = NotificationCenter.default
        audioObservers = [
            center.addObserver(forName: AVAudioSession.didBecomeInactiveNotification, object: session, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard self?.sessionID == id else { return }
                    self?.finish()
                }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard self?.sessionID == id else { return }
                    self?.inputRouteChanged()
                }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard self?.sessionID == id else { return }
                    self?.fail("Dictation stopped because iOS restarted audio. Try again.")
                }
            },
        ]
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        recordingEnded(recorder.url, failure: flag ? nil : "The microphone stopped recording. Try again.")
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: (any Error)?) {
        recordingEnded(recorder.url, failure: error?.localizedDescription ?? "The microphone stopped recording. Try again.")
    }

    private nonisolated func recordingEnded(_ url: URL, failure: String?) {
        Task { @MainActor [weak self] in
            guard let self, phase == .recording, recordingURL == url else { return }
            if let failure { fail(failure) }
            else { finish() }
        }
    }

    func finish() {
        #if DEBUG
        if let previewText {
            complete(previewText)
            return
        }
        #endif
        finish(emptyMessage: "No speech detected. Check the microphone and try again.")
    }

    private func inputRouteChanged() {
        guard phase == .recording else { return }
        let session = AVAudioSession.sharedInstance()
        // If iOS switched to another usable microphone, leave the recording alone.
        guard session.currentRoute.inputs.isEmpty || recorder?.isRecording != true else { return }
        finish(emptyMessage: "Dictation stopped when the microphone became unavailable. Try again with the current audio connection.")
    }

    private func finish(emptyMessage: String) {
        guard phase == .recording, let url = recordingURL, let module = transcriber, let id = sessionID else { return }
        guard let recorder, !recorder.isRecording || recorder.currentTime >= 0.1 else {
            fail(emptyMessage)
            return
        }
        phase = .transcribing
        stopMicrophone()
        operation = Task { [weak self] in
            do {
                let text = try await Self.transcribe(url, with: module)
                guard let self, sessionID == id else { return }
                complete(text)
                if text.isEmpty { notice = .message(emptyMessage) }
            } catch {
                guard let self, sessionID == id, !Task.isCancelled else { return }
                fail(error.localizedDescription)
            }
        }
    }

    private func complete(_ text: String) {
        // Reveal the draft and its controls in their final layout, without springing the toolbar into place.
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            if !text.isEmpty { insert?(text) }
            cancel()
        }
    }

    /// Scale the recorder's decibel reading into a useful range for quiet and conversational speech.
    func microphoneLevel() -> CGFloat {
        guard let recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        return CGFloat(min(1, max(0, (recorder.averagePower(forChannel: 0) + 55) / 50)))
    }

    static func transcribe(_ url: URL, with module: SpeechTranscriber) async throws -> String {
        let analyzer = SpeechAnalyzer(modules: [module])
        let results = module.results
        return try await withTaskCancellationHandler {
            try await analyzer.start(inputAudioFile: AVAudioFile(forReading: url), finishAfterFile: true)
            var segments: [String] = []
            for try await result in results {
                segments.append(String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return segments.filter { !$0.isEmpty }.joined(separator: " ")
        } onCancel: { Task { await analyzer.cancelAndFinishNow() } }
    }

    private func fail(_ message: String) {
        cancel()
        notice = .message(message)
    }

    func cancel() {
        notice = nil
        phase = .idle
        sessionID = nil
        operation?.cancel()
        operation = nil
        stopMicrophone()
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
        recordingURL = nil
        transcriber = nil
        insert = nil
        #if DEBUG
        previewText = nil
        #endif
    }

    isolated deinit {
        operation?.cancel()
        stopMicrophone()
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
    }

    private func stopMicrophone() {
        audioObservers.forEach { NotificationCenter.default.removeObserver($0) }
        audioObservers.removeAll()
        recorder?.delegate = nil
        recorder?.stop()
        recorder = nil
        if ownsAudioSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsAudioSession = false
        }
    }
}

extension EnvironmentValues {
    @Entry var chatCovered = false
}

struct ComposerDictationLifecycle: ViewModifier {
    @Environment(\.scenePhase) private var scene
    @Environment(\.chatCovered) private var chatCovered
    let dictation: ComposerDictation
    var covered = false

    func body(content: Content) -> some View {
        content
            .onChange(of: scene, initial: true) { _, phase in dictation.sceneChanged(phase) }
            .onChange(of: covered || chatCovered) { _, hidden in if hidden { dictation.cancel() } }
            .onDisappear { dictation.cancel() }
            .alert(
                "Dictation",
                isPresented: Binding(
                    get: { dictation.notice != nil },
                    set: { if !$0 { dictation.notice = nil } }
                ),
                presenting: dictation.notice
            ) { notice in
                if notice.offersDownload {
                    Button("Download speech model") { dictation.prepareSpeechModel() }
                    Button("Not now", role: .cancel) {}
                } else {
                    Button("OK", role: .cancel) {}
                }
            } message: { notice in
                Text(notice.text)
            }
    }
}
