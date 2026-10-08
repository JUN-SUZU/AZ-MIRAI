# 環境変数

`.env.example` を `.env` にコピーして編集します。秘密情報を含む `.env` は公開せず、権限を `600` にします。変更後は [設定の反映手順](../operations/maintenance.md#環境変数を変更する)を実行してください。このページは設定値の参照用です。

## 基本・接続先

| 項目 | 必須・既定値 | 説明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | 本番は `production`。本番では公開 URL に HTTPS が必須 |
| `APP_URL` | 必須 | `https://bot.example.com` のような origin。パス・クエリ・認証情報は付けない |
| `PORT` | `3000` | HTTP 待受ポート。1〜65535 |
| `HOST` | `127.0.0.1` | Node.js の待受。Compose 内では `0.0.0.0` に上書き |
| `APP_BIND_IP` | Compose で `127.0.0.1` | Docker の公開インターフェース。外部からの接続範囲を限定する |
| `TRUST_PROXY` | 空欄 | 信頼するリバースプロキシの IP/CIDR。複数はカンマ区切り。`true` は不可 |
| `DATABASE_URL` | 必須 | `postgresql://ユーザー:パスワード@ホスト:5432/DB名`。記号入りパスワードは URL エンコード |
| `POSTGRES_PASSWORD` | Compose の DB で必須 | 初期 DB パスワード。接続 URL と一致させる。既存 DB は `.env` 変更だけでは更新されない |
| `DATABASE_CA_FILE` | 空欄 | 外部 DB の CA 証明書パス。URL の `sslmode=require` 等と併用。サーバー証明書を検証する |
| `DATA_ENCRYPTION_KEY` | 必須 | `openssl rand -base64 32` で生成。既存データの復号に必要。変更・紛失しない |

付属 Compose は DB 接続先を内部の `db` に上書きします。外部 DB・CA ファイルをコンテナで使う構成は [公開構成と Nginx](deployment.md) を参照してください。URL の HTTPS と IP 判定 API の HTTP/HTTPS は別の設定です。

## Discord・人間確認

| 項目 | 必須・既定値 | 説明 |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | 必須 | Discord Application ID |
| `DISCORD_CLIENT_SECRET` | 必須 | OAuth2 の秘密鍵 |
| `DISCORD_BOT_TOKEN` | 必須 | 同じアプリケーションの BOT トークン |
| `SUPER_ADMIN_USER_ID` | 空欄 | 全体管理者の Discord ID を 1 件指定。空欄で全体管理を無効化 |
| `TURNSTILE_SITE_KEY` | 必須 | 公開サイトキー。許可ホスト名を公開 URL に合わせる |
| `TURNSTILE_SECRET_KEY` | 必須 | Turnstile の秘密鍵。本番でテスト用サイトキーは使用不可 |
| `ENABLE_MESSAGE_CONTENT` | `false` | スパム検出時は `true` と Discord 側の Message Content Intent の両方が必要 |

OAuth2 Redirect は `APP_URL/auth/discord/callback` です。必要な権限は [導入条件](requirements.md)、全体管理は [権限の説明](../admin/overview.md) を参照してください。

## IP 判定と保存期間

| 項目 | 既定値・範囲 | 説明 |
| --- | --- | --- |
| `IP_RISK_MODE` | 省略時 URL ありなら `custom`、なしなら `disabled` | `free` / `pro` / `custom` / `disabled` |
| `IP_API_KEY` | 空欄 | `pro` で必須の契約キー |
| `IP_RISK_URL` | 空欄 | `custom` のみ、`{ip}` を含む HTTPS URL |
| `IP_RISK_CACHE_HOURS` | `6`、1〜24 | 同じ IP の判定結果を再利用できる時間 |
| `IP_RISK_REQUESTS_PER_MINUTE` | `40`、1〜100000 | 外部リクエストの上限。`free` は 40 以下 |
| `SESSION_HOURS` | `24`、1〜168 | ログインセッションの有効時間 |
| `VERIFICATION_DAYS` | `30`、1〜90 | 認証ロールの資格の有効日数。登録情報の削除期限ではない |
| `AUDIT_RETENTION_DAYS` | `90`、7〜365 | 監査・IP 判定関連・完了した管理操作と全体連絡の保持日数 |

[IP サービスの切り替え](ip-risk.md) と [データ保持](../security/data-retention.md) に詳細があります。

## 公開ページ

設定項目はすべて任意です。公開運用の窓口と文面の確認手順は [公開ページの設定](public-pages.md) に記載しています。

| 項目 | 既定値・形式 | 用途 |
| --- | --- | --- |
| `PUBLIC_OPERATOR_NAME` | `AZ-MIRAI 運営者`、1〜100 文字 | 運営主体の表示名 |
| `PUBLIC_CONTACT_EMAIL` | 空欄、メールアドレス | 問い合わせ・データ対応の窓口。人間確認の成功後のみ表示 |
| `PUBLIC_SUPPORT_URL` | 空欄、HTTPS URL | サポートコミュニティ |
| `PUBLIC_CONTACT_FORM_URL` | 空欄、HTTPS URL | 外部問い合わせフォーム |
| `PUBLIC_ISSUES_URL` | 空欄、HTTPS URL | 公開の不具合報告先 |
| `PUBLIC_DONATION_URL` | 空欄、HTTPS URL | 外部寄付窓口 |
| `PUBLIC_SOURCE_URL` | 空欄、HTTPS URL | 稼働版に対応するソースコードの案内 |

URL は 2048 文字以下で、埋め込みユーザー名・パスワードは不可です。メール表示の検証条件は [公開ページの保護](../security/public-pages.md) を参照してください。

## 拡張機能のストア公開後

初期値はすべて空欄です。設定したブラウザの掲載 URL を `/extensions/` のストアボタンに使います。

| 項目 | 既定値・形式 | 用途 |
| --- | --- | --- |
| `EXTENSION_CHROMIUM_STORE_URL` | 空欄、Chrome Web StoreのHTTPS掲載URL | Chrome・Edge・Vivaldiなどのストア版インストール |
| `EXTENSION_FIREFOX_STORE_URL` | 空欄、AMOのHTTPS掲載URL | Firefoxの公開版インストール |
| `EXTENSION_SAFARI_STORE_URL` | 空欄、App StoreのHTTPS掲載URL | Safariアプリのインストール |

掲載 URL は ZIP 版の自動バージョン更新を有効にする設定ではありません。提出・公開・設定反映は [ストア公開手順](../operations/extension-stores.md) を参照してください。
