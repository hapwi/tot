//! Read-only result presentations in assistant Markdown. Artifact URLs are never followed.
use super::{Colors, State, glyph, icons, label};
use rune::{Color, Cursor, El, Icon, Shape, TextStyle, canvas, col, el, row};
use rune_kit::{Markdown, MarkdownStyle};
use serde_json::Value;
use std::collections::HashSet;

const TITLE: TextStyle = TextStyle::new(15., 600.).lh(21.);
const BODY: TextStyle = TextStyle::new(13., 400.).lh(19.);
const STRONG: TextStyle = TextStyle::new(13., 600.).lh(19.);
const META: TextStyle = TextStyle::new(12., 400.).lh(17.);
const BIG: TextStyle = TextStyle::new(25., 600.).lh(32.);
const TEMP: TextStyle = TextStyle::new(40., 600.).lh(47.);

pub struct ReplyKeys<'a> {
    pub participants: &'a [(String, String)],
    pub entry: &'a str,
    pub palette: &'a str,
    pub verified_merges: &'a [&'a str],
    pub live_prs: super::pull_request_links::LiveRefs<'a>,
}

pub(super) fn markdown(body: &str, style: &MarkdownStyle, c: &Colors, state: &State, ReplyKeys { entry, palette, verified_merges, live_prs, participants }: ReplyKeys<'_>, message: &crate::transcript::Message, streaming: bool) -> El {
    let scope = crate::reply_body_key(entry);
    let mut expanded: Vec<&str> = state.expanded_messages.iter()
        .filter(|key| key.starts_with(&scope)).map(String::as_str).collect();
    expanded.sort_unstable();
    let message_id = super::chat_media::inline_message_id(state, message);
    let images = if body.contains("](") {
        message_id.as_ref().map_or_else(Vec::new, |key| {
            let mut images = state.media.inline_previews(key)
                .map(|(src, image)| (src.to_owned(), image.clone())).collect::<Vec<_>>();
            images.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
            images
        })
    } else { Vec::new() };
    let versions: Vec<_> = images.iter().map(|(src, image)| (src.as_str(), image.id())).collect();
    // A loaded or replaced image invalidates this reply, not every animation frame.
    let family = super::thread_font(state, super::BODY).family;
    rune::memo::memo(&scope, (body, participants, c.dark, palette, &expanded, (&versions, &message_id), streaming, family, verified_merges, live_prs.version()), || {
        let has_pull_host = !streaming && super::pull_request_links::contains_pull_host(body);
        let labels = if has_pull_host {
            super::pull_request_links::compact_labels(body)
        } else {
            std::borrow::Cow::Borrowed(body)
        };
        let labels = bot_mentions(&labels, participants);
        let mut markdown = decorated(&labels, *c, scope.clone(), expanded.iter()
            .map(|id| (*id).to_owned()).collect(), message_id.clone());
        let statuses = has_pull_host.then(|| {
            super::pull_request_links::statuses(&labels, live_prs, verified_merges)
        });
        if !participants.is_empty() || statuses.is_some() {
            markdown = super::pull_request_links::decorate(markdown, c, verified_merges, statuses.clone().unwrap_or_default());
        }
        // While text arrives, an open emphasis or code span draws styled without its markers,
        // a half-arrived table row waits, and each new word fades in.
        if streaming {
            markdown = markdown.streaming(true).reveal(super::WORD_FADE);
        }
        if body.contains("![") {
            markdown = markdown.missing_image(rune_kit::markdown::MissingImage::AltText);
            if let Some(id) = message_id.clone().filter(|_| !images.is_empty()) {
                let images = images.iter().cloned().collect::<std::collections::HashMap<_, _>>();
                markdown = markdown.images(move |src| images.get(src).cloned())
                    .image_frame(move |node, frame| image_button(node, id.clone(), frame.src.to_owned()));
            }
        }
        let rendered = super::render_reply(markdown, body, style, c.dark);
        let rendered = if let Some(id) = message_id.as_ref().filter(|_| !images.is_empty()) {
            linked_images(rendered, body, id, &images, c)
        } else { rendered };
        match statuses {
            Some(statuses) => super::pull_request_links::badges(rendered, &statuses, c),
            None => rendered,
        }
    })
}

fn image_button(node: El, message: String, src: String) -> El {
    node.cursor(Cursor::Pointer).focusable(true).on_press_tx(move |s: &mut State, tx| {
        super::chat_media::open_link(s, &message, &src, tx);
    })
}

fn linked_images(rendered: El, body: &str, id: &str, images: &[(String, rune::Image)], c: &Colors) -> El {
    use pulldown_cmark::{Event, Parser, Tag, TagEnd};
    let mut embedded = HashSet::new();
    let mut links = Vec::new();
    let mut active = None;
    for event in Parser::new(body) {
        match event {
            Event::Start(Tag::Image { dest_url, .. }) => { embedded.insert(dest_url.into_string()); }
            Event::Start(Tag::Link { dest_url, .. }) => {
                active = images.iter().position(|(src, _)| src == dest_url.as_ref())
                    .map(|index| (index, String::new()));
            }
            Event::Text(text) | Event::Code(text) => {
                if let Some((_, title)) = &mut active { title.push_str(&text); }
            }
            Event::End(TagEnd::Link) => links.extend(active.take()),
            _ => {}
        }
    }
    links.retain(|(index, _)| embedded.insert(images[*index].0.clone()));
    if links.is_empty() { return rendered; }
    let mut stack = col().w_full().gap(12.).child(rendered);
    for pair in links.chunks(2) {
        let mut strip = row().w_full().gap(10.);
        for (index, title) in pair {
            let (src, image) = &images[*index];
            let [w, h] = image.size().unwrap_or([1, 1]);
            let ratio = (w as f32 / h as f32).clamp(1., 2.4);
            let tile = col().w(0.).grow(1.).min_w(0.).radius(12.).clip_rounded(12.)
                .fill(c.well).hover_fill(c.hover).border(1., c.edge_soft)
                .role("button").label(format!("Preview {title}"))
                .child(el().w_full().aspect_ratio(ratio).max_h(380.)
                    .pixels_fit(image.pixels(), rune::SurfaceFit::Fit))
                .child(label(title, META, c.secondary).max_lines(1).padding(10.));
            strip = strip.child(image_button(tile, id.to_owned(), src.clone()));
        }
        stack = stack.child(strip);
    }
    stack
}

// Only tag confirmed participants, and only in prose. Never rewrite code,
// attachments, link destinations or the original message used by Copy.
fn bot_mentions<'a>(body: &'a str, bots: &[(String, String)]) -> std::borrow::Cow<'a, str> {
    use pulldown_cmark::{Event, Parser, Tag, TagEnd};
    if bots.is_empty() { return body.into(); }
    let mut out = String::new();
    let mut cursor = 0;
    let mut skip = 0;
    for (event, range) in Parser::new(body).into_offset_iter() {
        match event {
            Event::Start(Tag::Link { .. } | Tag::Image { .. } | Tag::CodeBlock(_)) => skip += 1,
            Event::End(TagEnd::Link | TagEnd::Image | TagEnd::CodeBlock) => skip -= 1,
            Event::Text(_) if skip == 0 => {
                for (offset, ch) in body[range.clone()].char_indices() {
                    let start = range.start + offset;
                    if start < cursor || !ch.is_alphanumeric() { continue; }
                    let word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '/' | '-');
                    if body[..start].ends_with(word) { continue; }
                    let Some((name, id)) = bots.iter().filter(|(name, id)| {
                        !name.is_empty() && body[start..range.end].starts_with(name) &&
                        !body[start + name.len()..].starts_with(word) &&
                        name.chars().all(|c| c.is_alphanumeric() || " -.".contains(c)) &&
                        id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    }).max_by_key(|(name, _)| name.len()) else { continue };
                    if bots.iter().any(|(n, other)| n == name && other != id) { continue; }
                    out.push_str(&body[cursor..start]);
                    out.push_str(&format!("[{name}](tot-bot:{id})"));
                    cursor = start + name.len();
                }
            }
            _ => {}
        }
    }
    if cursor == 0 { return body.into(); }
    out.push_str(&body[cursor..]);
    out.into()
}

fn decorated(body: &str, c: Colors, scope: String, expanded: HashSet<String>, message: Option<String>) -> Markdown {
    // The fenced-code hook keeps surrounding Markdown, ordinary code, links and streaming intact.
    Markdown::new(body).wrap_anywhere(true).autolink(true).selectable(true)
        .on_link_tx(move |s: &mut State, target, tx| {
            if let Some(id) = &message && super::chat_media::open_link(s, id, target, tx) { return; }
            if let Some(id) = target.strip_prefix("tot-bot:") {
                if let Some(page) = super::bot_page(s, id) { s.open(page); }
                return;
            }
            if let crate::ChatLink::System(url) = s.route_chat_link(target) {
                let _ = tx.open_url(&url);
            }
        })
        .code_frame(move |code, frame| {
            if frame.language != Some("tot-result") { return code; }
            if frame.open { return el().h(0.); }
            parse(frame.source).map_or_else(|| el().h(0.), |value| {
                card(&value, &c, &format!("{scope}{}", frame.index), &expanded)
            })
        })
}

fn get<'a>(v: &'a Value, key: &str) -> &'a str { v[key].as_str().unwrap_or_default() }
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] { v[key].as_array().map_or(&[], Vec::as_slice) }
fn words(v: &Value, max: usize) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= max)
}
fn fields(v: &Value, keys: &[(&str, usize)]) -> bool { keys.iter().all(|(k, n)| words(&v[*k], *n)) }
fn optional(v: &Value, keys: &[(&str, usize)]) -> bool {
    keys.iter().all(|(k, n)| v.get(*k).is_none_or(|v| words(v, *n)))
}
fn one(v: &Value, options: &[&str]) -> bool { v.as_str().is_some_and(|s| options.contains(&s)) }
fn array(v: &Value, min: usize, max: usize, valid: impl Fn(&Value) -> bool) -> bool {
    v.as_array().is_some_and(|a| (min..=max).contains(&a.len()) && a.iter().all(valid))
}
fn optional_array(v: &Value, key: &str, max: usize, valid: impl Fn(&Value) -> bool) -> bool {
    v.get(key).is_none_or(|p| array(p, 0, max, valid))
}
fn https(v: &Value) -> bool {
    v.as_str().filter(|s| s.len() <= 2048).is_some_and(|s| reqwest::Url::parse(s).is_ok_and(|u| {
        u.scheme() == "https" && u.has_host() && u.username().is_empty() && u.password().is_none()
    }))
}
fn art(v: &Value, key: &str) -> bool { v.get(key).is_none_or(https) }
fn scalar(v: &Value) -> bool { words(v, 240) || v.as_f64().is_some_and(|x| x.abs() < 1e12) }
fn field(v: &Value) -> bool { words(&v["label"], 80) && scalar(&v["value"]) }
fn brand(v: &Value) -> bool { words(&v["name"], 80) && art(v, "logoUrl") }
fn day(s: &str) -> Option<time::Date> {
    if s.len() != 10 || s.as_bytes().get(4) != Some(&b'-') || s.as_bytes().get(7) != Some(&b'-')
        || !s.bytes().all(|c| c.is_ascii_digit() || c == b'-') { return None; }
    let year = s.get(..4)?.parse().ok()?;
    let month = time::Month::try_from(s.get(5..7)?.parse::<u8>().ok()?).ok()?;
    time::Date::from_calendar_date(year, month, s.get(8..)?.parse().ok()?).ok()
}
fn clock(s: &str) -> Option<(time::PrimitiveDateTime, Option<time::UtcOffset>)> {
    if s.len() > 40 { return None; }
    let (date, local) = s.split_once('T')?;
    let (local, offset) = if let Some(local) = local.strip_suffix('Z') {
        (local, Some(time::UtcOffset::UTC))
    } else if let Some(i) = local.find(['+', '-']) {
        let (local, zone) = local.split_at(i);
        let sign = if zone.starts_with('-') { -1 } else { 1 };
        if zone.len() != 6 || zone.as_bytes().get(3) != Some(&b':') { return None; }
        let h = zone.get(1..3)?.parse::<i8>().ok()?;
        let m = zone.get(4..)?.parse::<i8>().ok()?;
        if h < 0 || m < 0 { return None; }
        (local, Some(time::UtcOffset::from_hms(h * sign, m * sign, 0).ok()?))
    } else { (local, None) };
    let mut parts = local.split(':');
    let two = |part: &str| (part.len() == 2 && part.bytes().all(|c| c.is_ascii_digit())).then(|| part.parse::<u8>().ok()).flatten();
    let (h, m) = (two(parts.next()?)?, two(parts.next()?)?);
    let seconds = parts.next().unwrap_or("00");
    let (seconds, fraction) = seconds.split_once('.').unwrap_or((seconds, "0"));
    if parts.next().is_some() || fraction.is_empty() || !fraction.bytes().all(|c| c.is_ascii_digit()) { return None; }
    let time = time::Time::from_hms(h, m, two(seconds)?).ok()?;
    Some((time::PrimitiveDateTime::new(day(date)?, time), offset))
}
fn confirmed(s: &str) -> Option<time::OffsetDateTime> {
    let (t, offset) = clock(s)?;
    Some(t.assume_offset(offset?))
}
fn calendar_date(v: &Value) -> bool { v.as_str().and_then(day).is_some() }
fn zone(v: &Value) -> bool {
    words(v, 80) && v.as_str().is_some_and(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b)))
}
fn hex_color(v: &Value) -> bool {
    v.as_str().and_then(|s| s.strip_prefix('#')).is_some_and(|s| matches!(s.len(), 3 | 6) && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn event(v: &Value) -> bool {
    let start = get(v, "start");
    let end = get(v, "end");
    let timing = if v["allDay"].as_bool() == Some(true) {
        day(start).is_some_and(|start| v.get("end").is_none_or(|_| day(end).is_some_and(|end| end >= start)))
    } else if v["allDay"].as_bool() == Some(false) && event_group(v) == 1 {
        confirmed(start).is_some_and(|start| v.get("end").is_none_or(|_| confirmed(end).is_some_and(|end| end >= start)))
    } else {
        ["start", "end"].into_iter().all(|k| v.get(k).is_none_or(|d| d.is_null() || d.as_str().is_some_and(|s| {
            s.is_empty() || day(s).is_some() || clock(s).is_some()
        })))
    };
    timing && fields(v, &[("title", 160)]) && optional(v, &[("location", 160), ("timeNote", 160)])
        && v.get("allDay").is_none_or(|b| b.is_null() || b.is_boolean())
        && [ "cancelled", "holiday"].into_iter().all(|k| v.get(k).is_none_or(Value::is_boolean))
        && v.get("color").is_none_or(hex_color)
        && v.get("calendar").is_none_or(|cal| words(&cal["name"], 80) && cal.get("color").is_none_or(hex_color))
        && v.get("status").is_none_or(|s| one(s, &["confirmed", "tentative", "cancelled"]))
}
fn stop(v: &Value) -> bool {
    fields(v, &[("code", 8), ("time", 40)]) && optional(v, &[("city", 80), ("date", 80), ("gate", 80), ("terminal", 80)])
}
fn condition(v: &Value) -> bool { one(v, &["clear", "cloudy", "rain", "snow", "storm", "fog", "wind"]) }
fn parse(raw: &str) -> Option<Value> {
    if raw.len() > 192_000 || raw.encode_utf16().count() > 64_000 { return None; }
    let v: Value = serde_json::from_str(raw).ok()?;
    let source = &v["source"];
    if !words(&source["label"], 80) || !art(source, "url") || !art(source, "logoUrl")
        || !v.get("details").is_none_or(|d| optional(d, &[("title", 80)]) && array(&d["fields"], 1, 12, field))
        || !v.get("checkedAt").is_none_or(|t| t.as_str().and_then(confirmed).is_some()) { return None; }
    let title = words(&v["title"], 160);
    let valid = match get(&v, "type") {
        "weather" => fields(&v, &[("location", 120), ("temperature", 40)]) && condition(&v["condition"])
            && optional(&v, &[("summary", 120), ("high", 120), ("low", 120), ("feelsLike", 120), ("wind", 120), ("humidity", 120), ("alert", 240)])
            && optional_array(&v, "forecast", 8, |f| fields(f, &[("label", 40), ("temperature", 40)]) && condition(&f["condition"])),
        "score" => {
            let complete = one(&v["status"], &["live", "final"]);
            let team = |t: &Value| fields(t, &[("name", 80)]) && optional(t, &[("abbreviation", 8)]) && art(t, "logoUrl")
                && t.get("score").is_some_and(|s| (s.is_null() && !complete) || s.as_f64().is_some_and(|n| (0.0..=10_000.).contains(&n)));
            let name = |i: usize| get(&v["teams"][i], "name").to_lowercase().split_whitespace().collect::<String>();
            fields(&v, &[("league", 40)]) && optional(&v, &[("detail", 160)]) && v.get("date").is_none_or(calendar_date)
                && one(&v["status"], &["scheduled", "live", "final", "postponed", "cancelled"])
                && array(&v["teams"], 2, 2, team) && name(0) != name(1)
        }
        "facts" => title && optional(&v, &[("detail", 160)]) && array(&v["rows"], 1, 8, |r| fields(r, &[("label", 80), ("value", 240)]) && art(r, "logoUrl")),
        "table" => {
            let columns = list(&v, "columns").len();
            title && optional(&v, &[("league", 40)]) && array(&v["columns"], 1, 5, |s| words(s, 30))
                && array(&v["rows"], 1, 12, |r| words(&r["label"], 80) && art(r, "logoUrl") && array(&r["values"], columns, columns, scalar))
        }
        "event" => zone(&v["timeZone"]) && v.get("date").is_none_or(calendar_date) && event(&v),
        "agenda" => title && zone(&v["timeZone"]) && v.get("date").is_none_or(calendar_date) && array(&v["events"], 0, 8, event),
        "flight" => brand(&v["airline"]) && fields(&v, &[("number", 30), ("status", 80)]) && optional(&v, &[("duration", 40)])
            && stop(&v["departure"]) && stop(&v["arrival"]),
        "delivery" => title && brand(&v["carrier"]) && words(&v["status"], 80) && optional(&v, &[("eta", 120), ("trackingNumber", 80)])
            && optional_array(&v, "steps", 6, |s| words(&s["label"], 80) && optional(s, &[("at", 80)]) && one(&s["state"], &["complete", "current", "pending"])),
        "email" => title && array(&v["messages"], 1, 6, |m| fields(m, &[("from", 120), ("subject", 160)])
            && optional(m, &[("preview", 400), ("body", 6000)]) && art(m, "avatarUrl")
            && m.get("receivedAt").is_none_or(|t| t.as_str().and_then(confirmed).is_some()) && m.get("unread").is_none_or(Value::is_boolean)),
        "quote" => fields(&v, &[("symbol", 20), ("name", 120), ("price", 60)]) && one(&v["direction"], &["up", "down", "flat", "unknown"])
            && optional(&v, &[("change", 80), ("changePercent", 80), ("marketState", 80), ("period", 80)]) && art(&v, "logoUrl")
            && optional_array(&v, "fields", 6, field) && v.get("history").is_none_or(|a| words(&v["period"], 80) && array(a, 2, 60, |p| p.as_f64().is_some())),
        "work" => title && one(&v["kind"], &["pull-request", "deployment", "task", "check"]) && words(&v["status"], 80) && brand(&v["provider"])
            && optional(&v, &[("detail", 240)]) && optional_array(&v, "fields", 6, field)
            && optional_array(&v, "checks", 8, |p| words(&p["label"], 120) && one(&p["state"], &["passed", "failed", "pending", "neutral"])),
        _ => false,
    };
    valid.then_some(v)
}

fn display(v: &Value) -> String { v.as_str().map_or_else(|| v.to_string(), str::to_owned) }
fn caption(s: &str, c: &Colors) -> Option<El> { (!s.is_empty()).then(|| label(s, META, c.secondary).wrap()) }
fn join(parts: &[&str]) -> String { parts.iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" · ") }
fn prefix(prefix: &str, value: &str) -> String { if value.is_empty() { String::new() } else { format!("{prefix} {value}") } }
fn frame(title: &str, key: &str, c: &Colors) -> El {
    col().key(key).w_full().max_w(480.).min_w(0.).gap(10.).padding(14.).radius(14.).continuous_corners()
        .fill(c.card).border_gradient(1., c.edge_top, c.edge_soft).role("group").label(title).child(label(title, TITLE, c.text).wrap())
}
fn fact(name: &str, value: &str, c: &Colors) -> El {
    row().w_full().gap(10.).px(9.).py(5.).items_start()
        .child(label(name, META, c.secondary).grow(1.).min_w(0.).wrap())
        .child(label(value, STRONG, c.text).shrink().min_w(0.).wrap())
}
fn fact_list(v: &[Value], c: &Colors) -> El {
    col().w_full().py(4.).radius(9.).fill(c.well)
        .children(v.iter().map(|e| fact(get(e, "label"), &display(&e["value"]), c)))
}
fn disclosure(anchor: &str, key: String, name: &str, expanded: &HashSet<String>, content: El, c: &Colors) -> El {
    let open = expanded.contains(&key);
    let anchor = anchor.to_owned();
    col().w_full().gap(4.).child(row().key(&key).w_full().min_h(29.).px(7.).items_center().gap(6.).radius(7.)
        .role("button").label(name).expanded(open).focusable(true).cursor(Cursor::Pointer).hover_fill(c.hover)
        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 13., c.muted))
        .child(label(name, STRONG, c.secondary).wrap())
        .on_press_tx(move |s: &mut State, tx| {
            tx.keep_on_screen(anchor.clone());
            if !s.expanded_messages.remove(&key) { s.expanded_messages.insert(key.clone()); }
        })).children(open.then_some(content))
}

const SUN: Icon = Icon { name:"result-sun", view:24., body:r#"<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="4.3"/><path d="M12 1.8V4m0 16v2.2M1.8 12H4m16 0h2.2M4.8 4.8l1.6 1.6m11.2 11.2 1.6 1.6m0-14.4-1.6 1.6M6.4 17.6l-1.6 1.6"/></g>"# };
const CLOUD: Icon = Icon { name:"result-cloud", view:24., body:r#"<path d="M6 17h12a3.7 3.7 0 0 0 0-7.4h-.5A5.9 5.9 0 0 0 6.3 8.9 4.1 4.1 0 0 0 6 17Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>"# };
const RAIN: Icon = Icon { name:"result-rain", view:24., body:r#"<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14h12a3.5 3.5 0 0 0 0-7h-.8a5.5 5.5 0 0 0-10.8.5A3.3 3.3 0 0 0 6 14Zm1 3-1 3m6-3-1 3m6-3-1 3"/></g>"# };
const SNOW: Icon = Icon { name:"result-snow", view:24., body:r#"<path d="M12 2v20M3.4 7l17.2 10M3.4 17 20.6 7M9 4l3 2 3-2M9 20l3-2 3 2M3.8 10.6l3.1-1.5.3-3.4m9.6 12.6.3-3.4 3.1-1.5M3.8 13.4 7 15l.2 3.3m9.6-12.6.3 3.4 3.1 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>"# };
const STORM: Icon = Icon { name:"result-storm", view:24., body:r#"<path d="M6 14h12a3.5 3.5 0 0 0 0-7h-.8a5.5 5.5 0 0 0-10.8.5A3.3 3.3 0 0 0 6 14Zm6-2-3 6h4l-2 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"# };
const WIND: Icon = Icon { name:"result-wind", view:24., body:r#"<path d="M3 8h13a2.5 2.5 0 1 0-2.5-2.5M2 12h18a2 2 0 1 1-2 2M4 16h10a2.5 2.5 0 1 1-2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"# };
const FOG: Icon = Icon { name:"result-fog", view:24., body:r#"<path d="M6 12h12a3.4 3.4 0 0 0-.3-6.8A5.4 5.4 0 0 0 7 6a3.1 3.1 0 0 0-1 6Zm-2 4h16M7 20h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"# };

fn weather_glyph(condition: &str, c: &Colors) -> (&'static Icon, &'static str, Color) {
    let weather_color = |dark, light| rune::color::hex(if c.dark { dark } else { light }).unwrap_or(c.secondary);
    match condition {
        "clear" => (&SUN, "Clear", weather_color("#F4BD59", "#914D02")),
        "rain" => (&RAIN, "Rain", weather_color("#82B7F1", "#2459A0")),
        "snow" => (&SNOW, "Snow", c.secondary),
        "storm" => (&STORM, "Thunderstorms", weather_color("#C4A5EF", "#7144A4")),
        "fog" => (&FOG, "Fog", c.secondary),
        "wind" => (&WIND, "Windy", c.accent),
        _ => (&CLOUD, "Cloudy", c.secondary),
    }
}
fn weather(v: &Value, c: &Colors, key: &str, expanded: &HashSet<String>) -> El {
    let (symbol, condition, tint) = weather_glyph(get(v, "condition"), c);
    let title = format!("{} weather", get(v, "location"));
    let range = join(&[&prefix("High", get(v, "high")), &prefix("Low", get(v, "low"))]);
    let mut card = frame(&title, key, c)
        .child(row().w_full().items_center().gap(10.)
            .child(col().grow(1.).min_w(0.)
                .child(label(get(v, "temperature"), TEMP, c.text).shrink().wrap())
                .child(label(v["summary"].as_str().unwrap_or(condition), BODY, c.secondary).wrap()))
            .child(el().size(61., 61.).center().radius(17.).continuous_corners()
                .fill(tint.alpha(0.10)).border(1., tint.alpha(0.18))
                .child(glyph(symbol, 35., tint)).role("image").label(condition)))
        .children(caption(&range, c));
    let measurements: Vec<_> = [("feelsLike","Feels like"),("wind","Wind"),("humidity","Humidity")].into_iter()
        .filter(|(k,_)| !get(v, k).is_empty()).map(|(k,name)| fact(name, get(v, k), c)).collect();
    if !measurements.is_empty() {
        card = card.child(col().w_full().py(3.).radius(9.).fill(c.well).children(measurements));
    }
    let forecasts = list(v, "forecast");
    if !forecasts.is_empty() {
        let columns = row().gap(4.).children(forecasts.iter().map(|f| {
            let (symbol, condition, tint) = weather_glyph(get(f, "condition"), c);
            col().min_w(62.).px(6.).py(6.).gap(6.).items_center()
                .child(label(get(f, "label"), META, c.secondary).wrap())
                .child(glyph(symbol, 19., tint).role("image").label(condition))
                .child(label(get(f, "temperature"), STRONG, c.text))
        }));
        card = card.child(disclosure(key, format!("{key}/forecast"), "Forecast", expanded,
            el().w_full().min_w(0.).scroll_x().child(columns), c));
    }
    card.children(caption(get(v, "alert"), c).map(|note| el().padding(8.).radius(8.).fill(c.waiting_bg).child(note)))
}

fn status(name: &str, state: &str, tint: Color, c: &Colors) -> El {
    row().w_full().gap(7.).items_center()
        .child(el().size(7., 7.).radius(3.5).fill(tint))
        .child(label(name, BODY, c.text).grow(1.).min_w(0.).wrap())
        .child(label(state, META, tint).shrink().min_w(0.).wrap())
}
fn initials(name: &str, c: &Colors) -> El {
    let letters: String = name.split_whitespace().filter_map(|w| w.chars().next()).take(3).collect();
    let letters = if letters.chars().count() < 2 { name.chars().filter(|c| c.is_alphanumeric()).take(3).collect() } else { letters };
    el().size(34., 34.).center().radius(8.).fill(c.well).child(label(&letters.to_uppercase(), META, c.secondary))
}
fn score(v: &Value, c: &Colors, key: &str) -> El {
    let league = format!("{} score", get(v, "league"));
    let state = match get(v, "status") {
        "scheduled" => "Upcoming", "live" => "Live", "final" => "Final",
        "postponed" => "Postponed", _ => "Cancelled",
    };
    let teams = list(v, "teams");
    let precision = teams.iter().filter(|t| !t["score"].is_null())
        .map(|t| t["score"].to_string().split_once('.').map_or(0, |(_, f)| f.len().min(2))).max().unwrap_or(0);
    frame(&league, key, c)
        .children(caption(&join(&[state, get(v, "date")]), c))
        .children(teams.iter().map(|t| {
            let name = get(t, "name");
            let score = t["score"].as_f64().map_or_else(|| "–".into(), |n| format!("{n:.precision$}"));
            row().w_full().gap(10.).items_center()
                .child(initials(t["abbreviation"].as_str().unwrap_or(name), c))
                .child(label(name, STRONG, c.text).grow(1.).min_w(0.).wrap())
                .child(label(&score, BIG, c.text))
        }))
        .children(caption(get(v, "detail"), c))
}
fn table(v: &Value, c: &Colors, key: &str) -> El {
    let columns = list(v, "columns");
    let cell = |s: &str, first: bool, header: bool| el().w(if first { 144. } else { 72. }).px(8.).py(6.)
        .child(label(s, if header { STRONG } else { META }, if header { c.text } else { c.secondary }).wrap());
    let head = row().fill(c.well).child(cell("", true, true)).children(columns.iter().map(|v| cell(v.as_str().unwrap_or_default(), false, true)));
    let rows = col().child(head).children(list(v, "rows").iter().map(|r| row().border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(cell(get(r, "label"), true, false)).children(list(r, "values").iter().map(|x| cell(&display(x), false, false)))));
    frame(get(v, "title"), key, c).children(caption(get(v, "league"), c))
        .child(el().w_full().min_w(0.).scroll_x().child(rows))
}

fn time_label(s: &str) -> String {
    let Some((day, rest)) = s.split_once('T') else { return s.to_owned() };
    let Some(local) = rest.get(..5) else { return s.to_owned() };
    if !local.as_bytes().iter().all(|u| u.is_ascii_digit() || *u == b':') { return s.to_owned(); }
    let offset = rest.get(5..).unwrap_or_default().find(['+', '-']).and_then(|i| rest.get(i + 5..));
    let tz = if rest.ends_with('Z') { " UTC".to_owned() } else { offset.map_or_else(String::new, |o| format!(" UTC{o}")) };
    format!("{day} {local}{tz}")
}
fn event_group(v: &Value) -> usize {
    match v["allDay"].as_bool() {
        Some(true) if day(get(v, "start")).is_some() => 0,
        Some(false) if confirmed(get(v, "start")).is_some() && v.get("end").is_none_or(|_| confirmed(get(v, "end")).is_some()) => 1,
        _ => 2,
    }
}
fn event_row(v: &Value, c: &Colors, include_title: bool) -> El {
    let color = v["color"].as_str().or_else(|| v["calendar"]["color"].as_str())
        .filter(|s| s.starts_with('#') && matches!(s.len(), 4 | 7)).and_then(rune::color::hex).unwrap_or(c.edge);
    let cancelled = v["cancelled"].as_bool() == Some(true) || v["status"] == "cancelled";
    let state = if cancelled { "Cancelled" } else if v["status"] == "tentative" { "Tentative" } else if v["holiday"].as_bool() == Some(true) { "Holiday" } else { "" };
    let start = time_label(get(v, "start"));
    let end = time_label(get(v, "end"));
    // All-day ends are exclusive. Do not imply the event includes the end date.
    let when = if event_group(v) == 0 { format!("All day · {start}") }
        else if start.is_empty() { "Time unconfirmed".into() }
        else if end.is_empty() { start }
        else { format!("{start} – {end}") };
    col().w_full().gap(4.).pl(9.).py(4.).border_sides([0., 0., 0., 2.], color)
        .children(include_title.then(|| label(get(v, "title"), STRONG, if cancelled { c.secondary } else { c.text }).wrap()))
        .child(label(&when, META, c.secondary).wrap())
        .children(caption(&join(&[get(v, "location"), state, get(v, "timeNote")]), c))
}
fn agenda(v: &Value, c: &Colors, key: &str) -> El {
    let events = list(v, "events");
    let mut card = frame(get(v, "title"), key, c).children(caption(&join(&[get(v, "date"), get(v, "timeZone")]), c));
    if events.is_empty() { return card.child(label("No events", BODY, c.secondary)); }
    for (idx, title) in ["All day", "Schedule", "Time unconfirmed"].into_iter().enumerate() {
        let mut group: Vec<_> = events.iter().filter(|event| event_group(event) == idx).collect();
        if idx == 1 { group.sort_by_key(|event| confirmed(get(event, "start"))); }
        if !group.is_empty() {
            card = card.child(col().gap(7.).child(label(title, STRONG, c.secondary)).children(group.into_iter().map(|event| event_row(event, c, true))));
        }
    }
    card
}
fn flight(v: &Value, c: &Colors, key: &str) -> El {
    let title = join(&[get(&v["airline"], "name"), get(v, "number")]);
    let stop = |p: &Value| col().grow(1.).min_w(0.).gap(2.)
        .child(label(get(p, "code"), BIG, c.text).wrap())
        .child(label(get(p, "time"), STRONG, c.text).wrap())
        .children(caption(&join(&[get(p, "city"), get(p, "date")]), c))
        .children(caption(&join(&[&prefix("Gate", get(p, "gate")), &prefix("Terminal", get(p, "terminal"))]), c));
    frame(&title, key, c).children(caption(&join(&[get(v, "status"), get(v, "duration")]), c))
        .child(row().w_full().gap(12.).items_start().child(stop(&v["departure"]))
            .child(label("→", TITLE, c.muted).pt(4.)).child(stop(&v["arrival"])))
}
fn delivery(v: &Value, c: &Colors, key: &str) -> El {
    frame(get(v, "title"), key, c)
        .child(label(get(v, "status"), TITLE, c.text).wrap())
        .children(caption(&join(&[get(&v["carrier"], "name"), get(v, "eta")]), c))
        .children((!get(v, "trackingNumber").is_empty()).then(|| fact("Tracking", get(v, "trackingNumber"), c)))
        .children(list(v, "steps").iter().map(|p| {
            let (state, tint) = match get(p, "state") { "complete" => ("Complete", c.working), "current" => ("Current", c.accent), _ => ("Pending", c.muted) };
            col().gap(3.).child(status(get(p, "label"), state, tint, c)).children(caption(get(p, "at"), c))
        }))
}
fn email(v: &Value, c: &Colors, key: &str, expanded: &HashSet<String>) -> El {
    frame(get(v, "title"), key, c).children(list(v, "messages").iter().enumerate().map(|(i, m)| {
        let from = get(m, "from");
        let mut message = col().w_full().gap(6.).padding(9.).radius(9.).fill(c.well)
            .child(row().items_center().gap(8.).child(initials(from, c))
                .child(col().grow(1.).min_w(0.).child(label(get(m, "subject"), STRONG, c.text).wrap())
                    .child(label(from, META, c.secondary).wrap()))
                .children((m["unread"].as_bool() == Some(true)).then(|| el().size(6., 6.).radius(3.).fill(c.accent).role("image").label("Unread"))))
            .children(caption(&time_label(get(m, "receivedAt")), c)).children(caption(get(m, "preview"), c));
        if !get(m, "body").is_empty() {
            message = message.child(disclosure(key, format!("{key}/email/{i}"), "Message body", expanded,
                label(get(m, "body"), BODY, c.text).wrap(), c));
        }
        message
    }))
}
fn quote(v: &Value, c: &Colors, key: &str) -> El {
    let tint = match get(v, "direction") { "up" => c.working, "down" => c.error, _ => c.secondary };
    let title = join(&[get(v, "symbol"), get(v, "name")]);
    let change = join(&[get(v, "change"), get(v, "changePercent")]);
    let points: Vec<_> = list(v, "history").iter().filter_map(Value::as_f64).collect();
    let mut card = frame(&title, key, c)
        .child(row().items_center().gap(9.)
            .child(label(get(v, "price"), BIG, c.text).grow(1.).min_w(0.).wrap())
            .children((!change.is_empty()).then(|| label(&change, STRONG, tint).shrink().wrap())))
        .children(caption(get(v, "marketState"), c));
    if points.len() > 1 {
        let magnitude = points.iter().fold(1.0_f64, |a, b| a.max(b.abs()));
        let pts: Vec<_> = points.iter().map(|v| v / magnitude).collect();
        let min = pts.iter().copied().fold(f64::INFINITY, f64::min);
        let max = pts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let n = (pts.len() - 1) as f32;
        let path: Vec<_> = pts.into_iter().enumerate().map(|(i, v)| {
            let y = if min == max { 0.5 } else { (max - v) / (max - min) };
            [2. + (i as f32 / n) * 96., 4. + y as f32 * 32.]
        }).collect();
        let chart = canvas(Shape::new().view_box(100., 40.).stroke(path, 1.5, tint))
            .w_full().h(43.).label(format!("{} price history", get(v, "period")));
        card = card.child(chart).children(caption(get(v, "period"), c));
    }
    if !list(v, "fields").is_empty() { card = card.child(fact_list(list(v, "fields"), c)); }
    card
}
fn work(v: &Value, c: &Colors, key: &str) -> El {
    let kind = match get(v, "kind") { "pull-request" => "Pull request", "deployment" => "Deployment", "task" => "Task", _ => "Check" };
    let mut card = frame(get(v, "title"), key, c)
        .children(caption(&join(&[kind, get(&v["provider"], "name"), get(v, "status")]), c))
        .children(caption(get(v, "detail"), c));
    if !list(v, "fields").is_empty() { card = card.child(fact_list(list(v, "fields"), c)); }
    card.children(list(v, "checks").iter().map(|p| {
        let (state,tint) = match get(p, "state") { "passed" => ("Passed", c.working), "failed" => ("Failed", c.error), "pending" => ("Pending", c.waiting), _ => ("Neutral", c.secondary) };
        status(get(p, "label"), state, tint, c)
    }))
}

fn card(v: &Value, c: &Colors, key: &str, expanded: &HashSet<String>) -> El {
    let title = get(v, "title");
    let result = match get(v, "type") {
        "weather" => weather(v, c, key, expanded),
        "score" => score(v, c, key),
        "facts" => frame(title, key, c).children(caption(get(v, "detail"), c)).child(fact_list(list(v, "rows"), c)),
        "table" => table(v, c, key),
        "event" => frame(title, key, c).child(event_row(v, c, false)).children(caption(get(v, "timeZone"), c)),
        "agenda" => agenda(v, c, key),
        "flight" => flight(v, c, key),
        "delivery" => delivery(v, c, key),
        "email" => email(v, c, key, expanded),
        "quote" => quote(v, c, key),
        "work" => work(v, c, key),
        _ => return el().h(0.),
    };
    let d = &v["details"];
    let rows = list(d, "fields");
    if rows.is_empty() { return result; }
    result.child(disclosure(key, format!("{key}/details"), d["title"].as_str().unwrap_or("Details"), expanded, fact_list(rows, c), c))
}

#[cfg(test)]
mod tests {
    #[test]
    fn bot_exchange_receipts_only_tag_prose() {
        let bots = vec![("Atlas".to_string(), "project-atlas".to_string())];
        let body = "Atlas checked `Atlas` and [Atlas](https://example.com) in AtlasTools.

```
Atlas
```";
        assert_eq!(super::bot_mentions(body, &bots), body.replacen("Atlas", "[Atlas](tot-bot:project-atlas)", 1));
    }

    use super::*;
    use serde_json::json;

    const WEATHER: &str = r#"{"type":"weather","location":"Phoenix, AZ","temperature":"68°F","condition":"clear","summary":"Sunny","high":"74°F","low":"49°F","source":{"label":"Weather fixture","url":"https://example.test/weather"}}"#;

    #[test]
    fn every_supported_result_shape_parses_without_external_artwork() {
        let fixtures = [
            json!({"type":"score","league":"NBA","status":"final","teams":[{"name":"Phoenix","score":116.6},{"name":"Denver","score":114.21}]}),
            json!({"type":"event","title":"Design review","timeZone":"America/Phoenix","allDay":false,"start":"2026-12-02T10:30:00-07:00"}),
            json!({"type":"facts","title":"Build info","rows":[{"label":"Version","value":"1.4.0"}]}),
            json!({"type":"table","title":"Standings","columns":["Wins","Losses"],"rows":[{"label":"Phoenix","values":[8,3]}]}),
            json!({"type":"agenda","title":"December 2","timeZone":"America/Phoenix","events":[{"title":"Waiting for the time","allDay":null}]}),
            serde_json::from_str(WEATHER).unwrap(),
            json!({"type":"flight","airline":{"name":"Fixture Air"},"number":"AA104","status":"On time","departure":{"code":"PHX","time":"7:05 AM"},"arrival":{"code":"DEN","time":"9:10 AM"}}),
            json!({"type":"delivery","title":"Parcel","carrier":{"name":"Fixture Post"},"status":"In transit","steps":[{"label":"Accepted","state":"complete"}]}),
            json!({"type":"email","title":"Latest messages","messages":[{"from":"Marin","subject":"Design review","body":"Looks good"}]}),
            json!({"type":"quote","symbol":"EX","name":"Fixture Co","price":"$4.80","direction":"up","period":"1 day","history":[4.3,4.6,4.8]}),
            json!({"type":"work","kind":"check","title":"Unit checks","provider":{"name":"Fixture CI"},"status":"Passed","checks":[{"label":"Rust","state":"passed"}]}),
        ];
        for mut fixture in fixtures {
            fixture["source"] = json!({"label":"Fixture","logoUrl":"https://example.test/never-fetched.png"});
            let assert_tag = get(&fixture, "type");
            let parsed = parse(&fixture.to_string()).unwrap_or_else(|| panic!("{assert_tag} result fixture"));
            assert_eq!(get(&parsed, "type"), assert_tag);
        }
        assert!(parse(r#"{"type":"weather","source":{"label":"Fixture"},"location":"Phoenix","temperature":"68°F","condition":"flash"}"#).is_none());
        assert!(parse(&WEATHER.replace("https://example.test", "https://user:pass@example.test")).is_none());
        assert!(parse(&"x".repeat(64_001)).is_none());
    }

    #[test]
    fn weather_card_preserves_prose_and_regular_code_and_hides_bad_or_partial_json() {
        let content = format!("Forecast before.\n\n```tot-result\n{WEATHER}\n```\n\nForecast after.\n\n```rust\nfn still_code() {{}}\n```\n\n```tot-result\n{{broken private value}}\n```\n\n```tot-result\npartial open value");
        let mut rt = rune::Runtime::new(content, |body, _| {
            decorated(body, Colors::new(true), "result/fixture/".into(), HashSet::new(), None)
                .render(&MarkdownStyle::neutral(true)).w_full()
        }, (520., 680.), rune::Env::new(true, 1.));
        rt.frame(0.);
        let rendered = rt.elements().into_iter().filter_map(|el| el.text).collect::<Vec<_>>().join("\n");
        for shown in ["Forecast before.", "Phoenix, AZ weather", "68°F", "High 74°F · Low 49°F", "Forecast after.", "still_code"] {
            assert!(rendered.contains(shown), "missing {shown} in {rendered}");
        }
        for hidden in ["broken private value", "partial open value", "https://example.test", "Weather fixture"] {
            assert!(!rendered.contains(hidden), "unexpected {hidden} in {rendered}");
        }
    }
}

#[cfg(test)]
mod performance {
    use super::*;
    use rune::{Cx, Env, Runtime};
    use std::{cell::Cell, time::Instant};

    struct Fixture { cached: bool, rows: Vec<String>, builds: Cell<usize> }

    fn view(s: &Fixture, _: &mut Cx<Fixture>) -> El {
        let style = MarkdownStyle::neutral(true);
        let c = crate::appearance::ThemeColors::new(true);
        col().w(700.).children(s.rows.iter().enumerate().map(|(i, body)| {
            let key = format!("reply/{i}");
            let build = || {
                s.builds.set(s.builds.get() + 1);
                decorated(body, c, key.clone(), HashSet::new(), None)
                    .missing_image(rune_kit::markdown::MissingImage::AltText)
                    .render(&style)
            };
            if s.cached { rune::memo::memo(&key, body, build) } else { build() }
        }))
    }

    /// Measures the Markdown subtree, not compositor/GPU presentation or app-wide CPU.
    #[test]
    #[ignore]
    fn image_markdown_frame_fixture() {
        let mut samples = [Vec::new(), Vec::new()];
        for pair in 0..6 {
            for side in [pair % 2, 1 - pair % 2] {
                let rows = (0..14).map(|i| format!("### Message {i}\n\n{}\n\n![Fixture image {i}](/fixture/img-{i}.png)",
                    "A worker reply with **detail**, a `code sample` and [a link](https://example.test). ".repeat(9)
                )).collect();
                let mut rt = Runtime::new(Fixture { cached: side == 1, rows, builds: Cell::new(0) },
                    view, (900., 760.), Env::new(true, 1.));
                for _ in 0..10 { rt.invalidate(); rt.frame(1. / 30.); }
                assert!(rt.elements().iter().any(|element| element.label.as_deref() == Some("Fixture image 13")));
                rt.state.builds.set(0);
                let t = Instant::now();
                for _ in 0..60 { rt.invalidate(); rt.frame(1. / 30.); }
                let ms = t.elapsed().as_secs_f64() * 1000. / 60.;
                assert_eq!(rt.state.builds.get(), if side == 1 { 0 } else { 840 });
                if pair > 0 { samples[side].push(ms); }
            }
        }
        println!("milliseconds per invalidated frame, direct then memoized: {samples:?}");
    }
}
