#if os(iOS)
import SwiftUI

/// Starts a Live Voice call from the top bar.
struct LiveVoiceButton: View {
    let start: () -> Void

    var body: some View {
        Button(action: start) {
            Label("Start voice", totIcon: .call).labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .tint(.primary)
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityHint("Talk with Tot. Audio goes through your Tot host to OpenAI.")
        .accessibilityIdentifier("tot.voice.start")
    }
}

struct LiveVoiceOverviewStatus: View {
    @Environment(\.conversationTheme) private var theme
    let voice: LiveVoice

    var body: some View {
        HStack(spacing: 8) {
            if voice.overviewWorking { ProgressView().controlSize(.small).accessibilityHidden(true) }
            Text(voice.overviewWorking ? "Preparing the call overview for Tot chat…" : voice.overviewNotice ?? "")
                .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                .accessibilityIdentifier("tot.voice.overview.status")
            if !voice.overviewWorking {
                Button { voice.overviewNotice = nil } label: {
                    Label("Dismiss call overview notice", totIcon: .close).labelStyle(.iconOnly)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 34)
    }
}

/// The call while it runs, or why it ended. Tot's replies and approvals stay in the chat.
struct LiveVoiceBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var unfolded = false
    let voice: LiveVoice
    let motion: Namespace.ID
    let compact: Bool
    let dismissing: Bool
    let retry: () -> Void
    let end: () -> Void
    var expand: (() -> Void)? = nil

    var body: some View {
        if compact {
            HStack(spacing: 0) {
                Button(action: { expand?() }) {
                    HStack(spacing: 0) {
                        CallMotionOrb(phase: voice.phase, size: 36, motion: motion)
                            .frame(width: 44)
                        LiveVoiceStatus(voice: voice, compact: true)
                            .frame(maxWidth: .infinity)
                            .opacity(unfolded || reduceMotion ? 1 : 0)
                            .accessibilityHidden(true)
                    }
                    .padding(.leading, 5)
                    .frame(height: 52)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open call")
                .accessibilityValue(voice.isSnoozed && voice.resultReady ? "Result ready" : voice.phase.label(muted: voice.muted))
                .accessibilityIdentifier("tot.voice.expand")
                HStack(spacing: 0) {
                    if voice.isSnoozed {
                        Button("Wake") { voice.wake() }
                            .font(.tot(.footnote, weight: .semibold))
                            .frame(width: 44, height: 44)
                            .accessibilityIdentifier("tot.voice.wake")
                    } else if voice.phase != .connecting && !voice.phase.ending {
                        icon(voice.muted ? "Unmute" : "Mute", voice.muted ? .micOff : .mic,
                             id: "tot.voice.mute") { voice.toggleMute() }
                    } else {
                        Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
                    }
                    Button(action: end) {
                        Label("End voice", totIcon: .callEnd).labelStyle(.iconOnly)
                            .foregroundStyle(.white)
                            .frame(width: 36, height: 36)
                            .background(.red, in: .circle)
                            .frame(width: 44, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(voice.phase.ending)
                    .accessibilityIdentifier("tot.voice.end")
                }
                .padding(.trailing, 5)
                .opacity(unfolded || reduceMotion ? 1 : 0)
            }
            .frame(height: 52)
            .frame(maxWidth: 306)
            .background {
                let shape = CallPillShape(progress: unfolded || reduceMotion ? 1 : 0,
                                          fromRight: direction == .rightToLeft)
                shape.fill(theme.card)
                    .overlay { shape.stroke(theme.foreground.opacity(0.16), lineWidth: 1) }
                    .allowsHitTesting(false)
            }
            .scaleEffect(reduceMotion || !dismissing ? 1 : 0.88)
            .offset(y: reduceMotion || !dismissing ? 0 : 10)
            .opacity(dismissing ? 0 : 1)
            .allowsHitTesting(!dismissing)
            .accessibilityHidden(dismissing)
            .onAppear {
                // Keep the dock's layout footprint stable. Only its visible chrome unfolds,
                // so it doesn't resize the transcript or clip the shared orb in flight.
                withAnimation(reduceMotion ? nil : .smooth(duration: 0.34)) { unfolded = true }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Voice")
            .accessibilityIdentifier("tot.voice.compact")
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
                .frame(width: 44, height: 44)
        }
        .tint(.primary)
        .accessibilityIdentifier(id)
    }
}

private struct CallPillShape: Shape {
    var progress: CGFloat
    let fromRight: Bool

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let start = min(rect.height, rect.width)
        let width = start + (rect.width - start) * min(1, max(0, progress))
        let visible = CGRect(x: fromRight ? rect.maxX - width : rect.minX,
                             y: rect.minY, width: width, height: rect.height)
        return Capsule().path(in: visible)
    }
}

/// Both presentations observe the same call. Minimizing does not disconnect or unmute.
struct LiveVoiceCallScreen: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let voice: LiveVoice
    let startedAt: Date
    let motion: Namespace.ID
    let minimize: () -> Void
    let end: () -> Void
    @State private var captionFrame: CGRect = .null
    nonisolated private static let surface = "tot-live-call"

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
            .padding(.horizontal, 24)
            VStack(spacing: 16) {
                CallMotionOrb(phase: voice.phase, size: 124, motion: motion, voice: voice)
                Text(store.nickname).font(.tot(.title, weight: .semibold))
            }
            .padding(.top, 8)
            .padding(.horizontal, 24)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("tot.voice.identity")
            LiveVoiceStatus(voice: voice, compact: false)
                .padding(.horizontal, 24)
            Group {
                if let end = voice.summaryStartedAt {
                    let elapsed = Duration.seconds(max(0, Int(end.timeIntervalSince(startedAt))))
                    Text("Call ended · \(elapsed.formatted(.units(allowed: [.minutes, .seconds], width: .abbreviated)))")
                } else {
                    Text(startedAt, style: .timer)
                }
            }
                .font(.tot(.footnote)).monospacedDigit()
                .foregroundStyle(theme.mutedForeground)
                .opacity(voice.phase == .connecting ? 0 : 1)
                .accessibilityHidden(voice.phase == .connecting)
            VStack(spacing: 8) {
                if let notice = voice.notice {
                    VStack(spacing: 4) {
                        Text(notice).font(.tot(.footnote)).foregroundStyle(.orange)
                            .multilineTextAlignment(.center).lineLimit(4)
                        if voice.retryReplyAvailable && !voice.phase.ending {
                            Button("Retry audio") { voice.retryReply() }
                                .font(.tot(.footnote, weight: .semibold))
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("tot.voice.retry-reply")
                        }
                    }
                } else if voice.isSnoozed && voice.resultReady {
                    Text("Result ready").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                }
                let lines = voice.visibleLines
                if !lines.isEmpty {
                    LiveVoiceTranscript(lines: lines, nickname: store.nickname)
                } else if !voice.phase.ending {
                    Text("This call stays separate. A summary goes to Main when you end it.")
                        .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                        .multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: 440, maxHeight: .infinity)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.surface)) } action: { captionFrame = $0 }
            .padding(.horizontal, 16)
            HStack(spacing: 34) {
                if voice.isSnoozed {
                    callControl("Wake", icon: .call, id: "tot.voice.wake") { voice.wake() }
                } else {
                    callControl(voice.muted ? "Unmute" : "Mute", icon: voice.muted ? .micOff : .mic,
                                id: "tot.voice.mute") { voice.toggleMute() }
                    .disabled(voice.phase == .connecting || voice.phase.ending)
                }
                callControl("End", icon: .callEnd, id: "tot.voice.end", destructive: true, action: end)
                    .disabled(voice.phase.ending)
            }
            .padding(.bottom, 24)
        }
        .padding(.top, 10)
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

private struct LiveVoiceTranscript: View {
    @Environment(\.conversationTheme) private var theme
    @State private var overflow: Edge.Set = []
    let lines: [LiveVoice.Line]
    let nickname: String

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                ForEach(lines) { line in
                    let isTot = line.speaker == .tot
                    let name = isTot ? nickname : "You"
                    VStack(alignment: .leading, spacing: 3) {
                        Text(name).font(.tot(.caption, weight: .semibold)).foregroundStyle(theme.mutedForeground)
                        Text(line.text).font(.tot(.callout)).foregroundStyle(theme.foreground)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(name)
                    .accessibilityValue(line.text)
                    .accessibilityIdentifier(isTot ? "tot.voice.caption.tot" : "tot.voice.caption.you")
                    .padding(.leading, isTot ? 0 : 20)
                }
            }
            .padding(.vertical, 4)
        }
        .frame(maxHeight: .infinity)
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.bottom)
        .defaultScrollAnchor(.top, for: .alignment)
        .onScrollGeometryChange(for: Edge.Set.self) { geometry in
            let visible = geometry.visibleRect
            let height = geometry.contentSize.height
            guard height > visible.height + 2 else { return [] }
            var edges: Edge.Set = []
            if visible.minY > 2 { edges.insert(.top) }
            if visible.maxY < height - 2 { edges.insert(.bottom) }
            return edges
        } action: { _, edges in
            overflow = edges
        }
        .overlay(alignment: .top) { fade(.top) }
        .overlay(alignment: .bottom) { fade(.bottom) }
        .accessibilityIdentifier("tot.voice.caption")
    }

    private func fade(_ edge: Edge.Set) -> some View {
        LinearGradient(colors: [theme.background, theme.background.opacity(0)],
                       startPoint: edge == .top ? .top : .bottom,
                       endPoint: edge == .top ? .bottom : .top)
            .frame(height: 16)
            .opacity(overflow.contains(edge) ? 1 : 0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

#if DEBUG
struct LiveVoiceFixtureScreen: View {
    @State private var voice = LiveVoice()
    @State private var showOverview = false
    @Namespace private var motion

    var body: some View {
        let width = ProcessInfo.processInfo.environment["TOT_UI_VOICE_WIDTH"].flatMap { Double($0) } ?? 390
        Group {
            if !voice.overviewWorking && voice.active {
                LiveVoiceCallScreen(voice: voice, startedAt: .now.addingTimeInterval(-75), motion: motion,
                                    minimize: {}, end: voice.end)
            } else {
                VStack(alignment: .leading) {
                    if voice.overviewWorking || voice.overviewNotice != nil { LiveVoiceOverviewStatus(voice: voice) }
                    if voice.overviewWorking {
                        Button("Deliver fixture overview") {
                            voice.finishFixtureOverview(failed: false)
                            showOverview = true
                        }
                        Button("Fail fixture overview") { voice.finishFixtureOverview(failed: true) }
                    }
                    if showOverview {
                        PublishedMessageBody(message: ChatMessage(id: "voice-call-overview:fixture", role: "assistant",
                            text: "**Voice call overview** · Call ended · 1m 7s\n\nThe build finished.",
                            work_id: nil, run_id: nil, created_at: ""))
                    }
                }
                .padding(12)
            }
        }
        .frame(width: CGFloat(width), height: 680)
        .task { voice.showFixture(long: ProcessInfo.processInfo.environment["TOT_UI_VOICE_LONG"] == "1") }
    }
}
#endif
/// The same orb travels between the full call and the compact dock.
private struct CallMotionOrb: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let phase: LiveVoice.Phase
    let size: CGFloat
    let motion: Namespace.ID
    var voice: LiveVoice? = nil

    var body: some View {
        let orb = LiveVoiceOrb(phase: phase, size: size, voice: voice)
        if reduceMotion { orb }
        else { orb.matchedGeometryEffect(id: "call-orb", in: motion) }
    }
}

/// The full call pairs the audio-reactive orb with a readable state.
private struct LiveVoiceStatus: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let voice: LiveVoice
    let compact: Bool

    private var text: String? {
        switch voice.phase {
        case .snoozed: voice.resultReady ? "Result ready" : "Snoozed · Mic off"
        case .needsInput: compact ? "Check chat" : voice.phase.label(muted: voice.muted)
        case .summarizing: voice.phase.label(muted: voice.muted)
        default: compact && !reduceMotion ? nil : voice.phase.label(muted: voice.muted)
        }
    }

    var body: some View {
        Group {
            if let text {
                Text(text).font(.tot(compact ? .caption2 : .subheadline))
                    .foregroundStyle(theme.mutedForeground)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            } else {
                TimelineView(.animation(minimumInterval: 1.0 / (reduceMotion ? 12 : 30), paused: voice.phase.ending)) { _ in
                    signal()
                }
            }
        }
        .frame(height: 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text ?? voice.phase.label(muted: voice.muted))
        .accessibilityIdentifier("tot.voice.status")
    }

    private func signal() -> some View {
        let output = voice.phase.ending ? 0 : voice.signalLevel(input: false)
        let input = voice.phase.ending || voice.muted ? 0 : voice.signalLevel(input: true)
        let level = max(input, output)
        let height: CGFloat = 28
        let resting: CGFloat = 3
        let tint = output > input ? Color(hex: 0x22D3EE) : theme.foreground
        return HStack(spacing: 4) {
            ForEach(0..<13) { index in
                let weight = 1 - Double(abs(index - 6)) * 0.12
                Capsule().fill(tint.opacity(0.26 + 0.52 * level))
                    .frame(width: compact ? 4 : resting,
                           height: resting + (height - resting) * level * weight)
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

/// The desktop call orb's cyan, violet, deep core and stationary gloss.
struct LiveVoiceOrb: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let phase: LiveVoice.Phase
    let size: CGFloat
    var motionPaused = false
    var voice: LiveVoice? = nil

    private var connected: Bool { phase != .connecting && phase != .snoozed && !phase.ending }

    var body: some View {
        let cyan = Color(hex: 0x22D3EE)
        let violet = Color(hex: 0x8B5CF6)
        let deep = Color(hex: 0x121A4A)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || motionPaused || !connected)) { frame in
            let rotation = connected && !reduceMotion ? frame.date.timeIntervalSinceReferenceDate
                .truncatingRemainder(dividingBy: 7) / 7 * 360 : 0
            let reactive = connected && !reduceMotion && !motionPaused
            let mic = reactive && voice?.muted == false ? voice?.signalLevel(input: true) ?? 0 : 0
            let speaker = reactive ? voice?.signalLevel(input: false) ?? 0 : 0
            let level = min(1, max(mic, speaker))
            ZStack {
                if voice != nil {
                    let tint = speaker > mic ? Color.orange : cyan
                    ForEach(0..<3) { index in
                        Circle()
                            .trim(from: 0.04, to: 0.78 + level * 0.16)
                            .stroke(AngularGradient(colors: [tint.opacity(0.05), tint, violet.opacity(0.2)],
                                                    center: .center), lineWidth: 1.5)
                            .rotationEffect(.degrees(Double(index * 120) + rotation * (index == 1 ? -1 : 1)))
                            .scaleEffect(0.79 + Double(index) * 0.075 + level * 0.06)
                            .opacity(connected ? 0.55 + level * 0.45 : 0.15)
                    }
                }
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
                    .scaleEffect(1 + level * 0.1)
                    .opacity(connected ? 1 : 0.55)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
#endif
