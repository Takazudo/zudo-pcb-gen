//! Unix proof. Only the native picker supplies a directory, never IPC.
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rustix::fs::{openat, Mode, OFlags};
use std::{
    fs::{self, File},
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};

const RESOURCE: &str = "drawing.json";
const LIMIT: u64 = 1024 * 1024;

fn relevant(event: &Event, root: &Path) -> bool {
    event.need_rescan()
        || (!matches!(event.kind, EventKind::Access(_))
            && (event.paths.is_empty()
                || event
                    .paths
                    .iter()
                    .any(|p| p == root || p == &root.join(RESOURCE))))
}

pub struct Project {
    directory: File,
    root: PathBuf,
    _watch: RecommendedWatcher,
    changes: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
}

impl Project {
    pub fn open(path: &Path, invalidate: impl Fn() + Send + 'static) -> Result<Self, &'static str> {
        let root = path.canonicalize().map_err(|_| "Cannot open folder")?;
        if root != path {
            return Err("Choose a real folder, not a link");
        }
        let directory = File::open(&root).map_err(|_| "Cannot open folder")?;
        let changes = Arc::new(AtomicU64::new(0));
        let revision = changes.clone();
        let failed = Arc::new(AtomicBool::new(false));
        let stopped = failed.clone();
        let watched = root.clone();
        let mut watch = notify::recommended_watcher(move |result: notify::Result<Event>| {
            if result
                .as_ref()
                .is_ok_and(|event| !relevant(event, &watched))
            {
                return;
            }
            if result.is_err() {
                stopped.store(true, Ordering::SeqCst);
            }
            revision.fetch_add(1, Ordering::SeqCst);
            invalidate();
        })
        .map_err(|_| "Cannot start watch")?;
        watch
            .watch(&root, RecursiveMode::NonRecursive)
            .map_err(|_| "Cannot watch folder")?;
        let project = Self {
            directory,
            root,
            _watch: watch,
            changes,
            failed,
        };
        project.check_root()?;
        Ok(project)
    }

    fn check_root(&self) -> Result<(), &'static str> {
        if self.failed.load(Ordering::SeqCst) {
            return Err("Watch failed · reopen project");
        }
        let same = || -> io::Result<bool> {
            let original = self.directory.metadata()?;
            let current = fs::symlink_metadata(&self.root)?;
            Ok(current.is_dir()
                && current.dev() == original.dev()
                && current.ino() == original.ino())
        };
        if same().unwrap_or(false) {
            Ok(())
        } else {
            Err("Folder moved · reopen project")
        }
    }

    pub fn generation(&self) -> u64 {
        self.changes.load(Ordering::SeqCst)
    }

    pub fn read(&self) -> Result<(u64, String), &'static str> {
        let generation = self.generation();
        self.check_root()?;
        // Pin the chosen parent across renames. A single fixed leaf means
        // there is no intermediate component to redirect through a symlink.
        let stat = || {
            rustix::fs::statat(
                &self.directory,
                RESOURCE,
                rustix::fs::AtFlags::SYMLINK_NOFOLLOW,
            )
            .map_err(|_| "Cannot inspect drawing.json")
        };
        let before = stat()?;
        if rustix::fs::FileType::from_raw_mode(before.st_mode) != rustix::fs::FileType::RegularFile
            || before.st_nlink != 1
        {
            return Err("Expected one regular drawing.json");
        }
        let fd = openat(
            &self.directory,
            RESOURCE,
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::NOCTTY,
            Mode::empty(),
        )
        .map_err(|_| "Cannot open drawing.json")?;
        let file = File::from(fd);
        let metadata = file.metadata().map_err(|_| "Cannot inspect drawing.json")?;
        if !metadata.is_file() || metadata.nlink() != 1 {
            return Err("Expected one regular drawing.json");
        }
        if metadata.len() > LIMIT {
            return Err("Snapshot exceeds 1 MiB");
        }
        let mut text = String::new();
        (&file)
            .take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|_| "Cannot read UTF-8 drawing.json")?;
        self.check_root()?;
        let after = stat()?;
        let final_metadata = file.metadata().map_err(|_| "Cannot inspect drawing.json")?;
        if text.len() as u64 != metadata.len()
            || generation != self.generation()
            || before.st_ino as u64 != metadata.ino()
            || after.st_ino as u64 != metadata.ino()
            || after.st_nlink != 1
            || final_metadata.len() != metadata.len()
            || (metadata.ctime(), metadata.ctime_nsec())
                != (final_metadata.ctime(), final_metadata.ctime_nsec())
        {
            return Err("Drawing changed while reading");
        }
        Ok((generation, text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{ModifyKind, RenameMode};
    use std::{os::unix::fs::symlink, sync::mpsc, time::Duration};

    #[test]
    fn both_rename_directions_and_no_sibling_noise() {
        let root = Path::new("/example");
        let file = root.join(RESOURCE);
        let other = root.join("unrelated");
        let pair = |a: &Path, b: &Path| {
            Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
                .add_path(a.into())
                .add_path(b.into())
        };
        assert!(relevant(&pair(&file, &other), root));
        assert!(relevant(&pair(&other, &file), root));
        assert!(!relevant(&pair(&other, &other.join(RESOURCE)), root));
    }

    #[test]
    fn real_atomic_replacements_partial_save_and_recovery() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let file = root.join(RESOURCE);
        let stage = root.join("staging");
        let (tx, rx) = mpsc::channel();
        let project = Project::open(&root, move || {
            let _ = tx.send(());
        })
        .unwrap();
        assert!(project.read().is_err());

        // FSEvents can deliver creation/metadata events for the temporary
        // root after registration. Require a full quiet interval before the
        // sibling write, and fail if the watcher disconnects or never settles.
        let quiet = Duration::from_millis(500);
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let baseline = loop {
            assert!(
                std::time::Instant::now() < deadline,
                "watcher did not settle"
            );
            let generation = project.generation();
            match rx.recv_timeout(quiet) {
                Ok(()) => continue,
                Err(mpsc::RecvTimeoutError::Timeout) if generation == project.generation() => {
                    break generation;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => panic!("watcher disconnected"),
            }
        };
        fs::write(&stage, b"first").unwrap();
        assert_eq!(rx.recv_timeout(quiet), Err(mpsc::RecvTimeoutError::Timeout));
        assert_eq!(project.generation(), baseline);
        let update = |action: &dyn Fn(), expected: &str| {
            // Drain trailing events before requiring a fresh invalidation.
            while rx.recv_timeout(Duration::from_millis(150)).is_ok() {}
            let before = project.generation();
            action();
            rx.recv_timeout(Duration::from_secs(5)).unwrap();
            while rx.recv_timeout(Duration::from_millis(150)).is_ok() {}
            let (generation, text) = project.read().unwrap();
            assert!(generation > before);
            assert_eq!(text, expected);
            assert_eq!(fs::read(&file).unwrap(), expected.as_bytes());
        };
        update(&|| fs::rename(&stage, &file).unwrap(), "first");
        for text in ["second", "third"] {
            fs::write(&stage, text).unwrap();
            update(&|| fs::rename(&stage, &file).unwrap(), text);
        }
        update(&|| fs::write(&file, "{").unwrap(), "{");
        update(
            &|| fs::write(&file, "\u{feff}{}\r\n").unwrap(),
            "\u{feff}{}\r\n",
        );
        fs::remove_file(&file).unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(project.read().is_err());
        update(&|| fs::write(&file, "{}").unwrap(), "{}");
    }

    #[test]
    fn rejects_redirects_oversize_utf8_and_replaced_parent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let chosen = root.join("chosen");
        fs::create_dir(&chosen).unwrap();
        let file = chosen.join(RESOURCE);
        let extra = root.join("outside");
        fs::write(&extra, "outside").unwrap();
        let project = Project::open(&chosen, || {}).unwrap();
        for link in [symlink::<&PathBuf, &PathBuf>, fs::hard_link] {
            link(&extra, &file).unwrap();
            assert!(project.read().is_err());
            fs::remove_file(&file).unwrap();
        }
        fs::write(&file, [0xff]).unwrap();
        assert!(project.read().is_err());
        fs::write(&file, vec![0; LIMIT as usize + 1]).unwrap();
        assert!(project.read().is_err());
        fs::rename(&chosen, root.join("moved")).unwrap();
        fs::create_dir(&chosen).unwrap();
        fs::write(&file, "replacement").unwrap();
        assert!(project.read().is_err());
    }
}
