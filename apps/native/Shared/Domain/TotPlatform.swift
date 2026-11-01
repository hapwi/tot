import Foundation

/// The few names that differ between the iPhone and Mac apps.
enum TotPlatform {
    #if os(macOS)
    static let deviceName = "Mac"
    #else
    static let deviceName = "iPhone"
    #endif

    /// The label the backend records for this paired device.
    static var deviceLabel: String { "Tot for \(deviceName)" }
}
