import SwiftUI
import UIKit

/// A window-wide cover also protects UIKit Markdown, presented sheets and browser content.
struct SnapshotPrivacyShield: UIViewRepresentable {
    func makeUIView(context: Context) -> ShieldObserver { ShieldObserver() }
    func updateUIView(_ uiView: ShieldObserver, context: Context) { }

    final class ShieldObserver: UIView {
        private var cover: UIView?

        override init(frame: CGRect) {
            super.init(frame: frame)
            NotificationCenter.default.addObserver(self, selector: #selector(hideContent), name: UIApplication.willResignActiveNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(hideContent), name: UIApplication.didEnterBackgroundNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(showContent), name: UIApplication.didBecomeActiveNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
        deinit { NotificationCenter.default.removeObserver(self) }

        @objc private func hideContent() {
            guard cover == nil, let window else { return }
            window.endEditing(true)
            let shield = UIView(frame: window.bounds)
            shield.backgroundColor = .systemBackground
            shield.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            shield.accessibilityIdentifier = "tot.private-preview"
            let stack = UIStackView()
            stack.axis = .vertical; stack.alignment = .center; stack.spacing = 14
            let image = UIImageView(image: UIImage(named: "CompanionPebble"))
            image.contentMode = .scaleAspectFit
            image.widthAnchor.constraint(equalToConstant: 72).isActive = true
            image.heightAnchor.constraint(equalToConstant: 72).isActive = true
            let title = UILabel()
            title.text = "Tot"; title.font = .preferredFont(forTextStyle: .title2)
            let subtitle = UILabel()
            subtitle.text = "Your conversation is private"
            subtitle.font = .preferredFont(forTextStyle: .subheadline)
            subtitle.textColor = .secondaryLabel
            stack.addArrangedSubview(image); stack.addArrangedSubview(title); stack.addArrangedSubview(subtitle)
            stack.translatesAutoresizingMaskIntoConstraints = false
            shield.addSubview(stack)
            NSLayoutConstraint.activate([
                stack.centerXAnchor.constraint(equalTo: shield.centerXAnchor),
                stack.centerYAnchor.constraint(equalTo: shield.centerYAnchor),
                stack.leadingAnchor.constraint(greaterThanOrEqualTo: shield.leadingAnchor, constant: 24),
                stack.trailingAnchor.constraint(lessThanOrEqualTo: shield.trailingAnchor, constant: -24)
            ])
            window.addSubview(shield)
            shield.layoutIfNeeded()
            cover = shield
        }

        @objc private func showContent() { cover?.removeFromSuperview(); cover = nil }
    }
}
