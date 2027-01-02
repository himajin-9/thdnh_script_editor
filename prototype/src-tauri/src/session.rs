use crate::{engine, storage};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

type Result<T> = std::result::Result<T, String>;
pub type Input = (PathBuf, String);
const CHANGED: &str = "外部変更があります。原稿・自機・設定を確認してください。";

pub fn script(path: &Path) -> bool {
    path.extension().is_some_and(|ext| {
        ["txt", "dat", "dnh"]
            .iter()
            .any(|s| ext.eq_ignore_ascii_case(s))
    })
}

fn player_header(bytes: &[u8]) -> bool {
    let decoded;
    let bytes = if let Some(raw) = bytes.strip_prefix(&[255, 254]) {
        decoded = String::from_utf16_lossy(
            &raw.chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect::<Vec<_>>(),
        );
        decoded.as_bytes()
    } else {
        bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes)
    };
    // Compare only the literal marker. Never convert or rewrite the source.
    let cp932 = b"#\x93\x8c\x95\xfb\x92\x65\x96\x8b\x95\x97";
    bytes.split(|b| matches!(b, b'\n' | b'\r')).any(|line| {
        let line = line.trim_ascii_start();
        let tail = if let Some(rest) = line.strip_prefix(cp932) {
            rest
        } else if let Some(rest) = line.strip_prefix("#東方弾幕風".as_bytes()) {
            rest
        } else if line
            .get(..16)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"#TouhouDanmakufu"))
        {
            &line[16..]
        } else {
            return false;
        };
        let Some(body) = tail.trim_ascii_start().strip_prefix(b"[") else {
            return false;
        };
        let body = body.trim_ascii_start();
        body.get(..6)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"Player"))
            && body[6..].trim_ascii_start().starts_with(b"]")
    })
}

pub struct Discovery {
    pub players: Vec<Input>,
    pub config: Option<Input>,
    pub partial: bool,
}

pub fn discover(root: &Path) -> Discovery {
    let config = root.join("config.dat");
    let mut result = Discovery {
        players: vec![],
        config: storage::folder_info(&config).ok().map(|(s, _)| (config, s)),
        partial: false,
    };
    let base = root.join("script").join("player");
    if !base.exists() {
        return result;
    }
    let mut pending = vec![(base, 0)];
    let mut count = 0;
    while let Some((dir, depth)) = pending.pop() {
        if depth > 8 || !storage::plain(&dir) {
            result.partial = true;
            continue;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            result.partial = true;
            continue;
        };
        for item in entries {
            count += 1;
            if count > 1024 || result.players.len() >= 256 {
                result.partial = true;
                return result;
            }
            let Ok(entry) = item else {
                result.partial = true;
                continue;
            };
            let path = entry.path();
            if !storage::plain(&path) {
                result.partial = true;
                continue;
            }
            if path.is_dir() {
                pending.push((path, depth + 1));
                continue;
            }
            if !script(&path) {
                continue;
            }
            let Ok((stamp, _)) = storage::folder_info(&path) else {
                result.partial = true;
                continue;
            };
            let mut bytes = Vec::new();
            if File::open(&path)
                .and_then(|f| f.take(4096).read_to_end(&mut bytes))
                .is_err()
            {
                result.partial = true;
                continue;
            }
            if player_header(&bytes) {
                result.players.push((path, stamp));
            }
        }
    }
    result.players.sort();
    result
}

pub struct Plan {
    pub texts: Option<Vec<String>>,
    pub root: PathBuf,
    pub drafts: Vec<Input>,
    pub game: Option<(Input, Input)>,
    pub id: String,
    pub log: PathBuf,
}

impl Plan {
    fn verify(&self) -> Result<()> {
        if self.drafts.is_empty()
            || self.drafts.len() > 256
            || !storage::plain(&self.root)
            || !self.root.is_dir()
        {
            return Err("原稿と本体のフォルダを確認してください。".into());
        }
        if !self.log.parent().is_some_and(storage::plain)
            || !matches!(fs::symlink_metadata(&self.log),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return Err("ログを新規作成できません。".into());
        }
        let mut files = self.drafts.iter().collect::<Vec<_>>();
        if let Some((player, config)) = &self.game {
            files.extend([player, config]);
        }
        for (path, stamp) in files {
            if !script(path) || storage::folder_info(path).map_err(|_| CHANGED)?.0 != *stamp {
                return Err(CHANGED.into());
            }
        }
        for path in [&self.root, &self.log]
            .into_iter()
            .chain(self.drafts.iter().map(|d| &d.0))
            .chain(self.game.iter().flat_map(|(p, c)| [&p.0, &c.0]))
        {
            if !path.is_absolute()
                || path.to_str().is_none_or(|s| {
                    s.encode_utf16().count() >= 260 || s.chars().any(char::is_control)
                })
            {
                return Err("パスの長さと形式を確認してください。".into());
            }
        }
        Ok(())
    }

    fn event(&self) -> String {
        format!("Local\\dnh-run-{}", self.id)
    }

    fn command(&self, stage: Option<&crate::stage::Stage>, diagnostics: bool) -> Command {
        let mut cmd = Command::new(self.root.join("th_dnh.exe"));
        cmd.current_dir(&self.root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if diagnostics {
            cmd.arg("--diagnostics=2");
        }
        if self.game.is_none() {
            cmd.arg("--check");
        }
        cmd.arg("--script")
            .arg(stage.map_or(&self.drafts[0].0, |s| &s.aliases[0].0));
        if let Some((player, _)) = &self.game {
            cmd.arg("--player")
                .arg(stage.and_then(|s| s.player.as_ref()).unwrap_or(&player.0));
        }
        cmd.arg("--workdir").arg(&self.root);
        if let Some((_, config)) = &self.game {
            cmd.arg("--config").arg(&config.0);
        }
        cmd.arg("--log").arg(&self.log);
        if self.game.is_some() {
            cmd.arg("--stop-event").arg(self.event());
        }
        cmd
    }

    #[cfg(test)]
    pub fn start(&self, confirm: impl FnOnce(&str) -> bool) -> Result<Active> {
        self.start_for(None, confirm)
    }
    #[cfg(test)]
    pub fn start_for(
        &self,
        selected: Option<&str>,
        confirm: impl FnOnce(&str) -> bool,
    ) -> Result<Active> {
        self.start_with(selected, None, confirm)
    }

    pub fn start_with(
        &self,
        selected: Option<&str>,
        diagnostic: Option<&str>,
        confirm: impl FnOnce(&str) -> bool,
    ) -> Result<Active> {
        self.verify()?;
        engine::authorize(
            &self.root,
            self.game.is_none(),
            selected,
            diagnostic,
            confirm,
            |syntax| {
                let event = if self.game.is_some() {
                    Some(StopEvent::new(&self.event())?)
                } else {
                    None
                };
                self.verify()?;
                let mut snapshot = diagnostic.map(|_| crate::linked::Snapshot::default());
                let stage = crate::stage::Stage::prepare_scoped(self, syntax, snapshot.as_mut())?;
                self.verify()?;
                let child = self
                    .command(stage.as_ref(), diagnostic.is_some())
                    .spawn()
                    .map_err(|_| "本体の起動に失敗しました。")?;
                Ok(Active {
                    snapshot,
                    stage,
                    id: self.id.clone(),
                    child,
                    event,
                    signalled: false,
                    log: self.log.clone(),
                    cursor: Cursor::default(),
                    failed: false,
                })
            },
        )
    }
}

#[cfg(windows)]
struct StopEvent(std::os::windows::io::OwnedHandle);
#[cfg(windows)]
impl StopEvent {
    fn new(name: &str) -> Result<Self> {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::{
            Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
            System::Threading::CreateEventW,
        };
        let wide: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
        // Non-inheritable manual-reset event, initially unsignalled. Never reuse an existing event.
        unsafe {
            windows_sys::Win32::Foundation::SetLastError(0);
        }
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, wide.as_ptr()) };
        if handle.is_null() {
            return Err("停止イベントを作成できません。".into());
        }
        let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let event = Self(unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(handle) });
        if exists {
            return Err("停止イベントの名前が重複しています。".into());
        }
        Ok(event)
    }
    fn signal(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        unsafe { windows_sys::Win32::System::Threading::SetEvent(self.0.as_raw_handle()) != 0 }
    }
}

#[cfg(all(test, unix))]
struct StopEvent;
#[cfg(all(test, unix))]
impl StopEvent {
    fn new(_: &str) -> Result<Self> {
        Ok(Self)
    }
    fn signal(&self) -> bool {
        true
    }
}

// Separate from registered scripts and from the latest process's diagnostic scope.
#[derive(Default)]
pub struct ManualLog {
    generation: u32,
    selected: Option<(PathBuf, Cursor, File)>,
}
impl ManualLog {
    pub fn select(&mut self, path: PathBuf) -> Result<(u32, String)> {
        let bad = "ローカルの通常の .jsonl ファイルを選択してください。";
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
            || !crate::linked::local(&path)
            || !storage::plain(&path)
            || !path.is_file()
        {
            return Err(bad.into());
        }
        let file = open_log(&path).map_err(|_| bad)?;
        let (identity, single) = storage::identity(&file)?;
        if !single {
            return Err(bad.into());
        }
        if file.metadata().map_err(|_| bad)?.len() > storage::LIMIT as u64 {
            return Err("ログは 4 MiB までです。".into());
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(bad)?
            .to_owned();
        let cursor = Cursor {
            identity: Some(identity),
            bytes: Vec::new(),
        };
        self.generation = self.generation.checked_add(1).ok_or(bad)?;
        // Pin the identity across polls, allowing concurrent appends and replacement.
        self.selected = Some((path, cursor, file));
        Ok((self.generation, name))
    }
    pub fn close(&mut self, id: u32) {
        if id == self.generation {
            self.selected = None
        }
    }
    pub fn poll(&mut self, id: u32) -> Result<Vec<u8>> {
        let Some((path, cursor, _)) = self.selected.as_mut().filter(|_| self.generation == id)
        else {
            return Err("ログの追記表示は終了しました。".into());
        };
        let result = if engine::local_drive(path) {
            cursor.read(path)
        } else {
            Err("ローカルドライブを確認してください。".into())
        };
        if result.is_err() {
            self.close(id)
        }
        result
    }
}

fn open_log(path: &Path) -> std::io::Result<File> {
    let mut options = File::options();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    options.read(true).open(path)
}

#[derive(Default)]
struct Cursor {
    identity: Option<String>,
    bytes: Vec<u8>,
}
impl Cursor {
    fn read(&mut self, path: &Path) -> Result<Vec<u8>> {
        let bad = "ログが変更されたか読み取れません。";
        if !path.try_exists().map_err(|_| bad)? && self.identity.is_none() {
            return Ok(vec![]);
        }
        if !storage::plain(path) || !path.is_file() {
            return Err(bad.into());
        }
        let file = open_log(path).map_err(|_| bad)?;
        let (identity, single) = storage::identity(&file)?;
        if !single || self.identity.as_ref().is_some_and(|id| *id != identity) {
            return Err(bad.into());
        }
        let mut next = Vec::new();
        file.take(storage::LIMIT as u64 + 1)
            .read_to_end(&mut next)
            .map_err(|_| bad)?;
        if next.len() > storage::LIMIT || !next.starts_with(&self.bytes) {
            return Err(bad.into());
        }
        let delta = next[self.bytes.len()..].to_vec();
        self.bytes = next;
        self.identity = Some(identity);
        Ok(delta)
    }
}

pub struct Active {
    pub snapshot: Option<crate::linked::Snapshot>,
    pub stage: Option<crate::stage::Stage>,
    pub id: String,
    child: Child,
    event: Option<StopEvent>,
    signalled: bool,
    log: PathBuf,
    cursor: Cursor,
    failed: bool,
}
pub type Update = (Vec<u8>, bool, bool, bool, Option<i32>);
impl Active {
    pub fn stop(&mut self, id: &str) -> bool {
        if self.id != id || self.signalled || !matches!(self.child.try_wait(), Ok(None)) {
            return false;
        }
        let Some(event) = self.event.as_ref() else {
            return false;
        };
        self.signalled = true;
        event.signal()
    }
    pub fn poll(&mut self, id: &str) -> Result<Update> {
        if id != self.id {
            return Err("実行 ID が一致しません。".into());
        }
        let exit = self
            .child
            .try_wait()
            .map_err(|_| "本体の終了を確認できません。")?;
        let mut bytes = vec![];
        if !self.failed {
            match self.cursor.read(&self.log) {
                Ok(delta) => bytes = delta,
                Err(_) => self.failed = true,
            }
        }
        Ok((
            bytes,
            self.failed,
            self.cursor.identity.is_some(),
            exit.is_some(),
            exit.and_then(|s| s.code()),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::fixture;

    fn input(path: PathBuf) -> Input {
        fs::write(&path, b"sample").unwrap();
        let stamp = storage::stamp(&path).unwrap();
        (path, stamp)
    }

    #[test]
    fn player_encodings_and_folder_scope() {
        let dir = fixture("players", "test");
        let base = dir.0.join("script/player");
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::write(base.join("utf.txt"), "\u{feff}#東方弾幕風[Player]").unwrap();
        fs::write(
            base.join("sub/cp.dat"),
            b"#\x93\x8c\x95\xfb\x92\x65\x96\x8b\x95\x97[ Player ]",
        )
        .unwrap();
        let utf16: Vec<u8> = "\u{feff}#TouhouDanmakufu [player]"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        fs::write(base.join("w.dnh"), utf16).unwrap();
        fs::write(base.join("enemy.txt"), "#東方弾幕風[Single]").unwrap();
        fs::write(base.join("other.txt"), "// #TouhouDanmakufu[Player]").unwrap();
        fs::write(
            base.join("late.txt"),
            format!("{}\n#東方弾幕風[Player]", " ".repeat(4096)),
        )
        .unwrap();
        fs::write(dir.0.join("outside.txt"), "#東方弾幕風[Player]").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&dir.0, base.join("cycle")).unwrap();
        let config = input(dir.0.join("config.dat"));
        let found = discover(&dir.0);
        assert_eq!(found.players.len(), 3);
        assert_eq!(found.config, Some(config));
        assert_eq!(found.partial, cfg!(unix));
    }

    #[test]
    fn manual_log_only_current_selection_can_poll_or_close() {
        use std::io::Write;
        let dir = fixture("manual-log", "test");
        let path = dir.0.join("手動.JSONL");
        fs::write(&path, b"").unwrap();
        let mut log = ManualLog::default();
        let (first, name) = log.select(path.clone()).unwrap();
        assert_eq!(name, "手動.JSONL");
        assert!(log.poll(first).unwrap().is_empty());
        let mut writer = File::options().append(true).open(&path).unwrap();
        writer.write_all(b"abc").unwrap();
        assert_eq!(log.poll(first).unwrap(), b"abc");
        assert!(log.poll(first).unwrap().is_empty());
        writer.write_all(b"def").unwrap();
        assert_eq!(log.poll(first).unwrap(), b"def");
        drop(writer);
        let (next, _) = log.select(path.clone()).unwrap();
        assert_ne!(first, next);
        log.close(first);
        assert!(log.poll(first).is_err());
        assert_eq!(log.poll(next).unwrap(), b"abcdef");
        log.close(next);
        assert!(log.poll(next).is_err());
    }

    #[test]
    fn manual_log_rejects_substitution_rewrites_and_overflow() {
        let dir = fixture("manual-changes", "test");
        let path = dir.0.join("run.jsonl");
        let mut log = ManualLog::default();
        assert!(log.select(dir.0.join("th_dnh.exe")).is_err());
        assert!(log.select(path.clone()).is_err());
        fs::write(&path, b"abcd").unwrap();
        let alias = dir.0.join("alias.jsonl");
        fs::hard_link(&path, &alias).unwrap();
        assert!(log.select(alias.clone()).is_err());
        fs::remove_file(&alias).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&path, &alias).unwrap();
            assert!(log.select(alias.clone()).is_err());
            fs::remove_file(&alias).unwrap();
        }
        let (id, _) = log.select(path.clone()).unwrap();
        fs::rename(&path, &alias).unwrap();
        fs::write(&path, b"abcd").unwrap();
        assert!(log.poll(id).is_err());
        assert!(log.selected.is_none());
        for replacement in [b"x".as_slice(), b"zzzz", b"changed"] {
            fs::write(&path, b"abcd").unwrap();
            let (id, _) = log.select(path.clone()).unwrap();
            log.poll(id).unwrap();
            fs::write(&path, replacement).unwrap();
            assert!(log.poll(id).is_err());
            fs::write(&path, b"abcd").unwrap();
            assert!(log.poll(id).is_err());
        }
        let (id, _) = log.select(path.clone()).unwrap();
        fs::write(&path, vec![b'a'; storage::LIMIT + 1]).unwrap();
        assert!(log.poll(id).is_err());
        assert!(log.select(path).is_err());
    }

    #[test]
    fn log_deltas_refuse_rewrites() {
        let dir = fixture("log", "test");
        let path = dir.0.join("test.jsonl");
        let mut cursor = Cursor::default();
        assert!(cursor.read(&path).unwrap().is_empty());
        fs::write(&path, b"one").unwrap();
        assert_eq!(cursor.read(&path).unwrap(), b"one");
        fs::write(&path, b"one two").unwrap();
        assert_eq!(cursor.read(&path).unwrap(), b" two");
        fs::write(&path, b"replacement").unwrap();
        assert!(cursor.read(&path).is_err());
        fs::remove_file(&path).unwrap();
        assert!(cursor.read(&path).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_event_is_manual_reset_and_isolated() {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;
        let name = format!("Local\\dnh-run-test-{}", std::process::id());
        let one = StopEvent::new(&name).unwrap();
        let other = StopEvent::new(&format!("{name}-2")).unwrap();
        assert!(StopEvent::new(&name).is_err());
        let wait = |event: &StopEvent| unsafe { WaitForSingleObject(event.0.as_raw_handle(), 0) };
        assert_eq!(wait(&one), 258);
        assert!(one.signal());
        assert_eq!(wait(&one), 0);
        assert_eq!(wait(&one), 0);
        assert_eq!(wait(&other), 258);
    }

    #[cfg(unix)]
    #[test]
    fn mock_engine_check_run_and_stop_scope() {
        let exe = r#"#!/bin/sh
if [ "$1" = "--editor-capabilities" ]; then
echo '{"protocol":1,"product":"th_dnh","buildId":"test","version":null,"commit":null,"dictionaryVersion":1,"logVersion":1,"checkVersion":1,"options":["--script","--player","--workdir","--config","--log","--stop-event"]}'
exit 0
fi
if [ "$1" = "--check" ]; then
[ "$#" = 7 ] && [ "$2" = "--script" ] && [ "$4" = "--workdir" ] && [ "$6" = "--log" ] || exit 2
case "$3" in
  *ph3-copy-0.txt) test -f "$3" || exit 3; echo 'temporary' > "$7" ;;
  *) echo 'checked' > "$7" ;;
esac
exit 0
fi
[ "$#" = 12 ] && [ "$1" = "--script" ] && [ "$3" = "--player" ] && [ "$5" = "--workdir" ] && [ "$7" = "--config" ] && [ "$9" = "--log" ] && [ "${11}" = "--stop-event" ] && [ "${12}" = 'Local\dnh-run-game' ] || exit 2
[ "$2" = "$PWD/ph3-game-0.txt" ] && [ "$4" = "$PWD/ph3-game-1.txt" ] && [ "$8" = "$PWD/config.dat" ] || exit 3
echo 'run' > "${10}"
sleep 0.4
exit 1
"#;
        let dir = fixture("session", exe);
        let root = &dir.0;
        let mut plan = Plan {
            texts: None,
            root: root.clone(),
            drafts: vec![input(root.join("原稿 A.txt"))],
            game: None,
            id: "check".into(),
            log: root.join("check.jsonl"),
        };
        assert!(plan.start(|_| false).is_err());
        assert!(!plan.log.exists());
        // Even a successful v1 query must not pass a generation 4 buffer
        // to the fake engine below, for either --check or actual runs.
        plan.texts = Some(vec!["#ScriptVersion[4]".into()]);
        for game in [
            None,
            Some((
                input(root.join("pilot.txt")),
                input(root.join("settings.dat")),
            )),
        ] {
            plan.game = game;
            assert!(plan
                .start(|_| true)
                .err()
                .unwrap()
                .contains("#ScriptVersion"));
            assert!(!plan.log.exists());
            assert!(!root.join("ph3-check-0.txt").exists());
        }
        plan.texts = None;
        plan.game = None;
        let mut check = plan.start(|_| true).unwrap();
        assert!(!check.stop("check"));
        check.child.wait().unwrap();
        assert_eq!(
            check.poll("check").unwrap(),
            (b"checked\n".to_vec(), false, true, true, Some(0))
        );
        assert!(plan.start(|_| panic!()).is_err());
        plan.texts = Some(vec!["編集中".into()]);
        plan.log = root.join("copy.jsonl");
        plan.id = "copy".into();
        assert!(plan.start(|_| false).is_err());
        assert!(!root.join("ph3-copy-0.txt").exists());
        let mut temporary = plan.start(|_| true).unwrap();
        temporary.child.wait().unwrap();
        assert_eq!(temporary.poll("copy").unwrap().0, b"temporary\n");
        assert!(root.join("ph3-copy-0.txt").exists());
        drop(temporary);
        assert!(!root.join("ph3-copy-0.txt").exists());
        assert_eq!(fs::read(&plan.drafts[0].0).unwrap(), b"sample");
        plan.game = Some((
            input(root.join("player.dnh")),
            input(root.join("config.dat")),
        ));
        plan.texts.as_mut().unwrap()[0] = "#include \"./lib.txt\"".into();
        fs::write(root.join("lib.txt"), "日本語").unwrap();
        plan.log = root.join("game.jsonl");
        plan.id = "game".to_owned();
        let mut game = plan.start(|_| true).unwrap();
        let staged = game.stage.as_ref().unwrap();
        assert_eq!(staged.aliases.len(), 3);
        assert_eq!(
            staged.player.as_ref().unwrap(),
            &root.join("ph3-game-1.txt")
        );
        assert!(!game.stop("other"));
        assert!(game.poll("other").is_err());
        assert!(game.stop("game"));
        assert!(!game.stop("game"));
        game.child.wait().unwrap();
        assert_eq!(
            game.poll("game").unwrap(),
            (b"run\n".to_vec(), false, true, true, Some(1))
        );
        plan.log = root.join("changed.jsonl");
        assert!(plan
            .start(|_| {
                fs::write(root.join("config.dat"), b"changed").unwrap();
                true
            })
            .is_err());
        assert!(!plan.log.exists());
    }
}
