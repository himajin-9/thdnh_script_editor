# Ph3 Editor 1.1.0

東方弾幕風 ph3 の原稿を編集する非公式の Windows アプリです。入力補完、検索・置換、辞書、差分比較に加え、対応する弾幕風Reforge で静的検査と実行ができます。弾幕風本体、作品、素材は含みません。

## ダウンロード

- [Windows 11 x64 版 1.1.0](https://github.com/himajin-9/thdnh_script_editor/releases/tag/v1.1.0) で `Ph3Editor-1.1.0-win-x64.zip` を選びます。ビルドは不要です。
- ブラウザで編集する場合は [ブラウザ版 1.0.1](https://github.com/himajin-9/thdnh_script_editor/releases/tag/v1.0.1) と [ブラウザ版ガイド](Ph3Editor-1.0.1-guide.md) を使ってください。ブラウザ版は本体を起動できません。

## Windows で使う

1. 旧版は残して原稿をバックアップし、必要に応じて設定・辞書・スニペットを個別に書き出します。ブラウザとアプリでは保存場所が異なります。
2. ダウンロードした ZIP の SHA-256 を PowerShell の `Get-FileHash .\Ph3Editor-1.1.0-win-x64.zip` で確認し、同じリリースの SHA256SUMS と比較します。
3. 新しいフォルダにすべて展開し、`Ph3Editor.exe` を開きます。WebView2Loader.dll と licenses を一緒に残します。未署名です。既設の [Microsoft Edge WebView2 Runtime（Evergreen）](https://developer.microsoft.com/microsoft-edge/webview2/) を使用します。
4. 操作に迷ったらボタンにマウスを置くと説明が出ます。編集・保存は弾幕風本体なしで使えます。

## 本体連携

信頼できる弾幕風Reforge の連携対応版（プロトコル v1）と同じ配布物の隣接情報、自機、必要な素材を用意します。「本体連携」で th_dnh.exe のあるフォルダを選びます。静的検査に自機や設定は不要です。実行時は自機を選び、config.dat がなければ本体の config.exe で設定を保存し「再検索」します。信頼できる原稿だけを実行してください。

**UTF-8 の原稿は一時変換をオンのまま使えます。** 親、自機、入れ子の #include 先を UTF-16LE（BOM 付き）のコピーにして、原本を上書きせずに検査・実行します。編集中の内容も反映します。新規原稿は初回のみ保存先が必要です。各ファイルの隣に一時ファイルを作り、終了時に削除します。同期先へのコピーや強制終了時の残存に注意してください。ファイル名に依存する処理や、実行中に別途開く原稿は動作が異なる場合があります。エディタは本体やスクリプトによる書き込みを制限しません。

[変更点](CHANGELOG.md) ・ [制約](KNOWN-ISSUES.md) ・ [ビルド](BUILD.md) ・ [独自部分の NYSL 0.9982](LICENSE) ・ [権利表示](NOTICE.md) ・ [問題の報告](SECURITY.md)
