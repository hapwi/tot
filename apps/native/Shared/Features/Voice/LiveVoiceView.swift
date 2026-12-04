#if os(iOS)
import SwiftUI

/// Starts a Live Voice call from the top bar.
struct LiveVoiceButton: View {
    var compact = false
    let start: () -> Void

    var body: some View {
        Button(action: start) {
            Label("Start voice", totIcon: .call).labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .tint(.primary)
        .background {
            Color.clear.frame(width: compact ? 32 : 44, height: compact ? 32 : 44)
                .glassEffect(.regular.interactive(), in: .circle)
                .allowsHitTesting(false)
        }
        .accessibilityHint("Talk with Tot. Audio goes through your Tot host to OpenAI.")
        .accessibilityIdentifier("tot.voice.start")
    }
}

/// The call while it runs, or why it ended. Tot's replies and approvals stay in the chat.
struct LiveVoiceBar: View {
    @Environment(\.conversationTheme) private var theme
    let voice: LiveVoice
    let retry: () -> Void
    var expand: (() -> Void)? = nil

    var body: some View {
        if voice.active {
            HStack(spacing: 10) {
                Button { expand?() } label: {
                    HStack(spacing: 9) {
                        LiveVoiceOrb(phase: voice.phase, size: 25)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Tot voice").font(.tot(.footnote, weight: .semibold)).lineLimit(1)
                            Text(voice.isSnoozed && voice.resultReady ? "Result ready" : voice.phase.label(muted: voice.muted))
                                .font(.tot(.caption)).foregroundStyle(theme.foreground.opacity(0.82)).lineLimit(1)
                                .accessibilityIdentifier("tot.voice.status")
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open call, " + voice.phase.label(muted: voice.muted))
                .accessibilityIdentifier("tot.voice.expand")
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
            .padding(.leading, 13)
            .padding(.trailing, 6)
            .padding(.vertical, 4)
            .frame(minHeight: 48)
            .frame(maxWidth: 300)
            .background(theme.card, in: .capsule)
            .overlay { Capsule().strokeBorder(theme.foreground.opacity(0.16), lineWidth: 1).allowsHitTesting(false) }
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
            .background(theme.card, in: .rect(cornerRadius: 18))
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

/// Both presentations observe the same call. Minimizing does not disconnect or unmute.
struct LiveVoiceCallScreen: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let voice: LiveVoice
    let startedAt: Date
    let minimize: () -> Void
    @State private var captionFrame: CGRect = .null
    private static let surface = "tot-live-call"

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
                Spacer()
                Text("Live call").font(.tot(.subheadline, weight: .semibold))
                    .foregroundStyle(theme.foreground)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: minimize) {
                    Label("Minimize call", totIcon: .chevronDown).labelStyle(.iconOnly)
                        .frame(width: 44, height: 44)
                }
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityIdentifier("tot.voice.minimize")
            }
            Spacer(minLength: 8)
            LiveVoiceOrb(phase: voice.phase, size: 124)
            Text(store.nickname).font(.tot(.title, weight: .semibold))
            Text(voice.phase.label(muted: voice.muted))
                .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                .accessibilityIdentifier("tot.voice.status")
            if voice.phase != .connecting {
                TimelineView(.periodic(from: startedAt, by: 1)) { _ in
                    Text(startedAt, style: .timer)
                        .font(.tot(.footnote)).monospacedDigit()
                        .foregroundStyle(theme.mutedForeground)
                }
            }
            if let notice = voice.notice {
                Text(notice).font(.tot(.footnote)).foregroundStyle(.orange).multilineTextAlignment(.center)
            } else if voice.isSnoozed && voice.resultReady {
                Text("Result ready").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            } else if let caption = voice.caption {
                VStack(spacing: 5) {
                    Text(caption.fromTot ? store.nickname : "You")
                        .font(.tot(.caption, weight: .semibold)).foregroundStyle(theme.mutedForeground)
                    ScrollView {
                        Text(caption.text)
                            .font(.tot(.callout)).foregroundStyle(theme.foreground)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollIndicators(.hidden)
                    .defaultScrollAnchor(.bottom)
                    .frame(height: 92)
                }
                .frame(maxWidth: 440)
                .accessibilityIdentifier("tot.voice.caption")
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.surface)) } action: { captionFrame = $0 }
                .onDisappear { captionFrame = .null }
            }
            Spacer(minLength: 8)
            HStack(spacing: 34) {
                if voice.isSnoozed {
                    callControl("Wake", icon: .call, id: "tot.voice.wake") { voice.wake() }
                } else {
                    callControl(voice.muted ? "Unmute" : "Mute", icon: voice.muted ? .micOff : .mic,
                                id: "tot.voice.mute") { voice.toggleMute() }
                    .disabled(voice.phase == .connecting || voice.phase == .closing)
                }
                callControl("End", icon: .callEnd, id: "tot.voice.end", destructive: true) { voice.end() }
                    .disabled(voice.phase == .closing)
            }
            .padding(.bottom, 24)
        }
        .padding(.horizontal, 24).padding(.top, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { theme.background.ignoresSafeArea() }
        .contentShape(.rect)
        .coordinateSpace(name: Self.surface)
        .simultaneousGesture(DragGesture(minimumDistance: 20, coordinateSpace: .named(Self.surface)).onEnded { drag in
            let down = drag.translation.height
            guard down > 68, down > abs(drag.translation.width) * 1.4,
                  !captionFrame.contains(drag.startLocation) else { return }
            minimize()
        })
        .accessibilityAction(.escape, minimize)
    }

    private func callControl(_ label: String, icon: TotIcon, id: String,
                             destructive: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                icon.image(24)
                    .foregroundStyle(destructive ? .white : theme.foreground)
                    .frame(width: 58, height: 58)
                    .background {
                        if destructive { Circle().fill(.red) }
                        else { Color.clear.glassEffect(.regular.interactive(), in: .circle) }
                    }
                Text(label).font(.tot(.footnote, weight: .semibold))
            }
            .frame(minWidth: 64)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}
/// The desktop call orb's cyan, violet, deep core and stationary gloss.
struct LiveVoiceOrb: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let phase: LiveVoice.Phase
    let size: CGFloat

    private var connected: Bool { ![.connecting, .snoozed, .closing].contains(phase) }

    var body: some View {
        let cyan = Color(hex: 0x22D3EE)
        let violet = Color(hex: 0x8B5CF6)
        let deep = Color(hex: 0x121A4A)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || !connected)) { frame in
            let rotation = connected && !reduceMotion ? frame.date.timeIntervalSinceReferenceDate
                .truncatingRemainder(dividingBy: 7) / 7 * 360 : 0
            ZStack {
                Circle().fill(RadialGradient(colors: [cyan.opacity(0.42), violet.opacity(0)],
                                             center: .center, startRadius: size * 0.25, endRadius: size * 0.5))
                    .opacity(connected ? 1 : 0)
                Circle()
                    .fill(LinearGradient(stops: [.init(color: cyan, location: 0),
                                                 .init(color: violet, location: 0.55),
                                                 .init(color: deep, location: 1)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing))
                    .rotationEffect(.degrees(rotation))
                    .overlay {
                        Circle().fill(RadialGradient(colors: [.white.opacity(0.55), .clear],
                                                     center: UnitPoint(x: 0.34, y: 0.3),
                                                     startRadius: 0, endRadius: size * 0.32))
                    }
                    .frame(width: size * 0.71, height: size * 0.71)
                    .opacity(connected ? 1 : 0.55)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
#endif
