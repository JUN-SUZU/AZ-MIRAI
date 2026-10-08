# 必要なサービスと権限

## 実行環境

Node.js 24 以上、PostgreSQL 18、npm を使用します。Docker Compose でアプリと DB をまとめて起動する場合は Docker と Compose を用意してください。`production` での公開にはドメイン、HTTPS、Discord アプリ、Cloudflare Turnstile が必要です。HTTP 検証の構成は [デプロイ](deployment.md#http-で検証する場合) に記載しています。

## Discord

[Developer Portal](https://discord.com/developers/applications) でアプリと BOT を作成し、クライアント ID・クライアントシークレット・BOT トークンを設定します。OAuth2 Redirect に `APP_URL/auth/discord/callback` を登録してください。ログインは `identify` スコープだけを要求します。

Server Members Intent を有効にします。スパム検出を利用する場合のみ Message Content Intent と `ENABLE_MESSAGE_CONTENT=true` を両方設定します。

BOT には「ロールの管理」を許可し、認証ロールを BOT のロールより下に配置します。認証ロールに管理・モデレーション権限を与えないでください。スパム対策には「メッセージの管理」「メンバーのタイムアウト」、通知チャンネルには閲覧・送信権限も必要です。

## Turnstile と IP 判定

Turnstile のサイトキー・秘密鍵を設定し、公開サイトのホスト名を許可します。IP 判定は [IP 情報サービス](ip-risk.md) で無料 HTTP・有料 HTTPS・無効・カスタムを選択します。IP 判定の HTTP 設定と、公開サイトの HTTPS は別です。

次は [起動手順](quickstart.md) に進んでください。
