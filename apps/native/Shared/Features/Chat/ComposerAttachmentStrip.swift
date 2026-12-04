import SwiftUI
import PhotosUI

struct ComposerAttachmentStrip: View {
    @Environment(\.conversationTheme) private var theme
    let photos: [Photo]
    let uploading: Bool
    let canRemove: Bool
    let remove: (Photo) -> Void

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
        }
    }

    private func thumbnail(_ photo: Photo) -> some View {
        AttachmentImage(photo: photo, edge: AttachmentImage.previewEdge, fillsFrame: true)
            .frame(width: 68, height: 60)
            .background(theme.muted)
            .clipShape(.rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.border) }
            .accessibilityHidden(true)
            .overlay(alignment: .topTrailing) {
                removeButton(photo, onImage: true)
            }
    }

    private func fileChip(_ photo: Photo) -> some View {
        HStack(spacing: 6) {
            Label(photo.name, systemImage: "doc")
                .font(.tot(.caption)).lineLimit(1).truncationMode(.middle)
                .frame(maxWidth: 120, alignment: .leading)
                .accessibilityHidden(true)
            removeButton(photo, onImage: false)
        }
        .padding(.leading, 10)
        .background(theme.muted, in: .rect(cornerRadius: 12))
    }

    private func removeButton(_ photo: Photo, onImage: Bool) -> some View {
        Button {
            remove(photo)
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(onImage ? Color.white : theme.foreground)
                .frame(width: 20, height: 20)
                .background(onImage ? Color.black.opacity(0.78) : theme.card, in: .circle)
                .frame(width: 44, height: 44, alignment: onImage ? .topTrailing : .center)
                .padding(onImage ? 4 : 0)
                .contentShape(.rect)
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
