import SwiftUI

/// Tot's control glyphs: the pinned free Hugeicons that desktop and web draw, as template SVG
/// assets in iOS/Resources/Assets.xcassets/Hugeicons. Animated state symbols (send, stop,
/// dictation) and Apple-owned controls keep SF Symbols.
enum TotIcon: String {
    case sidebar = "hi-panel-left"
    case more = "hi-more-horizontal"
    case threads = "hi-user-multiple"
    case terminal = "hi-terminal"
    case pin = "hi-pin"
    case usage = "hi-chart-line"
    case limits = "LimitsChart"
    case settings = "hi-settings"
    case attach = "hi-paperclip"
    case call = "hi-call"
    case callEnd = "hi-call-end"
    case mic = "hi-mic"
    case micOff = "hi-mic-off"
    case close = "hi-cancel"
    case arrowDown = "hi-arrow-down"
    case chevronDown = "hi-chevron-down"
    case refresh = "hi-refresh"
    case chat = "hi-message-square-text"
    case inFlight = "hi-circle-dot-dashed"
    case plus = "hi-plus"
    case palette = "hi-palette"
    case folder = "hi-folder"
    case personas = "hi-mask-theater"
    case routine = "hi-calendar-clock"
    case layers = "hi-layers"
    case provider = "hi-cpu"
    case plug = "hi-plug"
    case workflow = "hi-layout-grid"
    case globe = "hi-globe"
    case devices = "hi-network"
    case updates = "hi-download"
    case shield = "hi-shield"
    case tuning = "hi-sliders"
    case notifications = "hi-notification"

    func image(_ size: CGFloat) -> TotIconImage { TotIconImage(icon: self, size: size) }

    #if canImport(UIKit)
    var uiImage: UIImage? { UIImage(named: rawValue) }

    /// A template image drawn at `size` points, for UIKit buttons that size to their image.
    func uiImage(_ size: CGFloat) -> UIImage? {
        guard let image = uiImage else { return nil }
        let format = UIGraphicsImageRendererFormat.preferred()
        let rect = CGRect(x: 0, y: 0, width: size, height: size)
        return UIGraphicsImageRenderer(size: rect.size, format: format)
            .image { _ in image.draw(in: rect) }
            .withRenderingMode(.alwaysTemplate)
    }
    #endif
}

/// A glyph in a fixed square box of `size` points. Hugeicons draw inside a 24 pt grid's 2 pt
/// margin, so a 20 pt box matches a 15–16 pt SF Symbol. The box never changes with the font or
/// during an animation.
struct TotIconImage: View {
    let icon: TotIcon
    let size: CGFloat

    var body: some View {
        Image(icon.rawValue).resizable().scaledToFit().frame(width: size, height: size)
    }
}

extension Label where Title == Text, Icon == TotIconImage {
    init(_ title: String, totIcon: TotIcon, size: CGFloat = 20) {
        self.init { Text(title) } icon: { totIcon.image(size) }
    }
}
