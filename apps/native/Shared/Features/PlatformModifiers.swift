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
    func sheetSizing(expandable: Bool = false, openingHeight: PresentationDetent = .medium) -> some View {
        #if os(macOS)
        return frame(minWidth: 480, minHeight: 520)
        #else
        return modifier(DrawerPresentation(expandable: expandable, openingHeight: openingHeight))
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
    let openingHeight: PresentationDetent
    init(expandable: Bool, openingHeight: PresentationDetent) {
        self.openingHeight = openingHeight
        self.expandable = expandable
        _detent = State(initialValue: expandable ? openingHeight : .large)
    }

    func body(content: Content) -> some View {
        let resizes = expandable && !textSize.isAccessibilitySize
        content
            .presentationDetents(resizes ? [openingHeight, .large] : [.large], selection: $detent)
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

/// Render the glass and its symbols in the same toolbar view during navigation.
struct PhoneToolbarActions<Actions: View>: ToolbarContent {
    @ViewBuilder let actions: () -> Actions

    var body: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            HStack(spacing: 0, content: actions)
                .buttonStyle(.plain)
                .foregroundStyle(.primary)
                .tint(.primary)
                .glassEffect(.regular.interactive(), in: .capsule)
        }
        .sharedBackgroundVisibility(.hidden)
    }
}

struct PhoneToolbarSymbol: View {
    let title: LocalizedStringKey
    let name: String

    var body: some View {
        Label(title, systemImage: name)
            .labelStyle(.iconOnly)
            .contentTransition(.identity)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(.rect)
    }
}

/// Keep the hit target inside the transcript, above the composer and keyboard.
struct JumpToLatestButton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let visible: Bool
    let scroll: () -> Void

    var body: some View {
        ZStack {
            if visible {
                Button {
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.38), scroll)
                } label: {
                    Image(systemName: "arrow.down").font(.body.weight(.medium))
                        .frame(width: 44, height: 44).contentShape(.circle)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Scroll to latest message")
                .accessibilityIdentifier("tot.jump-to-latest")
                .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
            }
        }
        .padding(.bottom, 6)
        .animation(reduceMotion ? nil : .spring(duration: 0.24, bounce: 0.16), value: visible)
    }
}

/// The system draws the thumb, focus, disabled state and accessibility indicators.
struct PhoneToggle<Label: View>: View {
    let isOn: Binding<Bool>
    @ViewBuilder let label: () -> Label

    var body: some View {
        Toggle(isOn: isOn, label: label)
            .toggleStyle(.switch)
            .tint(Color(red: 0.34, green: 0.39, blue: 0.49))
    }
}

extension PhoneToggle where Label == Text {
    init(_ title: String, isOn: Binding<Bool>) {
        self.init(isOn: isOn) { Text(title) }
    }
}
