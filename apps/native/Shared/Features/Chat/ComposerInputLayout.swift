import SwiftUI

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    let actionsWidth: CGFloat

    // One curve for the glass, intrinsic height and controls. A flat interval near either end
    // would make the controls wait while the keyboard and the rest of the composer are moving.
    static func morphProgress(at expansion: CGFloat) -> CGFloat {
        let t = min(1, max(0, expansion))
        return t * t * (3 - 2 * t)
    }

    // In the idle pill, the editor starts immediately after the 44-point attachment target.
    private let compactAttachmentX: CGFloat = 2
    private var compactEditorX: CGFloat { compactAttachmentX + 44 }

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

        let attachmentX = compactAttachmentX + (8 - compactAttachmentX) * progress
        let editorX = compactEditorX + (12 - compactEditorX) * progress
        subviews[0].place(at: CGPoint(x: left + attachmentX, y: rowY), anchor: .leading, proposal: .init(width: 44, height: 44))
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
    }
}
