# 拡張機能のストア公開

この手順はストア版を公開するときに使います。現在は [ZIP 配布](extension-distribution.md) で、ストア公開・Firefox の署名・Safari アプリの署名は未実施です。

## 提出用パッケージを生成する

ブラウザ別マニフェストのバージョンを更新し、プロジェクトのルートから実行します。

```bash
npm run extensions:build:store
```

通常の ZIP 配布とは別に、`extensions/dist/store/` に提出用フォルダと `az-mirai-ブラウザ-バージョン-store.zip` を生成します。通常版のカタログや ZIP は上書きしません。

| 対象 | ビルド時の設定 | 公開に必要な作業 |
| --- | --- | --- |
| Chromium | Chrome Web Store 標準の `update_url` を追加 | Chrome Web Store への登録・審査・公開 |
| Firefox | 独自の更新 URL は追加しない | AMO への登録・署名・審査・公開 |
| Safari | アプリへの変換元を生成 | [Xcode でのアプリ化](../development/browser-extension.md#safari-への変換)・署名・App Store への提出 |

ビルドだけでは署名・公開・自動バージョン更新は始まりません。各ストアのプライバシー申告、必要な権限、サイトへのアクセス許可を実機で確認してください。Safari 用 ZIP は App Store に直接提出できるアプリではありません。

## 公開後にストアへのリンクを表示する

`.env` の `EXTENSION_CHROMIUM_STORE_URL`・`EXTENSION_FIREFOX_STORE_URL`・`EXTENSION_SAFARI_STORE_URL` に公開済みの掲載 URL を設定します。既定値・許可する掲載先は [環境変数](../setup/environment.md#拡張機能のストア公開後) に記載しています。

```dotenv
EXTENSION_CHROMIUM_STORE_URL=https://chromewebstore.google.com/detail/az-mirai/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
EXTENSION_FIREFOX_STORE_URL=https://addons.mozilla.org/ja/firefox/addon/az-mirai/
EXTENSION_SAFARI_STORE_URL=https://apps.apple.com/jp/app/az-mirai/id1234567890
```

これは形式の例です。実際の掲載 URL へ置き換え、[設定の反映手順](maintenance.md#環境変数を変更する)を実行します。設定したブラウザだけ `/extensions/` にストアボタンを表示し、空欄のブラウザは ZIP の案内を続けます。ウェブサイト自体の HTTP/HTTPS 設定は変更しません。

## ストア版のバージョン更新

同じ公開拡張機能の新しいバージョンをストアへ提出・公開すると、そのストアからインストールした版が更新対象になります。パッケージの配信・署名検証は各ストアとブラウザ・OS が担当します。利用者の更新設定や審査・配信状況に従うため、即時更新は保証しません。

ZIP 版からの移行は [利用者向け手順](../guide/extension-installation.md#zip-版のバージョン更新) を案内してください。掲載 URL は ZIP 版の自動バージョン更新を有効にする設定ではありません。

実際の署名済みパッケージによるインストール・バージョン更新・設定保持・バックグラウンド再認証は、公開時に各対象ブラウザで検証します。コード内の更新通知処理は [実行時の制御](../development/browser-extension.md#実行時の制御) を参照してください。

公式資料： [Chrome Web Store での公開](https://developer.chrome.com/docs/webstore/publish)、[Firefox の更新](https://extensionworkshop.com/documentation/manage/updating-your-extension/)、[Safari のパッケージング](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)。
