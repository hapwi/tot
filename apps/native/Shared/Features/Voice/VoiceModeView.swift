import SwiftUI

struct VoiceModeView: View {
    let voice: VoiceMode
    let reconnect: () -> Void

    private var connectionLabel: String {
        switch voice.connection {
        case .closed: return ""
        case .connecting: return "Connecting voice"
        case .connected: return "Voice connected"
        case .closing: return "Finishing voice turn"
        case .disconnected: return "Voice disconnected"
        }
    }

    private var microphoneLabel: String {
        if voice.muted { return "Mic muted" }
        return voice.listening ? "You’re speaking" : "Mic on"
    }

    var body: some View {
        if voice.connection != .closed {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(connectionLabel)
                            .font(.tot(.footnote, weight: .semibold))
                            .accessibilityIdentifier("tot.voice.status")
                        if voice.connection == .connected {
                            Text(voice.speaking ? "\(microphoneLabel) · Tot speaking" : microphoneLabel)
                                .font(.tot(.caption))
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 4)
                    if voice.connection == .connected {
                        Button { voice.toggleMute() } label: {
                            Image(systemName: voice.muted ? "mic.slash" : "mic")
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(voice.muted ? "Unmute microphone" : "Mute microphone")
                        .accessibilityIdentifier("tot.voice.microphone")
                    }
                    if voice.connection == .disconnected {
                        Button("Resume", action: reconnect)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("tot.voice.resume")
                    }
                    Button { voice.finishCall() } label: {
                        Image(systemName: "phone.down")
                            .frame(width: 44, height: 44)
                    }
                    .disabled(voice.connection == .closing)
                    .accessibilityLabel("End voice")
                    .accessibilityIdentifier("tot.voice.end")
                }
                if let work = voice.workStatus {
                    Text(work).font(.tot(.footnote, weight: .medium))
                }
                if let notice = voice.notice {
                    Text(notice).font(.tot(.footnote)).foregroundStyle(.secondary)
                }
                if let speaker = voice.captionSpeaker, !voice.caption.isEmpty {
                    (Text("\(speaker)  ").fontWeight(.semibold) + Text(voice.caption))
                        .font(.tot(.footnote))
                        .lineLimit(3)
                        .accessibilityIdentifier("tot.voice.caption")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .background(.regularMaterial)
        }
    }
}
