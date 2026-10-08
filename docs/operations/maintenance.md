# アプリの更新と稼働確認

初回の起動は [起動手順](../setup/quickstart.md)、公開構成は [デプロイ](../setup/deployment.md) を参照してください。以下のコマンドは付属 Compose の例です。

## 状態を確認する

```bash
docker compose ps
docker compose logs --tail=50 app
curl -fsS https://bot.example.com/health/live
curl -fsS https://bot.example.com/health/ready
```

URL は自分の `APP_URL` に置き換えます。`/health/live` は HTTP 応答、`/health/ready` は DB と Discord Gateway の接続を検査します。OAuth・Turnstile・IP 判定・ロール権限は、実際のログインとメンバー認証でも確認してください。

## コードを更新する

1. [バックアップ](backup-restore.md)を取得し、リリースのマイグレーションと設定変更を確認します。
2. 新しいコードを配置し、必要に応じて `.env` を変更します。
3. 次のコマンドでアプリを再作成します。起動時に未適用の DB マイグレーションを実行します。

```bash
docker compose up -d --build --wait app
```

コンテナの状態・readiness・変更対象の画面を確認します。Node.js を直接起動する場合はプロセスを停止し、`npm ci` の後に `npm start` で再開します。

## 環境変数を変更する

`.env` を変更した後、次のコマンドでアプリコンテナを再作成します。

```bash
docker compose up -d --wait app
```

`docker compose restart` だけではコンテナの環境変数は更新されません。コード変更もある場合は前節の `--build` を付けます。Node.js を直接起動する場合はプロセスを再起動します。

`POSTGRES_PASSWORD` を書き換えても既存 DB のパスワードは変更されません。暗号化鍵の変更も通常の設定変更として行わないでください。[環境変数](../setup/environment.md)を確認してください。

## 定期処理と終了

監査・IP 判定関連の期限削除と認証期限後のロール再確認は毎時実行します。[保持方針](../security/data-retention.md)に従い、認証期限だけでは登録情報を削除しません。ロール同期と全体連絡の待機キューは DB に保持します。

終了時は新しい全体連絡の処理を止め、処理中の配信の完了を待ちます。中断して結果が不明な通知や脱退は自動で繰り返しません。[配信結果](../admin/broadcasts.md#配信結果と中断)と[管理操作の結果](../admin/data-actions.md#実行結果の確認)を確認してください。
