# IP 判定サービスの設定

IP 判定 API の通信方式と、ウェブサイトの HTTP/HTTPS は別です。以下は `.env` の例で、反映方法は [環境変数の変更](../operations/maintenance.md#環境変数を変更する)を参照してください。既定値と設定範囲は [環境変数一覧](environment.md#ip-判定と保存期間) にあります。

## 無料 HTTP 版

```dotenv
IP_RISK_MODE=free
IP_API_KEY=
IP_RISK_URL=
IP_RISK_CACHE_HOURS=6
IP_RISK_REQUESTS_PER_MINUTE=40
```

アプリが固定のエンドポイントと取得項目を組み立てます。任意の HTTP URL やリダイレクトは受け入れません。

[ip-api の無料版](https://ip-api.com/docs/api:json)は非商用のみ、HTTPS 非対応、送信元 IP ごとに毎分 45 回までです。HTTP では IP と判定結果が暗号化されず、通信経路での閲覧・改変を防げません。

## 有料 HTTPS 版へ切り替える

[ip-api Pro](https://members.ip-api.com/) の契約キーを取得して次を設定します。アプリが Pro の HTTPS URL を生成します。

```dotenv
IP_RISK_MODE=pro
IP_API_KEY=契約したAPIキー
```

DB の再移行とサーバーの認証条件の変更は不要です。無料版と有料版のキャッシュは区別します。必要なら契約内容に合わせて `IP_RISK_REQUESTS_PER_MINUTE` を変更します。API キーをブラウザへ送信したり、アプリログへ出力したりしません。

無料版は商用利用を認めていません。商用利用を始める場合は、収益額を基準にせず契約条件に合わせて切り替えてください。

## 別サービス・無効化

`custom` では `{ip}` を含む HTTPS の `IP_RISK_URL` を指定します。必要な応答形式は `{ "status": "success", "countryCode": "JP", "proxy": false }` です。

`disabled` は外部判定を行いません。保存済みの国・VPN 条件を満たせなくなるため、対象サーバーの設定も確認してください。`IP_RISK_MODE` を省略した既存設定は、URL があれば `custom`、なければ `disabled` として扱います。

## キャッシュ・上限・障害

判定結果は `IP_RISK_CACHE_HOURS` の間再利用し、期限後の通信で再取得します。同じ IP の国・VPN 判定の変化は即時反映されない場合があります。保存期間と HMAC の扱いは [データ保持](../security/data-retention.md) に記載しています。

キャッシュがないときの呼び出しを直近 60 秒の上限で抑え、上流の残り回数・待機時間ヘッダーも反映します。同じ外向き IP を他アプリと共有する場合、その利用量は AZ-MIRAI では管理できません。

上限や障害で判定できない場合は認証を完了せず、再試行までの秒数を返します。ウェブは画面に表示し、拡張機能は [バックグラウンドで再試行](../guide/extension-troubleshooting.md#再試行と反映の遅れ)します。readiness だけでは IP サービスの通信は確認できないため、実際のメンバー認証でも検証してください。
