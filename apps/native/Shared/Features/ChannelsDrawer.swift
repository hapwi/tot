import SwiftUI

/// The fallback navigation when the embedded workspace cannot open. Its parent keeps
/// the current chat, draft and keyboard scroll position mounted beneath this inset panel.
struct ChannelsDrawer: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let workspaceUnavailable: Bool
    let close: () -> Void
    let retry: () -> Void
    let main: () -> Void
    let inFlight: () -> Void
    let usage: () -> Void
    let settings: () -> Void
    let openChannel: (WorkerReference) -> Void
    @State private var folders: [ProjectFolder] = []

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
            if offline || workspaceUnavailable {
                VStack(alignment: .leading, spacing: 8) {
                    Text(store.hostUpdateTitle ?? (offline ? "Reconnecting to your Tot host" : "Channels couldn’t open"))
                        .font(.subheadline.weight(.semibold))
                    Text(store.connectionIssue?.guidance ?? (offline
                        ? "Your saved chat and draft stay on this iPhone. Check that your hosting computer is online, then retry."
                        : "You can still use your saved chat and Settings. Retry to reopen Channels."))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(action: retry) { Label("Retry connection", totIcon: .refresh, size: 18) }
                        .font(.subheadline)
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("tot.channels.retry")
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.card, in: .rect(cornerRadius: 12))
            }
            VStack(alignment: .leading, spacing: 1) {
                drawerRow(id: "tot.channels.main", action: main) {
                    HStack(spacing: 10) {
                        CompanionView().frame(width: 22, height: 22).accessibilityHidden(true)
                        Text("Tot chat")
                    }
                }
                drawerRow("In flight", icon: .inFlight, id: "tot.channels.in-flight", action: inFlight)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    let channels = store.drawerProjectChannels(folders: folders)
                    if !channels.isEmpty {
                        Text("Projects")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                        ForEach(channels) { channel in
                            if let thread = channel.thread, !offline {
                                drawerRow(id: "tot.channels.project.\(channel.id)", action: { openChannel(thread) }) {
                                    projectLabel(channel)
                                }
                            } else {
                                projectLabel(channel)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .padding(8)
                            }
                        }
                    } else if !offline {
                        Text("No project channels yet.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .padding(8)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.hidden)
            Divider()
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
        .task(id: store.api.map(ObjectIdentifier.init)) {
            guard let api = store.api else { return }
            folders = api.projectFolders.rows ?? []
            await api.warmProjectFolders()
            guard store.api === api else { return }
            folders = api.projectFolders.rows ?? []
        }
    }

    private func drawerRow(_ title: String, icon: TotIcon, id: String, action: @escaping () -> Void) -> some View {
        drawerRow(id: id, action: action) {
            Label(title, totIcon: icon)
        }
    }

    private func projectLabel(_ channel: TotStore.DrawerProjectChannel) -> some View {
        HStack(spacing: 8) {
            ProjectIconView(projectId: channel.id, size: 20)
            Text(channel.title).lineLimit(1)
            if channel.pinned {
                Spacer(minLength: 4)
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
