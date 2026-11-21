import Foundation
import Observation
import OSLog

@MainActor @Observable
final class VoiceMode {
    enum Presentation { case closed, expanded, minimized }
    private enum Call { case closed, connecting, standby, active, closing }

    private struct Delegation {
        let callID: UUID
        let id: String
    }

    private struct Transcript {
        let role: String
        let start: Int
        var end: Int
        var text: String
    }

    private(set) var presentation: Presentation = .closed
    private(set) var muted = false
    private(set) var speaking = false
    private(set) var caption = ""
    private(set) var transport: LiveVoiceTransport?
    private var pending: [String: Delegation] = [:]
    private var call: Call = .closed
    private var callID: UUID?
    private var standbySince: ContinuousClock.Instant?
    private var quietSince: ContinuousClock.Instant?
    private var lastAudioReportAt: ContinuousClock.Instant?
    private var lastTranscriptAt: ContinuousClock.Instant?
    private var reopenOnClose = false
    private var transcript: [Transcript] = []
    private var history: [[String: String]] = []
    private var delegationIDs: Set<String> = []
    private var delegatedThrough = 0
    private var deferredResults: [(Delegation, String)] = []
    @ObservationIgnored private weak var store: TotStore?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var dispatches: [String: Task<Void, Never>] = [:]
    private let log = Logger(subsystem: "com.tot.ios", category: "Live Voice")

    #if DEBUG
    private let previewAudio = ProcessInfo.processInfo.environment["TOT_UI_VOICE_MODE_FIXTURE"] == "1"
    #endif

    var orbWorking: Bool { !pending.isEmpty || speaking }
    var status: String {
        if speaking { return "Tot is speaking" }
        if call == .standby && !deferredResults.isEmpty && !muted { return "Reply ready · speak to continue" }
        if !pending.isEmpty { return "Tot is working" }
        switch call {
        case .closed: return "Voice disconnected"
        case .connecting: return "Connecting"
        case .standby: return muted ? "Microphone muted" : "Standby · ready when you speak"
        case .active: return muted ? "Microphone muted" : "Listening"
        case .closing: return "Closing voice"
        }
    }
    var canReconnect: Bool { call == .closed }
    var isClosing: Bool { call == .closing }

    func open(name: String, store: TotStore) {
        self.store = store
        if presentation == .closed {
            muted = false
            caption = "Hey \(name), what can I help with today?"
        } else if caption.isEmpty {
            caption = "Ready when you are."
        }
        presentation = .expanded
        if call == .closed { connect() }
        else if call == .closing { reopenOnClose = true }
    }

    func minimize() {
        guard presentation == .expanded else { return }
        presentation = .minimized
        closeCall()
    }

    func end(resetContext: Bool = false) {
        presentation = .closed
        reopenOnClose = false
        if resetContext {
            finishCall()
            history = []
            pending = [:]
            store = nil
        } else {
            closeCall()
        }
        caption = ""
    }

    func toggleMute() {
        guard !isClosing else { return }
        if canReconnect {
            muted = false
            connect()
        } else {
            muted.toggle()
            transport?.setMuted(muted)
        }
    }

    func interrupted() {
        guard presentation == .expanded, call != .closed, call != .closing else { return }
        muted = true
        caption = "Audio was interrupted. Resume voice when you’re ready."
        closeCall()
    }

    func replies(in store: TotStore) -> [String: VoiceReply] {
        pending.keys.reduce(into: [:]) { $0[$1] = store.voiceReply(to: $1) }
    }

    func receive(_ replies: [String: VoiceReply]) {
        for (messageID, reply) in replies {
            guard let delegation = pending.removeValue(forKey: messageID) else { continue }
            let spoken: String
            switch reply {
            case let .message(text, awaitInput):
                spoken = awaitInput ? "Tot needs your input. Open the thread to respond." : VoiceReply.excerpt(text)
            case .notice(let text):
                spoken = text
            }
            guard delegation.callID == callID, call != .closing else { continue }
            if call == .standby {
                deferredResults.append((delegation, spoken))
                caption = spoken
            } else if call == .active {
                append(spoken, delegation: delegation)
            }
        }
    }

    private func connect() {
        #if DEBUG
        if previewAudio { call = .active; return }
        #endif
        guard let store, let api = store.api, api.record.canChat else {
            caption = "Connect to your Tot host to use Live Voice."
            return
        }
        do {
            guard let page = try api.request("/api/voice/media").url else { return }
            let seed = Array((store.liveVoiceHistory + history.suffix(8)).suffix(16))
            let id = UUID()
            callID = id
            call = .connecting
            transport = LiveVoiceTransport(pageURL: page, exchange: { sdp in
                struct Answer: Decodable, Sendable { let sdp: String }
                let answer: Answer = try await api.postResult("/api/voice/session", ["sdp": sdp, "history": seed])
                return answer.sdp
            }, receive: { [weak self] event in
                guard let self, self.callID == id else { return }
                self.receive(event)
            })
            transport?.setMuted(muted)
            timer = Task { [weak self] in
                try? await Task.sleep(for: .seconds(35))
                guard !Task.isCancelled, let self, self.call == .connecting else { return }
                self.fail("Live Voice took too long to connect. Try again.")
            }
        } catch {
            fail(error.localizedDescription)
        }
    }

    private func receive(_ event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        if type == "session.closed" {
            let wasClosing = call == .closing
            let usage = event["usage"] as? [String: Any]
            if let seconds = usage?["seconds"] as? Double {
                log.info("Live Voice finalized after \(seconds, privacy: .public) seconds")
            }
            if let active = usage?["active_seconds"] as? Double, let paused = usage?["paused_seconds"] as? Double {
                log.info("Live Voice usage: \(active, privacy: .public) active seconds, \(paused, privacy: .public) standby seconds")
            }
            finishCall()
            if !wasClosing { caption = "The call ended. Resume voice to continue." }
            return
        }
        if type == "transport.error" {
            fail(event["message"] as? String ?? "The voice connection ended. Try again.")
            return
        }
        guard call != .closing else { return }
        switch type {
        case "session.started":
            call = .standby
            standbySince = .now
            monitorIdle()
        case "session.resumed":
            call = .active
            standbySince = nil
            let results = deferredResults
            deferredResults = []
            for (delegation, spoken) in results { append(spoken, delegation: delegation) }
        case "session.paused":
            call = .standby
            standbySince = .now
        case "transport.audio":
            guard let active = event["active"] as? Bool else { return }
            lastAudioReportAt = .now
            quietSince = active ? nil : quietSince ?? .now
            speaking = event["outputActive"] as? Bool ?? false
        case "session.input_transcript.delta", "session.output_transcript.delta":
            recordTranscript(event, role: type == "session.input_transcript.delta" ? "user" : "assistant")
        case "session.delegation.created":
            prepareDelegation(event)
        case "error":
            caption = "Live Voice couldn’t complete an update. You can continue in the thread."
        default: break
        }
    }

    private func recordTranscript(_ event: [String: Any], role: String) {
        guard let delta = event["delta"] as? String, !delta.isEmpty,
              let start = event["start_ms"] as? Int, let end = event["end_ms"] as? Int,
              start >= 0, end >= start else { return }
        lastTranscriptAt = .now
        if let last = transcript.last, last.role == role, start - last.end < 1_500,
           !(role == "user" && last.end <= delegatedThrough) {
            transcript[transcript.count - 1].end = max(last.end, end)
            transcript[transcript.count - 1].text = String((last.text + delta).suffix(12_000))
        } else {
            transcript.append(.init(role: role, start: start, end: end, text: String(delta.suffix(12_000))))
            if transcript.count > 64 { transcript.removeFirst() }
        }
        caption = String((transcript.last?.text ?? delta).suffix(400))
    }

    private func prepareDelegation(_ event: [String: Any]) {
        guard let callID, let offset = event["offset_ms"] as? Int, (0...86_400_000).contains(offset),
              let item = event["delegation"] as? [String: Any], item["target"] as? String == "client",
              let id = item["id"] as? String, !id.isEmpty, delegationIDs.insert(id).inserted else { return }
        let delegation = Delegation(callID: callID, id: id)
        // Live sends transcript fragments independently of delegation. Give the last words time to arrive.
        dispatches[id] = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(900))
            guard !Task.isCancelled, let self, self.callID == callID else { return }
            self.dispatches[id] = nil
            self.dispatch(delegation, offset: offset)
        }
    }

    private func dispatch(_ delegation: Delegation, offset: Int) {
        let heard = transcript.filter {
            $0.role == "user" && $0.end > delegatedThrough && $0.end >= offset - 6_000 &&
                $0.start <= offset && $0.end <= offset + 1_500
        }
        guard let last = heard.last else {
            append("Ask the caller to repeat the request. Tot has not received it.", delegation: delegation)
            return
        }
        let text = heard.map(\.text).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        delegatedThrough = last.end
        do {
            guard let store else { return }
            let messageID = try store.sendVoiceMessage(text)
            pending[messageID] = delegation
        } catch {
            caption = error.localizedDescription
            append("Tot could not send that request. \(caption)", delegation: delegation)
        }
    }

    private func append(_ text: String, delegation: Delegation) {
        transport?.send([
            "type": "session.commentary.append", "event_id": UUID().uuidString,
            "delegation_id": delegation.id, "content": text,
        ])
    }

    private func monitorIdle() {
        timer?.cancel()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else { return }
                guard self.call == .standby, let standby = self.standbySince, let quiet = self.quietSince,
                      let audioReport = self.lastAudioReportAt, audioReport.duration(to: .now) < .seconds(4),
                      standby.duration(to: .now) >= .seconds(90), quiet.duration(to: .now) >= .seconds(90),
                      (self.lastTranscriptAt ?? standby).duration(to: .now) >= .seconds(90),
                      self.dispatches.isEmpty else { continue }
                self.minimize()
                return
            }
        }
    }

    private func closeCall() {
        guard call != .closed, call != .closing else { return }
        guard call != .connecting, let transport else { finishCall(); return }
        call = .closing
        timer?.cancel()
        for task in dispatches.values { task.cancel() }
        dispatches = [:]
        transport.setMuted(true)
        transport.setPlaybackMuted(true)
        transport.send(["type": "session.close"])
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, let self else { return }
            self.log.info("Live Voice final usage unconfirmed")
            self.finishCall()
        }
    }

    private func fail(_ text: String) {
        if call != .connecting { log.info("Live Voice final usage unconfirmed") }
        finishCall()
        caption = text
    }

    private func finishCall() {
        let reconnect = reopenOnClose && presentation == .expanded
        reopenOnClose = false
        timer?.cancel()
        timer = nil
        for task in dispatches.values { task.cancel() }
        dispatches = [:]
        callID = nil
        transport?.close()
        transport = nil
        call = .closed
        speaking = false
        standbySince = nil
        quietSince = nil
        lastAudioReportAt = nil
        lastTranscriptAt = nil
        deferredResults = []
        delegationIDs = []
        delegatedThrough = 0
        history = Array((history + transcript.compactMap { fragment in
            let text = String(fragment.text.trimmingCharacters(in: .whitespacesAndNewlines).suffix(500))
            return text.isEmpty ? nil : ["role": fragment.role, "text": text]
        }).suffix(8))
        transcript = []
        if reconnect { connect() }
    }
}
