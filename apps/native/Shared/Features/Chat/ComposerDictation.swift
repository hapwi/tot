import AVFAudio
import Observation
import Speech
import SwiftUI

/// Apple supplies the language model. The recording is temporary and never enters the attachment queue.
@MainActor @Observable
final class ComposerDictation {
    enum Phase { case idle, preparing, recording, transcribing }
    private(set) var phase = Phase.idle
    var notice: String?
    private var operation: Task<Void, Never>?
    private var sessionID: UUID?
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var ownsAudioSession = false
    private var transcriber: SpeechTranscriber?
    private var insert: ((String) -> Void)?
    private var completion: Animation?

    /// `completion` animates the transcript and the return to the editor as one transaction,
    /// so the composer's height and the transcript inset move together.
    func start(completion: Animation?, insert: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        let id = UUID()
        sessionID = id
        self.insert = insert
        self.completion = completion
        notice = nil
        phase = .preparing
        operation = Task {
            do {
                guard SpeechTranscriber.isAvailable else {
                    throw TotError.message("On-device dictation is unavailable on this iPhone.")
                }
                var language: Locale?
                for identifier in Locale.preferredLanguages {
                    if let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) {
                        language = supported
                        break
                    }
                }
                guard let language else { throw TotError.message("On-device dictation is unavailable for your preferred languages.") }
                try Task.checkCancellation()
                guard await AVAudioApplication.requestRecordPermission() else {
                    throw TotError.message("Allow microphone access for Tot in iPhone Settings to dictate.")
                }
                try Task.checkCancellation()
                let module = SpeechTranscriber(locale: language, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
                if let download = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                    try await download.downloadAndInstall()
                }
                try Task.checkCancellation()
                let session = AVAudioSession.sharedInstance()
                // Let iOS choose an input, including a hands-free Bluetooth microphone. Do not
                // force the speaker or try to take a car microphone that iOS hasn't routed to Tot.
                try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothHFP, .mixWithOthers])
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
                self.recorder = recorder
                guard recorder.record() else { throw TotError.message("The microphone could not start. Try again.") }
                transcriber = module
                phase = .recording
                try await Task.sleep(for: .seconds(300))
                finish()
            } catch {
                guard sessionID == id, !Task.isCancelled else { return }
                cancel()
                notice = error.localizedDescription
            }
        }
    }

    func finish() { finish(emptyMessage: "No speech detected. Check the microphone and try again.") }

    func inputRouteChanged() {
        guard phase == .recording else { return }
        let session = AVAudioSession.sharedInstance()
        // If iOS switched to another usable microphone, leave the recording alone.
        guard session.currentRoute.inputs.isEmpty || recorder?.isRecording != true else { return }
        finish(emptyMessage: "Dictation stopped when the microphone became unavailable. Try again with the current audio connection.")
    }

    private func finish(emptyMessage: String) {
        guard phase == .recording, let url = recordingURL, let module = transcriber, let id = sessionID else { return }
        guard let recorder, !recorder.isRecording || recorder.currentTime >= 0.1 else {
            cancel()
            notice = emptyMessage
            return
        }
        operation?.cancel()
        stopMicrophone()
        phase = .transcribing
        operation = Task {
            do {
                let text = try await Self.transcribe(url, with: module)
                guard sessionID == id else { return }
                withAnimation(completion) {
                    if !text.isEmpty { insert?(text) }
                    cancel()
                }
                if text.isEmpty { notice = emptyMessage }
            } catch {
                guard sessionID == id, !Task.isCancelled else { return }
                cancel()
                notice = error.localizedDescription
            }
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

    func cancel() {
        sessionID = nil
        operation?.cancel()
        operation = nil
        stopMicrophone()
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
        recordingURL = nil
        transcriber = nil
        insert = nil
        completion = nil
        phase = .idle
    }

    private func stopMicrophone() {
        recorder?.stop()
        recorder = nil
        if ownsAudioSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsAudioSession = false
        }
    }
}
