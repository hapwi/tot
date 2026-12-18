use super::{
    models::DesktopReleaseCheck,
    self_update::{
        MAX_METADATA_BYTES, SanitizedNotes, TargetPlatform, direct_cdn_client, is_newer_version,
        parse_stable_version, sanitize_release_notes,
    },
    snapshot_updates::{self, InstalledBuild, Snapshot},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    time::{Duration, Instant},
};

const MAX_PAGES: u32 = 12;
const PAGE_LENGTH: usize = 6;
const MAX_TIME: Duration = Duration::from_secs(16);

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct UpdateHistory {
    pub sections: Vec<NoteSection>,
    pub notice: Option<String>,
    pub continuation: Option<HistoryCursor>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct HistoryCursor {
    next_page: u32,
    next_sha256: String,
    last_sequence: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct NoteSection {
    pub title: String,
    pub date_label: Option<String>,
    pub notes: Option<SanitizedNotes>,
    pub shortened: bool,
    pub full_notes_url: Option<String>,
}

impl NoteSection {
    fn stable(version: &str, notes: Option<&str>, shortened: bool) -> Self {
        let parsed = sanitize_release_notes(notes, Some(version));
        let full_notes_url = notes
            .filter(|body| !body.trim().is_empty())
            .filter(|_| super::self_update::is_release_version(version))
            .map(|_| {
                format!(
                    "https://github.com/{}/releases/tag/v{version}",
                    super::self_update::SOURCE_REPOSITORY
                )
            });
        Self {
            title: format!("v{version}"),
            date_label: None,
            notes: parsed,
            shortened,
            full_notes_url,
        }
    }
}

/// The check narrowed to `target`: unchanged when it already offers `target`, or rebuilt from
/// its release history when a newer version has been published since. `None` when the check
/// knows nothing about `target`.
pub(super) fn check_for_target(mut check: DesktopReleaseCheck, target: &str) -> Option<DesktopReleaseCheck> {
    if check.version.as_deref() == Some(target) {
        return Some(check);
    }
    let release = check.releases.as_ref()?.iter().find(|release| release.version == target)?.clone();
    check.version = Some(release.version);
    check.notes = release.notes;
    check.notes_truncated = release.notes_truncated;
    Some(check)
}

pub(super) fn stable_history(
    check: &DesktopReleaseCheck,
    installed: &str,
    returning: bool,
) -> UpdateHistory {
    let Some(target) = check.version.as_deref() else {
        return UpdateHistory::default();
    };
    let forward = is_newer_version(target, installed);
    let mut sections = Vec::new();
    if forward && let Some(releases) = &check.releases {
        let mut releases = releases
            .iter()
            .filter(|release| {
                is_newer_version(&release.version, installed)
                    && !is_newer_version(&release.version, target)
            })
            .collect::<Vec<_>>();
        releases.sort_by(|a, b| {
            if is_newer_version(&a.version, &b.version) {
                std::cmp::Ordering::Less
            } else if is_newer_version(&b.version, &a.version) {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        });
        releases.dedup_by(|a, b| a.version == b.version);
        sections.extend(releases.into_iter().map(|release| {
            NoteSection::stable(
                &release.version,
                release.notes.as_deref(),
                release.notes_truncated,
            )
        }));
    }
    let title = format!("v{target}");
    let has_target = sections
        .first()
        .is_some_and(|section| section.title == title);
    if !has_target {
        sections.insert(
            0,
            NoteSection::stable(target, check.notes.as_deref(), check.notes_truncated),
        );
    }
    let notice = if returning && !forward {
        Some("These are the notes for the published Stable version, not a history of the Latest builds this replaces.".into())
    } else if forward && !has_target {
        Some(
            "The host did not provide the full release history. Only available notes are shown."
                .into(),
        )
    } else {
        None
    };
    UpdateHistory {
        sections,
        notice,
        continuation: None,
    }
}

pub(super) fn latest_label(
    version: Option<&str>,
    sequence: Option<u64>,
    source_commit: &str,
) -> String {
    let mut label = version
        .filter(|version| parse_stable_version(version).is_some())
        .map_or_else(|| "Latest".into(), |version| format!("{version}-latest"));
    if let Some(sequence) = sequence.filter(|sequence| *sequence > 0) {
        label.push_str(&format!(".{sequence}"));
    }
    if snapshot_updates::is_commit(source_commit) {
        label.push('.');
        label.push_str(&source_commit[..7]);
    }
    label
}

pub(super) fn latest_display_label(
    version: Option<&str>,
    sequence: Option<u64>,
    source_commit: &str,
    issued_at: Option<u64>,
) -> String {
    let Some(date) = issued_at.filter(|&stamp| stamp > 0)
        .and_then(|stamp| i64::try_from(stamp).ok())
        .and_then(|stamp| time::OffsetDateTime::from_unix_timestamp(stamp).ok())
    else {
        return latest_label(version, sequence, source_commit);
    };
    let label = latest_label(version, None, "");
    format!(
        "{label}.{:04}{:02}{:02}.{:02}{:02}{:02}",
        date.year(), u8::from(date.month()), date.day(), date.hour(), date.minute(), date.second()
    )
}

pub(super) fn build_date_label(issued_at: u64) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    if issued_at == 0 {
        return None;
    }
    let date = time::OffsetDateTime::from_unix_timestamp(i64::try_from(issued_at).ok()?).ok()?;
    let hour = date.hour();
    let year = if date.year() == time::OffsetDateTime::now_utc().year() {
        String::new()
    } else {
        format!(", {}", date.year())
    };
    let clock_hour = (hour + 11) % 12 + 1;
    let meridiem = if hour < 12 { "AM" } else { "PM" };
    Some(format!(
        "{} {}{year}, {clock_hour}:{:02} {meridiem} UTC",
        MONTHS[usize::from(u8::from(date.month())) - 1],
        date.day(),
        date.minute()
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryPage {
    schema_version: u8,
    kind: String,
    target: String,
    head_sequence: u64,
    head_commit: String,
    page: u32,
    next_sha256: Option<String>,
    entries: Vec<HistoryEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryEntry {
    sequence: u64,
    source_commit: String,
    issued_at: u64,
    notes: Vec<String>,
    shortened: bool,
}

fn verify_page(
    bytes: &[u8],
    key: &VerifyingKey,
    snapshot: &Snapshot,
    platform: &str,
    page: u32,
    digest: Option<&str>,
) -> Option<HistoryPage> {
    if bytes.len() as u64 > MAX_METADATA_BYTES
        || digest.is_some_and(|hash| super::self_update::hex_lower(&Sha256::digest(bytes)) != hash)
    {
        return None;
    }
    let envelope: Envelope = serde_json::from_slice(bytes).ok()?;
    let payload = STANDARD.decode(envelope.payload).ok()?;
    let signature = Signature::from_slice(&STANDARD.decode(envelope.signature).ok()?).ok()?;
    key.verify_strict(&payload, &signature).ok()?;
    let parsed: HistoryPage = serde_json::from_slice(&payload).ok()?;
    (parsed.schema_version == 1
        && parsed.kind == "snapshot-history"
        && parsed.target == platform
        && parsed.head_sequence == snapshot.sequence
        && parsed.head_commit == snapshot.source_commit
        && parsed.page == page
        && (1..=PAGE_LENGTH).contains(&parsed.entries.len())
        && parsed
            .next_sha256
            .as_deref()
            .is_none_or(super::self_update::is_sha256_hex))
    .then_some(parsed)
}

fn history_sections(
    snapshot: &Snapshot,
    installed: &InstalledBuild,
    target: &str,
    key: &VerifyingKey,
    cursor: Option<HistoryCursor>,
    mut read: impl FnMut(u32) -> Option<Vec<u8>>,
) -> UpdateHistory {
    let mut result = UpdateHistory::default();
    let first = cursor.as_ref().map_or(1, |cursor| cursor.next_page);
    let mut previous = cursor.as_ref().map(|cursor| cursor.last_sequence);
    let mut digest = cursor.map(|cursor| cursor.next_sha256);
    for number in first..first.saturating_add(MAX_PAGES) {
        let Some(page) = read(number).and_then(|bytes| {
            verify_page(&bytes, key, snapshot, target, number, digest.as_deref())
        }) else {
            result.notice = Some(if number == 1 { "Verified Latest notes aren’t available for this build." }
                else { "Some earlier Latest notes could not be verified. The history shown is incomplete." }.into());
            if let (Some(last_sequence), Some(next_sha256)) = (previous, digest) {
                result.continuation = Some(HistoryCursor {
                    next_page: number,
                    next_sha256,
                    last_sequence,
                });
            }
            return result;
        };
        for entry in page.entries {
            if !snapshot_updates::is_commit(&entry.source_commit)
                || entry.issued_at == 0
                || entry.issued_at > snapshot.issued_at
                || previous.is_some_and(|last| entry.sequence >= last)
                || (previous.is_none()
                    && (entry.sequence != snapshot.sequence
                        || entry.source_commit != snapshot.source_commit))
                || (installed.sequence == Some(entry.sequence)
                    && installed.source_commit != entry.source_commit)
            {
                result.notice = Some(
                    "The verified Latest history does not match the installed or offered build."
                        .into(),
                );
                return result;
            }
            previous = Some(entry.sequence);
            if installed.source_commit == entry.source_commit {
                return result;
            }
            if installed.sequence.is_some_and(|at| entry.sequence < at) {
                result.notice = Some(
                    "The verified notes do not match your exact installed build. Some changes shown may already be installed."
                        .into(),
                );
                return result;
            }
            let raw = entry
                .notes
                .iter()
                .map(|text| format!("- {text}"))
                .collect::<Vec<_>>()
                .join("\n");
            result.sections.push(NoteSection {
                title: latest_display_label(
                    (entry.sequence == snapshot.sequence).then_some(snapshot.version.as_str()),
                    Some(entry.sequence),
                    &entry.source_commit,
                    Some(entry.issued_at),
                ),
                date_label: build_date_label(entry.issued_at),
                notes: sanitize_release_notes(Some(&raw), None),
                shortened: entry.shortened,
                full_notes_url: (!raw.is_empty()
                    && matches!(target, "darwin-arm64" | "linux-x64"))
                .then(|| format!(
                    "https://github.com/hapwi/tot-releases/releases/tag/snapshot-{}-{}-{target}",
                    entry.sequence, entry.source_commit
                )),
            });
        }
        let Some(next) = page.next_sha256 else {
            result.notice =
                Some("Verified Latest notes do not go back to this installed build.".into());
            return result;
        };
        digest = Some(next);
    }
    if let (Some(last_sequence), Some(next_sha256)) = (previous, digest) {
        result.continuation = Some(HistoryCursor {
            next_page: first.saturating_add(MAX_PAGES),
            next_sha256,
            last_sequence,
        });
        result.notice = Some("Earlier Latest notes are available on the next page.".into());
    }
    result
}

pub(super) fn fetch_latest_history(
    snapshot: &Snapshot,
    platform: TargetPlatform,
    cursor: Option<HistoryCursor>,
) -> UpdateHistory {
    let fetch = || {
        let target = platform.target_slug()?;
        let key = snapshot_updates::verifier().ok()?;
        let http = direct_cdn_client().ok()?;
        let start = Instant::now();
        Some(history_sections(
            snapshot,
            &snapshot_updates::installed_build(),
            target,
            &key,
            cursor,
            |page| {
                let remaining = MAX_TIME
                    .checked_sub(start.elapsed())?
                    .min(Duration::from_secs(5));
                let url = snapshot
                    .download_url(&http, &format!("history-{target}-{page}.json"), remaining)
                    .ok()?;
                let response = http
                    .get(url)
                    .timeout(MAX_TIME.checked_sub(start.elapsed())?.min(remaining))
                    .send()
                    .ok()?
                    .error_for_status()
                    .ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let mut bytes = Vec::new();
                response
                    .take(MAX_METADATA_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .ok()?;
                Some(bytes)
            },
        ))
    };
    fetch().unwrap_or_else(|| UpdateHistory {
        sections: vec![],
        notice: Some("Verified Latest notes aren’t available for this build.".into()),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::{Value, json};

    #[test]
    fn finished_update_notes_stop_at_the_installed_version_when_a_newer_one_exists() {
        let check: DesktopReleaseCheck = serde_json::from_value(json!({
            "available": true, "version": "2.9.1", "notes": "- Newest",
            "releases": [
                {"version":"2.9.1", "notes":"- Newest"},
                {"version":"2.9.0", "notes":"- Installed now."},
                {"version":"2.8.1", "notes":"- Skipped over."}
            ]
        }))
        .unwrap();
        let narrowed = check_for_target(check.clone(), "2.9.0").unwrap();
        let history = stable_history(&narrowed, "2.8.0", false);
        assert_eq!(
            history.sections.iter().map(|section| section.title.as_str()).collect::<Vec<_>>(),
            ["v2.9.0", "v2.8.1"]
        );
        assert_eq!(history.sections[0].notes.as_ref().unwrap().items, ["Installed now."]);
        assert!(check_for_target(check, "3.0.0").is_none());
    }

    #[test]
    fn update_notes_stable_keeps_missed_versions_and_names_missing_and_shortened_notes() {
        let check: DesktopReleaseCheck = serde_json::from_value(json!({
            "available": true, "version": "1.11.4", "notes": "- Newest",
            "releases": [
                {"version":"1.11.2", "notes":"- A change from the middle."},
                {"version":"1.11.1", "notes":"- Already installed."},
                {"version":"1.11.4", "notes":"- Newest"},
                {"version":"1.11.3", "notes":null, "notesTruncated":true}
            ]
        }))
        .unwrap();
        let history = stable_history(&check, "1.11.1", false);
        assert_eq!(
            history
                .sections
                .iter()
                .map(|section| section.title.as_str())
                .collect::<Vec<_>>(),
            ["v1.11.4", "v1.11.3", "v1.11.2"]
        );
        assert_eq!(
            history.sections[2].notes.as_ref().unwrap().items,
            ["A change from the middle."]
        );
        assert_eq!(history.sections[1].notes, None);
        assert!(history.sections[1].shortened);
        assert!(history.notice.is_none());
        let switching = stable_history(&check, "1.11.5", true);
        assert_eq!(switching.sections.len(), 1);
        assert!(
            switching
                .notice
                .unwrap()
                .contains("not a history of the Latest builds")
        );
        let legacy = DesktopReleaseCheck {
            releases: None,
            ..check
        };
        assert!(
            stable_history(&legacy, "1.11.1", false)
                .notice
                .unwrap()
                .contains("did not provide the full")
        );
        assert!(
            sanitize_release_notes(Some(&format!("- {}", "a".repeat(1300))), None)
                .unwrap()
                .shortened
        );
    }

    #[test]
    fn update_notes_latest_verifies_pagination_and_discloses_missing_pages_or_history() {
        const DATE: u64 = 1796409000;
        assert_eq!(
            latest_label(Some("1.11.4"), Some(115), &"c".repeat(40)),
            "1.11.4-latest.115.ccccccc"
        );
        assert_eq!(latest_label(None, Some(115), ""), "Latest.115");
        assert_eq!(build_date_label(0), None);
        assert_eq!(
            latest_display_label(Some("1.11.4"), Some(115), &"c".repeat(40), Some(DATE)),
            "1.11.4-latest.20261204.183000"
        );
        assert_eq!(latest_display_label(None, Some(115), "", Some(0)), "Latest.115");
        assert_eq!(latest_display_label(None, Some(115), "", Some(u64::MAX)), "Latest.115");
        let date = build_date_label(DATE).unwrap();
        assert!(date.starts_with("Dec 4"));
        assert!(date.ends_with("6:30 PM UTC"));
        let snapshot: Snapshot = serde_json::from_value(json!({
            "schemaVersion":1, "channel":"snapshot", "sourceRepository":"hapwi/tot",
            "sourceBranch":"main", "sourceCommit":"c".repeat(40), "sequence":115, "target":"linux-x64",
            "version":"1.12.0", "issuedAt":DATE, "expiresAt":DATE+60, "assets":{
                "manifest":{"name":"fixture","size":1,"sha256":"a".repeat(64)},
                "archive":{"name":"fixture","size":1,"sha256":"b".repeat(64)} }
        })).unwrap();
        let installed = InstalledBuild {
            source_commit: "a".repeat(40),
            sequence: Some(113),
            ..Default::default()
        };
        let key = SigningKey::from_bytes(&[31; 32]);
        let signed = |value: Value| {
            let bytes = serde_json::to_vec(&value).unwrap();
            serde_json::to_vec(&json!({
                "payload": STANDARD.encode(&bytes),
                "signature": STANDARD.encode(key.sign(&bytes).to_bytes())
            }))
            .unwrap()
        };
        let page = |number, entries, next: Option<String>| {
            signed(json!({
                "schemaVersion":1, "kind":"snapshot-history", "target":"linux-x64",
                "headCommit": snapshot.source_commit, "headSequence": snapshot.sequence,
                "page":number, "nextSha256":next, "entries":entries
            }))
        };
        let entry = |sequence, commit: &str, at, notes| {
            json!({
                "sequence":sequence, "sourceCommit":commit.repeat(40), "issuedAt":at,
                "notes":notes, "shortened":false
            })
        };
        let last = page(
            2,
            json!([
                entry(114, "b", DATE - 100, vec!["Previous snapshot"]),
                entry(113, "a", DATE - 200, vec![])
            ]),
            None,
        );
        let first = page(
            1,
            json!([entry(115, "c", DATE, vec!["Current snapshot"])]),
            Some(super::super::self_update::hex_lower(&Sha256::digest(&last))),
        );
        let read = |number| match number {
            1 => Some(first.clone()),
            2 => Some(last.clone()),
            _ => None,
        };
        let correct = history_sections(
            &snapshot,
            &installed,
            "linux-x64",
            &key.verifying_key(),
            None,
            read,
        );
        assert_eq!(
            correct
                .sections
                .iter()
                .map(|section| section.notes.as_ref().unwrap().items[0].as_str())
                .collect::<Vec<_>>(),
            ["Current snapshot", "Previous snapshot"]
        );
        assert_eq!(correct.notice, None);
        assert_eq!(correct.sections[0].title, "1.12.0-latest.20261204.183000");
        assert_eq!(correct.sections[0].date_label, build_date_label(DATE));
        assert_eq!(correct.sections[1].title, "Latest.20261204.182820");
        let mut renewed = snapshot.clone();
        renewed.issued_at = DATE + 100;
        assert_eq!(
            history_sections(&renewed, &installed, "linux-x64", &key.verifying_key(), None, read),
            correct,
        );
        let damaged = history_sections(
            &snapshot,
            &installed,
            "linux-x64",
            &key.verifying_key(),
            None,
            |number| {
                if number == 1 {
                    Some(first.clone())
                } else {
                    Some(first.clone())
                }
            },
        );
        assert_eq!(damaged.sections.len(), 1);
        assert!(damaged.notice.unwrap().contains("incomplete"));
        let resumed = history_sections(
            &snapshot,
            &installed,
            "linux-x64",
            &key.verifying_key(),
            damaged.continuation,
            read,
        );
        assert_eq!(resumed.sections.len(), 1);
        assert_eq!(
            resumed.sections[0].notes.as_ref().unwrap().items,
            ["Previous snapshot"]
        );
        assert_eq!(resumed.notice, None);
        assert!(
            history_sections(
                &snapshot,
                &installed,
                "linux-x64",
                &key.verifying_key(),
                None,
                |_| None
            )
            .notice
            .unwrap()
            .contains("aren’t available")
        );
        let older = InstalledBuild {
            source_commit: "d".repeat(40),
            sequence: Some(95),
            ..Default::default()
        };
        assert!(
            history_sections(
                &snapshot,
                &older,
                "linux-x64",
                &key.verifying_key(),
                None,
                read
            )
            .notice
            .unwrap()
            .contains("do not go back")
        );
    }
}
