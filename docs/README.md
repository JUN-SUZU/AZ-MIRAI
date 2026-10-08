# ドキュメント一覧

読者と作業目的から資料を選んでください。設定の既定値は環境変数、保存期限はデータ保持、稼働環境への反映コマンドは保守の資料に集約しています。

## メンバー・サーバー管理者

- [メンバー認証・再認証・二段階認証](guide/member-verification.md)
- [ダッシュボードの画面・一覧・設定保存](guide/dashboard.md)
- [サーバーの保護設定と管理権限](guide/server-settings.md)
- [VPN・プロキシ制限の画面操作と API の扱い](guide/vpn-restriction.md)

### ブラウザ拡張機能を利用する

- [自動再認証とバージョン更新の違い](guide/browser-extension.md)
- [ダウンロード・インストール・手動バージョン更新](guide/extension-installation.md)
- [初期設定・停止・連携解除](guide/extension-settings.md)
- [拡張機能が動作しないとき](guide/extension-troubleshooting.md)

## アプリを導入する運営者

- [必要なサービス・権限](setup/requirements.md)
- [Node.js・Docker の起動手順](setup/quickstart.md)
- [環境変数の一覧](setup/environment.md)
- [HTTPS・HTTP 検証・Nginx・PostgreSQL の構成](setup/deployment.md)
- [IP 判定の無料 HTTP・有料 HTTPS・無効化](setup/ip-risk.md)
- [公開ページ・問い合わせ・寄付先の設定](setup/public-pages.md)

## 運用と全体管理

- [アプリの更新・設定反映・稼働確認](operations/maintenance.md)
- [バックアップと復元](operations/backup-restore.md)
- [旧 MIRAI データの移行](operations/migration.md)
- [アプリのトラブルシューティング](operations/troubleshooting.md)
- [全体管理の権限と入口](admin/overview.md)
- [データ削除・ブラックリスト解除・BOT 脱退](admin/data-actions.md)
- [全体連絡の宛先・送信・結果確認](admin/broadcasts.md)
- [拡張機能のウェブ配布](operations/extension-distribution.md)
- [拡張機能のストア公開と掲載 URL の設定](operations/extension-stores.md)

## 情報管理と保護の仕様

- [保存情報・認証期限・データ削除](security/data-retention.md)
- [ログイン・管理権限・認証ロールの保護](security/security-model.md)
- [拡張機能の権限と専用 API](security/browser-extension.md)
- [公開ページとメール表示の保護](security/public-pages.md)
- [Git・Docker の公開対象と除外設定](security/repository.md)
- [拡張機能に同梱するプライバシー説明](../extensions/PRIVACY.md)

## 開発・検証・資料の編集

- [ソース構成](development/architecture.md)
- [ユーザー別の管理サーバー索引](development/guild-access-index.md)
- [ダッシュボードの表示とデータ取得](development/dashboard.md)
- [拡張機能のソース・ビルド・Safari 変換](development/browser-extension.md)
- [ユーザビリティの設計方針](development/usability.md)
- [文字・配色・余白・アクセシビリティ](development/accessibility.md)
- [テストの実行と実機確認の範囲](development/testing.md)
- [ドキュメントの編集方針](development/documentation.md)

従来の大文字名の資料は、既存リンクから移動先を確認するための案内として残しています。
