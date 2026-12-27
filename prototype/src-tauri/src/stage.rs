// Run-scoped siblings preserve the directory used by relative asset references.
// Only the generated names are written. Never follow a path from the WebView.
use crate::{
    linked,
    session::{script, Plan},
    storage,
};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, String>;
const BAD: &str = "文字コードを判別できません。原稿を正しい文字コードで開いてください。";
const LIMIT: &str = "一時変換の上限（256ファイル、合計16 MiB、include 4096件）を超えました。";
const CHANGED: &str = "一時変換中にファイルが変更されました。";
const MAX: usize = 16 * 1024 * 1024;

#[cfg(windows)]
fn ansi(raw: &[u8]) -> Option<String> {
    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            page: u32,
            flags: u32,
            src: *const u8,
            len: i32,
            out: *mut u16,
            size: i32,
        ) -> i32;
    }
    let mut buf = vec![0u16; raw.len()];
    // Both buffers live for this call and input is bounded to 4 MiB. MB_ERR_INVALID_CHARS.
    let n = unsafe {
        MultiByteToWideChar(
            932,
            8,
            raw.as_ptr(),
            raw.len() as i32,
            buf.as_mut_ptr(),
            buf.len() as i32,
        )
    };
    if n <= 0 {
        return None;
    }
    String::from_utf16(&buf[..n as usize]).ok()
}
#[cfg(not(windows))]
fn ansi(_: &[u8]) -> Option<String> {
    None
}

fn decode(raw: &[u8]) -> Option<String> {
    if let Some(bytes) = raw.strip_prefix(&[255, 254]) {
        if bytes.len() % 2 != 0 {
            return None;
        }
        return String::from_utf16(
            &bytes
                .chunks_exact(2)
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )
        .ok();
    }
    if let Some(bytes) = raw.strip_prefix(&[239, 187, 191]) {
        return std::str::from_utf8(bytes).ok().map(str::to_owned);
    }
    std::str::from_utf8(raw)
        .ok()
        .map(str::to_owned)
        .or_else(|| ansi(raw))
}

fn spaces(s: &str, i: &mut usize) -> Result<()> {
    loop {
        while matches!(s.as_bytes().get(*i), Some(b' ' | b'\t')) {
            *i += 1
        }
        if !s[*i..].starts_with("/*") {
            return Ok(());
        }
        *i += 2;
        *i += s[*i..]
            .find("*/")
            .ok_or("ブロックコメントが閉じていません。")?
            + 2;
    }
}

// Byte offsets refer to the UTF-8 working string. Preserve all line breaks.
fn directives(s: &str, budget: &mut usize) -> Result<Vec<std::ops::Range<usize>>> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < b.len() {
        match b[i] {
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && !matches!(b[i], 10 | 13) {
                    i += 1
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                i += s[i..]
                    .find("*/")
                    .ok_or("ブロックコメントが閉じていません。")?
                    + 2;
            }
            q @ (b'"' | b'\'') => {
                i += 1;
                while i < b.len() && b[i] != q {
                    if b[i] == b'\\' {
                        i += 1
                    }
                    i += 1
                }
                i += 1;
            }
            b'#' => {
                i += 1;
                spaces(s, &mut i)?;
                if !s[i..].starts_with("include") {
                    continue;
                }
                i += 7;
                spaces(s, &mut i)?;
                if b.get(i) != Some(&b'"') {
                    return Err("#include のパスは二重引用符で囲んでください。".into());
                }
                i += 1;
                let end = i + s[i..]
                    .find('"')
                    .ok_or("#include のパスが閉じていません。")?;
                *budget = budget.checked_sub(1).ok_or(LIMIT)?;
                out.push(i..end);
                i = end + 1;
            }
            _ => i += 1,
        }
    }
    Ok(out)
}

fn resolve(plan: &Plan, from: &Path, name: &str) -> Result<(PathBuf, String)> {
    let bad = "本体または原稿フォルダ内の通常のスクリプトを指定してください。";
    let name = name.replace('\\', "/");
    if name.chars().any(char::is_control)
        || name.starts_with("//")
        || name.ends_with('/')
        || name.is_empty()
    {
        return Err(bad.into());
    }
    let relative = name.starts_with("./") || name.starts_with("../");
    let mut target = if relative {
        from.parent().ok_or(bad)?.to_owned()
    } else {
        plan.root.clone()
    };
    let mut operand = name.as_str();
    if name.contains(':') {
        operand = Path::new(&name)
            .strip_prefix(&plan.root)
            .ok()
            .and_then(Path::to_str)
            .ok_or(bad)?;
    }
    let operand = operand.trim_start_matches('/');
    if operand.contains(':') {
        return Err(bad.into());
    }
    for part in operand.split('/') {
        match part {
            "." => (),
            ".." => {
                if !target.pop() {
                    return Err(bad.into());
                }
            }
            "" => return Err(bad.into()),
            p => target.push(p),
        }
    }
    let under = |p: &Path| p.parent().is_some() && target.starts_with(p);
    if !(under(&plan.root)
        || plan.drafts[0].0.parent().is_some_and(under)
        || plan
            .game
            .as_ref()
            .and_then(|((player, _), _)| player.parent())
            .is_some_and(under))
        || !linked::local(&target)
        || !script(&target)
    {
        return Err(bad.into());
    }
    let prefix = operand
        .rsplit_once('/')
        .map_or(String::new(), |(dir, _)| format!("{dir}/"));
    Ok((target, prefix))
}

struct CopyFile {
    path: PathBuf,
    identity: String,
    guard: Option<File>,
}
impl Drop for CopyFile {
    fn drop(&mut self) {
        self.guard.take();
        if storage::plain(&self.path)
            && File::open(&self.path)
                .ok()
                .and_then(|f| storage::identity(&f).ok())
                .is_some_and(|(id, single)| single && id == self.identity)
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[derive(Default)]
pub struct Stage {
    files: Vec<CopyFile>,
    pub aliases: Vec<(PathBuf, PathBuf)>,
    pub player: Option<PathBuf>,
}
impl Stage {
    pub fn build(plan: &Plan, texts: &[String]) -> Result<Self> {
        if texts.len() != plan.drafts.len() || texts.iter().map(String::len).sum::<usize>() > MAX {
            return Err(LIMIT.into());
        }
        let mut stage = Self::default();
        let mut seen = HashMap::new();
        let mut queue = Vec::new();
        let mut schedule =
            |path: &Path, queue: &mut Vec<(PathBuf, PathBuf, String)>| -> Result<PathBuf> {
                if !linked::local(path) || !script(path) {
                    return Err("原稿のパスが不正です。".into());
                }
                let (stamp, _) =
                    storage::folder_info(path).map_err(|e| format!("{}　{e}", path.display()))?;
                if let Some(copy) = seen.get(&stamp) {
                    return Ok(PathBuf::clone(copy));
                }
                if seen.len() >= 256 {
                    return Err(LIMIT.into());
                }
                let copy = path.with_file_name(format!("ph3-{}-{}.txt", plan.id, seen.len()));
                if !linked::local(&copy) {
                    return Err("一時ファイルのパスが長すぎます。".into());
                }
                seen.insert(stamp.clone(), copy.clone());
                queue.push((copy.clone(), path.to_owned(), stamp));
                Ok(copy)
            };
        let mut total = 0;
        let mut budget = 4096;
        schedule(&plan.drafts[0].0, &mut queue)?;
        if let Some((player, _)) = &plan.game {
            stage.player = Some(schedule(&player.0, &mut queue)?)
        }

        let mut pending = Vec::new();
        while let Some((copy, src, expected)) = queue.get(pending.len()).cloned() {
            let (stamp, raw) =
                storage::read(&src).map_err(|e| format!("{}　{e}", src.display()))?;
            if stamp != expected {
                return Err(CHANGED.into());
            }
            let text = if let Some(i) = plan.drafts.iter().position(|d| d.1 == stamp) {
                texts[i].clone()
            } else {
                decode(&raw).ok_or_else(|| format!("{}　{BAD}", src.display()))?
            };
            if text.contains('\0') {
                return Err(format!("{}　{BAD}", src.display()));
            }
            let mut result = String::new();
            let mut last = 0;
            for span in
                directives(&text, &mut budget).map_err(|e| format!("{}　{e}", src.display()))?
            {
                let name = &text[span.clone()];
                let (path, prefix) = resolve(plan, &src, name)
                    .map_err(|e| format!("{}　#include {name}　{e}", src.display()))?;
                let child = schedule(&path, &mut queue)?;
                result.push_str(&text[last..span.start]);
                result.push_str(&prefix);
                result.push_str(child.file_name().unwrap().to_str().unwrap());
                last = span.end;
            }
            result.push_str(&text[last..]);
            total += raw.len().max(result.len());
            if total > MAX {
                return Err(LIMIT.into());
            }

            pending.push((copy, result));
        }
        // No filesystem writes until the entire graph is resolved.
        for (path, text) in pending {
            let err = || {
                format!(
                    "一時ファイルを新規作成できません。書き込み権限を確認してください。 {}",
                    path.display()
                )
            };
            if !path.parent().is_some_and(storage::plain) {
                return Err(err());
            }
            let mut file = File::options()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|_| err())?;
            let identity = storage::identity(&file)?.0;
            stage.files.push(CopyFile {
                path: path.clone(),
                identity: identity.clone(),
                guard: None,
            });
            let bytes: Vec<_> = std::iter::once(0xfeff)
                .chain(text.encode_utf16())
                .flat_map(u16::to_le_bytes)
                .collect();
            file.write_all(&bytes).map_err(|_| err())?;
            drop(file);
            let mut options = File::options();
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                options.share_mode(1).custom_flags(0x00200000);
            }
            let handle = options.read(true).open(&path).map_err(|_| err())?;
            if storage::identity(&handle)? != (identity, true) {
                return Err(CHANGED.into());
            }
            stage.files.last_mut().unwrap().guard = Some(handle);
        }
        for (copy, src, stamp) in queue {
            if storage::folder_info(&src)?.0 != stamp {
                return Err(CHANGED.into());
            }
            stage.aliases.push((copy, src));
        }
        Ok(stage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::fixture;
    fn plan(root: &Path) -> Plan {
        let path = root.join("main.txt");
        fs::write(&path, "original").unwrap();
        Plan {
            root: root.into(),
            id: "test".into(),
            game: None,
            log: root.join("log.jsonl"),
            texts: None,
            drafts: vec![(path.clone(), storage::stamp(&path).unwrap())],
        }
    }
    fn read(p: &Path) -> String {
        let raw = fs::read(p).unwrap();
        assert!(raw.starts_with(&[255, 254]));
        decode(&raw).unwrap()
    }
    #[test]
    fn nested_cycle_duplicate_and_diagnostic() {
        let dir = fixture("stage", "dummy");
        let plan = plan(&dir.0);
        let sub = dir.0.join("子");
        fs::create_dir(&sub).unwrap();
        let child = sub.join("lib.dnh");
        let original = "\u{feff}#include \"../共通.dat\"\r\nfunction 弾() {}";
        fs::write(&child, original).unwrap();
        fs::write(
            dir.0.join("共通.dat"),
            "\u{feff}#include \"./子/lib.dnh\""
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let text = r##"#東方弾幕風[Single]
// #include "missing.txt"
/* #include "./ignored.txt" */
#include "./子/lib.dnh"
# include /* test */ "/共通.dat"
WriteLog("#include");
"##;
        let stage = Stage::build(&plan, &[text.into()]).unwrap();
        assert_eq!(stage.aliases.len(), 3);
        let root = read(&stage.aliases[0].0);
        assert_eq!(root.lines().count(), text.lines().count());
        assert!(root.contains("./子/ph3-test-1.txt"));
        assert!(root.contains("\"ph3-test-2.txt\""));
        assert_eq!(
            read(&stage.aliases[1].0),
            "#include \"../ph3-test-2.txt\"\r\nfunction 弾() {}"
        );
        assert_eq!(
            read(&stage.aliases[2].0),
            "#include \"./子/ph3-test-1.txt\""
        );
        let mut diag =
            linked::Diagnostics::new("run".into(), dir.0.clone(), plan.drafts[0].0.clone());
        diag.aliases = stage.aliases.clone();
        let name = child.to_str().unwrap();
        assert!(diag.read("run", name).is_none());
        diag.update(
            serde_json::json!({"event":"diagnostic","path":stage.aliases[1].0,"line":2})
                .to_string()
                .as_bytes(),
        );
        drop(stage);
        assert!(diag.aliases.iter().all(|(copy, _)| !copy.exists()));
        assert!(diag.read("other", name).is_none());
        assert_eq!(diag.read("run", name).unwrap().2, original.as_bytes());
        assert_eq!(fs::read(&plan.drafts[0].0).unwrap(), b"original");
    }

    #[test]
    fn refuses_escape_invalid_input_and_collisions() {
        let dir = fixture("collision", "dummy");
        let plan = plan(&dir.0);
        for bad in [
            "../out.txt",
            "./missing.txt",
            "//host/dir.txt",
            "th_dnh.exe",
            "./x.txt:stream",
        ] {
            assert!(Stage::build(&plan, &[format!("#include \"{bad}\"")]).is_err());
        }
        let lib = dir.0.join("lib.txt");
        let source = ["#include \"lib.txt\"".into()];
        fs::write(&lib, [255, 254, 0]).unwrap();
        assert!(Stage::build(&plan, &source).is_err());
        fs::write(&lib, "library").unwrap();
        let existing = dir.0.join("ph3-test-1.txt");
        fs::write(&existing, "keep").unwrap();
        assert!(Stage::build(&plan, &source).is_err());
        assert!(!dir.0.join("ph3-test-0.txt").exists());
        assert_eq!(fs::read(existing).unwrap(), b"keep");
        assert_eq!(fs::read(lib).unwrap(), b"library");
    }
    #[test]
    fn open_child_uses_editor_contents_and_rejects_redirects() {
        let dir = fixture("unsaved", "dummy");
        let mut plan = plan(&dir.0);
        let lib = dir.0.join("lib.txt");
        fs::write(&lib, "before").unwrap();
        plan.drafts
            .push((lib.clone(), storage::stamp(&lib).unwrap()));
        let texts = ["#include \".\\lib.txt\"".into(), "編集中の子".into()];
        let stage = Stage::build(&plan, &texts).unwrap();
        assert_eq!(read(&stage.aliases[1].0), "編集中の子");
        assert_eq!(fs::read(&lib).unwrap(), b"before");
        drop(stage);
        assert!(!dir.0.join("ph3-test-1.txt").exists());
        fs::hard_link(&lib, dir.0.join("alias.txt")).unwrap();
        assert!(Stage::build(&plan, &texts).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&plan.drafts[0].0, dir.0.join("link.txt")).unwrap();
            assert!(
                Stage::build(&plan, &["#include \"link.txt\"".into(), "ignored".into()]).is_err()
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn cp932_japanese() {
        assert_eq!(decode(&[0x93, 0x8c, 0x95, 0xfb]).unwrap(), "東方");
        assert!(decode(&[0x81]).is_none());
    }
}
