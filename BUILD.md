# ソースからビルドする

Reforge 2.0 対応の Windows 版は **GNU x64 クロスビルド**を採用しています。編集だけならビルドは不要です。導入と旧版への戻し方は [GUIDE.txt](GUIDE.txt) を参照してください。

## 共通の準備とブラウザ版

Debian 13 x64、Bash、Node.js 24、npm 11 の例です。新しく展開したソースのルートで始め、以降は同じシェルで順番に実行します。初回の依存取得には接続が必要です。

```bash
set -euo pipefail
root="$PWD"
cd prototype
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
npm ci --no-audit --no-fund
npm run build
```

ブラウザ版は `dist` の `index.html`、`editor.css`、`editor.js` を同じ場所に置きます。ロックには開発用ツールも含まれます。Electron の実行環境は使いません。

## Windows 11 x64 版

Linux 用の rustup、Rust 1.94.0、MinGW-w64 の x64 GCC・G++ 14（POSIX）、binutils（windres を含む）、jq を用意します。ソース、Cargo と rustup のパスには空白とカンマを避けます。`npm run tauri` は MSVC 固定なので、GNU 版は次のコマンドを使います。

```bash
rustup target add --toolchain 1.94.0 x86_64-pc-windows-gnu
export RUSTUP_TOOLCHAIN=1.94.0
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
unset RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
export TAURI_CONFIG='{"identifier":"dev.himajin9.ph3.local.e2"}'
node node_modules/typescript/bin/tsc
node build.mjs --tauri
cd src-tauri
export CARGO_TARGET_DIR="$PWD/target"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS="--remap-path-prefix=$root=editor --remap-path-prefix=$CARGO_HOME=cargo --remap-path-prefix=$RUSTUP_HOME=rustup -C strip=symbols -C link-arg=-Wl,--no-insert-timestamp"
cargo rustc --locked --release --target x86_64-pc-windows-gnu \
  --features tauri/custom-protocol --bin ph3-editor
```

型検査後に Windows 用の `dist-tauri` を作り直し、画面とワーカーを EXE に埋め込みます。次に `Cargo.lock` と同じ依存から Microsoft WebView2 SDK 1.0.3800.47 の x64 ローダーを探し、照合してから実行用の新しいフォルダーにコピーします。

```bash
manifest=$(cargo metadata --locked --format-version 1 \
  --filter-platform x86_64-pc-windows-gnu --features tauri/custom-protocol |
  jq -er '.packages[] | select(.name == "webview2-com-sys" and .version == "0.39.1") | .manifest_path')
loader="$(dirname "$manifest")/x64/WebView2Loader.dll"
printf '%s  %s\n' 86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5 "$loader" | sha256sum --check --strict
mkdir "$root/run-x64"
cp "$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release/ph3-editor.exe" "$root/run-x64/Ph3Editor.exe"
cp "$loader" "$root/run-x64/WebView2Loader.dll"
```

Windows では 2 ファイルを同じ場所に置き、既設の Evergreen WebView2 Runtime を使います。ローダーだけでは起動できません。警告や起動拒否があれば保護を変更せず中止してください。

## 設定と再配布

この例の `TAURI_CONFIG` はローカルビルド用です。`tauri.conf.json` の既定値は旧 Windows 版 1.1.0 と同じです。上書き指定を省略すると旧版の設定や下書きが混在し得ます。配布済みの EXE とも保存場所を分けてください。2.0.0 の配布用 GNU ビルドは同じ仕組みで ZIP の README.txt に記載の専用識別子を指定しています。この公開用ソースでのビルドとバイト一致は未確認です。

`package.json` はブラウザ版、`src-tauri/Cargo.toml` と `src-tauri/tauri.conf.json` は Windows 版の内部番号です。

`run-x64` は手元の起動用です。再配布時は [NOTICE.md](NOTICE.md) を確認し、実際のリンク先と同梱物に対応する権利表示、許諾文、ソース入手先を添えます。Rust と各依存、MinGW-w64、GCC のランタイム例外、WebView2 SDK、画面とワーカーの通知を含めて確認し、署名の有無を明記します。
