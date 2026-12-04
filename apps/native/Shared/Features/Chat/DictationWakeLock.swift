import Foundation

@MainActor
final class DictationWakeLock {
    @MainActor
    final class IdleTimer {
        private let read: () -> Bool
        private let write: (Bool) -> Void
        private var owners: Set<UUID> = []
        private var priorValue = false

        init(read: @escaping () -> Bool, write: @escaping (Bool) -> Void) {
            self.read = read
            self.write = write
        }

        fileprivate func request(_ owner: UUID) {
            guard owners.insert(owner).inserted, owners.count == 1 else { return }
            priorValue = read()
            if !priorValue { write(true) }
        }

        fileprivate func release(_ owner: UUID) {
            guard owners.remove(owner) != nil, owners.isEmpty else { return }
            if read() != priorValue { write(priorValue) }
        }
    }

    private let timer: IdleTimer
    private let owner = UUID()

    init(timer: IdleTimer) {
        self.timer = timer
    }

    func update(recording: Bool, foreground: Bool) {
        if recording && foreground { timer.request(owner) }
        else { timer.release(owner) }
    }

    isolated deinit {
        timer.release(owner)
    }
}
