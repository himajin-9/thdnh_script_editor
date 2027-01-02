# 弾幕風 ph3 Script Editor 2.0.0

弾幕風 Reforge の原稿を、文字コードと改行を確認しながら編集するツールです。初めて使う場合は作品のコピーでお試しください。

[2.0.0 をダウンロード](https://github.com/himajin-9/thdnh_script_editor/releases/tag/v2.0.0)　下の表を参考に、配布ページの Assets から Ph3Editor で始まる ZIP を選んでください。内部版は Windows 1.1.0、ブラウザ 1.0.1 のままです。旧版と展開先を分け、ZIP 名と README.txt で区別してください。

> Windows 版の Ph3Editor.exe は未署名です。警告や起動拒否があれば保護を変更せず中止してください。旧版の設定や下書きは自動移行しません。

|やりたいこと|使う版|起動方法|
|---|---|---|
|インストールせずに原稿を開いてコピーを保存する|ブラウザ版|ZIP をすべて展開し、`index.html` を Edge または Chrome で開く|
|原稿を上書きする、対応本体で検査・実行する|Windows 11 x64 版|Windows 用 ZIP をすべて展開し、`Ph3Editor.exe` を開く。Evergreen WebView2 Runtime が必要|

編集だけなら本体は不要です。本体、素材や作品は同梱しません。機能の説明はボタンにマウスを合わせても読めます。候補を出したまま Enter を押すと改行します。補完したいときは Tab で選び、Enter で確定します。

- [導入・保存・本体連携・世代 4 への移行・API 一覧の使い方](GUIDE.txt)
- [世代別の関数・定数と引数一覧](REFERENCE.txt)
- [本体・辞書の組み合わせと非互換](COMPATIBILITY.txt)
- [変更履歴](CHANGELOG.md) ／ [既知の問題と回避策](KNOWN-ISSUES.md)
- [ソースからのビルド](BUILD.md) ／ [不具合の報告](SECURITY.md)

エディタ独自部分は himajin-9 名義の [NYSL 0.9982](LICENSE) です。本体由来の情報と第三者のソフトウェアには個別の条件があります。[権利表示](NOTICE.md)をご確認ください。
