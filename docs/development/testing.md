# テストの実行と確認範囲

## 準備

Node.js 24 と `npm ci` が必要です。PostgreSQL を使うテストは専用 DB を `TEST_DATABASE_URL` に指定します。ランダム名のスキーマを作成して終了後に削除するため、スキーマを作成できるテスト用ユーザーを使ってください。本番 DB は指定しません。

```bash
export TEST_DATABASE_URL=postgresql://test_user:test_password@localhost:5432/az_mirai_test
npx playwright install --with-deps chromium
```

## コマンドと前提

プロジェクトのルートで実行します。

| コマンド | 内容 | 専用 DB | Chromium |
| --- | --- | --- | --- |
| `npm run check` | JavaScript の構文 | 不要 | 不要 |
| `npm run docs:check` | 相対ファイルリンクと環境固有情報 | 不要 | 不要 |
| `npm test` | 単体テスト全体。拡張機能と ZIP 配布も含む | 不要 | 不要 |
| `npm run test:extensions` | 拡張機能の単体テストだけを実行 | 不要 | 不要 |
| `npm run test:integration` | 認証・権限・保持期限・管理操作・索引・専用 API 等 | 必要 | 不要 |
| `npm run test:browser` | ダッシュボード・全体管理・連携管理の操作 | 必要 | 必要 |
| `npm run test:browser:broadcasts` | 全体連絡の画面・確認・結果 | 必要 | 必要 |
| `npm run test:browser:public` | 匿名の公開ページ・ZIP ダウンロード | 不要 | 必要 |
| `npm run test:browser:extensions` | 実際の拡張機能とポップアップ | 不要 | 必要 |

配布用ビルドの手順は [通常版](browser-extension.md#通常版を生成する) と [ストア提出用](../operations/extension-stores.md#提出用パッケージを生成する) にあります。

## 自動テストの対象

OAuth・Discord・Turnstile・IP 情報サービスは模擬します。実際のサーバーへの配信・脱退・ロール変更は行いません。

画面テストは文字サイズ、コントラスト、狭い画面、文字 200% 拡大、キーボードの本文スキップ、遅延読み込み、設定競合、確認操作等を検査します。公開ページは JavaScript 無効時の本文と実際の ZIP ダウンロードも確認します。

拡張機能のテストは初回の HttpOnly・SameSite Cookie 連携、Cookie を使わない再認証、認証タブを開かないこと、失敗時の待機・失効・停止、ポップアップの幅と文字拡大を確認します。ZIP 配布のテストは内容・SHA-256、任意パス・シンボリックリンク・破損の拒否、ストア設定の表示を検査します。

## 実機確認が必要な範囲

ヘッドレス環境ではサイト許可のネイティブダイアログを操作できないため、使い捨てのテスト用コピーに模擬サイトの権限を事前付与します。配布用マニフェストのサイト許可は任意のままです。

次は自動テストの結果と分けて確認します。

- 実際の Discord 同意、Turnstile、IP 情報サービスとの通信、Discord のロール権限。
- サイト許可ダイアログ、Vivaldi 固有の UI、Firefox・Safari の実機動作、Firefox Android・Safari iOS。
- ストアの署名・審査と、公開版のインストール・実際のバージョン更新。
- スクリーンリーダーによる読み上げと、実利用者による操作観察。

自動テストの成功を、これらの実施済み記録やアクセシビリティ全体への適合宣言として扱いません。実機確認の結果は対象バージョン・環境・日付を記録してください。
