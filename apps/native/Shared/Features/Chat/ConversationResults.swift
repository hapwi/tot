import SwiftUI

struct PublishedResultButton: View {
    let id: String
    let title: String
    var artifact = false
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            Label(title, systemImage: artifact ? "rectangle.on.rectangle" : "doc.text")
                .multilineTextAlignment(.leading).frame(minHeight: 44)
        }.sheet(isPresented: $showing) {
            NavigationStack {
                PublishedResultView(id: id, title: title, artifact: artifact)
                    .toolbar { Button("Done") { showing = false } }
            }.sheetSizing()
        }
    }
}

struct ConversationResults: View {
    @Environment(TotStore.self) private var store
    let workId: String

    var body: some View {
        let display = store.state?.coordinator?.resultCardDisplays?.first { $0.workId == workId }
        if let display {
            ForEach((store.state?.pullRequests ?? []).filter { display.pullRequests.contains($0.id) }) { pull in
                if let url = URL(string: pull.url), url.scheme == "https" {
                    Link(destination: url) {
                        VStack(alignment: .leading, spacing: 5) {
                            Label(pull.title ?? "Pull request", systemImage: "arrow.triangle.pull")
                            Text("\(pull.repository) #\(pull.number) · \(pull.isDraft == true ? "Draft" : pull.state ?? "Recorded")")
                            if let checks = pull.checks { Text("\(checks.passed) of \(checks.total) checks passed") }
                        }.font(.subheadline).frame(minHeight: 44, alignment: .leading)
                    }
                }
            }
            ForEach((store.state?.releases ?? []).filter { display.releases.contains($0.id) }) { release in
                DisclosureGroup {
                    if let repository = release.repositoryUrl?.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased(),
                       repository == "https://github.com/hapwi/tot" {
                        if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
                            LabeledContent("This app", value: "v\(version)")
                        }
                        if let version = store.state?.service?.version {
                            LabeledContent("Connected Tot host", value: "v\(version)")
                        }
                    }
                    Text(release.summary).textSelection(.enabled)
                    ForEach(release.changes ?? [], id: \.self) { Text($0) }
                    ForEach(release.checks ?? [], id: \.self) { Label($0, systemImage: "checkmark.circle") }
                    if let url = URL(string: release.commitUrl), url.scheme == "https" { Link("View commit", destination: url) }
                } label: { Label("\(release.projectTitle) · \(release.version)", systemImage: "shippingbox") }
            }
        }
        ForEach((store.state?.coordinator?.resultPreviews ?? []).filter { $0.displayWorkId == workId }) {
            PublishedResultButton(id: $0.id, title: $0.title)
        }
    }
}
