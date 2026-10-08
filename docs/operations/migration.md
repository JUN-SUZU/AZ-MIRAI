# 旧 MIRAI データの移行

旧 JSON は公開せず `data/` に保管します。まず [バックアップ](backup-restore.md) と暗号化鍵の保全を行い、別 DB で取り込み結果を確認してください。

```bash
npm run db:migrate
npm run db:import -- ./data
npm run db:import -- ./data --apply
```

最初の import は確認だけで、`--apply` の指定時に書き込みます。`account.json`、`server.json`、`blacklist.json` を読み取ります。取り込み済みデータや稼働中の本人登録を不用意に上書きしないよう、出力とスクリプトのエラーを確認してください。

## 認証情報の引き継ぎ

アカウント・サーバー設定・ブラックリストを移行し、有効な生年月日と言語があれば生年月日を暗号化して保存します。旧 TOTP は暗号化して保存します。旧セッション、メール、IP キャッシュ、メッセージ本文は引き継ぎません。旧認証の有効状態は引き継がず、利用者本人の再認証が必要です。

保護設定は停止状態で取り込みます。旧ユーザー名による免除は保留表示し、サーバー管理者が Discord ID に置き換えて確認後に有効化します。旧 `authDate` は表示文字列として保持し、ロケールやタイムゾーンを推測して有効期限の根拠にしません。

初回認証日時等の列を追加する前の AZ-MIRAI 登録は、既存の認証日時・年齢・言語を初回値として引き継ぎます。保存されていなかった最初の認証日時は復元できません。生年月日のないプロフィールでの年齢計算は [再認証の説明](../guide/member-verification.md#再認証) を参照してください。

## 既存 DB へのプロフィール補完

基本データを移行済みで、プロフィールが未設定の場合に限って使います。

```bash
node --env-file=.env scripts/backfill-profiles.js data/account.json
node --env-file=.env scripts/backfill-profiles.js data/account.json --apply
```

確認を行ってから反映します。既存ユーザーの未設定プロフィールだけを補完し、本人が設定したプロフィールは上書きしません。元ファイルは変更しません。移行後は [保護設定](../guide/server-settings.md) と [再認証](../guide/member-verification.md) を確認してください。
