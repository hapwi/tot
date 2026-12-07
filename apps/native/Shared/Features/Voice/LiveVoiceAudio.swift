#if os(iOS)
import AVFAudio
import Darwin
import Dispatch
import Synchronization

/// The microphone and Tot's voice for a Live Voice call, both 24 kHz mono PCM16. iOS voice
/// processing cancels Tot's own audio from the microphone, so the caller can talk over Tot.
final class LiveVoiceAudio: @unchecked Sendable {
    // Audio session setup and teardown are synchronous in AVFAudio. Serialize them away
    // from the UI so an old session cannot deactivate a newer call.
    private static let lifecycle = DispatchQueue(label: "dev.tot.voice.audio", qos: .userInitiated)

    private static let activeSession = Mutex<UUID?>(nil)

    static func open(capturesMicrophone: Bool = true) async throws -> LiveVoiceAudio {
        try await withCheckedThrowingContinuation { continuation in
            lifecycle.async {
                continuation.resume(with: Result {
                    let audio = try LiveVoiceAudio(capturesMicrophone: capturesMicrophone)
                    activeSession.withLock { $0 = audio.sessionID }
                    return audio
                })
            }
        }
    }

    private struct Shared {
        var muted = false
        var send: (@Sendable (Data) -> Void)?
        var inputMeter = Meter()
        var outputMeter = Meter()
        var outputNotBefore: UInt64 = 0
    }

    private struct Meter {
        private var previous = 0.0
        private var target = 0.0
        private var updatedAt = ContinuousClock.now

        func level(at now: ContinuousClock.Instant = .now) -> Double {
            let age = updatedAt.duration(to: now)
            let ramp = min(1, age / .milliseconds(target > previous ? 40 : 70))
            let freshness = 1 - min(1, max(0, (age - .milliseconds(120)) / .milliseconds(70)))
            return (previous + (target - previous) * ramp) * freshness
        }

        mutating func update(_ target: Double) {
            let now = ContinuousClock.now
            previous = level(at: now)
            self.target = target
            updatedAt = now
        }

        static func measure(_ pcm: Data) -> Double {
            pcm.withUnsafeBytes { bytes in
                measure(count: bytes.count / 2) { index in
                    Double(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
                }
            }
        }

        static func measure(_ buffer: AVAudioPCMBuffer) -> Double {
            guard let samples = buffer.floatChannelData?[0] else { return 0 }
            return measure(count: Int(buffer.frameLength)) { Double(samples[$0]) }
        }

        private static func measure(count: Int, sampleAt: (Int) -> Double) -> Double {
            var squares = 0.0
            var samples = 0
            for index in stride(from: 0, to: count, by: 4) {
                let sample = sampleAt(index)
                squares += sample * sample
                samples += 1
            }
            let rms = sqrt(squares / Double(max(1, samples)))
            return min(1, sqrt(max(0, rms - 0.003) / 0.25))
        }
    }

    private let sessionID = UUID()
    private var queuedUntil = ContinuousClock.now
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let playFormat: AVAudioFormat
    private let shared = Mutex(Shared())

    let capturesMicrophone: Bool

    private init(capturesMicrophone: Bool) throws {
        guard let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000,
                                             channels: 1, interleaved: false) else {
            throw TotError.message("Tot couldn’t prepare voice playback.")
        }
        self.playFormat = playFormat
        self.capturesMicrophone = capturesMicrophone
        let session = AVAudioSession.sharedInstance()
        var tapped = false
        var outputTapped = false
        do {
            if capturesMicrophone {
                try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
                // The connection cue uses System Sound Services rather than the call's audio mixer.
                try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            } else {
                // A ready-result announcement has no input node, tap or recording session.
                try session.setCategory(.playback, mode: .default)
            }
            try session.setActive(true)
            if capturesMicrophone {
                guard session.isInputAvailable else {
                    throw TotError.message("iOS hasn’t made a microphone available. Try the iPhone microphone or a headset that supports calls.")
                }
                try installCapture()
                tapped = true
            }
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: playFormat)
            // Observe rendered audio, not network arrival. A burst can be queued long
            // before the caller hears it, and audio queued during an interruption may never play.
            player.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, when in
                let renderedAt = when.isHostTimeValid ? when.hostTime : mach_absolute_time()
                let level = Meter.measure(buffer)
                self?.shared.withLock {
                    if renderedAt >= $0.outputNotBefore { $0.outputMeter.update(level) }
                }
            }
            outputTapped = true
            engine.prepare()
            try engine.start()
            player.play()
        } catch {
            if tapped { engine.inputNode.removeTap(onBus: 0) }
            if outputTapped { player.removeTap(onBus: 0) }
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            if let error = error as? TotError { throw error }
            throw TotError.message(capturesMicrophone
                ? "The microphone could not start. Finish any other call or Siri request and try again."
                : "Voice playback could not start.")
        }
    }

    private func installCapture() throws {
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(true)
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: format, to: target) else {
            throw TotError.message("Tot couldn’t prepare the microphone.")
        }
        converter.downmix = true
        let capture = Capture(converter: converter, target: target, ratio: 24_000 / format.sampleRate)
        input.installTap(onBus: 0, bufferSize: 2_048, format: format) { [weak self] buffer, _ in
            guard let self, let send = self.shared.withLock({ $0.muted ? nil : $0.send }),
                  let frame = capture.convert(buffer) else { return }
            let level = Meter.measure(frame)
            self.shared.withLock { if !$0.muted { $0.inputMeter.update(level) } }
            send(frame)
        }
    }

    /// Microphone frames go to `send` from the audio thread once the call is connected.
    func connect(_ send: @escaping @Sendable (Data) -> Void) {
        shared.withLock { $0.send = send }
    }

    func setMuted(_ muted: Bool) {
        shared.withLock {
            $0.muted = muted
            if muted { $0.inputMeter = Meter() }
        }
    }

    /// The UI samples only the level. Voice frames never leave the existing audio path.
    func signalLevel(input: Bool) -> Double {
        shared.withLock { (input ? $0.inputMeter : $0.outputMeter).level() }
    }

    func play(_ pcm: Data) {
        let count = pcm.count / 2
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(count)),
              let samples = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(count)
        pcm.withUnsafeBytes { raw in
            for index in 0..<count {
                samples[index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
            }
        }
        let now = ContinuousClock.now
        if queuedUntil <= now,
           let lead = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: 1_920),
           let samples = lead.floatChannelData?[0] {
            // A short lead at the start of a burst absorbs uneven WebSocket delivery.
            // Do not add latency to every packet or throw away the tail of a reply.
            lead.frameLength = 1_920
            for index in 0..<Int(lead.frameLength) { samples[index] = 0 }
            player.scheduleBuffer(lead)
            queuedUntil = now + .milliseconds(80)
        }
        player.scheduleBuffer(buffer)
        queuedUntil = max(now, queuedUntil) + .seconds(Double(count) / 24_000)
    }

    /// Drops Tot's queued speech, for an interruption.
    func flush() {
        player.stop()
        shared.withLock {
            // A tap can deliver frames rendered before the interruption after stop returns.
            $0.outputNotBefore = mach_absolute_time()
            $0.outputMeter = Meter()
        }
        queuedUntil = .now
        player.play()
    }

    func stop() {
        shared.withLock { $0 = Shared(muted: true, outputNotBefore: .max) }
        Self.lifecycle.async { [self] in
            if capturesMicrophone { engine.inputNode.removeTap(onBus: 0) }
            player.removeTap(onBus: 0)
            player.stop()
            engine.stop()
            let ownsSession = Self.activeSession.withLock { id in
                guard id == sessionID else { return false }
                id = nil
                return true
            }
            if ownsSession {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }
}

/// Converts microphone buffers to 24 kHz mono PCM16 on the audio thread.
private final class Capture: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let target: AVAudioFormat
    private let ratio: Double

    init(converter: AVAudioConverter, target: AVAudioFormat, ratio: Double) {
        self.converter = converter
        self.target = target
        self.ratio = ratio
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        nonisolated(unsafe) let source = buffer
        nonisolated(unsafe) var supplied = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if supplied {
                status.pointee = .noDataNow
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return source
        }
        guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(output.frameLength) * 2)
    }
}
#endif
