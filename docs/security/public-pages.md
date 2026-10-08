# 公開ページとメール表示の保護

公開 URL と窓口の設定は [公開ページの設定](../setup/public-pages.md) に記載しています。この資料はメールアドレスの収集対策と検証条件を扱います。

## メールアドレスを返す条件

`PUBLIC_CONTACT_EMAIL` は通常の HTML・JavaScript・公開属性へ埋め込みません。「メールアドレスを表示する」から Turnstile を読み込み、サーバーで検証に成功した後だけ `/contact/email` で返します。ログインは不要です。

| 検証・制限 | 内容 |
| --- | --- |
| リクエスト | 同一 Origin の JSON |
| 回数 | 接続元 IP ごとに 5 分間で 5 回まで。制限のキーはハッシュ化 |
| Turnstile | ホスト名と専用 action `contact_email` を確認。メンバー認証の `verify` と区別 |
| 失敗・未設定 | アドレスを返さない |
| キャッシュ | `Cache-Control: no-store` |

検証処理は [Turnstile の公式サーバー検証仕様](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)を参照しています。

## 防げる範囲

人間確認を通過した収集や、外部で既に知られているアドレスへの迷惑メールは防げません。メールサービス側のフィルターも併用します。

Turnstile や JavaScript を使えない場合の代替窓口は運営者が設定します。問い合わせ本文や添付の個人情報は、その窓口のサービスと運営者の管理対象です。AZ-MIRAI に問い合わせ本文を受け付けて保存する機能はありません。
