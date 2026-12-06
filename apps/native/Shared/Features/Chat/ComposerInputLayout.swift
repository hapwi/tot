import SwiftUI

enum ComposerMotion {
    /// A send's bubble flight: long enough to read as one object travelling, with a small settle.
    static let flightDuration = 0.5
    static let flightBounce = 0.16
    static let spring: Animation = .spring(duration: 0.38, bounce: 0)
    static let symbol: Animation = .easeInOut(duration: 0.17)
}

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    let actionsWidth: CGFloat
    static let textLeadingInset: CGFloat = 5
    static let textTopInset: CGFloat = 8
    private static let compactAttachmentX: CGFloat = 2
    private static let attachmentWidth: CGFloat = 44

    static func glassInset(at progress: CGFloat) -> CGFloat { 12 * (1 - progress) }

    static func activityInsets(at progress: CGFloat) -> EdgeInsets {
        let inset = glassInset(at: progress)
        return .init(top: 0, leading: inset + attachmentOffset(at: progress) + attachmentWidth / 2,
                     bottom: 0, trailing: inset)
    }

    private static func attachmentOffset(at progress: CGFloat) -> CGFloat {
        compactAttachmentX + (8 - compactAttachmentX) * progress
    }

    // One curve for the glass, intrinsic height and controls. A flat interval near either end
    // would make the controls wait while the keyboard and the rest of the composer are moving.
    static func morphProgress(at expansion: CGFloat) -> CGFloat {
        let t = min(1, max(0, expansion))
        return t * t * (3 - 2 * t)
    }

    // In the idle pill, the editor starts immediately after the 44-point attachment target.
    private var compactEditorX: CGFloat { Self.compactAttachmentX + Self.attachmentWidth }

    private func editorWidth(in width: CGFloat) -> CGFloat {
        let compact = compactEditorX + 12 + actionsWidth
        return max(1, width - (compact + (32 - compact) * progress))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let editorWidth = editorWidth(in: width)
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let compactHeight = max(44, editor.height) + 4
        return CGSize(width: width, height: compactHeight + (editor.height + 54 - compactHeight) * progress)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let editorWidth = editorWidth(in: bounds.width)
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let left = bounds.minX
        let right = bounds.maxX
        let rowY = bounds.maxY - (24 + 2 * progress)
        let toolbarWidth = max(1, right - left - 72 - actionsWidth)
        let compactTopFromBottom = max(44, editor.height) + 4 - max(2, (48 - editor.height) / 2)
        let expandedTopFromBottom = editor.height + 48
        let editorY = bounds.maxY - (compactTopFromBottom + (expandedTopFromBottom - compactTopFromBottom) * progress)

        let attachmentX = Self.attachmentOffset(at: progress)
        let editorX = compactEditorX + (12 - compactEditorX) * progress
        subviews[0].place(at: CGPoint(x: left + attachmentX, y: rowY), anchor: .leading,
                          proposal: .init(width: Self.attachmentWidth, height: 44))
        subviews[1].place(at: CGPoint(x: left + editorX, y: editorY),
                          anchor: .topLeading, proposal: .init(width: editorWidth, height: editor.height))
        subviews[2].place(at: CGPoint(x: left + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: toolbarWidth, height: 44))
        subviews[3].place(at: CGPoint(x: right - 8, y: rowY), anchor: .trailing, proposal: .init(width: 44, height: 44))
        // Dictation always has only one trailing button, even when the editor reserves two slots.
        let waveformWidth = max(1, right - left - 72 - 44)
        subviews[4].place(at: CGPoint(x: left + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: waveformWidth, height: 28 + 8 * progress))
        subviews[5].place(at: CGPoint(x: right - 52, y: rowY), anchor: .trailing,
                          proposal: .init(width: 44, height: 44))

        // Move the mounted label itself, so it stays sharp and doesn't switch alignment mid-flight.
        let inset = Self.textLeadingInset
        let textStart = left + editorX + inset
        let textEnd = left + editorX + editorWidth - inset
        let centeredWidth = 2 * min(bounds.midX - textStart, textEnd - bounds.midX)
        let available = max(1, centeredWidth + (textEnd - textStart - centeredWidth) * progress)
        let labelSize = subviews[6].sizeThatFits(.init(width: available, height: nil))
        let centeredX = bounds.midX - labelSize.width / 2
        subviews[6].place(at: CGPoint(x: centeredX + (textStart - centeredX) * progress,
                                     y: editorY + Self.textTopInset),
                          anchor: .topLeading, proposal: ProposedViewSize(labelSize))
    }
}
