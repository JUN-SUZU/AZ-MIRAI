# 拡張機能のソースとビルド

## ソース構成

| 場所 | 役割 |
| --- | --- |
| `extensions/src/background.js` | 連携、再認証、定期実行、再試行、更新通知後の再読み込み |
| `extensions/src/core.js` | 設定値、サイト URL、状態の定義 |
| `extensions/src/popup.*` | 利用者が開く設定・状態確認画面 |
| `extensions/manifests/*.json` | 権限、対象ブラウザ、バージョン |
| `scripts/build-extensions.js` | ブラウザ別フォルダ・ZIP・配布カタログの生成 |

## 通常版を生成する

Node.js 24 でプロジェクトのルートから実行します。生成処理に追加パッケージは不要です。

```bash
npm run extensions:build
```

`extensions/dist/` に `chromium/`・`firefox/`・`safari/`、各 ZIP、`release.json` を生成します。ZIP には共通ソース、対象マニフェスト、`LICENSE`、`PRIVACY.md` だけを含めます。生成物は Git 管理しません。

バージョンは各マニフェストの `version` で管理します。共通処理を変更した場合は 3 種類とも更新して再ビルドしてください。ストア提出用の生成は [ストア公開](../operations/extension-stores.md) を参照してください。

## ブラウザ別の定義

Chromium は Manifest V3 のサービスワーカー、Firefox と Safari はバックグラウンドスクリプトを使います。現在のマニフェスト上の最低バージョンは Chrome 111、Firefox 140 です。これらは宣言値であり、全派生ブラウザの動作確認結果ではありません。[検証範囲](testing.md#実機確認が必要な範囲)を参照してください。

## Safari への変換

通常版を生成した後、macOS と Xcode で `extensions/dist/safari/` を Safari Web Extension のアプリへ変換します。使用する Xcode のツールと署名方法は [Apple のパッケージング手順](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)に従ってください。変換後は Safari で有効化し、任意のサイト権限・バックグラウンド再認証を実機確認します。

変換元 ZIP は App Store に直接提出するアプリではありません。生成した Xcode プロジェクトや署名情報も公開対象に含めないでください。

## 旧タブ方式からの移行

1.0.x のタブ方式から 1.1.0 以降へ移行する場合、専用 API と `extension_devices` テーブルを持つ AZ-MIRAI 本体へ更新し、マイグレーションを適用します。旧タブ終了設定は使いません。ブラウザ側のバージョン更新は [利用者向け手順](../guide/extension-installation.md#zip-版のバージョン更新) に従い、サイトと初回連携します。

## 実行時の制御

再認証と設定保存は直列化します。リクエストは 20 秒で打ち切り、リダイレクトを追跡しません。再試行予定をローカル保存し、バックグラウンド処理の再起動後も予定を復元します。

ブラウザから本体の更新通知を受けた場合、実行中の処理を終えてから再読み込みします。このイベント処理だけでは ZIP 版の自動バージョン更新は開始しません。専用 API の条件は [セキュリティ設計](../security/browser-extension.md)、検証コマンドは [テスト](testing.md) に集約しています。
