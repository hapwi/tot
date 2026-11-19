import SwiftUI

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    let expanded: Bool
    let actionsWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let editorWidth = max(1, width - (expanded ? 32 : 68 + actionsWidth))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let compactHeight = max(44, editor.height) + 4
        return CGSize(width: width, height: expanded ? editor.height + 54 : compactHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let editorWidth = max(1, bounds.width - (expanded ? 32 : 68 + actionsWidth))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let rowY = bounds.maxY - (expanded ? 26 : 24)
        subviews[0].place(at: CGPoint(x: bounds.minX + 8, y: rowY), anchor: .leading, proposal: .init(width: 44, height: 44))
        subviews[1].place(at: CGPoint(x: bounds.minX + (expanded ? 12 : 56), y: bounds.minY + (expanded ? 6 : max(2, (48 - editor.height) / 2))),
                          anchor: .topLeading, proposal: .init(width: editorWidth, height: editor.height))
        subviews[2].place(at: CGPoint(x: bounds.minX + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: max(1, bounds.width - 72 - actionsWidth), height: 44))
        subviews[3].place(at: CGPoint(x: bounds.maxX - 8, y: rowY), anchor: .trailing, proposal: .init(width: 44, height: 44))
        // The waveform fills the slot between Cancel and Finish on their shared centerline. Voice
        // never moves a slot, so starting and ending dictation cannot change the composer's frame.
        subviews[4].place(at: CGPoint(x: bounds.minX + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: max(1, bounds.width - 72 - actionsWidth), height: expanded ? 36 : 28))
        subviews[5].place(at: CGPoint(x: bounds.maxX - 52, y: rowY), anchor: .trailing,
                          proposal: .init(width: 44, height: 44))
    }
}
