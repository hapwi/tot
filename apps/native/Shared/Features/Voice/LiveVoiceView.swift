#if os(iOS)
import SwiftUI

/// Starts a Live Voice call from the top bar.
struct LiveVoiceButton: View {
    let start: () -> Void

    var body: some View {
        Button(action: start) {
            Label("Start voice", totIcon: .call).labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
        }
        .tint(.primary)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityHint("Talk with Tot. Audio goes through your Tot host to OpenAI.")
        .accessibilityIdentifier("tot.voice.start")
    }
}

/// The call while it runs, or why it ended. Tot's replies and approvals stay in the chat.
struct LiveVoiceBar: View {
    let voice: LiveVoice
    let retry: () -> Void

    var body: some View {
        if voice.active {
            HStack(spacing: 10) {
                Circle().fill(dot).frame(width: 8, height: 8).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(voice.phase.label(muted: voice.muted))
                        .font(.tot(.footnote, weight: .semibold))
                        .lineLimit(1)
                        .accessibilityIdentifier("tot.voice.status")
                    if let notice = voice.notice {
                        Text(notice).font(.tot(.caption)).foregroundStyle(.orange).lineLimit(2)
                    } else if voice.phase == .snoozed && voice.resultReady {
                        Text("Result ready").font(.tot(.caption)).foregroundStyle(.secondary)
                    } else if let caption = voice.caption {
                        Text(caption.text).font(.tot(.caption)).foregroundStyle(.secondary).lineLimit(2)
                            .accessibilityLabel((caption.fromTot ? "Tot: " : "You: ") + caption.text)
                            .accessibilityIdentifier("tot.voice.caption")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if voice.isSnoozed {
                    Button("Wake") { voice.wake() }
                        .font(.tot(.footnote, weight: .semibold))
                        .padding(.horizontal, 8)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("tot.voice.wake")
                } else if voice.phase != .connecting && voice.phase != .closing {
                    icon(voice.muted ? "Unmute" : "Mute", voice.muted ? .micOff : .mic,
                         id: "tot.voice.mute") { voice.toggleMute() }
                }
                Button { voice.end() } label: {
                    Label("End voice", totIcon: .callEnd).labelStyle(.iconOnly)
                        .foregroundStyle(.white)
                        .frame(width: 40, height: 40)
                        .background(.red, in: .circle)
                }
                .disabled(voice.phase == .closing)
                .accessibilityIdentifier("tot.voice.end")
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .padding(.vertical, 2)
            .frame(minHeight: 44)
            .glassEffect(.regular, in: .rect(cornerRadius: 22))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Voice")
        } else if let reason = voice.endedReason {
            HStack(spacing: 8) {
                Text(reason).font(.tot(.footnote)).lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("tot.voice.ended")
                Button("Try again", action: retry).font(.tot(.footnote, weight: .semibold))
                icon("Dismiss", .close, id: "tot.voice.dismiss") { voice.endedReason = nil }
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .padding(.vertical, 4)
            .frame(minHeight: 44)
            .glassEffect(.regular, in: .rect(cornerRadius: 22))
        }
    }

    private var dot: Color {
        switch voice.phase {
        case .speaking: .accentColor
        case .hearing: .green
        case .needsInput: .orange
        case .connecting, .snoozed, .closing: .secondary
        case .announcing: .accentColor
        case .listening, .thinking: voice.muted ? .secondary : .primary
        }
    }

    private func icon(_ name: String, _ glyph: TotIcon, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(name, totIcon: glyph).labelStyle(.iconOnly)
                .frame(width: 40, height: 40)
        }
        .tint(.primary)
        .accessibilityIdentifier(id)
    }
}
#endif
