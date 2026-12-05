import SwiftUI
import PhotosUI

struct ComposerAttachmentStrip: View {
    @Environment(\.conversationTheme) private var theme
    let photos: [Photo]
    let uploading: Bool
    let canRemove: Bool
    let remove: (Photo) -> Void
    @State private var preview: Photo?

    var body: some View {
        if !photos.isEmpty || uploading {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(photos) { photo in
                        if photo.isFile { fileChip(photo) }
                        else { thumbnail(photo) }
                    }
                    if uploading {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 60, height: 60)
                            .background(theme.muted, in: .rect(cornerRadius: 12))
                            .accessibilityLabel("Adding attachments")
                    }
                }
                .padding(.horizontal, 10)
            }
            .scrollIndicators(.hidden)
            .accessibilityIdentifier("tot.composer.attachments")
            .sheet(item: $preview) { photo in
                NavigationStack { AttachmentViewer(photo: photo, opensFilePreview: true) }.sheetSizing()
            }
        }
    }

    private func thumbnail(_ photo: Photo) -> some View {
        ZStack(alignment: .topTrailing) {
            Button { preview = photo } label: {
                AttachmentImage(photo: photo, edge: AttachmentImage.previewEdge, fillsFrame: true)
                    .frame(width: 68, height: 60)
                    .background(theme.muted)
                    .clipShape(.rect(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.border) }
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Preview \(photo.name)")

            removeButton(photo, onImage: true).padding(4)
        }
    }

    private func fileChip(_ photo: Photo) -> some View {
        HStack(spacing: 0) {
            Button { preview = photo } label: {
                Label(photo.name, systemImage: "doc")
                    .font(.tot(.caption)).lineLimit(1).truncationMode(.middle)
                    .frame(maxWidth: 120, minHeight: 44, alignment: .leading)
                    .padding(.leading, 10).padding(.trailing, 6)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Preview \(photo.name)")

            removeButton(photo, onImage: false)
                .padding(.trailing, 8)
        }
        .background(theme.muted, in: .rect(cornerRadius: 12))
    }

    private func removeButton(_ photo: Photo, onImage: Bool) -> some View {
        Button {
            remove(photo)
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(onImage ? Color.white : theme.foreground)
                .frame(width: 26, height: 26)
                .background(onImage ? Color.black.opacity(0.78) : theme.card, in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(!canRemove)
        .accessibilityLabel("Remove \(photo.name)")
    }
}

extension PhotosPickerItem {
    func attachmentData() async throws -> Data {
        guard let data = try await loadTransferable(type: Data.self) else {
            throw TotError.message("This photo couldn’t be opened. Choose it again.")
        }
        return data
    }
}
