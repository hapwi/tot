import Foundation

/// The host's advertised provider catalog and current selection. No model IDs or options are invented.
struct ComposerConfiguration {
    struct Selection: Decodable, Sendable {
        let providerId: String
        let modelId: String
        let modelTitle: String?
        let options: [String: Value]?
        let runtimeMode: String?
    }
    struct Catalog: Decodable, Sendable {
        let providers: [Provider]
        let projects: [Project]?
    }
    struct Project: Decodable, Sendable {
        let id: String
        let faviconPath: String?
        let faviconVersion: String?
    }
    struct Provider: Decodable, Identifiable, Sendable {
        let driverKind: String?
        let providerInstanceId: String
        let displayName: String?
        let models: [Model]
        let canRunChildTask: Bool?
        var id: String { providerInstanceId }
    }
    struct ProviderAccess: Decodable, Sendable {
        let instanceId: String
        let enabled: Bool
        let installed: Bool
        let auth: String
    }

    static func connectedProviders(_ providers: [Provider], access: [ProviderAccess]?) -> [Provider] {
        let connected = access.map { rows in
            Set(rows.lazy.filter { $0.enabled && $0.installed && $0.auth == "authenticated" }.map(\.instanceId))
        }
        return providers.filter {
            !$0.models.isEmpty && (connected?.contains($0.id) ?? ($0.canRunChildTask == true))
        }
    }
    struct Model: Decodable, Identifiable, Sendable {
        let id: String
        let label: String?
        let options: [Option]?
    }
    struct Option: Decodable, Identifiable, Sendable {
        let id: String
        let label: String
        let type: String
        let options: [Choice]?
        let currentValue: Value?
    }
    struct Choice: Decodable, Identifiable, Sendable {
        let id: String
        let label: String
        let isDefault: Bool?
    }
    enum Value: Codable, Hashable, Sendable {
        case text(String), flag(Bool)
        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let value = try? container.decode(Bool.self) { self = .flag(value) }
            else { self = .text(try container.decode(String.self)) }
        }
        func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self { case .text(let value): try container.encode(value); case .flag(let value): try container.encode(value) }
        }
        var json: Any { switch self { case .text(let value): value; case .flag(let value): value } }
        var label: String { switch self { case .text(let value): value; case .flag(let value): value ? "On" : "Off" } }
    }
}
