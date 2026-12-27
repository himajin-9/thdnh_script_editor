# Ph3 Editor 1.1.0 の権利表示

エディタの独自実装・サンプル・説明文は himajin-9 が NYSL Version 0.9982 で提供します。改変したものの公開は改変者自身の名義で行ってください。以下の出典や条件は個別に適用されます。

## 本体から得た情報

[東方弾幕風 ph3](https://touhougc.web.fc2.com/products/th_dnh_ph3.html) 原作者 mkm、弾幕風Reforge 追加部分 himajin-9。各 NYSL Version 0.9982。原版 C 項の名義は原文で「○○○○」です。追加部分の名義で置き換えません。

組み込みの names.json、api.json とこれに基づく関数情報は開発元 7c70572c12a39257d123190404339c929cf39269 の登録表と定数を抽出・整形したものです。説明・入力例・スニペットはエディタ側で作成しました。本体の実行ファイル、標準素材、作品、設定、連携試験データ、実ビルド用の外部辞書は同梱しません。

## 実行時の第三者ソフトウェア

- Microsoft Corporation の [Monaco Editor](https://github.com/microsoft/monaco-editor) 0.58.0（MIT）。ワーカー、色選択用画像、内蔵 Marked などを含みます。licenses/monaco-editor の LICENSE と ThirdPartyNotices.txt を参照してください。
- [Codicons](https://github.com/microsoft/vscode-codicons/tree/43b423c3ded35014a55a6628197aa4d7689c6e06) © Microsoft Corporation and contributors。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) に従い、Monaco 同梱フォントを変更せず CSS に Base64 で格納しています。原文は CC-BY-4.0.txt です。商標使用の許諾を意味しません。
- [DOMPurify](https://github.com/cure53/DOMPurify) 3.5.2、Cure53 ほか。Monaco の内蔵版を npm 版に差し替え、Apache License 2.0 を選択。licenses/dompurify/LICENSE を参照してください。ビルド時は [esbuild](https://github.com/evanw/esbuild) 0.28.2（Evan Wallace、MIT）で連結・圧縮します。
- Windows 版のホストには Tauri 2.13.1 を使用します。Rust の依存関係ごとの版、ライセンス宣言と通知の場所は licenses/inventory.json を参照してください。ビルド用の依存関係も含みます。
- Mozilla Public License 2.0 対象のソースは licenses/MPL-SOURCES.txt の URL から取得できます。同ライセンスの本文は licenses/crates/cssparser@0.38.0/LICENSE にあります。
- Rust 標準ライブラリの権利表示は licenses/rust/COPYRIGHT-library.html を参照してください。
- Microsoft WebView2 SDK のローダーに関する許諾文と通知は licenses/windows/WebView2SDK.LICENSE と WebView2SDK.NOTICE にあります。既設の Evergreen WebView2 Runtime を使用します。Microsoft の推奨を示すものではありません。
