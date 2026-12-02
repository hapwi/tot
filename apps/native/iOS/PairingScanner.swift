import AVFoundation
import SwiftUI
import VisionKit

/// Opens the camera to read a pairing QR code shown in Tot → Settings → Host & devices → Pair device.
/// A code that is not a valid pairing link shows its problem and scanning continues, so a wrong
/// code never closes the scanner. `onScan` receives only a link that `PairingLink` accepts.
struct ScanPairingCodeButton: View {
    var compact = false
    var disabled = false
    let onScan: (String) -> Void
    @State private var presented = false

    var body: some View {
        Button {
            presented = true
        } label: {
            if compact {
                Label("Scan QR code", systemImage: "qrcode.viewfinder").labelStyle(.iconOnly)
            } else {
                Label("Scan QR code", systemImage: "qrcode.viewfinder")
            }
        }
        .accessibilityIdentifier("tot.scan-pairing-code")
        .disabled(disabled)
        .sheet(isPresented: $presented) {
            PairingScannerSheet { link in
                presented = false
                onScan(link)
            }
        }
    }
}

private struct PairingScannerSheet: View {
    let onScan: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var access: Access = .checking
    @State private var problem: String?

    private enum Access { case checking, ready, denied, unsupported }

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                switch access {
                case .checking:
                    ProgressView().tint(.white)
                case .ready:
                    PairingScannerView { value in
                        switch PairingLink.preview(value) {
                        case .success:
                            onScan(value.trimmingCharacters(in: .whitespacesAndNewlines))
                        case .failure(let failure):
                            problem = failure.localizedDescription
                        case .none:
                            break
                        }
                    }
                    .ignoresSafeArea()
                case .denied:
                    unavailable(
                        "Camera access is off",
                        detail: "Allow camera access for Tot in Settings, or paste the pairing link instead.",
                        settings: true)
                case .unsupported:
                    unavailable(
                        "Scanning isn’t available",
                        detail: "This device can’t scan codes. Paste the pairing link instead.",
                        settings: false)
                }
            }
            .safeAreaInset(edge: .bottom) {
                if access == .ready {
                    VStack(spacing: 8) {
                        if let problem {
                            Label(problem, systemImage: "exclamationmark.circle.fill")
                                .font(.tot(.callout))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(.red.opacity(0.85), in: .capsule)
                                .transition(.opacity)
                        }
                        Text("On your Tot host, open Settings → Host & devices → Pair device, then point the camera at its code.")
                            .font(.tot(.callout))
                            .foregroundStyle(.white.opacity(0.9))
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .glassEffect(.regular, in: .rect(cornerRadius: 12))
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 12)
                    .animation(.default, value: problem)
                }
            }
            .navigationTitle("Scan pairing code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                        .tint(.white)
                        .foregroundStyle(.white)
                }
            }
        }
        .task { access = await Self.checkAccess() }
    }

    private func unavailable(_ title: String, detail: String, settings: Bool) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: "camera.fill")
        } description: {
            Text(detail)
        } actions: {
            if settings, let url = URL(string: UIApplication.openSettingsURLString) {
                Button("Open Settings") { openURL(url) }
                    .buttonStyle(.glassProminent)
            }
        }
        .foregroundStyle(.white)
    }

    private static func checkAccess() async -> Access {
        guard DataScannerViewController.isSupported else { return .unsupported }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else { return .denied }
        default: return .denied
        }
        return DataScannerViewController.isAvailable ? .ready : .denied
    }
}

/// VisionKit's live scanner, limited to QR codes, reporting each newly recognized payload.
private struct PairingScannerView: UIViewControllerRepresentable {
    let onValue: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isGuidanceEnabled: true,
            isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.onValue = onValue
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onValue: onValue) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onValue: (String) -> Void
        private var lastValue: String?

        init(onValue: @escaping (String) -> Void) { self.onValue = onValue }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                guard case .barcode(let code) = item, let value = code.payloadStringValue, value != lastValue else { continue }
                // A rejected code is reported once while it stays in view, not on every frame.
                lastValue = value
                onValue(value)
                return
            }
        }
    }
}
