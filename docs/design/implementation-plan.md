# libx 実装計画（第1段階）

- 作成日 2026-11-30 / 第2版レビュー（review.md 6章）反映 2026-11-30
- 対象読者: 実装エージェント、実装レビュー担当
- 前提となる設計: [architecture.md](./architecture.md) / [api.md](./api.md) / [quality.md](./quality.md)。脅威と検証項目は [/SECURITY.md](../../SECURITY.md)
- 範囲: 第1段階（パスキー認証、読書記録、本棚、公開プロフィール、埋め込み、Web Intent、規約）。**X API、X ログイン、アカウント停止機能、通報フォーム、staging 環境、`embed.js`、サーバー側キャッシュ（Cache API）は範囲外**

**この文書と上記3つの設計書だけを読めば実装できるように書いてある。** review.md を読む必要は無い（レビューで出た実装上の要求は、各マイルストーンの「守るべき要求」に転記済み）。

## 0. 進め方の規則

1. マイルストーンは依存順。各マイルストーンは1つ以上の PR にする。完了条件は次の3つすべて。
   - 「検証」のコマンドがすべて成功する（コマンドの定義は quality.md 2章）。
   - 「守るべき要求」をすべて満たしている。
   - 「担当する必須セキュリティテスト」の ID がすべて実装され、`security-tests.pending.json` から外れている（`npm run check:sec-tests` が成功）。ID の定義は quality.md 3.3。
2. 設計と違う実装が必要になったら、実装を進める前に設計文書を直し、PR に理由を書く。黙って変えない。特に CSP・Cookie の属性・可視性の規則・レート制限の値・Turnstile の検査は緩めない。
3. 各マイルストーンの完了条件には、quality.md 8.3（実装の完了条件）が常に加わる。完了後に実装レビュー（quality.md 8.4）を受ける。
4. 「最初に確かめること」は、そのマイルストーンの最初に確かめ、結果を `docs/design/verified-facts.md` に1行ずつ追記する（確認日、出典または実測）。
5. 依存パッケージは完全一致のバージョンで固定する。追加するときは PR の説明に用途とライセンスを書く。
6. シークレットや実在の個人情報をコミットしない。テストデータのユーザーネームは `e2e_` または `test_` で始める。
7. **アプリのコード（`apps/api/src`、`apps/web/src`）に、テストのためだけの分岐を入れない。** 特定のヘッダや環境でログイン扱いにする、検査を省略する、といった作りは禁止。テストの前提状態は、テストコードから D1 に行を直接 INSERT して作る。
8. 範囲外の機能を足さない。

## 1. 依存関係と並行作業

```mermaid
flowchart LR
  M0[M0 基盤] --> M1[M1 契約とDB]
  M1 --> M2[M2 認証]
  M1 --> M3[M3 書誌]
  M1 --> W1[M6a 画面の骨組み]
  M2 --> M4[M4 読書記録]
  M3 --> M4
  M4 --> M5[M5 公開・埋め込み]
  M2 --> M7[M7 アカウント管理]
  M4 --> M7
  M2 --> W2[M6b 認証の画面]
  M4 --> W3[M6c 本棚の画面]
  M5 --> W4[M6d 公開ページと共有]
  M7 --> W5[M6e 設定の画面]
  W1 --> W2
  W1 --> W3
  W2 --> M8[M8 E2E・CD・規約]
  W3 --> M8
  W4 --> M8
  W5 --> M8
  M8 --> M9[M9 リリース]
```

並行して進められる単位:

| 並行できる組 | 条件 |
|---|---|
| **M2（認証）と M3（書誌）** | M1 完了後。触るファイルが `routes/auth.ts`・`services/auth*` と `routes/books.ts`・`external/*` で分かれる。M3 のテストは、D1 にユーザー行とセッション行を直接 INSERT してログイン状態を作る（M2 の完成を待たない。M1 でセッション検証ミドルウェアの最小実装まで入れておく） |
| **M6a（画面の骨組み）と M2・M3** | M1 でルートの型（スタブ実装）が確定しているので、画面側は型に対して実装できる |
| **M6b〜M6e（各画面）** | 対応する API のマイルストーン完了後、画面同士は並行可 |
| **M8 のうち規約文書・runbook の執筆** | M1 以降いつでも |

並行作業の衝突を避けるため、`packages/shared` のスキーマ変更、`db/schema.ts`・マイグレーションの変更、`security-tests.pending.json` の変更は、同時に1つの PR だけが行う。

## 2. 必須セキュリティテストの担当表

quality.md 3.3 の ID と、実装するマイルストーン。複数のマイルストーンにまたがる ID は、最初の担当で pending から外し、後の担当でケースを追加する。

| マイルストーン | 新規に実装する ID | ケースを追加する ID |
|---|---|---|
| M0 | SEC-13（`/healthz` と未定義の `/api/*`）、SEC-21、SEC-E1 | — |
| M1 | SEC-07、SEC-20（規則の単体テスト）、SEC-22、SEC-11（DB の制約: 墓標・使用中・同時登録の3ケース） | — |
| M2 | SEC-04、SEC-05、SEC-06、SEC-08（パスキー・セッション）、SEC-09（セッション20）、SEC-10（認証系）、SEC-15、SEC-16、SEC-17（登録・復旧・ログイン） | SEC-11（登録 API 経由）、SEC-20（ラベル） |
| M3 | — | SEC-09（手入力本）、SEC-20（タイトル・著者） |
| M4 | — | SEC-08（記録・他人の手入力本）、SEC-09（記録の上限と件数） |
| M5 | SEC-01、SEC-02、SEC-03、SEC-12、SEC-14、SEC-19（非公開化・記録の削除）、SEC-E2 | SEC-10（公開系の全ルート）、SEC-13（公開系・埋め込み）、SEC-17（公開系） |
| M7 | SEC-18 | SEC-11（削除後の再登録・残存行）、SEC-19（アカウント削除） |
| M8 | SEC-E3 | — |

M8 の完了時に `security-tests.pending.json` は空であること（`npm run check:sec-tests -- --require-empty`）。

---

## M0. リポジトリ基盤

**範囲**

- リポジトリの初期化（オーナーが作成した公開リポジトリに対して）。npm workspaces（`apps/api`、`apps/web`、`packages/shared`、`e2e`）、`deploy/`（wrangler だけを固定した別の `package.json` と `package-lock.json`）、`tsconfig.base.json` と project references、Biome、lefthook、`.node-version`、`.gitignore`、`.dev.vars.example`。
- `apps/api`: Hono の最小アプリ。`/healthz`、共通ミドルウェア（セキュリティヘッダ、エラー処理、環境の検査）、`pageHandler`、`/og/*`。`wrangler.jsonc`（`workers_dev: false`、`preview_urls: false`、D1 バインディング、`vars`）。
- `apps/web`: Vite + React の最小 SPA（トップページのみ）。
- `packages/shared`: `security-headers.ts`（quality.md 7章の値）、`_headers` 生成関数。
- `scripts/`: `_headers` 生成、`verify-build`、`check-security-tests`（quality.md 3.3）、ロックファイル検査。
- `security-tests.pending.json`（quality.md 3.3 の全 ID から、M0 担当分を除いたもの）。
- テスト基盤: Vitest（Node）、`@cloudflare/vitest-plugin`（workerd）、Playwright（Chromium）。
- GitHub Actions: `check` / `test` / `build` / `e2e` / `security` の5ジョブ、Dependabot、PR テンプレート。

**守るべき要求**

1. `wrangler.jsonc` の `assets.run_worker_first` は `["/*", "!/assets/*"]`、`assets.not_found_handling` は `"none"`。HTML を返す経路はすべて Hono を通す（SPA フォールバックは `pageHandler` が行う。存在しない `/assets/*` は HTML を返さず 404）。
2. `/api/` で始まる未定義のパスは、Hono の `notFound` で JSON の `404 not_found` を返す。`pageHandler` には `/api/` 以外だけを渡す。
3. `pageHandler` が返す HTML には `Cache-Control: no-cache` を付ける。
4. `_headers` の `/assets/*` には `nosniff`、長期キャッシュ、CORP に加えて `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'self'; sandbox` を入れる。`verify:build` で `dist/assets/` に `.html` と `.svg` が無いことを検査する。
5. `/og/*` は Worker 経由で返し、`Cross-Origin-Resource-Policy: cross-origin` を付ける。OGP 用の画像はここに置く。
6. 環境とスタブ（architecture.md 11.1）:
   - スタブが有効になる条件は `env.ENVIRONMENT === "local" && env.EXTERNAL_STUBS === "1"` のときだけ。
   - `ENVIRONMENT` が `local` でも `production` でもなければ、全リクエストに 500 を返す。
   - スタブのモジュールはビルド時定数 `__LIBX_STUBS__` で囲み、production のバンドルから除去する。スタブのコードに目印 `__LIBX_STUB_MARKER__` を入れ、`verify:build` で production 用バンドルに無いことを検査する。
   - 目印の定数 `__LIBX_SERVER_ONLY__` を `apps/api/src/lib/server-only.ts` に置き（`index.ts` と `app.ts` が import する。エントリの `index.ts` は default 以外を export できないため）、`verify:build` で Web のバンドルに無いことを検査する。
7. CI:
   - `pull_request_target` と `workflow_run` を使わない。Action は SHA 固定。`permissions` は `contents: read`。PR で走るジョブはシークレットを使わない。
   - `security` ジョブで、`package-lock.json` と `deploy/package-lock.json` の `resolved` がすべて `https://registry.npmjs.org/` で始まることを検査する。
   - `test` ジョブで `npm run check:sec-tests` を実行する。
8. 静的ページを返す経路のヘッダ検査は Playwright に置く（Vitest 連携のテストからは静的アセットを取得できないため）。

**最初に確かめること**

- `npm ci --ignore-scripts` で動かすために許可が必要なパッケージ。
- Hono、Drizzle、Vitest、`@cloudflare/vitest-plugin`、wrangler の固定するバージョンと、その組み合わせで動くこと。
- `hono/secure-headers` で quality.md 7章の値（パスごとの CSP、`X-Frame-Options` の有無）を表現できること。できない部分は自前のミドルウェアにする。

**担当する必須セキュリティテスト**: SEC-13（`/healthz`、未定義の `/api/*`）、SEC-21、SEC-E1

**検証**

```
npm ci
npm run check
npm run test                 # check:sec-tests を含む
npm run test:workers
npm run build && npm run verify:build
npm run e2e
```

---

## M1. 契約（共有スキーマ・ルートの型）と DB

**範囲**

- `packages/shared`: api.md 5章の全リクエスト・レスポンスの zod スキーマ、エラーコード、ユーザーネームの規則と予約語（api.md 3.1）、表示名・ラベル・手入力文字列の検証（3.2）、ISBN の正規化、カーソルの符号化、`buildShareIntent`（api.md 8章）、画面遷移先の検証関数。
- `apps/api`: api.md 5章の**全ルートをスタブ（`501`）で定義**し、`AppType` を export。`publicApp` と `privateApp` の分離、`Origin`・`Content-Type` 検査と 16KB 上限のミドルウェア、エラー形式。セッション検証ミドルウェアの最小実装（Cookie のトークンのハッシュで `sessions` を引き、期限と `scope` を見る）。
- `db/schema.ts`（api.md 2.2）と最初のマイグレーション。
- `apps/web`: `hc<AppType>` のクライアントを作り、型が通ることを確認する1画面。
- Biome の `noRestrictedImports` 規則（quality.md 2章の依存方向すべて）。

**守るべき要求**

1. `apps/web` から `@libx/api` への import は `import type { ... } from` の形だけを許す（Biome の `useImportType` を `separatedType` に）。
2. `publicApp` にはセッションのミドルウェアを付けない。`publicApp` 配下から `repo/**` と `middleware/session.ts` を import できないことを lint で強制する。
3. バイナリ値（ハッシュ、credential ID、公開鍵、user handle）は base64url の TEXT で持つ。
4. 状態変更リクエストの検査は、`privateApp` 全体に1か所で掛ける（ルートごとに書かない）。
5. 画面遷移先の検証関数は、`/` で始まり `//` と `/\` で始まらないパスだけを通す。

**最初に確かめること**

- `drizzle-kit generate` の出力に CHECK 制約、部分インデックス、`STRICT`、`WITHOUT ROWID` が含まれるか。含まれないものはマイグレーション SQL に手で追記し、その旨をコメントに残す。
- Drizzle の `db.batch()` に条件つき INSERT（`INSERT ... SELECT ... WHERE`）と `sql` タグの文を入れられ、各文の影響行数を取得できるか。

**担当する必須セキュリティテスト**: SEC-07、SEC-20（規則）、SEC-22、SEC-11（DB レベル: 墓標にある名前・使用中の名前・同じ名前の同時登録の3ケースで、ユーザー・パスキー・セッションが1行も残らず失敗し、同時登録は片方だけ成功する）

**検証**

```
npm run check
npm run test
npm run test:workers    # マイグレーションの適用、CHECK・一意制約・部分インデックスの動作、スタブのルートが 501
npm run build && npm run verify:build
```

---

## M2. 認証（パスキー、セッション、再認証、復旧）

**範囲**

- 署名つきフロー Cookie、`consumed_challenges`、Turnstile、登録、ログイン、ログアウト。
- セッション（発行、検証、スライド、`last_seen_at` の間引き、`scope`、上限20）。
- 再認証 API と「要(再)」の判定ミドルウェア。
- 復旧コード（発行、使用、復旧セッション、パスキー追加による昇格）。
- パスキーの一覧・追加・名前変更・削除。セッションの一覧・失効。`GET /me`、`PATCH /me`。
- レート制限（Rate Limiting binding）。
- テスト用のソフトウェア認証器（`apps/api/test/` に置く）。
- Cron ハンドラ（期限切れ行の削除）。

**守るべき要求**

フロー Cookie（architecture.md 7.2）:

1. 名前と属性は `__Host-libx_flow; HttpOnly; Secure; SameSite=Strict; Path=/`。**`__Host-` 接頭辞を外さない。`Path` を絞らない。**
2. この Cookie を読むのは `/api/v1/auth/passkey/register/verify`、`/api/v1/auth/passkey/login/verify`、`/api/v1/auth/reauth/verify`、`/api/v1/me/passkeys/verify` の4つだけ。verify の後は成否にかかわらず消す。
3. ペイロードは `{v:1, kind, challenge, exp, ...}` の JSON を base64url にし、HMAC-SHA256（鍵は `FLOW_SIGNING_KEY`）で署名する。検証は `crypto.subtle.verify`。
4. 期限 `exp`（発行 + 300秒）はペイロードの中に入れる。検証で `exp > now` と `exp - now <= 300` の両方を確かめる。
5. ペイロードの `kind` がエンドポイントの種別と違えば `401 authentication_failed`。
6. `add` と `reauth` は、ペイロードのユーザー ID・セッション ID が現在のセッションと一致することを確かめる。
7. `consumed_challenges` への INSERT を、セッション発行などの結果の書き込みと**同じ batch**に入れる。`expires_at` は `exp` と同じ値。Cron は `expires_at < now - 1日` の行だけを消す。
8. 登録の verify は、ペイロード内のユーザーネームと表示名を使い、本文の値を使わない。規則の検証は options と verify の両方で行う。

WebAuthn:

9. RP ID と許可オリジンは `vars` の固定値。リクエストの Host から導出しない。
10. `requireUserVerification` は毎回明示する。登録とログインは `false`（オプションは `preferred`）、**再認証は `true`（オプションは `required`）**。
11. ログインでは、応答の credential ID から引いたパスキーの所有者の user handle と、応答の `userHandle` が一致することを確かめる。
12. 再認証は、credential が現在のセッションのユーザーのものであることを確かめ、現在のセッションの `authenticated_at` だけを更新する。セッションを発行し直さない。復旧セッションからは呼べない。

Turnstile（architecture.md 7.2）:

13. siteverify の結果は `success === true`、`hostname === env.TURNSTILE_EXPECTED_HOSTNAME`、`action === env.TURNSTILE_EXPECTED_ACTION` のすべてを満たしたときだけ合格。期待アクションが空文字のときだけ `action` の照合を省略する。コード内で環境を見て検査を省略しない。
14. 通信失敗、5秒のタイムアウト、JSON 不正、`internal-error` は不合格。再試行は `idempotency_key` つきで1回まで。
15. 不合格ならフロー Cookie を発行しない。
16. `verify:build` に、production の `vars` の `TURNSTILE_EXPECTED_HOSTNAME`（`libx.ngstk.jp`）と `TURNSTILE_EXPECTED_ACTION`（`register`）の検査を足す。local は公式のテスト用キー、期待ホスト名 `example.com`、期待アクションは空（サイトキーと期待値は `wrangler.jsonc` の `env.local.vars`、シークレットは `.dev.vars.example`）。

セッションと復旧:

17. セッション Cookie は `__Host-libx_session; HttpOnly; Secure; SameSite=Lax; Path=/`。登録・ログイン・復旧・昇格のたびに新しいトークンを発行する。
18. **復旧セッションは発行から15分固定。** `expires_at` と `absolute_expires_at` を発行 + 15分にし、スライドの更新対象から外す。
19. 復旧セッションで呼べるのは `GET /me`、`GET /me/passkeys`、`POST /me/passkeys/options`、`POST /me/passkeys/verify`、`POST /auth/logout` の5つだけ。許可リスト方式で実装する（それ以外は `403 recovery_scope`）。
20. パスキー追加で昇格するときは、復旧セッションを削除し、通常セッションを新しく発行する。
21. 復旧コードの入力はコードのみ。制限は IP 単位だけ。失敗の応答は理由によらず同一。
22. 1ユーザーの有効なセッションは最大20。ログインの batch で最も古いものを消す（api.md 2.3）。
23. 最後のパスキーの削除は条件つきの単文で防ぐ（api.md 2.3）。
24. パスキーのラベルに、表示名と同じ文字の規則（NFC、Cc/Cf の拒否、1〜50文字）を適用する。
25. IP の日替わり HMAC の鍵は `IP_HASH_KEY`。`FLOW_SIGNING_KEY` を使い回さない。レート制限のキーは `CF-Connecting-IP`。
26. `GET /me` などのログイン後の遷移でクエリ引数の遷移先を使う場合は、M1 の検証関数を通す（画面側は M6b）。

**最初に確かめること**

- `@simplewebauthn/server` の登録・認証の検証が workerd 内で動くこと（最小の統合テストを最初に書く）。**動かない場合は実装を止めて設計に戻す。**
- Rate Limiting binding の利用条件と設定方法。使えない場合は設計に戻す。
- Turnstile のテスト用キーの値（公式ドキュメントから転記）。

**担当する必須セキュリティテスト**: SEC-04、SEC-05、SEC-06、SEC-08（パスキー・セッション）、SEC-09（セッション20）、SEC-10（認証系の匿名ルート）、SEC-15、SEC-16、SEC-17（登録・復旧・ログイン）。追加: SEC-11（登録 API 経由）、SEC-20（ラベル）

**検証**

```
npm run check
npm run test
npm run test:workers
npm run build && npm run verify:build
```

---

## M3. 書誌（検索・ISBN 取得・手入力）

M2 と並行可。

**範囲**

- `external/openbd.ts`、`external/ndl.ts`、`external/stubs/`。
- `GET /books/search`、`GET /books/lookup`（`books` への保存と30日の再取得抑制）、`POST /books`（手入力）。
- ユーザー別の日次カウンタ。

**守るべき要求**

1. テストでのログイン状態は、D1 にユーザー行とセッション行を直接 INSERT して作る。アプリに注入用の分岐を作らない。
2. すべての外部 `fetch` に `AbortSignal.timeout(5000)` を付ける。応答は 1MB で読み取りを打ち切る。失敗は `502 upstream_unavailable`。
3. NDL の XML をパースするライブラリは、実体参照の展開を無効にして使う（`fast-xml-parser` なら `processEntities: false`）。依存の追加は PR に用途とライセンスを書く。
4. 外部 API の応答は信頼しない。文字列は長さを切り詰め、文字の規則（NFC、Cc/Cf の除去）を通してから保存する。書影 URL は `https` かつ許可ホストのもの以外は捨てる。
5. 手入力本は1ユーザー最大3,000件。条件つき INSERT で数える（api.md 2.3）。超過は `409 book_limit_reached`。
6. 外向きの通信先は openBD、NDL、Turnstile の固定ホストだけ。利用者が指定した URL をサーバーが取得する経路を作らない。
7. スタブは M0 の規則（ビルド時定数で囲み、目印を入れる）に従う。

**担当する必須セキュリティテスト**: 追加 SEC-09（手入力本の上限）、SEC-20（タイトル・著者の文字規則）

**検証**

```
npm run check
npm run test            # パース（正常、欠損、壊れた応答、実体参照を含む XML、許可リスト外の書影 URL、長すぎる文字列）
npm run test:workers    # 検索・取得・手入力、再取得の抑制、回数制限で 429、タイムアウトで 502
npm run build && npm run verify:build
```

---

## M4. 読書記録

**範囲**

- `POST/GET/PATCH/DELETE /me/readings`。状態遷移、`started_on` 任意の読了登録、`sort_key` の維持。
- 上限と件数の再計算。カーソルのページネーション。

**守るべき要求**

1. すべてのクエリに `user_id = 現在のユーザー` を含める。他人の ID は `404`。
2. 記録に指定できる本は「共有カタログの本か、自分の手入力本」だけ。INSERT 文の条件に書く（api.md 4.2 V9）。他人の手入力本は `404`。
3. 作成・更新・削除は、件数の再計算と同じ batch で行う（api.md 2.3）。
4. 合計3,000件、変更300回/日の上限。

**担当する必須セキュリティテスト**: 追加 SEC-08（記録、他人の手入力本）、SEC-09（記録の上限、件数の一致）

**検証**

```
npm run check
npm run test:workers    # 上記に加え、同じ本の二重 reading が 409、日付の制約、ページネーションの境界
```

---

## M5. 公開（公開 JSON、OGP、埋め込み）

**範囲**

- `public/publicQueries.ts` の2関数。
- `GET /api/v1/public/users/{username}`、`/readings`。CORS、`Cache-Control: public, max-age=60`、`X-Robots-Tag: noindex`。
- `GET /users/{username}`（`HTMLRewriter` で OGP メタと robots メタ）。
- `GET /embed/users/{username}`（`hono/jsx`、JavaScript なし、埋め込み用 CSP、`/assets/embed.css`）。
- `/readyz`。公開系のレート制限。

**守るべき要求**

1. **Cache API を使わない。** サーバー側で公開系の応答をキャッシュするコードを書かない。非公開化・削除の直後のリクエストから 404 になること。
2. 公開系は Cookie を読まない。データアクセスは `publicQueries.ts` の2関数だけで、可視性の条件を SQL の WHERE 句に書く。
3. 非公開と不存在は同じコードパスで、同じステータス・本文・ヘッダを返す。404 の本文にリクエストごとに変わる値を入れない。
4. 公開系の応答は専用の zod スキーマ（`.strict()`）で出力を検証する。
5. OGP: SEC-12 で `"` `>` `<` `&` を含む値が属性から抜け出さないことを確かめる。**結果（verified-facts.md 31）: `setAttribute` は `"` だけをエスケープする。属性からは抜け出さないが、`&` `<` `>` だけを先にエスケープしてから渡すことにした。**`<title>` は `setInnerContent(text)`（HTML として扱わない）で設定する。
6. 埋め込み HTML に `<script>` を入れない。
7. SEC-10 の対象ルートの配列に、公開系の全ルート（`/api/v1/public/*`、`/users/*`、`/embed/*`、`/readyz`）を追加する。
8. クエリ引数は zod で検証し、未知の値は既定値に丸めるか `400`。

**担当する必須セキュリティテスト**: SEC-01、SEC-02、SEC-03、SEC-12、SEC-14、SEC-19（非公開化・記録の非公開化・記録の削除）、SEC-E2。追加: SEC-10（公開系）、SEC-13（公開系・埋め込み・noindex）、SEC-17（公開系）

**検証**

```
npm run check
npm run test:workers
npm run e2e
```

加えて、公開プロフィール1回の表示で D1 が読む行数が記録数に比例しないことを、統合テストでクエリの `meta.rows_read` を確認して示す（取得できない場合は `EXPLAIN QUERY PLAN` でインデックスの使用を確認）。

---

## M6. 画面（React）

共通の要求:

1. スタイルは CSS ファイルのみ（インラインスタイル属性を使わない）。
2. API は `hc<AppType>` のクライアント経由のみ。
3. `dangerouslySetInnerHTML` 禁止。ユーザー入力の文字列はリンクにしない。
4. 外部リンクは `rel="noopener noreferrer"`。書影の `<img>` に `referrerpolicy="no-referrer"`。
5. 書影の無い本は背表紙デザインで表示する。

| 単位 | 依存 | 範囲と個別の要求 |
|---|---|---|
| **M6a 骨組み** | M1 | ルーティング、レイアウト、フッター（規約へのリンク、NDL・openBD の利用表示）、API クライアント、エラー表示、未ログイン時の誘導、共通部品 |
| **M6b 認証** | M2 | 登録（重複チェック、規約同意、Turnstile、パスキー作成、復旧コードの表示）、ログイン、復旧コード入力 → パスキー追加、再認証ダイアログ。**要求:** Turnstile ウィジェットに `action: "register"` を設定する。復旧コードの画面で「パスワードと同等以上に厳重に保管すること、盗まれるとアカウントを奪われること、パスキーと復旧コードを両方失うと復旧できないこと」を強調する。復旧コードでのログイン後は、15分以内にパスキーを追加する必要があることを表示する。ログイン後の遷移先をクエリ引数で受け取る場合は、M1 の検証関数を通したパスだけを使う |
| **M6c 本棚** | M4 | 本の検索・ISBN 入力・手入力、ISBN の無い候補の登録、読み始める・読了にする、本棚表示、読書中の一覧、記録の編集・削除・公開設定 |
| **M6d 公開ページと共有** | M5 | `/users/{username}`（公開 API を使う。本人でも第三者と同じ表示）、X 共有ボタン（`buildShareIntent`）、埋め込みコードの表示（`view`・`limit` の選択と推奨の高さ） |
| **M6e 設定** | M7 | 表示名、公開設定、パスキー管理、復旧コード再発行、セッション一覧、エクスポート、アカウント削除。**要求:** 公開設定の説明文は architecture.md 6章の文言（「ただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。第三者が取得・保存したものは消せません」）を使う。アカウント削除の画面で、ユーザーネームは再利用できなくなること、X に投稿済みの内容は消えないことを表示する |

**検証（各単位）**

```
npm run check
npm run test
npm run build && npm run verify:build
npm run e2e             # 該当するシナリオ（quality.md 3.5）
```

---

## M7. アカウント管理（削除・エクスポート）

**範囲**

- `DELETE /me`、`GET /me/export`。

**守るべき要求**

1. 削除は再認証とユーザーネームの確認を要求する。
2. 1つの batch で、順序を固定して行う: 記録の削除 → 手入力本の削除 → ユーザー行の削除（パスキー・セッション・復旧コードは CASCADE）→ カウンタの削除 → `retired_usernames` への INSERT。
3. `retired_usernames` に入れるのはユーザーネーム文字列だけ。
4. 削除後、そのユーザーのセッション Cookie は 401 になる（セッション行が消えているため）。応答でセッション Cookie を消す。
5. エクスポートには本人が入力した値と表示用の値だけを入れる。ハッシュ、公開鍵、credential ID、トークンを含めない。

**担当する必須セキュリティテスト**: SEC-18。追加: SEC-11（削除後に同じ名前で登録できない、`retired_usernames` の列は username のみ、他の表に行が残らない）、SEC-19（アカウント削除の直後に公開系が 404）

**検証**

```
npm run check
npm run test:workers
```

---

## M8. E2E・CD・規約・runbook

**範囲**

- Playwright の全シナリオ（quality.md 3.5）。
- `docs/legal/terms.md`・`privacy.md`（architecture.md 10章）、静的 HTML への変換、`/terms`・`/privacy`。
- デプロイ用ワークフロー（quality.md 6.1）。
- `docs/runbook.md`（quality.md 6.4）。
- `verify:build` の残りの検査。

**守るべき要求**

1. ビルドとデプロイは、`push`（main）で起動する**同じワークフローの実行内**のジョブにする。`workflow_run` を使わない。アーティファクトは同じ実行のものだけを取得する。デプロイジョブではキャッシュを復元しない。
2. デプロイジョブ（`CLOUDFLARE_API_TOKEN` を持つジョブ）では、プロジェクトの依存のインストールもビルドもしない。`deploy/` でだけ `npm ci --ignore-scripts` を実行し、wrangler だけを使う。
3. デプロイジョブは `environment: production` を指定する。
4. デプロイの順序: Time Travel の復元点を記録 → マイグレーション適用 → デプロイ → スモークテスト。
5. 規約とポリシーには次を必ず入れる: 非公開化・削除の扱い（architecture.md 6章の文言、数字は「60秒」のみ）、削除済みユーザーネームの文字列を無期限に保持することと、本人の請求があれば運営者が手作業で消去できること、復旧できなくなる条件、運営による措置。
6. runbook には quality.md 6.4 の項目をすべて書く。特に、マイグレーションと復元の注意3点、請求の異常時の対応、墓標からの削除、API トークンの更新、緊急時の公開停止。
7. 運営者名と連絡先のプレースホルダが未置換なら production ビルドが失敗すること。

**最初に確かめること**

- ビルド済みバンドルを wrangler でそのままデプロイするオプション。
- `wrangler d1 migrations apply` が1ファイルを原子的に適用するか（結果を runbook に反映）。

**担当する必須セキュリティテスト**: SEC-E3。`security-tests.pending.json` を空にする。

**検証**

```
npm run check && npm run test && npm run test:workers
npm run check:sec-tests -- --require-empty
npm run build && npm run verify:build
npm run e2e             # 全シナリオ
```

デプロイ用ワークフローは、production に触れない範囲（`wrangler deploy --dry-run`、マイグレーションの `--local` 適用）で CI 上の実行を確認する。

---

## M9. リリース（オーナー作業を含む）

**前提（オーナー）**: architecture.md 12章の作業1〜9。特に次を確認する。

- GitHub Environment `production`: Required reviewers（オーナー）、Deployment branches は `main` のみ。
- Actions の設定: 外部の貢献者からのワークフロー実行に承認を要求、`GITHUB_TOKEN` の既定権限は read。
- Cloudflare API トークン: 対象 Worker に絞り、D1 は編集権限、有効期限つき。
- Workers Secret: `FLOW_SIGNING_KEY`、`IP_HASH_KEY`、`TURNSTILE_SECRET`。
- 請求通知の設定。

**範囲**

1. 最終 E2E レビュー (a): local の本番同等ビルドに対して実施（quality.md 8.5）。
2. 規約のプレースホルダを置換し、production ビルドが通ることを確認。
3. main へマージ → Environment の承認 → マイグレーション適用 → デプロイ → スモークテスト。
4. 最終 E2E レビュー (b): 告知前の production に対して実施。SECURITY.md 5章の結果欄を埋める。ログに Cookie の値が出ていないこと、URL のクエリが記録されるかを確認し、記録されるならプライバシーポリシーに追記する。
5. ロールバック手順の試行。
6. オーナーが自身のユーザーネームを登録。テスト用アカウント（`e2e_*`）を削除。
7. オーナーの承認後に告知。

**検証**

- デプロイ用ワークフローのスモークテストがすべて成功。
- SECURITY.md 5章のチェックリストに NG が無い（または受容が記録されている）。
- `curl -I https://libx.ngstk.jp/` にセキュリティヘッダがあり、`*.workers.dev` に到達できない。
- 非公開化の直後に、`curl` で公開 JSON・埋め込み・`/users/*` が 404 を返す（エッジにキャッシュされていないことの本番での確認）。

---

## 3. 第2段階に送るもの（実装しない）

| 項目 | 備考 |
|---|---|
| X ログイン、X API による自動投稿 | architecture.md 8.1 |
| アカウント停止機能、通報フォーム | 受容リスク（architecture.md 14章の1） |
| `embed.js`（高さの自動調整） | architecture.md 6章に要件 |
| サーバー側の公開系キャッシュ | 必要になった場合は、合計の保持時間を60秒以内にし、正規化したパラメータだけでキャッシュキーを作る設計を先に行う |
| noindex の利用者による切り替え | 第1段階は固定 |
| 復旧コード使用後の操作制限（昇格後の一定時間は既存パスキーの削除を禁止する等） | 受容（open-questions D6） |
| ユーザーネームの変更、メールアドレス、動的 OGP 画像、「読みたい」「中断」状態、感想 | 範囲外 |
