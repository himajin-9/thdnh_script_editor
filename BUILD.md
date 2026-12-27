# Windows 版をソースからビルドする

通常の利用にはリリースの ZIP を使ってください。以下はソースを変更する方向けです。Node.js 24、Rust（確認版 1.94.0）、Windows 11 x64、Visual Studio の C++ ビルドツール、Windows SDK、Evergreen WebView2 Runtime を用意します。初回の依存取得にはインターネット接続が必要です。

PowerShell で次を実行します。

```powershell
cd prototype
$env:ELECTRON_SKIP_BINARY_DOWNLOAD = "1"
npm ci
rustup target add x86_64-pc-windows-msvc
npm run tauri
```

出力は `src-tauri/target/x86_64-pc-windows-msvc/release/ph3-editor.exe` です。Windows 版の版番号は Cargo.toml と tauri.conf.json にあります。package.json の版はブラウザ版です。旧ホスト関連の開発用依存は Windows 版に同梱しません。

配布用は GNU ターゲットでビルドします。MinGW-w64 と x86_64-pc-windows-gnu ターゲットを用意し、prototype で次を実行します。

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
node node_modules/typescript/bin/tsc
node build.mjs --tauri
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-gnu --features tauri/custom-protocol
```

GNU 版では同じバージョンの webview2-com-sys に付属する x64 の WebView2Loader.dll を実行ファイルの隣に配置します。再配布時は各依存関係、SDK、ランタイム例外のライセンス条件を確認し、必要な通知を添付してください。
