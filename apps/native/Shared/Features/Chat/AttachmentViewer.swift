import SwiftUI
import AVKit
import QuickLook

struct AttachmentViewer: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let photo: Photo
    var linkedImage = false
    var opensFilePreview = false
    @State private var attempt = 0
    @State private var file: URL?
    @State private var error: String?
    @State private var player: AVPlayer?
    @State private var preview: URL?

    var body: some View {
        Group {
            if photo.type != "file" {
                AttachmentImage(photo: photo, edge: 4000, allowsZoom: true, linkedImage: linkedImage)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let file {
                VStack(spacing: 20) {
                    if let player {
                        VideoPlayer(player: player).aspectRatio(16/9, contentMode: .fit)
                    } else {
                        Button("Preview file", systemImage: "doc.text.magnifyingglass") { preview = file }
                            .buttonStyle(.glass)
                    }
                    ShareLink("Save or share file", item: file)
                }.padding()
            } else if let error {
                ContentUnavailableView { Label("File unavailable", systemImage: "doc") }
                    description: { Text(error) } actions: { Button("Try again") { attempt += 1 } }
            }
            else { ProgressView("Loading file…") }
        }
        .quickLookPreview($preview)
        .navigationTitle(photo.name).inlineNavigationTitle()
        .toolbar { Button("Done") { dismiss() } }
        .task(id: attempt) {
            error = nil
            guard photo.type == "file" else { return }
            do {
                guard let api = store.api else { throw TotError.message("Reconnect to open this file.") }
                let data = try await api.media(photo.url)
                try Task.checkCancellation()
                let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let name = URL(fileURLWithPath: photo.name).lastPathComponent
                let url = directory.appending(path: ["", ".", "..", "/"].contains(name) ? "Attachment" : name)
                #if os(iOS)
                try data.write(to: url, options: .completeFileProtection)
                #else
                try data.write(to: url)
                #endif
                file = url
                if photo.mimeType.hasPrefix("video/") { player = AVPlayer(url: url) }
                else if opensFilePreview { preview = url }
            } catch { self.error = error.localizedDescription }
        }
        .onDisappear {
            player?.pause()
            if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        }
    }
}
