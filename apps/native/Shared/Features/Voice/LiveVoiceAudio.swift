#if os(iOS)
import AVFAudio
import Synchronization

/// The microphone and Tot's voice for a Live Voice call, both 24 kHz mono PCM16. iOS voice
/// processing cancels Tot's own audio from the microphone, so the caller can talk over Tot.
final class LiveVoiceAudio: @unchecked Sendable {
    private struct Shared {
        var muted = false
        var send: (@Sendable (Data) -> Void)?
    }

    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let playFormat: AVAudioFormat
    private let shared = Mutex(Shared())

    let capturesMicrophone: Bool

    init(capturesMicrophone: Bool = true) throws {
        guard let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000,
                                             channels: 1, interleaved: false) else {
            throw TotError.message("Tot couldn’t prepare voice playback.")
        }
        self.playFormat = playFormat
        self.capturesMicrophone = capturesMicrophone
        let session = AVAudioSession.sharedInstance()
        var tapped = false
        do {
            if capturesMicrophone {
                try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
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
            engine.prepare()
            try engine.start()
            player.play()
        } catch {
            if tapped { engine.inputNode.removeTap(onBus: 0) }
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
            send(frame)
        }
    }

    /// Microphone frames go to `send` from the audio thread once the call is connected.
    func connect(_ send: @escaping @Sendable (Data) -> Void) {
        shared.withLock { $0.send = send }
    }

    func setMuted(_ muted: Bool) {
        shared.withLock { $0.muted = muted }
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
        player.scheduleBuffer(buffer)
    }

    /// Drops Tot's queued speech, for an interruption.
    func flush() {
        player.stop()
        player.play()
    }

    func stop() {
        shared.withLock { $0 = Shared(muted: true, send: nil) }
        if capturesMicrophone { engine.inputNode.removeTap(onBus: 0) }
        player.stop()
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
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
