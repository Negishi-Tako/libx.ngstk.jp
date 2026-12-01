# libx 品質担保の仕組み（第2版）

- ステータス: 設計レビュー（[review.md](./review.md)）とオーナー決定を反映した改訂版
- 初版 2026-11-30 / 第2版 2026-11-30 / 第2版レビュー（review.md 6章）反映 2026-11-30
- 前提: [architecture.md](./architecture.md) / [api.md](./api.md) / [implementation-plan.md](./implementation-plan.md)

## 0. 初版からの主な変更

- Go 用の lint・テスト・ビルドを削除し、**TypeScript 単一言語**の構成に置き換えた。
- OpenAPI の生成物差分チェックを削除（Hono RPC に変更したため）。
- Workers ランタイム内での統合テスト（`@cloudflare/vitest-plugin`）を追加。
- **staging を廃止**し、CD を「main → 承認 → production」の1段に簡素化。
- セキュリティヘッダの全パス検査を必須チェックに追加（review R-01）。

---

## 1. 方針（結論）

| 項目 | 決定 |
|---|---|
| リポジトリ | 公開の GitHub リポジトリ1つ。npm workspaces のモノレポ |
| パッケージマネージャ | **npm**（Node 同梱。pnpm は未導入で、3パッケージの規模なら npm workspaces で足りる） |
| lint / format | **Biome**（1ツール） |
| 型チェック | `tsc -b`（project references、`strict`） |
| 単体テスト | Vitest（Node 上） |
| 統合テスト | Vitest + **`@cloudflare/vitest-plugin`**（workerd 内で実行、実 D1） |
| ブラウザ E2E | Playwright（`wrangler dev` で動かした本番同等ビルドに対し、仮想認証器でパスキーを通す） |
| pre-commit | lefthook |
| CI | GitHub Actions。5ジョブを必須チェック |
| CD | main マージ → GitHub Environment の承認 → production へデプロイ |
| 開発プロセス | 設計 → 設計レビュー → 実装 → 実装レビュー → 最終 E2E レビュー（8章） |

---

## 2. リポジトリ構成

```
libx/
├── apps/
│   ├── api/                         # @libx/api  Hono Worker
│   │   ├── src/
│   │   │   ├── index.ts             # fetch / scheduled のエントリ
│   │   │   ├── app.ts               # ルーターの合成、AppType の export
│   │   │   ├── middleware/          # セキュリティヘッダ、Origin 検査、セッション、レート制限、エラー
│   │   │   ├── routes/              # auth.ts, me.ts, books.ts, readings.ts（privateApp）
│   │   │   ├── public/              # publicApp: routes.ts, publicQueries.ts, embed.tsx, ogp.ts
│   │   │   ├── services/            # ユースケース（認証、記録、本、アカウント削除）
│   │   │   ├── repo/                # Drizzle を使うデータアクセス
│   │   │   ├── db/schema.ts         # Drizzle スキーマ（正本）
│   │   │   ├── external/            # openbd.ts, ndl.ts, turnstile.ts, stubs/
│   │   │   └── lib/                 # 乱数、ハッシュ、時刻、署名つき Cookie
│   │   ├── migrations/              # NNNN_name.sql（drizzle-kit generate の出力 + 手修正）
│   │   ├── test/                    # 統合テスト（workerd 内）
│   │   ├── wrangler.jsonc
│   │   └── vitest.config.ts
│   └── web/                         # @libx/web  React + Vite
│       ├── src/
│       ├── public/                  # 規約の静的 HTML（docs/legal から生成）、_headers（生成）
│       └── vite.config.ts
├── packages/
│   └── shared/                      # @libx/shared  両方から使う純粋なコード
│       └── src/                     # zod スキーマ、ユーザーネーム・表示名の規則、予約語、
│                                    # エラーコード、buildShareIntent、security-headers.ts
├── e2e/                             # Playwright
├── scripts/                         # _headers 生成、規約 HTML 生成、ヘッダ検査、バンドル検査
├── docs/
│   ├── design/
│   ├── legal/                       # terms.md / privacy.md
│   └── runbook.md
├── .github/workflows/
├── biome.json
├── lefthook.yml
├── tsconfig.base.json
└── package.json                     # workspaces、共通スクリプト
```

依存方向の規則（Biome の `noRestrictedImports` で強制）:

| 規則 | 理由 |
|---|---|
| `packages/shared` は `apps/*` を import しない。Workers 固有 API・DOM API を使わない | サーバーとブラウザの両方で動かすため |
| `apps/web` が `@libx/api` から import できるのは **`import type { ... } from` の形のみ**。`import { type X }`（インライン型修飾子）は不可（Biome の `useImportType` を `separatedType` に設定）。インライン形は設定によっては副作用 import として残り、サーバーのコードがバンドルに入るため（review R2-L12） | サーバーのコードがブラウザのバンドルに入らないようにする |
| `apps/api/src/**` は `apps/api/test/**` を import しない | テスト用のソフトウェア認証器やヘルパーが本番コードに入らないようにする（review R2-05） |
| `apps/api/src/public/**` が import できるデータアクセスは `publicQueries.ts` のみ。`middleware/session.ts` と `repo/**` は不可 | api.md 4.2 の V1・V2 |
| `drizzle-orm` を import できるのは `repo/**`、`public/publicQueries.ts`、`db/**` のみ | SQL の置き場所を限定し、レビュー対象を絞る |
| `external/stubs/**` を import できるのは差し替え箇所（`external/resolve.ts`）のみ。差し替えはビルド時定数 `__LIBX_STUBS__` で囲む | スタブの混入防止（architecture.md 11.1）。エントリの `index.ts` は default 以外を export できない（workerd の制約）ので、テストから参照できるよう別ファイルにしている |

ルートの `package.json` のスクリプト（実装計画の検証コマンドはこれを指す）:

| コマンド | 内容 |
|---|---|
| `npm run check` | Worker の型の生成 + `biome ci .` + 禁止事項の検査（`scripts/check-forbidden.ts`）+ ロックファイルの検査 + `tsc -b --force` |
| `npm run test` | 単体テスト（shared、web、api の純粋ロジック） |
| `npm run test:workers` | 統合テスト（workerd 内、実 D1） |
| `npm run check:sec-tests` | 必須セキュリティテストの存在検査（3.3）。`npm run test` の中でも実行する |
| `npm run build` | 規約 HTML 生成 → `_headers` 生成 → `vite build` → `wrangler deploy --dry-run --outdir dist`（Worker のバンドル） |
| `npm run verify:build` | ビルド成果物の検査（3.4） |
| `npm run e2e` | ビルド済み成果物を `wrangler dev` で起動して Playwright を実行 |
| `npm run dev` | `vite`（5173、`/api`・`/users`・`/embed` を 8787 にプロキシ）と `wrangler dev`（8787）を並行起動 |

バージョン固定: `.node-version`、`package-lock.json`（`npm ci` のみ使用）、`hono`・`drizzle-orm`・`@simplewebauthn/*`・`wrangler` は完全一致のバージョン指定。`hono` はルートに1つだけ入れ、サーバーとクライアントで同一にする（Hono RPC の要件）。

---

## 3. 検査とテスト

### 3.1 静的検査

| 種別 | 内容 |
|---|---|
| フォーマット・lint | Biome。error にする規則: `noExplicitAny`、`noDangerouslySetInnerHtml`、`noRestrictedImports`（2章）、未使用の変数・import、React hooks の規則、`noConsole`（構造化ログのラッパーのみ許可） |
| 型チェック | `tsc -b`。`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`。Worker のランタイムの型は `wrangler types` の出力を使う（バインディングと設定値の型は `apps/api/src/env.ts` に手で書く。シークレットの型が `.dev.vars` の有無に左右されないように） |
| 禁止事項（lint + 実装レビュー） | **テスト用にログイン状態や検証結果を作る分岐をアプリのコードに入れない**（実装レビューで `test`・`stub`・`bypass`・`skip` を含む条件分岐を検索して確かめる）、`Math.random()`（乱数は `crypto.getRandomValues` のラッパーのみ）、文字列連結での SQL 組み立て（Drizzle のビルダか `sql` タグのプレースホルダのみ）、`eval`・`new Function`、`innerHTML` への代入 |

### 3.2 単体テスト（Vitest、Node）

対象は入出力だけで決まるロジック。

- `packages/shared`: 画面遷移先の検証関数（`/` で始まり `//`・`/\` で始まらないパスのみ受け付け、外部 URL は無視する。ログイン後の `?next=` などを作る場合は必ずこれを通す。review R2-L09）、ユーザーネームの規則と予約語、表示名の検証（NFC、制御文字、禁止語）、ISBN の正規化、`buildShareIntent`（公開設定の全組み合わせ、エンコード、長いタイトルの省略）、カーソルの符号化、セキュリティヘッダの定数から `_headers` を生成する関数。
- `apps/api`: 署名つき Cookie の署名・検証・期限、ハッシュ、外部 API の応答のパース（記録済みフィクスチャ、壊れた応答、許可リスト外の書影 URL）。
- `apps/web`: Testing Library で、状態遷移のある部品（登録フォーム、読書の登録・読了、公開設定、共有ボタンの出し分け）。

### 3.3 必須セキュリティテスト（ID つき、存在を CI で検査）

Worker を本物のランタイムで動かし、マイグレーションを適用した D1 に対して HTTP レベルで検査する（`@cloudflare/vitest-plugin`）。外部サービス（openBD、NDL、Turnstile）は `external/` のインターフェースをテスト用実装に差し替える。WebAuthn の認証器は `apps/api/test/` のソフトウェア実装を使う。**ログイン済みの状態は、テストコードから D1 にセッション行を直接 INSERT して作る**（アプリ側に注入用の分岐を作らない）。

**存在の検査（review R2-07）:**

- 下表の各 ID を、テスト名に `[SEC-04]` の形で含める（1つの ID に複数のテストがあってよい）。
- `scripts/check-security-tests.ts`（`npm run check:sec-tests`）が、`apps/api/test/`・`packages/shared/`・`e2e/` のテストファイルから ID を集め、**下表のすべての ID に少なくとも1つのテストがあること**を検査する。ID の一覧の正本はこのスクリプト内の配列で、本表と一致させる。`.skip`・`.todo` のテストは数えない。
- まだ実装していない ID は `security-tests.pending.json`（ID の配列）に入れる。スクリプトは「pending に無い ID にテストが無い」「pending にある ID にテストがある（消し忘れ）」のどちらでも失敗する。各マイルストーンは、担当の ID を pending から外すことを完了条件にする（implementation-plan.md）。**M8 の完了時に pending が空でなければ失敗**（`--require-empty`）。
- 実装レビューでは、主要な防御（Origin 検査、可視性の WHERE 句、`consumed_challenges` の INSERT、V9 の条件、Turnstile の `hostname` 照合）を一時的に外すと該当テストが失敗することを、少なくとも1回確かめる（8.4）。

| ID | 群 | 内容 | 種別 | 担当 |
|---|---|---|---|---|
| SEC-01 | 可視性マトリクス | プロフィール公開/非公開 × 記録 公開/非公開 × 閲覧者 匿名/他人/本人 × 経路 公開JSON/埋め込み/OGP の全組み合わせ。非公開と不存在で、ステータス・本文・libx が付けるヘッダが一致（`cf-ray`・`date` は除く） | 統合 | M5 |
| SEC-02 | 公開応答のフィールド固定 | 公開 JSON のキー集合をゴールデンファイルで固定 | 統合 | M5 |
| SEC-03 | 公開系は Cookie を無視 | 本人のセッション Cookie を付けても公開系の応答が変わらない | 統合 | M5 |
| SEC-04 | 認証 | チャレンジの再利用拒否（同じ応答の再送、同時送信で片方だけ成功）、オリジン不一致、他人の user handle、`add` フローを別セッションで完了できない、セッション失効後は 401、最後のパスキーの削除拒否（同時実行を含む） | 統合 | M2 |
| SEC-05 | 再認証 | 10分を過ぎると `reauth_required`、別人のパスキーでは通らない、UV なしの応答は通らない、再認証でセッションのユーザーとトークンが変わらない、復旧セッションは再認証できない | 統合 | M2 |
| SEC-06 | 復旧 | コードは1回だけ使える、復旧セッションで呼べるのは5つの API だけ、**発行から15分を過ぎると 401（途中で API を呼んでも延びない）**、パスキー追加で昇格しセッションが発行し直され旧トークンは 401 | 統合 | M2 |
| SEC-07 | CSRF と入力の上限 | `Origin` 不一致・欠落、`Content-Type` 違いの状態変更リクエストが拒否される。16KB を超えるボディは 413 | 統合 | M1 |
| SEC-08 | 所有者確認 | 他人の記録・パスキー・セッションの ID に対する GET/PATCH/DELETE がすべて 404。他人の手入力本の ID で記録を作れない（V9） | 統合 | M2（パスキー・セッション）、M4（記録・本） |
| SEC-09 | 上限と件数 | 記録3,000件、手入力本3,000件、日次300回、セッション20（超えたら最古が失効）。非正規化した件数が作成・更新・公開設定変更・削除の後に実数と一致 | 統合 | M2（セッション）、M3（本）、M4（記録） |
| SEC-10 | 匿名リクエストは D1 に書かない | 匿名で呼べる全ルートを呼んだ前後で、全テーブルの行数が変わらない。対象: `username-available`、`register/options`、`login/options`、失敗する `register/verify`・`login/verify`・`recovery`、`/healthz`、`/readyz`、**公開系の全ルート（`/api/v1/public/*`、`/users/*`、`/embed/*`）**。対象ルートの一覧はテスト内の配列に持ち、M5 で公開系を追加する | 統合 | M2、M5 で拡張 |
| SEC-11 | ユーザーネームと墓標 | 予約語、正規化。**墓標にある名前・使用中の名前・同じ名前の同時登録**の3ケースで、ユーザー・パスキー・セッションが残らない（同時登録は片方だけ成功）。アカウント削除後に同じ名前で登録できない。`retired_usernames` の列はユーザーネームのみで、削除後に他の表へ当該ユーザーの行が残らない | 統合 | M1（制約）、M2（登録）、M7（削除） |
| SEC-12 | エスケープ | 表示名・タイトルに `<script>`、`"><img onerror=...>`、`</title><script>`、`"` と `>` を含む文字列を入れても、`/users/*` の OGP（**属性値から抜け出さない**、`<title>` から抜け出さない）と `/embed/*` の HTML がエスケープされる。許可リスト外の `cover_url` が出力されない | 統合 | M5 |
| SEC-13 | Worker が生成する応答のヘッダ | `/api/v1/me`、`/api/v1/public/users/x`、`/users/x`、`/embed/users/x`、未定義の `/api/v1/nope`（JSON 404）の応答ヘッダが `security-headers.ts` の定義と一致。`/embed/*` だけ `frame-ancestors *`、他は `'none'`。公開系に `X-Robots-Tag: noindex` | 統合 | M0、M5 で拡張 |
| SEC-14 | CORS | `/api/v1/public/*` のみ `Access-Control-Allow-Origin: *`、`Allow-Credentials` なし。他は CORS ヘッダなし | 統合 | M5 |
| SEC-15 | Turnstile | トークン無し、不合格、`hostname` 違い、`action` 違い、siteverify の 500、タイムアウトの各ケースで `register/options` が拒否され、**フロー Cookie が発行されない** | 統合 | M2 |
| SEC-16 | フロー Cookie | 署名の不一致、ペイロードの改変、期限切れ、**期限を300秒より先に延ばしたもの（正しい鍵で署名しても拒否）**、種別の取り違え（`login` の Cookie を `reauth`・`add`・`register` の verify に使う等）、Cookie 無し、がすべて 401。Cookie の属性が `__Host-libx_flow; HttpOnly; Secure; SameSite=Strict; Path=/` | 統合 | M2 |
| SEC-17 | レート制限 | 登録・復旧コード・ログイン・公開系で上限を超えると 429 と `Retry-After`。キーは `CF-Connecting-IP`（`X-Forwarded-For` を変えても回避できない） | 統合 | M2、M5 で公開系 |
| SEC-18 | 削除後のセッション | アカウント削除後、削除前のセッション Cookie で `/api/v1/me` が 401 | 統合 | M7 |
| SEC-19 | 非公開化・削除の即時反映 | 公開 → 非公開、記録の非公開化、記録の削除、アカウント削除の**直後のリクエスト**で、公開 JSON・埋め込み・OGP が 404 または当該記録を含まない（サーバー側にキャッシュが無いこと） | 統合 | M5（非公開化・記録）、M7（アカウント削除） |
| SEC-20 | 文字の規則 | 表示名・パスキーのラベル・手入力のタイトルと著者で、制御文字・Bidi 制御・ゼロ幅文字・改行が拒否される。表示名の禁止語。NFC 正規化 | 単体 + 統合 | M1（規則）、M2（ラベル）、M3（本） |
| SEC-21 | 環境とスタブ | `ENVIRONMENT` が未設定・未知の値なら全リクエストが 500。`ENVIRONMENT=production` では `EXTERNAL_STUBS=1` でもスタブが使われない | 統合 | M0 |
| SEC-22 | 遷移先の検証 | 遷移先の検証関数が `https://evil.example`、`//evil.example`、`/\evil.example`、`javascript:` を拒否する | 単体 | M1 |
| SEC-E1 | 静的ページと `/assets/*` のヘッダ | `/`、`/settings`、`/terms`、未知のパス（SPA フォールバック）にアプリ用のセキュリティヘッダと `Cache-Control: no-cache` が付く。`/assets/*` に `nosniff` と `sandbox` つき CSP が付く（Vitest 連携では静的アセットが公開されないため E2E に置く） | E2E | M0 |
| SEC-E2 | フレーム制御 | 別オリジンのページに `/settings` を iframe で入れると表示されず、`/embed/...` は表示される。埋め込み HTML に `<script>` が無い | E2E | M5 |
| SEC-E3 | CSP 違反なし | 全画面の操作で CSP 違反がコンソールに出ない。Turnstile が動く | E2E | M8 |

### 3.4 ビルド成果物の検査（`npm run verify:build`）

| 検査 | 内容 |
|---|---|
| `_headers` の一致 | `apps/web/dist/_headers` が `security-headers.ts` から再生成したものと一致 |
| バンドルにサーバーのコードが無い | 目印の定数（`__LIBX_SERVER_ONLY__`。`apps/api/src/lib/server-only.ts` に置き、`index.ts` と `app.ts` が import する）が `apps/web/dist` に含まれない。Worker のバンドルには含まれること（検査が空振りしていないこと）も確かめる |
| スタブの扱い | production 用の Worker バンドルに `__LIBX_STUB_MARKER__` が含まれない（目印は実行時に使う値にしてあり、スタブを入れたビルドには残ることを、同じスクリプトが `--env local` のビルドで確かめる）。ソースマップの `sources` に `external/stubs/` が無い。production の `vars` で `ENVIRONMENT` が `"production"`、`EXTERNAL_STUBS` が無い |
| Turnstile の期待値 | production の `vars` で `TURNSTILE_EXPECTED_HOSTNAME` が `"libx.ngstk.jp"`、`TURNSTILE_EXPECTED_ACTION` が `"register"` |
| `/assets/` の中身 | `apps/web/dist/assets/` に `.html` と `.svg` が無い（SVG のアイコンはコンポーネントとしてインライン化する。画像ファイルはラスタ形式にする） |
| 規約のプレースホルダ | production ビルドで `{{OPERATOR_NAME}}` などが未置換なら失敗 |
| 公開エンドポイントの無効化 | `wrangler.jsonc` に `"workers_dev": false` と `"preview_urls": false` がある（review M-01） |
| HTML の経路 | `assets.run_worker_first` が `["/*", "!/assets/*"]`、`assets.not_found_handling` が `"none"`（SPA フォールバックを Static Assets に任せない） |
| OGP の書き換え先 | `dist/index.html` に、Worker が `content` を書き換える meta（description、robots、og:type、og:title、og:description、og:url、og:image、twitter:card）と `<title>` がある。`dist/assets/embed.css` がある |
| オーナーが決める値 | 規約・ポリシーのプレースホルダ（`{{...}}`）と、`wrangler.jsonc` の `REPLACE_WITH_...`（D1 の ID を除く）が未置換なら、`--release` を付けたときに失敗（付けないときは警告） |
| リポジトリに載せない値 | 本番の D1 の ID と Turnstile のサイトキーが `wrangler.jsonc` に**書かれていない**こと: `d1_databases[0].database_id` がプレースホルダ `REPLACE_WITH_D1_DATABASE_ID` のまま、トップレベルの `vars` に `TURNSTILE_SITE_KEY` が無い、`secrets.required` に `TURNSTILE_SITE_KEY` がある（`--release` の有無によらず失敗）。本番の値の差し込みと、差し込んだ後の検査（プレースホルダが残っていないこと）は、デプロイジョブで行う（6.1） |
| サイズ | Worker のバンドルサイズと、Web の初期 JS の gzip サイズを出力（200KB 超で警告） |

### 3.5 ブラウザ E2E（Playwright）

`npm run build` の成果物のうち Web（`apps/web/dist`）を、`wrangler dev --env local`（ローカル D1 にマイグレーション適用、外部サービスはスタブ）で起動し、Chromium と CDP の仮想認証器で実行する。Worker は、スタブを含める必要があるので、production 用のバンドル（`apps/api/dist`）ではなく、同じソースを local の設定で組み直したものが動く（production 用のバンドルは `verify:build` と `deploy-check` で検査する）。

1. パスキーで登録 → 復旧コード表示 → ログアウト → パスキーでログイン
2. 本を検索 → 読み始める → 読了にする → 本棚に並ぶ。読了済みの本を開始日なしで登録できる
3. ISBN の無い検索結果を選んで登録できる
4. 公開にする → 未ログインの別コンテキストで `/users/{username}`、公開 JSON、`/embed/...` が見える
5. 非公開にする / 1冊だけ非公開にする → 別コンテキストから見えない（404、汎用 OGP）
6. 共有ボタン: 公開記録は URL つき、非公開プロフィールは URL なし、非公開記録はボタンなし。`href` が期待どおり（X へは遷移しない）
7. 復旧コードでログイン → パスキー追加 → 通常の画面に入れる
8. パスキー削除で再認証を求められ、再認証後に削除できる
9. アカウント削除 → 公開 URL が 404、同じユーザーネームで再登録できない
10. `[SEC-E2]` 別オリジンのページ（Playwright が配信するテスト用 HTML）に `/settings` を iframe で入れると表示されず、`/embed/...` は表示される
11. `[SEC-E3]` 全画面で CSP 違反がコンソールに出ない。主要画面に axe の自動検査を通す
12. `[SEC-E1]` 静的ページ（`/`、`/settings`、`/terms`、未知のパス）と `/assets/*` の応答ヘッダが定義と一致する

---

## 4. pre-commit（lefthook）

| フック | 実行内容 |
|---|---|
| pre-commit | 変更ファイルに対し Biome（format + lint）、gitleaks（ステージ分） |
| pre-push | `npm run check` と `npm run test` |

重い検査（統合テスト、E2E）は CI に任せる。

---

## 5. CI（GitHub Actions）

PR と main への push で実行。サードパーティ Action はコミット SHA で固定、`permissions` は既定 `contents: read`、**`pull_request_target` と `workflow_run` は使わない**、フォークの PR にシークレットを渡さない。依存のインストールは `npm ci` のみ。

| ジョブ | 内容 | 必須 |
|---|---|---|
| `check` | `npm run check` | ○ |
| `test` | `npm run test`（`check:sec-tests` を含む）+ `npm run test:workers` | ○ |
| `build` | `npm run build` + `npm run verify:build`。成果物（`apps/web/dist`、Worker のバンドル、`migrations/`、`wrangler.jsonc`）をアーティファクトとして保存 | ○ |
| `deploy-check` | デプロイジョブの手順を、本番に触れない範囲で確かめる（シークレット無し）: `scripts/prepare-deploy.ts` が値なしでは失敗すること → 実在しない値での差し込みと検査 → `deploy/` の wrangler だけで、マイグレーションをローカルの D1 に適用 → ビルド済みのバンドルを `--no-bundle --secrets-file --dry-run` で送れること（バンドルが1バイトも変わらない、サイトキーが値を伏せたバインディングとして渡る） | ○ |
| `e2e` | `build` の成果物で `npm run e2e` | ○ |
| `security` | `npm audit --omit=dev --audit-level=high`、gitleaks（履歴全体）、マイグレーションの検査（既存ファイルの変更禁止、連番）、**ロックファイルの検査**（`package-lock.json` と `deploy/package-lock.json` の `resolved` がすべて `https://registry.npmjs.org/` で始まること。外部 PR がロックファイルで別の配布元を指すのを防ぐ）、ライセンス一覧の出力 | ○ |
| `codeql` | CodeQL（JavaScript/TypeScript）。週次 + PR | 任意 |

### 5.1 ブランチ保護（`main`）

- 直接 push 禁止、PR 必須、force push・削除禁止、線形履歴（squash マージ）。
- 必須ジョブがすべて成功し、ブランチが最新であること。管理者にも適用。
- 承認者数は 0（個人開発で自己承認ができないため）。代わりに、PR テンプレートで**実装レビュー（サブエージェント）の結果の記載を必須**にする。
- リポジトリは公開なので、GitHub の secret scanning と push protection を有効にする。

公開リポジトリとしての設定（review R2-06。設定はオーナー作業、architecture.md 12章の8）:

- Actions の設定で、**外部の貢献者からのワークフロー実行に承認を要求**（対象は全ての外部協力者）。`GITHUB_TOKEN` の既定権限は read。
- Environment `production`: Required reviewers（オーナー）、**Deployment branches は `main` のみ**。
- PR で走るジョブ（`check`・`test`・`build`・`e2e`・`security`）はシークレットを一切使わない。

### 5.2 依存関係とシークレットのスキャン

| 対象 | 手段 |
|---|---|
| npm の既知脆弱性 | `npm audit`（CI、週次スケジュール） |
| 更新 PR | Dependabot（npm / github-actions、週1回、グループ化）。`hono`、`@simplewebauthn/*`、`drizzle-orm`、`wrangler` は自動マージせず、リリースノートを読んで手で上げる |
| インストール時スクリプト | CI とデプロイでは `npm ci --ignore-scripts` を基本にし、必要なパッケージ（`workerd`、`esbuild` など、インストール後スクリプトでバイナリを取得するもの）だけ明示的に許可する。許可リストは M0 で確定 |
| シークレット | gitleaks（pre-commit と CI）、GitHub の secret scanning と push protection |
| ライセンス | 依存追加時に実装レビューで確認 |

---

## 6. CD（staging なし）

### 6.1 流れ

```mermaid
flowchart LR
  PR[PR] -->|必須チェック成功 + squash| M[main]
  M --> B[build ジョブ<br/>シークレット無し。成果物を保存]
  B --> G{Environment production<br/>オーナーの承認}
  G --> DP[deploy ジョブ: 本番の値の差し込みと検査<br/>D1 の ID、Turnstile のサイトキー]
  DP --> D0[Time Travel の復元点を記録]
  D0 --> D1[D1 マイグレーション適用]
  D1 --> D2[wrangler deploy（ビルド済み成果物）]
  D2 --> D3[スモークテスト]
  D3 -->|失敗| RB[wrangler rollback]
```

- main への push でデプロイ用ワークフローが始まり、**GitHub Environment `production` の承認待ち**で止まる。オーナーが承認すると本番に出る。
- **ビルドとデプロイは、`push`（main）で起動する同じワークフローの実行内のジョブ**として書く（review R2-06）。`workflow_run` で別のワークフローの成果物を取り込まない（PR のビルドが作った成果物が混ざるのを防ぐ）。アーティファクトは同じ実行のものだけを取得する。**デプロイジョブではキャッシュを復元しない。**
- **デプロイジョブを最小にする。** `CLOUDFLARE_API_TOKEN` を持つジョブでは、プロジェクトの依存のインストールもビルドも行わない。`build` ジョブの成果物を受け取り、マイグレーションの適用とデプロイ（ビルド済みバンドルをそのまま送る）だけを実行する。
- **本番の D1 の ID と Turnstile のサイトキーは、リポジトリにもビルドの成果物にも入れない**（オーナーの決定。2026-12-01）。GitHub Environment `production` のシークレット `D1_DATABASE_ID` と `TURNSTILE_SITE_KEY` に置き、デプロイジョブが、wrangler を実行する前に `node scripts/prepare-deploy.ts` で差し込む。
  - D1 の ID: 成果物の `wrangler.jsonc` のプレースホルダを置き換える。未設定・UUID でない値は、値を含まないメッセージで失敗する。
  - サイトキー: `wrangler deploy --secrets-file` に渡すファイルに書き出し、Workers Secret としてデプロイと一緒に送る（コードは `env.TURNSTILE_SITE_KEY` を読むだけで、var か secret かを区別しない）。トップレベルの `vars` には置かない（同じ名前の var と secret は衝突する）。未設定・公式テスト用キーは失敗する。
  - 差し込んだ後の検査（プレースホルダが残っていない、`database_id` が UUID、`vars` にサイトキーが無い）も同じスクリプトが行う。`build` ジョブの `verify:build -- --release` は、この2つを求めない（3.4）。
  - 値はログに出さない（スクリプトは値を出力しない。Time Travel の出力は UUID の形の値を伏せてから Summary に書く）。この2つのシークレットは、差し込みのステップにだけ渡す。
  - **この2つは機密の値ではない。** サイトキーはブラウザに配る公開値で、D1 の ID は単体ではアクセスに使えない。シークレットに置くのは「リポジトリに載せない」という方針のためで、機密性の境界として当てにしない（architecture.md 11.2）。
  - サイトキーを手で `wrangler secret put` する方式にしなかった理由: (1) デプロイのたびに同じ経路で渡すので、初回デプロイ（Worker がまだ無い）でも、登録し忘れでも、サイトキーの無い Worker が動かない（`secrets.required` に入れてあり、渡さない `wrangler deploy` は wrangler が失敗させる）。(2) 値の形式を、デプロイの前に機械的に検査できる。(3) `deploy-check` が同じ手順を `--dry-run` まで毎回確かめられる。実際のアップロード（`--secrets-file` で送った値が Workers Secret として保存されること、既存の3つのシークレットが残ること）は本番でしか確かめられない【未確認。verified-facts.md 44】。
- **デプロイ用の道具は `deploy/package.json` と `deploy/package-lock.json` に分ける**（wrangler だけを完全一致で固定）。デプロイジョブは `deploy/` でだけ `npm ci --ignore-scripts` を実行する。完全性はロックファイルのハッシュで担保する。
- ビルド済みバンドルを wrangler に渡す具体的なオプションは M8 で公式ドキュメントを確認して決める【未確認】。
- この構成でも、CI のトークンが漏れれば本番を改ざんできる。承認ゲートは「意図しないデプロイ」を防ぐもので、侵害された CI への防御ではない（architecture.md 14章の受容リスク3）。
- スモークテスト: `/healthz` が 200、`/readyz` が 200（D1 に到達）、`/` が 200 でセキュリティヘッダつき、存在しないユーザーの公開 API が 404、`/terms` が 200、`*.workers.dev` に到達できない。オーナーの公開プロフィールができた後は、その公開 API が 200 であることも加える（設定値 `SMOKE_USERNAME`、未設定なら省略）。

### 6.2 DB マイグレーション

| 規則 | 内容 |
|---|---|
| 生成 | Drizzle のスキーマを変更 → `drizzle-kit generate` で SQL を出力 → 内容を読み、必要なら手で直す（CHECK 制約、部分インデックス） |
| 適用 | `wrangler d1 migrations apply libx-prod --remote`。local と統合テストも同じ SQL ファイルを適用する |
| 不変 | 適用済みファイルは変更しない（CI で検査） |
| 順序 | **マイグレーション → デプロイ。** そのため「1つ前のコードでも動く」変更に限る（列・表の追加、NULL 可または既定値つき） |
| 破壊的変更 | 2回のリリースに分ける。(1) 追加 + 新旧両対応のコード (2) 次のリリースで旧列を削除 |
| 復旧 | 適用前に D1 Time Travel の復元点を記録。失敗時はコードを `wrangler rollback`、必要なら DB を復元点へ戻す。手順は `docs/runbook.md` |

**staging が無いことへの補い:** マイグレーションは必ず (a) 空の DB への全適用 と (b) 1つ前のスキーマにテストデータを入れた状態からの適用 の両方を統合テストで実行する。本番 D1 と同じデータで試すことはできないので、データを書き換えるマイグレーション（UPDATE を含むもの）は、実行前に `wrangler d1 execute --remote` で対象行数を確認する手順を runbook に書く。

### 6.3 デプロイ後の確認と監視

- Workers のダッシュボードで CPU 時間、エラー率、リクエスト数。D1 の読み取り・書き込み行数。
- Cloudflare の請求通知（利用量アラート）を設定する（architecture.md 11.3）。
- ログ: 構造化 JSON。ユーザーネーム、トークン、Cookie、IP を出さない。エラーコードとルート名を出す。
- **プラットフォームが自動で残すログの確認（review L-12, R2-L11）:** Workers Logs などのリクエストのメタデータに `Cookie` ヘッダの値が含まれないか、**URL のクエリ（書誌の検索語、重複チェックのユーザーネーム）が記録されるか**を、最終 E2E レビューでダッシュボードと `wrangler tail` を見て確かめる。Cookie が含まれる場合はヘッダの記録を止める設定にする。クエリが記録される場合は、プライバシーポリシーの「アクセスログ」に検索語が含まれうることを書く。
- バックアップ（review L-13）: Time Travel のみに頼ることを受容する。希望する場合の手順（月1回 `wrangler d1 export` を手元に暗号化保管）を runbook に書く。

### 6.4 runbook に書く手順

- **マイグレーションと復元の注意（review R2-L10）:**
  1. Time Travel での復元は最後の手段。**復元点以降の全利用者の書き込みが失われる**ことを承知のうえで行う。
  2. 1つのマイグレーションファイルには1つの変更だけを入れる。`CREATE`・`ALTER ... ADD` 以外（UPDATE・DELETE・表の作り直し）を含むものは、オーナーが SQL の内容を読んでから Environment の承認を出す。`wrangler d1 migrations apply` が1ファイルを原子的に適用するかは【未確認】なので、途中で失敗しても壊れない単位に分ける。
  3. ロールバックしたコードが、新しいコードが書いた値を読めること（列の値の意味を変えていないこと）をリリース前に確かめる。
- **請求の異常時（open-questions D5）:** 請求通知が届いたら、ダッシュボードでどのルートに集中しているかを見て、WAF ルールで遮断するか、該当ルートを一時的に止める。
- **墓標からの削除（open-questions D7）:** 本人から請求があった場合に `retired_usernames` から1行を消す SQL と、消すとその名前を他人が取得できるようになることの確認。
- **Cloudflare API トークンの更新:** 有効期限前に新しいトークンを発行して Environment のシークレットを差し替える手順。
- その他: デプロイ、ロールバック、DB の復元、Secret のローテーション（`FLOW_SIGNING_KEY` を替えると進行中の認証フローが5分間失敗するだけで、セッションには影響しない。`IP_HASH_KEY` を替えると当日の IP 別カウンタがリセットされる）、**緊急時の公開停止**（規約違反の公開プロフィールを `wrangler d1 execute` で `profile_visibility = 'private'` にする SQL。専用機能は無い）、全セッションの失効、権利者からの書影削除要請への対応（該当 `books.cover_url` を空にする SQL）。

---

## 7. セキュリティの既定値

値の正本は `packages/shared/src/security-headers.ts`。

| 項目 | 既定 |
|---|---|
| 共通ヘッダ | `Strict-Transport-Security: max-age=31536000`（`includeSubDomains` は付けない。親ドメインはオーナーの別サイト）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`Cross-Origin-Opener-Policy: same-origin`、`Permissions-Policy`（`publickey-credentials-get` と `publickey-credentials-create` を self のみ、カメラ・マイク・位置情報などは無効） |
| CSP（アプリ: `/embed/*` 以外の HTML） | `default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' <書影ホスト>; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` + `X-Frame-Options: DENY` |
| CSP（埋め込み: `/embed/*`） | `default-src 'none'; img-src 'self' <書影ホスト>; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *`（`X-Frame-Options` は付けない） |
| API の応答 | `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`、`X-Content-Type-Options: nosniff` |
| `/assets/*`（`_headers`） | ファイル名にハッシュの付かないもの（`embed.css`、`legal.css`）は、内容のハッシュを `?v=` に付けて参照する（`verify:build` が検査する）。`X-Content-Type-Options: nosniff`、`Cache-Control: public, max-age=31536000, immutable`、`Cross-Origin-Resource-Policy: same-origin`（埋め込み用 CSS は libx オリジンの iframe 文書から読まれるので同一オリジンで足りる）、`Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'self'; sandbox`（review R2-L03） |
| `/og/*`（OGP 用の画像。Worker 経由） | 共通ヘッダ + `Cross-Origin-Resource-Policy: cross-origin`（review R2-L13） |
| HTML の応答 | `Cache-Control: no-cache`（公開系の `/users/*`・`/embed/*` は `public, max-age=60`） |
| キャッシュ | Worker 側ではキャッシュしない（Cache API を使わない）。公開系のブラウザ向け `max-age=60` が、非公開化・削除後に古い内容が見えうる最大時間 |
| noindex | `/users/*`、`/embed/*`、`/api/v1/public/*` に `X-Robots-Tag: noindex` |
| 入力 | 文字数上限を zod スキーマに記載。リクエストボディは 16KB 上限 |
| 比較 | トークン・ハッシュ・HMAC の比較は定数時間（WebCrypto の `verify` を使うか、自前の定数時間比較） |
| 外部リンク | `rel="noopener noreferrer"`。書影の `<img>` に `referrerpolicy="no-referrer"` |
| 外部への通信 | すべての `fetch` に5秒のタイムアウト。応答は 1MB で打ち切る。XML パーサは実体参照の展開を無効にする |
| 画面遷移先 | クエリ引数などで受け取る遷移先は、`packages/shared` の検証関数を通したパスのみ使う |
| スタブ | 有効になるのは `ENVIRONMENT === "local" && EXTERNAL_STUBS === "1"` のときだけ。未知の `ENVIRONMENT` では全リクエスト 500。production のバンドルから除去（architecture.md 11.1） |

React でインラインスタイル属性を使うと `style-src 'self'` に違反する。スタイルは CSS ファイルに書く（動的な値は CSS 変数をクラスで切り替える）。この制約で実装が難しい箇所が出た場合は、設計に戻して CSP を見直す（勝手に緩めない）。

---

## 8. 開発プロセスと完了条件（Definition of Done）

各段階はサブエージェントが担当し、オーナーが段階の境目で承認する。レビュー担当は、対象を作ったエージェントの結論ではなく成果物そのもの（文書・差分・動作環境）を受け取る。

### 8.1 設計

- 対象機能の範囲、データモデルと API の変更、可視性・認可への影響、失敗時の挙動が文書になっている。
- 外部サービスの仕様に依存する箇所は、出典と確認日、未確認の別が書かれている。
- オーナー判断が要る点が open-questions に選択肢・推奨つきで出ている。
- 既存の設計文書と矛盾しない。

### 8.2 設計レビュー

- 脅威シナリオごとに「攻撃者・手順・結果・対策の有無」を検討した記録がある。
- 指摘は重大度つき。必須修正はすべて設計に反映済みか、オーナーが受容を明示。
- SECURITY.md が設計と一致している（レビュー担当が更新）。
- オーナーの承認。

### 8.3 実装（マイルストーン単位。implementation-plan.md）

- マイルストーンの範囲どおりに実装され、範囲外の変更が無い。
- そのマイルストーンの「検証コマンド」がすべて成功する。CI の必須ジョブがすべて成功。
- 新しい振る舞いにテストがある。そのマイルストーンが担当する必須セキュリティテスト（3.3 の ID）がすべて実装され、`security-tests.pending.json` から外れている（`npm run check:sec-tests` が成功）。
- implementation-plan.md の該当マイルストーンの「守るべき要求」をすべて満たしている。
- マイグレーションは前方互換。
- 新しいシークレット・設定値・外部送信先があれば、`.dev.vars.example`、architecture.md の表、プライバシーポリシーの棚卸しが更新されている。
- 設計と違う実装が必要になった場合は、実装を進める前に設計文書を更新し、理由を PR に書く。
- PR の説明に、変更内容、確認方法、未対応事項がある。

### 8.4 実装レビュー

- 差分全体を読み、正しさ（境界値、エラー処理、競合）、設計との一致、テストの妥当性（テストが失敗しうるか）を確認した記録が PR にある。
- セキュリティ観点: すべての `/me/*` のクエリに所有者条件があるか、公開系が Cookie とリポジトリ層を参照していないか、出力エスケープ、SQL、ログへの機微情報、依存の追加、SECURITY.md 4章の不変条件。
- 主要な防御（Origin 検査、可視性の WHERE 句、`consumed_challenges` の INSERT、V9 の条件、Turnstile の照合）のうち、そのマイルストーンで入ったものを一時的に外し、該当する必須セキュリティテストが失敗することを確かめた記録がある。
- アプリのコードに、テスト用にログイン状態や検証結果を作る分岐が無いことを検索して確かめた。
- 指摘は重大度つき。必須修正はすべて解消され、再確認済み。
- レビュー担当が CI の結果を確認している。

### 8.5 最終 E2E レビュー

staging が無いので、2段階で行う。

**(a) リリース前: local の本番同等ビルドに対して**

- `npm run build` の成果物を `wrangler dev` で起動し、3.5 の E2E シナリオと SECURITY.md 5章のチェックリストのうち local で確認できる項目を実施。
- 応答ヘッダ（CSP、`frame-ancestors`、Cookie 属性、CORS、noindex）を全代表パスで確認。
- 規約・プライバシーポリシーが実装と一致（棚卸し表、外部送信先、保存期間、墓標の記載）。

**(b) 初回リリース時: 告知前の production に対して**

- デプロイ後、オーナーが告知する前に、テスト用アカウントで次を確認する。確認後、テスト用アカウントは削除する（ユーザーネームは墓標として残るので、`e2e_` で始まる名前を使う）。
  - 実機のパスキー（少なくとも iOS Safari とデスクトップ Chrome）での登録・ログイン・再認証
  - 別オリジンのページへの iframe と公開 JSON の埋め込み
  - X のカード表示（OGP）と Web Intent の文面
  - 非公開化の直後に、未閲覧の別ブラウザ・`curl`・埋め込み・OGP のいずれからも見えないこと。直前に開いていたブラウザでも60秒後には見えないこと
  - `*.workers.dev` とバージョン URL に到達できないこと
  - ダッシュボードのログに Cookie の値が出ていないこと、URL のクエリが記録されるかどうか（R2-L11）
  - Workers の CPU 時間とエラー率、D1 の行数が想定内
- SECURITY.md 5章の残りの項目を実施し、結果欄を埋める。
- ロールバック手順を一度実行して確かめる。
- 発見事項は重大度つきで記録。必須修正が解消されたら、オーナーが告知（公開）を承認。

2回目以降のリリースは (a) と、デプロイ後のスモークテスト + 変更箇所の手動確認。
