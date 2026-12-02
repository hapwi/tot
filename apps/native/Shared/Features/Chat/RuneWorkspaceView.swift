import SwiftUI
import UIKit

@_silgen_name("tot_rune_create")
private func createRuneWorkspace(_ bytes: UnsafePointer<UInt8>, _ length: Int) -> UnsafeMutableRawPointer?

/// Rune owns the channel list and transcript. The existing pairing flow supplies the host identity.
struct RuneWorkspaceView: UIViewRepresentable {
    let connection: ConnectionRecord

    func makeUIView(context: Context) -> UIView {
        if let data = try? JSONEncoder().encode(connection),
           let pointer = data.withUnsafeBytes({ bytes -> UnsafeMutableRawPointer? in
               guard let start = bytes.bindMemory(to: UInt8.self).baseAddress else { return nil }
               return createRuneWorkspace(start, bytes.count)
           }) {
            return Unmanaged<UIView>.fromOpaque(pointer).takeRetainedValue()
        }
        let label = UILabel()
        label.text = "Reconnect to your Tot host to open channels."
        label.textAlignment = .center
        label.numberOfLines = 0
        return label
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}
