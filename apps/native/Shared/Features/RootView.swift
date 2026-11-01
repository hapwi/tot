import SwiftUI

struct RootView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var section: TotSection?
    @State private var showPairing = false
    @State private var browser = BrowserModel()
    @State private var showBrowser = false

    var body: some View {
        NavigationStack {
            if store.connection == nil || store.phase == "Pairing required" || showPairing {
                OnboardingView()
                    .safeAreaInset(edge: .top, spacing: 0) { ErrorBanner().padding(.horizontal, 12) }
                    .toolbar {
                        if showPairing && store.connection != nil {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Back to saved host") { showPairing = false }
                            }
                        }
                    }
            } else if store.state == nil {
                ConnectionStatusView(showPairing: $showPairing)
            } else {
                ConversationView()
                    .navigationTitle(store.nickname)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Settings", systemImage: "gearshape") { section = .settings }
                                .foregroundStyle(.primary).tint(.primary)
                                .accessibilityIdentifier("tot.settings")
                        }
                        ToolbarItem(placement: .principal) {
                            HStack(spacing: 8) {
                                if !dynamicTypeSize.isAccessibilitySize {
                                    CompanionView(appearance: store.appearance, accent: store.accent, working: store.running)
                                        .frame(width: 38, height: 38).accessibilityHidden(true)
                                }
                                Text(store.nickname).font(.headline).lineLimit(1)
                            }
                            .accessibilityAddTraits(.isHeader)
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Open web browser", systemImage: "globe") { showBrowser = true }
                                .foregroundStyle(.primary).tint(.primary)
                                .accessibilityIdentifier("tot.browser")
                        }
                        ToolbarOverflowMenu {
                            Button("Tasks", systemImage: "checklist") { section = .tasks }
                            Button("Decisions (\(store.decisionCount))", systemImage: "questionmark.bubble") { section = .decisions }
                            Button("Workers", systemImage: "person.2") { section = .workers }
                        }
                    }
            }
        }
        .sheet(item: $section) { selected in
            NavigationStack {
                destination(selected)
                    .inlineNavigationTitle()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { section = nil }
                        }
                    }
            }
            .sheetSizing()
        }
        .background { TotPalette.background.ignoresSafeArea() }
        .environment(\.openURL, OpenURLAction { url in
            guard BrowserAddress.permits(url) else { return .discarded }
            browser.open(url.absoluteString); showBrowser = true
            return .handled
        })
        .fullScreenCover(isPresented: $showBrowser) { BrowserView(model: browser) }
        .onChange(of: scenePhase, initial: true) { _, phase in
            store.setForeground(phase == .active)
        }
        .onChange(of: store.connection?.deviceId) { _, _ in showPairing = false }
    }

    @ContentBuilder
    private func destination(_ selected: TotSection) -> some View {
        switch selected {
        case .chat: ConversationView()
        case .tasks: TasksView()
        case .decisions: DecisionsView()
        case .workers: ThreadsView()
        case .settings: SettingsView()
        }
    }
}
