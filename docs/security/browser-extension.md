# 拡張機能の権限と専用 API

## ブラウザの権限

常時権限は `alarms` と `storage` です。設定したサイトに対して任意のホスト権限を追加し、通信先をそのオリジンに固定します。タブ操作、ページへのスクリプト注入、Cookie API、閲覧履歴、通知の権限は要求しません。

キーと設定はブラウザのローカル領域に保存し、クラウド同期しません。対応するブラウザでは保存領域を拡張機能の信頼されたコンテキストに限定します。保存済みキーはポップアップへ返しません。

## API ごとの認証条件

| API | 必要な認証・検証 | 用途 |
| --- | --- | --- |
| `POST /api/extension/link` | ログインセッション、MFA 完了、CSRF ヘッダー、JSON、認証済みプロフィール。Origin がある場合はサイト自身または拡張機能の形式を検査 | 初回の自動連携 |
| `POST /api/extension/renew` | 再認証専用の Bearer キー、JSON、登録済みプロフィール | バックグラウンド再認証。Cookie・CSRF・Turnstile は使用しない |
| `/api/extension/devices` と個別解除 API | 通常のセッション認証。変更時は Origin・CSRF・JSON を検証 | 本人の連携一覧、手動キー発行、解除 |

`/link` は一般のウェブサイトへ CORS 許可を付けません。通常の管理 API の Origin 制限は維持します。専用キーは通常のアカウント閲覧・サーバー設定・全体管理の認証に使えません。

## キーの発行と失効

256 bit のランダム値を発行し、DB にはハッシュのみを保存します。発行時はユーザーをロックした後にセッションを再確認し、MFA 設定変更によって無効になったセッションからの発行を防ぎます。発行と再認証はそれぞれユーザー単位で 5 分間に 5 回までです。

再認証では接続元の IP 判定後、トランザクション内でプロフィールとキーを再確認します。判定中に解除・削除されたキーは使えません。失効の条件と保存期間は [データ保持](data-retention.md) を参照してください。

## 接続元と通信の保護

IP は受信リクエストの接続元から取得し、クライアントが送った IP やプロフィールを更新値として受け入れません。リバースプロキシ経由では [TRUST_PROXY の設定](../setup/deployment.md) が必要です。

HTTP では Bearer キーを含む通信が暗号化されません。初回登録の人間確認を専用キーで代替することはできません。利用者向けの情報の取り扱いは [同梱プライバシー説明](../../extensions/PRIVACY.md) に記載しています。

ブラウザ仕様の参照先は [Chrome のネットワーク通信](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)、[Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)、[Permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions) です。
