import SwiftUI

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    var expansion: CGFloat
    var voiceReveal: CGFloat
    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(expansion, voiceReveal) }
        set {
            expansion = newValue.first
            voiceReveal = newValue.second
        }
    }

    private func interpolate(_ compact: CGFloat, _ open: CGFloat) -> CGFloat {
        compact + (open - compact) * expansion
    }
    let actionsWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let editorWidth = max(1, width - interpolate(68 + actionsWidth, 32))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let compactHeight = max(44, editor.height) + 4
        return CGSize(width: width, height: interpolate(compactHeight, editor.height + 54))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let editorWidth = max(1, bounds.width - interpolate(68 + actionsWidth, 32))
        let editor = subviews[1].sizeThatFits(.init(width: editorWidth, height: nil))
        let rowY = bounds.maxY - interpolate(24, 26)
        subviews[0].place(at: CGPoint(x: bounds.minX + 8, y: rowY), anchor: .leading, proposal: .init(width: 44, height: 44))
        subviews[1].place(at: CGPoint(x: bounds.minX + interpolate(56, 12), y: bounds.minY + interpolate(max(2, (48 - editor.height) / 2), 6)),
                          anchor: .topLeading, proposal: .init(width: editorWidth, height: editor.height))
        subviews[2].place(at: CGPoint(x: bounds.minX + 56, y: rowY), anchor: .leading,
                          proposal: .init(width: max(1, bounds.width - 72 - actionsWidth), height: 44))
        subviews[3].place(at: CGPoint(x: bounds.maxX - 8, y: rowY), anchor: .trailing, proposal: .init(width: actionsWidth, height: 44))
        let waveWidth = max(1, bounds.width - 72 - actionsWidth)
        // The waveform originates at the voice button while both touch targets stay still.
        let travel = expansion * (1 - voiceReveal)
        let waveRight = bounds.minX + 56 + waveWidth
        let x = waveRight + (bounds.maxX - 30 - waveRight) * travel
        let y = rowY + (bounds.midY - rowY) * expansion * voiceReveal
        subviews[4].place(at: CGPoint(x: x, y: y), anchor: .trailing,
                          proposal: .init(width: waveWidth, height: interpolate(28, 48)))
    }
}

/// Reveal the model once the editor has cleared the toolbar row during expansion.
nonisolated struct ComposerModelReveal: ViewModifier, Animatable {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }
    func body(content: Content) -> some View {
        content.opacity(min(1, max(0, (progress - 0.55) / 0.45)))
    }
}
