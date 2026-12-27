// The host supplies paths. IPC callers can only refer to previously picked documents.
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub const LIMIT: usize = 4 * 1024 * 1024;
pub const CONFLICT: &str = "外部で変更または削除されました。別名保存してください。";
const IO: &str = "保存できません。アクセス権と空き容量を確認してください。";
const INVALID: &str = "リンクや通常ファイル以外は扱えません。";
type Result<T> = std::result::Result<T, &'static str>;

pub fn plain(path: &Path) -> bool {
    path.ancestors().all(|p| {
        fs::symlink_metadata(p).is_ok_and(|m| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return false;
                } // reparse point
            }
            !m.is_symlink()
        })
    })
}

fn open(path: &Path) -> Result<File> {
    if !plain(path) || !path.is_file() {
        return Err(INVALID);
    }
    let mut options = OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Deny concurrent writes but allow replacement while the read handle is held.
        options.share_mode(1 | 4).custom_flags(0x00200000); // OPEN_REPARSE_POINT
    }
    options.read(true).open(path).map_err(|_| CONFLICT)
}

pub fn identity(file: &File) -> Result<(String, bool)> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The file owns its handle throughout the synchronous call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.dwFileAttributes & 0x400 != 0
        {
            return Err(INVALID);
        }
        Ok((
            format!(
                "{}-{}-{}",
                info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
            ),
            info.nNumberOfLinks == 1,
        ))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = file.metadata().map_err(|_| INVALID)?;
        Ok((format!("{}-{}", m.dev(), m.ino()), m.nlink() == 1))
    }
}

fn version(file: &File, writable: bool) -> Result<String> {
    let m = file.metadata().map_err(|_| CONFLICT)?;
    let (id, single) = identity(file)?;
    if writable && (!single || m.permissions().readonly()) {
        return Err("読み取り専用またはハードリンクのため別名保存してください。");
    }
    let modified = m
        .modified()
        .map_err(|_| CONFLICT)?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| CONFLICT)?;
    Ok(format!("{}-{}-{}", id, m.len(), modified.as_nanos()))
}

pub fn stamp(path: &Path) -> Result<String> {
    version(&open(path)?, false)
}

// Folder selection must not silently import a hard link to another location.
pub fn folder_info(path: &Path) -> Result<(String, u64)> {
    let file = open(path)?;
    if !identity(&file)?.1 {
        return Err(INVALID);
    }
    Ok((
        version(&file, false)?,
        file.metadata().map_err(|_| CONFLICT)?.len(),
    ))
}

pub fn read(path: &Path) -> Result<(String, Vec<u8>)> {
    read_limited(path, LIMIT)
}

pub fn read_limited(path: &Path, limit: usize) -> Result<(String, Vec<u8>)> {
    read_checked(path, limit, None)
}

pub fn read_checked(
    path: &Path,
    limit: usize,
    expected: Option<&str>,
) -> Result<(String, Vec<u8>)> {
    let file = open(path)?;
    if let Some(expected) = expected {
        let (id, single) = identity(&file)?;
        if !single || id != expected {
            return Err(CONFLICT);
        }
    }
    let before = version(&file, false)?;
    let mut data = Vec::new();
    (&file)
        .take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| CONFLICT)?;
    if data.len() > limit {
        return Err(if limit == LIMIT {
            "4 MiB を超えています。"
        } else {
            "素材の読み込み上限を超えています。"
        });
    }
    if before != stamp(path)? {
        return Err(CONFLICT);
    }
    Ok((before, data))
}

fn verify(path: &Path, expected: &str, original: &[u8]) -> Result<File> {
    let file = open(path)?;
    if version(&file, true)? != expected {
        return Err(CONFLICT);
    }
    let mut data = Vec::new();
    (&file)
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| CONFLICT)?;
    if data != original {
        return Err(CONFLICT);
    }
    Ok(file)
}

fn new_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|_| IO)?;
    if f.write_all(bytes).and_then(|_| f.sync_all()).is_err() {
        drop(f);
        let _ = fs::remove_file(path);
        return Err(IO);
    }
    Ok(())
}

fn prune(dir: &Path, latest: &Path, keep: usize) -> std::io::Result<()> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry.path() != latest
            && entry.file_type()?.is_file()
            && name
                .strip_suffix(".bak")
                .is_some_and(|s| s.len() == 20 && s.bytes().all(|b| b.is_ascii_digit()))
        {
            paths.push(entry.path());
        }
    }
    paths.sort();
    for path in paths.into_iter().rev().skip(keep - 1) {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub fn overwrite(
    path: &Path,
    expected: &str,
    original: &[u8],
    bytes: &[u8],
    history: &Path,
    keep: usize,
) -> Result<(String, bool)> {
    if !matches!(keep, 3 | 5 | 10 | 20)
        || original.len() > LIMIT
        || bytes.len() > LIMIT
        || !path.extension().is_some_and(|ext| {
            ["txt", "dnh", "dat"]
                .iter()
                .any(|s| ext.eq_ignore_ascii_case(s))
        })
    {
        return Err("保存条件が不正です。");
    }
    let guard = verify(path, expected, original)?;
    if bytes == original {
        return Ok((expected.to_owned(), true));
    }
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| IO)?
        .as_nanos();
    let temp = path.with_file_name(format!(".ph3-{time}-{}.tmp", std::process::id()));
    let backup = history.join(format!("{time:020}.bak"));
    fs::create_dir_all(history).map_err(|_| IO)?;
    if !plain(history) {
        return Err(INVALID);
    }
    new_file(&backup, original)?;
    let _snapshot = verify(&backup, &stamp(&backup)?, original)?;
    new_file(&temp, bytes)?;
    let result = (|| {
        let next = stamp(&temp)?;
        let staged = verify(&temp, &next, bytes)?;
        let last = verify(path, expected, original)?;
        if stamp(&temp)? != next || stamp(path)? != expected {
            return Err(CONFLICT);
        }
        // Windows replacement can fail if our own destination handles remain open.
        // Release them only after the last check, immediately before the same-volume move.
        drop((guard, last, staged));
        fs::rename(&temp, path).map_err(|_| IO)?;
        Ok((next, prune(history, &backup, keep).is_ok()))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    fn workspace(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("ph3-{}-{name}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("春.dnh");
        let history = dir.join("history");
        (dir, path, history)
    }

    #[test]
    fn history_and_exact_bytes() {
        let (dir, p, h) = workspace("history");
        fs::write(&p, b"\x82\xa0\r\n").unwrap();
        let (mut stamp, mut old) = read(&p).unwrap();
        overwrite(&p, &stamp, &old, &old, &h, 3).unwrap();
        assert!(!h.exists());
        fs::create_dir(&h).unwrap();
        fs::write(h.join("other.bak"), b"x").unwrap();
        for i in 0..5 {
            let bytes = vec![255, 254, 65 + i, 0, 13, 0, 10, 0];
            let (next, clean) = overwrite(&p, &stamp, &old, &bytes, &h, 3).unwrap();
            assert!(clean);
            assert_eq!(read(&p).unwrap(), (next.clone(), bytes.clone()));
            assert!(fs::read_dir(&h)
                .unwrap()
                .any(|e| fs::read(e.unwrap().path()).unwrap() == old));
            stamp = next;
            old = bytes;
        }
        assert_eq!(fs::read_dir(&h).unwrap().count(), 4);
        assert!(h.join("other.bak").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn limits_extensions_and_read_only() {
        let (dir, p, h) = workspace("limits");
        fs::write(&p, b"original").unwrap();
        let s = stamp(&p).unwrap();
        assert!(overwrite(&p, &s, b"original", b"new", &h, 0).is_err());
        assert!(overwrite(&p, &s, b"original", &vec![0; LIMIT + 1], &h, 5).is_err());
        let other = dir.join("file.exe");
        fs::rename(&p, &other).unwrap();
        assert!(overwrite(&other, &s, b"original", b"new", &h, 5).is_err());
        fs::rename(&other, &p).unwrap();
        let permissions = fs::metadata(&p).unwrap().permissions();
        let mut restricted = permissions.clone();
        restricted.set_readonly(true);
        fs::set_permissions(&p, restricted).unwrap();
        assert!(overwrite(&p, &s, b"original", b"new", &h, 5).is_err());
        fs::set_permissions(&p, permissions).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"original");
        assert!(!h.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_parent() {
        let (dir, p, h) = workspace("symlink");
        fs::write(&p, b"abc").unwrap();
        let alias = dir.join("alias");
        std::os::unix::fs::symlink(&dir, &alias).unwrap();
        let redirect = alias.join("春.dnh");
        assert!(read(&redirect).is_err());
        assert!(overwrite(&redirect, &stamp(&p).unwrap(), b"abc", b"other", &h, 5).is_err());
        assert_eq!(fs::read(&p).unwrap(), b"abc");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_conflicts_links_and_failed_backups() {
        let (dir, p, h) = workspace("conflict");
        fs::write(&p, b"abc").unwrap();
        let s = stamp(&p).unwrap();
        let save =
            |version: &str, original: &[u8]| overwrite(&p, version, original, b"edited", &h, 5);
        assert!(save(&s, b"xyz").is_err());
        let alias = dir.join("link");
        fs::hard_link(&p, &alias).unwrap();
        assert!(save(&s, b"abc").is_err());
        fs::remove_file(&alias).unwrap();
        fs::write(&h, b"blocked").unwrap();
        assert!(save(&s, b"abc").is_err());
        assert_eq!(fs::read(&p).unwrap(), b"abc");
        fs::remove_file(&h).unwrap();
        fs::rename(&p, &alias).unwrap();
        assert!(save(&s, b"abc").is_err());
        fs::write(&p, b"abc").unwrap();
        assert!(save(&s, b"abc").is_err());
        assert!(!h.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
