use std::{
    cell::OnceCell,
    collections::{HashMap, hash_map::Entry},
    ops::Range,
    sync::Arc,
};

pub(super) const PAGE_ROWS: usize = 180;
pub(super) const LINE_BYTES: usize = 1024;
const REVIEW_ROWS: usize = 6_000;
const REVIEW_BYTES: usize = 1024 * 1024;
const RAW_PAGE_BYTES: usize = 16 * 1024;

pub(super) struct PatchSet {
    files: HashMap<String, Option<Patch>>,
    full: Patch,
    pub(super) has_unmapped: bool,
}

impl PatchSet {
    pub(super) fn new(raw: String) -> Self {
        let raw: Arc<str> = raw.into();
        let starts = raw
            .split_inclusive('\n')
            .scan(0, |offset, line| {
                let start = *offset;
                *offset += line.len();
                Some((start, line))
            })
            .filter_map(|(offset, line)| file_header(line).map(|_| offset));
        let mut starts = starts.chain(std::iter::once(raw.len())).peekable();
        let mut has_unmapped = starts.peek() != Some(&0) && !raw.is_empty();
        let mut files = HashMap::new();
        while let Some(start) = starts.next() {
            let Some(&end) = starts.peek() else { break };
            match file_path(&raw[start..end]).map(|path| files.entry(path)) {
                Some(Entry::Vacant(entry)) => {
                    entry.insert(Some(Patch::new(raw.clone(), start..end)));
                }
                Some(Entry::Occupied(mut entry)) => {
                    entry.insert(None);
                    has_unmapped = true;
                }
                None => has_unmapped = true,
            }
        }
        Self {
            files,
            full: Patch::new(raw.clone(), 0..raw.len()),
            has_unmapped,
        }
    }

    pub(super) fn file(&self, path: &str) -> Option<&Patch> {
        self.files.get(path)?.as_ref()
    }

    pub(super) fn full(&self) -> Option<&Patch> {
        (!self.full.raw().is_empty()).then_some(&self.full)
    }
}

pub(super) struct Patch {
    raw: PatchText,
    review: OnceCell<Review>,
    raw_pages: OnceCell<Vec<Range<usize>>>,
}

#[derive(Clone)]
pub(super) struct PatchText(Arc<str>, Range<usize>);

impl PatchText {
    pub(super) fn as_str(&self) -> &str {
        &self.0[self.1.clone()]
    }
}

impl Patch {
    fn new(source: Arc<str>, range: Range<usize>) -> Self {
        Self {
            raw: PatchText(source, range),
            review: OnceCell::new(),
            raw_pages: OnceCell::new(),
        }
    }

    pub(super) fn raw(&self) -> &str {
        self.raw.as_str()
    }

    pub(super) fn text(&self) -> PatchText {
        self.raw.clone()
    }

    pub(super) fn review(&self) -> &Review {
        self.review.get_or_init(|| Review::parse(self.raw()))
    }

    pub(super) fn raw_pages(&self) -> &[Range<usize>] {
        self.raw_pages.get_or_init(|| {
            let raw = self.raw();
            let mut pages = Vec::new();
            let mut start = 0;
            while start < raw.len() {
                let window =
                    &raw[start..raw.floor_char_boundary((start + RAW_PAGE_BYTES).min(raw.len()))];
                let end = if window.len() == raw.len() - start {
                    window
                        .split_inclusive('\n')
                        .take(PAGE_ROWS)
                        .map(str::len)
                        .sum()
                } else {
                    let through_line: usize = window
                        .split_inclusive('\n')
                        .take(PAGE_ROWS)
                        .map(str::len)
                        .sum();
                    window[..through_line]
                        .rfind('\n')
                        .map_or(through_line, |newline| newline + 1)
                };
                pages.push(start..start + end);
                start += end;
            }
            pages
        })
    }
}

fn file_header(line: &str) -> Option<(&str, bool)> {
    let line = line.trim_end_matches(['\r', '\n']);
    if let Some(line) = line.strip_prefix("diff --git ") {
        return Some((line, false));
    }
    Some((
        line.strip_prefix("diff --cc ")
            .or_else(|| line.strip_prefix("diff --combined "))?,
        true,
    ))
}

fn file_path(raw: &str) -> Option<String> {
    let mut lines = raw.lines();
    let (header, combined) = file_header(lines.next()?)?;
    if combined {
        return git_path(header);
    }
    let mut before = None;
    let mut after = None;
    for line in lines.take_while(|line| !line.starts_with("@@") && *line != "GIT binary patch") {
        if let Some(path) = line
            .strip_prefix("rename to ")
            .or_else(|| line.strip_prefix("copy to "))
        {
            return git_path(path);
        }
        if let Some(path) = line
            .strip_prefix("+++ ")
            .and_then(|line| patch_path(line, "b/"))
        {
            after = Some(path);
        }
        if let Some(path) = line
            .strip_prefix("--- ")
            .and_then(|line| patch_path(line, "a/"))
        {
            before = Some(path);
        }
    }
    after.or(before).or_else(|| {
        // Paths with spaces are not always quoted. A matching pair is unambiguous
        // even if the name itself contains the apparent separator.
        let middle = header.len().checked_sub(1)? / 2;
        if header.as_bytes().get(middle) != Some(&b' ') {
            return None;
        }
        let left = git_path(&header[..middle])?;
        let right = git_path(&header[middle + 1..])?;
        let left = left.strip_prefix("a/")?;
        let right = right.strip_prefix("b/")?;
        (left == right).then(|| right.to_owned())
    })
}

fn patch_path(value: &str, prefix: &str) -> Option<String> {
    git_path(value.split('\t').next()?)?
        .strip_prefix(prefix)
        .map(str::to_owned)
}

fn git_path(value: &str) -> Option<String> {
    if !value.starts_with('"') {
        return (!value.is_empty()).then(|| value.to_owned());
    }
    let mut bytes = value.strip_prefix('"')?.strip_suffix('"')?.bytes();
    let mut decoded = Vec::new();
    while let Some(b) = bytes.next() {
        decoded.push(if b != b'\\' {
            b
        } else {
            match bytes.next()? {
                b'"' => b'"',
                b'\\' => b'\\',
                b'a' => 7,
                b'b' => 8,
                b'f' => 12,
                b'n' => b'\n',
                b'r' => b'\r',
                b't' => b'\t',
                b'v' => 11,
                first @ b'0'..=b'3' => {
                    let second = bytes.next()?.checked_sub(b'0').filter(|&b| b < 8)?;
                    let third = bytes.next()?.checked_sub(b'0').filter(|&b| b < 8)?;
                    (first - b'0') * 64 + second * 8 + third
                }
                _ => return None,
            }
        });
    }
    String::from_utf8(decoded).ok()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LineKind {
    Context { before: usize, after: usize },
    Added(usize),
    Removed(usize),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReviewRow {
    Hunk {
        before: Range<usize>,
        after: Range<usize>,
        heading: Range<usize>,
    },
    Code {
        kind: LineKind,
        text: Range<usize>,
    },
    NoNewline,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReviewIssue {
    Incomplete,
    Unsupported,
    PreviewLimit,
}

#[derive(Default)]
pub(super) struct Review {
    pub(super) rows: Vec<ReviewRow>,
    pub(super) summaries: Vec<String>,
    pub(super) binary: bool,
    pub(super) issue: Option<ReviewIssue>,
    pub(super) additions: u64,
    pub(super) deletions: u64,
}

impl Review {
    pub(super) fn parse(raw: &str) -> Self {
        let mut review = Self::default();
        let mut hunk: Option<(Range<usize>, Range<usize>)> = None;
        let mut offset = 0;
        let mut code_before = false;
        for (index, raw_line) in raw.split_inclusive('\n').enumerate() {
            let start = offset;
            offset += raw_line.len();
            let line = raw_line.strip_suffix('\n').unwrap_or(raw_line);
            let line = line.strip_suffix('\r').unwrap_or(line);
            if review.rows.len() >= REVIEW_ROWS || start >= REVIEW_BYTES {
                review.issue = Some(ReviewIssue::PreviewLimit);
                return review;
            }
            if index == 0 && line.starts_with("diff --git ") {
                continue;
            }
            if line.starts_with("@@ ") {
                if hunk
                    .as_ref()
                    .is_some_and(|(old, new)| old.start < old.end || new.start < new.end)
                {
                    review.issue = Some(ReviewIssue::Incomplete);
                    return review;
                }
                let Some((before, after, heading)) = hunk_header(line) else {
                    review.issue = Some(ReviewIssue::Unsupported);
                    return review;
                };
                let heading = start + line.len() - heading.len()..start + line.len();
                review.rows.push(ReviewRow::Hunk {
                    before: before.clone(),
                    after: after.clone(),
                    heading,
                });
                hunk = Some((before, after));
                code_before = false;
                continue;
            }

            if let Some((old, new)) = &mut hunk {
                let kind = match line.as_bytes().first() {
                    Some(b' ') if old.start < old.end && new.start < new.end => LineKind::Context {
                        before: old.next().unwrap(),
                        after: new.next().unwrap(),
                    },
                    Some(b'+') if new.start < new.end => {
                        review.additions += 1;
                        LineKind::Added(new.next().unwrap())
                    }
                    Some(b'-') if old.start < old.end => {
                        review.deletions += 1;
                        LineKind::Removed(old.next().unwrap())
                    }
                    _ if code_before && line == "\\ No newline at end of file" => {
                        review.rows.push(ReviewRow::NoNewline);
                        code_before = false;
                        continue;
                    }
                    _ => {
                        review.issue = Some(ReviewIssue::Unsupported);
                        return review;
                    }
                };
                review.rows.push(ReviewRow::Code {
                    kind,
                    text: start + 1..start + line.len(),
                });
                code_before = true;
            } else if line == "GIT binary patch"
                || line.starts_with("Binary files ") && line.ends_with(" differ")
            {
                review.binary = true;
                return review;
            } else if !review.metadata(line) {
                review.issue = Some(ReviewIssue::Unsupported);
                return review;
            }
        }
        if hunk.is_some_and(|(old, new)| old.start < old.end || new.start < new.end)
            || !raw.is_empty() && !raw.ends_with('\n')
        {
            review.issue = Some(ReviewIssue::Incomplete);
        }
        review
    }

    fn metadata(&mut self, line: &str) -> bool {
        if line.starts_with("new file mode ") {
            self.summaries.push("New file".into());
        } else if line.starts_with("deleted file mode ") {
            self.summaries.push("Deleted file".into());
        } else if let Some(path) = line.strip_prefix("rename from ").and_then(git_path) {
            self.summaries.push(format!("Renamed from {path}"));
        } else if let Some(path) = line.strip_prefix("copy from ").and_then(git_path) {
            self.summaries.push(format!("Copied from {path}"));
        } else if let Some(mode) = line.strip_prefix("old mode ") {
            self.summaries.push(format!("Previous file mode {mode}"));
        } else if let Some(mode) = line.strip_prefix("new mode ") {
            self.summaries.push(format!("New file mode {mode}"));
        } else {
            return [
                "index ",
                "--- ",
                "+++ ",
                "similarity index ",
                "dissimilarity index ",
                "rename to ",
                "copy to ",
            ]
            .iter()
            .any(|prefix| line.starts_with(prefix));
        }
        true
    }
}

pub(super) fn hunk_header(line: &str) -> Option<(Range<usize>, Range<usize>, &str)> {
    let (ranges, heading) = line.strip_prefix("@@ -")?.split_once(" @@")?;
    let heading = if heading.is_empty() {
        heading
    } else {
        heading.strip_prefix(' ')?
    };
    let (before, after) = ranges.split_once(" +")?;
    fn numbers(range: &str) -> Option<Range<usize>> {
        let (start, count) = range.split_once(',').unwrap_or((range, "1"));
        fn decimal(s: &str) -> Option<usize> {
            (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                .then(|| s.parse().ok())
                .flatten()
        }
        let (start, count) = (decimal(start)?, decimal(count)?);
        (start > 0 || count == 0).then_some(start..start.checked_add(count)?)
    }
    Some((numbers(before)?, numbers(after)?, heading))
}

#[cfg(test)]
mod tests;
