import SwiftUI
import UIKit

@_silgen_name("tot_rune_create")
private func createRuneWorkspace(_ bytes: UnsafePointer<UInt8>, _ length: Int,
                                 _ context: UnsafeRawPointer,
                                 _ isVisible: @convention(c) (UnsafeRawPointer) -> UInt8,
                                 _ openDestination: @convention(c) (UnsafeRawPointer, UInt8) -> Void,
                                 _ initialPage: UInt8) -> UnsafeMutableRawPointer?

@_silgen_name("rune_ios_view_wake")
private func wakeRuneWorkspace(_ view: UnsafeMutableRawPointer)

@_silgen_name("rune_ios_view_set_keyboard_inset")
private func setRuneKeyboardInset(_ view: UnsafeMutableRawPointer, _ points: Float)

@_silgen_name("rune_ios_view_destroy")
private func destroyRuneWorkspace(_ view: UnsafeMutableRawPointer)

struct RuneWorkspaceView: UIViewRepresentable {
    @Environment(\.displayScale) private var displayScale
    let connection: ConnectionRecord
    let visible: Bool
    enum Page: UInt8 { case chats = 1, review = 2, providers = 3, apps = 4, devices = 5, projects = 6 }
    let page: Page
    let openSection: @MainActor (TotSection) -> Void
    let openMain: @MainActor () -> Void
    var onUnavailable: (@MainActor () -> Void)? = nil

    @MainActor final class Coordinator {
        // Keep Rune's original +1 until dismantle. SwiftUI holds its own reference to the UIView.
        var ownedView: UnsafeMutableRawPointer?
        var visible = false
        var openSection: (@MainActor (TotSection) -> Void)?
        var openMain: (@MainActor () -> Void)?
        var keyboardObservers: [NSObjectProtocol] = []

        func observeKeyboard(for view: UIView) {
            stopObservingKeyboard()
            let center = NotificationCenter.default
            let update: @Sendable (Notification) -> Void = { [weak self, weak view] notification in
                let endFrame = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
                let hiding = notification.name == UIResponder.keyboardWillHideNotification
                MainActor.assumeIsolated {
                    guard let self, let view, let pointer = self.ownedView else { return }
                    let overlap: CGFloat
                    if hiding || endFrame == nil {
                        overlap = 0
                    } else if let window = view.window, let endFrame {
                        let keyboardInWindow = window.convert(endFrame, from: nil)
                        let viewInWindow = view.convert(view.bounds, to: window)
                        overlap = max(0, viewInWindow.maxY - keyboardInWindow.minY)
                    } else {
                        overlap = 0
                    }
                    setRuneKeyboardInset(pointer, Float(overlap))
                }
            }
            keyboardObservers = [
                center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main, using: update),
                center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main, using: update),
            ]
        }

        func stopObservingKeyboard() {
            let center = NotificationCenter.default
            for observer in keyboardObservers { center.removeObserver(observer) }
            keyboardObservers.removeAll()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// Whether this paired connection can open the Rune workspace. Local fixtures and expired,
    /// read-less or insecure connections stay in the native chat.
    static func canOpen(_ connection: ConnectionRecord) -> Bool {
        !connection.instanceId.isEmpty && !connection.accessToken.isEmpty
            && connection.scopes.contains("read")
            && (connection.expiresAt.map({ $0 > Date.now.timeIntervalSince1970 * 1000 }) ?? true)
            && (try? ConnectionRecord.secureOrigin(connection.endpoint)) != nil
    }

    func makeUIView(context: Context) -> UIView {
        context.coordinator.visible = visible
        context.coordinator.openSection = openSection
        context.coordinator.openMain = openMain
        if Self.canOpen(connection),
           let data = try? JSONEncoder().encode(connection),
           let pointer = data.withUnsafeBytes({ bytes -> UnsafeMutableRawPointer? in
               guard let start = bytes.bindMemory(to: UInt8.self).baseAddress else { return nil }
               return createRuneWorkspace(
                   start, bytes.count, Unmanaged.passUnretained(context.coordinator).toOpaque(),
                   { pointer in
                       MainActor.assumeIsolated { Unmanaged<Coordinator>.fromOpaque(pointer).takeUnretainedValue().visible ? 1 : 0 }
                   },
                   { pointer, destination in
                       MainActor.assumeIsolated {
                           let coordinator = Unmanaged<Coordinator>.fromOpaque(pointer).takeUnretainedValue()
                           Task { @MainActor [weak coordinator] in
                               switch destination {
                               case 0: coordinator?.openSection?(.limits)
                               case 1: coordinator?.openSection?(.settings)
                               case 2: coordinator?.openMain?()
                               default: break
                               }
                           }
                       }
                   },
                   page.rawValue
               )
           }) {
            context.coordinator.ownedView = pointer
            let view = Unmanaged<UIView>.fromOpaque(pointer).takeUnretainedValue()
            // Rune's Metal layer follows UIView.contentScaleFactor. Use the current
            // SwiftUI display's backing scale, not an upscaled one-pixel-per-point surface.
            view.contentScaleFactor = displayScale
            context.coordinator.observeKeyboard(for: view)
            return view
        }
        if let onUnavailable {
            // Do not mutate SwiftUI state during UIView construction. The chat and
            // native navigation can take over on the next main-thread turn.
            DispatchQueue.main.async { onUnavailable() }
        }
        let label = UILabel()
        label.text = "Reconnecting to your Tot host…"
        label.font = TotTypography.uiFont(.body, size: 17)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.numberOfLines = 0
        return label
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        let resumed = visible && !context.coordinator.visible
        context.coordinator.visible = visible
        context.coordinator.openSection = openSection
        context.coordinator.openMain = openMain
        let wake = uiView.contentScaleFactor != displayScale
        if wake { uiView.contentScaleFactor = displayScale }
        if wake || resumed, let pointer = context.coordinator.ownedView { wakeRuneWorkspace(pointer) }
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.stopObservingKeyboard()
        guard let pointer = coordinator.ownedView else { return }
        coordinator.ownedView = nil
        destroyRuneWorkspace(pointer)
    }
}

/// Use the shared settings editor so host changes have the same validation on every device.
struct FleetSettingsLink: View {
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var showing = false
    let title: String
    let page: RuneWorkspaceView.Page

    var body: some View {
        if let connection = store.connection, connection.fullControl, RuneWorkspaceView.canOpen(connection) {
            Button(title) { showing = true }
                .fullScreenCover(isPresented: $showing) {
                    NavigationStack {
                        RuneWorkspaceView(connection: connection, visible: phase == .active, page: page,
                                          openSection: { _ in showing = false }, openMain: { showing = false })
                            .id(connection.instanceId + connection.deviceId)
                            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showing = false } } }
                    }
                }
        }
    }
}
