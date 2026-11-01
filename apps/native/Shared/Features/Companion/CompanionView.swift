import SwiftUI

/// Tot's companion: the saved appearance's face-free body, recoloured with the saved accent, and
/// a face drawn over it at the same placement the web app uses. Motion follows the web companion and pauses with the app lifecycle.
struct CompanionView: View {
    let appearance: CompanionAppearance
    let accent: CompanionAccent
    var working = false

    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var motion: Bool?
    @State private var elapsed = Double.random(in: 0...23)
    @State private var activeSince: Date?

    private var automationPaused: Bool {
        #if DEBUG
        ProcessInfo.processInfo.environment["TOT_UI_REDUCE_MOTION"] == "1"
        #else
        false
        #endif
    }

    private var moving: Bool {
        !reduceMotion && !automationPaused && (motion ?? store.state?.preferences.motion ?? true) && scenePhase == .active
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { context in
            let seconds = elapsed + (activeSince.map { context.date.timeIntervalSince($0) } ?? 0)
            let pose = CompanionMotion.sample(seconds: seconds, working: working, moving: moving)
            GeometryReader { geometry in
                Image(appearance.asset)
                    .resizable()
                    .scaledToFit()
                    .hueRotation(.degrees(accent.hue))
                    .saturation(accent.saturation)
                    .brightness((accent.brightness - 1) * 0.5)
                    .scaleEffect(1 + 0.008 * pose.attend, anchor: .init(x: 0.5, y: 0.92))
                    .offset(y: geometry.size.height * pose.attend * 0.009)
                    .overlay { face(pose) }
                    .scaleEffect(x: pose.scaleX, y: pose.scaleY, anchor: .init(x: 0.5, y: 0.92))
                    .rotationEffect(.degrees(pose.rotation), anchor: .init(x: 0.5, y: 0.88))
                    .offset(x: geometry.size.width * pose.shift, y: geometry.size.height * pose.attention * 0.008)
            }
        }
        .onChange(of: moving, initial: true) { _, active in
            if active { activeSince = .now }
            else if let start = activeSince {
                elapsed += Date().timeIntervalSince(start)
                activeSince = nil
            }
        }
        .accessibilityHidden(true)
    }

    private func face(_ pose: CompanionMotion) -> some View {
        Canvas { context, size in
            let placement = appearance.face
            let eyeWidth = placement.eyeWidth / 100 * size.width
            let eyeHeight = placement.eyeHeight / 100 * size.height * (1 - pose.attention * 0.14) * pose.blink
            let ink = Color(red: 0.04, green: 0.08, blue: 0.25)
            for side in [-1.0, 1.0] {
                let centerX = (placement.x + side * placement.gap / 2) / 100 * size.width + size.width * pose.glance
                let centerY = (placement.eye / 100 + pose.attention * 0.016) * size.height
                let eye = CGRect(x: centerX - eyeWidth / 2, y: centerY - eyeHeight / 2, width: eyeWidth, height: eyeHeight)
                context.fill(Path(ellipseIn: eye), with: .color(ink))
                let glint = CGRect(x: eye.minX + eyeWidth * 0.19, y: eye.minY + eyeHeight * 0.11,
                                   width: eyeWidth * 0.36, height: eyeHeight * 0.21)
                context.fill(Path(ellipseIn: glint), with: .color(.white.opacity(0.8)))
            }
            let mouthWidth = placement.mouthWidth / 100 * size.width * (1 - 0.16 * pose.attention)
            let unit = mouthWidth / 20
            let originX = placement.x / 100 * size.width - mouthWidth / 2
            let originY = placement.mouth / 100 * size.height - mouthWidth * 0.2
            var smile = Path()
            smile.move(to: CGPoint(x: originX + 2 * unit, y: originY + 2 * unit))
            smile.addQuadCurve(to: CGPoint(x: originX + 18 * unit, y: originY + 2 * unit),
                               control: CGPoint(x: originX + 10 * unit, y: originY + 7.6 * unit))
            context.stroke(smile, with: .color(ink), style: StrokeStyle(lineWidth: 2.4 * unit, lineCap: .round))
        }
    }
}
