import SwiftUI

/// Assistant Markdown with its `tot-result` blocks shown as native cards, in reply order
/// (desktop `Markdown resultCards`). Published documents keep plain Markdown.
struct ResultMarkdown: View {
    let text: String
    var resultDetails = false

    var body: some View {
        let segments = ResultSegment.split(text)
        if segments.count == 1, case .markdown(let only) = segments[0] {
            MarkdownView(text: only, resultDetails: resultDetails)
        } else {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(segments.indices, id: \.self) { index in
                    switch segments[index] {
                    case .markdown(let value): MarkdownView(text: value, resultDetails: resultDetails)
                    case .card(let card): ResultCardView(card: card)
                    }
                }
            }
        }
    }
}

/// The native counterpart of desktop `ResultCard`: one read-only card per result shape.
struct ResultCardView: View {
    @Environment(\.conversationTheme) private var theme
    let card: TotResultCard

    private var compact: Bool {
        switch card.body {
        case .facts(_, _, let rows): rows.allSatisfy { $0.value.count <= 24 && !$0.value.contains("\n") }
        case .table(_, _, let columns, _): columns.count == 1
        default: false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 12) {
            content
            if let details = card.details {
                DisclosureGroup {
                    ResultFields(fields: details.fields).padding(.top, 6)
                } label: {
                    Text(details.title ?? "Details").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                }
                .tint(theme.mutedForeground)
            }
        }
        .font(.tot(.subheadline))
        .foregroundStyle(theme.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 12 : 16)
        .background(theme.card, in: .rect(cornerRadius: compact ? 12 : 16))
        .overlay { RoundedRectangle(cornerRadius: compact ? 12 : 16).strokeBorder(theme.border) }
        .textSelection(.enabled)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(card.title)
        .accessibilityIdentifier("tot.result-card")
    }

    @ViewBuilder private var content: some View {
        switch card.body {
        case .score(let score): ScoreBody(score: score, source: card.source.url)
        case .event(let event, let date, let zone):
            ResultHeader(title: event.title, subtitle: date.flatMap { ResultFormat.day($0) })
            AgendaRow(event: event, zone: zone)
        case .agenda(let title, let date, let zone, let events):
            ResultHeader(title: title, subtitle: date.flatMap { ResultFormat.day($0) })
            AgendaBody(events: events, zone: zone)
        case .facts(let title, let detail, let rows):
            ResultHeader(title: title, subtitle: detail)
            if compact { ResultValueRows(rows: rows) }
            else { ResultFields(rows: rows) }
        case .table(let title, let league, let columns, let rows):
            ResultHeader(title: title, subtitle: nil)
            if compact {
                ResultValueRows(rows: rows.map { row in
                    .init(label: row.label, value: row.values.first ?? "",
                          logoURL: row.logoURL ?? league.flatMap { TotResultCard.leagueTeamLogo(row.abbreviation, league: $0) })
                }, valueLabel: columns.first)
            } else {
                TableBody(league: league, columns: columns, rows: rows)
            }
        case .weather(let weather): WeatherBody(weather: weather)
        case .flight(let flight): FlightBody(flight: flight)
        case .delivery(let delivery): DeliveryBody(delivery: delivery)
        case .email(let title, let messages):
            ResultHeader(title: title, subtitle: nil)
            ForEach(messages.indices, id: \.self) { EmailRow(email: messages[$0]) }
        case .quote(let quote): QuoteBody(quote: quote)
        case .work(let work): WorkBody(work: work)
        }
    }
}

private struct ResultValueRows: View {
    @Environment(\.conversationTheme) private var theme
    let rows: [TotResultCard.FactRow]
    var valueLabel: String? = nil

    var body: some View {
        VStack(spacing: 8) {
            ForEach(rows.indices, id: \.self) { index in
                let row = rows[index]
                if index > 0 {
                    Rectangle().fill(theme.border).frame(height: 1).accessibilityHidden(true)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        name(row).fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 8)
                        value(row).fixedSize(horizontal: true, vertical: false)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        name(row)
                        value(row).frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: [row.label, valueLabel, row.value].compactMap { $0 }.joined(separator: ", ")))
            }
        }
        .font(.tot(.subheadline, weight: .medium))
    }

    private func name(_ row: TotResultCard.FactRow) -> some View {
        HStack(spacing: 8) {
            if let logo = row.logoURL { ResultLogo(url: logo, name: row.label, size: 24) }
            Text(row.label)
        }
    }

    private func value(_ row: TotResultCard.FactRow) -> some View {
        Text(row.value).monospacedDigit()
    }
}

// MARK: Shared pieces

enum ResultFormat {
    static func day(_ value: String) -> String? {
        guard let date = TotResultCard.calendarDay(value) else { return nil }
        var style = Date.FormatStyle(date: .complete, time: .omitted)
        style.timeZone = TimeZone(identifier: "UTC")!
        return date.formatted(style)
    }
    static func time(_ value: String, zone: String) -> String? {
        guard let date = TotResultCard.moment(value) else { return nil }
        var style = Date.FormatStyle(date: .omitted, time: .shortened)
        style.timeZone = TimeZone(identifier: zone) ?? .current
        return date.formatted(style)
    }
    static func color(_ hex: String?) -> Color? {
        guard let hex, hex.hasPrefix("#") else { return nil }
        var digits = String(hex.dropFirst())
        if digits.count == 3 { digits = digits.map { "\($0)\($0)" }.joined() }
        return UInt32(digits, radix: 16).map(Color.init(hex:))
    }
}

private struct ResultHeader: View {
    @Environment(\.conversationTheme) private var theme
    let title: String
    let subtitle: String?
    var badge: String? = nil
    var tone: Color? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.tot(.callout, weight: .medium)).accessibilityAddTraits(.isHeader)
                if let subtitle { Text(subtitle).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .layoutPriority(1)
            Spacer(minLength: 8)
            if let badge { ResultBadge(text: badge, tone: tone) }
        }
    }
}

private struct ResultBadge: View {
    @Environment(\.conversationTheme) private var theme
    let text: String
    var tone: Color? = nil

    var body: some View {
        Text(text).font(.tot(.caption, weight: .medium))
            .foregroundStyle(tone ?? theme.foreground)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background((tone ?? theme.mutedForeground).opacity(0.14), in: .capsule)
    }
}

private struct ResultFields: View {
    @Environment(\.conversationTheme) private var theme
    let rows: [TotResultCard.FactRow]

    init(rows: [TotResultCard.FactRow]) {
        self.rows = rows
    }

    init(fields: [TotResultCard.Field]) {
        rows = fields.map { .init(label: $0.label, value: $0.value, logoURL: nil) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(rows.indices, id: \.self) { index in
                let row = rows[index]
                if index > 0 {
                    Rectangle().fill(theme.border).frame(height: 1)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let logo = row.logoURL { ResultLogo(url: logo, name: row.label, size: 16) }
                        Text(row.label)
                            .font(.tot(.footnote, weight: .medium))
                            .foregroundStyle(theme.mutedForeground)
                    }
                    Text(row.value).font(.tot(.subheadline)).monospacedDigit()
                }
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// Prefer supplied artwork, then the same offline brand mark as desktop, then an initial.
private struct ResultLogo: View {
    @Environment(\.conversationTheme) private var theme
    let url: URL?
    let name: String
    var size: CGFloat = 24

    private static let brandBundle = Bundle.main.url(forResource: "BrandMarks", withExtension: "bundle",
                                                      subdirectory: "HostPanels").flatMap(Bundle.init(url:))

    private var brandImage: Image? {
        let key = name.lowercased().filter { !$0.isWhitespace }
        guard !key.isEmpty, let bundle = Self.brandBundle,
              let image = UIImage(named: key, in: bundle, compatibleWith: nil) else { return nil }
        return Image(uiImage: image)
    }

    var body: some View {
        AsyncImage(url: url) { phase in
            if let image = phase.image { image.resizable().scaledToFit() }
            else if let brandImage {
                brandImage.resizable().scaledToFit()
                    .frame(width: size * 0.55, height: size * 0.55)
                    .frame(width: size, height: size)
                    .background(theme.muted, in: .rect(cornerRadius: size * 0.25))
            } else {
                Text(name.prefix(1).uppercased()).font(.tot(.caption, weight: .medium))
                    .foregroundStyle(theme.mutedForeground)
                    .frame(width: size, height: size).background(theme.muted, in: .circle)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: Shapes

private struct ScoreBody: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var artwork: [String: URL] = [:]
    let score: TotResultCard.Score
    let source: URL?
    private var leagueID: String? {
        guard score.teams.contains(where: { $0.logoURL == nil }), let source,
              source.scheme == "https", ["sleeper.com", "www.sleeper.com", "sleeper.app", "www.sleeper.app"].contains(source.host?.lowercased() ?? "") else { return nil }
        var parts = source.path.split(separator: "/")[...]
        if parts.first == "beta" { parts = parts.dropFirst() }
        guard parts.first == "leagues", let id = parts.dropFirst().first,
              (10...22).contains(id.count), id.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return String(id)
    }
    private static let status = ["scheduled": "Upcoming", "final": "Final",
                                 "postponed": "Postponed", "cancelled": "Cancelled"]

    var body: some View {
        let high = score.teams.map { $0.score ?? -1 }.max() ?? -1
        // Fantasy points need the matchup's precision, so 116.6 reads as 116.60 beside 98.25.
        let places = min(2, score.teams.map { team -> Int in
            guard let value = team.score, value.rounded() != value else { return 0 }
            return String(value).split(separator: ".").last?.count ?? 0
        }.max() ?? 0)
        ResultHeader(title: "\(score.league) score", subtitle: score.date.flatMap { ResultFormat.day($0) },
                     badge: Self.status[score.status], tone: score.status == "cancelled" ? theme.destructive : nil)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(score.teams.indices, id: \.self) { index in
                let team = score.teams[index]
                HStack(spacing: 10) {
                    ResultLogo(url: team.logoURL ?? artwork[team.name] ?? TotResultCard.leagueTeamLogo(team.abbreviation, league: score.league), name: team.name, size: 28)
                    Text(team.name).font(.tot(.subheadline, weight: .medium))
                    Spacer(minLength: 8)
                    Text(team.score.map { String(format: "%.\(places)f", $0) } ?? "–")
                        .font(.tot(.title2)).monospacedDigit()
                        .foregroundStyle(score.status == "final" && team.score != high ? theme.mutedForeground : theme.foreground)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .task(id: leagueID) {
            artwork = [:]
            guard let id = leagueID, let api = store.api,
                  let urls: [String: URL] = try? await api.get("/api/cards/sleeper-avatars?league=\(id)"),
                  !Task.isCancelled else { return }
            artwork = urls
        }
        if let detail = score.detail { Text(detail).font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
    }
}

private struct AgendaBody: View {
    @Environment(\.conversationTheme) private var theme
    let events: [TotResultCard.Event]
    let zone: String

    var body: some View {
        let allDay = events.filter { $0.allDay == true }
        let timed = events.filter { $0.allDay == false }
            .sorted { (TotResultCard.moment($0.start ?? "") ?? .distantFuture) < (TotResultCard.moment($1.start ?? "") ?? .distantFuture) }
        let unconfirmed = events.filter { $0.allDay == nil }
        let groups = [("All day", allDay), ("Schedule", timed), ("Time unconfirmed", unconfirmed)].filter { !$0.1.isEmpty }
        if events.isEmpty {
            Text("No events").foregroundStyle(theme.mutedForeground)
        } else {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(groups.indices, id: \.self) { group in
                    VStack(alignment: .leading, spacing: 10) {
                        if groups.count > 1 {
                            Text(groups[group].0).font(.tot(.caption, weight: .medium)).foregroundStyle(theme.mutedForeground)
                                .accessibilityAddTraits(.isHeader)
                        }
                        ForEach(groups[group].1.indices, id: \.self) { AgendaRow(event: groups[group].1[$0], zone: zone) }
                    }
                }
            }
        }
    }
}

private struct AgendaRow: View {
    @Environment(\.conversationTheme) private var theme
    let event: TotResultCard.Event
    let zone: String

    private var when: String {
        switch event.allDay {
        case true?: return event.holiday ? "All day · Holiday" : "All day"
        case false?:
            let start = event.start.flatMap { ResultFormat.time($0, zone: zone) }
            let end = event.end.flatMap { ResultFormat.time($0, zone: zone) }
            return [start, end].compactMap { $0 }.joined(separator: " – ")
        case nil: return event.timeNote ?? "Time unconfirmed"
        }
    }

    var body: some View {
        let cancelled = event.cancelled || event.status == "cancelled"
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2)
                .fill(ResultFormat.color(event.color) ?? theme.border)
                .frame(width: 4).frame(minHeight: 34)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(event.title).font(.tot(.subheadline, weight: .medium)).strikethrough(cancelled)
                Text([when, event.status == "tentative" ? "Tentative" : nil, cancelled ? "Cancelled" : nil]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                if let location = event.location { Text(location).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground) }
                if event.allDay != nil, let note = event.timeNote { Text(note).font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct TableBody: View {
    @Environment(\.conversationTheme) private var theme
    let league: String?
    let columns: [String]
    let rows: [TotResultCard.TableRow]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 10) {
                GridRow {
                    Text("")
                    ForEach(columns.indices, id: \.self) { Text(columns[$0]).gridColumnAlignment(.trailing) }
                }
                .font(.tot(.caption, weight: .medium)).foregroundStyle(theme.mutedForeground)
                ForEach(rows.indices, id: \.self) { index in
                    let row = rows[index]
                    let logo = row.logoURL ?? league.flatMap { TotResultCard.leagueTeamLogo(row.abbreviation, league: $0) }
                    GridRow {
                        HStack(spacing: 8) {
                            if logo != nil { ResultLogo(url: logo, name: row.label, size: 20) }
                            Text(row.label)
                        }
                        ForEach(row.values.indices, id: \.self) { Text(row.values[$0]).monospacedDigit() }
                    }
                    .font(.tot(.footnote))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(([row.label] + zip(columns, row.values).map { "\($0): \($1)" }).joined(separator: ", "))
                }
            }
        }
    }
}

private struct WeatherBody: View {
    @Environment(\.conversationTheme) private var theme
    let weather: TotResultCard.Weather

    static func symbol(_ condition: String) -> String {
        ["clear": "sun.max.fill", "cloudy": "cloud.fill", "rain": "cloud.rain.fill", "snow": "cloud.snow.fill",
         "storm": "cloud.bolt.rain.fill", "fog": "cloud.fog.fill", "wind": "wind"][condition] ?? "cloud.fill"
    }

    var body: some View {
        ResultHeader(title: weather.location, subtitle: weather.summary)
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: Self.symbol(weather.condition)).symbolRenderingMode(.multicolor).font(.system(size: 34))
                .accessibilityLabel(weather.condition.capitalized)
            Text(weather.temperature).font(.tot(.largeTitle))
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                if weather.high != nil || weather.low != nil {
                    Text([weather.high.map { "H \($0)" }, weather.low.map { "L \($0)" }].compactMap { $0 }.joined(separator: "  "))
                }
                if let feels = weather.feelsLike { Text("Feels like \(feels)") }
            }
            .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
        }
        .accessibilityElement(children: .combine)
        if let alert = weather.alert {
            Label(alert, systemImage: "exclamationmark.triangle.fill").font(.tot(.footnote)).foregroundStyle(theme.waiting)
        }
        let extra = [("Wind", weather.wind), ("Humidity", weather.humidity)].compactMap { label, value in
            value.map { TotResultCard.Field(label: label, value: $0) }
        }
        if !extra.isEmpty { ResultFields(fields: extra) }
        if !weather.forecast.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 18) {
                    ForEach(weather.forecast.indices, id: \.self) { index in
                        let item = weather.forecast[index]
                        VStack(spacing: 4) {
                            Text(item.label).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                            Image(systemName: Self.symbol(item.condition)).symbolRenderingMode(.multicolor)
                            Text(item.temperature).font(.tot(.footnote)).monospacedDigit()
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(item.label), \(item.condition), \(item.temperature)")
                    }
                }
            }
        }
    }
}

private struct FlightBody: View {
    @Environment(\.conversationTheme) private var theme
    let flight: TotResultCard.Flight

    var body: some View {
        HStack(spacing: 10) {
            ResultLogo(url: flight.airline.logoURL, name: flight.airline.name)
            ResultHeader(title: "\(flight.airline.name) \(flight.number)", subtitle: flight.duration, badge: flight.status)
        }
        HStack(alignment: .top) {
            stop(flight.departure, alignment: .leading)
            Spacer(minLength: 8)
            Image(systemName: "airplane").foregroundStyle(theme.mutedForeground).padding(.top, 8).accessibilityHidden(true)
            Spacer(minLength: 8)
            stop(flight.arrival, alignment: .trailing)
        }
    }

    private func stop(_ stop: TotResultCard.Stop, alignment: HorizontalAlignment) -> some View {
        VStack(alignment: alignment, spacing: 2) {
            Text(stop.code).font(.tot(.title2))
            Text(stop.time).monospacedDigit()
            ForEach([stop.city, stop.date, stop.terminal.map { "Terminal \($0)" }, stop.gate.map { "Gate \($0)" }].compactMap { $0 }, id: \.self) {
                Text($0).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct DeliveryBody: View {
    @Environment(\.conversationTheme) private var theme
    let delivery: TotResultCard.Delivery

    var body: some View {
        HStack(spacing: 10) {
            ResultLogo(url: delivery.carrier.logoURL, name: delivery.carrier.name)
            ResultHeader(title: delivery.title, subtitle: delivery.carrier.name, badge: delivery.status)
        }
        let fields = [("Expected", delivery.eta), ("Tracking", delivery.trackingNumber)].compactMap { label, value in
            value.map { TotResultCard.Field(label: label, value: $0) }
        }
        if !fields.isEmpty { ResultFields(fields: fields) }
        if !delivery.steps.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(delivery.steps.indices, id: \.self) { index in
                    let step = delivery.steps[index]
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: step.state == "complete" ? "checkmark.circle.fill" : step.state == "current" ? "circle.inset.filled" : "circle")
                            .foregroundStyle(step.state == "pending" ? theme.mutedForeground : theme.settled)
                            .accessibilityLabel(step.state.capitalized)
                        Text(step.label).foregroundStyle(step.state == "pending" ? theme.mutedForeground : theme.foreground)
                        Spacer(minLength: 8)
                        if let at = step.at { Text(at).font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
                    }
                    .font(.tot(.footnote))
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}

private struct EmailRow: View {
    @Environment(\.conversationTheme) private var theme
    let email: TotResultCard.Email
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 10) {
                ResultLogo(url: email.avatarURL, name: email.from, size: 28)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(email.from).font(.tot(.subheadline, weight: email.unread ? .medium : nil)).lineLimit(1)
                        Spacer(minLength: 8)
                        if let received = email.receivedAt.flatMap(TotResultCard.moment) {
                            Text(received.formatted(date: .abbreviated, time: .shortened)).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                        }
                    }
                    Text(email.subject).font(.tot(.footnote, weight: email.unread ? .medium : nil))
                    if !open, let preview = email.preview {
                        Text(preview).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground).lineLimit(2)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue(email.unread ? "Unread" : "")
            if let message = email.body {
                if open { Text(message).font(.tot(.footnote)).padding(.leading, 38) }
                Button(open ? "Hide message" : "Show message") { open.toggle() }
                    .font(.tot(.caption)).foregroundStyle(theme.mutedForeground).buttonStyle(.plain)
                    .frame(minHeight: 44).padding(.leading, 38)
            }
        }
    }
}

private struct QuoteBody: View {
    @Environment(\.conversationTheme) private var theme
    let quote: TotResultCard.Quote

    var body: some View {
        let tone: Color = switch quote.direction {
        case "up": theme.settled
        case "down": theme.destructive
        default: theme.mutedForeground
        }
        HStack(spacing: 10) {
            ResultLogo(url: quote.logoURL, name: quote.name)
            ResultHeader(title: quote.name, subtitle: [quote.symbol, quote.marketState].compactMap { $0 }.joined(separator: " · "))
        }
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(quote.price).font(.tot(.title)).monospacedDigit()
            Text([quote.change, quote.changePercent.map { "(\($0))" }].compactMap { $0 }.joined(separator: " "))
                .font(.tot(.subheadline)).foregroundStyle(tone).monospacedDigit()
        }
        .accessibilityElement(children: .combine)
        if quote.history.count >= 2 {
            Sparkline(points: quote.history).stroke(tone, style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
                .frame(height: 56)
                .accessibilityElement()
                .accessibilityLabel("Price history, \(quote.period ?? "")")
            if let period = quote.period { Text(period).font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
        }
        if !quote.fields.isEmpty { ResultFields(fields: quote.fields) }
    }
}

private struct Sparkline: Shape {
    let points: [Double]
    func path(in rect: CGRect) -> Path {
        guard let low = points.min(), let high = points.max() else { return Path() }
        let span = high - low == 0 ? 1 : high - low
        var path = Path()
        for (index, value) in points.enumerated() {
            let point = CGPoint(x: rect.minX + rect.width * CGFloat(index) / CGFloat(points.count - 1),
                                y: rect.maxY - rect.height * CGFloat((value - low) / span))
            if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        return path
    }
}

private struct WorkBody: View {
    @Environment(\.conversationTheme) private var theme
    let work: TotResultCard.Work

    var body: some View {
        HStack(spacing: 10) {
            ResultLogo(url: work.provider.logoURL, name: work.provider.name)
            ResultHeader(title: work.title, subtitle: work.provider.name, badge: work.status)
        }
        if let detail = work.detail { Text(detail).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground) }
        if !work.fields.isEmpty { ResultFields(fields: work.fields) }
        if !work.checks.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(work.checks.indices, id: \.self) { index in
                    let check = work.checks[index]
                    Label {
                        Text(check.label)
                    } icon: {
                        Image(systemName: ["passed": "checkmark.circle.fill", "failed": "xmark.circle.fill", "pending": "clock"][check.state] ?? "minus.circle")
                            .foregroundStyle(check.state == "passed" ? theme.settled : check.state == "failed" ? theme.destructive : theme.mutedForeground)
                    }
                    .font(.tot(.footnote))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(check.label), \(check.state)")
                }
            }
        }
    }
}
