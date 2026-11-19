import SwiftUI

/// Small adapters for the few SwiftUI behaviours that differ between iOS and macOS.
extension View {
    func inlineNavigationTitle() -> some View {
        #if os(iOS)
        return navigationBarTitleDisplayMode(.inline)
        #else
        return self
        #endif
    }

    /// Sheets on the Mac have no intrinsic size, so give them room to lay out a form.
    func sheetSizing(expandable: Bool = false) -> some View {
        #if os(macOS)
        return frame(minWidth: 480, minHeight: 520)
        #else
        return modifier(DrawerPresentation(expandable: expandable))
        #endif
    }

    func dismissKeyboardOnScroll() -> some View {
        #if os(iOS)
        return scrollDismissesKeyboard(.interactively)
        #else
        return self
        #endif
    }

    func phoneListSurface() -> some View { modifier(PhoneListSurface()) }

    func addressEntry() -> some View {
        #if os(iOS)
        return keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        return autocorrectionDisabled()
        #endif
    }

    func secretEntry() -> some View {
        #if os(iOS)
        return textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        return autocorrectionDisabled()
        #endif
    }
}

private struct DrawerPresentation: ViewModifier {
    @Environment(\.dynamicTypeSize) private var textSize
    let expandable: Bool
    @State private var detent: PresentationDetent
    init(expandable: Bool) {
        self.expandable = expandable
        _detent = State(initialValue: expandable ? .medium : .large)
    }

    func body(content: Content) -> some View {
        let resizes = expandable && !textSize.isAccessibilitySize
        content
            .presentationDetents(resizes ? [.medium, .large] : [.large], selection: $detent)
            .presentationDragIndicator(.visible)
            .presentationContentInteraction(.resizes)
            .onChange(of: resizes, initial: true) { _, enabled in if !enabled { detent = .large } }
            .onPreferenceChange(FullHeightDetail.self) { expanded in if expanded { detent = .large } }
    }
}

struct FullHeightDetail: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

private struct PhoneListSurface: ViewModifier {
    @Environment(\.conversationTheme) private var theme
    func body(content: Content) -> some View {
        content.scrollContentBackground(.hidden).background(theme.background)
    }
}
