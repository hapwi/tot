import SwiftUI

struct BrowserSignInPrompts: View {
    @Environment(TotStore.self) private var store
    @State private var selected: BackendState.BrowserSignIn?

    private var requests: [BackendState.BrowserSignIn] {
        store.connection?.canAnswer == true ? store.state?.browserSignIns ?? [] : []
    }

    var body: some View {
        if !requests.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(requests) { request in
                        Button {
                            selected = request
                        } label: {
                            Label("Sign in to \(request.origin)", systemImage: "lock")
                                .lineLimit(1)
                        }
                        .buttonStyle(.bordered)
                    }
                }
            }
            .scrollIndicators(.hidden)
            .sheet(item: $selected) { request in
                BrowserSignInForm(request: request).phoneDrawerSurface()
            }
            .onChange(of: requests.map(\.id)) { _, ids in
                if let selected, !ids.contains(selected.id) { self.selected = nil }
            }
        }
    }
}

private struct BrowserSignInForm: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var username = ""
    @State private var secret = ""
    @State private var sending = false
    @State private var failed = false
    let request: BackendState.BrowserSignIn

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(request.origin).textSelection(.enabled)
                    if request.username {
                        TextField("Username or email", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    SecureField(request.kind == "code" ? "One-time code" : "Password", text: $secret)
                } footer: {
                    Text("\(request.title) is waiting. Tot sends these details once to the open sign-in page.")
                }
                if failed {
                    Text("Couldn’t send this private answer. Check your connection and request.")
                        .foregroundStyle(.secondary)
                }
                Button("Sign in privately") { Task { await answer(declined: false) } }
                    .disabled(sending || secret.isEmpty || (request.username && username.isEmpty))
                Button("Decline") { Task { await answer(declined: true) } }.disabled(sending)
            }
            .phoneListSurface()
            .navigationTitle("Private browser sign-in")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func answer(declined: Bool) async {
        guard !sending, let api = store.api else { return }
        sending = true
        failed = false
        defer { sending = false }
        var body = ["id": request.id, "action": declined ? "decline" : "submit"]
        if !declined {
            body["secret"] = secret
            if request.username { body["username"] = username }
        }
        secret = ""
        username = ""
        do {
            try await api.post("/api/browser-sign-in/answer", body)
            dismiss()
        } catch {
            failed = true
        }
    }
}
