# 公開構成とデプロイ

公開サイトは `NODE_ENV=production`、`APP_URL=https://bot.example.com` にします。Discord Redirect と Turnstile の許可ホスト名も同じ公開アドレスに合わせます。アプリは 1 プロセスで運用してください。

## 同一ホストの Nginx

アプリを `127.0.0.1:3000` に公開し、Nginx で HTTPS を終端する構成です。証明書の取得・更新は利用する環境で設定してください。

```nginx
server {
    listen 443 ssl;
    server_name bot.example.com;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Nginx がアプリへ接続する IP を `TRUST_PROXY` に指定します。Docker のポート転送では実際の接続元がブリッジのアドレスになる場合があります。実際の経路を確認し、必要な CIDR のみを信頼してください。`true` やホップ数による一括信頼は使用しません。アプリのポートへ外部から直接到達しないようにします。

## 別ホストのプロキシ

以下は文書用アドレスによる例です。実際のサーバーとプロキシのアドレスに置き換えてください。

```dotenv
APP_BIND_IP=192.0.2.10
TRUST_PROXY=192.0.2.20/32
PORT=3000
```

Nginx の転送先は `http://192.0.2.10:3000`、接続を許可する送信元はプロキシだけに限定します。`HOST` は Node.js の待受先で、Compose 内では `0.0.0.0` に上書きされます。

## PostgreSQL 接続

DB は専用ユーザー・専用 DB を使用し、起動時の DDL 権限を付与します。Compose の DB 公開は loopback に限定されています。外部 PostgreSQL への接続には TLS と証明書検証を使用し、独自 CA は `DATABASE_CA_FILE` に指定します。Compose 内の DB 接続は平文です。

付属 Compose は `app.environment.DATABASE_URL` を内部の `db` 接続に上書きします。外部 DB を使う場合は Node.js を直接起動するか、Compose の接続先と DB 依存関係を構成し直してください。独自 CA ファイルを使うコンテナでは、そのファイルを読み取り専用でマウントし、`DATABASE_CA_FILE` にコンテナ内のパスを指定します。

## HTTP で検証する場合

`NODE_ENV=development` では HTTP の `APP_URL` を指定できます。`production` は HTTPS を必須とするため、HTTP のままでは起動しません。Discord Redirect と Turnstile の許可ホスト名を検証用 URL に合わせてください。HTTP ではセッションや拡張機能のキーを含む通信が暗号化されません。

IP 判定 API の HTTP/HTTPS 切り替えは [別の設定](ip-risk.md) です。HTTPS へ移行するときは `APP_URL`・プロキシ・Discord Redirect を合わせ、拡張機能も [新しい URL へ連携し直します](../guide/extension-settings.md#初期設定)。

## 反映と稼働確認

初回起動は [起動手順](quickstart.md)、コード・環境変数の変更は [保守](../operations/maintenance.md) を参照してください。公開文面と窓口は [公開ページの設定](public-pages.md) で確認します。
