# ソース構成

| 場所 | 役割 |
| --- | --- |
| `index.js` | 設定読込、マイグレーション、アプリ・BOT 起動と終了処理 |
| `src/config.js` | 環境変数の検証 |
| `src/app.js` | Express、OAuth、セッション、認証、設定 API |
| `src/extension-downloads.js` | 最新ZIPとバージョン・ハッシュの公開、ストア掲載URLの案内 |
| `src/extension-renewal.js` | 拡張機能専用の連携・バックグラウンド更新APIとキー管理 |
| `src/public-pages.js` | 拡張機能の案内、ポリシー・安全・寄付・連絡・サイトマップの HTML |
| `src/security.js` / `src/validation.js` | 暗号化、トークン、TOTP、入力検証 |
| `src/database.js` / `migrations/` | PostgreSQL、期限削除、同期ジョブ、スキーマ変更 |
| `src/providers.js` / `src/ip-risk.js` | OAuth、Turnstile、IP 判定・キャッシュ・流量制限 |
| `src/guild-access-index.js` | ユーザー別の管理サーバー索引とバックグラウンド更新 |
| `src/bot.js` | Discord の権限確認、認証ロール同期、スパム対策 |
| `src/admin*.js` / `src/admin.html` | 全体管理の閲覧・変更・配信 API と画面 |
| `src/broadcasts.js` | 永続配信キューの処理と中断復旧 |
| `public/` | トップ、ダッシュボード、共通 CSS・JavaScript・画像 |
| `extensions/src/` / `extensions/manifests/` | ブラウザ拡張機能の共通処理・設定画面・ブラウザ別定義 |
| `scripts/build-extensions.js` | Chromium・Firefox・Safari用フォルダとZIPの生成 |
| `scripts/` | マイグレーション、旧データ移行、検査、ブラックリスト管理 |
| `test/` | 単体・PostgreSQL 統合・ブラウザー検証 |

公開 HTML から秘密情報を参照させないでください。DB の変更は番号付きマイグレーションを追加し、既存の適用済みファイルを書き換えない方針です。ロール同期と管理操作の排他はアプリ 1 プロセスを前提にしています。

- [テスト](testing.md)
- [セキュリティ設計](../security/security-model.md)
- [ユーザビリティ](usability.md)
- [ダッシュボードの表示とデータ取得](dashboard.md)
- [拡張機能のソースとビルド](browser-extension.md)
