import SwiftUI

/// Published host media has a message-scoped URL. Ordinary Markdown keeps the native renderer.
struct PublishedMessageBody: View, Equatable {
    let message: ChatMessage
    var lead = false
    private enum Part { case text(String), media(Photo), linkedImage(Photo), card(TotResultCard) }

    /// Reply order is kept: prose, host media and native result cards interleave as written.
    private func parts(_ text: String) -> [Part] {
        ResultSegment.split(text, streaming: message.streaming == true).flatMap { segment -> [Part] in
            switch segment {
            case .markdown(let text): media(in: text)
            case .card(let card): [.card(card)]
            }
        }
    }

    private func media(in source: String) -> [Part] {
        guard source.contains("](") else { return [.text(source)] }
        var parts: [Part] = [], lines: [Substring] = []
        var fence: Substring?
        var previewed: Set<String> = []
        for line in source.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let marker = trimmed.prefix { $0 == trimmed.first }
            if marker.count >= 3, marker.first == "`" || marker.first == "~" {
                if let current = fence { if marker.hasPrefix(current) { fence = nil } }
                else { fence = marker }
                lines.append(line); continue
            }
            if fence == nil, let match = trimmed.wholeMatch(of: /!\[([^\]\n]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))\s*\)/),
               let target = match.2 ?? match.3,
               target.hasPrefix("/") || target.hasPrefix("file:///") {
                var path = URLComponents()
                path.path = "/api/media"
                path.queryItems = [URLQueryItem(name: "messageId", value: message.id), URLQueryItem(name: "src", value: String(target))]
                let name = URL(fileURLWithPath: String(target)).lastPathComponent
                let ext = (name as NSString).pathExtension.lowercased()
                guard let url = path.string else { lines.append(line); continue }
                if !lines.isEmpty { parts.append(.text(lines.joined(separator: "\n"))); lines.removeAll() }
                let video = ["mp4", "webm"].contains(ext)
                parts.append(.media(Photo(id: url, type: video ? "file" : "image", name: name,
                                          mimeType: video ? "video/" + ext : "image/" + ext, sizeBytes: 0, url: url)))
            } else {
                lines.append(line)
                guard fence == nil, message.streaming != true else { continue }
                // Keep the authored label, then show the host image directly below its paragraph.
                for image in ChatImageLink.links(in: line) where previewed.insert(image.path).inserted {
                    if !lines.isEmpty { parts.append(.text(lines.joined(separator: "\n"))); lines.removeAll() }
                    parts.append(.linkedImage(image.photo(messageId: message.id)))
                }
            }
        }
        if !lines.isEmpty { parts.append(.text(lines.joined(separator: "\n"))) }
        return parts
    }

    private func attachmentAlreadyPreviews(_ photo: Photo) -> Bool {
        let source = URLComponents(string: photo.url)?.queryItems?.first { $0.name == "src" }?.value ?? photo.url
        return source.contains("/generated_images/") && message.photos?.contains {
            $0.type == "image" && $0.name.wholeMatch(of: /Generated image(?: [0-9]+)?\.[A-Za-z]+/) != nil
        } == true
    }

    var body: some View {
        rendered(parts(message.visibleText))
    }

    private func rendered(_ content: [Part]) -> some View {
        ForEach(content.indices, id: \.self) { index in
            switch content[index] {
            case .text(let text):
                PacedReply(messageID: message.id, text: text, lead: lead,
                           streaming: message.streaming == true && index == content.indices.last)
            case .media(let photo): MessageAttachments(photos: [photo], published: true, compact: attachmentAlreadyPreviews(photo))
            case .linkedImage(let photo): MessageAttachments(photos: [photo], published: true, linkedImage: true, compact: attachmentAlreadyPreviews(photo))
            case .card(let card): ResultCardView(card: card)
            }
        }
    }
}
