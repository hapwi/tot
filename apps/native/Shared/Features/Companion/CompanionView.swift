import SwiftUI

struct CompanionView: View {
    var working = false
    var waiting = false

    var body: some View {
        Image(waiting ? "MarbleWaiting" : working ? "MarbleWorking" : "Marble")
            .resizable()
            .scaledToFit()
            .accessibilityHidden(true)
    }
}
