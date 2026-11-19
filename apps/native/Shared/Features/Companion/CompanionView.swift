import SwiftUI

struct CompanionView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var working = false
    var waiting = false

    var body: some View {
        if working && !reduceMotion && store.state?.preferences.motion != false {
            marble.phaseAnimator([false, true]) { image, lifted in
                image.scaleEffect(lifted ? 1.035 : 1)
            } animation: { _ in .easeInOut(duration: 1.4) }
        } else { marble }
    }

    private var marble: some View {
        Image(waiting ? "MarbleWaiting" : working ? "MarbleWorking" : "Marble")
            .resizable()
            .scaledToFit()
            .hueRotation(.degrees(store.accent.hue))
            .saturation(store.accent.saturation)
            .accessibilityHidden(true)
    }
}
