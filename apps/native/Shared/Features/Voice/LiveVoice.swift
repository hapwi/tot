#if os(iOS)
import AVFAudio
import AudioToolbox
import Foundation
import Observation
import UIKit

/// An isolated Live Voice call. The Tot host runs the call: it hears the caller
/// through OpenAI, hands off requests that need tools and reads the results back. The phone
/// streams audio and shows the host’s state.
@MainActor @Observable
final class LiveVoice {
    enum Phase: String {
        case connecting, listening, hearing, waiting, thinking, needsInput = "needs-input", speaking, snoozed, announcing, closing, summarizing

        var ending: Bool { self == .closing || self == .summarizing }

        func label(muted: Bool) -> String {
            switch self {
            case .connecting: "Connecting…"
            case .listening: muted ? "Muted" : "Listening"
            case .hearing: "Hearing you"
            case .waiting: "Waiting for a reply"
            case .thinking: "Tot is working"
            case .needsInput: "Tot needs your input in the chat"
            case .speaking: "Tot is speaking"
            case .snoozed: "Snoozed · Mic off"
            case .announcing: "Reading update · Mic off"
            case .closing: "Ending…"
            case .summarizing: "Summarizing…"
            }
        }
    }

    struct Caption: Equatable, Identifiable {
        let fromTot: Bool
        let text: String
        var id: Bool { fromTot }
    }

    struct Turn: Decodable, Equatable, Identifiable {
        let id: String
        let caller: String
        let tot: String?
    }

    struct Line: Decodable, Equatable, Identifiable {
        enum Speaker: String, Decodable { case you, tot }
        let id: String
        let speaker: Speaker
        let text: String
    }

    private var transcriptLines: [Line]?
    private var transcript: [Turn] = []
    private(set) var active = false
    private(set) var phase = Phase.connecting
    private var captions: [Caption] = []
    var visibleLines: [Line] {
        if let transcriptLines { return transcriptLines }
        return transcript.flatMap { turn in
            [Line(id: "turn:\(turn.id):you", speaker: .you, text: turn.caller)] +
                (turn.tot.map { [Line(id: "turn:\(turn.id):tot", speaker: .tot, text: $0)] } ?? [])
        } + captions.map { caption in
            Line(id: "caption:\(caption.fromTot)", speaker: caption.fromTot ? .tot : .you, text: caption.text)
        }
    }
    private(set) var notice: String?
    private(set) var muted = false
    private(set) var resultReady = false
    private(set) var retryReplyAvailable = false
    private(set) var summaryStartedAt: Date?
    private(set) var overviewWorking = false
    var overviewNotice: String?
    var isSnoozed: Bool { phase == .snoozed || phase == .announcing }
    /// Why the last call ended on its own, until dismissed or another call starts.
    var endedReason: String?

    @ObservationIgnored private var call: UUID?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var urlSession: URLSession?
    @ObservationIgnored private var audio: LiveVoiceAudio?
    @ObservationIgnored private var connected = false
    @ObservationIgnored private var playedConnectionTone = false
    @ObservationIgnored private var run: Task<Void, Never>?
    @ObservationIgnored private var deadline: Task<Void, Never>?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    private struct Ticket: Decodable, Sendable {
        let ticket: String
        let path: String
    }

    func start(api: BackendClient, projectId: String?) {
        guard !active else { return }
        let id = UUID()
        call = id
        active = true
        phase = .connecting
        retryReplyAvailable = false
        captions = []
        transcript = []
        transcriptLines = nil
        notice = nil
        muted = false
        resultReady = false
        summaryStartedAt = nil
        endedReason = nil
        overviewWorking = false
        overviewNotice = nil
        playedConnectionTone = false
        observeAudioSession()
        deadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(30))
            guard let self, self.call == id, !self.connected else { return }
            self.stop(reason: "Voice took too long to connect. Try again.")
        }
        run = Task { [weak self] in
            do {
                guard await AVAudioApplication.requestRecordPermission() else {
                    throw TotError.message("Allow microphone access for Tot in Settings › Privacy & Security › Microphone, then start voice again.")
                }
                guard self?.call == id else { return }
                let context: [String: Any] = projectId.map { ["projectId": $0] } ?? [:]
                let ticket: Ticket = try await api.postResult("/api/voice/call", context)
                guard let self, self.call == id else { return }
                guard ticket.path == "/api/voice/socket", ticket.ticket.count == 43,
                      let address = try api.request(ticket.path).url,
                      var parts = URLComponents(url: address, resolvingAgainstBaseURL: false), parts.scheme == "https" else {
                    throw TotError.message("The Tot host returned an invalid voice address.")
                }
                parts.scheme = "wss"
                guard let url = parts.url else { throw TotError.message("The Tot host returned an invalid voice address.") }
                let audio = try await LiveVoiceAudio.open()
                guard self.call == id else { audio.stop(); return }
                self.audio = audio
                let session = URLSession(configuration: .ephemeral)
                let socket = session.webSocketTask(with: url, protocols: ["tot-voice-v1", "ticket.\(ticket.ticket)"])
                socket.maximumMessageSize = 1 << 20
                self.urlSession = session
                self.socket = socket
                socket.resume()
                while self.call == id {
                    let message = try await socket.receive()
                    guard self.call == id else { return }
                    await self.handle(message, socket: socket, id: id)
                }
            } catch {
                guard let self, self.call == id else { return }
                self.stop(reason: Self.reason(for: error))
            }
        }
    }

    func signalLevel(input: Bool) -> Double {
        audio?.signalLevel(input: input) ?? 0
    }

    func toggleMute() {
        guard active, !phase.ending, !isSnoozed else { return }
        muted.toggle()
        audio?.setMuted(muted)
    }

    func wake() {
        guard active, isSnoozed else { return }
        send(["type": "wake"])
    }

    func retryReply() {
        guard active, !phase.ending, retryReplyAvailable else { return }
        send(["type": "retry-reply"])
    }

    /// Ends the call after the host finishes any request the caller had just spoken.
    func end() {
        guard active, !phase.ending else { return }
        guard connected else { return stop(reason: nil) }
        phase = .closing
        overviewWorking = true
        stopAudio()
        deadline?.cancel()
        send(["type": "end", "backgroundOverview": true])
        let id = call
        deadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(68))
            guard let self, self.call == id else { return }
            self.stop(reason: "Couldn’t confirm the overview. Check Tot chat for the result.")
        }
    }

    /// Ends the call at once, for example when the host connection changes.
    func cancel() {
        guard active else { return }
        send(["type": "end", "interrupted": true])
        stop(reason: nil)
    }

    private func handle(_ message: URLSessionWebSocketTask.Message, socket: URLSessionWebSocketTask, id: UUID) async {
        switch message {
        case .data(let pcm):
            guard !phase.ending else { return }
            if audio == nil && isSnoozed {
                // Create a playback-only audio session only when a result actually speaks.
                let playback = try? await LiveVoiceAudio.open(capturesMicrophone: false)
                guard call == id, !phase.ending else { playback?.stop(); return }
                audio = playback
                if audio == nil { notice = "Couldn’t play the update. It’s available in this call." }
            }
            audio?.play(pcm)
        case .string(let text):
            guard let event = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            switch event["type"] as? String {
            case "state":
                if !connected {
                    connected = true
                    audio?.connect { frame in socket.send(.data(frame)) { _ in } }
                    send(["type": "snooze-capable", "announce": true])
                }
                guard !phase.ending else { return }
                if let next = (event["phase"] as? String).flatMap(Phase.init(rawValue:)) {
                    phase = next
                    if !playedConnectionTone && next != .connecting && !next.ending && next != .snoozed {
                        playedConnectionTone = true
                        connectionFeedback()
                    }
                }
                if transcriptLines == nil { updateLegacyCaptions(event) }
                notice = event["notice"] as? String
                resultReady = event["ready"] as? Bool == true
                retryReplyAvailable = event["retryReply"] as? Bool == true
                if phase == .snoozed { stopAudio() }
            case "mic":
                guard !phase.ending, let on = event["on"] as? Bool else { return }
                if on {
                    guard audio?.capturesMicrophone != true else { return }
                    stopAudio()
                    do {
                        let capture = try await LiveVoiceAudio.open()
                        guard call == id, !phase.ending else { capture.stop(); return }
                        capture.setMuted(muted)
                        capture.connect { frame in socket.send(.data(frame)) { _ in } }
                        audio = capture
                    } catch {
                        if call == id, !phase.ending { interrupted(Self.reason(for: error)) }
                    }
                } else {
                    stopAudio()
                }
            case "transcript-lines":
                if !phase.ending { updateTranscriptLines(event["lines"]) }
            case "transcript":
                if transcriptLines == nil { upsertTranscript(event["turns"]) }
            case "flush":
                audio?.flush()
            case "summarizing":
                beginSummary()
            case "ended":
                receiveEnd(reason: event["reason"] as? String, pending: event["overviewPending"] as? Bool == true)
            default:
                break
            }
        @unknown default:
            break
        }
    }

    private func receiveEnd(reason: String?, pending: Bool) {
        let legacyPending = overviewWorking && reason == "Tot is still finishing the overview. Check Main for the result."
        if pending || legacyPending {
            overviewNotice = "Tot is still preparing the overview. Check Tot chat for the result."
        }
        stop(reason: legacyPending ? nil : reason)
    }

    private func beginSummary() {
        phase = .summarizing
        summaryStartedAt = .now
        captions = []
        notice = nil
        stopAudio()
    }

    private func updateTranscriptLines(_ raw: Any?) {
        guard let rows = raw as? [[String: Any]], rows.count <= 40,
              let data = try? JSONSerialization.data(withJSONObject: rows),
              let lines = try? JSONDecoder().decode([Line].self, from: data),
              lines.count == Set(lines.map(\.id)).count, transcriptLines != lines else { return }
        transcriptLines = lines
    }

    private func updateLegacyCaptions(_ event: [String: Any]) {
        let rows = (event["captions"] as? [[String: Any]]) ?? (event["caption"] as? [String: Any]).map { [$0] } ?? []
        var next: [Caption] = []
        for row in rows.prefix(2) {
            guard let speaker = row["speaker"] as? String, speaker == "you" || speaker == "tot",
                  let words = row["text"] as? String, !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            let fromTot = speaker == "tot"
            if !next.contains(where: { $0.fromTot == fromTot }) { next.append(Caption(fromTot: fromTot, text: words)) }
        }
        if captions != next { captions = next }
    }

    private func upsertTranscript(_ raw: Any?) {
        guard let rows = raw as? [[String: Any]], rows.count <= 20,
              let data = try? JSONSerialization.data(withJSONObject: rows),
              let turns = try? JSONDecoder().decode([Turn].self, from: data),
              turns.count == Set(turns.map(\.id)).count, transcript != turns else { return }
        transcript = turns
    }

    private func send(_ command: [String: Any]) {
        guard let socket, let data = try? JSONSerialization.data(withJSONObject: command),
              let text = String(data: data, encoding: .utf8) else { return }
        socket.send(.string(text)) { _ in }
    }

    /// Reuse one process-lifetime System Sound ID. No audio-thread callback can enter this actor.
    private static let connectionSound: SystemSoundID? = {
        guard let url = Bundle.main.url(forResource: "CallConnectedPhone", withExtension: "wav") else { return nil }
        var sound: SystemSoundID = 0
        guard AudioServicesCreateSystemSoundID(url as CFURL, &sound) == noErr else { return nil }
        // System sounds are UI sounds by default and obey the device sound-effect settings.
        return sound
    }()

    private func connectionFeedback() {
        let callID = call
        let tap = UIImpactFeedbackGenerator(style: .medium)
        tap.impactOccurred()
        if let sound = Self.connectionSound { AudioServicesPlaySystemSound(sound) }
        tap.prepare()
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(85))
            guard let self, self.call == callID, self.active, !self.phase.ending else { return }
            tap.impactOccurred()
        }
    }

    private func stop(reason: String?) {
        guard active else { return }
        call = nil
        run?.cancel()
        deadline?.cancel()
        run = nil
        deadline = nil
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        stopAudio()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        urlSession?.invalidateAndCancel()
        urlSession = nil
        connected = false
        active = false
        captions = []
        transcript = []
        transcriptLines = nil
        notice = nil
        if overviewWorking {
            if let reason { overviewNotice = reason }
            overviewWorking = false
        } else {
            endedReason = reason
        }
    }

    private func stopAudio() {
        let prior = audio
        audio = nil
        prior?.stop()
    }

    private func observeAudioSession() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
                let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
                guard began else { return }
                MainActor.assumeIsolated {
                    self?.interrupted("Voice stopped because a call or another app took over the audio. Start voice again when you’re ready.")
                }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] _ in
                guard AVAudioSession.sharedInstance().currentRoute.inputs.isEmpty else { return }
                MainActor.assumeIsolated {
                    guard let self, self.audio?.capturesMicrophone == true else { return }
                    self.interrupted("Voice stopped because the microphone disconnected.")
                }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.interrupted("Voice stopped because iOS restarted its audio. Start voice again.")
                }
            },
        ]
    }

    private func interrupted(_ reason: String) {
        guard active, !phase.ending else { return }
        send(["type": "end", "interrupted": true])
        stop(reason: reason)
    }

    private static func reason(for error: Error) -> String {
        if let error = error as? TotError { return error.localizedDescription }
        return "Voice lost its connection to the Tot host. Your chat is unaffected."
    }

    #if DEBUG
    /// A fixed call for UI tests and screenshots, with no audio or network.
    func showFixture(long: Bool = false) {
        active = true
        connected = true
        phase = .speaking
        let answer = "Two pull requests merged. The release notes are ready, and the location investigation is still waiting for an update from Main."
        let question = "I have one more question about the location request. Wait, I'm still asking about the Phoenix forecast."
        upsertTranscript([["id": "saved-turn", "caller": question, "tot": answer]])
        updateLegacyCaptions(["captions": [["speaker": "tot", "text": answer], ["speaker": "you", "text": question]]])
        let longAnswer = "Early call note. " + String(repeating: "The build passed, and the release notes are ready to review. ", count: 10)
        let earlier: [[String: String]] = long ? [["id": "1:old", "speaker": "tot", "text": longAnswer]] : []
        updateTranscriptLines(earlier + [
            ["id": "1:0", "speaker": "tot", "text": answer],
            ["id": "1:1", "speaker": "you", "text": question],
        ])
    }

    func finishFixtureOverview(failed: Bool) {
        beginSummary()
        receiveEnd(reason: failed ? "Tot couldn’t generate an overview." : nil, pending: false)
    }
    #endif
}
#endif
