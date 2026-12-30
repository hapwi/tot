import SwiftUI

extension TotStore {
    /// Copy claimed files to fresh upload IDs. Never attach another message's
    /// originals or leave unclaimed copies behind after a draft conflict.
    func copySentPrompt(photos: [Photo],
                        accept: ([Photo]) throws -> Void) async throws {
        guard let api, connection?.canChat == true else { throw TotError.message("Connect to edit this message.") }
        var copied: [Photo] = []
        do {
            for photo in photos {
                let data = try await api.media(photo.url)
                try Task.checkCancellation()
                guard self.api === api else { throw TotError.message("The host changed.") }
                copied.append(try await api.upload(data, name: photo.name, mime: photo.mimeType))
            }
            try Task.checkCancellation()
            guard self.api === api, connection?.canChat == true else { throw TotError.message("The host changed.") }
            try accept(copied)
        } catch {
            for file in copied { try? await api.post("/api/photo/discard", ["id": file.id]) }
            throw error
        }
    }
}
