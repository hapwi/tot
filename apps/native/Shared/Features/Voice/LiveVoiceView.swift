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
            VStack(spacing: 16) {
                CallMotionOrb(phase: voice.phase, size: 124, motion: motion)
                Text(store.nickname).font(.tot(.title, weight: .semibold))
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("tot.voice.identity")
            LiveVoiceStatus(voice: voice, compact: false)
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
                if let lines = voice.transcriptLines, !lines.isEmpty {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(lines) { line in
                                let name = line.speaker == .tot ? store.nickname : "You"
                                transcriptLine(name, line.text)
                                    .accessibilityLabel(name)
                                    .accessibilityValue(line.text)
                                    .accessibilityIdentifier(line.speaker == .tot ? "tot.voice.caption.tot" : "tot.voice.caption.you")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .defaultScrollAnchor(.bottom)
                    .accessibilityIdentifier("tot.voice.caption")
                } else if voice.transcriptLines == nil && (!voice.transcript.isEmpty || !voice.captions.isEmpty) {
                    if !voice.transcript.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(voice.transcript) { turn in
                                    transcriptLine("You", turn.caller)
                                    if let response = turn.tot { transcriptLine(store.nickname, response) }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .scrollBounceBehavior(.basedOnSize)
                        .defaultScrollAnchor(.bottom)
                        .accessibilityIdentifier("tot.voice.caption")
                    }
                    ForEach(voice.captions) { caption in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(caption.fromTot ? store.nickname : "You")
                                .font(.tot(.caption, weight: .semibold)).foregroundStyle(theme.mutedForeground)
                            ScrollView {
                                Text(caption.text).font(.tot(.callout)).foregroundStyle(theme.foreground)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .scrollBounceBehavior(.basedOnSize)
                            .defaultScrollAnchor(.bottom)
                        }
                        .frame(maxHeight: 94)
                        .layoutPriority(1)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel(caption.fromTot ? store.nickname : "You")
                        .accessibilityValue(caption.text)
                        .accessibilityIdentifier(caption.fromTot ? "tot.voice.caption.tot" : "tot.voice.caption.you")
                    }
                } else if !voice.phase.ending {
                    Text("This call stays separate. A summary goes to Main when you end it.")
                        .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                        .multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: 440)
            .frame(height: 208)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.surface)) } action: { captionFrame = $0 }
            Spacer(minLength: 8)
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

    private func transcriptLine(_ speaker: String, _ words: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(speaker).font(.tot(.caption, weight: .semibold)).foregroundStyle(theme.mutedForeground)
            Text(words).font(.tot(.callout)).foregroundStyle(theme.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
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
        .task { voice.showFixture() }
    }
}
#endif
/// The same orb travels between the full call and the compact dock.
private struct CallMotionOrb: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let phase: LiveVoice.Phase
    let size: CGFloat
    let motion: Namespace.ID

    var body: some View {
        let orb = LiveVoiceOrb(phase: phase, size: size)
        if reduceMotion { orb }
        else { orb.matchedGeometryEffect(id: "call-orb", in: motion) }
    }
}

/// Motion replaces routine state copy. Actionable and connection states stay readable.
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
        default: nil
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
                TimelineView(.animation(minimumInterval: 1.0 / 18, paused: reduceMotion || voice.phase.ending)) { frame in
                    signal(at: frame.date.timeIntervalSinceReferenceDate)
                }
            }
        }
        .frame(height: 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text ?? voice.phase.label(muted: voice.muted))
        .accessibilityIdentifier("tot.voice.status")
    }

    private func signal(at time: TimeInterval) -> some View {
        let output = voice.signalLevel(input: false)
        let speaking = output > 0.025 || voice.phase == .speaking || voice.phase == .announcing
        let receiving = !speaking && (voice.phase == .listening || voice.phase == .hearing)
        let busy = !speaking && (voice.phase == .connecting || voice.phase == .thinking)
        let level = speaking ? output : voice.signalLevel(input: true)
        let silent = (receiving && voice.muted) || voice.phase.ending
        let meter = silent ? 0 : (receiving || speaking) ? level : 0
        let height: CGFloat = 28
        let resting: CGFloat = 3
        let tint = speaking ? Color(hex: 0x22D3EE) : theme.foreground
        return HStack(spacing: 4) {
            ForEach(0..<13) { index in
                let distance = Double(abs(index - 6))
                let center = 1 - distance * 0.12
                let phaseOffset = (compact ? distance : Double(index)) * 0.85
                let pulse = reduceMotion ? 0.65 : 0.63 + 0.37 * sin(time * 9 - phaseOffset)
                let idle = 0.12 + center * 0.16
                let amplitude = silent ? 0 : busy ? 0.42 * pulse : max(idle, meter * pulse) * center
                Capsule().fill(tint.opacity(silent ? 0.26 : 0.78))
                    .frame(width: compact ? 4 : resting,
                           height: resting + (height - resting) * amplitude)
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

    private var connected: Bool { phase != .connecting && phase != .snoozed && !phase.ending }

    var body: some View {
        let cyan = Color(hex: 0x22D3EE)
        let violet = Color(hex: 0x8B5CF6)
        let deep = Color(hex: 0x121A4A)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || motionPaused || !connected)) { frame in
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
