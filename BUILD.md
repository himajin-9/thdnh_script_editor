# ソースからの作成

Debian 13 x64、Node.js 24、npm 11、Python 3.12、ziglang 0.14.1、curl、unzip を使用。初回は npm と Electron の正規配布物を取得するため接続が必要です。エディタのビルドに本体は不要です。

新しい作業ツリーで実行してください。以前の配布物を out に置かないでください。

```sh
cd prototype
python -m venv .venv
. .venv/bin/activate
python -m pip install ziglang==0.14.1
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run package:win
python check_package.py out
cd out
sha256sum -c SHA256SUMS
for z in Ph3Editor-*.zip; do unzip -q "$z" -d "${z%.zip}"; done
sha256sum -c CONTENTS.sha256
```

梱包には公式 Electron の Windows x64 ZIP を使い、npm パッケージのチェックサムで検査します。ZIP 時刻等により異なるビルドの値は変わるため、ソース版と ZIP の SHA-256 を組で保存してください。配布物は Windows とブラウザ用の2つの ZIP です。out 内の依存キャッシュは含めません。
