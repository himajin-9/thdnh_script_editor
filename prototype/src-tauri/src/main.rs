#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod copy;
#[cfg(windows)]
mod engine;
#[cfg(windows)]
mod folder;
#[cfg(windows)]
mod linked;
#[cfg(windows)]
mod output;
#[cfg(windows)]
mod runtime;
#[cfg(windows)]
mod session;
#[cfg(windows)]
mod stage;
#[cfg(windows)]
mod storage;
#[cfg(windows)]
mod windows;

fn main() {
    #[cfg(windows)]
    if !windows::runtime_ready() {
        return;
    }

    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder
        .manage(windows::Documents::default())
        .on_window_event(|window, event| {
            use tauri::Manager;
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<windows::Documents>().running() {
                    api.prevent_close();
                    windows::alert("本体連携の処理が終了してから閉じてください。");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            windows::save_new_copy,
            windows::export_analysis,
            windows::open_document,
            windows::choose_folder,
            windows::choose_log,
            windows::poll_log,
            windows::close_log,
            windows::choose_engine,
            windows::inspect_engine,
            windows::discover_inputs,
            windows::choose_input,
            windows::start_run,
            windows::poll_run,
            windows::stop_run,
            windows::diagnostic_source,
            windows::engine_history,
            windows::remember_engine,
            windows::scan_folder,
            windows::folder_bytes,
            windows::document_stamp,
            windows::reload_document,
            windows::overwrite_document
        ]);

    let result = builder
        .setup(|app| {
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(|url| {
                    matches!(
                        url.as_str(),
                        "http://tauri.localhost/"
                            | "http://tauri.localhost/index.html"
                            | "tauri://localhost/"
                            | "tauri://localhost/index.html"
                    )
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_document_title_changed(|window, title| {
                    if title == "弾幕風 ph3 · 編集可能" {
                        let _ = window.set_title(&title);
                    }
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(error) = result {
        #[cfg(windows)]
        windows::alert("起動できません。Evergreen WebView2 Runtime の導入状態を確認してください。\nhttps://developer.microsoft.com/microsoft-edge/webview2/");
        eprintln!("{error}");
        std::process::exit(1);
    }
}
