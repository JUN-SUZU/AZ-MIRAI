# 拡張機能のインストールとバージョン更新

## ダウンロード

運営者のウェブサイトの `/extensions/` を開き、利用するブラウザの ZIP を取得します。トップページとアカウント画面からも開けます。配布ページにはバージョン・容量・SHA-256 を表示します。

現在の ZIP は開発用です。Firefox は一時読み込み用、Safari はアプリへの変換用であり、署名済みのストア版ではありません。

## Chromium 系

1. ZIP を保存場所を決めて展開します。
2. ブラウザの拡張機能管理画面を開き、デベロッパーモードを有効にします。
3. 「展開して読み込み」で、`manifest.json` があるフォルダを選びます。

Chrome は `chrome://extensions`、Edge は `edge://extensions`、Vivaldi は `vivaldi://extensions` から管理画面を開けます。Brave・Opera も Chromium 用 ZIP を使用します。表示名や操作方法は各ブラウザによって異なります。[Chrome の公式手順](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)も参照してください。

## Firefox

ZIP を展開し、`about:debugging#/runtime/this-firefox` の「一時的なアドオンを読み込む」から `manifest.json` を選びます。一時インストールは Firefox の再起動で外れます。通常配布には Mozilla の署名が必要です。[Firefox の公式手順](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)を参照してください。

## Safari

配布 ZIP をそのまま Safari にインストールすることはできません。macOS と Xcode でアプリに変換し、ビルド・署名・有効化を行う開発者向けの配布です。[変換手順](../development/browser-extension.md#safari-への変換)を参照してください。

各ブラウザの実機確認の範囲は [テストの説明](../development/testing.md#実機確認が必要な範囲) にあります。インストール後は [初期設定](extension-settings.md) を行います。

## ZIP 版のバージョン更新

Chromium 系では、最新版 ZIP を現在読み込んでいるフォルダへ上書きし、拡張機能管理画面で再読み込みします。設定を引き継ぐため、同じフォルダを使います。ポップアップを開き直し、表示されたバージョンを確認してください。Firefox の一時読み込み版もファイルを置き換えて再読み込みします。Safari はアプリを再ビルドします。

ストア版が公開された場合は配布ページにストアへのリンクを表示します。ストア版へ移行するときは、ストアからインストールしてサイトと連携し直します。掲載 URL の設定だけで、利用中の ZIP 版をストア版へ変換することはできません。
