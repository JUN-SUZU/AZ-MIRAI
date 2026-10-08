# AZ-MIRAI

Discord のメンバー認証とサーバー保護を行う BOT、管理ダッシュボードです。MIRAI を参考に、Node.js 24 と PostgreSQL 18 で再構成しています。

- Discord ログイン、Cloudflare Turnstile による人間確認、認証アプリによる二段階認証
- 年齢・言語・地域・VPN・ブラックリストなどの認証条件
- ロール同期、操作履歴、設定の同時編集への対応
- 運営者専用のデータ管理とサーバーへの全体連絡
- プライバシーポリシー、利用規約、安全ガイド、お問い合わせ、寄付、サイトマップ

## はじめる

[必要なサービスと権限](docs/setup/requirements.md) を準備し、[起動手順](docs/setup/quickstart.md) に従ってください。

設定値は [環境変数](docs/setup/environment.md)、公開構成は [デプロイ](docs/setup/deployment.md) を参照してください。

## ドキュメント

用途別の入り口は [ドキュメント一覧](docs/README.md) です。

| 目的 | 読むページ |
| --- | --- |
| サーバーを保護する | [サーバー設定](docs/guide/server-settings.md)・[VPN 制限](docs/guide/vpn-restriction.md) |
| メンバーが認証する | [認証と二段階認証](docs/guide/member-verification.md) |
| ダッシュボードを操作する | [画面・サーバー一覧・設定保存](docs/guide/dashboard.md) |
| 拡張機能を利用する | [自動再認証の概要](docs/guide/browser-extension.md) |
| 拡張機能を配布する | [ウェブ配布](docs/operations/extension-distribution.md)・[ストア公開](docs/operations/extension-stores.md) |
| 全体管理・全体連絡 | [運営者の権限](docs/admin/overview.md)・[データ操作](docs/admin/data-actions.md)・[全体連絡](docs/admin/broadcasts.md) |
| 運用・旧データ移行 | [保守](docs/operations/maintenance.md)・[バックアップ](docs/operations/backup-restore.md)・[MIRAI からの移行](docs/operations/migration.md) |
| 情報の扱い・公開文面 | [データ保持](docs/security/data-retention.md)・[公開ページの設定](docs/setup/public-pages.md) |
| 開発・検証 | [構成](docs/development/architecture.md)・[テスト](docs/development/testing.md)・[ユーザビリティ](docs/development/usability.md) |

## ライセンスと参照元

AGPL-3.0 の条件を維持します。参照元 MIRAI の著作権表示、MIT 通知、参照した文面は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。公開運用する際は、運営者自身の連絡先・利用目的・外部サービスと、実際に稼働させる版のソース提供方法を設定してください。

`.env`、利用者データ、バックアップ、個別の作業記録は公開リポジトリや Docker イメージに含めません。
