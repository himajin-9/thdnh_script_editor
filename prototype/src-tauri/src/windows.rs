use crate::storage;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, State};
use windows_sys::Win32::UI::{
    Controls::Dialogs::*,
    WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK},
};

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

pub fn alert(message: &str) {
    // Both NUL-terminated buffers live until the synchronous dialog returns.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            wide(message).as_ptr(),
            wide("Ph3 Editor").as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

pub fn runtime_ready() -> bool {
    if std::env::var_os("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER").is_some() {
        alert("固定版の指定を解除してから、既設の Evergreen WebView2 で起動してください。");
        return false;
    }
    // Process-local, before starting any threads. Use the same channel for lookup and creation.
    let (key, channel) = crate::runtime::EVERGREEN;
    std::env::set_var(key, channel);
    let reason = match tauri::webview_version() {
        Ok(version) if crate::runtime::stable_version(&version) => return true,
        Ok(version) => format!("通常版のバージョンを確認できませんでした（{version}）。"),
        Err(error) => format!("バージョン照会に失敗しました（{error}）。"),
    };
    alert(&format!(
        "Evergreen WebView2 Runtime を確認できません。\n{reason}\nMicrosoft 公式サイト https://developer.microsoft.com/microsoft-edge/webview2/\nCtrl+C でこの案内をコピーできます。"
    ));
    false
}

#[tauri::command]
pub fn save_new_copy(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    request: Request<'_>,
) -> ResultOf<Option<(String, String, String)>> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("原稿データが不正です。");
    };
    let output = crate::output::Output::parse(body, false)?;
    let Some(path) = pick(&window, Picker::Copy)? else {
        return Ok(None);
    };
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("ファイル名を確認してください。")?
        .to_owned();
    let stamp = output.save(&path, |id| docs.path(id))?;
    Ok(Some((docs.register(path), stamp, name)))
}

#[tauri::command]
pub fn export_analysis(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    request: Request<'_>,
) -> ResultOf<bool> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("解析データが不正です。");
    };
    let output = crate::output::Output::parse(body, true)?;
    let Some(path) = pick(&window, Picker::Analysis)? else {
        return Ok(false);
    };
    output.save(&path, |id| docs.path(id))?;
    Ok(true)
}

enum Picker<'a> {
    Copy,
    Analysis,
    Backup(&'a Path),
    Script(&'a str),
    Config,
    Log,
}
fn pick(
    window: &tauri::WebviewWindow,
    picker: Picker<'_>,
) -> Result<Option<PathBuf>, &'static str> {
    let save = matches!(picker, Picker::Copy | Picker::Analysis);
    let mut buffer = wide(match picker {
        Picker::Copy => "script-copy.txt",
        Picker::Analysis => "ph3-analysis.txt",
        _ => "",
    });
    buffer.resize(32768, 0);
    let (filter, title, initial) = match picker {
        Picker::Copy => (
            wide("テキスト (*.txt)\0*.txt\0"),
            wide("新しいコピーを保存（既存ファイルは指定できません）"),
            None,
        ),
        Picker::Analysis => (
            wide("解析用テキスト (*.txt)\0*.txt\0"),
            wide("解析用テキストを新規保存（上書き不可）"),
            None,
        ),
        Picker::Backup(dir) => (
            wide("バックアップ (*.bak)\0*.bak\0"),
            wide("別の原稿としてバックアップを開く"),
            dir.to_str().map(wide),
        ),
        Picker::Script(title) => (
            wide("原稿 (*.txt, *.dnh, *.dat)\0*.txt;*.dnh;*.dat\0"),
            wide(title),
            None,
        ),
        Picker::Config => (
            wide("本体の設定 (config.dat)\0config.dat\0設定データ (*.dat)\0*.dat\0すべてのファイル (*.*)\0*.*\0"),
            wide("本体の config.exe で保存した設定ファイル（config.dat）を選択"),
            None,
        ),
        Picker::Log => (
            wide("実行ログ (*.jsonl)\0*.jsonl\0"),
            wide("追記を表示するログを選択"),
            None,
        ),
    };
    let ext = wide("txt");
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: window.hwnd().map_err(|_| "ウィンドウを取得できません。")?.0,
        lpstrFilter: filter.as_ptr(),
        lpstrTitle: title.as_ptr(),
        lpstrDefExt: if save { ext.as_ptr() } else { std::ptr::null() },
        lpstrInitialDir: initial.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        Flags: (if save { 0 } else { OFN_FILEMUSTEXIST })
            | OFN_EXPLORER
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_NOTESTFILECREATE
            | OFN_NODEREFERENCELINKS,
        ..Default::default()
    };
    // The dialog alone supplies the destination. Keep all buffers alive through the call.
    if unsafe {
        if save {
            GetSaveFileNameW(&mut dialog)
        } else {
            GetOpenFileNameW(&mut dialog)
        }
    } == 0
    {
        return if unsafe { CommDlgExtendedError() } == 0 {
            Ok(None)
        } else {
            Err("ファイルを選択できません。")
        };
    }
    let invalid = "ローカルドライブの通常のファイルを指定してください。";
    let end = buffer.iter().position(|&c| c == 0).ok_or(invalid)?;
    let name = String::from_utf16(&buffer[..end]).map_err(|_| invalid)?;
    let path = Path::new(&name);
    if !path.is_absolute() || !name.as_bytes()[0].is_ascii_alphabetic() || name[2..].contains(':') {
        return Err(invalid);
    }
    Ok(Some(path.to_owned()))
}

#[derive(Default)]
struct Registry {
    paths: Vec<PathBuf>,
    indices: std::collections::HashMap<PathBuf, usize>,
}

#[derive(Default)]
pub struct Documents {
    registry: Mutex<Registry>,
    manual: std::sync::Arc<Mutex<crate::session::ManualLog>>,
    diagnostics: std::sync::Arc<Mutex<Option<crate::linked::Diagnostics>>>,
    pending: Mutex<Option<PathBuf>>,
    engines: Mutex<crate::engine::Candidates>,
    checking: std::sync::Arc<Mutex<()>>,
    active: std::sync::Arc<Mutex<Option<crate::session::Active>>>,
}
type ResultOf<T> = Result<T, &'static str>;
type Source = (String, String, String, Vec<u8>);

impl Documents {
    fn path(&self, id: &str) -> ResultOf<PathBuf> {
        let index = id.parse::<usize>().map_err(|_| "未登録の原稿です。")?;
        self.registry
            .lock()
            .unwrap()
            .paths
            .get(index)
            .cloned()
            .ok_or("未登録の原稿です。")
    }
    fn register(&self, path: PathBuf) -> String {
        let mut registry = self.registry.lock().unwrap();
        if let Some(index) = registry.indices.get(&path) {
            return index.to_string();
        }
        let index = registry.paths.len();
        registry.indices.insert(path.clone(), index);
        registry.paths.push(path);
        index.to_string()
    }
}

fn history(window: &tauri::WebviewWindow) -> ResultOf<PathBuf> {
    Ok(window
        .path()
        .app_local_data_dir()
        .map_err(|_| "保存履歴を利用できません。")?
        .join("history"))
}

#[tauri::command]
pub fn open_document(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    backup: bool,
) -> ResultOf<Option<Source>> {
    let dir = history(&window)?;
    let Some(path) = pick(
        &window,
        if backup {
            Picker::Backup(&dir)
        } else {
            Picker::Script("原稿を開く")
        },
    )?
    else {
        return Ok(None);
    };
    let allowed: &[&str] = if backup {
        &["bak"]
    } else {
        &["txt", "dnh", "dat"]
    };
    if !path
        .extension()
        .is_some_and(|ext| allowed.iter().any(|s| ext.eq_ignore_ascii_case(s)))
    {
        return Err("対応する拡張子のファイルを選択してください。");
    }
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    let (stamp, bytes) = storage::read(&path)?;
    let id = if backup {
        String::new()
    } else {
        docs.register(path)
    };
    Ok(Some((id, stamp, name, bytes)))
}

#[tauri::command]
pub fn document_stamp(docs: State<Documents>, id: String) -> ResultOf<String> {
    let path = docs.path(&id)?;
    Ok(match storage::stamp(&path) {
        Ok(stamp) => stamp,
        Err(_) if matches!(path.try_exists(), Ok(false)) => "missing".to_owned(),
        Err(_) => "error".to_owned(),
    })
}

#[tauri::command]
pub fn reload_document(docs: State<Documents>, id: String) -> ResultOf<(String, Vec<u8>)> {
    storage::read(&docs.path(&id)?)
}

#[tauri::command]
pub fn overwrite_document(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    request: Request<'_>,
) -> ResultOf<(String, bool)> {
    let invalid = "保存データが不正です。";
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or(invalid)
    };
    let path = docs.path(header("document-id")?)?;
    let expected = header("document-stamp")?;
    let keep = header("history-limit")?.parse().map_err(|_| invalid)?;
    let length = header("original-length")?.parse().map_err(|_| invalid)?;
    let InvokeBody::Raw(body) = request.body() else {
        return Err(invalid);
    };
    let (original, bytes) = body.split_at_checked(length).ok_or(invalid)?;
    let key = Sha256::digest(path.as_os_str().as_encoded_bytes());
    let name: String = path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .chars()
        .take(48)
        .collect();
    let key: String = key.iter().map(|b| format!("{b:02x}")).collect();
    let dir = history(&window)?.join(format!("{name}-{key}"));
    storage::overwrite(&path, expected, original, bytes, &dir, keep)
}

// Show the COM dialog on the WebView UI thread. Only a successful selection
// can create a pending scan, and the renderer cannot supply or edit the path.
#[tauri::command]
pub fn choose_folder(window: tauri::WebviewWindow, docs: State<Documents>) -> ResultOf<bool> {
    *docs.pending.lock().unwrap() = None;
    let Some(root) = pick_directory(&window)? else {
        return Ok(false);
    };
    *docs.pending.lock().unwrap() = Some(root);
    Ok(true)
}

fn pick_directory(window: &tauri::WebviewWindow) -> ResultOf<Option<PathBuf>> {
    use ::windows::Win32::{
        System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
        UI::Shell::{
            FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST,
            FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
        },
    };
    let err = "フォルダを選択できません。";
    let owner = window.hwnd().map_err(|_| err)?;
    // The owner is live through Show. GetDisplayName returns COM-allocated UTF-16.
    let path = unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(|_| err)?;
        dialog
            .SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
            .map_err(|_| err)?;
        if let Err(e) = dialog.Show(Some(owner)) {
            if e.code().0 as u32 == 0x800704c7 {
                return Ok(None);
            }
            return Err(err);
        }
        let ptr = dialog
            .GetResult()
            .and_then(|v| v.GetDisplayName(SIGDN_FILESYSPATH))
            .map_err(|_| err)?;
        let name = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        name.map_err(|_| err)?
    };
    if !Path::new(&path).is_absolute()
        || !path.as_bytes()[0].is_ascii_alphabetic()
        || path[2..].contains(':')
    {
        return Err("ドライブ上の通常のフォルダを指定してください。");
    }
    Ok(Some(path.into()))
}

type Candidate = (usize, String);

impl Documents {
    fn candidate(&self, root: &Path) -> Option<Candidate> {
        let exe = root.join("th_dnh.exe");
        if root.file_name().is_none()
            || !crate::engine::local_drive(root)
            || !storage::plain(&exe)
            || !exe.is_file()
        {
            return None;
        }
        let id = self.engines.lock().unwrap().register(root);
        Some((id, root.to_string_lossy().into_owned()))
    }
}

#[tauri::command]
pub fn choose_engine(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
) -> ResultOf<Option<Candidate>> {
    let Some(root) = pick_directory(&window)? else {
        return Ok(None);
    };
    docs.candidate(&root)
        .map(Some)
        .ok_or("th_dnh.exe が直下にある本体フォルダを選んでください。")
}

#[tauri::command]
pub async fn inspect_engine(
    window: tauri::WebviewWindow,
    docs: State<'_, Documents>,
    id: usize,
    probe: bool,
    diagnostics: Option<bool>,
) -> Result<(String, Option<String>, Option<String>), String> {
    let root = docs
        .engines
        .lock()
        .unwrap()
        .resolve(id)
        .ok_or("本体フォルダを選んでください。")?;
    let checking = docs.checking.clone();
    let active = docs.active.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = checking.try_lock().map_err(|_| "本体を確認中です。")?;
        if active.lock().unwrap().is_some() {
            return Err("本体を実行中です。".into());
        }
        let extended = diagnostics.unwrap_or(false);
        crate::engine::report_for(&root, probe, extended, |hash| {
            confirm_query(&window, &root, hash, extended)
        })
    })
    .await
    .map_err(|_| "照合を中止しました。".to_owned())?
}

fn confirm_query(
    window: &tauri::WebviewWindow,
    root: &Path,
    hash: &str,
    diagnostics: bool,
) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
    };
    let Ok(owner) = window.hwnd() else {
        return false;
    };
    let exe = root.join("th_dnh.exe");
    let extra = if diagnostics {
        "\n診断 2 の専用情報も照合し、一致した場合に限り --diagnostics=2 を別に照会します。"
    } else {
        ""
    };
    let message=wide(&format!(
        "信頼できる本体を起動して連携機能を照会しますか？\n配布元の保証はありません。原稿は渡しません。\n--editor-capabilities で照会し、対応本体と両辞書が一致した場合だけ --generations=1 を付けて追加照会します。{extra}\n\n{}\nSHA-256 {hash}",
        exe.display()
    ));
    // Native modal confirmation, default No. The buffers outlive MessageBoxW.
    let answer = unsafe {
        MessageBoxW(
            owner.0,
            message.as_ptr(),
            wide("Ph3 Editor 本体照会").as_ptr(),
            MB_ICONWARNING | MB_YESNO | MB_DEFBUTTON2,
        )
    };
    answer == IDYES && window.hwnd().is_ok()
}

type Folder = (
    String,
    Vec<(String, String, String, u64)>,
    usize,
    Option<Candidate>,
);
#[tauri::command]
pub async fn scan_folder(docs: State<'_, Documents>) -> ResultOf<Folder> {
    let root = docs
        .pending
        .lock()
        .unwrap()
        .take()
        .ok_or("フォルダを選択してください。")?;
    let (root, listing) = tauri::async_runtime::spawn_blocking(move || {
        crate::folder::scan(&root).map(|listing| (root, listing))
    })
    .await
    .map_err(|_| "走査を中止しました。")??;
    let rows = listing
        .entries
        .into_iter()
        .map(|e| (e.relative, docs.register(e.path), e.stamp, e.size))
        .collect();
    Ok((
        root.to_string_lossy().replace('\\', "/"),
        rows,
        listing.skipped,
        docs.candidate(&root),
    ))
}

#[tauri::command]
pub async fn folder_bytes(
    docs: State<'_, Documents>,
    id: String,
    stamp: String,
) -> ResultOf<tauri::ipc::Response> {
    let path = docs.path(&id)?;
    let max = crate::folder::limit(&path).ok_or("対象外のファイルです。")?;
    let (now, bytes) =
        tauri::async_runtime::spawn_blocking(move || storage::read_limited(&path, max))
            .await
            .map_err(|_| "読込を中止しました。")??;
    if now != stamp {
        return Err(storage::CONFLICT);
    }
    Ok(tauri::ipc::Response::new(bytes))
}

impl Documents {
    pub fn running(&self) -> bool {
        let Ok(_guard) = self.checking.try_lock() else {
            return true;
        };
        self.active.try_lock().map_or(true, |a| a.is_some())
    }
}

type Registered = (String, String);
type Options = (Vec<(String, String, String)>, Option<Registered>, bool);

#[tauri::command]
pub async fn discover_inputs(docs: State<'_, Documents>, id: usize) -> ResultOf<Options> {
    let root = docs
        .engines
        .lock()
        .unwrap()
        .resolve(id)
        .ok_or("本体フォルダを選択してください。")?;
    if !crate::engine::local_drive(&root) {
        return Err("ローカルドライブの本体を選択してください。");
    }
    let base = root.join("script").join("player");
    let found = tauri::async_runtime::spawn_blocking(move || crate::session::discover(&root))
        .await
        .map_err(|_| "自機を検索できません。")?;
    let players = found
        .players
        .into_iter()
        .filter_map(|(path, stamp)| {
            let name = path.strip_prefix(&base).ok()?.to_str()?.to_owned();
            Some((docs.register(path), stamp, name))
        })
        .collect();
    Ok((
        players,
        found
            .config
            .map(|(path, stamp)| (docs.register(path), stamp)),
        found.partial,
    ))
}

#[tauri::command]
pub fn choose_input(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    player: bool,
) -> ResultOf<Option<Registered>> {
    let picker = if player {
        Picker::Script("自機スクリプトを選択")
    } else {
        Picker::Config
    };
    let Some(path) = pick(&window, picker)? else {
        return Ok(None);
    };
    let (stamp, _) = storage::folder_info(&path)?;
    Ok(Some((docs.register(path), stamp)))
}

fn confirm_launch(
    window: &tauri::WebviewWindow,
    plan: &crate::session::Plan,
    hash: &str,
    diagnostics: bool,
) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
    };
    let Ok(owner) = window.hwnd() else {
        return false;
    };
    let (action, inputs) = if let Some((player, config)) = &plan.game {
        (
            "実行",
            format!("自機　{}\n設定　{}", player.0.display(), config.0.display()),
        )
    } else {
        ("静的検査", "ユーザー処理は実行しません。".to_owned())
    };
    let exe = plan.root.join("th_dnh.exe");
    let log_mode = if diagnostics {
        "診断 2（--diagnostics=2）を再照会し、一致しなければ中止します。\n"
    } else {
        ""
    };
    let mode = if plan.texts.is_some() {
        "開いている原稿の編集内容、自機（実行時）、include 先を各原本と同じ場所に UTF-16LE の一時ファイルとして作成します。原稿は上書きしません。終了後に削除します。\n一時コピーを"
    } else {
        "保存済み原稿・自機（実行時）・include 先の世代を確認して、保存済み原稿を"
    };
    let message=wide(&format!(
        "{log_mode}本体に照会し、{mode}{action}しますか？\n配布元は保証されません。信頼できる本体と原稿だけを選んでください。\n\n本体　{}\nSHA-256 {hash}\n原稿　{}\n{inputs}\n作業先　{}\nログ　{}",
        exe.display(),plan.drafts[0].0.display(),plan.root.display(),plan.log.display()));
    // Buffers remain alive throughout the modal call. No is the default.
    let answer = unsafe {
        MessageBoxW(
            owner.0,
            message.as_ptr(),
            wide("Ph3 Editor 本体連携").as_ptr(),
            MB_ICONWARNING | MB_YESNO | MB_DEFBUTTON2,
        )
    };
    answer == IDYES && window.hwnd().is_ok()
}

#[tauri::command]
pub async fn start_run(
    window: tauri::WebviewWindow,
    docs: State<'_, Documents>,
    id: usize,
    drafts: Vec<Registered>,
    texts: Option<Vec<String>>,
    generation_hash: Option<String>,
    diagnostic_hash: Option<String>,
    check: bool,
    game: Option<(Registered, Registered)>,
) -> Result<(String, String, Vec<(PathBuf, PathBuf)>), String> {
    let root = docs
        .engines
        .lock()
        .unwrap()
        .resolve(id)
        .ok_or("本体フォルダを選択してください。")?;
    if drafts.is_empty() || drafts.len() > 256 || check != game.is_none() {
        return Err("実行条件が不正です。".into());
    }
    let resolve = |(key, stamp): Registered| -> ResultOf<crate::session::Input> {
        Ok((docs.path(&key)?, stamp))
    };
    let drafts = drafts
        .into_iter()
        .map(resolve)
        .collect::<ResultOf<Vec<_>>>()?;
    let game = match game {
        Some((p, c)) => Some((resolve(p)?, resolve(c)?)),
        None => None,
    };
    let diagnostics = docs.diagnostics.clone();
    let runs = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "ログの保存先を取得できません。")?
        .join("runs");
    let checking = docs.checking.clone();
    let active = docs.active.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = checking.try_lock().map_err(|_| "本体連携の処理中です。")?;
        if active.lock().unwrap().is_some() {
            return Err("本体を実行中です。".to_owned());
        }
        std::fs::create_dir_all(&runs).map_err(|_| "ログフォルダを作成できません。")?;
        // CoCreateGuid writes a new GUID, no caller-controlled name is accepted.
        let uuid = unsafe { ::windows::Win32::System::Com::CoCreateGuid() }
            .map_err(|_| "実行 ID を作成できません。")?;
        let id = format!("{uuid:?}").to_ascii_lowercase();
        let log = runs.join(format!("{id}.jsonl"));
        let plan = crate::session::Plan {
            texts,
            root,
            drafts,
            game,
            id,
            log,
        };
        let mut child = plan.start_with(
            generation_hash.as_deref(),
            diagnostic_hash.as_deref(),
            |hash| confirm_launch(&window, &plan, hash, diagnostic_hash.is_some()),
        )?;
        let mut state = active.lock().unwrap();
        let aliases = child
            .stage
            .as_ref()
            .map(|s| s.aliases.clone())
            .unwrap_or_default();
        let mut diag = crate::linked::Diagnostics::new(
            plan.id.clone(),
            plan.root.clone(),
            plan.drafts[0].0.clone(),
        );
        diag.snapshot = child.snapshot.take();
        diag.aliases = aliases.clone();
        *diagnostics.lock().unwrap() = Some(diag);
        *state = Some(child);
        Ok((plan.id, plan.log.to_string_lossy().into_owned(), aliases))
    })
    .await
    .map_err(|_| "本体の起動を中止しました。".to_owned())?
}

#[tauri::command]
pub fn stop_run(docs: State<Documents>, id: String) -> bool {
    docs.active
        .lock()
        .unwrap()
        .as_mut()
        .is_some_and(|a| a.stop(&id))
}

#[tauri::command]
pub async fn poll_run(
    docs: State<'_, Documents>,
    id: String,
) -> Result<crate::session::Update, String> {
    let diagnostics = docs.diagnostics.clone();
    let active = docs.active.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = active.lock().unwrap();
        let update = state.as_mut().ok_or("実行がありません。")?.poll(&id)?;
        let mut log = diagnostics.lock().unwrap();
        if update.1 {
            *log = None;
        } else if let Some(run) = log.as_mut() {
            run.update(&update.0);
            if update.3 {
                run.finish(update.4);
            }
        }
        if update.3 {
            *state = None;
        }
        Ok(update)
    })
    .await
    .map_err(|_| "ログを取得できません。".to_owned())?
}

#[tauri::command]
pub async fn diagnostic_source(
    docs: State<'_, Documents>,
    id: String,
    path: String,
) -> ResultOf<Option<(String, String, String, Vec<u8>, Option<String>)>> {
    let diagnostics = docs.diagnostics.clone();
    let Some((path, stamp, bytes, digest)) = tauri::async_runtime::spawn_blocking(move || {
        diagnostics.lock().ok()?.as_ref()?.read(&id, &path)
    })
    .await
    .map_err(|_| "診断元を取得できません。")?
    else {
        return Ok(None);
    };
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("ファイル名を取得できません。")?
        .to_owned();
    Ok(Some((docs.register(path), stamp, name, bytes, digest)))
}

fn engine_file(window: &tauri::WebviewWindow) -> ResultOf<PathBuf> {
    Ok(window
        .path()
        .app_local_data_dir()
        .map_err(|_| "本体履歴を利用できません。")?
        .join("run-folders.json"))
}

#[tauri::command]
pub fn engine_history(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
) -> ResultOf<crate::linked::List> {
    let file = engine_file(&window)?;
    Ok(docs.engines.lock().unwrap().restore(&file))
}

#[tauri::command]
pub fn remember_engine(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
    id: Option<usize>,
    player: Option<String>,
    remove: bool,
) -> ResultOf<()> {
    let file = engine_file(&window)?;
    let path = player.as_deref().map(|key| docs.path(key)).transpose()?;
    docs.engines
        .lock()
        .unwrap()
        .remember(&file, id, path.as_deref(), remove)
        .ok_or("本体の履歴を保存できませんでした。")
}

#[tauri::command]
pub fn choose_log(
    window: tauri::WebviewWindow,
    docs: State<Documents>,
) -> Result<Option<(u32, String)>, String> {
    let Some(path) = pick(&window, Picker::Log)? else {
        return Ok(None);
    };
    docs.manual.lock().unwrap().select(path).map(Some)
}

#[tauri::command]
pub async fn poll_log(docs: State<'_, Documents>, id: u32) -> Result<tauri::ipc::Response, String> {
    let manual = docs.manual.clone();
    let delta = tauri::async_runtime::spawn_blocking(move || manual.lock().unwrap().poll(id))
        .await
        .map_err(|_| "ログの読込を中止しました。")??;
    Ok(tauri::ipc::Response::new(delta))
}

#[tauri::command]
pub fn close_log(docs: State<Documents>, id: u32) {
    docs.manual.lock().unwrap().close(id);
}
