# 1.0.1 ブラウザ版の作成

新しいチェックアウトで Node.js 24、npm 11、Python 3.12 を使います。依存の取得にはネットワーク接続が必要です。

```sh
cd prototype
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts
npm run build
python -B package_browser.py
```

out の Ph3Editor-1.0.1-browser.zip を新しい場所に展開し、index.html を開きます。既存 ZIP は上書きしません。Windows 版は配布条件の確認中です。
