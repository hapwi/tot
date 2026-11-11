/** Synthetic display fixtures, never fetched account or market data. */
const source = { label: "Example source", url: "https://example.com/result" };
export const resultCardFixtures = {
  score: { type: "score", league: "NBA", status: "final", date: "2026-11-10", teams: [
    { name: "Boston Celtics", abbreviation: "BOS", score: 123 },
    { name: "Philadelphia 76ers", abbreviation: "PHI", score: 101 },
  ], source: { label: "ESPN", url: "https://www.espn.com/nba/scoreboard" } },
  event: { type: "event", title: "Planning session", start: "2026-11-12T09:00:00-07:00", end: "2026-11-12T10:00:00-07:00", allDay: false, timeZone: "America/Phoenix", location: "Studio", calendar: { name: "Studio", color: "#7986cb" }, status: "tentative", source: { label: "Google Calendar" }, details: { fields: [{ label: "Organizer", value: "Project team" }] } },
  facts: { type: "facts", title: "Project summary", rows: [{ label: "Open tasks", value: "3" }], source },
  table: { type: "table", title: "Eastern conference", league: "NBA", columns: ["W", "L", "PCT"], rows: [
    { label: "Boston Celtics", abbreviation: "BOS", values: [8, 3, ".727"] },
    { label: "Philadelphia 76ers", abbreviation: "PHI", values: [7, 4, ".636"] },
  ], source },
  agenda: { type: "agenda", title: "Today's calendar", date: "2026-11-11", timeZone: "America/Phoenix", events: [
    { title: "Project review", start: "2026-11-11T14:00:00-07:00", end: "2026-11-11T14:30:00-07:00", allDay: false, calendar: { name: "Studio", color: "#7986cb" }, status: "tentative" },
    { title: "Veterans Day", start: "2026-11-11", end: "2026-11-12", allDay: true, calendar: { name: "U.S. holidays", color: "#0b8043" } },
    { title: "Planning session", start: "2026-11-11T16:00:00Z", end: "2026-11-11T17:00:00Z", allDay: false, location: "Studio", calendar: { name: "Studio", color: "#7986cb" }, color: "#d50000" },
    { title: "Midnight check-in", start: "2026-11-11T00:00:00-07:00", allDay: false },
  ], source: { label: "Google Calendar" } },
  weather: { type: "weather", location: "Phoenix", temperature: "72 °F", condition: "clear", summary: "Clear skies", high: "78°", low: "58°", wind: "NW 6 mph", humidity: "24%", forecast: [
    { label: "Now", temperature: "72°", condition: "clear" }, { label: "11 AM", temperature: "74°", condition: "clear" }, { label: "12 PM", temperature: "76°", condition: "cloudy" },
  ], source, details: { title: "Weather details", fields: [{ label: "Visibility", value: "10 miles" }] } },
  flight: { type: "flight", airline: { name: "Example Air" }, number: "EA 135", status: "Scheduled", departure: { code: "JFK", city: "New York", time: "7:30 AM", date: "Nov 12", gate: "22", terminal: "5" }, arrival: { code: "PHX", city: "Phoenix", time: "10:14 AM", date: "Nov 12" }, duration: "5h 44m", source },
  delivery: { type: "delivery", title: "Your order", carrier: { name: "Example Delivery" }, status: "Out for delivery", eta: "Today, 2–6 PM", steps: [
    { label: "Shipped", state: "complete", at: "Yesterday" }, { label: "Out for delivery", state: "current", at: "8:12 AM" }, { label: "Delivered", state: "pending" },
  ], source },
  email: { type: "email", title: "Needs your attention", messages: [
    { from: "Morgan", subject: "Review for Thursday", preview: "The project notes are ready for your review.", body: "The project notes are ready for your review.\n\nPlease check the launch timing before our meeting.", receivedAt: "2026-11-11T16:00:00Z", unread: true },
    { from: "Studio team", subject: "Updated schedule", preview: "We moved the review to 2 PM.", unread: false },
  ], source: { label: "Mail" } },
  quote: { type: "quote", symbol: "EXM", name: "Example Company", price: "$189.42", change: "+$2.16", changePercent: "+1.15%", direction: "up", marketState: "Market closed", history: [186, 187, 186.5, 188, 187.5, 189.42], period: "1 day", fields: [{ label: "Volume", value: "12.4M" }], source },
  work: { type: "work", kind: "deployment", title: "Website update", provider: { name: "Example Host" }, status: "Ready for review", detail: "Preview checks have finished", checks: [{ label: "Build", state: "passed" }, { label: "Preview checks", state: "passed" }], fields: [{ label: "Environment", value: "Preview" }], source },
};
