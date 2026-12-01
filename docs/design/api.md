# libx API 設計（第2版）

- ステータス: 設計レビュー（[review.md](./review.md)）とオーナー決定を反映した改訂版
- 初版 2026-11-30 / 第2版 2026-11-30 / 第2版レビュー（review.md 6章）反映 2026-11-30 / 実装（M1〜M7）で確定した契約の反映 2026-11-30（リクエスト・レスポンスの形の正本は `packages/shared/src/schemas/`）
- 前提: [architecture.md](./architecture.md)（TypeScript + Hono on Workers、D1、パスキーのみ、X は Web Intent のみ）
- 出典番号は architecture.md 15章のもの

## 0. 初版からの主な変更

- OpenAPI スキーマ駆動をやめ、**Hono RPC + zod** に変更（9章）。
- X 関連（`x_accounts`、`x_post_jobs`、`system_flags`、`/auth/x/*`、`/me/x*`、`/me/x-posts*`、`share` 応答）を削除。
- `auth_flows` 表を廃止し、認証フローの状態は署名つき Cookie に（匿名リクエストで D1 に書かない）。使用済みチャレンジだけ `consumed_challenges` に記録。
- 再認証 API を追加（review M-04）。復旧コードはコードのみで受け付け、制限は IP 単位（L-01）。
- `users` に公開件数と総件数を非正規化。記録数の上限を追加（R-02）。
- `retired_usernames`（列はユーザーネームのみ、無期限）に変更。
- バイナリ値は base64url の TEXT（L-06）。`started_on` を NULL 可に（L-10）。
- 表示名の検証と予約語を追加（L-03）。他人の手入力本の参照禁止を不変条件に追加（L-08）。ISBN の無い検索結果の登録経路を追加（L-09）。
- 公開系 404 の本文に `request_id` を入れない（L-04）。

---

## 1. 方針（結論）

| 項目 | 決定 |
|---|---|
| スタイル | JSON over HTTPS、`/api/v1` プレフィックス、同一オリジン |
| 型共有 | Hono RPC。リクエストの形は zod スキーマ（`packages/shared`）で定義し、サーバーの検証とクライアントのフォーム検証で共用 |
| ルートの3分類 | (A) 認証必須 `/api/v1/me/*`・`/api/v1/books/*` (B) **公開** `/api/v1/public/*`・`/embed/*`・`/users/*`（Cookie を読まない） (C) 認証フロー `/api/v1/auth/*` |
| 可視性 | 「プロフィールが公開」かつ「記録が公開」のものだけが (B) に出る。非公開と不存在は同一応答 |
| ID | UUIDv7 の文字列。公開 API には内部 ID を出さない |
| 日付 | 開始日・読了日は `YYYY-MM-DD`。タイムスタンプは RFC 3339 UTC |
| エラー | `{ "error": { "code", "message", "fields"? } }` |
| ページネーション | カーソル方式（既定20・最大100） |
| X 投稿 | サーバー API なし。クライアントが共有関数で Web Intent の URL を組み立てる（8章） |

---

## 2. データモデル

### 2.1 モデル

```mermaid
erDiagram
  users ||--o{ passkeys : has
  users ||--o{ recovery_codes : has
  users ||--o{ sessions : has
  users ||--o{ readings : records
  books ||--o{ readings : "read as"
  users ||--o{ books : "手入力 (created_by)"
```

- `books` は ISBN を持つ共有カタログ行と、ユーザーが手入力した私有行（`created_by` あり）の2種類。
- `readings` は「ある人がある本を読んだ1回」。再読は別の行。同じ本の `reading` 状態は1ユーザー1つまで。
- 状態は `reading` と `finished` のみ。感想などの自由記述は持たない。

### 2.2 DDL（D1 / SQLite）

スキーマの正本は Drizzle のスキーマ定義（`apps/api/src/db/schema.ts`）。下は `drizzle-kit generate` が出力する SQL と等価になるべき内容。CHECK 制約と部分インデックスが生成 SQL に含まれることを M1 で確認し、含まれないものはマイグレーション SQL に手で追記する。

```sql
CREATE TABLE users (
  id                     TEXT PRIMARY KEY,                -- UUIDv7
  username               TEXT NOT NULL UNIQUE,            -- 正規化済み（小文字）
  display_name           TEXT NOT NULL,
  profile_visibility     TEXT NOT NULL DEFAULT 'private'
                         CHECK (profile_visibility IN ('public','private')),
  webauthn_user_handle   TEXT NOT NULL UNIQUE,            -- 乱数32バイトの base64url
  terms_version          TEXT NOT NULL,
  terms_agreed_at        TEXT NOT NULL,
  -- 非正規化した件数（2.3 の規則で更新）
  public_reading_count   INTEGER NOT NULL DEFAULT 0,      -- 公開 かつ reading
  public_finished_count  INTEGER NOT NULL DEFAULT 0,      -- 公開 かつ finished
  readings_total         INTEGER NOT NULL DEFAULT 0,      -- 上限判定用（非公開含む）
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
) STRICT;

CREATE TABLE passkeys (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,                     -- base64url
  public_key    TEXT NOT NULL,                            -- COSE 公開鍵の base64url
  counter       INTEGER NOT NULL DEFAULT 0,
  transports    TEXT NOT NULL DEFAULT '[]',               -- JSON 配列
  device_type   TEXT NOT NULL,                            -- 'singleDevice' | 'multiDevice'
  backed_up     INTEGER NOT NULL DEFAULT 0,
  label         TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT
) STRICT;
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE recovery_codes (
  code_hash  TEXT PRIMARY KEY,                            -- SHA-256 の base64url
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  used_at    TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

CREATE TABLE sessions (
  token_hash          TEXT PRIMARY KEY,                   -- SHA-256(トークン) の base64url
  id                  TEXT NOT NULL UNIQUE,               -- 一覧・失効用の公開ID
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope               TEXT NOT NULL DEFAULT 'full'
                      CHECK (scope IN ('full','recovery')),
  auth_method         TEXT NOT NULL
                      CHECK (auth_method IN ('passkey','recovery_code')),
  authenticated_at    TEXT NOT NULL,                      -- 再認証の判定に使う
  user_agent_summary  TEXT NOT NULL DEFAULT '',
  created_at          TEXT NOT NULL,
  last_seen_at        TEXT NOT NULL,
  expires_at          TEXT NOT NULL,                      -- 通常: 最終利用+30日（スライド）。復旧: 発行+15分で固定
  absolute_expires_at TEXT NOT NULL                       -- 通常: 発行+90日。復旧: expires_at と同じ
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

-- 検証に成功した WebAuthn チャレンジ（再利用の拒否用）。成功時にのみ書く
CREATE TABLE consumed_challenges (
  challenge_hash TEXT PRIMARY KEY,
  expires_at     TEXT NOT NULL                            -- フロー Cookie の exp と同じ値
) STRICT;

CREATE TABLE books (
  id           TEXT PRIMARY KEY,
  isbn13       TEXT UNIQUE,                               -- 手入力の本は NULL
  title        TEXT NOT NULL,                             -- 最大200文字
  authors      TEXT NOT NULL DEFAULT '[]',                -- JSON 配列（最大10件、各100文字）
  publisher    TEXT NOT NULL DEFAULT '',
  published_on TEXT NOT NULL DEFAULT '',
  cover_url    TEXT NOT NULL DEFAULT '',                  -- 許可ホストの https のみ
  source       TEXT NOT NULL CHECK (source IN ('openbd','ndl','manual')),
  created_by   TEXT REFERENCES users(id) ON DELETE CASCADE, -- manual のときのみ
  fetched_at   TEXT,
  created_at   TEXT NOT NULL,
  CHECK ((source = 'manual') = (created_by IS NOT NULL)),
  CHECK ((source = 'manual') = (isbn13 IS NULL))
) STRICT;
CREATE INDEX books_created_by ON books(created_by) WHERE created_by IS NOT NULL;

CREATE TABLE readings (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id     TEXT NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  status      TEXT NOT NULL CHECK (status IN ('reading','finished')),
  visibility  TEXT NOT NULL DEFAULT 'public'
              CHECK (visibility IN ('public','private')),
  started_on  TEXT,                                       -- YYYY-MM-DD。読了を後から登録する場合は NULL 可
  finished_on TEXT,
  sort_key    TEXT NOT NULL,                              -- finished なら finished_on、reading なら started_on
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  CHECK ((status = 'finished') = (finished_on IS NOT NULL)),
  CHECK (status = 'finished' OR started_on IS NOT NULL),
  CHECK (started_on IS NULL OR finished_on IS NULL OR finished_on >= started_on)
) STRICT;
CREATE UNIQUE INDEX readings_one_active
  ON readings(user_id, book_id) WHERE status = 'reading';
-- 公開系の一覧: 走査行数を limit 件に抑える
CREATE INDEX readings_public
  ON readings(user_id, visibility, status, sort_key DESC, id DESC);
-- 本人用の一覧
CREATE INDEX readings_mine
  ON readings(user_id, status, sort_key DESC, id DESC);
CREATE INDEX readings_book ON readings(book_id);

-- 削除済みユーザーネームの墓標。列はこれだけ（ID・日時・理由を持たない）
CREATE TABLE retired_usernames (
  username TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;

-- 件数の上限（日次）
CREATE TABLE usage_counters (
  subject      TEXT NOT NULL,                             -- 'user:{id}' / 'ip:{日替わりHMAC}'
  metric       TEXT NOT NULL,                             -- 'signup' / 'reading_write' / 'book_search'
  window_start TEXT NOT NULL,                             -- YYYY-MM-DD（UTC）
  count        INTEGER NOT NULL,
  PRIMARY KEY (subject, metric, window_start)
) STRICT, WITHOUT ROWID;
```

補足:

- 期限切れの `sessions` / `usage_counters` は Cron（1日1回）で削除する。`consumed_challenges` は `expires_at < now - 1日` の行だけを削除する（時計のずれへの余裕）。
- 共有カタログの `books` 行はユーザー削除で消えない（個人情報を含まない）。
- マイグレーションは `apps/api/migrations/NNNN_name.sql`。前方互換のみ（quality.md 6.2）。
- 第2段階で X API を足す場合は、新しい表の追加と `sessions.auth_method` の CHECK の更新で済む（architecture.md 8.1）。

### 2.3 競合と原子性の書き方（review L-07）

D1 の `batch()` は SQL トランザクションで、1文でも失敗すれば全体が巻き戻る【確認済 N11】。対話的トランザクションは使わない。batch に入れる文は Drizzle のクエリビルダで書く（条件つき INSERT は `db.insert(t).select(sql\`SELECT ... WHERE ...\`)`。引数つきの `db.run(sql)` と、結合した SELECT は batch に入れない。verified-facts.md 21・33）。規則は次のとおり。

| 場面 | 書き方 |
|---|---|
| ユーザー登録 | 1つの batch: (1) `INSERT INTO users ... SELECT ... WHERE NOT EXISTS (SELECT 1 FROM retired_usernames WHERE username = ?)`（UNIQUE 制約で重複も弾く）(2) パスキー (3) 復旧コード8行 (4) セッション (5) `consumed_challenges`。(1) が0行だった場合は (2) の外部キー違反で batch 全体が失敗する（D1 は外部キー制約を既定で有効にしている【確認済 R / N17】）。この仕組みは間接的なので、M1 の統合テストで **「墓標にある名前」「使用中の名前」「同じ名前の同時登録」の3ケース**が、いずれもユーザー・パスキー・セッションを1行も残さずに失敗する（同時登録は片方だけ成功する）ことを必ず確かめる。review R2-L08 の単純化案（使用済みユーザーネームを1表で持つ）は採らない: 墓標の表に削除済みの名前だけがあるほうが、「残すのは削除済みユーザーネームの文字列だけ」というポリシーの説明と検査が直接的になるため |
| ログイン・再認証・パスキー追加 | 1つの batch に `consumed_challenges` への INSERT を必ず含める。主キー衝突 = チャレンジの再利用 → 全体失敗 |
| セッション数の上限 | ログインの batch に、そのユーザーの有効なセッションが20を超えないよう最も古いものを消す文を入れる: `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 19)`（新しい1件を足して最大20） |
| 手入力本の作成 | 上限つきの条件つき INSERT: `INSERT INTO books ... SELECT ... WHERE (SELECT count(*) FROM books WHERE created_by = ?) < 3000`（`books_created_by` インデックスで数える）。影響行数 0 は `409 book_limit_reached` |
| **最後のパスキーを削除させない** | 条件つきの単文: `DELETE FROM passkeys WHERE id = ? AND user_id = ? AND (SELECT count(*) FROM passkeys WHERE user_id = ?) > 1`。影響行数 0 なら `409 last_credential` または `404` |
| 復旧コードの使用 | `UPDATE recovery_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`。影響行数 1 のときだけセッションを発行 |
| 読書記録の作成 | 1つの batch: (1) 上限つき INSERT（`... SELECT ... WHERE (SELECT readings_total FROM users WHERE id = ?) < 3000` かつ本の参照条件 V9）(2) 件数の再計算（下記）。(1) の影響行数 0 は `409`/`422` として返す |
| 読書記録の更新・削除 | 1つの batch: (1) `WHERE id = ? AND user_id = ?` つきの UPDATE / DELETE (2) 件数の再計算 |
| **件数の再計算** | `UPDATE users SET public_reading_count = (SELECT count(*) FROM readings WHERE user_id = ? AND visibility = 'public' AND status = 'reading'), public_finished_count = (...), readings_total = (SELECT count(*) FROM readings WHERE user_id = ?) WHERE id = ?`。差分加算ではなく毎回数え直すので、競合や失敗があってもずれない。走査は本人の記録（最大3,000行）に限られ、認証済みの書き込み時にしか起きない |
| 日次カウンタ | `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1 ... RETURNING count`。上限を超えていたら `429` |
| アカウント削除 | 1つの batch、順序固定: 記録の削除 → 手入力本の削除 → ユーザー行の削除 → カウンタの削除 → `INSERT OR IGNORE INTO retired_usernames` |

---

## 3. ユーザーネームと表示名

### 3.1 ユーザーネーム

| 項目 | ルール |
|---|---|
| 文字種 | `^[a-z0-9][a-z0-9_]{2,19}$`（3〜20文字） |
| 正規化 | 小文字化して保存・比較。Unicode は受け付けない |
| 一意性 | `users.username` の UNIQUE と `retired_usernames` の両方で判定 |
| 変更 | **不可** |
| 削除後 | **無期限に再取得不可**（`retired_usernames`） |
| その他の拒否 | `_` のみ、数字のみ |

予約語（完全一致で拒否。`packages/shared` の定数、テストで固定）:

```
admin administrator root system support help info contact official staff
security abuse moderator owner noreply postmaster webmaster hostmaster
libx api auth login logout signin signout signup register account accounts
settings me user users u profile public private embed embeds widget oembed
assets static cdn img images css js fonts favicon robots sitemap manifest
healthz readyz status terms privacy legal about docs blog news feed rss atom
book books reading readings library shelf search explore new edit delete
null undefined true false anonymous everyone all none www mail ftp test
twitter x
```

オーナー自身が使うユーザーネームは予約語に入れない（予約語は誰も取れないため）。**サービスを告知する前に、オーナーが最初に登録して確保する。** オーナーが使わないが他人に取られたくない名前（別名義のハンドルなど）は、この一覧に追加する（architecture.md 12章の作業9）。

ユーザーネームの存在は重複チェックで誰でも確認できるので、秘匿情報として扱わない。ただし公開系の応答からは区別できないようにする（4章）。重複チェックの応答は `taken` と `retired` を区別せず、どちらも「使用できません」とする。

### 3.2 表示名（review L-03）

| 項目 | ルール |
|---|---|
| 長さ | 1〜50文字（書記素単位）。前後の空白は除去。加えて、生の長さ（UTF-16 単位）で 400 まで（認証フローの Cookie に入れるため。題名は 2,000 まで） |
| 正規化 | NFC |
| 拒否する文字 | Unicode 一般カテゴリ Cc（制御文字、改行を含む）と Cf（書式文字: Bidi 制御、ゼロ幅文字など）。行区切り（U+2028、U+2029）、孤立サロゲート、私用領域、非文字、既定で表示されない文字（Default_Ignorable_Code_Point: U+034F、U+3164 など）も拒否する。例外は位置を限って許可する: ZWJ（U+200D）は絵文字と絵文字の間だけ、絵文字の異体字セレクタ（U+FE0E/U+FE0F）は絵文字・キーキャップの直後だけ、漢字の異体字セレクタ（IVS）は漢字の直後だけ。1つの書記素に重ねられる結合文字は4つまで（Mn・Me。Mc を含めた総数は8つまで）。1つの書記素の長さは UTF-16 で 24 単位まで（ZWJ で絵文字を延々とつないだものは拒否する。実在の絵文字は最長でも 15 前後）。見える文字が1つも無いもの（点字の空白 U+2800 だけ、など）は空として拒否する |
| 拒否する語 | 見えない文字・結合文字・空白を取り除き、大文字小文字・全角半角を畳んだうえで `libx`、`運営`、`公式`、`official`、`admin`、`サポート` を含むもの（間に見えない文字や空白を挟んでも一致する） |

手入力する本のタイトル・著者にも、同じ文字の規則（NFC、Cc/Cf の拒否、長さ上限）を適用する。語の制限は適用しない。画面上、これらの文字列はリンクにしない。

---

## 4. 公開範囲の認可ルール

### 4.1 判定式

```
記録が第三者に見える     ⇔ users.profile_visibility = 'public' AND readings.visibility = 'public'
プロフィールが第三者に見える ⇔ users.profile_visibility = 'public'
```

- 新規ユーザーの `profile_visibility` は `private`。登録直後の画面で公開を選べる。
- 記録の `visibility` の既定は `public`（= プロフィールの設定に従う）。
- 公開される件数は `public_reading_count` / `public_finished_count`（公開記録のみ）。

### 4.2 不変条件（レビューとテストの対象）

| # | 不変条件 |
|---|---|
| V1 | 公開系ルート（`/api/v1/public/*`、`/embed/*`、`/users/*`）は `publicApp` に登録し、**セッション Cookie を読まない**。本人が見ても第三者と同じ内容になる |
| V2 | `publicApp` が使うデータアクセスは `publicQueries.ts` の `getPublicProfile(username)` と `listPublicReadings(username, ...)` の2関数だけ。どちらも SQL の WHERE 句に 4.1 の条件を直接書く（取得後に JS でフィルタしない）。`publicApp` から他のリポジトリ関数を import することを lint で禁止 |
| V3 | **非公開ユーザーと存在しないユーザーへの応答は同一。** ステータス、本文、および libx が付けるヘッダが一致する（JSON は `404` + 固定の本文、HTML は汎用メタの `404`）。同じコードパスを通す。公開系の 404 の本文には **`request_id` などリクエストごとに変わる値を入れない**。プラットフォームが付ける `cf-ray`・`date` などは比較対象外 |
| V4 | 公開系の応答は専用の zod スキーマ（`PublicUser`、`PublicReading`）で定義し、`.strict()` で出力を検証する。内部 ID、`visibility`、作成・更新時刻、非公開記録を含む件数を持たない（`next_cursor` の中身を含む。6章） |
| V5 | 公開系の応答は `Cache-Control: public, max-age=60` + `X-Robots-Tag: noindex`。**Worker 側ではキャッシュしない（Cache API を使わない）。** 非公開化・削除の直後の次のリクエストから、公開系は `404` を返す（古い内容が残りうるのは閲覧者のブラウザの最大60秒だけ。architecture.md 6章）。それ以外の API は `Cache-Control: no-store` |
| V6 | X 共有ボタンは `visibility = 'private'` の記録には出さない。プロフィールが非公開のときは文面に URL を入れない（8章） |
| V7 | CORS: `/api/v1/public/*` のみ `Access-Control-Allow-Origin: *`（`Allow-Credentials` は付けない）。他は CORS ヘッダを返さない |
| V8 | `/api/v1/me/*` のリソース（記録、パスキー、セッション）は、すべてのクエリに `user_id = 現在のユーザー` を含める。他人の ID は `404` |
| V9 | 記録に指定できる本は「**共有カタログの本（`created_by IS NULL`）か、自分が手入力した本（`created_by = 自分`）**」のみ。記録の INSERT 文の条件に書く。他人の手入力本の ID は `404`（存在を明かさない）（review L-08） |
| V10 | `/api/v1/me/export` には本人が入力した値と表示用の値だけを入れる。ハッシュ、公開鍵、credential ID、トークンは含めない |

テスト: 「プロフィール公開/非公開 × 記録 公開/非公開 × 閲覧者 匿名/他人/本人 × 経路 公開JSON/埋め込み/OGP」の全組み合わせを表駆動の統合テストにし、CI の必須チェックにする（quality.md 3.3 の SEC-01）。

---

## 5. エンドポイント一覧

認証の列: **不要** / **要** = 有効なセッション（`scope=full`）/ **要(再)** = さらに `authenticated_at` が10分以内 / **フロー** = 署名つきフロー Cookie が必要 / **復旧** = `scope=recovery` のセッションでも可。

GET/HEAD 以外はすべて `Origin` 一致と `Content-Type: application/json` を要求する（公開系に状態変更ルートは無い）。`/api/v1/auth/*`・`/api/v1/me/*`・`/api/v1/books/*` の GET/HEAD は、`Sec-Fetch-Site` ヘッダが付いていて `same-origin`・`none` 以外なら `403 origin_mismatch`（書誌の検索と ISBN 取得は GET でも日次の回数を記録するので、他サイトのページから利用者の枠を消費させないため。実装レビュー I-10）。リクエストボディは 16KB まで（超過は `413`）。

**フロー Cookie の扱い（review R2-01）:** `__Host-libx_flow; HttpOnly; Secure; SameSite=Strict; Path=/`。発行するのは各 `options` エンドポイント、読むのは `/auth/passkey/register/verify`、`/auth/passkey/login/verify`、`/auth/reauth/verify`、`/me/passkeys/verify` の4つだけ。ペイロードの `kind` がエンドポイントの種別と違う、署名が合わない、`exp` を過ぎている、`exp - now > 300秒` のいずれでも `401 authentication_failed`。verify の後は成否にかかわらず Cookie を消す。実装規則は architecture.md 7.2。

`/api/` で始まる未定義のパスは、JSON の `404 not_found` を返す（SPA の `index.html` を返さない）。

### 5.1 認証（`/api/v1/auth`）

| メソッド・パス | 認証 | リクエスト → レスポンス |
|---|---|---|
| `GET /config` | 不要 | → `{turnstile_site_key, terms_version}`。画面が登録を始めるのに要る公開の設定値（Turnstile のサイトキーは公開値。ビルド時に埋め込むと local と production で同じ成果物を使えないため、API で渡す）。D1 に触れない |
| `GET /username-available?username=` | 不要 | → `{available: boolean, reason?: "invalid"\|"reserved"\|"unavailable"}`。D1 は読み取りのみ |
| `POST /passkey/register/options` | 不要 | `{username, display_name, terms_version, turnstile_token}` → WebAuthn 作成オプション。Turnstile を検証（`success`・`hostname`・`action` を設定値と照合。通信失敗・タイムアウトは不合格。architecture.md 7.2）し、合格したときだけフロー Cookie（`register`）を発行。D1 に書かない。Turnstile 不合格は `422 validation_failed`（`fields: [{path: "turnstile_token", code: "turnstile_failed"}]`）、規約の版が違えば `422`（`terms_version: outdated`） |
| `POST /passkey/register/verify` | フロー | `{response}`（認証器の応答）→ `201 {user, recovery_codes: string[8]}`。`user` は `{username, display_name, profile_visibility, session_scope}`（以下の `{user}` も同じ）。使用中・削除済みの名前は `409 username_unavailable`。ユーザー作成 + セッション発行。復旧コードはこの応答でのみ返す。IP 別の登録数（5件/日）を超えていたら `429` |
| `POST /passkey/login/options` | 不要 | `{}` → WebAuthn 要求オプション（`allowCredentials` 空）。フロー Cookie（`login`）を発行。**D1 に触れない** |
| `POST /passkey/login/verify` | フロー | `{response}`（認証器の応答）→ `200 {user}`。セッション発行 |
| `POST /reauth/options` | 要 | `{}` → WebAuthn 要求オプション。`userVerification: "required"`。`allowCredentials` に**現在のユーザーのパスキーだけ**を入れる。フロー Cookie（`reauth`、ユーザー ID とセッション ID 入り） |
| `POST /reauth/verify` | 要 + フロー | `{response}`（認証器の応答）→ `204`。credential が現在のユーザーのものであることと、User Verification が行われたことを確かめ、**現在のセッションの `authenticated_at` を更新する**。新しいセッションは発行しない。別人のパスキーは `401` |
| `POST /recovery` | 不要 | `{recovery_code}` → `200 {user}`。`scope=recovery` のセッションを発行（**有効期間は発行から15分固定、スライドしない**。review R2-03）。失敗時は理由によらず `401 authentication_failed`。IP 単位で制限 |
| `POST /logout` | 要 または 復旧 | → `204` |

再認証の規則（review M-04）:

- 再認証できるのは `scope=full` のセッションだけ。`scope=recovery` のセッションは `/reauth/*` を呼べない（`403 recovery_scope`）。
- ログイン直後・パスキー追加による昇格直後は `authenticated_at` が新しいので、10分以内なら再認証なしで「要(再)」の操作ができる。
- 第2段階で X ログインを足す場合、パスキーを持つアカウントの再認証はパスキーでのみ受け付ける（review M-03）。

### 5.2 自分のアカウント（`/api/v1/me`）

| メソッド・パス | 認証 | 概要 |
|---|---|---|
| `GET /me` | 要 または 復旧 | → `{username, display_name, profile_visibility, session_scope, passkey_count, recovery_codes_remaining, counts: {reading, finished, total}}` |
| `PATCH /me` | 要 | `{display_name?, profile_visibility?}` |
| `DELETE /me` | 要(再) | `{confirm_username}` → `204`（architecture.md 7.5）。不一致は `422`（`confirm_username: mismatch`）。前後の空白と大文字小文字は無視して比べる |
| `GET /me/export` | 要 | → 自分のデータの JSON（V10）: `{exported_at, user, passkeys[], readings[], manual_books[]}`（`exportResponseSchema`） |
| `GET /me/passkeys` | 要 または 復旧 | → `{items: [{id, label, created_at, last_used_at, backed_up}]}` |
| `POST /me/passkeys/options` | 要(再) または 復旧 | `{}` → 作成オプション（`excludeCredentials` に既存分）。フロー Cookie（`add`）。**通常セッションでは再認証（10分以内）が必要**（`403 reauth_required`）。ログインしたままのブラウザを使える第三者が、自分のパスキーを足して持続的に乗っ取るのを防ぐため（実装レビュー I-04）。復旧セッションは、再認証の手段を持たない人の復旧の経路なので、そのまま呼べる（発行から15分で切れる） |
| `POST /me/passkeys/verify` | (要(再) または 復旧) + フロー | `{label, response}` → `201 {passkey}`。11個目は `409 passkey_limit_reached`。復旧セッションの場合は通常セッションを発行し直す。1ユーザー最大10個 |
| `PATCH /me/passkeys/{id}` | 要 | `{label}` |
| `DELETE /me/passkeys/{id}` | 要(再) | 最後の1つなら `409 last_credential` |
| `POST /me/recovery-codes` | 要(再) | 既存を無効化して再発行 → `{recovery_codes: string[8]}` |
| `GET /me/sessions` | 要 | → `{items: [{id, current, auth_method, user_agent_summary, created_at, last_seen_at}]}` |
| `DELETE /me/sessions/{id}` | 要 | 個別失効 |
| `DELETE /me/sessions` | 要 | 現在のセッション以外をすべて失効 |

復旧セッション（`scope=recovery`）で呼べるのは上で「復旧」と書いた5つだけ: `GET /me`、`GET /me/passkeys`、`POST /me/passkeys/options`、`POST /me/passkeys/verify`、`POST /auth/logout`。他は `403 recovery_scope`。発行から15分を過ぎた復旧セッションは `401 unauthenticated`。

パスキーのラベル（`label`）には表示名と同じ文字の規則を適用する: NFC、Cc/Cf の拒否、1〜50文字（語の制限は適用しない）（review R2-L07）。

### 5.3 本（`/api/v1/books`）

| メソッド・パス | 認証 | 概要 |
|---|---|---|
| `GET /books/search?q=&page=` | 要 | タイトル・著者検索（NDL サーチ）。→ `{items: BookCandidate[], next_page?}`。候補は D1 に保存しない |
| `GET /books/lookup?isbn=` | 要 | ISBN-10/13 を ISBN-13 に正規化。`books` にあれば返す。無ければ openBD → NDL の順に取得して保存 → `Book` / `404` |
| `POST /books` | 要 | 手入力 `{title, authors}` → `201 Book`（`source=manual`、作成者のみ利用可）。1ユーザーの手入力本は最大3,000件（記録に使われていない本も数える。2.3 の条件つき INSERT）。超過は `409 book_limit_reached` |

- `BookCandidate`: `{isbn13?, title, authors, publisher, published_on, cover_url?}`
- `Book`: `{id, isbn13?, title, authors, publisher, published_on, cover_url?, source}`（`cover_url` は、応答の直前にも許可ホストで検証する。公開系と同じ関数）
- 外部 API の呼び出し規則（review R2-L06）: すべての外部 `fetch` に `AbortSignal.timeout(5000)` を付ける。応答は 1MB で読み取りを打ち切る。NDL サーチの応答は XML で、Workers には `DOMParser` が無いので XML パーサの依存を1つ追加する（追加時に PR へ用途とライセンスを書く）。**パーサは実体参照の展開を無効にして使う**（`fast-xml-parser` なら `processEntities: false`）。
- **ISBN のある候補**を選んだ場合: クライアントは `lookup?isbn=` を呼んで `Book` を得る。
- **ISBN の無い候補**（古い本など）を選んだ場合: クライアントは候補のタイトル・著者を `POST /books` に渡し、手入力本として登録する（review L-09）。画面上は1操作。

### 5.4 読書記録（`/api/v1/me/readings`）

| メソッド・パス | 認証 | 概要 |
|---|---|---|
| `GET /me/readings?status=&cursor=&limit=` | 要 | 自分の記録（非公開含む）→ `{items: Reading[], next_cursor}` |
| `POST /me/readings` | 要 | `{book_id, status, started_on?, finished_on?, visibility?}` → `201 Reading`。`status=reading` なら `started_on` 必須（省略時は今日）。`status=finished` なら `finished_on` 必須、`started_on` は任意（review L-10）。同じ本が既に `reading` なら `409 already_reading`。合計3,000件に達していれば `409 reading_limit_reached` |
| `GET /me/readings/{id}` | 要 | 他人の ID は `404` |
| `PATCH /me/readings/{id}` | 要 | `{status?, started_on?, finished_on?, visibility?}` → `Reading`。`reading → finished` が読了登録（`finished_on` 省略時は今日）。`started_on` / `finished_on` の `null` は「値を消す」（読書中の開始日と、読了の読了日は消せない）。`reading` に戻すと読了日は消える。日付の矛盾は `422` |
| `DELETE /me/readings/{id}` | 要 | → `204` |

`Reading`: `{id, book: Book, status, visibility, started_on?, finished_on?, created_at, updated_at}`

X 共有の情報はサーバーが返さない。クライアントは `Reading` と `GET /me` の `profile_visibility` から共有ボタンの有無と文面を決める（8章）。

### 5.5 公開（Cookie を読まない）

| メソッド・パス | 概要 |
|---|---|
| `GET /api/v1/public/users/{username}` | → `PublicUser`。非公開・不存在は `404` |
| `GET /api/v1/public/users/{username}/readings?status=reading\|finished&cursor=&limit=` | → `{items: PublicReading[], next_cursor}`。`sort_key` の新しい順。**`status` を省略すると `finished`**（一覧は必ず状態を1つに絞る。インデックスの順に `limit` 件だけ読むため） |
| `GET /users/{username}` | SPA の HTML（OGP メタ入り、noindex）。非公開・不存在は汎用メタ + `404`。末尾スラッシュつき（`/users/{username}/`、`/embed/users/{username}/`）はスラッシュなしへ `308`。大文字違いのパス（`/Users/...`、`/Embed/...`、`/embed/Users/...`）と余分な末尾スラッシュ（`/users/{username}//`）も正しい表記へ `308`。パーセントエンコードで書いた揺れ（`/%55sers/...`）と、この形でないパスは `404` |
| `GET /embed/users/{username}?view=shelf\|reading&limit=&theme=light\|dark` | 埋め込み用 HTML（JavaScript なし）。`limit` は最大30。非公開・不存在は固定の「表示できません」HTML + `404` |
| `GET /healthz` | → `200 {"status":"ok"}`（D1 に触れない） |
| `GET /readyz` | → `200 {"status":"ok"}` / `503 {"status":"unavailable"}`。D1 に `SELECT 1` を実行（デプロイ後のスモークテスト用。review L-15） |

- `PublicUser`: `{username, display_name, counts: {reading, finished}}`
- `PublicReading`: `{book: {title, authors, publisher, isbn13?, cover_url?}, status, started_on?, finished_on?}`

公開 JSON API は外部サイトが使うので、`/api/v1` の間はフィールドの削除・意味の変更をしない（追加は可）。

### 5.6 エラー形式

```json
{ "error": { "code": "validation_failed", "message": "入力内容に誤りがあります",
             "fields": [{ "path": "username", "code": "reserved" }] } }
```

| status | code |
|---|---|
| 400 | `bad_request`, `invalid_cursor` |
| 401 | `unauthenticated`, `authentication_failed` |
| 403 | `reauth_required`, `origin_mismatch`, `recovery_scope` |
| 404 | `not_found`（他人のリソース・非公開・不存在をすべてこれに寄せる） |
| 409 | `username_unavailable`, `already_reading`, `last_credential`, `reading_limit_reached`, `book_limit_reached`, `passkey_limit_reached` |
| 413 | `payload_too_large`（16KB 超） |
| 415 | `unsupported_media_type` |
| 422 | `validation_failed` |
| 429 | `rate_limited`（`Retry-After` つき） |
| 502 | `upstream_unavailable`（書誌 API の障害） |
| 500 | `internal`（詳細は返さない） |

- 認証の失敗（パスキー検証失敗、チャレンジ再利用、フロー Cookie の不一致・期限切れ、復旧コード不一致）は理由を区別せず `401 authentication_failed`。
- パスの `{id}` の形式が違う場合は `404 not_found`（存在しない ID と区別しない）。JSON として読めない本文は `400 bad_request`。
- 日付（`started_on` など）を省略したときの「今日」は UTC の日付。画面は利用者の地域の日付を明示して送る。受け付ける範囲は `1900-01-01` から UTC の明日まで（範囲外は `422`、`out_of_range`）。
- リクエストの追跡には応答ヘッダの `cf-ray` を使う。**エラー本文には `request_id` を入れない**（V3 と矛盾させないため、公開系・認証系を問わず統一。review L-04）。
- Hono RPC でクライアントが型を得られるよう、エラーも `c.json(body, status)` で返す。

---

## 6. ページネーション

- クエリ: `limit`（既定20、最大100。埋め込みは最大30）、`cursor`（不透明な文字列）。
- カーソルの中身（本人用の `/me/readings`）: `sort_key` と `id` を base64url したもの。SQL は `WHERE (sort_key, id) < (?, ?) ORDER BY sort_key DESC, id DESC LIMIT ?`（2.2 のインデックスに一致）。
- **公開 API のカーソルには内部 ID を入れない**（V4。記録の ID は UUIDv7 で、作成時刻を含むため）。中身は `sort_key`（公開している日付）と「その日付の記録のうち返し済みの件数」で、SQL は `WHERE sort_key <= ? ORDER BY sort_key DESC, id DESC LIMIT ? OFFSET ?`。
- レスポンス: `{items, next_cursor}`。続きが無ければ `next_cursor` は null。総件数は返さない。
- カーソルは改ざん検知をしない。認可は毎回 WHERE 句で行うので、書き換えても見える範囲は変わらない。形式が不正なら `400 invalid_cursor`。
- 書誌検索だけは NDL のページ番号に合わせて `page` を使う。

---

## 7. レート制限と上限

Workers Paid を前提にする。匿名リクエストは D1 に書き込まない（2.2、architecture.md 4章）ので、レート制限の役割は「D1 の読み取りと外部 API の保護」「総当たりの抑止」。

| 層 | 手段 | 性質 |
|---|---|---|
| 1. エッジ | Cloudflare WAF のレート制限ルール（`/api/v1/auth/*` を IP 単位で粗く制限） | 利用できるルール数はプランによる【未確認】。M8 で設定時に確認 |
| 2. Worker | Rate Limiting binding。`period` は10秒か60秒、拠点ごとの近似【確認済 S26】 | 短期の制限。厳密ではない |
| 3. アプリ | D1 の `usage_counters`（日次）と `users.readings_total` | 件数の上限。厳密 |

レート制限のキーにする IP は `CF-Connecting-IP`（`X-Forwarded-For` は使わない）。**IPv6 は先頭 64 ビット（/64）に丸めてからキーにする**（/64 の中でアドレスを替えて回避できないように。登録数の日次カウンタも同じ）。

| 対象 | キー | 上限（初期値） | 層 |
|---|---|---|---|
| 登録（options / verify） | IP | 10回/分 | 2 |
| 登録の成立 | IP（日替わり HMAC） | 5件/日。Turnstile 必須 | 3 |
| ログイン（options / verify）、再認証 | IP | 20回/分 | 2 |
| 復旧コードの試行 | **IP のみ** | 10回/分（review L-01。ユーザーネーム単位の制限は置かない） | 2 |
| ユーザーネーム重複チェック | IP | 30回/分 | 2 |
| 書誌検索・ISBN 取得 | ユーザー | 30回/分、300回/日 | 2, 3 |
| 読書記録・手入力本の作成・更新・削除 | ユーザー | 20回/分、**300回/日** | 2, 3 |
| アカウントの書き込み（表示名・公開設定の変更、パスキーの追加・名前変更・削除、復旧コードの再発行、セッションの失効） | ユーザー | 20回/分（上と同じ枠） | 2 |
| 読書記録の合計 | ユーザー | **3,000件** | 3 |
| 手入力本の合計 | ユーザー | 3,000件 | 3 |
| 有効なセッション | ユーザー | 20（超えたら最も古いものを失効） | 3 |
| パスキーの数 | ユーザー | 10個 | 3 |
| 公開 JSON・埋め込み・`/users/*` | IP | 120回/分 | 2 |

- 超過時は `429` + `Retry-After`。
- 日次カウンタへの書き込みは、認証済みの操作か、Turnstile と認証器の署名を通過した登録の成立時にしか起きない。
- 公開系はサーバー側でキャッシュしない（review R2-02）。1回の表示で読む行数はインデックスにより `limit` 件程度で、IP 単位の制限と合わせて読み取り量を抑える。

---

## 8. X への投稿（Web Intent）

サーバー API は無い。`packages/shared` の純粋関数がクライアントで動く。

```ts
buildShareIntent(input: {
  kind: "started" | "finished";
  bookTitle: string;
  username: string;
  profileVisibility: "public" | "private";
  readingVisibility: "public" | "private";
}): { text: string; url?: string; intentUrl: string } | null
```

| 条件 | 戻り値 |
|---|---|
| `readingVisibility = 'private'` | `null`（ボタンを出さない） |
| 記録が公開・プロフィールが公開 | `text` =「『タイトル』を読み始めました #libx」（読了は「読み終わりました」）、`url` = `https://libx.ngstk.jp/users/{username}` |
| 記録が公開・プロフィールが非公開 | 同じ `text`、`url` なし |

- `intentUrl` は `https://x.com/intent/tweet?text=...&url=...`。値は `URLSearchParams` でエンコードする。
- タイトルが長い場合は、URL を含めた全体が X の文字数上限に収まるよう末尾を省略する。
- ボタンは `<a target="_blank" rel="noopener noreferrer">`。読書開始・読了を登録した直後の画面と、本棚の各記録の詳細に出す。
- libx は投稿の成否を知らず、記録もしない。

---

## 9. 型共有（Hono RPC）

- サーバーは機能ごとのルーター（`authRoutes`、`meRoutes`、`booksRoutes`、`readingsRoutes`、`publicRoutes`）をメソッドチェーンで定義し、まとめた `AppType` を型として export する。
- クライアント（`apps/web`）は `import type { AppType } from "@libx/api"` と `hc<AppType>("/")` だけを使う。手書きの API 型と素の `fetch` は使わない。
- リクエストの zod スキーマ、応答の zod スキーマ（公開系）、ユーザーネーム・表示名の規則、エラーコードの列挙は `packages/shared` に置き、サーバーとクライアントの両方が import する。
- 公開 JSON API（外部向け）は本書 5.5 が仕様。応答のキー集合をゴールデンテストで固定し、意図しない変更を CI で検出する。
- HTML を返すルート（`/users/*`、`/embed/*`）は RPC の対象外で、パスとパラメータは本書で管理する。
- `/api/v1` の破壊的変更が必要になったら `/api/v2` を新設する。
