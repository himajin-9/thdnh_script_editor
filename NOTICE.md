# Ph3 Editor の権利表示

エディタの独自実装、説明、記入例と独自アイコンは himajin-9 が NYSL Version 0.9982 で提供します。改変したものを公開する場合は改変者自身の名義で行ってください。原文は LICENSE をご確認ください。以下の出典や条件は個別に適用されます。

## 本体に由来する情報

[東方弾幕風 ph3](https://touhougc.web.fc2.com/products/th_dnh_ph3.html) の原作者は mkm、弾幕風 Reforge の追加部分は himajin-9 です。各 NYSL Version 0.9982。原版 C 項の名義は原文で「○○○○」です。追加部分の名義で置き換えません。

従来の names.json、api.json は本体 7c70572c12a39257d123190404339c929cf39269 の登録表と定数から抽出・整形しました。世代別の編集情報は本体の辞書から抽出・整形しました。各ファイルの commit と sha256 が出典を示します。

|出典ファイル|本体の生成元|
|---|---|
|generation-data.json|9ac6c100854a25c2c2d60cbb89fe0900b59807db|
|generation-a01.json|563b64e7efab11f3459fea8446ae55ff885d82f9|
|generation-a02.json|1ec8246896e9b442be61dbc2793c7f9cfd077451|
|generation-a03.json|60f0a58a971f39842ad9a8c53e111643417283c1|
|generation-b1.json|3ee08e2abcc7dd24d438123e9e54d645e1825e3b|
|generation-b2.json|a1e23814a92d3385e8a855f6f60c5478fea1d911|
|generation-b3.json|19864f487987e315d7865b9249a15d9b5b5e644a|

REFERENCE.txt は本体 2be0f1190ea4c5b3daf2eadb2d872e75d40568d6 の世代別辞書 v2 から内部用を除いて整形したものです。照合値は COMPATIBILITY.txt に記載しています。

説明・入力例・スニペットはエディタ側で作成しました。本体、標準素材、作品、設定、実ビルド用の外部辞書は同梱しません。

## 画面に利用したソフトウェア

以下のパスは配布物の licenses 以下を指します。ソースからビルドする場合は npm の各パッケージの許諾文も参照してください。

- Microsoft Corporation の [Monaco Editor](https://github.com/microsoft/monaco-editor) 0.58.0（MIT）。ワーカーと色選択用画像を含みます。monaco-editor/LICENSE と monaco-editor/ThirdPartyNotices.txt を参照してください。
- [Codicons](https://github.com/microsoft/vscode-codicons/tree/43b423c3ded35014a55a6628197aa4d7689c6e06) © Microsoft Corporation and contributors。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) に従い、Monaco 同梱フォントを変更せず CSS に Base64 で格納しています。原文は editor/CC-BY-4.0.txt です。商標使用の許諾を意味しません。
- Monaco 内蔵の [Marked](https://github.com/markedjs/marked) 14.0.0、Copyright (c) 2011-2024, Christopher Jeffrey（MIT）。marked/LICENSE.md を参照してください。
- Monaco 内蔵の [@vscode/diff](https://github.com/microsoft/vscode-packages) © Microsoft Corporation（MIT）。vscode-diff/LICENSE を参照してください。
- [DOMPurify](https://github.com/cure53/DOMPurify) 3.5.2、Cure53 ほか。Monaco 内蔵の版を npm 版に差し替え、Apache License 2.0 を選択しています。dompurify/LICENSE を参照してください。
- DOMPurify に含まれる [Babel の補助コード](https://github.com/babel/babel/blob/a0690e39ea63cdcc3d9282ece739e6677c83ad6e/packages/babel-helpers/LICENSE)（MIT）。両 ZIP の licenses/BABEL-HELPERS-LICENSE.txt と、ソースの [原文](BABEL-HELPERS-LICENSE.txt) に権利表示と許諾条件があります。
- 連結・圧縮は [esbuild](https://github.com/evanw/esbuild) 0.28.2（Evan Wallace、MIT）を使用しました。esbuild/LICENSE.md を参照してください。

## Windows

- Windows 版のホストには Tauri 2.13.1 を使用します。Rust の依存関係ごとの版、ライセンス宣言と通知の場所は licenses/inventory.json を参照してください。ビルド用の依存関係も含みます。
- Mozilla Public License 2.0 対象のソースは licenses/MPL-SOURCES.txt の URL から取得できます。同ライセンスの本文は licenses/crates/cssparser@0.38.0/LICENSE にあります。
- Rust 標準ライブラリの権利表示は licenses/rust/COPYRIGHT-library.html を参照してください。
- Microsoft WebView2 SDK のローダーに関する許諾文と通知は licenses/windows/WebView2SDK.LICENSE と WebView2SDK.NOTICE にあります。既設の Evergreen WebView2 Runtime を使用します。Microsoft の推奨を示すものではありません。
