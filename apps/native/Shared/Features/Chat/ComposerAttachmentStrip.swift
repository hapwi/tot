import SwiftUI
import PhotosUI

struct ComposerAttachmentStrip: View {
    @Environment(\.conversationTheme) private var theme
    let photos: [Photo]
    var pending: [ComposerPendingAttachment] = []
    let uploading: Bool
    let canRemove: Bool
    let remove: (Photo) -> Void
    var retryPending: ((String) -> Void)? = nil
    var removePending: ((String) -> Void)? = nil
    @State private var preview: Photo?

    var body: some View {
        if !photos.isEmpty || !pending.isEmpty || uploading {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(photos) { photo in
                        if photo.isFile { fileChip(photo) }
                        else { thumbnail(photo) }
                    }
                    ForEach(pending) { item in
                        if item.isFile { pendingFileChip(item) }
                        else { pendingThumbnail(item) }
                    }
                    if uploading && pending.isEmpty {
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

            removeButton(name: photo.name, onImage: true, enabled: canRemove) { remove(photo) }.padding(4)
        }
    }

    private func pendingThumbnail(_ item: ComposerPendingAttachment) -> some View {
        ZStack(alignment: .topTrailing) {
            Button {
                if item.failureMessage != nil, item.retryable { retryPending?(item.id) }
            } label: {
                ZStack {
                    if let thumbnail = item.thumbnail {
                        Image(decorative: thumbnail, scale: 1)
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                    } else {
                        theme.muted
                    }
                    if item.isInFlight {
                        ProgressView()
                            .controlSize(.mini)
                            .tint(.white)
                            .padding(5)
                            .background(Color.black.opacity(0.55), in: .circle)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                            .padding(5)
                    } else if item.failureMessage != nil {
                        Image(systemName: item.retryable ? "arrow.clockwise" : "exclamationmark.triangle.fill")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(6)
                            .background(theme.destructive.opacity(0.9), in: .circle)
                    }
                }
                .frame(width: 68, height: 60)
                .background(theme.muted)
                .clipShape(.rect(cornerRadius: 12))
                .overlay {
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(item.failureMessage != nil ? theme.destructive : theme.border)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(item.failureMessage == nil || !item.retryable)
            .accessibilityLabel(pendingAccessibilityLabel(item))

            removeButton(name: item.name, onImage: true, enabled: removePending != nil) {
                removePending?(item.id)
            }
            .padding(4)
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

            removeButton(name: photo.name, onImage: false, enabled: canRemove) { remove(photo) }
                .padding(.trailing, 8)
        }
        .background(theme.muted, in: .rect(cornerRadius: 12))
    }

    private func pendingFileChip(_ item: ComposerPendingAttachment) -> some View {
        HStack(spacing: 6) {
            Button {
                if item.failureMessage != nil, item.retryable { retryPending?(item.id) }
            } label: {
                HStack(spacing: 6) {
                    if item.isInFlight {
                        ProgressView().controlSize(.mini)
                    } else if item.failureMessage != nil {
                        Image(systemName: item.retryable ? "arrow.clockwise" : "exclamationmark.triangle.fill")
                            .font(.tot(.caption))
                            .foregroundStyle(theme.destructive)
                    } else {
                        Image(systemName: "doc").font(.tot(.caption))
                    }
                    Text(item.name).font(.tot(.caption)).lineLimit(1).truncationMode(.middle)
                }
                .frame(maxWidth: 120, minHeight: 44, alignment: .leading)
                .padding(.leading, 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(item.failureMessage == nil || !item.retryable)
            .accessibilityLabel(pendingAccessibilityLabel(item))

            removeButton(name: item.name, onImage: false, enabled: removePending != nil) {
                removePending?(item.id)
            }
            .padding(.trailing, 8)
        }
        .background(theme.muted, in: .rect(cornerRadius: 12))
        .overlay {
            if item.failureMessage != nil {
                RoundedRectangle(cornerRadius: 12).strokeBorder(theme.destructive)
            }
        }
    }

    private func pendingAccessibilityLabel(_ item: ComposerPendingAttachment) -> String {
        if let failure = item.failureMessage {
            return item.retryable ? "Retry \(item.name): \(failure)" : "\(item.name) failed: \(failure)"
        }
        return "Uploading \(item.name)"
    }

    private func removeButton(name: String, onImage: Bool, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(onImage ? Color.white : theme.foreground)
                .frame(width: 26, height: 26)
                .background(onImage ? Color.black.opacity(0.78) : theme.card, in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel("Remove \(name)")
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
