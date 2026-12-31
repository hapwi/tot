//! Reconstruct a new asset from an installed AppImage or the last verified
//! archive. Block hashes are hints only. The entire asset must match SHA-256.
use super::*;
use std::{
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
};

pub(super) type Blocks = Vec<(usize, String)>;

pub(super) fn parse(text: &str) -> Option<Blocks> {
    let manifest: serde_json::Value = serde_json::from_str(text).ok()?;
    serde_json::from_str(manifest.get("updateBlocks")?.as_str()?).ok()
}

// Same rolling boundaries as scripts/update-blocks.ts. Only the candidate
// references are retained in memory, never a whole installer.
fn index(
    source: &mut File,
    progress: &DownloadProgressTracker,
) -> Option<HashMap<String, (u64, usize)>> {
    let len = source.metadata().ok()?.len();
    if len > MAX_ARCHIVE_BYTES {
        return None;
    }
    let mut index = HashMap::new();
    let mut pos = 0;
    let mut buf = vec![0u8; 1024 * 1024];
    let mut reader = BufReader::with_capacity(128 * 1024, source);
    while pos < len {
        progress.check_cancelled().ok()?;
        let cap = buf.len().min((len - pos) as usize);
        let mut end = cap.min(128 * 1024);
        reader.read_exact(&mut buf[..end]).ok()?;
        let mut gear = 0u32;
        while end < cap {
            let bytes = reader.fill_buf().ok()?;
            if bytes.is_empty() {
                return None;
            }
            let mut used = 0;
            for &byte in bytes.iter().take(cap - end) {
                gear = (gear << 1).wrapping_add((byte as u32 + 1).wrapping_mul(0x9e3779b1));
                used += 1;
                if gear & 0x3ffff == 1 {
                    break;
                }
            }
            buf[end..end + used].copy_from_slice(&bytes[..used]);
            end += used;
            reader.consume(used);
            if gear & 0x3ffff == 1 {
                break;
            }
        }
        index.insert(hex_lower(&Sha256::digest(&buf[..end])[..16]), (pos, end));
        pos += end as u64;
    }
    Some(index)
}

pub(super) struct Seed<'a> {
    pub path: &'a Path,
    pub map: &'a Blocks,
    pub digest: &'a str,
}

// Keep the request budget even for scattered changes. Download across the
// cheapest gaps first instead of discarding every reusable block at gap 21.
fn limit_ranges(runs: &mut Vec<(Option<u64>, u64)>) {
    const MAX_REQUESTS: usize = 20;
    let remote: Vec<_> = runs.iter().enumerate()
        .filter_map(|(i, (pos, _))| pos.is_none().then_some(i)).collect();
    if remote.len() <= MAX_REQUESTS { return; }
    let mut gaps: Vec<_> = remote.windows(2).map(|pair| {
        let gap = pair[0] + 1..pair[1];
        (runs[gap.clone()].iter().map(|(_, len)| len).sum::<u64>(), gap)
    }).collect();
    gaps.sort_unstable_by_key(|(len, _)| *len);
    for (_, gap) in gaps.into_iter().take(remote.len() - MAX_REQUESTS) {
        for (pos, _) in &mut runs[gap] { *pos = None; }
    }
    runs.dedup_by(|next, prev| {
        if next.0.is_some() || prev.0.is_some() { return false; }
        prev.1 += next.1;
        true
    });
}

pub(super) fn reconstruct(
    seed: &Seed<'_>,
    size: u64,
    dest: &Path,
    progress: &DownloadProgressTracker,
    notify: Option<&dyn Fn(u64, u64)>,
    mut fetch: impl FnMut(u64, u64) -> Option<Box<dyn Read>>,
) -> Option<()> {
    if seed.map.is_empty()
        || seed.map.len() > 1000
        || seed
            .map
            .iter()
            .any(|(len, hash)| *len == 0 || *len > 1024 * 1024 || hash.len() != 32)
        || seed.map.iter().map(|(n, _)| *n as u64).sum::<u64>() != size
        || !fs::symlink_metadata(seed.path).ok()?.is_file()
    {
        return None;
    }
    let mut source = File::open(seed.path).ok()?;
    let index = index(&mut source, progress)?;
    let mut runs: Vec<(Option<u64>, u64)> = vec![];
    for (len, key) in seed.map {
        let offset = index
            .get(key)
            .filter(|(_, n)| n == len)
            .map(|(pos, _)| *pos);
        if let Some((start, total)) = runs.last_mut()
            && start.map(|p| p + *total) == offset
        {
            *total += *len as u64;
        } else {
            runs.push((offset, *len as u64));
        }
    }
    limit_ranges(&mut runs);
    let saved: u64 = runs.iter().filter(|(pos, _)| pos.is_some()).map(|(_, len)| len).sum();
    if saved < size.div_ceil(5) {
        return None;
    }
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut output = opts.open(dest).ok()?;
    let mut sha = Sha256::new();
    let mut pos = 0;
    let mut buf = [0u8; 65536];
    for (offset, len) in runs {
        progress.check_cancelled().ok()?;
        let mut remote;
        let input: &mut dyn Read = if let Some(p) = offset {
            source.seek(SeekFrom::Start(p)).ok()?;
            &mut source
        } else {
            remote = fetch(pos, pos + len - 1)?;
            &mut remote
        };
        let mut left = len;
        while left > 0 {
            progress.check_cancelled().ok()?;
            let n = buf.len().min(left as usize);
            input.read_exact(&mut buf[..n]).ok()?;
            output.write_all(&buf[..n]).ok()?;
            sha.update(&buf[..n]);
            pos += n as u64;
            left -= n as u64;
            if let Some(cb) = notify {
                cb(pos, size);
            }
        }
    }
    output.flush().ok()?;
    (hex_lower(&sha.finalize()) == seed.digest).then_some(())
}

#[test]
fn scattered_changes_keep_the_largest_local_blocks() {
    let mut runs = vec![(Some(500), 4), (None, 1)];
    for n in 1..=22 {
        runs.extend([(Some(0), n), (Some(80), 1), (None, 1)]);
    }
    runs.push((Some(700), 2));
    let size = runs.iter().map(|r| r.1).sum::<u64>();
    limit_ranges(&mut runs);
    assert_eq!(runs.iter().map(|r| r.1).sum::<u64>(), size);
    assert_eq!(runs.iter().filter(|r| r.0.is_none()).count(), 20);
    assert_eq!(&runs[..3], &[(Some(500), 4), (None, 13), (Some(0), 4)]);
    assert_eq!(runs.last(), Some(&(Some(700), 2)));
}

#[test]
fn differential_update_recovers_moved_blocks_and_rejects_bad_ranges() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let path = dir.join("old");
    let output = dir.join("new");
    let old = vec![0u8; 1024 * 1024];
    fs::write(&path, &old).unwrap();
    let mut bytes = b"changed".to_vec();
    bytes.extend(&old);
    let hash = |data: &[u8]| hex_lower(&Sha256::digest(data));
    let digest = hash(&bytes);
    let map = vec![
        (7, hash(&bytes[..7])[..32].into()),
        (old.len(), hash(&old)[..32].into()),
    ];
    let seed = Seed {
        path: &path,
        map: &map,
        digest: &digest,
    };
    for good in [false, true] {
        let mut requests = vec![];
        let result = reconstruct(
            &seed,
            bytes.len() as u64,
            &output,
            &Default::default(),
            None,
            |a, b| {
                requests.push((a, b));
                Some(Box::new(std::io::Cursor::new(if good {
                    b"changed"
                } else {
                    b"invalid"
                })))
            },
        );
        assert_eq!(requests, vec![(0, 6)]);
        assert_eq!(result.is_some(), good);
        if good {
            assert_eq!(fs::read(&output).unwrap(), bytes);
        }
        fs::remove_file(&output).unwrap();
    }
    fs::remove_dir_all(dir).unwrap();
}
