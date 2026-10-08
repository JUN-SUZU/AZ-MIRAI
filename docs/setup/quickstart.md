# 起動手順

[必要なサービス](requirements.md) を準備した後、リポジトリのルートで実行します。

## 設定ファイル

```bash
cp .env.example .env
chmod 600 .env
openssl rand -base64 32
```

生成した鍵を `DATA_ENCRYPTION_KEY` に保存し、DB と Discord・Turnstile の資格情報を入力します。鍵は既存データの復号に必要です。作り直さず、安全にバックアップしてください。[環境変数](environment.md) に各項目の説明があります。

## Node.js でアプリを動かす

```bash
npm ci
docker compose up -d --wait db
npm start
```

DB を別途用意済みなら DB の Compose 起動は不要です。`DATABASE_URL` を実際の接続先に合わせます。アプリ起動時に未適用のマイグレーションを実行します。`npm start` の事前処理で [拡張機能の配布 ZIP](../operations/extension-distribution.md) も生成します。設定した `APP_URL` を開いてください。ローカルの設定例は `http://localhost:3000` です。

## アプリも Docker で動かす

```bash
docker compose up -d --build --wait
docker compose ps
```

Compose 内ではアプリの DB 接続先を `db` に切り替えます。`POSTGRES_PASSWORD` は初期 DB のパスワードと一致させてください。URL に埋め込むため、長いランダムな英数字を使用すると設定を簡単にできます。予約文字を使う場合は URL エンコードが必要です。

初期の公開先は loopback です。外部公開は [デプロイ](deployment.md)、サーバーへの導入後は [保護設定](../guide/server-settings.md) を参照してください。
