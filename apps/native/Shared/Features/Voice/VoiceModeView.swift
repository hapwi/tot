import SwiftUI

struct VoiceModeView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme
    @Environment(\.companionMoves) private var companionMoves
    let voice: VoiceMode
    let headerOrb: CGRect

    private var expanded: Bool { voice.presentation == .expanded }
    private var dark: Bool { scheme == .dark }
    private var accent: Color { dark ? Color(red: 0.70, green: 0.67, blue: 1) : Color(red: 0.32, green: 0.25, blue: 0.66) }
    private var canvas: Color { dark ? Color(red: 0.065, green: 0.055, blue: 0.11) : Color(red: 0.95, green: 0.94, blue: 0.99) }

    var body: some View {
        GeometryReader { viewport in
            let frame = viewport.frame(in: .global)
            let wide = frame.width > frame.height
            let heightFactor = wide ? 0.76 : (typeSize.isAccessibilitySize ? 0.30 : 0.39)
            let size = min(320, frame.width * (wide ? 0.36 : 0.68), frame.height * heightFactor)
            let center = CGPoint(x: frame.width * (wide ? 0.23 : 0.50), y: frame.height * (wide ? 0.50 : 0.40))
            ZStack {
                if expanded {
                    backdrop(at: center, size: size)
                    controls(height: frame.height)
                        .frame(width: wide ? frame.width * 0.53 : frame.width)
                        .frame(maxWidth: .infinity, alignment: wide ? .trailing : .center)
                }
                // The same rendering surface moves between the navigation bar and the voice view.
                CompanionView(working: expanded && voice.orbWorking, highDefinition: true)
                    .environment(\.companionMoves, companionMoves && (!expanded || !voice.muted || voice.speaking))
                    .frame(width: expanded ? size : headerOrb.width, height: expanded ? size : headerOrb.height)
                    .position(expanded ? center : CGPoint(x: headerOrb.midX - frame.minX, y: headerOrb.midY - frame.minY))
                    .animation(reduceMotion ? nil : .spring(duration: 0.52, bounce: 0.13), value: expanded)
                    .allowsHitTesting(false)
            }
        }
        .animation(.easeInOut(duration: 0.24), value: expanded)
        .allowsHitTesting(expanded)
    }

    private func backdrop(at center: CGPoint, size: CGFloat) -> some View {
        ZStack {
            canvas.ignoresSafeArea()
            RadialGradient(
                colors: [accent.opacity(voice.speaking ? 0.24 : 0.15), .clear],
                center: .center, startRadius: size * 0.14, endRadius: size * 1.05
            )
            .frame(width: size * 2.1, height: size * 2.1)
            .position(center)
        }
        .accessibilityHidden(true)
        .transition(.opacity)
    }

    private func controls(height: CGFloat) -> some View {
        VStack(spacing: 16) {
            Text("Voice mode")
                .font(.tot(.headline))
                .foregroundStyle(.primary)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 14)
            Spacer(minLength: 0)
            VStack(spacing: 9) {
                Label {
                    Text(voice.status).contentTransition(.opacity)
                } icon: {
                    Circle()
                        .fill(voice.muted && !voice.orbWorking ? Color.secondary : accent)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                }
                .font(.tot(.subheadline, weight: .medium))
                .foregroundStyle(accent)
                .accessibilityIdentifier("tot.voice.status")

                ScrollView {
                    Text(voice.caption)
                        .font(.tot(.title3))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.primary)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("tot.voice.caption")
                }
                .defaultScrollAnchor(.top, for: .sizeChanges)
                .frame(height: min(125, height * 0.20))
                .scrollBounceBehavior(.basedOnSize)
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, 26)

            GlassEffectContainer(spacing: 16) {
                HStack(alignment: .center, spacing: 24) {
                    control("Minimize voice mode", caption: "Thread", icon: "chevron.down", id: "minimize") { voice.minimize() }
                    control(voice.canReconnect ? "Resume voice conversation" : voice.muted ? "Unmute microphone" : "Mute microphone",
                            caption: voice.canReconnect ? "Resume" : voice.muted ? "Unmute" : "Mute",
                            icon: voice.canReconnect ? "phone.fill" : voice.muted ? "mic.slash.fill" : "mic.fill",
                            id: "microphone", primary: true) { voice.toggleMute() }
                        .disabled(voice.isClosing)
                    control("End voice mode", caption: "End", icon: "phone.down.fill", id: "end", tint: .red) { voice.end() }
                }
            }
            .padding(.bottom, 12)
        }
        .frame(maxWidth: .infinity)
        .foregroundStyle(.primary)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { voice.minimize() }
        .transition(.opacity)
    }

    private func control(_ title: String, caption: String, icon: String, id: String,
                         primary: Bool = false, tint: Color? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: primary ? 25 : 20, weight: .medium))
                    .frame(width: primary ? 66 : 52, height: primary ? 66 : 52)
                    .foregroundStyle(primary ? canvas : (tint == nil ? Color.primary : Color.red))
                    .background {
                        if primary { Circle().fill(accent) }
                        else if reduceTransparency { Circle().fill(Color.primary.opacity(0.12)) }
                    }
                    .glassEffect(primary || reduceTransparency ? .identity : .regular.tint(tint).interactive(), in: .circle)
                Text(caption)
                    .font(.tot(.caption, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier("tot.voice." + id)
    }
}
