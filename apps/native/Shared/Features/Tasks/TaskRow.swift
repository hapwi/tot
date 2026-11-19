import SwiftUI

struct TaskRow: View {
    let task: TaskSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(task.title).font(.tot(.headline)).lineLimit(2)
            HStack(spacing: 6) {
                Image(systemName: symbol).accessibilityHidden(true)
                Text(task.label)
                if let project = task.project?.trimmingCharacters(in: .whitespacesAndNewlines), !project.isEmpty { Text("· \(project)").lineLimit(1) }
            }.font(.tot(.caption)).foregroundStyle(.secondary)
            if let detail = task.reason ?? task.progress ?? task.activity {
                Text(detail).font(.tot(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch task.state {
        case "needs-input": "questionmark.circle"
        case "working", "checking": "gearshape.2"
        case "queued", "budget-wait": "clock"
        case "blocked", "failed": "exclamationmark.triangle"
        case "ready-to-test": "checkmark.seal"
        case "held": "pause.circle"
        case "done", "shipped": "checkmark.circle"
        default: "circle.dashed"
        }
    }
}
