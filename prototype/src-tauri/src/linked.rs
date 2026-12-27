use crate::{
    engine::{self, Candidates},
    storage,
};
use std::path::{Component, Path, PathBuf};
use std::{fs, io::Write};

// The log is untrusted. Only local, ordinary absolute paths may reach the filesystem.
pub(crate) fn local(path: &Path) -> bool {
    let Some(text) = path.to_str() else {
        return false;
    };
    if !path.is_absolute()
        || text.encode_utf16().count() >= 260
        || text.chars().any(char::is_control)
        || path.components().any(|c| matches!(c, Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return false;
    }
    if text.split(['/', '\\']).skip(1).any(|part| {
        let stem = part
            .split('.')
            .next()
            .unwrap()
            .trim_end()
            .to_ascii_uppercase();
        part.is_empty()
            || part.ends_with([' ', '.'])
            || part.contains([':', '*', '?', '"', '<', '>', '|'])
            || matches!(
                stem.as_str(),
                "CON" | "AUX" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
            )
            || (stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.chars().count() == 4
                && stem.ends_with([
                    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³',
                ])
    }) {
        return false;
    }
    engine::local_drive(path)
}

pub struct Diagnostics {
    pub aliases: Vec<(PathBuf, PathBuf)>,
    id: String,
    root: PathBuf,
    script: PathBuf,
    bytes: Vec<u8>,
}
impl Diagnostics {
    pub fn new(id: String, root: PathBuf, script: PathBuf) -> Self {
        Self {
            id,
            root,
            script,
            aliases: vec![],
            bytes: Vec::new(),
        }
    }
    pub fn update(&mut self, delta: &[u8]) {
        // Only the bounded, prefix-checked bytes returned by Cursor are accepted.
        self.bytes.extend_from_slice(delta);
    }
    pub fn read(&self, id: &str, name: &str) -> Option<(PathBuf, String, Vec<u8>)> {
        if self.id != id || name.len() > 1024 {
            return None;
        }
        let path = Path::new(name);
        let alias = self.aliases.iter().find(|(_, original)| original == path);
        let under = |dir: &Path| dir.parent().is_some() && path.starts_with(dir);
        if !(alias.is_some()
            || path == self.script
            || under(&self.root)
            || self.script.parent().is_some_and(under))
            || !crate::session::script(path)
            || !local(path)
        {
            return None;
        }
        if !self.bytes.split(|b| *b == b'\n').any(|line| {
            serde_json::from_slice::<serde_json::Value>(line).is_ok_and(|v| {
                v["event"] == "diagnostic"
                    && v["path"].as_str().is_some_and(|logged| match alias {
                        Some((temp, _)) => Path::new(logged) == temp,
                        None => logged == name,
                    })
                    && v["line"].as_u64().is_some_and(|n| n > 0)
            })
        }) {
            return None;
        }
        let (stamp, _) = storage::folder_info(path).ok()?;
        let (version, bytes) = storage::read(path).ok()?;
        (stamp == version).then(|| (path.to_owned(), stamp, bytes))
    }
}

type Saved = (Option<PathBuf>, Vec<(PathBuf, Option<String>)>);
pub type List = (Option<usize>, Vec<(usize, String, Option<String>)>);

impl Candidates {
    pub fn restore(&mut self, file: &Path) -> List {
        if !self.loaded {
            self.loaded = true;
            if let Some((selected, entries)) = storage::read_limited(file, 65536)
                .ok()
                .and_then(|(_, b)| serde_json::from_slice::<Saved>(&b).ok())
            {
                let current = self.entries.clone();
                for (dir, player) in entries.into_iter().take(8) {
                    if !local(&dir) || dir.parent().is_none() {
                        continue;
                    }
                    let exe = dir.join("th_dnh.exe");
                    if !storage::plain(&exe) || !exe.is_file() {
                        continue;
                    }
                    let id = if let Some((id, _)) = current.iter().find(|(_, p)| *p == dir) {
                        *id
                    } else if self.entries.len() < 8 && !self.entries.iter().any(|(_, p)| *p == dir)
                    {
                        let id = self.next;
                        self.next += 1;
                        self.entries.push((id, dir.clone()));
                        id
                    } else {
                        continue;
                    };
                    if let Some(name) = player {
                        // Only compared against the names from a fresh scan, never opened directly.
                        self.players.insert(id, name);
                    }
                    if selected.as_ref() == Some(&dir) {
                        self.selected = Some(id);
                    }
                }
            }
        }
        (
            self.selected,
            self.entries
                .iter()
                .filter_map(|(id, path)| {
                    Some((*id, path.to_str()?.into(), self.players.get(id).cloned()))
                })
                .collect(),
        )
    }

    pub fn remember(
        &mut self,
        file: &Path,
        id: Option<usize>,
        player: Option<&Path>,
        remove: bool,
    ) -> Option<()> {
        let mut next = self.clone();
        next.save_selection(file, id, player, remove)?;
        *self = next;
        Some(())
    }
    fn save_selection(
        &mut self,
        file: &Path,
        id: Option<usize>,
        player: Option<&Path>,
        remove: bool,
    ) -> Option<()> {
        if let Some(key) = id {
            let dir = self.resolve(key)?;
            if remove {
                self.entries.retain(|(k, _)| *k != key);
                self.players.remove(&key);
            } else {
                let name = match player {
                    Some(p) => p
                        .strip_prefix(dir.join("script").join("player"))
                        .ok()?
                        .to_str()?,
                    None => "",
                };
                self.players.insert(key, name.to_owned());
                self.register(&dir);
            }
        }
        self.selected = id.filter(|_| !remove);
        let data: Saved = (
            self.selected.and_then(|key| self.resolve(key)),
            self.entries
                .iter()
                .map(|(id, path)| (path.clone(), self.players.get(id).cloned()))
                .collect(),
        );
        let bytes = serde_json::to_vec(&data).ok()?;
        if bytes.len() > 65536 {
            return None;
        }
        let dir = file.parent()?;
        fs::create_dir_all(dir).ok()?;
        if !storage::plain(dir) {
            return None;
        }
        let tmp = dir.join(format!(
            "run-folders-{}-{}.tmp",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_nanos()
        ));
        let mut out = fs::File::create_new(&tmp).ok()?;
        let result = out.write_all(&bytes).and_then(|_| out.sync_all());
        drop(out);
        if result.and_then(|_| fs::rename(&tmp, file)).is_err() {
            let _ = fs::remove_file(tmp);
            return None;
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::fixture;
    #[test]
    fn diagnostic_scope_and_registered_log() {
        let dir = fixture("diagnostics", "dummy");
        let engine = dir.0.join("engine");
        let source = dir.0.join("source");
        fs::create_dir(&engine).unwrap();
        fs::create_dir(&source).unwrap();
        let child = source.join("子.txt");
        let other = engine.join("other.dnh");
        let outside = dir.0.join("outside.dat");
        let wrong = engine.join("other.exe");
        let large = engine.join("large.txt");
        for p in [&child, &other, &outside, &wrong] {
            fs::write(p, b"hello").unwrap();
        }
        fs::write(&large, vec![0; storage::LIMIT + 1]).unwrap();
        let mut log = Diagnostics::new("id".into(), engine.clone(), source.join("parent.txt"));
        let record = |path: &Path| {
            format!(
                "{}\n",
                serde_json::json!({"event":"diagnostic","path":path,"line":1})
            )
        };
        log.update(b"{\"event\":\"start\"}\n");
        assert!(log.read("id", child.to_str().unwrap()).is_none());
        for p in [
            &child,
            &other,
            &outside,
            &wrong,
            &large,
            &source.join("..").join("outside.dat"),
        ] {
            let line = record(p);
            log.update(&line.as_bytes()[..3]);
            log.update(&line.as_bytes()[3..]);
            let path = p.to_str().unwrap();
            assert!(log.read("old", path).is_none());
            if p == &child || p == &other {
                assert_eq!(log.read("id", path).unwrap().2, b"hello");
            } else {
                assert!(log.read("id", path).is_none());
            }
        }
        fs::remove_file(&child).unwrap();
        fs::hard_link(&outside, &child).unwrap();
        assert!(log.read("id", child.to_str().unwrap()).is_none());
        #[cfg(unix)]
        {
            fs::remove_file(&child).unwrap();
            std::os::unix::fs::symlink(&outside, &child).unwrap();
            assert!(log.read("id", child.to_str().unwrap()).is_none());
        }
    }

    #[test]
    fn history_round_trip_and_removal() {
        let a = fixture("history-a", "dummy");
        let b = fixture("history-b", "dummy");
        let file = a.0.join("run-folders.json");
        let mut list = Candidates::default();
        list.restore(&file);
        let one = list.register(&a.0);
        let two = list.register(&b.0);
        let player = a.0.join("script").join("player").join("自機.txt");
        assert!(list
            .remember(&file, Some(two), Some(&player), false)
            .is_none());
        list.remember(&file, Some(one), Some(&player), false)
            .unwrap();
        list.remember(&file, Some(two), None, false).unwrap();
        let mut restored = Candidates::default();
        let (selected, items) = restored.restore(&file);
        assert_eq!(selected, Some(items[0].0));
        assert_eq!(items[0].2.as_deref(), Some(""));
        assert_eq!(items[1].2.as_deref(), Some("自機.txt"));
        let blocked = file.join("invalid.json");
        assert!(restored.remember(&blocked, selected, None, true).is_none());
        assert_eq!(restored.resolve(selected.unwrap()), Some(b.0.clone()));
        restored.remember(&file, selected, None, true).unwrap();
        let (selected, items) = Candidates::default().restore(&file);
        assert_eq!(selected, None);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].1, a.0.to_str().unwrap());
        fs::remove_file(a.0.join("th_dnh.exe")).unwrap();
        assert!(Candidates::default().restore(&file).1.is_empty());
        fs::write(&file, b"invalid").unwrap();
        assert!(Candidates::default().restore(&file).1.is_empty());
    }
    #[test]
    fn reject_special_names() {
        let dir = fixture("special", "dummy");
        for name in [
            "NUL.txt",
            "com1.dat",
            "foo:stream.txt",
            "dir./bad.txt",
            "../outside.txt",
            "LPT².txt",
        ] {
            assert!(!local(&dir.0.join(name)));
        }
    }
}
