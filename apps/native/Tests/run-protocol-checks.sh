#!/usr/bin/env bash
# Compiles and runs the Foundation-only wire checks. Needs a Swift 6 toolchain (Xcode on a Mac).
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
if [[ "${1:-}" == "--dictation-wake-lock" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/dictation-wake-lock-checks" \
    Shared/Features/Chat/DictationWakeLock.swift Tests/DictationWakeLockChecks.swift
  "$out/dictation-wake-lock-checks"
  exit
fi
if [[ "${1:-}" == "--terminal-output" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/terminal-output-checks" \
    Shared/Domain/AgentTerminal.swift Tests/TerminalOutputChecks.swift
  "$out/terminal-output-checks"
  exit
fi
if [[ "${1:-}" == "--notification-route" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/notification-route-checks" \
    Shared/Domain/NotificationRoute.swift Tests/NotificationRouteChecks.swift
  "$out/notification-route-checks"
  exit
fi
if [[ "${1:-}" == "--message-search" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/message-search-checks" \
    Shared/Domain/MessageSearch.swift Tests/MessageSearchChecks.swift
  "$out/message-search-checks"
  exit
fi
if [[ "${1:-}" == "--review-patch" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/review-patch-checks" \
    Shared/Connection/TotError.swift Shared/Domain/ReviewPatch.swift Tests/ReviewPatchChecks.swift
  "$out/review-patch-checks"
  exit
fi
if [[ "${1:-}" == "--stream-pacer" ]]; then
  swiftc -swift-version 6 -parse-as-library -o "$out/stream-pacer-checks" \
    Shared/Domain/StreamPacer.swift Tests/StreamPacerChecks.swift
  "$out/stream-pacer-checks"
  exit
fi
checks=(Tests/SettingsReadChecks.swift Tests/ComposerChecks.swift Tests/FidelityChecks.swift Tests/LiveHostChecks.swift Tests/RecoveryChecks.swift Tests/ProtocolChecks.swift)
if [[ "${1:-}" == "--chat-readiness" ]]; then
  checks=(Tests/ChatReadinessChecks.swift)
elif [[ "${1:-}" == "--conversation-resume" ]]; then
  checks=(Tests/ConversationResumeChecks.swift)
elif [[ "${1:-}" == "--worker-thread-opening" ]]; then
  checks=(Tests/WorkerThreadOpeningChecks.swift)
fi
optimization=-Onone
if [[ "${2:-}" == "--benchmark" ]]; then optimization=-O; fi
swiftc "$optimization" -swift-version 6 -parse-as-library -o "$out/tot-protocol-checks" \
  Shared/Connection/TotError.swift Shared/Connection/BackendClient.swift Shared/Connection/ConversationSocket.swift Shared/Connection/ReplyTextStream.swift Shared/Connection/EventStreamParser.swift \
  Shared/Connection/ConnectionRecord.swift Shared/Connection/NoRedirectDelegate.swift \
  Shared/Connection/PairingInvitation.swift Shared/Connection/PairingLink.swift Shared/Domain/TotPlatform.swift \
  Shared/Domain/SendAvailability.swift Shared/Domain/ComposerDraft.swift Shared/Domain/MarkdownDocument.swift \
  Shared/Domain/ComposerState.swift Shared/Domain/DraftWriter.swift Shared/Domain/BrowserAddress.swift Shared/Domain/DroppedAttachment.swift Shared/Connection/ImagePreparation.swift \
  Shared/Domain/ComposerConfiguration.swift \
  Shared/Domain/Agent.swift Shared/Domain/ProjectFolders.swift Shared/Domain/ProjectActivity.swift Shared/Domain/PersonaActivity.swift Shared/Domain/Lossy.swift Shared/Domain/Photo.swift Shared/Domain/ChatMessage.swift \
  Shared/Domain/WorkerResult.swift Shared/Domain/TotResultCard.swift Shared/Domain/ConversationVisual.swift Shared/Domain/ConversationRow.swift Shared/Domain/ConversationHistory.swift Shared/Domain/ConversationSnapshot.swift Shared/Domain/ConnectionIssue.swift \
  Shared/Domain/LiveThread.swift Shared/Domain/PendingRequest.swift Shared/Domain/WorkerReference.swift Shared/Domain/WorkerTranscript.swift \
  Shared/Upstream/NativeTimestampParser.swift Shared/Domain/TaskSummary.swift Shared/Domain/BackendState.swift \
  Shared/Domain/CompanionAppearance.swift Shared/Domain/CompanionAccent.swift \
  "${checks[@]}"
"$out/tot-protocol-checks" "$@"
