import SwiftUI
import AVKit
import QuickLook
import UniformTypeIdentifiers

struct AttachmentViewer: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let photo: Photo
    var linkedImage = false
    @State private var attempt = 0
    @State private var state = FileState.loading

    private enum FileState {
        case loading
        case ready(URL, Preview)
        case failed(String)
    }

    private enum Preview {
        case text(String, clipped: Bool)
        case video(AVPlayer)
        case quickLook
        case unavailable(String)
    }

    var body: some View {
        Group {
            if !photo.isFile {
                AttachmentImage(photo: photo, edge: 4000, allowsZoom: true, linkedImage: linkedImage)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                switch state {
                case .loading: ProgressView("Loading file…")
                case let .ready(url, preview): filePreview(preview, at: url)
                case .failed(let error):
                    ContentUnavailableView { Label("File unavailable", systemImage: "doc") }
                        description: { Text(error) } actions: { Button("Try again") { attempt += 1 } }
                }
            }
        }
        .navigationTitle(photo.name).inlineNavigationTitle()
        .toolbar {
            if case .ready(let url, _) = state {
                ToolbarItem(placement: .cancellationAction) {
                    ShareLink(item: url) {
                        Label("Save or share file", systemImage: "square.and.arrow.up").labelStyle(.iconOnly)
                    }
                }
            }
            ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        }
        .task(id: attempt) {
            guard photo.isFile else { return }
            state = .loading
            let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            do {
                guard let api = store.api else { throw TotError.message("Reconnect to open this file.") }
                let data = try await api.media(photo.url)
                try Task.checkCancellation()
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let name = URL(fileURLWithPath: photo.name).lastPathComponent
                let url = directory.appending(path: ["", ".", "..", "/"].contains(name) ? "Attachment" : name)
                try data.write(to: url, options: .completeFileProtection)
                let preview = await preview(data, at: url)
                try Task.checkCancellation()
                guard store.api === api else { throw TotError.message("The connection changed. Open the file again.") }
                state = .ready(url, preview)
            } catch {
                try? FileManager.default.removeItem(at: directory)
                if !Task.isCancelled { state = .failed(error.localizedDescription) }
            }
        }
        .onDisappear {
            guard case let .ready(url, preview) = state else { return }
            if case .video(let player) = preview { player.pause() }
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
    }

    @ViewBuilder private func filePreview(_ preview: Preview, at url: URL) -> some View {
        switch preview {
        case let .text(text, clipped):
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(verbatim: text.isEmpty ? "This file is empty." : text)
                        .font(.body.monospaced()).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if clipped {
                        Text("Showing the beginning of this file. Save it to read the rest.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }.padding()
            }
        case .video(let player): VideoPlayer(player: player)
        case .quickLook: AttachmentQuickLook(url: url)
        case .unavailable(let reason):
            ContentUnavailableView("No preview available", systemImage: "doc",
                                   description: Text(reason + " Save or share the file to use it in another app."))
        }
    }

    private func preview(_ data: Data, at url: URL) async -> Preview {
        let mime = photo.mimeType.split(separator: ";", maxSplits: 1).first?.lowercased() ?? ""
        let ext = url.pathExtension.lowercased()
        let type = UTType(filenameExtension: ext)
        let generic = mime.isEmpty || mime == "application/octet-stream"
        if mime.hasPrefix("video/") || (generic && type?.conforms(to: .movie) == true) {
            let asset = AVURLAsset(url: url)
            guard (try? await asset.load(.isPlayable)) == true else {
                return .unavailable("This video can’t play on this device.")
            }
            return .video(AVPlayer(playerItem: AVPlayerItem(asset: asset)))
        }
        if (mime.hasPrefix("text/") && mime != "text/rtf" && mime != "text/richtext") ||
            ["application/json", "application/ld+json", "application/xml", "application/xhtml+xml", "application/yaml", "image/svg+xml"].contains(mime) ||
            (generic && (type?.conforms(to: .plainText) == true ||
                         ["md", "markdown", "txt", "csv", "tsv", "log", "jsonl", "yaml", "yml", "xml", "html", "htm", "svg", "diff", "patch"].contains(ext))) {
            let limit = 256 * 1024
            let prefix = data.prefix(limit)
            let clipped = data.count > limit
            let encoding: String.Encoding = prefix.starts(with: [0xff, 0xfe]) || prefix.starts(with: [0xfe, 0xff]) ? .utf16 : .utf8
            for drop in 0...(clipped ? 3 : 0) {
                if let value = String(data: prefix.dropLast(drop), encoding: encoding), !value.contains("\0") {
                    return .text(value, clipped: clipped)
                }
            }
            return .unavailable("This text encoding can’t be displayed.")
        }
        if let type, !type.conforms(to: .archive), !type.conforms(to: .executable),
           !type.isDynamic, QLPreviewController.canPreview(url as NSURL) {
            return .quickLook
        }
        return .unavailable("This file type can’t be previewed on this device.")
    }
}

private struct AttachmentQuickLook: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { url as NSURL }
    }
}
