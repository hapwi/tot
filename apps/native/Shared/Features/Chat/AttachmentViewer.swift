import SwiftUI

struct AttachmentViewer: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let photo: Photo
    @State private var scale: CGFloat = 1
    @GestureState private var magnification: CGFloat = 1
    @State private var file: URL?
    @State private var error: String?

    var body: some View {
        Group {
            if photo.type != "file" {
                ScrollView([.horizontal, .vertical]) {
                    AttachmentImage(photo: photo, edge: 4000)
                        .containerRelativeFrame([.horizontal, .vertical])
                        .scaleEffect(min(5, max(1, scale * magnification)))
                }
                .gesture(MagnifyGesture().updating($magnification) { value, state, _ in state = value.magnification }
                    .onEnded { scale = min(5, max(1, scale * $0.magnification)) })
                .accessibilityAction(named: "Reset zoom") { scale = 1 }
            } else if let file {
                VStack(spacing: 20) {
                    Label(photo.name, systemImage: "doc").font(.tot(.headline))
                    ShareLink("Save or share file", item: file)
                }.padding()
            } else if let error { ContentUnavailableView(error, systemImage: "doc.badge.ellipsis") }
            else { ProgressView("Loading file…") }
        }
        .navigationTitle(photo.name).inlineNavigationTitle()
        .toolbar { Button("Done") { dismiss() } }
        .task {
            guard photo.type == "file" else { return }
            do {
                guard let api = store.api else { return }
                let data = try await api.media(photo.url)
                let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let name = URL(fileURLWithPath: photo.name).lastPathComponent
                let url = directory.appending(path: name.isEmpty ? "Attachment" : name)
                #if os(iOS)
                try data.write(to: url, options: .completeFileProtection)
                #else
                try data.write(to: url)
                #endif
                file = url
            } catch { self.error = error.localizedDescription }
        }
        .onDisappear {
            if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        }
    }
}
