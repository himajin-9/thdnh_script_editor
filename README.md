# Ph3 Editor 1.0.1

弾幕風 ph3 向けの独立したスクリプトエディタです。本体や作品は含みません。ソースからの手順は [BUILD](BUILD.md)、制約は [KNOWN-ISSUES](KNOWN-ISSUES.md) を参照してください。

[推奨版の添付先](https://github.com/himajin-9/thdnh_script_editor/releases/tag/v1.0.1) ・ [操作ガイド](Ph3Editor-1.0.1-guide.md) ・ [本体リファレンス](https://github.com/himajin-9/thdnh_reforge/blob/fd4cce7c71694952340f34db4333933244a0e11f/docs/reference/README.md)

今回の配布対象はブラウザ版のみです。配布 ZIP は SHA256SUMS と PowerShell の Get-FileHash で照合し、新規フォルダに全展開します。ブラウザ版は Edge または Chrome で index.html を開きます。更新前に原稿を複製し、設定・辞書・スニペットを個別に書き出してください。戻す場合は本体・エディタを閉じて保存しておいた旧版を起動し、旧版の設定を復元します。

|対象|互換性|
|---|---|
|Windows 版（配布保留）|弾幕風Reforge 1.0.0、protocol・隣接情報・ログ・静的検査 v1|
|ブラウザ版|編集と解析、保存済みログの閲覧。本体起動・停止・静的検査なし|
|辞書|外部形式 v1。利用する本体と同じビルドの engine-api.json を手動取込し source-commit.txt と照合。組み込み辞書とは別|

Windows 版では本体の正規配布元から入手した同一版の実行ファイル・隣接情報と、使用許諾のある標準素材・自機が必要です。素材の入手と配置は本体の説明に従ってください。config.exe で設定を保存し、「本体連携」から本体フォルダと自機を選択します。信頼できる原稿に限って実行してください。

[独自部分の NYSL 0.9982](LICENSE) ・ [出典と第三者通知](NOTICE.md) ・ [変更点](CHANGELOG.md) ・ [報告](SECURITY.md) ・ [参加](CONTRIBUTING.md)

[Ph3 Editor](https://github.com/himajin-9/thdnh_script_editor) ・ [不具合報告](https://github.com/himajin-9/thdnh_script_editor/issues)

## 弾幕風Reforge 1.0.0 の導入と参照資料

利用権のある正規の ph3 作業コピーから、次のファイルとフォルダを本体のフォルダへ同じ構成で配置します。

- `resource/img`
- `resource/script/System_SingleStage.txt` と `resource/script/System_PluralStage.txt`
- `script/default_system`
- `script/player` の標準自機とその依存素材

旧版の実行ファイル・DLL はコピーしないでください。素材や作品の再配布には各権利者の条件が適用されます。

以下は連携対象のソースに固定したリンクです。本体のリポジトリへのアクセス権が必要な場合があります。

- [本体マニュアル](https://github.com/himajin-9/thdnh_reforge/blob/fd4cce7c71694952340f34db4333933244a0e11f/docs/manual/README.md)
- [連携試験データ v1](https://github.com/himajin-9/thdnh_reforge/tree/fd4cce7c71694952340f34db4333933244a0e11f/build/windows/editor-contract/v1)
- [API 登録一覧](https://github.com/himajin-9/thdnh_reforge/blob/fd4cce7c71694952340f34db4333933244a0e11f/build/windows/api/coverage.csv)
