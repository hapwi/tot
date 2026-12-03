//! Project Markdown resolves media and links within the selected project checkout.

use crate::work_area_client::WorkAreaClient;
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use rune::{Image, ImageCache, Latest};
use rune_kit::markdown::{Block, parse_cached};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

pub fn is_markdown(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        ["md", "markdown", "mdown"]
            .iter()
            .any(|kind| ext.eq_ignore_ascii_case(kind))
    })
}

fn restore_path(current: &str, relative: &str) -> Option<String> {
    if relative.is_empty() {
        return Some(current.to_owned());
    }
    let mut decoded = Vec::new();
    let mut bytes = relative.bytes();
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let high = (bytes.next()? as char).to_digit(16)?;
            let low = (bytes.next()? as char).to_digit(16)?;
            (high * 16 + low) as u8
        } else {
            byte
        });
    }
    let decoded = String::from_utf8(decoded).ok()?;
    if decoded.starts_with('/') || decoded.contains(['\\', ':', '\0']) {
        return None;
    }
    let mut parts: Vec<_> = current
        .rsplit_once('/')
        .map_or("", |(dir, _)| dir)
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

pub fn file_link(current: &str, href: &str) -> Option<(String, Option<usize>)> {
    let (path, fragment) = href.split_once('#').unwrap_or((href, ""));
    let path = path.split('?').next()?;
    let line = fragment
        .strip_prefix('L')
        .and_then(|line| line.split('-').next())
        .and_then(|line| line.parse::<usize>().ok())
        .filter(|line| *line > 0);
    if path.is_empty() && line.is_none() {
        return None;
    }
    Some((restore_path(current, path)?, line))
}

fn image_path(current: &str, src: &str) -> Option<String> {
    let path = src.split(['?', '#']).next()?;
    (!path.is_empty())
        .then(|| restore_path(current, path))
        .flatten()
}

/// Rune Markdown does not execute HTML. Lift only IMG elements in parsed HTML regions
/// into inert Markdown image tokens; fenced examples and inline code are untouched.
fn normalize_html_images(source: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0;
    let mut block = None;
    for (event, range) in Parser::new(source).into_offset_iter() {
        match event {
            Event::Start(Tag::HtmlBlock) => block = Some(range.start),
            Event::End(TagEnd::HtmlBlock) | Event::InlineHtml(_) => {
                let start = block.take().unwrap_or(range.start);
                let Some(images) = image_tags(&source[start..range.end]) else {
                    continue;
                };
                out.push_str(&source[cursor..start]);
                out.push_str(&images);
                cursor = range.end;
            }
            _ => {}
        }
    }
    out.push_str(&source[cursor..]);
    out
}

fn image_tags(html: &str) -> Option<String> {
    let mut out = String::new();
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        rest = &rest[at + 1..];
        if rest.starts_with("!--") {
            rest = rest.split_once("-->")?.1;
            continue;
        }
        let end = tag_end(rest)?;
        let (tag, tail) = rest.split_at(end);
        rest = &tail[1..];
        let name_end = tag
            .find(|c: char| c.is_whitespace() || c == '/')
            .unwrap_or(tag.len());
        let name = &tag[..name_end];
        if matches!(
            name.to_ascii_lowercase().as_str(),
            "script" | "style" | "pre" | "textarea"
        ) {
            let close = format!("</{}", name.to_ascii_lowercase());
            let at = rest.to_ascii_lowercase().find(&close)?;
            rest = &rest[at..];
            continue;
        }
        if !name.eq_ignore_ascii_case("img") {
            continue;
        }
        let Some(src) = attribute(&tag[name_end..], "src").filter(|s| !s.is_empty()) else {
            continue;
        };
        let alt = attribute(&tag[name_end..], "alt").unwrap_or("Image");
        // Prevent attribute text from turning into Markdown control syntax.
        let escaped = src
            .replace('&', "&amp;")
            .replace('<', "%3C")
            .replace('>', "%3E")
            .replace(' ', "%20")
            .replace(['\r', '\n', '\t'], "");
        if escaped.contains('\\') {
            continue;
        }
        let alt = alt
            .replace('\\', "\\\\")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace(['\r', '\n', '\t'], " ");
        out.push_str(&format!("\n\n![{alt}](<{escaped}>)\n\n"));
    }
    (!out.is_empty()).then_some(out)
}

fn tag_end(input: &str) -> Option<usize> {
    let mut quote = None;
    for (at, ch) in input.char_indices() {
        match quote {
            Some(end) if ch == end => quote = None,
            None if matches!(ch, '\'' | '"') => quote = Some(ch),
            None if ch == '>' => return Some(at),
            _ => {}
        }
    }
    None
}

fn attribute<'a>(mut attrs: &'a str, wanted: &str) -> Option<&'a str> {
    loop {
        attrs = attrs.trim_start();
        if attrs.is_empty() {
            return None;
        }
        let end = attrs
            .find(|c: char| c.is_whitespace() || c == '=')
            .unwrap_or(attrs.len());
        if end == 0 {
            return None;
        }
        let (name, rest) = attrs.split_at(end);
        attrs = rest.trim_start();
        let Some(value) = attrs.strip_prefix('=') else {
            continue;
        };
        let value = value.trim_start();
        let (value, rest) = if let Some(quote @ ('\'' | '"')) = value.chars().next() {
            value[1..].split_once(quote)?
        } else {
            value.split_at(value.find(char::is_whitespace).unwrap_or(value.len()))
        };
        if name.eq_ignore_ascii_case(wanted) {
            return Some(value);
        }
        attrs = rest;
    }
}

fn image_paths(path: &str, markdown: &str) -> Vec<String> {
    let blocks = parse_cached(markdown);
    let mut pending: Vec<_> = blocks.iter().rev().collect();
    let mut paths = Vec::new();
    let mut unique = HashSet::new();
    while let Some(block) = pending.pop() {
        match block {
            Block::Image { src, .. } => {
                if let Some(path) = image_path(path, src)
                    && unique.insert(path.clone())
                {
                    paths.push(path);
                    if paths.len() == 16 {
                        break;
                    }
                }
            }
            Block::Quote(blocks) => pending.extend(blocks.iter().rev()),
            Block::List { items, .. } => {
                pending.extend(items.iter().rev().flat_map(|item| item.iter().rev()))
            }
            _ => {}
        }
    }
    paths
}

#[derive(Default)]
pub struct ProjectDocument {
    pub markdown: Option<String>,
    pub images: Arc<HashMap<String, Image>>,
    pub line: Option<(usize, u64)>,
    line_request: u64,
    pending: Latest<Vec<(String, Image)>>,
}

impl ProjectDocument {
    pub fn set_waker(&self, wake: &rune::Waker) {
        self.pending.set_waker(wake.clone());
    }

    pub fn clear(&mut self) {
        self.line = None;
        self.clear_images();
    }

    pub fn clear_images(&mut self) {
        self.pending.cancel();
        self.markdown = None;
        self.images = Arc::default();
    }

    pub fn next_line_request(&mut self) -> u64 {
        self.line_request += 1;
        self.line_request
    }

    pub fn load(
        &mut self,
        client: WorkAreaClient,
        project: String,
        target: String,
        path: &str,
        text: &str,
    ) {
        self.clear_images();
        let markdown = normalize_html_images(text);
        let paths = image_paths(path, &markdown);
        self.markdown = Some(markdown);
        if paths.is_empty() {
            return;
        }
        self.pending.request(paths, move |paths| {
            let cache = ImageCache::new(Arc::new(|| {}));
            paths
                .into_iter()
                .filter_map(|path| {
                    let (bytes, mime) = client.content_image(&project, &path, &target).ok()?;
                    let image = cache.load_mime(bytes, &mime, 640., 1.);
                    image.wait().ok()?;
                    Some((path, image))
                })
                .collect()
        });
    }

    pub fn image(paths: &HashMap<String, Image>, current: &str, source: &str) -> Option<Image> {
        paths.get(&image_path(current, source)?).cloned()
    }

    pub fn poll(&mut self) -> bool {
        let Some(images) = self.pending.take() else {
            return false;
        };
        self.images = Arc::new(images.into_iter().collect());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_parity_markdown_resolves_media_and_line_links_inside_the_checkout() {
        let markdown = normalize_html_images(concat!(
            "```html\n<img src='example.svg'>\n```\n\n![one](../fig%20one.png)\n\n",
            "<p><img src=\"./fig-two.svg\" onerror=\"unsafe()\"></p>\n",
            "\n<script>\n<img src='not-a-picture.svg'>\n</script>",
        ));
        assert_eq!(
            image_paths("docs/report.md", &markdown),
            ["fig one.png", "docs/fig-two.svg"]
        );
        assert_eq!(
            file_link("docs/report.md", "../src/lib.rs#L12-L14"),
            Some(("src/lib.rs".into(), Some(12)))
        );
        assert_eq!(
            file_link("docs/report.md", "#L4"),
            Some(("docs/report.md".into(), Some(4)))
        );
        for blocked in [
            "../../private",
            "%2e%2e/%2e%2e/private",
            "%2fetc/passwd",
            "https://evil.example/file",
            "//evil.example/file",
            "abc%5Ctest",
            "file:///private",
        ] {
            assert!(file_link("docs/report.md", blocked).is_none(), "{blocked}");
        }
    }
}
