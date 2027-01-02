// Protocol v1. No executable path, arguments or working directory come from IPC.
use crate::storage;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Default)]
pub struct Candidates {
    pub(crate) next: usize,
    pub(crate) loaded: bool,
    pub(crate) selected: Option<usize>,
    pub(crate) players: std::collections::HashMap<usize, String>,
    pub(crate) entries: Vec<(usize, PathBuf)>,
}

impl Candidates {
    pub fn register(&mut self, root: &Path) -> usize {
        let item = if let Some(index) = self.entries.iter().position(|(_, path)| path == root) {
            self.entries.remove(index)
        } else {
            let id = self.next;
            self.next += 1;
            (id, root.to_owned())
        };
        let id = item.0;
        self.entries.insert(0, item);
        if self.entries.len() > 8 {
            let (old, _) = self.entries.pop().unwrap();
            self.players.remove(&old);
            self.selected = self.selected.filter(|v| *v != old);
        }
        id
    }

    pub fn resolve(&self, id: usize) -> Option<PathBuf> {
        self.entries
            .iter()
            .find(|(key, _)| *key == id)
            .map(|(_, path)| path.clone())
    }
}

const MAX: usize = 65536;
const MANIFEST: &str = "対応情報の形式・対象名・プロトコルを確認してください。";
const INVALID: &str = "本体の照会応答が不正です。応答形式と対応版を確認してください。";
const TIMEOUT: &str = "本体の照会が時間切れになりました。";
const FLAGS: [&str; 6] = [
    "--script",
    "--player",
    "--workdir",
    "--config",
    "--log",
    "--stop-event",
];
type Result<T> = std::result::Result<T, String>;

#[path = "generations.rs"]
mod generations;

#[derive(PartialEq, Debug)]
struct Identity {
    build: String,
    hash: String,
}

fn label(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && !s.chars().any(char::is_control))
}

fn manifest(bytes: &[u8]) -> Result<Identity> {
    if bytes.len() > MAX {
        return Err("対応情報は 64 KiB までです。".into());
    }
    let json: Value = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| MANIFEST)?;
    let hash = json["sha256"].as_str().ok_or(MANIFEST)?;
    if json["manifestVersion"] != 1
        || json["protocol"] != 1
        || json["exe"] != "th_dnh.exe"
        || hash.len() != 64
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(MANIFEST.into());
    }
    Ok(Identity {
        build: label(&json["buildId"]).ok_or(MANIFEST)?.into(),
        hash: hash.to_ascii_lowercase(),
    })
}

fn locked(path: &Path) -> Result<File> {
    if storage::folder_info(path).is_err() {
        return Err(
            "本体と隣の th_dnh.exe.editor.json を確認してください。リンクは使用できません。".into(),
        );
    }
    let mut options = OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Deny writes and deletion while rechecking and starting the selected image.
        options.share_mode(1).custom_flags(0x00200000);
    }
    options
        .read(true)
        .open(path)
        .map_err(|_| "本体または対応情報を読み取れません。".into())
}

struct Matched {
    identity: Identity,
    exe: File,
    info: File,
}
pub fn local_drive(_root: &Path) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let Some(std::path::Component::Prefix(prefix)) = _root.components().next() else {
            return false;
        };
        let std::path::Prefix::Disk(letter) = prefix.kind() else {
            return false;
        };
        let drive = [letter as u16, b':' as u16, b'\\' as u16, 0];
        // The native chooser only accepts drive-qualified paths. Reject remote
        // mappings and inaccessible roots, including after confirmation.
        if !matches!(unsafe { GetDriveTypeW(drive.as_ptr()) }, 2 | 3 | 5 | 6) {
            return false;
        }
    }
    true
}
fn verify(root: &Path) -> Result<Matched> {
    if !local_drive(root) {
        return Err("ローカルドライブの本体を選択してください。".into());
    }
    let exe = root.join("th_dnh.exe");
    let sidecar = root.join("th_dnh.exe.editor.json");
    let info = locked(&sidecar)?;
    let mut bytes = Vec::new();
    (&info)
        .take((MAX + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| MANIFEST)?;
    let identity = manifest(&bytes)?;
    let file = locked(&exe)?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 32768];
    let mut input = &file;
    let mut empty = true;
    loop {
        let n = input
            .read(&mut buffer)
            .map_err(|_| "本体を読み取れません。")?;
        if n == 0 {
            break;
        }
        empty = false;
        hash.update(&buffer[..n]);
    }
    let actual: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if empty || actual != identity.hash {
        return Err("SHA-256 不一致。本体と対応情報の組み合わせを確認してください。".into());
    }
    Ok(Matched {
        identity,
        exe: file,
        info,
    })
}

#[derive(Debug)]
pub struct Capabilities {
    pub run: bool,
    pub check: bool,
    details: String,
}

fn parse(bytes: &[u8], build: &str) -> Result<Capabilities> {
    let line = bytes.strip_suffix(b"\n").ok_or(INVALID)?;
    if bytes.len() > MAX || line.contains(&b'\n') || line.contains(&b'\r') {
        return Err(INVALID.into());
    }
    let data: Value = serde_json::from_slice(line).map_err(|_| INVALID)?;
    if data["product"] != "th_dnh" || data["protocol"] != 1 || data["buildId"] != build {
        return Err(INVALID.into());
    }
    let optional = |key: &str| match data.get(key) {
        Some(Value::Null) => Ok("不明"),
        Some(v) => label(v).ok_or(INVALID),
        None => Err(INVALID),
    };
    let version = optional("version")?;
    let commit = optional("commit")?;
    let dictionary = match data.get("dictionaryVersion") {
        Some(Value::Null) => "未提供",
        Some(v) if v == 1 => "v1",
        _ => return Err(INVALID.into()),
    };
    let options = data["options"].as_array().ok_or(INVALID)?;
    let run = data["logVersion"] == 1
        && options.len() == FLAGS.len()
        && FLAGS.iter().all(|flag| options.iter().any(|v| v == *flag));
    if !run && !(options.is_empty() && data.get("logVersion") == Some(&Value::Null)) {
        return Err(INVALID.into());
    }
    let check = data["checkVersion"] == 1;
    Ok(Capabilities {
        run,
        check,
        details: format!("ビルド {build}　製品版 {version}　コミット {commit}　辞書 {dictionary}"),
    })
}

impl Capabilities {
    fn describe(&self) -> String {
        let mode = if self.run {
            "実行6引数・ログ v1 対応"
        } else if self.check {
            "原稿実行は非対応"
        } else {
            "照会専用（原稿実行は非対応）"
        };
        let static_mode = if self.check {
            "　静的検査 v1 対応"
        } else {
            ""
        };
        format!("照会成功　{mode}{static_mode}　{}", self.details)
    }
}

#[cfg(all(test, unix))]
fn query(root: &Path, build: &str, timeout: Duration) -> Result<Capabilities> {
    parse(&exchange(root, None, timeout)?, build)
}

// Drain both pipes concurrently. The same deadline covers exit and pipe closure.
fn exchange(root: &Path, option: Option<&'static str>, timeout: Duration) -> Result<Vec<u8>> {
    let mut cmd = Command::new(root.join("th_dnh.exe"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.arg("--editor-capabilities");
    if let Some(flag) = option {
        cmd.arg(flag);
    }
    let mut child = cmd
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "本体を起動できません。")?;
    let deadline = Instant::now() + timeout;
    let (tx, rx) = mpsc::channel();
    let reader = |mut input: Box<dyn Read + Send>, limit, stdout| {
        let tx = tx.clone();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = input
                .by_ref()
                .take(limit)
                .read_to_end(&mut bytes)
                .map(|_| bytes);
            let _ = tx.send((stdout, result));
        });
    };
    reader(
        Box::new(child.stdout.take().unwrap()),
        (MAX + 1) as u64,
        true,
    );
    reader(Box::new(child.stderr.take().unwrap()), 1, false);
    drop(tx);
    let result = (|| {
        let mut output = Vec::new();
        for _ in 0..2 {
            let (stdout, result) = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| TIMEOUT)?;
            let bytes = result.map_err(|_| INVALID)?;
            if bytes.len() > MAX || (!stdout && !bytes.is_empty()) {
                return Err(INVALID.to_owned());
            }
            if stdout {
                output = bytes;
            }
        }
        loop {
            if let Some(status) = child.try_wait().map_err(|_| INVALID)? {
                if !status.success() {
                    return Err(format!(
                        "照会に失敗しました。終了コード {}",
                        status.code().unwrap_or(-1)
                    ));
                }
                return Ok(output);
            }
            if Instant::now() >= deadline {
                return Err(TIMEOUT.into());
            }
            thread::sleep(Duration::from_millis(10));
        }
    })();
    if result.is_err() && child.try_wait().ok().flatten().is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

#[cfg(test)]
pub fn inspect(root: &Path, probe: bool, confirm: impl FnOnce(&str) -> bool) -> Result<String> {
    report(root, probe, confirm).map(|(message, _)| message)
}

// Never derive an execution decision from display text, product version or
// the v1 response alone. The optional digest is a selection, not permission.
#[cfg(test)]
pub fn report(
    root: &Path,
    probe: bool,
    confirm: impl FnOnce(&str) -> bool,
) -> Result<(String, Option<String>)> {
    report_for(root, probe, false, confirm).map(|(message, hash, _)| (message, hash))
}

pub fn report_for(
    root: &Path,
    probe: bool,
    diagnostics: bool,
    confirm: impl FnOnce(&str) -> bool,
) -> Result<(String, Option<String>, Option<String>)> {
    let first = verify(root)?.identity;
    if !probe {
        return Ok((
            format!(
                "SHA-256 一致　protocol 1　ビルド {}（配布元・実行可否は未確認）",
                first.build
            ),
            None,
            None,
        ));
    }
    if !confirm(&first.hash) {
        return Ok((
            "照会を取り消しました。本体は起動していません。".into(),
            None,
            None,
        ));
    }
    let changed = "確認後に本体または対応情報が変わりました。再選択してください。";
    let last = verify(root).map_err(|_| changed)?;
    if last.identity != first {
        return Err(changed.into());
    }
    let raw = exchange(root, None, Duration::from_secs(5))?;
    let mut response = parse(&raw, &first.build)?.describe();
    let mut record = |result: Result<String>| {
        let valid = result.is_ok();
        response.push('\n');
        response.push_str(&result.unwrap_or_else(|reason| reason));
        valid.then(|| first.hash.clone())
    };
    let generation = record(generations::verify(root, &last, &raw).map(|proof| proof.summary()));
    let diagnostic = if diagnostics {
        record(
            generations::diagnostics(root, &last, &raw)
                .map(|_| "診断 2 一致　検査・実行で元位置と呼出元を使用します。".into()),
        )
    } else {
        None
    };
    Ok((response, generation, diagnostic))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn session_candidates_keep_stable_ids() {
        let mut candidates = Candidates::default();
        let first = candidates.register(Path::new("a"));
        let removed = candidates.register(Path::new("b"));
        assert_eq!(candidates.register(Path::new("a")), first);
        for n in 0..7 {
            candidates.register(Path::new(&n.to_string()));
        }
        assert_eq!(candidates.resolve(first), Some(PathBuf::from("a")));
        assert!(candidates.resolve(removed).is_none());
        assert_ne!(candidates.register(Path::new("b")), removed);
        assert!(candidates.resolve(first).is_none());
    }

    fn response() -> Value {
        json!({"protocol":1,"product":"th_dnh","buildId":"test","version":null,"commit":null,
            "options":[],"logVersion":null,"dictionaryVersion":null})
    }

    fn line(data: &Value) -> Vec<u8> {
        format!("{data}\n").into_bytes()
    }

    #[test]
    fn query_check_and_run_are_separate() {
        let mut data = response();
        let only = parse(&line(&data), "test").unwrap();
        assert!(!only.run && !only.check);
        data["checkVersion"] = json!(1);
        let check = parse(&line(&data), "test").unwrap();
        assert!(!check.run && check.check);
        data["options"] = json!(FLAGS);
        data["logVersion"] = json!(1);
        let full = parse(&line(&data), "test").unwrap();
        assert!(full.run && full.check && full.describe().contains("6引数"));
        data["options"][0] = json!("--log");
        assert!(parse(&line(&data), "test").is_err());
    }

    #[test]
    fn reject_unframed_and_mismatched_responses() {
        let data = response();
        let valid = line(&data);
        assert!(parse(&valid, "other").is_err());
        for bytes in [
            data.to_string().into_bytes(),
            [valid.as_slice(), &valid].concat(),
            [b"\xef\xbb\xbf".as_slice(), &valid].concat(),
            format!("{data}\r\n").into_bytes(),
            vec![255, 10],
            vec![b' '; MAX + 1],
        ] {
            assert!(parse(&bytes, "test").is_err());
        }
        for key in [
            "version",
            "commit",
            "product",
            "protocol",
            "logVersion",
            "dictionaryVersion",
            "options",
            "buildId",
        ] {
            let mut missing = response();
            missing.as_object_mut().unwrap().remove(key);
            assert!(parse(&line(&missing), "test").is_err(), "{key}");
        }
    }

    pub(crate) struct Fixture(pub PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    pub(crate) fn fixture(tag: &str, contents: &str) -> Fixture {
        let root = std::env::temp_dir().join(format!("ph3 照会 {} {tag}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let exe = root.join("th_dnh.exe");
        fs::write(&exe, contents).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(exe, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let hash: String = Sha256::digest(contents)
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect();
        let info = json!({"manifestVersion":1,"protocol":1,"exe":"th_dnh.exe","buildId":"test","sha256":hash});
        fs::write(root.join("th_dnh.exe.editor.json"), line(&info)).unwrap();
        Fixture(root)
    }

    #[test]
    fn confirmation_and_reverification() {
        let dir = fixture("identity", "test");
        let root = &dir.0;
        assert!(inspect(root, false, |_| panic!()).unwrap().contains("一致"));
        assert!(inspect(root, true, |hash| {
            assert_eq!(hash.len(), 64);
            false
        })
        .unwrap()
        .contains("取り消し"));
        let info = root.join("th_dnh.exe.editor.json");
        let original = fs::read(&info).unwrap();
        assert!(inspect(root, true, |_| {
            let mut json: Value = serde_json::from_slice(&original).unwrap();
            json["buildId"] = json!("changed");
            fs::write(&info, line(&json)).unwrap();
            true
        })
        .unwrap_err()
        .contains("変わりました"));
        fs::write(&info, original).unwrap();
        assert!(inspect(root, true, |_| {
            fs::write(root.join("th_dnh.exe"), "replacement").unwrap();
            true
        })
        .unwrap_err()
        .contains("変わりました"));
        assert!(inspect(root, true, |_| panic!())
            .unwrap_err()
            .contains("不一致"));
        fs::remove_file(info).unwrap();
        assert!(inspect(root, true, |_| panic!()).is_err());
    }

    #[test]
    fn reject_bad_sidecars() {
        let good = json!({"manifestVersion":1,"protocol":1,"exe":"th_dnh.exe","buildId":"test","sha256":"0".repeat(64)});
        assert!(manifest(&line(&good)).is_ok());
        for (key, value) in [
            ("exe", json!("../other.exe")),
            ("protocol", json!(2)),
            ("manifestVersion", json!("1")),
            ("sha256", json!("z".repeat(64))),
            ("buildId", json!("a\nb")),
        ] {
            let mut data = good.clone();
            data[key] = value;
            assert!(manifest(&line(&data)).is_err());
        }
        assert!(manifest(&vec![0; MAX + 1]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_executable_and_sidecar() {
        let dir = fixture("links", "test");
        for name in ["th_dnh.exe", "th_dnh.exe.editor.json"] {
            let path = dir.0.join(name);
            let moved = dir.0.join("moved");
            fs::rename(&path, &moved).unwrap();
            std::os::unix::fs::symlink(&moved, &path).unwrap();
            assert!(inspect(&dir.0, true, |_| panic!()).is_err());
            fs::remove_file(&path).unwrap();
            fs::rename(&moved, &path).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn bounded_process_with_only_the_fixed_flag() {
        let script=format!("#!/bin/sh\n[ \"$#\" = 1 ] && [ \"$1\" = --editor-capabilities ] && [ -f ./th_dnh.exe.editor.json ] || exit 2\necho '{}'\n",response());
        let dir = fixture("process", &script);
        assert!(inspect(&dir.0, true, |_| true)
            .unwrap()
            .contains("照会専用"));
        for check in [true, false] {
            let denied = authorized::<()>(&dir.0, check, |_| true, || panic!("probe only"));
            assert!(denied.unwrap_err().contains("対応していません"));
        }
        for (name, body, reason) in [
            ("stderr", "echo bad >&2", INVALID),
            ("exit", "exit 7", "終了コード 7"),
            ("too-big", "head -c 65537 /dev/zero", INVALID),
            ("timeout", "exec sleep 2", TIMEOUT),
        ] {
            let dir = fixture(name, &format!("#!/bin/sh\n{body}\n"));
            assert!(query(&dir.0, "test", Duration::from_millis(500))
                .unwrap_err()
                .contains(reason));
        }
    }
}

#[cfg(all(test, unix))]
pub fn authorized<T>(
    root: &Path,
    check: bool,
    confirm: impl FnOnce(&str) -> bool,
    launch: impl FnOnce() -> Result<T>,
) -> Result<T> {
    authorize_session(root, check, None, confirm, launch)
}

// Derived only from the locked executable and its verified responses.
// There is no WebView flag for individual grammar extensions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Syntax {
    Legacy,
    Generations,
    DoWhile,
    DoWhileAndContinue,
    IndexedCompound,
    Constants,
    Random,
    Velocity,
    Transform,
    Attack,
    TaskGroups,
    EffectWait,
}

impl Syntax {
    pub(super) fn do_while(self) -> bool {
        self == Self::DoWhile || self.loop_continue()
    }

    pub(super) fn loop_continue(self) -> bool {
        self == Self::DoWhileAndContinue || self.indexed_compound()
    }

    pub(super) fn indexed_compound(self) -> bool {
        self == Self::IndexedCompound || self.constants()
    }

    pub(super) fn constants(self) -> bool {
        self == Self::Constants || self.random()
    }

    pub(super) fn random(self) -> bool {
        self == Self::Random || self.velocity()
    }

    pub(super) fn velocity(self) -> bool {
        self == Self::Velocity || self.transform()
    }

    pub(super) fn transform(self) -> bool {
        self == Self::Transform || self.attack()
    }

    pub(super) fn attack(self) -> bool {
        self == Self::Attack || self.task_groups()
    }

    pub(super) fn task_groups(self) -> bool {
        self == Self::TaskGroups || self.effect_wait()
    }

    pub(super) fn effect_wait(self) -> bool {
        self == Self::EffectWait
    }
}

#[cfg(all(test, unix))]
pub(super) fn authorize_session<T>(
    root: &Path,
    check: bool,
    selected: Option<&str>,
    confirm: impl FnOnce(&str) -> bool,
    launch: impl FnOnce() -> Result<T>,
) -> Result<T> {
    authorize(root, check, selected, None, confirm, |_| launch())
}

// Independent opt-ins. Hold the verified image, manifests and dictionaries until spawn.
pub(super) fn authorize<T>(
    root: &Path,
    check: bool,
    selected: Option<&str>,
    diagnostic: Option<&str>,
    confirm: impl FnOnce(&str) -> bool,
    launch: impl FnOnce(Syntax) -> Result<T>,
) -> Result<T> {
    let first = verify(root)?.identity;
    if [selected, diagnostic]
        .into_iter()
        .flatten()
        .any(|hash| hash != first.hash)
    {
        return Err(
            "照会時から本体が変わりました。もう一度「起動して照会」を行ってください。".into(),
        );
    }
    if !confirm(&first.hash) {
        return Err("操作を取り消しました。".into());
    }
    let changed = "本体または対応情報が変わりました。再選択してください。";
    let matched = verify(root)?;
    if matched.identity != first {
        return Err(changed.into());
    }
    let raw = exchange(root, None, Duration::from_secs(5))?;
    let caps = parse(&raw, &first.build)?;
    if check && !caps.check {
        return Err("この本体は静的検査 v1 に対応していません。".into());
    }
    if !check && !caps.run {
        return Err("この本体は原稿実行に対応していません。".into());
    }
    let proof = selected
        .map(|_| generations::verify(root, &matched, &raw))
        .transpose()?;
    let _diagnostic = diagnostic
        .map(|_| generations::diagnostics(root, &matched, &raw))
        .transpose()?;
    let last = verify(root)?;
    if last.identity != first {
        return Err(changed.into());
    }
    launch(
        proof
            .as_ref()
            .map_or(Syntax::Legacy, generations::Verified::syntax),
    )
}
