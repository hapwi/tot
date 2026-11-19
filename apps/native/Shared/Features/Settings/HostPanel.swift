import Foundation

/// Each destination opens the same settings component that desktop uses.
enum HostPanel: String, CaseIterable, Identifiable {
    case projects = "workers", routines, personas = "actas", hapstack
    case review
    case providers, apps, devices = "connection", updates, themes = "tot"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .review: "Review & follow-through"
        case .projects: "Projects"
        case .routines: "Routines"
        case .personas: "Personas"
        case .hapstack: "Hapstack"
        case .providers: "Providers"
        case .apps: "Apps & connections"
        case .devices: "Host & devices"
        case .updates: "Host updates"
        case .themes: "Themes & custom styles"
        }
    }

    var symbol: String {
        switch self {
        case .review: "checklist"
        case .projects: "folder"
        case .routines: "calendar.badge.clock"
        case .personas: "theatermasks"
        case .hapstack: "square.stack.3d.up"
        case .providers: "cpu"
        case .apps: "square.grid.2x2"
        case .devices: "network"
        case .updates: "arrow.down.circle"
        case .themes: "paintpalette"
        }
    }
}
