import SwiftUI
import UIKit

/// The phone navigation uses native scrolling while its parent keeps
/// the current chat, draft and keyboard scroll position mounted beneath this inset panel.
struct ChannelsDrawer: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @Environment(\.layoutDirection) private var direction
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let close: () -> Void
    let main: () -> Void
    let usage: () -> Void
    let terminals: () -> Void
    let chats: () -> Void
    let review: () -> Void
    let personas: () -> Void
    let settings: () -> Void
    let openChannel: (TotStore.PhoneChannel) -> Void
    let activeChannel: String?
    let openingFolders: [ProjectFolder]
    @State private var query = ""
    @State private var refreshedFolders: [ProjectFolder]?
    @State private var projectOverflow: Edge.Set = []

    private var offline: Bool {
        store.api == nil || store.phase != "Connected" || store.restoredSnapshot
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text("Channels")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button(action: close) { Label("Close channels", totIcon: .close) }
                    .labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("tot.channels.close")
            }
            if offline {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text(store.hostUpdateTitle ?? "Reconnecting to Tot…")
                        .font(.footnote).lineLimit(1)
                }
                .foregroundStyle(theme.mutedForeground)
                .padding(.horizontal, 8)
                .accessibilityIdentifier("tot.channels.reconnecting")
            }
            VStack(alignment: .leading, spacing: 1) {
                drawerRow(id: "tot.channels.main", action: main) {
                    HStack(spacing: 10) {
                        CompanionView().frame(width: 22, height: 22).accessibilityHidden(true)
                        Text("Tot chat")
                    }
                }
                drawerRow("Personas", icon: .threads, id: "tot.channels.personas", action: personas)
                if let connection = store.connection, RuneWorkspaceView.canOpen(connection) {
                    HStack(spacing: 4) {
                        drawerRow(id: "tot.channels.chats", action: chats) {
                            Label("Chats", systemImage: "bubble.left.and.bubble.right")
                        }
                        drawerRow(id: "tot.channels.review", action: review) {
                            Label("Review", systemImage: "checklist")
                        }
                    }
                }
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Find a project…", text: $query)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            }
            .font(.subheadline).padding(.horizontal, 12).frame(minHeight: 40)
            .background(theme.card, in: .rect(cornerRadius: 11))
            projectList
            drawerRow("Terminals", icon: .terminal, id: "tot.channels.terminals", action: terminals)
            HStack(spacing: 6) {
                drawerRow("Usage", icon: .usage, id: "tot.channels.usage", action: usage)
                Button(action: settings) {
                    Label("Settings", totIcon: .settings).labelStyle(.iconOnly)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .background(theme.card, in: .rect(cornerRadius: 9))
                .accessibilityIdentifier("tot.channels.settings")
            }
        }
        .padding(12)
        .background(theme.background, in: .rect(cornerRadius: 20))
        .overlay {
            RoundedRectangle(cornerRadius: 20)
                .strokeBorder(theme.foreground.opacity(0.12), lineWidth: 1)
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.channels.drawer")
        .accessibilityAction(.escape) { close() }
        .gesture(ChannelsDismissPan(direction: direction, close: close))
        .task(id: scene) {
            guard scene == .active else { return }
            while !Task.isCancelled {
                await store.refreshPhoneActivity()
                try? await Task.sleep(for: .seconds(4))
            }
        }
        .task(id: store.api.map(ObjectIdentifier.init)) {
            guard let api = store.api else { return }
            refreshedFolders = api.projectFolders.rows
            await api.warmProjectFolders()
            guard store.api === api else { return }
            refreshedFolders = api.projectFolders.rows
        }
    }

    private var projectList: some View {
        let channels = store.drawerProjectChannels(folders: refreshedFolders ?? openingFolders).filter {
            query.isEmpty || $0.title.localizedStandardContains(query)
        }
        let rim = RoundedRectangle(cornerRadius: 11)
        return VStack(spacing: 7) {
            HStack {
                Text("Projects").accessibilityAddTraits(.isHeader)
                Spacer()
                Text(channels.count, format: .number).monospacedDigit()
                    .contentTransition(reduceMotion ? .identity : .numericText())
                    .opacity(channels.isEmpty ? 0 : 1)
                    .accessibilityHidden(channels.isEmpty)
                    .accessibilityIdentifier("tot.channels.project-count")
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: channels.count)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(theme.mutedForeground)
            .padding(.horizontal, 8)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(channels) { channel in
                        if let route = channel.channel {
                            drawerRow(id: "tot.channels.project.\(channel.id)", action: { openChannel(route) }) {
                                projectLabel(channel)
                            }
                            .background(activeChannel == route.id ? theme.activityHeader : .clear,
                                        in: .rect(cornerRadius: 8))
                        } else {
                            projectLabel(channel)
                                .font(.subheadline)
                                .foregroundStyle(theme.mutedForeground)
                                .padding(8)
                        }
                    }
                    if channels.isEmpty && !offline {
                        Text(query.isEmpty ? "No project channels yet." : "No matching projects.")
                            .font(.footnote)
                            .foregroundStyle(theme.mutedForeground)
                            .padding(8)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(4)
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize)
            .onScrollGeometryChange(for: Edge.Set.self) { geometry in
                var edges: Edge.Set = []
                if geometry.visibleRect.minY > 2 { edges.insert(.top) }
                if geometry.visibleRect.maxY < geometry.contentSize.height - 2 { edges.insert(.bottom) }
                return edges
            } action: { _, edges in
                projectOverflow = edges
            }
            .background(theme.activityWell)
            .overlay(alignment: .top) {
                projectFade(.top, from: .top, to: .bottom)
            }
            .overlay(alignment: .bottom) {
                projectFade(.bottom, from: .bottom, to: .top)
            }
            .clipShape(rim)
            .overlay { rim.strokeBorder(theme.activityBorder).allowsHitTesting(false) }
            .accessibilityIdentifier("tot.channels.projects")
        }
    }

    private func projectFade(_ edge: Edge.Set, from: UnitPoint, to: UnitPoint) -> some View {
        LinearGradient(colors: [theme.activityWell, theme.activityWell.opacity(0)],
                       startPoint: from, endPoint: to)
            .frame(height: 15)
            .opacity(projectOverflow.contains(edge) ? 1 : 0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private func drawerRow(_ title: String, icon: TotIcon, id: String, action: @escaping () -> Void) -> some View {
        drawerRow(id: id, action: action) {
            Label(title, totIcon: icon)
        }
    }

    private func projectLabel(_ channel: TotStore.DrawerProjectChannel) -> some View {
        HStack(spacing: 8) {
            ProjectIconView(projectId: channel.id, size: 22, name: channel.title)
            Text(channel.title).lineLimit(1)
            Spacer(minLength: 4)
            if channel.working {
                ProgressView().controlSize(.mini).accessibilityLabel("Working")
            }
            if channel.pinned {
                TotIcon.pin.image(14).foregroundStyle(.secondary).accessibilityLabel("Pinned")
            }
        }
    }

    private func drawerRow<Content: View>(id: String, action: @escaping () -> Void, @ViewBuilder label: () -> Content) -> some View {
        Button(action: action) {
            label()
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8)
                .frame(minHeight: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

/// Give horizontal dismissal precedence over row taps without taking over vertical scrolling.
private struct ChannelsDismissPan: UIGestureRecognizerRepresentable {
    let direction: LayoutDirection
    let close: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.sign = direction == .rightToLeft ? 1 : -1
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let sign = context.coordinator.sign
        if pan.state == .ended && pan.translation(in: pan.view?.window).x * sign > 32 { close() }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var sign: CGFloat = -1

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view?.window)
            return velocity.x * sign > abs(velocity.y) * 1.5
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard let scroll = other.view as? UIScrollView else { return other is UITapGestureRecognizer }
            return other === scroll.panGestureRecognizer
        }
    }
}
