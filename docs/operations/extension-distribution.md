# 拡張機能のウェブ配布

現在の配布は開発用 ZIP です。署名済みストア版の公開と自動バージョン更新は開始していません。将来の公開手順は [ストア公開](extension-stores.md) に分けています。

## 公開する URL

| URL | 内容 |
| --- | --- |
| `/extensions/` | ダウンロード、バージョン、容量、SHA-256、利用手順 |
| `/extensions/downloads/chromium.zip` | Chromium 系用 ZIP |
| `/extensions/downloads/firefox.zip` | Firefox の一時読み込み用 ZIP |
| `/extensions/downloads/safari.zip` | Safari アプリへの変換用 ZIP |
| `/extensions/releases.json` | 最新版のバージョン・サイズ・SHA-256・設定済みストア URL |

これらはログイン不要です。配布ページはトップページ・アカウント画面・サイト案内から開けます。利用者の操作は [インストールとバージョン更新](../guide/extension-installation.md) を参照してください。

## 生成と反映

通常 ZIP の生成コマンドと成果物は [ビルド手順](../development/browser-extension.md#通常版を生成する) に記載しています。`npm start` と `npm run dev` は開始前に同じ生成処理を実行します。Docker はイメージのビルド中に生成し、実行時には書き込みません。

配布する版のマニフェストとソースを更新し、[アプリ更新手順](maintenance.md#コードを更新する)で反映します。配布ページのバージョンを確認し、3 種類の ZIP をダウンロードしてカタログのサイズ・SHA-256 と一致することを確認してください。

## 配信対象の制限

`src/extension-downloads.js` はカタログに記載した現在の 3 種類だけを配信します。ファイル名をブラウザ側で指定する方式ではありません。サイズ・SHA-256 の不一致やシンボリックリンクは配信しません。

過去の ZIP、ソースフォルダ、秘密情報、ストア提出用フォルダは公開 URL に対応させません。生成物の Git・Docker の扱いは [公開対象の管理](../security/repository.md)、自動検査は [テスト](../development/testing.md) を参照してください。
