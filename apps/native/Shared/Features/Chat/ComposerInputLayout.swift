import SwiftUI

/// Keeps the same editor instance when its controls move from the idle pill to the lower row.
struct ComposerInputLayout: Layout {
    var expansion: CGFloat
    var voiceExpansion: CGFloat
    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(expansion, voiceExpansion) }
        set { expansion = newValue.first; voiceExpansion = newValue.second }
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
        let compactVoiceHeight = compactHeight + (52 - compactHeight) * voiceExpansion
        return CGSize(width: width, height: interpolate(compactVoiceHeight, editor.height + 54))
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
        // With the keyboard open, speech occupies the editor line above the stationary buttons.
        let waveY = interpolate(rowY, bounds.minY + 6 + editor.height / 2)
        let waveWidth = interpolate(max(1, bounds.width - 72 - actionsWidth), max(1, bounds.width - 32))
        subviews[4].place(at: CGPoint(x: bounds.minX + interpolate(56, 16), y: waveY), anchor: .leading,
                          proposal: .init(width: waveWidth, height: 28))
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
