import SwiftUI

/// Published host media has a message-scoped URL. Ordinary Markdown keeps the native renderer.
struct PublishedMessageBody: View, Equatable {
    let message: ChatMessage
    var lead = false
    private enum Part { case text(String), media(Photo), linkedImage(Photo), card(TotResultCard) }

    /// Reply order is kept: prose, host media and native result cards interleave as written.
    private var parts: [Part] {
        ResultSegment.split(message.visibleText, streaming: message.streaming == true).flatMap { segment -> [Part] in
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
                let matches = line.matches(of: /`[^`]*`|(!?)\[([^\]\n]+)\]\(\s*(?:<([^>]+)>|([^\s)]+))\s*\)/)
                for match in matches {
                    guard match.1?.isEmpty == true, let link = match.3 ?? match.4, let file = Self.imagePath(String(link)),
                          previewed.insert(file).inserted else { continue }
                    if !lines.isEmpty { parts.append(.text(lines.joined(separator: "\n"))); lines.removeAll() }
                    let name = URL(fileURLWithPath: file).lastPathComponent
                    parts.append(.linkedImage(Photo(id: message.id + ":" + file, type: "image", name: name,
                                                    mimeType: "image", sizeBytes: 0, url: file)))
                }
            }
        }
        if !lines.isEmpty { parts.append(.text(lines.joined(separator: "\n"))) }
        return parts
    }

    private static func imagePath(_ link: String) -> String? {
        let file: String
        if link.hasPrefix("file:") {
            guard let url = URL(string: link), url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" else { return nil }
            file = url.path
        } else {
            guard !link.hasPrefix("//"), !link.hasPrefix("#"), !link.hasPrefix("?"),
                  link.range(of: #"^[a-z][a-z0-9+.-]*:"#, options: .caseInsensitive.union(.regularExpression)) == nil,
                  let path = link.removingPercentEncoding else { return nil }
            file = path
        }
        guard !file.isEmpty, !file.unicodeScalars.contains(where: { $0.value < 32 }),
              ["png", "jpg", "jpeg", "webp", "gif", "avif"].contains((file as NSString).pathExtension.lowercased()) else { return nil }
        return file
    }

    var body: some View {
        let content = parts
        ForEach(content.indices, id: \.self) { index in
            switch content[index] {
            case .text(let text):
                MarkdownView(text: text, lead: lead, streaming: message.streaming == true && index == content.indices.last)
                    .equatable()
            case .media(let photo): MessageAttachments(photos: [photo], published: true)
            case .linkedImage(let photo): MessageAttachments(photos: [photo], published: true, linkedImage: true)
            case .card(let card): ResultCardView(card: card)
            }
        }
    }
}
