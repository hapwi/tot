#if os(iOS)
import AVFAudio
import SwiftUI
import WebKit

@MainActor
final class LiveVoiceTransport: NSObject, WKNavigationDelegate, WKScriptMessageHandler, WKUIDelegate {
    private enum State {
        case waitingForView, loading, capturing, exchanging, connecting, open, closed
    }

    private static let world = WKContentWorld.world(name: "TotLiveVoice")
    private static let messageName = "totLiveVoice"
    private static let messageLimit = 1_048_576

    private let pageURL: URL
    private let exchange: @MainActor (String) async throws -> String
    private let receive: @MainActor ([String: Any]) -> Void
    private weak var webView: WKWebView?
    private var state: State = .waitingForView
    private var exchangeTask: Task<Void, Never>?
    private var pendingEvents: [String] = []
    private var muted = false
    private var playbackMuted = false

    init(pageURL: URL,
         exchange: @escaping @MainActor (String) async throws -> String,
         receive: @escaping @MainActor ([String: Any]) -> Void) {
        self.pageURL = pageURL
        self.exchange = exchange
        self.receive = receive
    }

    func setMuted(_ muted: Bool) {
        self.muted = muted
        if hasBridge {
            run("totLiveVoice.setMuted(muted)", arguments: ["muted": muted])
        }
    }

    func setPlaybackMuted(_ muted: Bool) {
        playbackMuted = muted
        if hasBridge {
            run("totLiveVoice.setPlaybackMuted(muted)", arguments: ["muted": muted])
        }
    }

    func send(_ event: [String: Any]) {
        guard state != .closed else { return }
        guard Self.eventType(event) != nil, JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              data.count <= Self.messageLimit,
              let json = String(data: data, encoding: .utf8) else {
            fail("Couldn’t encode a voice event.")
            return
        }
        if state == .open {
            run("totLiveVoice.send(events)", arguments: ["events": [json]])
        } else if pendingEvents.count < 32 {
            pendingEvents.append(json)
        } else {
            fail("Too many voice events were queued before the connection opened.")
        }
    }

    func close() {
        guard state != .closed else { return }
        state = .closed
        exchangeTask?.cancel()
        exchangeTask = nil
        pendingEvents.removeAll()

        guard let webView else { return }
        self.webView = nil
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: Self.messageName, contentWorld: Self.world)
        webView.configuration.userContentController.removeAllUserScripts()
        webView.setMicrophoneCaptureState(.none, completionHandler: nil)
        webView.setAllMediaPlaybackSuspended(true, completionHandler: nil)
        webView.callAsyncJavaScript("globalThis.totLiveVoice?.close()", arguments: [:], in: nil, in: Self.world) { [weak webView] _ in
            webView?.loadHTMLString("", baseURL: nil)
        }
    }

    fileprivate func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.isUserInteractionEnabled = false
        webView.accessibilityElementsHidden = true

        guard state == .waitingForView else { return webView }
        self.webView = webView
        state = .loading
        webView.navigationDelegate = self
        webView.uiDelegate = self
        let contentController = webView.configuration.userContentController
        contentController.add(self, contentWorld: Self.world, name: Self.messageName)
        contentController.addUserScript(WKUserScript(
            source: Self.script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: Self.world
        ))
        Task { [weak self, weak webView] in
            guard let self, let webView, state == .loading else { return }
            guard matchesPage(pageURL) else {
                fail("Live voice requires the host’s secure media page.")
                return
            }
            var request = URLRequest(url: pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            request.httpShouldHandleCookies = false
            webView.load(request)
        }
        return webView
    }

    private var hasBridge: Bool {
        switch state {
        case .capturing, .exchanging, .connecting, .open: true
        case .waitingForView, .loading, .closed: false
        }
    }

    private func matchesPage(_ url: URL?) -> Bool {
        guard let url, let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let host = components.host, !host.isEmpty,
              components.scheme?.lowercased() == "https",
              host.lowercased() == pageURL.host?.lowercased(),
              (components.port ?? 443) == (pageURL.port ?? 443),
              components.percentEncodedPath == "/api/voice/media" else { return false }
        return components.user == nil && components.password == nil
            && components.percentEncodedQuery == nil && components.percentEncodedFragment == nil
    }

    private func matchesFrame(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && matchesPage(frame.request.url)
            && origin.protocol.lowercased() == "https"
            && origin.host.lowercased() == pageURL.host?.lowercased()
            && (origin.port == 0 ? 443 : origin.port) == (pageURL.port ?? 443)
    }

    private func run(_ script: String, arguments: [String: Any]) {
        webView?.callAsyncJavaScript(script, arguments: arguments, in: nil, in: Self.world) { [weak self] result in
            if case .failure = result {
                self?.fail("The live voice media bridge stopped responding.")
            }
        }
    }

    private func fail(_ message: String) {
        guard state != .closed else { return }
        close()
        receive(["type": "transport.error", "message": message])
    }

    private static func eventType(_ event: [String: Any]) -> String? {
        guard let type = event["type"] as? String, !type.isEmpty, type.utf8.count <= 128,
              !type.hasPrefix("transport.") else { return nil }
        return type
    }

    private func acceptOffer(_ offer: String) {
        state = .exchanging
        exchangeTask = Task { [weak self, exchange] in
            do {
                let answer = try await exchange(offer)
                guard let self, state == .exchanging else { return }
                exchangeTask = nil
                guard answer.hasPrefix("v=0"), answer.utf8.count <= Self.messageLimit else {
                    fail("The host returned an invalid voice connection answer.")
                    return
                }
                state = .connecting
                run("await totLiveVoice.answer(sdp)", arguments: ["sdp": answer])
            } catch {
                self?.fail((error as? TotError)?.localizedDescription ?? "Couldn’t connect live voice through the host.")
            }
        }
    }

    private func acceptEvent(_ json: String) {
        guard state == .connecting || state == .open,
              json.utf8.count <= Self.messageLimit,
              let event = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              let type = Self.eventType(event) else { return }

        if type == "session.created", state == .connecting {
            state = .open
            if !pendingEvents.isEmpty {
                let events = pendingEvents
                pendingEvents.removeAll()
                run("totLiveVoice.send(events)", arguments: ["events": events])
            }
        } else if type == "session.closed" {
            close()
        }
        receive(event)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard hasBridge, message.name == Self.messageName, message.webView === webView,
              matchesFrame(message.frameInfo), let body = message.body as? [String: Any],
              let kind = body["kind"] as? String else { return }

        switch kind {
        case "offer":
            if state == .capturing, let sdp = body["sdp"] as? String,
               sdp.hasPrefix("v=0"), sdp.utf8.count <= Self.messageLimit {
                acceptOffer(sdp)
            }
        case "event":
            if let json = body["json"] as? String { acceptEvent(json) }
        case "audio":
            if state == .open, let active = body["active"] as? Bool {
                var event: [String: Any] = ["type": "transport.audio", "active": active]
                if let inputActive = body["inputActive"] as? Bool { event["inputActive"] = inputActive }
                if let outputActive = body["outputActive"] as? Bool { event["outputActive"] = outputActive }
                receive(event)
            }
        case "error":
            if let text = body["message"] as? String, text.utf8.count <= 512 { fail(text) }
        default:
            break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let allowed = webView === self.webView && state == .loading
            && navigationAction.targetFrame?.isMainFrame == true
            && navigationAction.request.httpMethod == "GET"
            && matchesPage(navigationAction.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        let response = navigationResponse.response as? HTTPURLResponse
        let allowed = webView === self.webView && state == .loading && navigationResponse.isForMainFrame
            && response?.statusCode == 200 && response?.mimeType == "text/html" && matchesPage(response?.url)
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed && navigationResponse.isForMainFrame { fail("Couldn’t load the live voice media page.") }
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        fail("The live voice media page redirected unexpectedly.")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard state == .loading else { return }
        guard matchesPage(webView.url) else {
            fail("The live voice media page changed unexpectedly.")
            return
        }
        state = .capturing
        run("await totLiveVoice.start(muted, playbackMuted)",
            arguments: ["muted": muted, "playbackMuted": playbackMuted])
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        fail("Couldn’t load the live voice media page.")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        fail("Couldn’t load the live voice media page.")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail("The live voice media process stopped.")
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        guard webView === self.webView, state == .capturing, type == .microphone, matchesFrame(frame),
              origin.protocol == frame.securityOrigin.protocol, origin.host == frame.securityOrigin.host,
              origin.port == frame.securityOrigin.port else {
            decisionHandler(.deny)
            return
        }
        Task { [weak self] in
            let allowed = await AVAudioApplication.requestRecordPermission()
            decisionHandler(allowed && self?.state == .capturing ? .grant : .deny)
        }
    }

    private static let script = #"""
    (() => {
        let connection, channel, microphone, audio, outputTrack;
        let closed = false;
        let muted = false, playbackMuted = false;
        let connectTimeout, disconnectTimeout, sampleTimer, cancelICE;
        let quietSince, lastActive, lastInputActive, lastOutputActive, lastAudioReport = 0, outputUntil = 0;
        let previousStats = new Map();

        function post(kind, fields) {
            if (!closed) webkit.messageHandlers.totLiveVoice.postMessage({ kind, ...fields });
        }

        function close() {
            if (closed) return;
            closed = true;
            clearTimeout(connectTimeout);
            clearTimeout(disconnectTimeout);
            clearTimeout(sampleTimer);
            cancelICE?.();
            microphone?.getTracks().forEach(track => track.stop());
            if (audio) {
                audio.pause();
                audio.srcObject = null;
                audio.remove();
            }
            outputTrack?.stop();
            channel?.close();
            connection?.close();
        }

        function fail(message) {
            try {
                post("error", { message });
            } finally {
                close();
            }
        }

        function waitForICE(peer) {
            if (peer.iceGatheringState === "complete") return Promise.resolve();
            return new Promise((resolve, reject) => {
                const timeout = setTimeout(() => finish(new Error("ICE gathering timed out")), 10_000);
                function finish(error) {
                    clearTimeout(timeout);
                    peer.removeEventListener("icegatheringstatechange", changed);
                    cancelICE = undefined;
                    if (error) reject(error);
                    else resolve();
                }
                function changed() {
                    if (peer.iceGatheringState === "complete") finish();
                }
                cancelICE = () => finish(new Error("Connection closed"));
                peer.addEventListener("icegatheringstatechange", changed);
                changed();
            });
        }

        function level(stat) {
            const previous = previousStats.get(stat.id);
            if (previous && Number.isFinite(stat.totalAudioEnergy) && Number.isFinite(stat.totalSamplesDuration)) {
                const time = stat.totalSamplesDuration - previous.totalSamplesDuration;
                const energy = stat.totalAudioEnergy - previous.totalAudioEnergy;
                if (time > 0 && energy >= 0) return Math.sqrt(energy / time);
                if (time === 0 && energy === 0 && stat.type === "inbound-rtp") return 0;
            }
            if (Number.isFinite(stat.audioLevel)) return stat.audioLevel;
        }

        function reportAudio(active, outputActive, inputActive = false, now = performance.now()) {
            if (active === lastActive && outputActive === lastOutputActive && inputActive === lastInputActive && now - lastAudioReport < 2_000) return;
            lastActive = active;
            lastInputActive = inputActive;
            lastOutputActive = outputActive;
            lastAudioReport = now;
            post("audio", { active, inputActive, outputActive });
        }

        async function sampleAudio() {
            try {
                const report = await connection.getStats();
                if (closed || connection.connectionState !== "connected") {
                    quietSince = undefined;
                    reportAudio(true, false);
                    return;
                }

                const nextStats = new Map();
                const canHearOutput = !playbackMuted && audio && !audio.paused && !outputTrack.muted;
                let inputLevel = muted ? 0 : undefined;
                let outputLevel = canHearOutput ? undefined : 0;
                for (const stat of report.values()) {
                    if (stat.kind !== "audio") continue;
                    if (stat.type === "media-source" && !muted) {
                        inputLevel = level(stat) ?? inputLevel;
                        nextStats.set(stat.id, stat);
                    }
                    if (stat.type === "inbound-rtp" && canHearOutput) {
                        const receivedLevel = level(stat);
                        if (receivedLevel !== undefined) outputLevel = Math.max(outputLevel ?? 0, receivedLevel);
                        nextStats.set(stat.id, stat);
                    }
                }
                previousStats = nextStats;

                const now = performance.now();
                if (outputLevel > 0.006) outputUntil = now + 450;
                const outputActive = !playbackMuted && now < outputUntil;
                const inputActive = inputLevel > 0.012;
                const active = inputActive || outputActive;
                if (active || inputLevel === undefined || outputLevel === undefined) quietSince = undefined;
                else quietSince ??= now;

                // Require a measured quiet interval in both directions before allowing idle close.
                reportAudio(quietSince === undefined || now - quietSince < 750, outputActive, inputActive, now);
            } catch {
                quietSince = undefined;
                reportAudio(true, false);
            } finally {
                if (!closed) sampleTimer = setTimeout(sampleAudio, 150);
            }
        }

        function play(track) {
            if (closed || track.kind !== "audio" || outputTrack) return;
            outputTrack = track;
            audio = document.createElement("audio");
            audio.muted = playbackMuted;
            audio.srcObject = new MediaStream([track]);
            document.body.append(audio);
            audio.play().catch(() => fail("Live voice playback could not start."));
        }

        globalThis.totLiveVoice = {
            async start(initialMuted, initialPlaybackMuted) {
                muted = initialMuted;
                playbackMuted = initialPlaybackMuted;
                let stream;
                try {
                    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                } catch {
                    fail("Live voice couldn’t access the microphone.");
                    return;
                }
                if (closed) {
                    stream.getTracks().forEach(track => track.stop());
                    return;
                }
                microphone = stream;
                connectTimeout = setTimeout(() => fail("The live voice connection timed out."), 30_000);
                try {
                    const peer = new RTCPeerConnection();
                    connection = peer;
                    peer.ontrack = event => play(event.track);
                    peer.onconnectionstatechange = () => {
                        clearTimeout(disconnectTimeout);
                        if (peer.connectionState === "failed") fail("The live voice connection failed.");
                        if (peer.connectionState === "disconnected") {
                            disconnectTimeout = setTimeout(() => fail("The live voice connection was lost."), 5_000);
                        }
                    };
                    const track = stream.getAudioTracks()[0];
                    track.enabled = !muted;
                    track.onended = () => fail("Live voice microphone access ended.");
                    peer.addTrack(track, stream);

                    channel = peer.createDataChannel("oai-events");
                    channel.onclose = () => fail("The live voice event channel closed unexpectedly.");
                    channel.onerror = () => fail("The live voice event channel failed.");
                    channel.onmessage = ({ data }) => {
                        if (typeof data !== "string" || data.length > 1_048_576) return;
                        let event;
                        try { event = JSON.parse(data); } catch { return; }
                        if (typeof event?.type !== "string") return;
                        if (event.type === "session.created" && connectTimeout !== undefined) {
                            clearTimeout(connectTimeout);
                            connectTimeout = undefined;
                            sampleAudio();
                        }
                        post("event", { json: data });
                        if (event.type === "session.closed") close();
                    };

                    await peer.setLocalDescription(await peer.createOffer());
                    if (closed) return;
                    await waitForICE(peer);
                    if (!closed) post("offer", { sdp: peer.localDescription.sdp });
                } catch {
                    fail("Couldn’t prepare the live voice connection.");
                }
            },
            async answer(sdp) {
                if (!closed) await connection.setRemoteDescription({ type: "answer", sdp });
            },
            setMuted(value) {
                muted = value;
                microphone?.getAudioTracks().forEach(track => { track.enabled = !value; });
            },
            setPlaybackMuted(value) {
                playbackMuted = value;
                if (value) outputUntil = 0;
                if (audio) audio.muted = value;
            },
            send(events) {
                if (closed) return;
                for (const event of events) channel.send(event);
            },
            close
        };
        window.addEventListener("pagehide", close, { once: true });
    })();
    """#
}

struct LiveVoiceMediaView: View {
    let transport: LiveVoiceTransport

    var body: some View {
        MediaView(transport: transport)
            .id(ObjectIdentifier(transport))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private struct MediaView: UIViewRepresentable {
        let transport: LiveVoiceTransport

        func makeCoordinator() -> LiveVoiceTransport { transport }
        func makeUIView(context: Context) -> WKWebView { transport.makeWebView() }
        func updateUIView(_ webView: WKWebView, context: Context) {}

        static func dismantleUIView(_ webView: WKWebView, coordinator: LiveVoiceTransport) {
            coordinator.close()
        }
    }
}
#endif
