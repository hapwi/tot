import SwiftUI

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    var expansion: CGFloat
    var animatableData: CGFloat {
        get { expansion }
        set { expansion = newValue }
    }

    private func interpolate(_ compact: CGFloat, _ open: CGFloat) -> CGFloat {
        compact + (open - compact) * expansion
    }
    let actionsWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let editorWidth = max(1, width - interpolate(68 + actionsWidth, 32))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        return CGSize(width: width, height: interpolate(max(44, editor.height) + 4, editor.height + 54))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let editorWidth = max(1, bounds.width - interpolate(68 + actionsWidth, 32))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let rowY = interpolate(bounds.midY, bounds.minY + 6 + editor.height + 22)
        subviews[0].place(at: CGPoint(x: bounds.minX + 8, y: rowY), anchor: .leading, proposal: .init(width: 44, height: 44))
        subviews[1].place(at: CGPoint(x: bounds.minX + interpolate(56, 12), y: interpolate(bounds.midY - editor.height / 2, bounds.minY + 6)),
                          anchor: .topLeading, proposal: .init(width: editorWidth, height: editor.height))
        subviews[2].place(at: CGPoint(x: bounds.minX + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: max(1, bounds.width - 72 - actionsWidth), height: 44))
        subviews[3].place(at: CGPoint(x: bounds.maxX - 8, y: rowY), anchor: .trailing, proposal: .init(width: actionsWidth, height: 44))
    }
}
