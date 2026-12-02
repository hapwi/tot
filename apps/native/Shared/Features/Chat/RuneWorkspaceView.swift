import SwiftUI
import UIKit

@_silgen_name("tot_rune_create")
private func createRuneWorkspace(_ bytes: UnsafePointer<UInt8>, _ length: Int) -> UnsafeMutableRawPointer?

@_silgen_name("rune_ios_view_destroy")
private func destroyRuneWorkspace(_ view: UnsafeMutableRawPointer)

struct RuneWorkspaceView: UIViewRepresentable {
    let connection: ConnectionRecord

    @MainActor final class Coordinator {
        // Keep Rune's original +1 until dismantle. SwiftUI holds its own reference to the UIView.
        var ownedView: UnsafeMutableRawPointer?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        if !connection.instanceId.isEmpty, !connection.accessToken.isEmpty,
           connection.scopes.contains("read"),
           connection.expiresAt.map({ $0 > Date.now.timeIntervalSince1970 * 1000 }) ?? true,
           (try? ConnectionRecord.secureOrigin(connection.endpoint)) != nil,
           let data = try? JSONEncoder().encode(connection),
           let pointer = data.withUnsafeBytes({ bytes -> UnsafeMutableRawPointer? in
               guard let start = bytes.bindMemory(to: UInt8.self).baseAddress else { return nil }
               return createRuneWorkspace(start, bytes.count)
           }) {
            context.coordinator.ownedView = pointer
            return Unmanaged<UIView>.fromOpaque(pointer).takeUnretainedValue()
        }
        let label = UILabel()
        label.text = "Reconnect to your Tot host to open channels."
        label.font = TotTypography.uiFont(.body, size: 17)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.numberOfLines = 0
        return label
    }

    func updateUIView(_ uiView: UIView, context: Context) {}

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        guard let pointer = coordinator.ownedView else { return }
        coordinator.ownedView = nil
        destroyRuneWorkspace(pointer)
    }
}
