import SwiftUI
import UIKit

/// The same two Open Mono weights as the desktop, retaining native Dynamic Type scaling.
extension Font {
    static func tot(_ style: Font.TextStyle, weight: Font.Weight? = nil) -> Font {
        let size: CGFloat
        let heading: Bool
        switch style {
        case .largeTitle: (size, heading) = (34, true)
        case .title: (size, heading) = (28, true)
        case .title2: (size, heading) = (22, true)
        case .title3: (size, heading) = (20, true)
        case .headline: (size, heading) = (17, true)
        case .body: (size, heading) = (17, false)
        case .callout: (size, heading) = (16, false)
        case .subheadline: (size, heading) = (15, false)
        case .footnote: (size, heading) = (13, false)
        case .caption: (size, heading) = (12, false)
        case .caption2: (size, heading) = (11, false)
        @unknown default: (size, heading) = (17, false)
        }
        let medium = weight == .medium || (weight == nil && heading)
        return .custom(medium ? "OpenMono-Medium" : "OpenMono-Regular", size: size, relativeTo: style)
    }
}

enum TotTypography {
    static func uiFont(_ style: UIFont.TextStyle, size: CGFloat, medium: Bool = false) -> UIFont {
        let font = UIFont(name: medium ? "OpenMono-Medium" : "OpenMono-Regular", size: size)
            ?? UIFont.systemFont(ofSize: size, weight: medium ? .medium : .regular)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }
}


/// Message prose shares a type size and line spacing across both sides of the transcript.
struct TranscriptBodyStyle: ViewModifier {
    var lead = false
    @ScaledMetric(relativeTo: .subheadline) private var leadHeight: CGFloat = 21
    @ScaledMetric(relativeTo: .body) private var lineHeight: CGFloat = 24

    func body(content: Content) -> some View {
        content.font(.tot(lead ? .subheadline : .body))
            .lineSpacing(max(0, (lead ? leadHeight : lineHeight) - TotTypography.uiFont(lead ? .subheadline : .body, size: lead ? 15 : 17).lineHeight))
    }
}
