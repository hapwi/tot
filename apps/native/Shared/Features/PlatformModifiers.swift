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
    func sheetSizing() -> some View {
        #if os(macOS)
        return frame(minWidth: 480, minHeight: 520)
        #else
        return presentationDetents([.large])
            .presentationDragIndicator(.visible)
            .presentationBackground(TotPalette.background)
        #endif
    }

    func dismissKeyboardOnScroll() -> some View {
        #if os(iOS)
        return scrollDismissesKeyboard(.interactively)
        #else
        return self
        #endif
    }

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
