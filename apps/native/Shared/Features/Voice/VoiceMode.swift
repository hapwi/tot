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

    private struct Request {
        let delegation: Delegation
        let offset: Int
        let received: ContinuousClock.Instant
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
    private var inputActive = false
    private var reopenOnClose = false
    private var transcript = VoiceTranscript()
    private var requests: [Request] = []
    private var delegationIDs: Set<String> = []
    private var deferredResults: [(Delegation, String, Bool)] = []
    private var commentary: [String: String] = [:]
    private var recentTurns: [VoiceTurn] = []
    private var reportedWaiting: Set<String> = []
    @ObservationIgnored private var client: BackendClient?
    private var target: ConversationTarget?
    @ObservationIgnored private weak var store: TotStore?
    @ObservationIgnored private var timer: Task<Void, Never>?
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
            pending = [:]
            reportedWaiting = []
            recentTurns = []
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
        reportedWaiting = reportedWaiting.filter { replies[$0] == .waiting }
        for (messageID, reply) in replies {
            guard let delegation = pending[messageID] else { continue }
            let spoken: String
            let canonical: Bool
            switch reply {
            case let .message(text):
                spoken = VoiceReply.speakable(text)
                canonical = true
            case .waiting:
                guard reportedWaiting.insert(messageID).inserted else { continue }
                spoken = "Tot needs your input. Open the thread to respond."
                canonical = false
            case .notice(let text):
                spoken = text
                canonical = false
            }
            if reply != .waiting {
                pending.removeValue(forKey: messageID)
                reportedWaiting.remove(messageID)
            }
            guard delegation.callID == callID, call != .closing else { continue }
            if call == .standby {
                deferredResults.append((delegation, spoken, canonical))
                caption = spoken
            } else if call == .active {
                append(spoken, delegation: delegation, canonical: canonical)
            }
        }
    }

    private func connect() {
        #if DEBUG
        if previewAudio { call = .active; return }
        #endif
        guard let store, let api = store.api, api.record.canChat, let target = store.voiceConversationTarget else {
            caption = "Connect to your Tot conversation to use Live Voice."
            return
        }
        do {
            guard let page = try api.request("/api/voice/media").url else { return }
            let seed = store.liveVoiceHistory(including: recentTurns)
            let id = UUID()
            self.target = target
            client = api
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
        switch type {
        case "session.input_transcript.delta", "session.output_transcript.delta":
            recordTranscript(event, role: type == "session.input_transcript.delta" ? .user : .assistant)
            return
        case "session.delegation.created":
            prepareDelegation(event)
            return
        default: break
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
            for (delegation, spoken, canonical) in results {
                append(spoken, delegation: delegation, canonical: canonical)
            }
        case "session.paused":
            call = .standby
            standbySince = .now
        case "transport.audio":
            guard let active = event["active"] as? Bool else { return }
            lastAudioReportAt = .now
            quietSince = active ? nil : quietSince ?? .now
            speaking = event["outputActive"] as? Bool ?? false
            inputActive = event["inputActive"] as? Bool ?? false
        case "error":
            caption = "Live Voice couldn’t complete an update. You can continue in the thread."
        default: break
        }
    }

    private func recordTranscript(_ event: [String: Any], role: VoiceTurn.Role) {
        guard let id = event["event_id"] as? String, let delta = event["delta"] as? String,
              let start = event["start_ms"] as? Int, let end = event["end_ms"] as? Int else { return }
        let linked = role == .assistant && (event["client_event_id"] as? String).flatMap { commentary[$0] } != nil
        guard let text = transcript.append(id: id, role: role, text: delta, start: start, end: end,
                                           commentary: linked) else { return }
        lastTranscriptAt = .now
        if presentation != .closed { caption = String(text.suffix(400)) }
    }

    private func prepareDelegation(_ event: [String: Any]) {
        guard let callID, let offset = event["offset_ms"] as? Int, (0...86_400_000).contains(offset),
              let item = event["delegation"] as? [String: Any], item["target"] as? String == "client",
              let id = item["id"] as? String, !id.isEmpty, delegationIDs.insert(id).inserted else { return }
        requests.append(.init(delegation: .init(callID: callID, id: id), offset: offset, received: .now))
    }

    private func settleTurns(force: Bool = false) {
        guard let store, let client, let target else { return }
        let now = ContinuousClock.now
        var deliveries: [(Int, ComposerDraft.VoiceDelivery)] = []
        func archive(_ utterance: VoiceTranscript.Utterance) {
            var turn = utterance.turn
            turn.text = turn.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !turn.text.isEmpty, !utterance.commentary else { return }
            if turn.role == .assistant, let echo = commentary.first(where: { $0.value == turn.text }) {
                commentary.removeValue(forKey: echo.key)
                return
            }
            deliveries.append((utterance.start, .init(turn: turn, target: target, delegated: false)))
        }
        requests.sort { $0.offset < $1.offset }
        while let request = requests.first {
            let candidate = transcript.candidate(at: request.offset)
            if !force {
                guard request.received.duration(to: now) >= .milliseconds(900) else { break }
                if let candidate, candidate.updated.duration(to: now) < .milliseconds(900) { break }
                if candidate == nil, request.received.duration(to: now) < .seconds(4) { break }
            }
            requests.removeFirst()
            guard let candidate, var turn = transcript.take(candidate.turn.id)?.turn else {
                if call != .closing && !force {
                    append("Ask the caller to repeat the request. Tot has not received it.", delegation: request.delegation)
                }
                continue
            }
            for utterance in transcript.takePreceding(candidate) { archive(utterance) }
            turn.text = turn.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !turn.text.isEmpty else { continue }
            pending[turn.id.uuidString] = request.delegation
            deliveries.append((candidate.start, .init(turn: turn, target: target, delegated: true)))
        }
        let ready = transcript.takeReady(now: now, force: force, listening: inputActive,
                                         speaking: speaking, awaitingDelegation: !requests.isEmpty)
        for utterance in ready { archive(utterance) }
        let ordered = deliveries.sorted { $0.0 < $1.0 }.map(\.1)
        recentTurns = Array((recentTurns + ordered.map(\.turn)).suffix(16))
        store.saveVoiceTurns(ordered, from: client)
    }

    private func append(_ text: String, delegation: Delegation, canonical: Bool = false) {
        let id = UUID().uuidString
        if canonical { commentary[id] = text }
        transport?.send([
            "type": "session.commentary.append", "event_id": id,
            "delegation_id": delegation.id, "content": text,
        ])
    }

    private func monitorIdle() {
        timer?.cancel()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else { return }
                self.settleTurns()
                guard self.call == .standby, let standby = self.standbySince, let quiet = self.quietSince,
                      let audioReport = self.lastAudioReportAt, audioReport.duration(to: .now) < .seconds(4),
                      standby.duration(to: .now) >= .seconds(90), quiet.duration(to: .now) >= .seconds(90),
                      (self.lastTranscriptAt ?? standby).duration(to: .now) >= .seconds(90),
                      self.requests.isEmpty else { continue }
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
        settleTurns()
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
        settleTurns(force: true)
        callID = nil
        transport?.close()
        transport = nil
        call = .closed
        speaking = false
        inputActive = false
        standbySince = nil
        quietSince = nil
        lastAudioReportAt = nil
        lastTranscriptAt = nil
        deferredResults = []
        delegationIDs = []
        requests = []
        commentary = [:]
        transcript = VoiceTranscript()
        target = nil
        client = nil
        if reconnect { connect() }
    }
}
