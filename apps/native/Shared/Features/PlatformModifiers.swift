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

    func phoneDrawerSurface() -> some View {
        #if os(iOS)
        return modifier(PhoneDrawerSurface())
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
            .phoneDrawerSurface()
            .presentationDetents(resizes ? [openingHeight, .large] : [.large], selection: $detent)
            .presentationDragIndicator(.visible)
            .presentationContentInteraction(.resizes)
            .onChange(of: resizes, initial: true) { _, enabled in if !enabled { detent = .large } }
            .onPreferenceChange(FullHeightDetail.self) { expanded in if expanded { detent = .large } }
    }
}

private struct PhoneDrawerSurface: ViewModifier {
    @Environment(\.conversationTheme) private var theme

    func body(content: Content) -> some View {
        let panel = theme.activityPanel
        content
            .background { panel.ignoresSafeArea() }
            .presentationBackground(panel)
            .environment(\.conversationTheme, theme.forDrawer())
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
                    TotIcon.arrowDown.image(20)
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
            .tint(Color(uiColor: .systemGreen))
    }
}

extension PhoneToggle where Label == Text {
    init(_ title: String, isOn: Binding<Bool>) {
        self.init(isOn: isOn) { Text(title) }
    }
}

/// A docked card above the composer that leaves by closing toward its own centerline: no slide,
/// no fade. While it closes, an invisible stand-in keeps its room so neither the outgoing card nor
/// the stack around it reflows; the room is released once the card is gone.
struct DockSlot<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let present: Bool
    var insertion: AnyTransition = .move(edge: .bottom).combined(with: .opacity)
    var removal: AnyTransition = .dockContraction
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 0

    var body: some View {
        if present {
            content
                .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
                .transition(.asymmetric(insertion: insertion, removal: removal))
        } else if !reduceMotion, height > 0 {
            Color.clear.frame(height: height)
                .accessibilityHidden(true).allowsHitTesting(false)
                .transition(.identity)
                .task {
                    try? await Task.sleep(for: .seconds(DockContraction.duration))
                    guard !Task.isCancelled else { return }
                    withAnimation(.smooth(duration: DockContraction.duration)) { height = 0 }
                }
        }
    }
}

extension AnyTransition {
    static func activityPillEntrance(anchor: UnitPoint = .center) -> AnyTransition {
        .scale(scale: 0.97, anchor: anchor).combined(with: .opacity)
    }

    static func activityPillExit(anchor: UnitPoint = .center) -> AnyTransition {
        .scale(scale: 1.06, anchor: anchor).combined(with: .opacity)
    }

    /// Removal for docked cards: closes in place toward the card's center.
    static var dockContraction: AnyTransition { AnyTransition(DockContraction()) }
}

/// The card settles slightly smaller while a clip closes from its top and bottom edges onto its
/// centerline. Opacity is untouched, so nothing ghosts, and nothing is offset.
struct DockContraction: Transition {
    static let duration: Double = 0.22

    func body(content: Content, phase: TransitionPhase) -> some View {
        let closed = !phase.isIdentity
        content
            .scaleEffect(closed ? 0.96 : 1, anchor: .center)
            .clipShape(CenterClosingClip(progress: closed ? 1 : 0))
    }
}

/// At rest it reaches past the card so glass shadows are not cut; closing, it shrinks to a line.
private struct CenterClosingClip: Shape {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let outset: CGFloat = 24
        let open = 1 - min(max(progress, 0), 1)
        let reach = outset * max(0, 1 - progress * 4)
        let height = rect.height * open + reach * 2
        return Path(CGRect(x: rect.minX - outset, y: rect.midY - height / 2, width: rect.width + outset * 2, height: height))
    }
}
