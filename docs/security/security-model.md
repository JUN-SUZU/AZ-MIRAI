# 認証・権限・通信の設計

## ウェブログインと変更 API

Discord OAuth2 の `identify` で本人のアカウント情報を取得し、メール取得スコープは要求しません。OAuth state は短時間・一回限りで検証します。セッショントークンは DB にハッシュで保存し、Cookie に HttpOnly・SameSite を付けます。HTTPS 時は Secure と `__Host-` を使用します。

通常の変更 API はログイン・Origin・CSRF ヘッダー・JSON を検証します。MFA 待機中は認証完了等の限られた API のみ利用できます。TOTP 秘密鍵と生年月日は暗号化保存し、使用済み TOTP コードの再利用を防ぎます。SQL はパラメーター化し、入力の型・範囲を検証します。

拡張機能の再認証 API と、ログイン不要のメール表示 API は別の認証条件を持ちます。それぞれ [拡張機能の専用 API](browser-extension.md) と [公開ページの保護](public-pages.md) を参照してください。

## 管理権限

サーバー設定は Discord の現在の所有者・Administrator 権限を検証します。初期設定の所有者限定と、その後の管理範囲は [サーバー設定](../guide/server-settings.md#設定できる人) に記載しています。[一覧用索引](../development/guild-access-index.md)だけでは API の利用を許可しません。

全体管理は設定した単一の運営者 ID に制限します。削除・脱退・配信には短時間・一回限りの確認トークンと設定済み MFA を使い、監査へ記録します。利用手順は [全体管理](../admin/overview.md) にあります。

## 認証ロールの安全確認

候補表示・設定保存・同期で同じ危険権限の判定を使い、管理・モデレーション・監査閲覧等の権限を持つロールの利用を防ぎます。既存ロールに危険な権限が追加された場合も新規付与を止め、操作可能な範囲で解除します。[Discord の公式権限一覧](https://github.com/discord/discord-api-docs/blob/main/developers/topics/permissions.mdx)を参照しています。

一つの操作に失敗しても後続処理を続け、付与・解除・失敗件数を同期状態に表示します。失敗対象を最大 20 件まで監査へ記録し、再試行します。外部 API の生のエラー内容は保存・表示しません。BOT が操作できないロールは、Discord 側の権限・階層の修正が必要です。

## 保護の範囲

CSP 等のレスポンスヘッダーで外部コンテンツを限定し、表示する設定値は HTML エスケープします。問い合わせ・寄付先は HTTPS リンクとして検証します。年齢・言語は自己申告であり、身分証による本人確認は行いません。

IP 判定は外部サービスの推定です。[無料 HTTP 版](../setup/ip-risk.md)では通信の閲覧・改変を防げません。[VPN の disabled 属性](../guide/vpn-restriction.md)は画面操作の制限で、サーバー側の権限境界ではありません。

単一プロセスの前提とプロキシ・DB の保護は [デプロイ](../setup/deployment.md)、秘密情報の共有範囲は [Git・Docker の公開対象](repository.md)、データの期限は [保持方針](data-retention.md) に記載しています。
