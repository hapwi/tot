import CoreGraphics
import Foundation
import ImageIO
import Synchronization
import UniformTypeIdentifiers

private final class ComposerUploadFixture: URLProtocol, @unchecked Sendable {
    static let failOnce = Mutex(true)
    static let uploadedBodies = Mutex<[Data]>([])
    static let uploadDelay = Mutex<TimeInterval>(0.18)

    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "composer-upload.invalid"
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let body: Data
        if let direct = request.httpBody {
            body = direct
        } else if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var collected = Data()
            var buffer = [UInt8](repeating: 0, count: 16_384)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                collected.append(buffer, count: n)
            }
            body = collected
        } else {
            body = Data()
        }
        let delay = Self.uploadDelay.withLock { $0 }
        if delay > 0 { Thread.sleep(forTimeInterval: delay) }
        let shouldFail = Self.failOnce.withLock { value -> Bool in
            if value { value = false; return true }
            return false
        }
        if shouldFail {
            let response = HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil,
                                           headerFields: ["X-Tot-Instance": "composer-fixture"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":"Host busy"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let count = Self.uploadedBodies.withLock { list -> Int in
            list.append(body)
            return list.count
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                       headerFields: ["X-Tot-Instance": "composer-fixture"])!
        let json = #"{"id":"photo-\#(count)","type":"image","name":"Photo.jpg","mimeType":"image/jpeg","sizeBytes":\#(body.count),"url":"/api/photo?id=photo-\#(count)"}"#
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

extension ProtocolChecks {
    static func savedConversation() throws {
        let instance = UUID().uuidString
        defer { try? ConversationSnapshot.remove(instance) }
        let source: [String: Any] = [
            "instanceId": instance, "rev": 42,
            "preferences": ["nickname": "Tot"],
            "messages": [["id": "reply", "role": "assistant", "text": "Your result is ready.", "created_at": "2026-11-01T10:00:00Z"]],
            "workSummary": ["items": [["id": "task", "title": "Review", "state": "done", "label": "Done"]]],
            "pendingInputs": [["key": "approval", "status": "pending"]],
            "coordinator": ["pending": [["key": "permission", "status": "pending"]]],
            "devices": [["accessToken": "never-cache-this"]]
        ]
        let device = UUID().uuidString
        let speaker = ConversationSnapshot.SpeakerIdentity(id: "project-bot", name: "Pick’em", icon: nil,
                                                          color: "violet", version: "1", projectId: "project")
        try ConversationSnapshot.save(JSONSerialization.data(withJSONObject: source), instance: instance,
                                      speakerDevice: device, speakers: [speaker])
        let saved = try ConversationSnapshot.load(instance)!
        let restored = try JSONDecoder().decode(BackendState.self, from: saved.payload)
        check(restored.messages.first?.text == "Your result is ready.")
        check(saved.speakerDevice == device && saved.speakers?.first?.projectId == "project")
        check(saved.speakers?.first?.name == "Pick’em")
        struct Legacy: Encodable { let savedAt: Date; let payload: Data }
        let legacy = try JSONEncoder().encode(Legacy(savedAt: saved.savedAt, payload: saved.payload))
        let olderCopy = try JSONDecoder().decode(ConversationSnapshot.self, from: legacy)
        check(olderCopy.speakers == nil && olderCopy.speakerDevice == nil)
        check(!String(decoding: saved.payload, as: UTF8.self).contains("workSummary"), "The saved copy keeps no task list.")
        check(restored.pendingInputs.isEmpty && restored.coordinator == nil)
        check(!String(decoding: saved.payload, as: UTF8.self).contains("never-cache-this"))
        check(restored.rev == 42)
        check(ConnectionIssue.describe(URLError(.notConnectedToInternet), endpoint: nil).title == "Network unavailable")
        check(ConnectionIssue.describe(TotError.http(503, "unavailable"), endpoint: nil).title == "Host needs attention")
        check(ConnectionIssue.describe(TotError.http(401, "expired"), endpoint: nil).title == "Pairing required")
        let outage = ConnectionIssue.describe(URLError(.cannotConnectToHost), endpoint: nil)
        check(ConnectionIssue.conversationTitle(threadCurrent: true, hasThreadWindow: true,
                                                hostConnected: false, restoredSnapshot: false,
                                                writeReady: true, issue: outage) == nil,
              "A live conversation must not show an outage from another request.")
        check(ConnectionIssue.conversationTitle(threadCurrent: false, hasThreadWindow: true,
                                                hostConnected: true, restoredSnapshot: false,
                                                writeReady: true, issue: nil) == "Syncing conversation…")
        check(ConnectionIssue.conversationTitle(threadCurrent: false, hasThreadWindow: true,
                                                hostConnected: false, restoredSnapshot: false,
                                                writeReady: false, issue: outage) == "Host unavailable")
        check(ConnectionIssue.conversationTitle(threadCurrent: false, hasThreadWindow: false,
                                                hostConnected: true, restoredSnapshot: false,
                                                writeReady: true, issue: nil) == nil)

        var tracker = HostUpdateTracker()
        let installing = BackendClient.HostUpdateNotice.Request(id: "upd-1", version: "0.6.0-alpha.8", phase: .installing)
        tracker.restorePersisted(installing)
        check(tracker.title(phase: "Connected", hasConnectionIssue: false) == nil,
              "A persisted update record must not announce Updating your Tot host on Main while connected.")
        check(tracker.title(phase: "Paused", hasConnectionIssue: false) == nil,
              "Backgrounding must not flash Updating your Tot host on Main.")
        check(tracker.title(phase: "Disconnected", hasConnectionIssue: false) == nil)
        check(tracker.title(phase: "Reconnecting", hasConnectionIssue: false) == "Updating your Tot host",
              "A persisted installing record explains a real reconnect while the host restarts.")
        check(tracker.clearStalePersistedIfUnconfirmed(),
              "Unconfirmed persisted update state clears once live traffic arrives without a host-update notice.")
        check(tracker.title(phase: "Reconnecting", hasConnectionIssue: true) == nil)

        // Main-only connected sync control: a connected Main socket resync with a queued or downloading
        // update must show "Syncing conversation…", never "Updating your Tot host".
        let mainSyncTitle = ConnectionIssue.conversationTitle(
            threadCurrent: false, hasThreadWindow: true, hostConnected: true,
            restoredSnapshot: false, writeReady: true, issue: nil
        )
        check(mainSyncTitle == "Syncing conversation…")
        let downloading = BackendClient.HostUpdateNotice.Request(id: "upd-2", version: "0.6.0-alpha.9", phase: .downloading)
        let dlObs = tracker.observe(.init(instanceId: instance, request: downloading), expectedInstanceId: instance)
        check(dlObs.persistRequest == downloading && !dlObs.clearPersisted)
        check(tracker.title(phase: "Connected", hasConnectionIssue: false) == nil,
              "Downloading a host update while connected must not hijack Main's sync banner.")
        check(tracker.title(phase: "Paused", hasConnectionIssue: false) == nil,
              "Backgrounding while downloading must not flash Updating your Tot host on Main.")
        check(tracker.title(phase: "Reconnecting", hasConnectionIssue: false) == nil,
              "Routine foreground resume without an outage must not flash Updating your Tot host while downloading.")
        check((tracker.title(phase: "Connected", hasConnectionIssue: false) ?? mainSyncTitle) == "Syncing conversation…")
        check(tracker.title(phase: "Reconnecting", hasConnectionIssue: true) == "Updating your Tot host",
              "An actual connection failure while downloading reports the host update.")

        // Genuine update transition control: live installing -> restart -> completed -> restored.
        let liveInstalling = BackendClient.HostUpdateNotice.Request(id: "upd-2", version: "0.6.0-alpha.9", phase: .installing)
        let instObs = tracker.observe(.init(instanceId: instance, request: liveInstalling), expectedInstanceId: instance)
        check(instObs.persistRequest == liveInstalling)
        check(tracker.title(phase: "Connected", hasConnectionIssue: false) == "Updating your Tot host")
        check(tracker.title(phase: "Reconnecting", hasConnectionIssue: true) == "Updating your Tot host")

        let wrongInstanceObs = tracker.observe(.init(instanceId: "other-instance", request: nil), expectedInstanceId: instance)
        check(!wrongInstanceObs.clearPersisted && tracker.current == liveInstalling)

        let completed = BackendClient.HostUpdateNotice.Request(id: "upd-2", version: "0.6.0-alpha.9", phase: .completed)
        let doneObs = tracker.observe(.init(instanceId: instance, request: completed), expectedInstanceId: instance)
        check(doneObs.clearPersisted && doneObs.scheduleRefresh && doneObs.retrySocket,
              "Completed update must clear persisted state immediately so relaunch cannot resurrect installing.")
        check(tracker.title(phase: "Connected", hasConnectionIssue: false) == "Restoring your conversation")
        let replayObs = tracker.observe(.init(instanceId: instance, request: liveInstalling), expectedInstanceId: instance)
        check(replayObs.persistRequest == nil && tracker.current == completed,
              "A stale repeat of a settled update must not re-enter Updating your Tot host.")
        check(tracker.markSnapshotReceived(forUpdateID: "upd-2"))
        check(tracker.finishRestoreIfReady(restoredSnapshot: false, hostConnected: true, projecting: false, conversationReady: true))
        check(tracker.title(phase: "Connected", hasConnectionIssue: false) == nil && tracker.current == nil)

        // Jump to latest must stay hidden whenever the scroll view is already at the end,
        // even if floating dock cards (like a host-update pill stacked above AgentsBar) cover
        // the bottom edge of the latest message and make latestIsReadable false.
        check(!TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: true, latestIsReadable: false),
              "At the physical end with overlapping dock cards, Jump to latest must not appear.")
        check(!TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: true, latestIsReadable: true))
        check(!TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: true, latestIsReadable: nil))
        check(!TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: false, latestIsReadable: true),
              "When only the empty card slot sits below a readable latest message, Jump to latest stays hidden.")
        check(TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: false, latestIsReadable: false),
              "Scrolled into older history with unread content below must show Jump to latest.")
        check(TranscriptJumpVisibility.isVisible(landed: true, following: false, atEnd: false, latestIsReadable: nil))
        check(!TranscriptJumpVisibility.isVisible(landed: true, following: true, atEnd: false, latestIsReadable: false))
        check(!TranscriptJumpVisibility.isVisible(landed: false, following: false, atEnd: false, latestIsReadable: false))
        print("Saved conversation: result restoration without a task list, secret and approval exclusion, host update state tracking, jump-to-latest visibility, and actionable connection errors passed")
    }

    static func imageReply() {
        let link = "[Download the turkey icon](/tmp/nfl/turkey%20icon.png)"
        let path = "/tmp/nfl/turkey icon.png"
        let message = ChatMessage(id: "reply", role: "assistant", text: "[[act-as:nfl-pickem]] " + link,
                                  work_id: nil, run_id: nil, created_at: "2026-11-25T08:56:00Z")
        check(message.replyExcerpt == "Download the turkey icon", "Composer quotes must not show a raw host file path.")
        check(message.replyImage?.photo.url == path && message.replyImage?.linked == true)
        check(message.personaReply?.id == "nfl-pickem")
        check(ChatImageLink.first(in: "![Turkey](/tmp/turkey.png)")?.label == "Turkey")
        check(ChatImageLink.first(in: "`" + link + "`") == nil)
        check(ChatImageLink.first(in: "[Outside](https://example.com/image.png)") == nil)
        let photo = Photo(id: "photo", type: "image", name: "photo.png", mimeType: "image/png", sizeBytes: 64, url: "/api/photo?id=photo")
        let attachment = ChatMessage(id: "attachment", role: "assistant", text: "", work_id: nil,
                                     run_id: nil, created_at: message.created_at, photos: [photo])
        check(attachment.replyExcerpt == "Image")
        check(attachment.replyImage?.photo.id == "photo" && attachment.replyImage?.linked == false)
        print("Image reply previews: linked images, image attachments, readable labels, and host-only detection passed")
    }

    @MainActor
    static func composerAttachments() async throws {
        let cs = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(data: nil, width: 2400, height: 1800, bitsPerComponent: 8, bytesPerRow: 2400 * 4,
                            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(red: 0.25, green: 0.55, blue: 0.85, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: 2400, height: 1800))
        let out = NSMutableData()
        let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        check(CGImageDestinationFinalize(dest))
        let sourceData = out as Data
        let expectedUploadBytes = try ImagePreparation.jpeg(sourceData)

        ComposerUploadFixture.failOnce.withLock { $0 = true }
        ComposerUploadFixture.uploadedBodies.withLock { $0 = [] }
        ComposerUploadFixture.uploadDelay.withLock { $0 = 0.20 }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ComposerUploadFixture.self]
        let api = BackendClient(record: ConnectionRecord(endpoint: "https://composer-upload.invalid",
            instanceId: "composer-fixture", origin: "https://composer-upload.invalid", deviceId: "phone",
            accessToken: "fixture", expiresAt: nil, scopes: ["chat:write"]), configuration: config)
        defer { api.close() }

        let pipeline = ComposerAttachmentPipeline()
        var ready: [Photo] = []
        var errors: [String] = []
        let clock = ContinuousClock()
        let start = clock.now
        let id = pipeline.enqueue(
            source: ImagePreparation.stagedImage(sourceData, name: "Photo"),
            api: api,
            existingCount: { ready.count },
            existingImageBytes: { ready.reduce(0) { $0 + $1.sizeBytes } },
            isCurrentAPI: { true },
            rememberPreview: { _, _, _ in },
            onReady: { ready.append(contentsOf: $0) },
            onError: { errors.append($0) }
        )
        check(id != nil)
        // Local preview thumbnail must arrive well before the 200ms network upload finishes.
        var previewElapsed: Duration?
        for _ in 0..<200 {
            if let item = pipeline.items.first, item.thumbnail != nil {
                previewElapsed = start.duration(to: clock.now)
                break
            }
            try await Task.sleep(for: .milliseconds(2))
        }
        check(previewElapsed != nil && previewElapsed! < .milliseconds(150),
              "Local composer preview must appear before slow upload finishes: \(String(describing: previewElapsed))")
        check(pipeline.hasInFlight, "Upload must still block send while in flight.")
        // First upload fails with HTTP 503; thumbnail and retryable state must remain.
        for _ in 0..<200 where pipeline.hasInFlight {
            try await Task.sleep(for: .milliseconds(10))
        }
        check(pipeline.items.first?.failureMessage != nil && pipeline.items.first?.retryable == true)
        check(pipeline.items.first?.thumbnail != nil, "Failed upload retains its local preview for retry.")
        check(!errors.isEmpty && ready.isEmpty)

        // Retry reuses cached prepared JPEG bytes and succeeds with exact upload bytes.
        pipeline.retry(id: id!)
        for _ in 0..<200 where pipeline.hasInFlight {
            try await Task.sleep(for: .milliseconds(10))
        }
        check(pipeline.isEmpty && ready.count == 1)
        let uploaded = ComposerUploadFixture.uploadedBodies.withLock { $0 }
        check(uploaded.count == 1 && uploaded[0] == expectedUploadBytes,
              "Retry upload must preserve exact ImagePreparation.jpeg bytes.")

        // Invalid image fails as non-retryable without blocking later attachments.
        let badId = pipeline.enqueue(
            source: ImagePreparation.stagedImage(Data("not-an-image".utf8), name: "Broken"),
            api: api,
            existingCount: { ready.count },
            existingImageBytes: { ready.reduce(0) { $0 + $1.sizeBytes } },
            isCurrentAPI: { true },
            rememberPreview: { _, _, _ in },
            onReady: { ready.append(contentsOf: $0) },
            onError: { errors.append($0) }
        )
        for _ in 0..<200 where pipeline.hasInFlight {
            try await Task.sleep(for: .milliseconds(5))
        }
        check(pipeline.items.first?.id == badId && pipeline.items.first?.retryable == false)
        pipeline.remove(id: badId!)
        check(pipeline.isEmpty)
        print("Composer attachments: immediate local preview (\(previewElapsed!)), preserved upload bytes, failure retention, and retry passed")
    }
}
