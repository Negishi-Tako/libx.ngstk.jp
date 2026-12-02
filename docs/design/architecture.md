# libx アーキテクチャ設計（第2版）

- ステータス: 設計レビュー（[review.md](./review.md)）とオーナー決定を反映した改訂版
- 初版 2026-11-30 / 第2版 2026-11-30 / 第2版レビュー（review.md 6章）反映 2026-11-30（Web 確認日も同日）/ 実装（M0〜M7）で確かめた事実の反映 2026-11-30（[verified-facts.md](./verified-facts.md)）
- 関連: [api.md](./api.md) / [quality.md](./quality.md) / [implementation-plan.md](./implementation-plan.md) / [open-questions.md](./open-questions.md)

確度タグ:

| タグ | 意味 |
|---|---|
| 【確認済】 | 2026-11-30 に公式ドキュメント等で確認（末尾の出典番号つき）。`R` はレビュー担当が確認し review.md 4章に記録したもの |
| 【推測】 | 事実からの推論。実装中に確かめる（implementation-plan.md の該当マイルストーンに記載） |
| 【未確認】 | 調べたが確認できなかった、または記憶ベース |

## 0. 初版からの主な変更

| 変更 | 理由 |
|---|---|
| バックエンドを Go Wasm から **TypeScript + Hono** に変更。Go Wasm・workers-go・フェーズ0スパイク・Containers 退避路の記述を削除 | オーナー決定 |
| 第1段階から **X API を除外**（X ログイン、自動投稿、outbox、Cron 再試行、トークン暗号化、許可リスト）。X 投稿は Web Intent のみ、認証はパスキーのみ | オーナー決定（review M-08） |
| **HTML を返す経路はすべて Worker（Hono）を通す**構成にし、セキュリティヘッダを1か所で付ける | review R-01 |
| **Workers Paid 前提**。加えて、匿名リクエストが D1 に書き込む経路を無くし、件数を非正規化し、記録数に上限を置く | review R-02 |
| 削除済みユーザーネームは**無期限に保留**（残すのはユーザーネーム文字列のみ） | オーナー決定（review M-06） |
| 公開プロフィールは **noindex 固定** | オーナー決定 |
| **staging 環境を廃止**（local と production のみ） | オーナー決定 |
| 濫用対応（停止機能・通報窓口）は作らず、受容リスクとして明記 | オーナー決定（review M-05） |

---

## 1. 推奨構成（結論）

| 項目 | 決定 |
|---|---|
| 実行基盤 | Cloudflare Workers（**Paid プラン前提**）。Worker 1つが API・HTML・埋め込みを返す |
| バックエンド | TypeScript + **Hono** |
| フロント | React + Vite の SPA。**Workers Static Assets** で配信 |
| API の型共有 | **Hono RPC**（サーバーのルート型をクライアントが型としてのみ import）+ **zod** スキーマの共有。OpenAPI とコード生成は使わない |
| WebAuthn | `@simplewebauthn/server`（サーバー）/ `@simplewebauthn/browser`（ブラウザ） |
| データストア | **D1 のみ**。アクセス層は **Drizzle ORM**、マイグレーションは SQL ファイルを `wrangler d1 migrations` で適用 |
| セキュリティヘッダ | `/assets/*`（ハッシュつきの JS/CSS/画像）以外は **すべて Worker を先に実行**し、Hono のミドルウェア1か所で付与 |
| 公開プロフィール | SPA。`/users/{username}` は Worker が `index.html` に OGP メタを差し込む。**noindex 固定** |
| 埋め込み | iframe（Worker がサーバーサイドで HTML を生成、**JavaScript なし**）と、公開 JSON API（CORS 全許可・Cookie 不使用） |
| 認証 | **パスキーのみ**。不透明セッショントークンを `__Host-` Cookie で保持し、D1 にハッシュ保存。復旧は複数パスキー + 復旧コード |
| X への投稿 | **Web Intent のみ**（読書開始時・読了時に投稿画面へ遷移）。X API は使わない |
| 書誌 | タイトル検索 = 国立国会図書館サーチ、ISBN 詳細と書影 = openBD、無い本は手入力。書影は URL 参照のみ |
| 環境 | local と production の2つ |
| 月額 | Cloudflare $5（Workers Paid）。X の費用は $0 |

---

## 2. 構成図

```mermaid
flowchart LR
  subgraph Client
    B[ブラウザ<br/>React SPA]
    H[外部サイト<br/>オーナーのHP等]
    C[X / SNS クローラ]
  end

  subgraph CF[Cloudflare]
    direction TB
    W[Worker: libx<br/>Hono / TypeScript]
    SA[(Static Assets<br/>index.html, /assets/*, 規約HTML)]
    D1[(D1: libx-prod)]
    CRON[[Cron Trigger<br/>1日1回: 期限切れ行の削除]]
    TS[Turnstile siteverify]
    RL[Rate Limiting binding<br/>WAF レート制限]
  end

  subgraph Ext[外部サービス]
    XINT[x.com/intent/tweet]
    OBD[openBD<br/>書誌API・書影配信]
    NDL[NDLサーチ API]
  end

  B -- "/assets/*（Worker 非起動）" --> SA
  B -- "その他すべて: HTML, /api/v1/*" --> W
  H -- "iframe: /embed/users/{username}" --> W
  H -- "fetch: /api/v1/public/*（CORS, Cookie無し）" --> W
  C -- "/users/{username}" --> W
  W -- "env.ASSETS.fetch（index.html 等）" --> SA
  W --> D1
  CRON --> W
  W -- "登録時のみ" --> TS
  W -. 制限 .- RL
  W -- "ISBN → 書誌・書影URL" --> OBD
  W -- "タイトル検索" --> NDL
  B -- "投稿画面へ遷移" --> XINT
  B -- "書影画像を直接取得" --> OBD
```

---

## 3. バックエンド: TypeScript + Hono on Workers

### 3.1 採用ライブラリと Workers での動作確認

| 用途 | 採用 | Workers で動く根拠 |
|---|---|---|
| Web フレームワーク | `hono` | 公式ドキュメントに Cloudflare Workers 向けの手順とテンプレートがあり、バインディングは `c.env` で扱う。`scheduled` ハンドラとも併用できる【確認済 N1】 |
| バリデーション | `zod` + `@hono/zod-validator` | 純粋な JS。Hono RPC は「バリデータから入力型を推論する」前提で、Zod を例示している【確認済 N2】 |
| API の型共有 | Hono RPC（`hc<AppType>`） | 【確認済 N2】 |
| WebAuthn（サーバー） | `@simplewebauthn/server`（v14 系） | README が「Node LTS 22.x+、Deno v2.4.x+、**その他の互換ランタイム（Cloudflare Workers、Bun など）**」と記載【確認済 N3】。ただし公式ドキュメントの対応表に載っているのは Node と Deno のみで、Workers は「互換ランタイム」扱い【確認済 N4】。実動作は M2 の最初に workerd 上の統合テストで確かめる |
| WebAuthn（ブラウザ） | `@simplewebauthn/browser` | ブラウザ用 |
| D1 アクセス | `drizzle-orm`（D1 ドライバ） | 公式に「Cloudflare D1 と Workers 環境を完全にサポート」。`drizzle(env.DB)` で接続【確認済 N5】。`db.batch()` は D1 ドライバで使える【確認済 N6】。ただし drizzle-orm 0.45.4 では、**引数つきの生 SQL（`db.run(sql\`...${値}\`)`）を batch に入れると失敗する**ので、batch に入れる文はクエリビルダで書き、条件や式に `sql` タグを埋め込む。結合した SELECT も batch に入れない（同名の列で値がずれる）【実測。verified-facts.md 21・33】 |
| セキュリティヘッダ | `hono/secure-headers` | CSP（`frameAncestors` を含む）をパス単位で設定できる【確認済 N7】。Permissions-Policy は `publickey-credentials-create` が型に無く表現できないので、自前のミドルウェアで付ける（X-Robots-Tag、Cache-Control も）【実測。verified-facts.md 4】 |
| 署名つき Cookie | `hono/cookie` の `setSignedCookie` / `getSignedCookie`（HMAC-SHA256） | 存在する。`__Host-` 接頭辞の Cookie は `Path=/` でないとエラーになる。暗号化はしない【確認済 R / N16】。署名対象に期限が含まれるかは記載が無い【未確認】ので、期限は値の中に入れる（7.2） |
| HTML 生成（埋め込み） | `hono/jsx`（サーバーサイド、既定でエスケープ） | Hono 同梱 |
| OGP の差し込み | `HTMLRewriter` | Workers の標準 API。静的アセットを取得して変換する使い方が公式に示されている【確認済 N8】 |
| テスト | Vitest + `@cloudflare/vitest-plugin` | テストを Workers ランタイム内で実行。`applyD1Migrations` で D1 にマイグレーションを適用できる【確認済 N9, N10】。旧名 `@cloudflare/vitest-pool-workers` からの移行先【確認済 N9】。**テストから呼ぶ `exports` は静的アセットを公開しない**【確認済 N10】ので、静的ページを返す経路の検査は Playwright 側に置く（quality.md 3.5） |

### 3.2 API の型共有: Hono RPC を選ぶ理由

| 方式 | 評価 |
|---|---|
| **Hono RPC + zod（採用）** | サーバーのルート定義がそのままクライアントの型になる。コード生成・生成物のコミット・差分検査が不要。フロントも TS なので最も部品が少ない |
| OpenAPI スキーマ駆動（初版の案） | 2言語（Go / TS）の型を合わせるための仕組みだった。単一言語になり利点が薄い。仕様書・生成ツール・CI の差分検査が増える |
| `@hono/zod-openapi` で OpenAPI も出す | 外部向け公開 JSON API の仕様書が自動で得られるが、ルートの書き方が変わり記述量が増える。公開 API は2本だけなので、仕様は api.md に手で書き、応答のキーをゴールデンテストで固定する |

Hono RPC の注意点【確認済 N2】と対処:

- サーバーとクライアントで `hono` のバージョンを一致させる → npm workspaces のルートで1つだけ入れる。
- 両方の tsconfig で `strict: true`、パッケージ間は TypeScript の project references。
- ルートはメソッドチェーンで定義し、応答は `c.json(body, status)` で返す（`c.notFound()` や `.then()` チェーンは型が失われる）。
- ルートが増えると IDE が遅くなる → ルーターを機能ごとに分割し、型も分割して export する。

クライアントは `import type` でのみサーバーの型を参照する。サーバーのコードがブラウザのバンドルに入らないことを lint と E2E のバンドル検査で確認する（quality.md）。

### 3.3 D1 アクセス層: Drizzle を選ぶ理由

| 方式 | 評価 |
|---|---|
| **Drizzle ORM（採用）** | スキーマを TS で定義し、クエリ結果に型が付く。`drizzle-kit generate` が SQL マイグレーションを出力し、適用は wrangler で行う。SQL に近い書き方なので、可視性の WHERE 句をレビューで読める |
| 素の D1 API | 依存ゼロで SQL が完全に見えるが、行の型を手で書くことになり、列の追加・変更時にずれる |
| Prisma 等 | Workers ではアダプタや追加構成が要り、部品が増える |

決めごと:

- D1 は対話的トランザクションを使わない。**複数行の原子的更新は `db.batch()`**（D1 の batch は SQL トランザクションで、失敗すると全体が巻き戻る【確認済 N11】）、**競合しうる更新は条件つきの単文**で書く（api.md 2.3）。Drizzle の `db.transaction()` は使わない。
- Drizzle は v1.0 への移行期にある（公式ドキュメントが RC 版への案内を出している【確認済 N5, N6】）。M0 で安定版のバージョンを固定し、メジャー更新は手動で行う。
- バイナリ値（ハッシュ、credential ID、公開鍵）は **base64url の TEXT** で保存する。BLOB の往復で値が変わる懸念を避ける（review L-06）。`@simplewebauthn/server` は credential ID を base64url 文字列で扱う【確認済 N4】。

### 3.4 リクエストの振り分けとセキュリティヘッダ（review R-01）

`_headers` ファイルは静的アセットの応答にしか効かず、Worker が生成した応答には効かない【確認済 N12】。Static Assets の SPA フォールバック（`not_found_handling: "single-page-application"`）を使うと、**存在しない `/assets/*` に対して、Worker を通らずに `index.html` が `_headers` の `/assets/*` のヘッダだけで返る**【実測。verified-facts.md 6】。2か所でヘッダを管理すると漏れが起きるので、**HTML を返す経路をすべて Worker に通す**。そのため SPA フォールバックは Static Assets に任せず（`not_found_handling: "none"`）、`pageHandler` が行う。

`wrangler.jsonc`:

```jsonc
"assets": {
  "directory": "../web/dist",
  "binding": "ASSETS",
  "not_found_handling": "none",
  "run_worker_first": ["/*", "!/assets/*"]
}
```

`run_worker_first` は配列でパターンを指定でき、`!` で始まる否定パターンが優先される【確認済 N13】。

| パス | 処理 | ヘッダの出どころ |
|---|---|---|
| `/assets/*`（Vite が出力するハッシュつきの JS・CSS・画像、埋め込み用 CSS） | Static Assets が直接配信。Worker 非起動 | `_headers`（`nosniff`、長期キャッシュ、CORP、**`sandbox` つきの CSP**）。ビルド時に下記の定数から生成 |
| `/api/*` | Hono のルート。**未定義のパスは JSON の `404 not_found`**（`index.html` を返さない） | Hono ミドルウェア |
| `/users/*`、`/embed/*` | Hono のルート（HTML 生成） | Hono ミドルウェア |
| `/og/*`（OGP 用の固定画像） | Hono が `c.env.ASSETS.fetch()` で取得して返す | Hono ミドルウェア（`Cross-Origin-Resource-Policy: cross-origin`。ブラウザで直接画像を読むプレビュー表示に対応） |
| 上記以外（`/`、`/settings`、`/signup`、`/terms`、未知のパス） | Hono の `pageHandler` が `c.env.ASSETS.fetch()` で静的ファイルを取得し、無ければ（404）`index.html` を取り直して 200 で返す（SPA フォールバック）。ヘッダを付けて返す。`/api/` で始まるパスは渡さない。存在しない `/assets/*` は Static Assets が本文の無い 404 を返す（HTML を返さない） | Hono ミドルウェア。HTML の応答は `Cache-Control: no-cache`（デプロイ後に古い HTML が新しいアセットを参照しないように） |

- ヘッダの値の正本は `packages/shared/src/security-headers.ts` の1モジュール。Hono のミドルウェアと `_headers` の生成スクリプトが同じ定数を使う。
- `/embed/*` だけ別ポリシー（`frame-ancestors *`、スクリプトなし）。それ以外は `frame-ancestors 'none'` + `X-Frame-Options: DENY`。値は quality.md 7章。
- **`/assets/*` に置いてよいもの:** JS、CSS、画像（ラスタ形式）のみ。HTML は置かない（`verify:build` で `dist/assets/` に `.html` が無いことを検査）。SVG は Vite にインライン化させるか `<img>` でのみ使う。`/assets/*` は Worker を通らないので、`_headers` に `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'self'; sandbox` を付け、万一文書として開かれてもスクリプトが動かないようにする（JS・CSS・画像の読み込みには影響しない）。
- 検証: 代表パスすべてに対して応答ヘッダを検査するテストを CI の必須チェックにする。Worker が生成する応答は統合テスト、静的ページと `/assets/*` は Playwright（quality.md 3.3, 3.5）。
- 費用: ページの初回読み込み1回につき Worker 1リクエスト。SPA 内の画面遷移では発生しない。Paid の月1,000万リクエストに対して十分小さい【推測】。

### 3.5 Worker 内の構造

```mermaid
flowchart TB
  entry[index.ts<br/>fetch / scheduled] --> mw[共通ミドルウェア<br/>セキュリティヘッダ, エラー処理, ログ]
  mw --> pub[publicApp<br/>/api/v1/public/*, /users/*, /embed/*<br/>Cookie を読まない]
  mw --> api[privateApp<br/>/api/v1/auth/*, /api/v1/me/*, /api/v1/books/*<br/>Origin検査, セッション]
  mw --> page[pageHandler<br/>ASSETS から静的HTML]
  pub --> pq[publicQueries.ts<br/>公開用クエリ2本のみ]
  api --> svc[services/*<br/>ユースケース]
  svc --> repo[repo/*<br/>Drizzle]
  svc --> ext[external/*<br/>openBD, NDL, Turnstile]
  pq --> d1[(D1)]
  repo --> d1
```

`publicApp` はセッション用のミドルウェアを持たず、`publicQueries.ts` 以外のデータアクセスを import しない（lint で強制。api.md 4.2）。

---

## 4. データストア

| 製品 | 採否 | 理由 |
|---|---|---|
| D1 | **採用（唯一の永続層）** | リレーショナルで十分。Paid: 読み取り250億行/月・書き込み5,000万行/月を含み、超過は従量（書き込み $1/100万行、読み取り $0.001/100万行）、1DB 10GB、Time Travel 30日【確認済 S9, S10】 |
| KV / R2 / Durable Objects / Queues | 不採用 | セッションは即時失効させたいので KV に置かない。書影を保存しないので R2 不要。非同期処理が無くなったので Queues 不要 |

D1 の課金上の性質【確認済 R】: インデックスの更新は追加の書き込み行として数える。読み取りは返した行数ではなく**走査した行数**で数える。これを前提に次を決める（review R-02）。

| 対策 | 内容 |
|---|---|
| 匿名リクエストで D1 に書き込まない | WebAuthn のチャレンジは D1 に保存せず、署名つき Cookie に入れる（7.2）。書き込みが起きるのは、認証器の署名や Turnstile を通過した後だけ |
| 公開プロフィールの件数を非正規化 | `users.public_reading_count` / `public_finished_count` を持ち、公開系は COUNT を実行しない |
| 公開系の一覧は必ずインデックスで引く | `(user_id, visibility, status, sort_key, id)` の複合インデックスで、走査行数を `limit` 件に抑える |
| 記録数の上限 | 1ユーザー合計 3,000件、変更操作 300回/日（api.md 7章） |
| セッションの最終利用時刻 | 更新は1時間に1回まで |

---

## 5. フロント配信・公開プロフィール・OGP

- **Workers Static Assets。** 静的アセットへのリクエストは無料・無制限【確認済 S3】。Worker を先に通す分は通常の Worker リクエストとして数えられる【推測】。
- **SPA（React + Vite）。SSR はしない。**
- **OGP:** `/users/{username}` では Worker が `env.ASSETS.fetch()` で `index.html` を取得し、`HTMLRewriter` で `<head>` のメタタグの属性値を設定して返す。
  - **エスケープの扱い:** `setAttribute` がエスケープするのは `"` だけで、`<` `>` `&` はそのまま出力される【実測。verified-facts.md 31】（`setInnerContent` は既定でテキストとしてエスケープすると明記【確認済 R】）。二重引用符で囲まれた属性の中なので属性からは抜け出さないが、文字参照の意図しない解釈を避けるため、**`&` `<` `>` だけを先にエスケープしてから `setAttribute` に渡す**（`"` は渡さない。二重エスケープになるため）。`"` `>` `<` `&` を含む表示名が属性から抜け出さず、元の文字列に戻ることを必須テスト SEC-12 で固定している。`<title>` は `setInnerContent(text)`（HTML として扱わない既定）で設定する。HTMLRewriter は要素を新しく作れないので、書き換える meta は `index.html` に置いておく（`verify:build` が存在を検査する）。
  - 公開ユーザー: `og:title`（表示名）、`og:description`（読了冊数）、`og:image`（固定のサービス画像。`/og/` に置く）、`twitter:card=summary`。
  - 非公開ユーザーと存在しないユーザー: **同一の**汎用メタ + HTTP 404。
  - この経路はセッション Cookie を読まない。
- **noindex（固定）:** `/users/*`、`/embed/*`、`/api/v1/public/*` の応答に `X-Robots-Tag: noindex` を付け、`/users/*` の HTML には `<meta name="robots" content="noindex">` も入れる。第1段階では設定項目にしない。目的は検索エンジン経由のスパム誘導の抑止と、公開したプロフィールが検索結果に残り続けることの回避。X のカード表示は OGP メタを読むので noindex の影響を受けない【推測】（初回リリース時に実機確認）。
- 動的な OGP 画像は対象外。

### 5.1 画面の構成と本の見せ方（2026-12-02 の UI 作り直しで決めたこと）

**本の見せ方（背の決まり）。** 画面（`apps/web`）と埋め込み（`/embed`）は、同じ関数（`packages/shared/src/spine.ts`）から見た目を決める。

| 項目 | 決まり | 理由 |
|---|---|---|
| 置き方 | 読んでいる本は表紙を見せて並べる。読み終えた本は背を向けて棚に並べる（書影があっても、棚では出さない） | 状態の違いが、置き方で分かる |
| 厚さ・高さ | 背はどの本も同じ寸法 | 書誌にページ数も判型も無い。根拠の無い差を付けない |
| 色 | 6色。ISBN から取り出した「出版者」のキーで決める（キーの数字部分を 6 で割った余り）。同じ出版者の本は同じ色になる。**別の出版者が同じ色になることはある**（6色しか無い）。色は出版者を見分ける印ではなく、棚に同じ版元の本が並んだときに揃って見えるためのもの | 乱数や題名のハッシュで色を変えると、同じ本でも意味の無い差が出る |
| 色（キーの取り方） | 日本（978-4）と英語圏（978-0、978-1、979-8）は、国記号 + 出版者記号。**それ以外のグループ（978-2、978-3、979-10 など）は、出版者までは区別せず、グループ（国・言語圏）単位で1色**。未割り当ての範囲は無地 | ISBN の出版者記号は可変長で、切り出すにはグループごとの範囲表が要る。桁数を決め打ちにすると、同じ出版者が別の色になる |
| 無地（灰色） | ISBN の無い本（手入力）と、キーを取り出せない ISBN | 出版者が分からない |
| 題名 | 空白を畳む。和文は縦書き2行ぶん（16 書記素）まで、超えたら 15 文字 + 「…」。かな・漢字・全角記号を含まない題名（欧文だけ）は、横倒しの1行で 40 書記素まで。著者は1人目を 6 書記素まで。全文は、読み上げ用の文字と `title` 属性に入れる | 背の寸法が同じなので、入る文字数も同じ |
| 表紙 | 決まった枠（2:3）に、切り抜かずに収める。書影の無い本は、同じ枠に背と同じ色の面を出す | 書影の無い本を正常系として扱う（9章） |

- **範囲表の出どころ:** 国際 ISBN 機関が配布している Range Message（`https://www.isbn-international.org/export_rangemessage.xml`）。2026-12-02 に取得した版から、接頭記号（978 / 979）ごとのグループの桁数と、4つのグループ（日本 978-4、英語圏 978-0・978-1・979-8）の出版者記号の桁数を取り出し、`packages/shared/src/isbn-ranges.ts` に置いた（取得した版の日付と通し番号は、そのファイルのコメントにある）。記憶や推測で作った範囲は入れていない。範囲は ISBN 機関が追加・分割することがある。自動の更新や鮮度の検査は入れていない（更新の手順は、同じファイルのコメント）。古い表のままでも、新しく割り当てられた範囲の本が無地かグループの色になるだけで、機能には影響しない。
- 棚の下の説明文（「背の色は出版社ごと（日本と英語圏以外の本は国・言語圏ごと）で、手で入力した本は灰色です」）は、この決まりと同じ内容にしてある。変えるときは両方を直す。
- 埋め込みの寸法（`EMBED_LAYOUT`。1段 9 冊・216px）と `embed.css` の版（`EMBED_CSS_VERSION`）は、`packages/shared/src/embed.ts` にある。

**設定は4つの画面に分ける。** 1枚の長いページにしない。それぞれ URL で直接開ける。`/settings` と、知らない区分は `/settings/profile` へ送る。

| URL | 区分 | 内容 |
|---|---|---|
| `/settings/profile` | プロフィール | 表示名 |
| `/settings/sharing` | 公開と埋め込み | 図書館の公開・非公開、埋め込みコード |
| `/settings/security` | ログインと安全 | パスキー、復旧コード、ログイン中の端末 |
| `/settings/data` | データ | エクスポート、アカウントの削除 |

**告知は、操作の直前に出す。** 何が公開されるか、非公開にしても消せないもの（6章の文言）、復旧コードの再発行で古いコードが使えなくなること、アカウント削除で消えるものは、ページに常に並べておくのではなく、その操作を選んだ時点（保存の直前）か、実行の直前の確認ダイアログで出す。選んだだけでは保存されず、告知を読んでから「保存する」「実行する」で確定する。告知の文言そのもの（6章の「60秒」など）は変えていない。

---

## 6. 埋め込み

| 方式 | 内容 |
|---|---|
| iframe（第一手段） | `<iframe src="https://libx.ngstk.jp/embed/users/{username}?view=shelf&limit=12&theme=light" width="..." height="...">`。Worker が `hono/jsx` で HTML を生成。**JavaScript を含まない。** スタイルは `/assets/embed.css`。本の見せ方は画面と同じ決まり（5.1）: `view=shelf` は背を棚に並べ、`view=reading` は表紙を見せる |
| 公開 JSON API（第二手段） | `GET /api/v1/public/users/{username}/readings`。`Access-Control-Allow-Origin: *`、資格情報なし。自分のデザインで描画したい人向け |
| `embed.js`（高さの自動調整など） | **第1段階では作らない。** iframe の高さは埋め込む側が指定する。設定画面で `view` と `limit` に応じた推奨の高さつきのコードを表示する |

`embed.js` を将来作る場合の要件（review L-11）: 受信側は `event.origin === "https://libx.ngstk.jp"` と `event.source === iframe.contentWindow` を確かめ、数値だけを受け取る。埋め込み HTML 側のスクリプトは `/assets/` から配信し、CSP の `script-src 'self'` に収める。

決めごと:

- `/embed/*` と `/api/v1/public/*` はセッション Cookie を読まない。誰が見ても匿名の第三者に見える内容だけを返す。
- 埋め込み HTML の CSP: `default-src 'none'; img-src <書影ホスト> 'self'; style-src 'self'; frame-ancestors *`。
- **キャッシュ（review R2-02）:** 公開系の応答は `Cache-Control: public, max-age=60` のみ。**Worker 側ではキャッシュしない**（Cache API を使わない）。Worker が生成した応答は、Cache API を使わない限り Cloudflare のエッジにキャッシュされない【推測】ので、キャッシュするのは閲覧者のブラウザだけになる。D1 の読み取りはインデックスで `limit` 件に抑えてあり、Paid の枠に対して十分小さいので、サーバー側のキャッシュは不要。
- **非公開化・削除後いつまで見えうるか（約束は1つ）:** 非公開化・記録の削除・アカウント削除の後、**libx のサーバーは次のリクエストから古い内容を返さない**。変更の直前にそのページを開いていた閲覧者のブラウザには、**最大60秒**キャッシュが残りうる。設定画面と規約にはこう書く: 「非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません」。設計書・規約・画面で使う数字は「60秒」だけにする。

---

## 7. 認証・セッション・復旧・削除

### 7.1 方針

- **パスキーのみ。** メールアドレス、パスワード、X ログインは持たない。
- 1アカウントに複数のパスキーを登録できる。**最後の1つのパスキーは削除できない。**

### 7.2 パスキー（WebAuthn）

| 項目 | 設定 |
|---|---|
| RP ID | **`libx.ngstk.jp`**（`ngstk.jp` にしない。親ドメインにすると同じゾーンの他サブドメインからもパスキーを要求できる） |
| 許可オリジン | `https://libx.ngstk.jp` のみ。設定値で固定し、リクエストの Host から導出しない |
| 資格情報 | Discoverable credential 必須（`residentKey: 'required'`）。ログイン時にユーザーネームを入力しない。User Verification は `preferred` |
| Attestation | `none` |
| user handle | ランダム32バイト |
| チャレンジの保持 | **署名つき Cookie `__Host-libx_flow`**（HMAC-SHA256、鍵は Workers Secret `FLOW_SIGNING_KEY`）。属性は **`HttpOnly; Secure; SameSite=Strict; Path=/`**（`__Host-` 接頭辞は `Path=/` が必須。接頭辞は外さない。review R2-01）。中身: フロー種別、チャレンジ、有効期限、種別ごとの付随情報（登録なら希望ユーザーネーム・表示名・user handle、パスキー追加と再認証ならユーザー ID とセッション ID） |
| フロー Cookie を読む場所 | `Path=/` で全リクエストに送られるので、**サーバー側で読む場所を限定する**: `/api/v1/auth/passkey/register/verify`、`/api/v1/auth/passkey/login/verify`、`/api/v1/auth/reauth/verify`、`/api/v1/me/passkeys/verify` の4つだけ。他のルートとミドルウェアは読まない。verify の処理後は成否にかかわらず Cookie を消す |
| 1回使い切り | 検証に**成功した時点で** D1 の `consumed_challenges` にチャレンジのハッシュを INSERT する（主キー）。同じ batch 内で行うので、再利用された場合は主キー衝突で全体が失敗する。失敗した検証では D1 に書かない |

チャレンジを D1 に置かない理由: `login/options` は匿名で呼べるため、D1 に保存すると誰でも書き込み行数を消費できる（review R-02）。署名つき Cookie なら匿名リクエストは D1 に触れない。Cookie を盗聴・複製できる攻撃者は同じブラウザの通信を握っているので、Cookie 方式で新たに失うものは無い。検証には認証器の署名が必要で、成功後の再利用は `consumed_challenges` で拒否する。

フロー Cookie とチャレンジの実装規則（review R2-08）:

1. ペイロードは `{v:1, kind, challenge, exp, ...種別ごとの値}` の JSON を base64url にしたもの。HMAC-SHA256 で署名し、検証は `crypto.subtle.verify`（定数時間）で行う。`hono/cookie` の署名つき Cookie を使う場合も同じ。
2. **有効期限 `exp`（発行時刻 + 300秒）は署名されたペイロードの中に入れる。** Cookie の `Max-Age` には頼らない。検証時に `exp > now` と `exp - now <= 300` の両方を確かめる。
3. 各 verify エンドポイントは、ペイロードの `kind` が自分の種別と一致しなければ `401 authentication_failed` を返す。
4. `consumed_challenges` への INSERT は、セッション発行などの結果の書き込みと**必ず同じ batch**に入れる。`expires_at` は Cookie の `exp` と同じ値にし、Cron は `expires_at < now - 1日` の行だけを消す（時計のずれへの余裕）。
5. 登録では、ペイロード内のユーザーネームと表示名を使い、verify リクエスト本文の値は使わない。ユーザーネームと表示名の検証は options と verify の両方で行う。
6. User Verification: ログインと登録は `preferred`、**再認証は `required`**（オプション生成と検証の両方）。`verifyAuthenticationResponse` / `verifyRegistrationResponse` の `requireUserVerification` は既定値に任せず、毎回明示的に指定する。
7. 鍵漏洩時に過去の認証応答を再送する経路（使用済み記録が削除された後に、期限を偽造した Cookie で再送）は、鍵の漏洩と過去の応答の入手の両方が要るため、追加の対策はしない。

Turnstile の検証規則（review R2-04）:

1. siteverify の結果は、`success === true`、`hostname === env.TURNSTILE_EXPECTED_HOSTNAME`、`action === env.TURNSTILE_EXPECTED_ACTION` の**すべて**を満たしたときだけ合格。期待値は `vars` から読む。**コード内で環境を判定して検査を省略しない。** `TURNSTILE_EXPECTED_ACTION` が空文字のときに限り `action` の照合を省略する（local 用。テスト用キーの応答は `hostname: "example.com"` で `action` を含まない【確認済 R / N18】ため、local では期待ホスト名を `example.com`、期待アクションを空にする）。
2. production の `vars` は `TURNSTILE_EXPECTED_HOSTNAME = "libx.ngstk.jp"`、`TURNSTILE_EXPECTED_ACTION = "register"`。`verify:build` で検査する。
3. siteverify の通信失敗、5秒のタイムアウト、JSON 不正、`internal-error` は**不合格**（fail closed）。再試行は `idempotency_key` を付けて1回まで。
4. クライアントのウィジェットに `action: "register"` を設定する。
5. 不合格のときはフロー Cookie を発行しない。

フロー種別ごとの検査:

| 種別 | 検査 |
|---|---|
| `register` | 開始時に Turnstile を検証（上の規則）。Cookie 内のユーザーネームで登録する（検証リクエストの本文のユーザーネームは使わない） |
| `login` | 応答の credential ID から D1 のパスキーを引き、その所有者の user handle と応答の `userHandle` が一致することを確かめる |
| `add` | Cookie 内のユーザー ID・セッション ID が現在のセッションと一致すること |
| `reauth` | 上に加え、応答の credential が**現在のセッションのユーザーのもの**であること。成功したら現在のセッションの `authenticated_at` だけを更新する（セッションの発行し直しやユーザーの入れ替えは起こさない）（review M-04） |

### 7.3 セッション

| 項目 | 設定 |
|---|---|
| 形式 | 256bit の乱数（不透明トークン）。D1 には SHA-256 の base64url のみ保存 |
| Cookie | `__Host-libx_session`; `HttpOnly; Secure; SameSite=Lax; Path=/`（Domain 属性なし） |
| 有効期間（通常セッション） | 最終利用から30日（スライド）、発行から最長90日 |
| 有効期間（復旧セッション） | **発行から15分固定。スライドしない**（review R2-03） |
| パスキーの追加 | 通常セッションでは再認証（下の「再認証」）が必要。復旧セッションからは再認証なしで追加できる（7.4） |
| 同時セッション数 | 1ユーザーの有効なセッションは最大20。ログイン時に超える場合は、セッション発行と同じ batch で最も古いものを失効させる（review R2-L01） |
| 発行 | 登録・ログイン・復旧コードでのログイン・復旧セッションからの昇格のたびに新規発行 |
| CSRF | 状態変更リクエスト（GET/HEAD 以外）は `Origin` ヘッダが `https://libx.ngstk.jp` と一致し、`Content-Type: application/json` であることを必須にする。兄弟サブドメイン（`*.ngstk.jp`）は同一サイト扱いで `SameSite` では防げないため、実効的な防御は `Origin` 検査 |
| 再認証 | アカウント削除、パスキー削除、復旧コード再発行、**通常セッションでのパスキー追加**は、現在のセッションの `authenticated_at` が10分以内であることを要求。満たさない場合は `403 reauth_required` を返し、クライアントは再認証 API（api.md 5.1）を呼ぶ |
| 管理 | 設定画面で有効なセッションの一覧、個別失効、他の全端末のログアウト |

### 7.4 アカウント復旧

メールを持たないため、復旧手段は次の2つ。**両方失うと復旧できない**ことを登録時と規約に明示する。

1. 複数のパスキー。登録直後に2つ目の追加を案内する。
2. 復旧コード（128bit 乱数 × 8個、登録時に1回だけ表示、ハッシュ保存、1回使い切り）。
   - 入力はコードのみ（ユーザーネームは不要。ハッシュが全体で一意なのでコードから本人を引ける）。
   - 試行制限は **IP 単位のみ**。ユーザーネーム単位の制限は置かない（他人が被害者の復旧を妨害できてしまうため。review L-01）。
   - 復旧コードで得られるのは制限つきの**復旧セッション**（`scope=recovery`）。**有効期間は発行から15分固定**で、延長されない。15分以内にパスキーを追加しなければ失効し、その復旧コードは使用済みのままになる（別のコードが必要）。
   - 復旧セッションでできる操作は次の5つだけ: 自分の基本情報の取得（`GET /me`）、パスキー一覧の取得、パスキー追加の開始と完了、ログアウト。読書記録の閲覧・変更、設定の変更、再認証、パスキーの削除、復旧コードの再発行、アカウント削除はできない（`403 recovery_scope`）。
   - パスキーの追加に成功すると、復旧セッションを失効させ、通常のセッションを新しく発行する。昇格直後は `authenticated_at` が新しいので、10分以内は再認証なしで破壊的操作（既存パスキーの削除、アカウント削除）ができる。**復旧コードを盗まれた場合はアカウント全体を奪われる**ことを意味する（受容。14章の5）。登録画面で、復旧コードはパスワードと同等以上に厳重に保管するよう強調する。

運営による手動復旧は行わない。

### 7.5 アカウント削除とユーザーネームの墓標

- 設定画面から本人が即時実行。再認証と、ユーザーネームの入力による確認が必要。
- 1つの batch で次を行う: 読書記録の削除、手入力した本の削除、ユーザー行の削除（パスキー・セッション・復旧コードは CASCADE）、利用カウンタの削除、**`retired_usernames` へユーザーネーム文字列を INSERT**。
- **墓標に残すのはユーザーネーム文字列だけ。** `retired_usernames` の列は `username`（主キー）の1つのみで、ユーザー ID・日時・理由・その他の属性は持たない。行が存在すること自体が「使用済み」を表す。
- 削除済みユーザーネームは**無期限に**再取得できない。過去の X 投稿のリンクや古い埋め込みが別人のページを指すことを防ぐ（review M-06）。
- D1 の Time Travel 内には最大30日（Paid）残る【確認済 S10】。プライバシーポリシーに記載。
- すでに X に投稿された内容は libx からは消せない旨を削除画面に表示。

---

## 8. X への投稿（第1段階: Web Intent のみ）

- 読書の開始・読了を登録した直後の画面に「X に投稿」ボタンを出す。押すと `https://x.com/intent/tweet?text=...&url=...` を新しいタブで開く【確認済 S17】。ユーザーは X の画面で文面を編集・確定する。
- libx は X の API を呼ばず、トークンも預からない。X 開発者アカウントは不要。投稿されたかどうかは記録しない。
- 文面の生成は `packages/shared` の純粋関数で行い、クライアントが URL を組み立てる。サーバー側の状態は無い。
- ボタンを出す条件と文面（review L-16 を採用）:

| 記録の公開設定 | プロフィール | ボタン | 文面 |
|---|---|---|---|
| 公開 | 公開 | 出す | 「『タイトル』を読み始めました #libx」+ 図書館の URL |
| 公開 | 非公開 | 出す | 同じ文面、**URL なし**（非公開のページへ誘導しない） |
| 非公開 | どちらでも | **出さない** | — |

新規ユーザーの既定は非公開プロフィールなので、URL なしの文面でも投稿できるようにしておく。投稿はユーザーが X の画面で確定するので、libx からの漏洩にはならない。

### 8.1 第2段階（将来）: X API

第1段階では実装しない。方針だけ残す。

- 追加候補は「X ログイン」と「X API による完全自動投稿」。
- X API は従量課金のみで無料枠が無い。投稿 $0.015/件、URL を含む投稿 $0.200/件、ユーザー情報の読み取り $0.010/件【確認済 S13】。`GET /2/users/me` がどの区分で課金されるかは公式に記載が無いので、「X ログイン1回 $0.010」は【推測】（review L-14）。費用はアプリ所有者の前払いクレジットから引かれるため、自動投稿を全ユーザーに無料提供することは成立しない。提供するなら許可リスト制（当面オーナーのみ）+ 支出上限。
- 実装する場合は、review M-08 (2) の単純な形（送信は1回、失敗したら利用者に再試行ボタンと Intent を出す。自動再試行なし）から始める。
- 設計時に未確認だった点: リフレッシュトークンの寿命とローテーション、「URL を含む投稿」の判定基準、開発者規約と自動化ルール【未確認】。着手前に確認する。
- **後から足せることの確認:** 追加は新しい表（`x_accounts`、投稿ジョブ）と新しいルート、`sessions.auth_method` の値の追加、再認証の条件の追加（パスキーを持つアカウントの破壊的操作はパスキーでのみ再認証。review M-03）で済む。第1段階の表・API に X 用の列やフィールドは入れない。共有文面の生成関数は Intent と API 投稿で共用できる。

---

## 9. 書誌情報と書影

オーナー決定により初版の提案どおり。無収益を前提とする。

1. **タイトル・著者での検索:** 国立国会図書館サーチ API（OpenSearch）。
2. **ISBN からの書誌・書影:** openBD（`GET /get?isbn=`）。
3. **どちらにも無い本、ISBN の無い検索結果:** 手入力として登録（検索結果のタイトル・著者を引き継げる。api.md 5.3）。書影は無し。
4. 取得した書誌は `books` 表に保存し、同じ ISBN の再取得は30日に1回まで。書影は **URL のみ保存し、画像は openBD の配信元を直接参照**する。

| 取得元 | 条件 | 採否 |
|---|---|---|
| openBD | 「本の販促・紹介目的に限り使用できます。個人・団体・企業を問いません」。改変禁止、キャッシュは可だが変更を速やかに反映、削除要請に従う、第三者への貸与・譲渡・売買禁止。通知なしの停止がありうる【確認済 S18】。収録は約76万タイトル【確認済 S19】 | 採用（ISBN 詳細・書影） |
| 国立国会図書館サーチ | 個人・非営利で収益が無ければ申請不要。継続的にアクセスする場合は申請要否にかかわらずフォームからの連絡を求められる。API 利用の明記が必要。同時リクエスト数に制限あり【確認済 S20】。NDL 作成の書誌は PDL1.0 準拠【確認済 S21】。書影 API（JPRO 提供）は条件未確認のため使わない【未確認】 | 採用（検索） |
| Google Books API | 利用者への課金不可、"Powered by Google" と Google Books へのリンクが必須【確認済 S22, S23】 | 不採用 |
| 楽天ブックス書籍検索 API | 公式ページを取得できず条件未確認【未確認】 | 不採用 |

- 本棚 UI は「書影が無い本」を正常系として設計する（表紙の枠に、背と同じ色の面を出す。5.1）。
- 書影の直接参照により、閲覧者のブラウザから openBD の配信元へリクエストが飛ぶ。プライバシーポリシーの外部送信の項に載せる。
- 外部 API の応答は信頼しない入力として扱う。文字列は長さを切り詰めてから保存し、書影 URL は `https` かつ許可ホストのもの以外は捨てる。
- 公開前のオーナー作業: NDL のフォームから利用連絡を出す。画面に NDL サーチ API と openBD を利用している旨を表示する。

---

## 10. 利用規約・プライバシーポリシー

### 10.1 置き場所

| 対象 | 場所 |
|---|---|
| 原本 | `docs/legal/terms.md` / `docs/legal/privacy.md`（版番号と施行日を冒頭に記載） |
| 公開 | `https://libx.ngstk.jp/terms` / `/privacy`。ビルド時に静的 HTML 化（JS 無しで読める） |
| 同意の記録 | 登録時にチェックボックスで同意。`users.terms_version` と `terms_agreed_at` を保存 |
| 導線 | 全ページのフッター、登録画面、埋め込み iframe のフッター |

運営者名と連絡先は未定（open-questions）。原本にはプレースホルダ `{{OPERATOR_NAME}}` `{{CONTACT_EMAIL}}` を置き、ビルド時に未置換なら production ビルドを失敗させる。

### 10.2 利用規約の骨子

1. 適用範囲・定義・運営者
2. アカウント（登録条件、パスキーと復旧コードの管理責任、**両方失うと復旧できないこと**）
3. ユーザーネーム（文字種、なりすまし・商標侵害の禁止、変更不可、**削除後も再利用できないこと**）
4. 公開設定（公開にした情報は誰でも閲覧・埋め込みできること。非公開化・削除の後、libx はただちに配信を止めるが、直前に閲覧していた人の画面には最大60秒残りうること、第三者が取得済みのものは消せないこと）
5. 禁止事項（不正アクセス、過度な自動アクセス、他者の権利侵害、表示名・手入力項目への不適切な内容、運営者を装う表示）
6. ユーザーが登録した内容の扱い（権利はユーザーに帰属、表示・配信に必要な範囲の利用許諾）
7. 運営による措置（規約違反の内容について、運営は公開の停止・アカウントの削除ができること。**第1段階では専用の機能・通報フォームは無く、問い合わせ先への連絡を受けて手作業で対応する**）
8. X への投稿（投稿は利用者自身が X の画面で行うこと、X の規約に従うこと）
9. 書誌情報・書影（出典、正確性を保証しないこと、権利者からの削除要請への対応）
10. 埋め込み・公開 API（利用条件、過度なアクセスの制限、予告なく仕様変更・停止しうること）
11. サービスの変更・中断・終了（告知方法、データのエクスポート手段）
12. 免責と責任の範囲（全部免責にせず、故意・重過失を除く上限つきの書き方にする）
13. 退会
14. 規約の変更
15. 準拠法・管轄
16. 問い合わせ先

### 10.3 プライバシーポリシーの骨子

1. 運営者と問い合わせ窓口
2. 取得する情報（10.4）
3. 利用目的（認証、サービス提供、不正利用防止、障害調査）
4. 委託・国外での取扱い（Cloudflare のインフラ上で保存・処理）
5. 外部送信（閲覧者の端末から第三者へ送られる情報: 書影配信元、Turnstile、X の投稿画面）
6. Cookie（セッション Cookie と認証フロー用 Cookie のみ。広告・解析目的の Cookie は使わない）
7. 保存期間と削除（アカウント削除時の即時削除、**ユーザーネーム文字列のみ再利用防止のため無期限に保持すること。本人から請求があれば、運営者が手作業でこの記録を消去できること（その場合、その名前は他人が取得できるようになる）**、バックアップ・ログの残存期間）
8. 開示・訂正・削除の請求方法（設定画面でのエクスポートと削除、窓口）
9. 安全管理措置の概要
10. 未成年の利用
11. 改定

### 10.4 扱う個人情報の棚卸し

| 情報 | 取得元 | 保存先 | 公開範囲 | 保存期間 |
|---|---|---|---|---|
| ユーザーネーム | 本人入力 | D1 `users` | プロフィール公開時は誰でも。存在自体は登録画面の重複チェックで常に判る | 削除まで。**削除後は文字列のみ `retired_usernames` に無期限** |
| 表示名 | 本人入力 | D1 `users` | プロフィール公開時は誰でも | 削除まで |
| 公開設定 | 本人入力 | D1 `users` | 本人のみ | 削除まで |
| パスキー（credential ID、公開鍵、署名カウンタ、transports、バックアップ状態、端末名ラベル） | 認証器 | D1 `passkeys` | 本人のみ | 個別削除または退会まで |
| 読書記録（本、開始日、読了日、記録ごとの公開設定） | 本人入力 | D1 `readings` | プロフィール公開 かつ 記録が公開のときのみ | 削除まで |
| 手入力した本のタイトル・著者 | 本人入力 | D1 `books` | 上に同じ | 削除まで |
| セッション（トークンのハッシュ、作成・最終利用時刻、認証方法、User-Agent の要約） | 自動 | D1 `sessions` | 本人のみ | 失効後に日次で削除 |
| 復旧コード（ハッシュ） | 生成 | D1 `recovery_codes` | なし | 使用・再発行・退会まで |
| 規約同意の版と日時 | 自動 | D1 `users` | なし | 削除まで |
| 利用回数カウンタ（ユーザー別。登録回数のみ IP の日替わりハッシュ別） | 自動 | D1 `usage_counters` | なし | 期間経過後に日次で削除 |
| IP アドレス、User-Agent、リクエストの URL（アクセスログ） | 自動 | Cloudflare のログ基盤（D1 には生値を保存しない） | なし | Cloudflare の保持期間に従う【未確認】。URL のクエリ（書誌の検索語、重複チェックのユーザーネーム）が記録されるかは初回リリース時に確認し、記録されるならポリシーに明記する（review R2-L11） |
| Turnstile の検証情報 | 自動 | Cloudflare | なし | Cloudflare に従う |

取得しないもの: メールアドレス、パスワード、氏名、生年月日、決済情報、広告識別子、X のアカウント情報・トークン。

---

## 11. 環境・シークレット・コスト

### 11.1 環境

| 環境 | ホスト | D1 | 用途 |
|---|---|---|---|
| local | `localhost:8787`（`wrangler dev`、workerd） | ローカル D1 | 開発、CI の統合テストと E2E、最終 E2E レビュー |
| production | `libx.ngstk.jp` | `libx-prod` | 本番 |

- **staging は作らない。** PR ごとのプレビュー環境も作らない（パスキーは RP ID に束縛され、別ホストでは動かない）。リリース前の検証は、本番と同じビルド成果物を local の workerd で動かして行う（quality.md 6章）。
- **`workers.dev` とバージョン URL を無効化する（review M-01）。** `wrangler.jsonc` に `"workers_dev": false` と `"preview_urls": false` を明示する。`workers_dev` は設定しないと再デプロイで有効に戻り【確認済 R】、`preview_urls` は省略すると既存の設定が残る【確認済 N14】。リリース時に `*.workers.dev` へ到達できないことを確認する。
- local では外部サービス（openBD、NDL、Turnstile）をスタブに差し替えられる。規則は次のとおり（review R2-05）。
  1. スタブを有効にする条件は**肯定形**: `env.ENVIRONMENT === "local" && env.EXTERNAL_STUBS === "1"` のときだけ。それ以外の組み合わせでは本物の実装を使う。
  2. `ENVIRONMENT` が `local` と `production` のどちらでもない（未設定・綴り違いを含む）場合、Worker はすべてのリクエストに `500` を返す。シークレット（`FLOW_SIGNING_KEY`、`IP_HASH_KEY`、`TURNSTILE_SECRET`）や RP ID・許可オリジン・Turnstile のサイトキーが欠けている場合、2つの鍵が同じ値の場合も同じ。
  3. スタブのモジュールは production のバンドルに含めない。ビルド時定数（`__LIBX_STUBS__`、production ビルドでは `false`）で分岐し、tree-shaking で除去する。差し替えは `apps/api/src/external/resolve.ts` の1か所で行う（エントリの `index.ts` は default 以外を export できないため。verified-facts.md 9）。スタブのコードには目印文字列 `__LIBX_STUB_MARKER__` を入れ、`verify:build` が production 用バンドルにそれが**無い**ことを検査する。
  4. **アプリのルートとミドルウェアに、テスト用にログイン状態を作る分岐（特定ヘッダでログイン扱いにする等）を入れない。** テストでのセッションは、テストコードから D1 にセッション行を直接 INSERT して用意する。
  5. テスト用のソフトウェア認証器は `apps/api/test/` に置き、`src/` から import しない。
- 前提: `ngstk.jp` のゾーンが Cloudflare で管理されていること（Workers のカスタムドメインは Cloudflare 管理外のゾーンに付けられない【確認済 S12】）。未確認（12章）。

### 11.2 シークレットと設定

| 名前 | 置き場所 | 備考 |
|---|---|---|
| `FLOW_SIGNING_KEY` | Workers Secret | 認証フロー Cookie の HMAC 鍵（32バイト乱数）。**この用途にだけ使う。** 漏れても、パスキー認証は認証器の署名が必要なので迂回できない。影響は登録時の Turnstile の迂回（登録は IP あたり 5件/日で抑えられる）と使い切り検査の弱体化に留まる |
| `IP_HASH_KEY` | Workers Secret | `usage_counters` に入れる IP の日替わり HMAC の鍵（32バイト乱数）。`FLOW_SIGNING_KEY` と共用しない（review R2-08） |
| `TURNSTILE_SECRET` | Workers Secret | |
| `TURNSTILE_SITE_KEY`（production） | Workers Secret。値の原本は GitHub Environment `production` のシークレット `TURNSTILE_SITE_KEY` で、デプロイジョブがデプロイのたびに送る（`wrangler deploy --secrets-file`。quality.md 6.1） | **機密の値ではない**（登録画面を開いたブラウザに `GET /api/v1/auth/config` で配る公開値）。Secret に置くのは、本番の値をリポジトリに載せないというオーナーの方針のため（2026-12-01）。コードは `env.TURNSTILE_SITE_KEY` を読むだけで、置き場所を区別しない。未設定なら Worker はすべてのリクエストに `500` を返す（11.1） |
| `D1_DATABASE_ID` | GitHub Environment `production` のシークレット。デプロイジョブが、成果物の `wrangler.jsonc` に差し込む（quality.md 6.1）。Worker には渡らない（D1 のバインディングになる） | **機密の値ではない**（ID だけでは D1 にアクセスできない。API トークンかログインが要る）。上と同じ方針で、リポジトリには載せない。`wrangler.jsonc` はプレースホルダのまま |
| `CLOUDFLARE_API_TOKEN` | GitHub Environment `production`（承認必須、配備できるブランチは `main` のみ）のシークレット | Workers は**対象の Worker 1つに絞った権限**【確認済 R】、D1 は編集権限。**有効期限つき**で発行し、更新手順を runbook に書く（review R2-06） |
| ローカル用 | シークレットは `.dev.vars`（Git 管理外）。`.dev.vars.example` をコミット。非機密の値（Turnstile の公式テスト用サイトキーと期待値を含む）は `wrangler.jsonc` の `env.local.vars` | Turnstile は公式のテスト用キーを使う（常に合格するシークレットがある【確認済 R / N18】。値は verified-facts.md 14） |

`wrangler.jsonc` のトップレベル（production）の `vars` には、リポジトリに載せてよい設定（`ENVIRONMENT`、RP ID、許可オリジン、`TURNSTILE_EXPECTED_HOSTNAME`、`TURNSTILE_EXPECTED_ACTION`、書影の許可ホスト）だけを置く。本番の Turnstile のサイトキーと D1 の ID は置かない（上の表）。local のサイトキー（公式テスト用キー）は `env.local.vars` に置く。

### 11.3 運営者アカウントの保護（review M-07）

個人開発で最も現実的な侵入経路は運営者のアカウント。公開前の完了条件にする（12章のチェックリスト）。

- Cloudflare、GitHub、ドメインのレジストラで、パスキーまたは TOTP の2要素認証を有効にする。
- 各アカウントの復旧コードをオフラインで保管する。
- Cloudflare アカウントのメンバーはオーナー1人。API トークンは CI 用の1本だけで、権限は 11.2 のとおり。
- ローカルの `wrangler login` の認可範囲を確認し、共用端末では使わない。
- Cloudflare の請求通知（利用量アラート）を設定する。Workers Paid には支出の上限が無いので、通知が届いたときの対応（WAF ルールの追加、攻撃されているルートの一時停止）を runbook に書く（14章の11）。

### 11.4 月額コスト

| 項目 | 費用 | 備考 |
|---|---|---|
| Workers Paid | **$5/月** | 1,000万リクエスト/月と CPU 3,000万ms/月を含む。超過は $0.30/100万リクエスト、$0.02/100万 CPU ms【確認済 S3】 |
| D1 | $0（Paid の枠内） | 4章 |
| 静的アセット | $0【確認済 S3】 | |
| Turnstile | $0【確認済 S25】 | |
| Cron Trigger | $0 | 1日1回 |
| X | $0 | Web Intent は API を使わない |
| ドメイン | 既存 | |
| GitHub | $0 | 公開リポジトリ |

**Free プランを選ぶ場合:** 構成はそのまま動く（Free の D1 は1リクエスト50クエリまで【確認済 S10】で、本設計の各リクエストはこれに収まる）。ただし Workers 10万リクエスト/日は匿名の第三者が `/embed/*` を叩くだけで使い切れ、その日（日本時間 9:00 まで）は全利用者が使えなくなる。このリスクを受容する場合のみ Free を選ぶ（review R-02、open-questions D1）。

---

## 12. デプロイ前に必要なオーナー作業

| # | 作業 | 状態 |
|---|---|---|
| 1 | `ngstk.jp` が Cloudflare のゾーンとして管理されているか確認。されていなければ移管（既存のホームページ・メールへの影響を確認） | 未確認 |
| 2 | Workers Paid プランの契約、請求通知の設定 | 未 |
| 3 | D1 データベース `libx-prod` の作成、Turnstile ウィジェットの作成（ホスト名 `libx.ngstk.jp`） | 未 |
| 4 | Workers Secret の登録（`FLOW_SIGNING_KEY`、`IP_HASH_KEY`、`TURNSTILE_SECRET`）。GitHub Environment `production` のシークレットに、D1 の ID（`D1_DATABASE_ID`）と Turnstile のサイトキー（`TURNSTILE_SITE_KEY`）を登録（リポジトリには書かない。11.2） | 未 |
| 5 | 規約・プライバシーポリシーに載せる運営者名と連絡先の決定 | 未定 |
| 6 | NDL サーチ API の利用連絡フォームの提出 | 未 |
| 7 | 運営者アカウントの保護（11.3） | 未 |
| 8 | GitHub リポジトリ（公開）の作成とブランチ保護。**Environment `production`**: Required reviewers（オーナー）、Deployment branches を `main` のみに設定。**Actions の設定**: 外部の貢献者からのワークフロー実行に承認を要求（全ての外部協力者が対象）、`GITHUB_TOKEN` の既定権限を read。**Cloudflare API トークン**: 対象 Worker に絞り、有効期限つきで発行して Environment のシークレットに登録（review R2-06） | 未 |
| 9 | 予約するユーザーネームの確認（オーナー自身のハンドル名を予約語に入れる。api.md 3章） | 未 |

---

## 13. 脅威と対策の対応表（セキュリティレビュー向け）

| 脅威 | 対策 | 記載箇所 |
|---|---|---|
| 非公開ユーザー・非公開記録が公開 API / 埋め込み / OGP から漏れる | 公開系は専用ルーター・専用クエリのみ・Cookie を読まない。非公開と不存在を同一応答に。可視性の網羅テスト | api.md 4章 |
| 非公開化後もキャッシュ・第三者に残る | サーバー側ではキャッシュしない。ブラウザのキャッシュは最大60秒。第三者に残ったものは消せないことを明記 | 6章 |
| 静的に配信される画面へのクリックジャッキング、CSP の欠落 | HTML はすべて Worker 経由。ヘッダの正本は1モジュール。全パスのヘッダ検査を CI で実施 | 3.4 |
| 匿名リクエストによる利用枠の消費 | Paid プラン。匿名経路で D1 に書かない。件数の非正規化、記録数の上限、公開系のキャッシュ | 4章 |
| ユーザー列挙 | ログインは discoverable credential。ユーザーネームの存在は秘匿対象としない（受容） | 7.2, api.md 3章 |
| セッション窃取・固定 | `__Host-` Cookie、HttpOnly、ハッシュ保存、認証のたびに再発行 | 7.3 |
| CSRF | `Origin` 検査 + JSON 必須 + SameSite | 7.3 |
| チャレンジの再利用、フローの取り違え、フロー Cookie の差し替え | `__Host-` 接頭辞の署名つき Cookie、期限はペイロード内、成功時に使用済み記録、フロー種別とセッションの照合 | 7.2 |
| Turnstile の迂回 | `success`・`hostname`・`action` を設定値と照合、通信失敗は不合格、スタブは本番バンドルから除去 | 7.2, 11.1 |
| 放置された復旧セッションの悪用 | 15分固定、操作は5つに限定 | 7.4 |
| 再認証でのユーザー入れ替わり | 再認証 API は現在のセッションのユーザーのパスキーのみ受け付け、`authenticated_at` だけを更新 | 7.2, api.md 5.1 |
| 復旧手段への妨害、復旧コードの総当たり | 128bit、IP 単位の制限のみ、ユーザーネーム不要 | 7.4 |
| 削除済みユーザーネームの再取得によるなりすまし | 無期限の墓標 | 7.5 |
| ボットによる大量登録・ユーザーネーム占拠 | 登録時 Turnstile、IP 別の登録回数制限、予約語 | api.md 3, 7章 |
| XSS（表示名、手入力タイトル、書誌 API 由来の文字列） | React の既定エスケープ、`hono/jsx` と HTMLRewriter のエスケープ、CSP、書影 URL の許可リスト | 3.4, quality.md 7章 |
| 表示名でのなりすまし・制御文字 | NFC 正規化、制御文字の拒否、紛らわしい語の拒否 | api.md 3.2 |
| 他人の手入力本の参照 | 「共有カタログの本か、自分の手入力本」のみ指定可 | api.md 4.2 V9 |
| `workers.dev`・バージョン URL からの迂回 | 明示的に無効化 | 11.1 |
| 書誌 API を踏み台にした外部への大量リクエスト | 検索は要ログイン、ユーザー別の回数制限、取得結果の保存 | api.md 7章 |
| 親ドメイン・兄弟サブドメインからの干渉 | RP ID を `libx.ngstk.jp` に限定、Cookie は `__Host-`、`Origin` 検査 | 7.2, 7.3 |
| サプライチェーン（npm 依存、Action、外部からの PR） | lockfile と `resolved` の検査、`npm ci`、脆弱性スキャン、SHA 固定、デプロイジョブの最小化、同一ワークフロー内でのビルドとデプロイ、Environment のブランチ制限、外部 PR の実行承認 | quality.md 5, 6章 |
| 運営者アカウントの乗っ取り | 2要素認証、復旧コードのオフライン保管、メンバー1人 | 11.3 |
| スパム・不適切な公開内容 | **専用の対応機能は作らない（受容）。** noindex 固定、手入力文字列をリンクにしない、規約に措置権限を明記。緊急時は運営者が D1 を直接操作（手順は runbook） | 14章 |

---

## 14. 受容するリスク（設計として明示）

| # | リスク | 受容の理由と緩和 |
|---|---|---|
| 1 | **濫用対応の機能が無い**（アカウント停止、通報フォーム）。スパムやなりすましの公開プロフィールを運営が画面から止められない | オーナー決定。緩和: noindex 固定で検索流入が無い、手入力文字列はリンクにならない、登録に Turnstile と回数制限、表示名の語の制限。緊急時は `wrangler d1 execute` で該当ユーザーの `profile_visibility` を `private` にする手順を runbook に書く（機能ではなく手作業） |
| 2 | **staging が無い。** 本番でしか現れない問題（カスタムドメイン、実機のパスキー、本番 D1 のデータ）は事前に検出できない | オーナー決定。緩和: 本番と同じ成果物を local の workerd で E2E、マイグレーションは前方互換のみ、デプロイ直後のスモークテスト、`wrangler rollback`、Time Travel |
| 3 | CI の Cloudflare API トークンが漏れると本番を改ざんできる。承認ゲートは侵害された CI への防御にならない | 個人開発で main にマージできるのは実質オーナーのみ。緩和: デプロイジョブで依存のインストールとビルドをしない（quality.md 6章） |
| 4 | ユーザーネームの存在は誰でも確かめられる | 隠しているのは中身であって存在ではない |
| 5 | 復旧コードを盗まれると乗っ取られる。盗んだ者はパスキーを追加した直後に、既存パスキーの削除・他端末のログアウト・アカウント削除まで実行できる。パスキーと復旧コードをすべて失うと復旧できない | メールを持たない設計の帰結。登録時と規約で明示し、復旧コードの保管の注意を登録画面で強調する。昇格後の操作制限は過剰と判断（open-questions D6） |
| 6 | ASCII 内の紛らわしいユーザーネーム（`0`/`o`、`l`/`1`） | 影響が小さい |
| 7 | レート制限は近似（拠点ごと） | 厳密にするには Durable Objects が要る。件数の上限は D1 のカウンタで厳密に数える |
| 8 | 障害時の復旧は D1 の Time Travel のみ。Cloudflare アカウントを失うとデータも失う | 個人の読書記録。希望するなら月1回 `wrangler d1 export` を手元に暗号化保管（GitHub には置かない） |
| 9 | 書影の表示で閲覧者の IP が配信元に渡る | 自前保存は規約と費用の負担が増える。ポリシーに記載 |
| 10 | 削除済みユーザーネームの文字列が無期限に残る | オーナー決定。なりすまし防止のため。残すのは文字列のみで、ポリシーに記載。本名など個人を識別できる文字列だった場合は、本人の請求があれば運営者が手作業で墓標から外す（runbook に手順。その名前は他人が取得可能になる）（open-questions D7） |
| 11 | Workers Paid には支出の上限が無い。大規模な攻撃を受けると、リクエスト数と CPU の超過分が請求される | 請求通知を設定し、異常時は WAF ルールやルートの一時停止で対応する（runbook に手順）（open-questions D5） |

---

## 15. 出典（確認日はすべて 2026-11-30）

初版から引き続き参照するもの:

| # | 内容 | URL |
|---|---|---|
| S1 | Workers の制限 | https://developers.cloudflare.com/workers/platform/limits/ |
| S3 | Workers ほかの料金、静的アセット無料 | https://developers.cloudflare.com/workers/platform/pricing/ |
| S9 | D1 の料金 | https://developers.cloudflare.com/d1/platform/pricing/ |
| S10 | D1 の制限 | https://developers.cloudflare.com/d1/platform/limits/ |
| S12 | Pages から Workers への移行ガイド（カスタムドメインの条件） | https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/ |
| S13 | X API の料金 | https://docs.x.com/x-api/getting-started/pricing |
| S17 | X Web Intent | https://docs.x.com/x-for-websites/post-button/guides/web-intent |
| S18 | openBD API 利用規約 | https://openbd.jp/terms/ |
| S19 | openBD トップ | https://openbd.jp/ |
| S20 | 国立国会図書館サーチ API の利用について | https://ndlsearch.ndl.go.jp/help/api |
| S21 | 国立国会図書館ウェブサイト利用規約 | https://www.ndl.go.jp/jp/sitepolicy/terms.html |
| S22 | Google Books API 利用規約 | https://developers.google.com/books/terms |
| S23 | Google Books ブランディング要件 | https://developers.google.com/books/branding |
| S25 | Turnstile のプラン | https://developers.cloudflare.com/turnstile/plans/ |
| S26 | Rate Limiting binding | https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ |

改訂で新たに確認したもの:

| # | 内容 | URL |
|---|---|---|
| N1 | Hono: Cloudflare Workers での利用（`c.env`、`scheduled`、テストの推奨） | https://hono.dev/docs/getting-started/cloudflare-workers |
| N2 | Hono RPC（型共有の方法と注意点） | https://hono.dev/docs/guides/rpc |
| N3 | SimpleWebAuthn README（対応ランタイム） | https://github.com/MasterKale/SimpleWebAuthn |
| N4 | `@simplewebauthn/server` ドキュメント（v14 系、API、値の表現） | https://simplewebauthn.dev/docs/packages/server |
| N5 | Drizzle ORM: Cloudflare D1 への接続 | https://orm.drizzle.team/docs/connect-cloudflare-d1 |
| N6 | Drizzle ORM: SQLite 系の Batch API（D1 対応） | https://orm.drizzle.team/docs/sqlite/batch-api |
| N7 | Hono Secure Headers ミドルウェア | https://hono.dev/docs/middleware/builtin/secure-headers |
| N8 | Static Assets: Worker スクリプトからのアセット取得と変換 | https://developers.cloudflare.com/workers/static-assets/routing/worker-script/ |
| N9 | Workers の Vitest 連携（`@cloudflare/vitest-plugin`、対応 Vitest 4.1+ / 5） | https://developers.cloudflare.com/workers/testing/vitest-integration/ および /write-your-first-test/ |
| N10 | Vitest 連携のテスト API（`applyD1Migrations` ほか） | https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/ |
| N11 | D1 Worker API（`batch()` はトランザクション） | https://developers.cloudflare.com/d1/worker-api/d1-database/ |
| N12 | Static Assets の `_headers` | https://developers.cloudflare.com/workers/static-assets/headers/ |
| N13 | Static Assets のバインディング設定（`run_worker_first` の否定パターン） | https://developers.cloudflare.com/workers/static-assets/binding/ |
| N14 | バージョン URL（`preview_urls`）の無効化 | https://developers.cloudflare.com/workers/configuration/previews/ |
| N15 | Turnstile のサーバー側検証（siteverify の応答項目、トークン有効5分） | https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ |
| N16 | Hono Cookie ヘルパー（署名つき Cookie、`__Host-` の Path 制約）※レビュー担当が確認 | https://hono.dev/docs/helpers/cookie |
| N17 | D1 の外部キー制約（既定で有効）※レビュー担当が確認 | https://developers.cloudflare.com/d1/sql-api/foreign-keys/ |
| N18 | Turnstile のテスト用キー（常に合格、`hostname: "example.com"`、`action` なし）※レビュー担当が確認 | https://developers.cloudflare.com/turnstile/troubleshooting/testing/ |

未確認のまま残っている点は open-questions.md の末尾にまとめた。
