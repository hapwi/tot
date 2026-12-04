import SwiftUI
import CryptoKit

/// Uses the same authenticated, project-ID-only icon endpoint as the web task rows.
struct ProjectIconView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.colorScheme) private var scheme
    @Environment(\.conversationTheme) private var theme
    @Environment(\.displayScale) private var displayScale
    let projectId: String?
    var size: CGFloat = 14
    var name: String? = nil
    @State private var loadedIcon: (scope: [String], image: CGImage)?
    /// The stock 32px Tot favicon is the same artwork as our bundled high-density icon.
    private static let stockFavicon = "9be2773a0941fceea99a7b63840db3c8711c49562b429c284241df28b2d7cec3"

    var body: some View {
        let projects = store.state?.discovery?.projects
        let project = projects?.first { $0.id == projectId }
        let version = project?.faviconVersion ?? project?.faviconPath
        let scope: [String]? = store.connection.flatMap { connection in
            projectId.map { [connection.instanceId, connection.origin, connection.deviceId, $0] }
        }
        let canShowIcon = projects == nil || version?.isEmpty == false
        let pixels = size * displayScale > 96 ? 192 : 96
        let shape = RoundedRectangle(cornerRadius: max(3, size * 0.27), style: .continuous)
        let badge = name.flatMap { $0.isEmpty ? nil : $0 }
        Group {
            if canShowIcon, let loadedIcon, loadedIcon.scope == scope {
                Image(decorative: loadedIcon.image, scale: displayScale).resizable().interpolation(.high).scaledToFit()
                    .clipShape(shape.inset(by: 1))
                    .background(theme.card, in: shape)
            } else if let badge {
                initials(badge, in: shape)
            } else {
                Image(systemName: "folder").font(.system(size: size * 0.54, weight: .medium))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .foregroundStyle(theme.mutedForeground)
                    .background(theme.card, in: shape)
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay { shape.strokeBorder(.white.opacity(scheme == .dark ? 0.13 : 0.35)) }
        .accessibilityHidden(true)
        .task(id: (scope ?? []) + [version ?? "", String(canShowIcon), String(pixels)]) {
            guard canShowIcon, let scope, let projectId, let api = store.api else { return }
            let key = "project:" + projectId + ":\(pixels)"
            let cache = AvatarImageCache.shared
            let cached = await cache.read(key, for: api.record)
            guard !Task.isCancelled, store.api === api else { return }
            if let cached { loadedIcon = (scope, cached.image) }
            guard let version, !version.isEmpty, version != cached?.version else { return }
            do {
                let data = try await api.projectIcon(projectId, version: version)
                let source = data.count <= 16_384 &&
                    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() == Self.stockFavicon
                    ? UIImage(named: "TotProjectIcon")?.pngData() ?? data : data
                guard !Task.isCancelled, store.api === api,
                      let image = await cache.accept(source, key: key, version: version, record: api.record, size: pixels),
                      !Task.isCancelled, store.api === api else { return }
                loadedIcon = (scope, image)
            } catch {
                // Keep the saved thumbnail during a transient reconnect.
            }
        }
    }
    private func initials(_ name: String, in shape: RoundedRectangle) -> some View {
        // Match desktop's initials and stable light/dark colors for projects without artwork.
        let dark = scheme == .dark
        let colors: [(UInt32, UInt32)] = dark
            ? [(0x3D2F45, 0xE8C6EE), (0x283C40, 0xBBE3DD), (0x41352A, 0xF0D2AE), (0x2F354A, 0xCDD8FF)]
            : [(0xEDE0F2, 0x5A3366), (0xDCEEEB, 0x225459), (0xF3E7D8, 0x6B4721), (0xE1E6F7, 0x2E3B66)]
        let index = name.utf8.reduce(0) { ($0 * 31 + Int($1)) % 4 }
        let (base, ink) = colors[index]
        let letters = name.split { !$0.isLetter && !$0.isNumber }.prefix(2).compactMap(\.first)
        let mark = letters.isEmpty ? "•" : String(letters).uppercased()
        return Text(mark)
            .font(.system(size: min(13, max(7, size * 0.42)), weight: .semibold))
            .foregroundStyle(Color(hex: ink)).lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                shape.fill(LinearGradient(colors: [Color(hex: base).mix(with: .white, by: dark ? 0.14 : 0.35),
                                                   Color(hex: base).mix(with: .black, by: dark ? 0.18 : 0.08)],
                                          startPoint: .top, endPoint: .bottom))
            }
    }

}
