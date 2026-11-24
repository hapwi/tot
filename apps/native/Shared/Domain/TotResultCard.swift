import Foundation

/// Read-only presentation data carried in a fenced `tot-result` block of an assistant reply.
/// Mirrors `parseTotResultCard` in backend/packages/shared/src/totResultCard.ts: the same shapes,
/// limits and rejections, so a block desktop shows as a card is a card here and one desktop drops
/// is dropped here. Never executable content.
struct TotResultCard: Equatable, Sendable {
    struct Source: Equatable, Sendable { let label: String; let url: URL?; let logoURL: URL? }
    struct Field: Equatable, Sendable { let label: String; let value: String }
    struct Details: Equatable, Sendable { let title: String?; let fields: [Field] }
    struct Brand: Equatable, Sendable { let name: String; let logoURL: URL? }
    struct Team: Equatable, Sendable { let name: String; let abbreviation: String?; let score: Double?; let logoURL: URL? }
    struct Score: Equatable, Sendable { let league, status: String; let teams: [Team]; let detail, date: String? }
    struct Event: Equatable, Sendable {
        let title: String
        let location, timeNote, status, calendarName, color: String?
        let cancelled, holiday: Bool
        /// nil when the source did not establish all-day or timed semantics.
        let allDay: Bool?
        let start, end: String?
    }
    struct FactRow: Equatable, Sendable { let label, value: String; let logoURL: URL? }
    struct TableRow: Equatable, Sendable { let label: String; let abbreviation: String?; let logoURL: URL?; let values: [String] }
    struct Forecast: Equatable, Sendable { let label, temperature, condition: String }
    struct Weather: Equatable, Sendable {
        let location, temperature, condition: String
        let summary, high, low, feelsLike, wind, humidity, alert: String?
        let forecast: [Forecast]
    }
    struct Stop: Equatable, Sendable { let code, time: String; let city, date, gate, terminal: String? }
    struct Flight: Equatable, Sendable { let airline: Brand; let number, status: String; let departure, arrival: Stop; let duration: String? }
    struct Step: Equatable, Sendable { let label, state: String; let at: String? }
    struct Delivery: Equatable, Sendable { let title: String; let carrier: Brand; let status: String; let eta, trackingNumber: String?; let steps: [Step] }
    struct Email: Equatable, Sendable { let from, subject: String; let preview, body, receivedAt: String?; let avatarURL: URL?; let unread: Bool }
    struct Quote: Equatable, Sendable {
        let symbol, name, price, direction: String
        let change, changePercent, marketState, period: String?
        let logoURL: URL?
        let history: [Double]
        let fields: [Field]
    }
    struct Check: Equatable, Sendable { let label, state: String }
    struct Work: Equatable, Sendable {
        let kind, title: String; let provider: Brand; let status: String; let detail: String?
        let fields: [Field]; let checks: [Check]
    }

    enum Body: Equatable, Sendable {
        case score(Score)
        case event(Event, date: String?, timeZone: String)
        case facts(title: String, detail: String?, rows: [FactRow])
        case table(title: String, league: String?, columns: [String], rows: [TableRow])
        case agenda(title: String, date: String?, timeZone: String, events: [Event])
        case weather(Weather)
        case flight(Flight)
        case delivery(Delivery)
        case email(title: String, messages: [Email])
        case quote(Quote)
        case work(Work)
    }

    let body: Body
    let source: Source
    let checkedAt: String?
    let details: Details?

    /// The heading a reader or VoiceOver hears for this card.
    var title: String {
        switch body {
        case .score(let score): "\(score.league) score"
        case .event(let event, _, _): event.title
        case .facts(let title, _, _), .table(let title, _, _, _), .agenda(let title, _, _, _), .email(let title, _): title
        case .weather(let weather): weather.location
        case .flight(let flight): "\(flight.airline.name) \(flight.number)"
        case .delivery(let delivery): delivery.title
        case .quote(let quote): "\(quote.name) (\(quote.symbol))"
        case .work(let work): work.title
        }
    }

    init?(json raw: String) {
        guard raw.utf16.count <= 64000,
              let object = try? JSONSerialization.jsonObject(with: Data(raw.utf8)),
              let value = object as? [String: Any] else { return nil }
        self.init(value)
    }

    private init(body: Body, source: Source, checkedAt: String?, details: Details?) {
        self.body = body; self.source = source; self.checkedAt = checkedAt; self.details = details
    }

    private init?(_ value: [String: Any]) {
        guard let source = Self.source(value["source"]) else { return nil }
        if value["checkedAt"] != nil, !Self.instant(value["checkedAt"]) { return nil }
        var details: Details?
        if let raw = value["details"] {
            guard let record = raw as? [String: Any], Self.optionalText(record["title"], 80),
                  let fields = Self.list(record["fields"], 12, min: 1, Self.field) else { return nil }
            details = Details(title: record["title"] as? String, fields: fields)
        }
        guard let body = Self.body(value) else { return nil }
        self.init(body: body, source: source, checkedAt: value["checkedAt"] as? String, details: details)
    }

    // MARK: Shapes

    private static func body(_ value: [String: Any]) -> Body? {
        let s = { (key: String) in value[key] as? String }
        switch value["type"] as? String ?? "" {
        case "score":
            guard text(value["league"], 40), let status = s("status"),
                  ["scheduled", "live", "final", "postponed", "cancelled"].contains(status),
                  let raw = value["teams"] as? [Any], raw.count == 2,
                  optionalText(value["detail"], 160), value["date"] == nil || day(value["date"]) else { return nil }
            var teams: [Team] = []
            for entry in raw {
                guard let team = entry as? [String: Any], text(team["name"], 80), optionalText(team["abbreviation"], 8),
                      logo(team["logoUrl"]) else { return nil }
                let score: Double?
                if team["score"] is NSNull { score = nil }
                else if let points = number(team["score"]), points >= 0, points <= 10000 { score = points }
                else { return nil }
                teams.append(Team(name: team["name"] as! String, abbreviation: team["abbreviation"] as? String,
                                  score: score, logoURL: url(team["logoUrl"])))
            }
            guard Set(teams.map { $0.name.lowercased().filter { !$0.isWhitespace } }).count == 2,
                  !(["live", "final"].contains(status) && teams.contains { $0.score == nil }) else { return nil }
            return .score(Score(league: s("league")!, status: status, teams: teams, detail: s("detail"), date: s("date")))
        case "event":
            guard zone(value["timeZone"]), value["date"] == nil || day(value["date"]), let event = event(value) else { return nil }
            return .event(event, date: s("date"), timeZone: s("timeZone")!)
        case "facts":
            guard text(value["title"], 160), optionalText(value["detail"], 160),
                  let rows = list(value["rows"], 8, min: 1, { entry -> FactRow? in
                      guard let row = entry as? [String: Any], text(row["label"], 80), text(row["value"], 240), logo(row["logoUrl"]) else { return nil }
                      return FactRow(label: row["label"] as! String, value: row["value"] as! String, logoURL: url(row["logoUrl"]))
                  }) else { return nil }
            return .facts(title: s("title")!, detail: s("detail"), rows: rows)
        case "table":
            guard text(value["title"], 160), optionalText(value["league"], 40),
                  let columns = list(value["columns"], 5, min: 1, { text($0, 30) ? $0 as? String : nil }),
                  let rows = list(value["rows"], 12, min: 1, { entry -> TableRow? in
                      guard let row = entry as? [String: Any], text(row["label"], 80), optionalText(row["abbreviation"], 8), logo(row["logoUrl"]),
                            let values = row["values"] as? [Any], values.count == columns.count else { return nil }
                      let cells = values.compactMap(scalar)
                      guard cells.count == values.count else { return nil }
                      return TableRow(label: row["label"] as! String, abbreviation: row["abbreviation"] as? String, logoURL: url(row["logoUrl"]), values: cells)
                  }) else { return nil }
            return .table(title: s("title")!, league: s("league"), columns: columns, rows: rows)
        case "agenda":
            guard text(value["title"], 160), value["date"] == nil || day(value["date"]), zone(value["timeZone"]),
                  let raw = value["events"] as? [Any], raw.count <= 8 else { return nil }
            var events: [Event] = []
            for entry in raw {
                guard let record = entry as? [String: Any], let event = event(record) else { return nil }
                events.append(event)
            }
            return .agenda(title: s("title")!, date: s("date"), timeZone: s("timeZone")!, events: events)
        case "weather":
            guard text(value["location"], 120), text(value["temperature"], 40), condition(value["condition"]),
                  ["summary", "high", "low", "feelsLike", "wind", "humidity", "alert"].allSatisfy({ optionalText(value[$0], $0 == "alert" ? 240 : 120) }),
                  let forecast = optionalList(value["forecast"], 8, { entry -> Forecast? in
                      guard let item = entry as? [String: Any], text(item["label"], 40), text(item["temperature"], 40), condition(item["condition"]) else { return nil }
                      return Forecast(label: item["label"] as! String, temperature: item["temperature"] as! String, condition: item["condition"] as! String)
                  }) else { return nil }
            return .weather(Weather(location: s("location")!, temperature: s("temperature")!, condition: s("condition")!,
                                    summary: s("summary"), high: s("high"), low: s("low"), feelsLike: s("feelsLike"),
                                    wind: s("wind"), humidity: s("humidity"), alert: s("alert"), forecast: forecast))
        case "flight":
            guard let airline = brand(value["airline"]), text(value["number"], 30), text(value["status"], 80),
                  let departure = stop(value["departure"]), let arrival = stop(value["arrival"]), optionalText(value["duration"], 40) else { return nil }
            return .flight(Flight(airline: airline, number: s("number")!, status: s("status")!, departure: departure, arrival: arrival, duration: s("duration")))
        case "delivery":
            guard text(value["title"], 160), let carrier = brand(value["carrier"]), text(value["status"], 80),
                  optionalText(value["eta"], 120), optionalText(value["trackingNumber"], 80),
                  let steps = optionalList(value["steps"], 6, { entry -> Step? in
                      guard let step = entry as? [String: Any], text(step["label"], 80), let state = step["state"] as? String,
                            ["complete", "current", "pending"].contains(state), optionalText(step["at"], 80) else { return nil }
                      return Step(label: step["label"] as! String, state: state, at: step["at"] as? String)
                  }) else { return nil }
            return .delivery(Delivery(title: s("title")!, carrier: carrier, status: s("status")!, eta: s("eta"), trackingNumber: s("trackingNumber"), steps: steps))
        case "email":
            guard text(value["title"], 160),
                  let messages = list(value["messages"], 6, { entry -> Email? in
                      guard let mail = entry as? [String: Any], text(mail["from"], 120), text(mail["subject"], 160),
                            optionalText(mail["preview"], 400), optionalText(mail["body"], 6000), logo(mail["avatarUrl"]),
                            mail["receivedAt"] == nil || instant(mail["receivedAt"]),
                            mail["unread"] == nil || isBool(mail["unread"]) else { return nil }
                      return Email(from: mail["from"] as! String, subject: mail["subject"] as! String, preview: mail["preview"] as? String,
                                   body: mail["body"] as? String, receivedAt: mail["receivedAt"] as? String,
                                   avatarURL: url(mail["avatarUrl"]), unread: (mail["unread"] as? NSNumber)?.boolValue ?? false)
                  }) else { return nil }
            return .email(title: s("title")!, messages: messages)
        case "quote":
            guard text(value["symbol"], 20), text(value["name"], 120), text(value["price"], 60),
                  let direction = s("direction"), ["up", "down", "flat", "unknown"].contains(direction), logo(value["logoUrl"]),
                  ["change", "changePercent", "marketState", "period"].allSatisfy({ optionalText(value[$0], 80) }),
                  let fields = optionalList(value["fields"], 6, field) else { return nil }
            var history: [Double] = []
            if value["history"] != nil {
                guard let points = list(value["history"], 60, min: 2, { number($0) }), text(value["period"], 80) else { return nil }
                history = points
            }
            return .quote(Quote(symbol: s("symbol")!, name: s("name")!, price: s("price")!, direction: direction,
                                change: s("change"), changePercent: s("changePercent"), marketState: s("marketState"),
                                period: s("period"), logoURL: url(value["logoUrl"]), history: history, fields: fields))
        case "work":
            guard let kind = s("kind"), ["pull-request", "deployment", "task", "check"].contains(kind), text(value["title"], 160),
                  let provider = brand(value["provider"]), text(value["status"], 80), optionalText(value["detail"], 240),
                  let fields = optionalList(value["fields"], 6, field),
                  let checks = optionalList(value["checks"], 8, { entry -> Check? in
                      guard let check = entry as? [String: Any], text(check["label"], 120), let state = check["state"] as? String,
                            ["passed", "failed", "pending", "neutral"].contains(state) else { return nil }
                      return Check(label: check["label"] as! String, state: state)
                  }) else { return nil }
            return .work(Work(kind: kind, title: s("title")!, provider: provider, status: s("status")!, detail: s("detail"), fields: fields, checks: checks))
        default:
            return nil
        }
    }

    /// One calendar entry, as an `event` card or an agenda row.
    private static func event(_ value: [String: Any]) -> Event? {
        guard text(value["title"], 160), value["allDay"] == nil || value["allDay"] is NSNull || isBool(value["allDay"]),
              optionalText(value["timeNote"], 160), value["holiday"] == nil || isBool(value["holiday"]),
              optionalText(value["location"], 160), value["cancelled"] == nil || isBool(value["cancelled"]),
              calendarColor(value["color"]) else { return nil }
        var calendarName: String?, calendarColorValue: String?
        if let raw = value["calendar"] {
            guard let calendar = raw as? [String: Any], text(calendar["name"], 80), calendarColor(calendar["color"]) else { return nil }
            calendarName = calendar["name"] as? String; calendarColorValue = calendar["color"] as? String
        }
        if let status = value["status"] { guard let status = status as? String, ["confirmed", "tentative", "cancelled"].contains(status) else { return nil } }
        let allDay = isBool(value["allDay"]) ? (value["allDay"] as! NSNumber).boolValue : nil
        let present = { (v: Any?) in v != nil && !(v is NSNull) && (v as? String) != "" }
        var start = value["start"] as? String, end = value["end"] as? String
        let incompleteTimed = allDay == false && (!instant(value["start"]) || (value["end"] != nil && !instant(value["end"])))
        var confirmed = allDay
        if allDay == nil || incompleteTimed {
            for raw in [value["start"], value["end"]] where present(raw) { guard reportedDate(raw) else { return nil } }
            confirmed = nil
            if !present(value["start"]) { start = nil }
            if !present(value["end"]) { end = nil }
        } else {
            let valid = { (v: Any?) in allDay == true ? day(v) : instant(v) }
            guard valid(value["start"]) else { return nil }
            if value["end"] != nil {
                guard valid(value["end"]), let from = moment(start!), let to = moment(end ?? ""), to >= from else { return nil }
            }
        }
        return Event(title: value["title"] as! String, location: value["location"] as? String, timeNote: value["timeNote"] as? String,
                     status: value["status"] as? String, calendarName: calendarName,
                     color: (value["color"] as? String) ?? calendarColorValue,
                     cancelled: (value["cancelled"] as? NSNumber)?.boolValue ?? false,
                     holiday: (value["holiday"] as? NSNumber)?.boolValue ?? false,
                     allDay: confirmed, start: start, end: end)
    }

    // MARK: Field rules (same names as the TypeScript parser)

    static func text(_ value: Any?, _ max: Int) -> Bool {
        guard let string = value as? String else { return false }
        return !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && string.utf16.count <= max
    }
    private static func optionalText(_ value: Any?, _ max: Int) -> Bool { value == nil || text(value, max) }
    static func httpsURL(_ value: Any?) -> URL? {
        guard text(value, 2048), let string = value as? String, let components = URLComponents(string: string),
              components.scheme?.lowercased() == "https", components.host?.isEmpty == false,
              components.user == nil, components.password == nil else { return nil }
        return components.url
    }
    private static func logo(_ value: Any?) -> Bool { value == nil || httpsURL(value) != nil }
    private static func url(_ value: Any?) -> URL? { value == nil ? nil : httpsURL(value) }
    private static func source(_ value: Any?) -> Source? {
        guard let record = value as? [String: Any], text(record["label"], 80),
              record["url"] == nil || httpsURL(record["url"]) != nil, logo(record["logoUrl"]) else { return nil }
        return Source(label: record["label"] as! String, url: url(record["url"]), logoURL: url(record["logoUrl"]))
    }
    private static func brand(_ value: Any?) -> Brand? {
        guard let record = value as? [String: Any], text(record["name"], 80), logo(record["logoUrl"]) else { return nil }
        return Brand(name: record["name"] as! String, logoURL: url(record["logoUrl"]))
    }
    private static func stop(_ value: Any?) -> Stop? {
        guard let record = value as? [String: Any], text(record["code"], 8), text(record["time"], 40),
              ["city", "date", "gate", "terminal"].allSatisfy({ optionalText(record[$0], 80) }) else { return nil }
        return Stop(code: record["code"] as! String, time: record["time"] as! String, city: record["city"] as? String,
                    date: record["date"] as? String, gate: record["gate"] as? String, terminal: record["terminal"] as? String)
    }
    private static func isBool(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }
    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, !isBool(number), number.doubleValue.isFinite else { return nil }
        return number.doubleValue
    }
    /// A string or finite number cell, displayed as JavaScript's `String(value)` would.
    private static func scalar(_ value: Any?) -> String? {
        if text(value, 240) { return value as? String }
        guard let figure = number(value), abs(figure) < 1e12 else { return nil }
        return figure.rounded() == figure ? String(Int64(figure)) : String(figure)
    }
    private static func field(_ value: Any?) -> Field? {
        guard let record = value as? [String: Any], text(record["label"], 80), let shown = scalar(record["value"]) else { return nil }
        return Field(label: record["label"] as! String, value: shown)
    }
    private static func list<T>(_ value: Any?, _ max: Int, min: Int = 0, _ each: (Any?) -> T?) -> [T]? {
        guard let items = value as? [Any], items.count >= min, items.count <= max else { return nil }
        let parsed = items.compactMap { each($0) }
        return parsed.count == items.count ? parsed : nil
    }
    private static func optionalList<T>(_ value: Any?, _ max: Int, _ each: (Any?) -> T?) -> [T]? {
        value == nil ? [] : list(value, max, each)
    }
    private static func condition(_ value: Any?) -> Bool {
        ["clear", "cloudy", "rain", "snow", "storm", "fog", "wind"].contains(value as? String ?? "")
    }
    private static func calendarColor(_ value: Any?) -> Bool {
        value == nil || (value as? String)?.wholeMatch(of: /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})/) != nil
    }
    private static func zone(_ value: Any?) -> Bool { text(value, 80) && TimeZone(identifier: value as! String) != nil }

    /// An ISO timestamp with an offset (seconds and fractions optional, as `Date.parse` accepts), or a calendar day.
    static func moment(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value) { return date }
        let minutes = DateFormatter()
        minutes.locale = Locale(identifier: "en_US_POSIX")
        minutes.dateFormat = "yyyy-MM-dd'T'HH:mmXXXXX"
        return minutes.date(from: value) ?? calendarDay(value)
    }
    static func calendarDay(_ value: String) -> Date? {
        guard value.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil else { return nil }
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .iso8601)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        guard let date = formatter.date(from: value), formatter.string(from: date) == value else { return nil }
        return date
    }
    private static func instant(_ value: Any?) -> Bool {
        guard text(value, 40), let string = value as? String,
              string.wholeMatch(of: /\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})/) != nil else { return false }
        return moment(string) != nil
    }
    private static func day(_ value: Any?) -> Bool { text(value, 10) && calendarDay(value as! String) != nil }
    private static func reportedDate(_ value: Any?) -> Bool {
        if day(value) || instant(value) { return true }
        guard text(value, 40), let string = value as? String, string.count > 10 else { return false }
        return calendarDay(String(string.prefix(10))) != nil &&
            String(string.dropFirst(10)).wholeMatch(of: /T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?/) != nil
    }

    /// ESPN's public team artwork, from source-provided league and team identity (desktop `leagueTeamLogo`).
    static func leagueTeamLogo(_ teamCode: String?, league: String) -> URL? {
        let name = league.trimmingCharacters(in: .whitespaces).uppercased()
        let code = (teamCode ?? "").trimmingCharacters(in: .whitespaces).uppercased()
        let nba = ["ATL": "atl", "BOS": "bos", "BKN": "bkn", "BRK": "bkn", "CHA": "cha", "CHI": "chi", "CLE": "cle", "DAL": "dal",
                   "DEN": "den", "DET": "det", "GS": "gs", "GSW": "gs", "HOU": "hou", "IND": "ind", "LAC": "lac", "LAL": "lal",
                   "MEM": "mem", "MIA": "mia", "MIL": "mil", "MIN": "min", "NO": "no", "NOP": "no", "NY": "ny", "NYK": "ny",
                   "OKC": "okc", "ORL": "orl", "PHI": "phi", "PHX": "phx", "PHO": "phx", "POR": "por", "SAC": "sac",
                   "SA": "sa", "SAS": "sa", "TOR": "tor", "UTA": "utah", "UTAH": "utah", "WAS": "wsh", "WSH": "wsh"]
        let leagues: [String: [String: String]] = [
            "NFL": ["WAS": "wsh", "JAC": "jax", "LA": "lar"],
            "MLB": ["CWS": "chw", "KCR": "kc", "SDP": "sd", "SFG": "sf", "TBR": "tb", "WSN": "wsh", "WAS": "wsh"],
            "NHL": ["NJD": "nj", "SJS": "sj", "LAK": "la", "TBL": "tb", "UTA": "utah"],
            "WNBA": ["NYL": "ny", "LAS": "la", "LVA": "lv", "CON": "conn"],
        ]
        let slug: String?
        if name == "NBA" { slug = nba[code] }
        else if let aliases = leagues[name], code.wholeMatch(of: /[A-Z]{2,5}/) != nil { slug = aliases[code] ?? code.lowercased() }
        else { slug = nil }
        return slug.flatMap { URL(string: "https://a.espncdn.com/i/teamlogos/\(name.lowercased())/500/\($0).png") }
    }
}

/// An assistant reply split around its `tot-result` blocks, in their original order.
enum ResultSegment: Equatable, Sendable {
    case markdown(String)
    case card(TotResultCard)

    /// Valid blocks become cards. Invalid, incomplete or still-streaming blocks are presentation
    /// data, not prose, so they are left out as on desktop. Other fenced code, including a literal
    /// `tot-result` example inside a longer fence, stays Markdown.
    static func split(_ text: String, streaming: Bool = false) -> [ResultSegment] {
        // An opener at the live edge can be split across chunks. Wait for its info string
        // before letting the Markdown renderer show a code block that may become a card.
        let pendingOpener = streaming && hasPendingResultOpener(text)
        guard text.contains("tot-result") || pendingOpener else { return [.markdown(text)] }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        var segments: [ResultSegment] = [], prose: [Substring] = []
        func flush() {
            let joined = prose.joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { segments.append(.markdown(joined)) }
            prose.removeAll()
        }
        var index = 0
        while index < lines.count {
            let line = lines[index]
            guard let open = fence(line) else { prose.append(line); index += 1; continue }
            let info = fenceInfo(line, open: open)
            let result = info.split(whereSeparator: \.isWhitespace).first == "tot-result"
            var body: [Substring] = [], closed = false
            var next = index + 1
            while next < lines.count {
                if let close = fence(lines[next]), close.first == open.first, close.count >= open.count,
                   lines[next].drop(while: { $0 == " " }).dropFirst(close.count).allSatisfy(\.isWhitespace) {
                    closed = true; next += 1; break
                }
                body.append(lines[next]); next += 1
            }
            if result {
                if closed, let card = TotResultCard(json: body.joined(separator: "\n")) { flush(); segments.append(.card(card)) }
            } else if !(pendingOpener && index == lines.count - 1) {
                prose.append(contentsOf: lines[index..<next])
            }
            index = next
        }
        flush()
        return segments
    }

    /// The reply's prose with result blocks removed, for previews and summaries.
    static func prose(_ text: String) -> String {
        split(text).compactMap { if case .markdown(let value) = $0 { value } else { nil } }.joined(separator: "\n\n")
    }

    private static func fenceInfo(_ line: Substring, open: Substring) -> String {
        line.drop { $0 == " " }.dropFirst(open.count).trimmingCharacters(in: .whitespaces)
    }

    private static func hasPendingResultOpener(_ text: String) -> Bool {
        let start = text.lastIndex(of: "\n").map { text.index(after: $0) } ?? text.startIndex
        let line = text[start...]
        guard let open = fence(line) else { return false }
        return "tot-result".hasPrefix(fenceInfo(line, open: open))
    }

    /// A CommonMark fence opener: up to three spaces, then three or more backticks or tildes.
    private static func fence(_ line: Substring) -> Substring? {
        let indent = line.prefix { $0 == " " }
        guard indent.count <= 3, let first = line.dropFirst(indent.count).first, first == "`" || first == "~" else { return nil }
        let marker = line.dropFirst(indent.count).prefix { $0 == first }
        guard marker.count >= 3 else { return nil }
        if first == "`", line.dropFirst(indent.count + marker.count).contains("`") { return nil }
        return marker
    }
}
