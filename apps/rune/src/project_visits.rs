//! Device-side fallback for project order. Stores only project ids and timestamps, never host
//! secrets, repository paths, or transcripts. The scope is the verified Tot instance id.

use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_PROJECTS: usize = 2000;

pub struct ProjectVisits {
    path: PathBuf,
}

impl ProjectVisits {
    pub fn for_host(identity: &str) -> Option<Self> {
        if let Some(root) = crate::development_directory() {
            return Some(Self::in_root(&root.join("project-visits"), identity));
        }
        let home = PathBuf::from(std::env::var_os("HOME")?);
        let root = if cfg!(any(target_os = "macos", target_os = "ios")) {
            home.join("Library/Application Support/tot-rune")
        } else {
            std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(".config"))
                .join("tot-rune")
        };
        Some(Self::in_root(&root.join("project-visits"), identity))
    }

    fn in_root(root: &Path, identity: &str) -> Self {
        let digest: String = Sha256::digest(identity.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Self {
            path: root.join(format!("{digest}.json")),
        }
    }

    pub fn read(&self) -> HashMap<String, u64> {
        let Ok(file) = File::open(&self.path) else {
            return HashMap::new();
        };
        let mut data = Vec::new();
        if file.take(MAX_BYTES + 1).read_to_end(&mut data).is_err()
            || data.len() > MAX_BYTES as usize
        {
            return HashMap::new();
        }
        serde_json::from_slice(&data).unwrap_or_default()
    }

    /// Merge under a per-host file lock so two windows cannot replace each other's visits.
    /// The final rename gives readers a complete previous or current file.
    pub fn save(&self, stamps: &HashMap<String, u64>) -> io::Result<()> {
        if stamps.is_empty() {
            return Ok(());
        }
        let parent = self.path.parent().expect("visit directory");
        let mut folder = fs::DirBuilder::new();
        folder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            folder.mode(0o700);
        }
        folder.create(parent)?;
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lock = options.open(self.path.with_extension("lock"))?;
        lock.lock()?;
        let mut previous = self.read();
        if !merge(
            &mut previous,
            stamps.iter().map(|(id, &time)| (id.as_str(), time)),
        ) {
            return Ok(());
        }
        if previous.len() > MAX_PROJECTS {
            let mut ranked: Vec<_> = previous.into_iter().collect();
            ranked.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            previous = ranked.into_iter().take(MAX_PROJECTS).collect();
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&temp)?;
            serde_json::to_writer(&mut file, &previous)?;
            file.flush()?;
            fs::rename(&temp, &self.path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    }
}

pub fn merge<'a>(
    stamps: &mut HashMap<String, u64>,
    incoming: impl IntoIterator<Item = (&'a str, u64)>,
) -> bool {
    let mut changed = false;
    for (id, at) in incoming {
        if id.is_empty()
            || id.len() > 200
            || at == 0
            || stamps.get(id).is_some_and(|&old| old >= at)
        {
            continue;
        }
        stamps.insert(id.to_owned(), at);
        changed = true;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_recency_keeps_visits_per_host_across_restarts_and_windows() {
        let root =
            std::env::temp_dir().join(format!("tot-project-visits-{}", uuid::Uuid::new_v4()));
        let first = ProjectVisits::in_root(&root, "verified-tot-host-one");
        let other = ProjectVisits::in_root(&root, "verified-tot-host-two");
        let writer_one = first.path.clone();
        let writer_two = first.path.clone();
        let (one, two) = std::thread::scope(|scope| {
            let one = scope.spawn(move || {
                ProjectVisits { path: writer_one }.save(&HashMap::from([
                    ("visited-a".into(), 12),
                    ("visited-b".into(), 14),
                ]))
            });
            let two = scope.spawn(move || {
                ProjectVisits { path: writer_two }.save(&HashMap::from([
                    ("visited-a".into(), 11),
                    ("visited-c".into(), 10),
                ]))
            });
            (one.join().unwrap(), two.join().unwrap())
        });
        one.unwrap();
        two.unwrap();
        let reopened = ProjectVisits::in_root(&root, "verified-tot-host-one");
        assert_eq!(
            reopened.read(),
            HashMap::from([
                ("visited-a".into(), 12),
                ("visited-b".into(), 14),
                ("visited-c".into(), 10),
            ])
        );
        assert!(other.read().is_empty());
        other
            .save(&HashMap::from([("visited-b".into(), 100)]))
            .unwrap();
        assert_eq!(reopened.read().get("visited-b"), Some(&14));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn project_recency_orders_old_catalog_after_work_area_visits_and_host_failures() {
        use crate::{Page, host::Catalog, tests::state};
        use serde_json::json;

        let root =
            std::env::temp_dir().join(format!("tot-project-visits-ui-{}", uuid::Uuid::new_v4()));
        let fixture = || {
            serde_json::from_value::<Catalog>(json!({
                "projectBots":[
                    {"id":"zeta","projectId":"proj-zeta","name":"Zeta"},
                    {"id":"alpha","projectId":"proj-alpha","name":"Alpha","pinned":true},
                    {"id":"beta","projectId":"proj-beta","name":"Beta"},
                    {"id":"worker","projectId":"proj-worker","name":"Worker",
                       "workers":[{"threadId":"run","title":"Work","status":"completed",
                           "timing":{"startMs":5,"endMs":50}}]}
                ]
            }))
            .unwrap()
        };
        let mut first = state("http://127.0.0.1:9/", false);
        first.can_chat = false;
        first.catalog = fixture();
        first.visit_storage = Some(ProjectVisits::in_root(&root, "host-one"));
        first.order_visited_projects();
        let ids = |state: &crate::State| {
            state
                .catalog
                .project_bots
                .iter()
                .map(|channel| channel.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(&first), ["alpha", "worker", "beta", "zeta"]);
        first.open(Page::Project("beta".into()));
        // A second visit in the next clock tick sorts independently of input catalog order.
        let earliest = first.visits["beta"];
        while std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
            <= earliest
        {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        first.work_area_state.open_project("proj-zeta", "Zeta");
        for visit in first.work_area_state.take_project_visits() {
            assert!(first.visit_work_area_project(&visit));
        }
        assert_eq!(ids(&first), ["alpha", "zeta", "beta", "worker"]);
        first.refreshed(Err("The old host temporarily stopped responding".into()));
        assert_eq!(ids(&first), ["alpha", "zeta", "beta", "worker"]);
        drop(first);

        let mut restored = state("http://127.0.0.1:9/", false);
        restored.catalog = fixture();
        restored.visits = ProjectVisits::in_root(&root, "host-one").read();
        restored.order_visited_projects();
        assert_eq!(ids(&restored), ["alpha", "zeta", "beta", "worker"]);
        assert!(ProjectVisits::in_root(&root, "host-two").read().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
