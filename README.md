# libx

読んだ本を記録して、自分の図書館として公開できる読書記録サービス。Cloudflare Workers（Hono）+ D1 + React。

運用の手順と、デプロイ前にオーナーが行う作業は [docs/runbook.md](./docs/runbook.md)。利用規約とプライバシーポリシーの原本は [docs/legal/](./docs/legal/)。

設計は [docs/design/](./docs/design/) にある。実装は [implementation-plan.md](./docs/design/implementation-plan.md) のマイルストーン順に進める。脅威と検証項目は [SECURITY.md](./SECURITY.md)。

## 必要なもの

- Node.js（`.node-version` のバージョン）と、それに同梱の npm
- [gitleaks](https://github.com/gitleaks/gitleaks)（pre-commit フックが使う）

## セットアップ

```sh
npm ci                                   # 依存のインストール（Git フックも入る）
cp .dev.vars.example apps/api/.dev.vars  # ローカル用のシークレット（Git 管理外）
npm run build                            # wrangler dev が配信する apps/web/dist を作る
npm run db:migrate:local -w @libx/api    # ローカル D1 にマイグレーションを適用
npm run dev                              # vite (5173) と wrangler dev (8787)
```

`npm run e2e` を初めて実行する前に、`npx playwright install chromium` で Chromium を入れる。

依存パッケージのインストール時スクリプトは、すべて実行しない設定にしてある（`package.json` の `allowScripts`）。どの依存もスクリプトなしで動く。

## コマンド

| コマンド                  | 内容                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `npm run check`           | Worker の型の生成、Biome、禁止事項の検査、ロックファイルの検査、型チェック            |
| `npm run test`            | 必須セキュリティテストの存在検査 + 単体テスト（Node）                                 |
| `npm run test:workers`    | 統合テスト（workerd 内、実 D1）                                                       |
| `npm run build`           | `_headers` と規約 HTML の生成 → Web のビルド → Worker のバンドル（production の設定） |
| `npm run verify:build`    | ビルド成果物の検査。本番に出すビルドでは `-- --release` を付ける                      |
| `npm run e2e`             | ビルド済みの成果物を `wrangler dev` で起動して Playwright を実行                      |
| `npm run format`          | Biome で整形と自動修正                                                                |
| `npm run check:sec-tests` | 必須セキュリティテスト（`[SEC-xx]`）の存在検査                                        |
| `npm run fix:lockfiles`   | ロックファイルの `resolved` を公式レジストリにそろえる（下記）                        |

## 構成

```
apps/api         @libx/api     Hono の Worker（API、HTML、埋め込み）。D1 のスキーマとマイグレーション
apps/web         @libx/web     React + Vite の SPA
packages/shared  @libx/shared  両方から使う純粋なコード（zod スキーマ、規則、セキュリティヘッダの定数）
e2e              @libx/e2e     Playwright
scripts                        ビルド・検査用のスクリプト
deploy                         デプロイジョブ専用（wrangler だけを固定）
```

## 守ること

- シークレットや実在の個人情報をコミットしない。ローカル用の値は `apps/api/.dev.vars`（Git 管理外）に置く。
- アプリのコード（`apps/api/src`、`apps/web/src`）に、テストのためだけの分岐を入れない。テストの前提状態は、テストコードから D1 に行を直接 INSERT して作る（`apps/api/test/helpers/fixtures.ts`）。
- 依存パッケージは完全一致のバージョンで固定する。
- 適用済みのマイグレーション（`apps/api/migrations/*.sql`）は変更しない。
- 規約の運営者名と連絡先など、オーナーが決める値はプレースホルダになっている。未置換のままでは `npm run verify:build -- --release` が失敗する。
- 本番の D1 の ID と Turnstile のサイトキーは、リポジトリに載せない（`apps/api/wrangler.jsonc` に書かない。`verify:build` が検査する）。GitHub の Environment `production` のシークレットに置き、デプロイジョブが差し込む（`scripts/prepare-deploy.ts`、[docs/runbook.md](docs/runbook.md) 1.3）。

### npm のレジストリにミラーを使っている場合

ロックファイルの `resolved` は、すべて `https://registry.npmjs.org/` で始まる必要がある（CI が検査する）。手元の npm がミラーやプロキシのレジストリを使う設定だと、`npm install` がそのホストを書き込む。依存を追加・更新したら `npm run fix:lockfiles` を実行して、公式レジストリの URL に直す（`integrity` は変えないので、中身が違えば `npm ci` が失敗する）。
