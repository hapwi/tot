import Foundation
import Observation
import WebKit

@MainActor @Observable
final class BrowserModel {
    var address = ""
    var error: String?
    var confirmation: URL?
    var started = false
    #if DEBUG
    var viewportDiagnostic = ""
    var diagnosticContentMode = ""
    #endif
    private var navigation: Task<Void, Never>?
    private var allowedHTTPHosts: Set<String> = []
    @ObservationIgnored lazy var page: WebPage = {
        var configuration = WebPage.Configuration()
        configuration.applicationNameForUserAgent = WKWebViewConfiguration().applicationNameForUserAgent
        configuration.websiteDataStore = .default()
        return WebPage(configuration: configuration, navigationDecider: BrowserNavigation(model: self))
    }()

    func open(_ text: String) {
        do {
            let url = try BrowserAddress.parse(text)
            if url.scheme == "http", let host = url.host { allowedHTTPHosts.insert(host.lowercased()) }
            address = url.absoluteString; error = nil; started = true
            navigation?.cancel()
            navigation = Task {
                do { for try await _ in page.load(URLRequest(url: url)) { } }
                catch is CancellationError { }
                catch { self.error = error.localizedDescription }
            }
        } catch { self.error = error.localizedDescription }
    }

    func permitsHTTP(_ url: URL) -> Bool { allowedHTTPHosts.contains(url.host?.lowercased() ?? "") }

    func go(_ item: WebPage.BackForwardList.Item) {
        navigation?.cancel(); error = nil
        navigation = Task {
            do { for try await _ in page.load(item) { } }
            catch is CancellationError { }
            catch { self.error = error.localizedDescription }
        }
    }

    func reload() {
        navigation?.cancel(); error = nil
        navigation = Task {
            do { for try await _ in page.reload() { } }
            catch is CancellationError { }
            catch { self.error = error.localizedDescription }
        }
    }

    func stop() { navigation?.cancel(); page.stopLoading() }
}

private struct BrowserNavigation: WebPage.NavigationDeciding {
    weak var model: BrowserModel?

    mutating func decidePolicy(for action: WebPage.NavigationAction, preferences: inout WebPage.NavigationPreferences) async -> WKNavigationActionPolicy {
        #if DEBUG
        model?.diagnosticContentMode = String(describing: preferences.preferredContentMode)
        #endif
        guard let url = action.request.url, BrowserAddress.permits(url) else {
            if action.target?.isMainFrame != false { model?.error = "This browser opens HTTP and HTTPS websites. This link uses another address type." }
            return .cancel
        }
        if url.scheme == "http" && model?.permitsHTTP(url) != true {
            if action.target?.isMainFrame != false { model?.confirmation = url }
            return .cancel
        }
        if action.target == nil {
            model?.confirmation = url
            return .cancel
        }
        return .allow
    }

    mutating func decidePolicy(for response: WebPage.NavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.canShowMimeType else {
            model?.error = "This website returned a download that cannot be displayed here."
            return .cancel
        }
        return .allow
    }
}
