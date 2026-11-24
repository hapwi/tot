import SwiftUI
import UIKit

/// The keyboard moves the visible chat viewport through Auto Layout, including during a drag.
/// The outer SwiftUI view owns the other safe areas, so the hosted chat only lays out its content.
struct KeyboardViewport<Content: View>: UIViewControllerRepresentable {
    let content: Content

    func makeUIViewController(context: Context) -> Controller {
        Controller(root: HostedContent(content: content, environment: context.environment))
    }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.host.rootView = HostedContent(content: content, environment: context.environment)
    }

    struct HostedContent: View {
        let content: Content
        let environment: EnvironmentValues

        var body: some View { content.environment(\.self, environment) }
    }

    final class Controller: UIViewController {
        let host: UIHostingController<HostedContent>

        init(root: HostedContent) {
            host = UIHostingController(rootView: root)
            super.init(nibName: nil, bundle: nil)
            host.safeAreaRegions = []
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

        override func viewDidLoad() {
            super.viewDidLoad()
            let keyboard = view.keyboardLayoutGuide
            // This container already ends at the outer safe area when the keyboard is hidden.
            keyboard.usesBottomSafeArea = false
            addChild(host)
            let hosted = host.view!
            hosted.backgroundColor = .clear
            hosted.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(hosted)
            NSLayoutConstraint.activate([
                hosted.topAnchor.constraint(equalTo: view.topAnchor),
                hosted.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                hosted.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                hosted.bottomAnchor.constraint(equalTo: keyboard.topAnchor),
            ])
            host.didMove(toParent: self)
        }
    }
}
