# バックアップと復元

バックアップには DB と `DATA_ENCRYPTION_KEY` が必要です。鍵を失うと生年月日・TOTP 秘密鍵を復号できません。`.env`、DB ダンプ、旧データは Git に入れず、暗号化した保管先でアクセスを制限します。

## SQL ダンプを取得する

```bash
mkdir -p data/backups
chmod 700 data/backups
backup_file="data/backups/az-mirai-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
set -o pipefail
docker compose exec -T db pg_dump -U az_mirai az_mirai | gzip > "$backup_file"
chmod 600 "$backup_file"
gzip -t "$backup_file"
```

これは付属 Compose の DB 名・ユーザー名の例です。独自 DB では接続先を置き換えてください。パイプの失敗と終了コードを確認し、別環境への復元を定期的に試してください。DB 更新・移行前にも取得します。

## 別の空 DB へ復元する

アプリを停止し、復元先が空の DB であることを確認します。次のコマンドは SQL 形式のダンプ用です。

```bash
docker compose stop app
set -o pipefail
gunzip -c data/backups/restore.sql.gz | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U az_mirai az_mirai
```

`restore.sql.gz` は選んだバックアップのコピー名です。既存 DB にそのまま重ねて復元しないでください。接続先を切り替える場合は `.env` も合わせます。元の暗号化鍵を配置し、マイグレーションと整合性を確認して `docker compose up -d app` で再開します。

古いバックアップの復元では、削除済みのユーザー情報や配信キューが戻る可能性があります。外部 Discord に接続する前に保持期限・削除要求・未確定配信を確認してください。古いダンプへの単純なコード巻き戻しではマイグレーションを取り消せません。

[データ保持](../security/data-retention.md) に従い、バックアップ独自の期限と削除要求の反映方法も定めます。
