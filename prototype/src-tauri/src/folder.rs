use crate::storage;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub struct Entry {
    pub path: PathBuf,
    pub relative: String,
    pub stamp: String,
    pub size: u64,
}

pub struct Listing {
    pub entries: Vec<Entry>,
    pub skipped: usize,
}

pub fn limit(path: &Path) -> Option<usize> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "txt" | "dat" | "dnh" => Some(storage::LIMIT),
        "png" | "jpg" | "jpeg" => Some(16 * 1024 * 1024),
        "mp3" | "wav" | "ogg" => Some(32 * 1024 * 1024),
        _ => None,
    }
}

pub fn scan(root: &Path) -> Result<Listing, &'static str> {
    if !root.is_absolute() || root.file_name().is_none() || !storage::plain(root) || !root.is_dir()
    {
        return Err("ドライブ直下やリンクを避け、通常のフォルダを選んでください。");
    }
    let mut listing = Listing {
        entries: vec![],
        skipped: 0,
    };
    let mut pending = vec![(root.to_owned(), 0)];
    let mut scripts = 0;
    let mut visited = 0;
    let large = "フォルダが大きすぎます。対象を絞って選択してください。";
    while let Some((dir, depth)) = pending.pop() {
        if !storage::plain(&dir) {
            return Err("フォルダが変更されました。");
        }
        let items = fs::read_dir(&dir).map_err(|_| "フォルダを読み取れません。")?;
        for item in items {
            visited += 1;
            if visited > 30000 {
                return Err(large);
            }
            let path = item.map_err(|_| "項目を取得できません。")?.path();
            if !storage::plain(&path) {
                listing.skipped += 1;
                continue;
            }
            if path.is_dir() {
                if depth >= 48 {
                    return Err(large);
                }
                pending.push((path, depth + 1));
                continue;
            }
            let Some(max) = limit(&path) else { continue };
            let Some(relative) = path.strip_prefix(root).ok().and_then(Path::to_str) else {
                listing.skipped += 1;
                continue;
            };
            let Ok((stamp, size)) = storage::folder_info(&path) else {
                listing.skipped += 1;
                continue;
            };
            if size > max as u64 || relative.contains(':') {
                listing.skipped += 1;
                continue;
            }
            if max == storage::LIMIT {
                scripts += size;
            }
            if scripts > 64 * 1024 * 1024 || listing.entries.len() >= 4096 {
                return Err(large);
            }
            listing.entries.push(Entry {
                relative: relative.replace('\\', "/"),
                stamp,
                size,
                path,
            });
        }
    }
    Ok(listing)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_and_oversized_tree() {
        assert_eq!(limit(Path::new("test.EXE")), None);
        assert_eq!(limit(Path::new("test.Wav")), Some(32 * 1024 * 1024));
        assert_eq!(limit(Path::new("test.jpeg")), Some(16 * 1024 * 1024));
        let root = std::env::temp_dir().join(format!("ph3-size-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for n in 0..17 {
            fs::File::create(root.join(format!("{n}.txt")))
                .unwrap()
                .set_len(storage::LIMIT as u64)
                .unwrap();
        }
        assert!(scan(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn nested_names_sizes_and_links() {
        let root = std::env::temp_dir().join(format!("ph3-tree-{}", std::process::id()));
        let sub = root.join("子");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&sub).unwrap();
        for name in ["春.DNH", "子/春.DNH", "子/空.txt", "子/曲.ogg", "other.exe"] {
            fs::write(root.join(name), b"").unwrap();
        }
        fs::File::create(sub.join("large.dat"))
            .unwrap()
            .set_len(4194305)
            .unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&root, sub.join("cycle")).unwrap();
            std::os::unix::fs::symlink(root.join("春.DNH"), sub.join("alias.txt")).unwrap();
            assert!(scan(&sub.join("cycle")).is_err());
        }
        fs::hard_link(root.join("other.exe"), sub.join("linked.dat")).unwrap();
        let listing = scan(&root).unwrap();
        assert_eq!(listing.skipped, if cfg!(unix) { 4 } else { 2 });
        for entry in &listing.entries {
            let (stamp, bytes) =
                storage::read_limited(&entry.path, limit(&entry.path).unwrap()).unwrap();
            assert_eq!(entry.stamp, stamp);
            assert_eq!(entry.size, bytes.len() as u64);
        }
        let mut names: Vec<_> = listing.entries.into_iter().map(|e| e.relative).collect();
        names.sort();
        assert_eq!(names, ["子/春.DNH", "子/曲.ogg", "子/空.txt", "春.DNH"]);
        assert!(scan(Path::new(".")).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
