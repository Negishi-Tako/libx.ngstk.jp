# 実装中に確かめた事実

各マイルストーンの「最初に確かめること」（implementation-plan.md）と、実装中に実測でわかったことの記録。1項目1行。設計書の【未確認】【推測】を確定させたもの、設計書の記述と食い違ったものを含む。

出典の欄: 「実測」は、このリポジトリのテストまたは手元での実行結果。括弧内は、それを固定しているテストまたは確認方法。

## M0（基盤）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 1 | 2026-11-30 | 固定したバージョン: hono 4.13.23、zod 4.6.7、@hono/zod-validator 0.9.1、drizzle-orm 0.45.4、drizzle-kit 0.31.11、vitest 5.1.2、@cloudflare/vitest-plugin 1.10.1、wrangler 4.169.1、typescript 7.0.2、@biomejs/biome 2.6.9、vite 8.4.0、react 19.3.1、@playwright/test 1.65.1、Node 26.13.0。この組み合わせで lint・型チェック・単体テスト・workerd 内の統合テスト・ビルド・E2E が動く | 実測（npm の `latest` を確認して固定。`npm run check` ほか） |
| 2 | 2026-11-30 | `npm ci --ignore-scripts` で動かすために許可が必要なパッケージは**無い**。インストール時スクリプトを持つのは esbuild、workerd、lefthook、fsevents の4つで、いずれもスクリプトを実行しなくても動く（バイナリは optionalDependencies の別パッケージから入る）。Git フックの登録だけはルートの `prepare`（`lefthook install`）で行う | 実測（スクリプト未実行の状態で全検証コマンドが成功） |
| 3 | 2026-11-30 | npm 11.20 は、依存のインストール時スクリプトを既定で実行しない。許可・拒否は `package.json` の `allowScripts` に記録する。本リポジトリは4つすべてを拒否（`false`）にしている | 実測（`npm install-scripts ls`、`npm help install-scripts`） |
| 4 | 2026-11-30 | `hono/secure-headers` は、パスごとの CSP（`frame-ancestors`・`sandbox` を含む）、`X-Frame-Options` の有無、HSTS・Referrer-Policy・COOP・CORP の値の上書きを表現できる。既定で付く他のヘッダ（`X-XSS-Protection` など）は個別に `false` で止められる。**`Permissions-Policy` の `publickey-credentials-create` は型に無く表現できない**ので、Permissions-Policy は自前で付けている（X-Robots-Tag、Cache-Control も自前）。出力が `security-headers.ts` の文字列と一致することは SEC-13 のテストで確認 | 実測（hono 4.13.23 の型定義と実装、`apps/api/test/security-headers.test.ts`） |
| 5 | 2026-11-30 | `_headers` の `/assets/*` の規則は、wrangler dev（workerd）で実在するアセットの応答に付く | 実測（`e2e/tests/static-headers.spec.ts`） |
| 6 | 2026-11-30 | `not_found_handling: "single-page-application"` のとき、**存在しない `/assets/*` のパスは Worker を通らず、Static Assets が `index.html` を 200 で直接返す。** 付くのは `_headers` の `/assets/*` のヘッダだけで、アプリ用のヘッダ（`frame-ancestors 'none'`、`X-Frame-Options`、HSTS）は付かない。**対処: `not_found_handling` を `"none"` にし、SPA フォールバックを `pageHandler` が行う形にした**（オーナー側の判断）。この設定では、存在しない `/assets/*` は Static Assets が本文の無い 404 を返し（Worker は呼ばれない。`_headers` のヘッダは付く）、HTML は返らない。`/index.html` は `/` への 307 になるので、フォールバックでは `/` を取得する | 実測（`e2e/tests/static-headers.spec.ts` の「存在しない /assets/*」と「HTML を返す応答には…」。本番の Cloudflare での挙動は未確認） |
| 7 | 2026-11-30 | Vitest 連携（`@cloudflare/vitest-plugin`）のテスト内では、`ASSETS` バインディングは存在するが、どのパスにも空の 404 を返す（静的アセットは公開されない）。pageHandler の検査は ASSETS を差し替えて行い、本物のアセットに対する検査は Playwright に置いた | 実測（`apps/api/test/pages.test.ts`、`e2e/`） |
| 8 | 2026-11-30 | Vitest 連携の D1 は、テストファイルごとに分離される。同じファイルの中では、テスト間でデータが残る（`beforeEach` で全表を空にしている） | 実測（`apps/api/test/helpers/db.ts` の `clearDatabase`） |
| 9 | 2026-11-30 | workerd は、エントリモジュールの named export をエントリポイントとして解釈し、関数・ハンドラ以外の値（文字列の定数など）があると起動に失敗する（`Incorrect type for map entry`）。Vitest 連携では失敗せず、`wrangler dev` で初めて失敗する。そのため `src/index.ts` の export は default だけにし、目印 `__LIBX_SERVER_ONLY__` は `src/lib/server-only.ts`（index.ts と app.ts が import）に、スタブの差し替えは `src/external/resolve.ts` に置いた | 実測（`npm run e2e` の起動エラー） |
| 10 | 2026-11-30 | wrangler の `define`（`__LIBX_STUBS__: "false"`）で、スタブのモジュール（`external/stubs/**`）は production のバンドルから除去される。minify していないので `if (false) { ... }` の枝そのものは残るが、スタブの実装は含まれない。`--env local` でビルドすると `verify:build` が失敗することも確認 | 実測（`scripts/verify-build.ts`、ソースマップの `sources`） |
| 11 | 2026-11-30 | zod 4 は、検証を速くするために `new Function` を試す。ブラウザでは CSP 違反（`script-src` の eval）として記録される。`z.config({ jitless: true })` で試行しなくなる（`packages/shared/src/zod-config.ts`） | 実測（`e2e/tests/top-page.spec.ts` が CSP 違反 0 件を確認） |
| 12 | 2026-11-30 | wrangler は、複数の環境を定義した設定で `--env` を省略すると警告を出す。トップレベル（production）を対象にするには `--env=""` を付ける。`vars`・`define`・`d1_databases` は環境に継承されない（`env.local` に全部書く） | 実測（wrangler 4.169.1 の警告） |
| 13 | 2026-11-30 | TypeScript 7 の `tsc -b` は、直前のビルドと同じ秒のうちにファイルが変わると、変更を検出しないことがあった。`npm run check` は `tsc -b --force` にしている | 実測（1回再現。原因は未特定） |
| 14 | 2026-11-30 | Turnstile の公式テスト用キー: サイトキー `1x00000000000000000000AA`（常に合格、表示あり）、シークレット `1x0000000000000000000000000000000AA`（常に合格）。テスト用シークレットでの siteverify は `hostname: "example.com"` を返し、`action` と `cdata` を含まない | https://developers.cloudflare.com/turnstile/troubleshooting/testing/ |
| 15 | 2026-11-30 | openBD の書影 URL のホストは `cover.openbd.jp`（例: `https://cover.openbd.jp/9784780802047.jpg`）。書影が無い本は `cover` が空文字 | 実測（`https://api.openbd.jp/v1/get?isbn=...` の応答。1件のみ確認。M3 で再確認すること） |
| 16 | 2026-11-30 | ロックファイル2つ（`package-lock.json`、`deploy/package-lock.json`）の全 382 パッケージについて、`integrity` と tarball の URL が公式レジストリ（registry.npmjs.org）のメタデータと一致する | 実測（各パッケージの `https://registry.npmjs.org/<name>/<version>` と照合） |
| 17 | 2026-11-30 | `npm audit`: 本番依存（`--omit=dev`）は 0 件。開発依存に moderate が4件（drizzle-kit → @esbuild-kit → esbuild 0.18 の開発サーバーの問題 GHSA-67mh-4wv8-2f99）。drizzle-kit は SQL の生成にしか使わず、開発サーバーを起動しない | 実測（`npm audit`） |

## M1（契約と DB）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 18 | 2026-11-30 | `drizzle-kit generate`（0.31.11）の出力に、**CHECK 制約と部分インデックス（`WHERE` つき）は含まれる**。**`STRICT` と `WITHOUT ROWID` は含まれない**ので、`migrations/0000_init.sql` に手で追記した（冒頭のコメントに記載）。降順のインデックス列（`sort_key DESC`）は `sql` タグで書けば出力される | 実測（`apps/api/migrations/0000_init.sql`、`apps/api/test/schema.test.ts`） |
| 19 | 2026-11-30 | D1（ローカル）は、STRICT の型検査、CHECK 制約、部分一意インデックス、外部キー（既定で有効、CASCADE・RESTRICT）、`ON CONFLICT ... DO UPDATE ... RETURNING` を期待どおりに処理する | 実測（`apps/api/test/schema.test.ts`） |
| 20 | 2026-11-30 | Drizzle の `db.batch()` に、条件つき INSERT（`db.insert(t).select(sql\`SELECT ... WHERE NOT EXISTS (...)\`)`）と、`sql` タグを `where` / `set` に埋め込んだ文を入れられ、各文の影響行数を `result.meta.changes` で取得できる。batch は1文でも失敗すると全体が巻き戻る | 実測（`apps/api/test/registration-constraints.test.ts`） |
| 21 | 2026-11-30 | **`db.run(sql\`...\`)` に引数（`${値}`）がある場合、`db.batch()` に入れると `TypeError` で失敗する**（drizzle-orm 0.45.4 の D1 ドライバ。引数の無い生 SQL は入れられる）。architecture.md 3.1 の「クエリビルダと生 SQL の両方を入れられる【確認済 N6】」は、この版では引数つきの生 SQL には当てはまらない。batch に入れる文はクエリビルダで書き、条件や式に `sql` タグを埋め込む。`db.insert(t).select(sql)` は表の全列を定義順に並べた INSERT になるので、SELECT も全列を書く | 実測（同上。「引数つきの db.run(sql) を batch に入れると失敗する」のテスト） |
| 22 | 2026-11-30 | ユーザー登録の batch は、墓標にある名前（users が 0 行 → パスキーの外部キー違反）、使用中の名前（UNIQUE 違反）、同じ名前の同時登録（5件同時で1件だけ成功）のいずれでも、ユーザー・パスキー・復旧コード・セッション・使用済みチャレンジを1行も残さない。Drizzle は D1 のエラーを `cause` に入れて包むので、制約の種類はメッセージを `cause` までたどって判定する | 実測（SEC-11。`apps/api/src/repo/registration.ts`） |
| 23 | 2026-11-30 | `(user_id, visibility, status, sort_key DESC, id DESC)` のインデックスで、公開系の一覧（`ORDER BY sort_key DESC, id DESC LIMIT n`）は一時 B-tree なしで引ける。200件中 10件を取るクエリの `meta.rows_read` は 20 以下 | 実測（`apps/api/test/schema.test.ts`。`meta.rows_read` はローカルの D1 で取得できる） |
| 24 | 2026-11-30 | Biome の `noRestrictedImports` には「型だけの import を許す」設定が無い。`apps/web` から `@libx/api` への値の import は、(1) `@libx/api` の `exports` を `types` 条件だけにする（値として解決できない）、(2) `scripts/check-forbidden.ts` の検査、(3) `useImportType` の `separatedType`、の3つで防いでいる | 実測（Biome 2.6.9 の設定スキーマ） |
| 25 | 2026-11-30 | Hono RPC は、ハンドラの戻り値の型を `TypedResponse` で注釈すれば、未実装（501）のスタブでも「実装後の応答の型」をクライアントに見せられる（`apps/api/src/lib/stub.ts` の `notImplemented<T, S>()`） | 実測（`apps/web/src/App.tsx` の型チェック） |

## M2（認証）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 26 | 2026-11-30 | `@simplewebauthn/server` 14.1.0 の登録・認証（オプションの生成と検証）は **workerd 内で動く**。`nodejs_compat` などの互換フラグは不要で、wrangler のバンドルにも通る（バンドルは約 2MB、gzip 約 380KB） | 実測（`apps/api/test/webauthn-runtime.test.ts`、`npm run build`、E2E のブラウザからの登録・ログイン） |
| 27 | 2026-11-30 | Rate Limiting binding は `wrangler.jsonc` の `ratelimits`（`name`、`namespace_id`、`simple: {limit, period}`。`period` は 10 か 60）で設定し、`env.X.limit({ key })` が `{ success }` を返す。ローカル（wrangler dev、Vitest 連携）でも上限どおりに動く。環境（`env.local`）には継承されないので両方に書く。窓は時計に合わせて切り替わるので、テストは「上限の2倍 + 2回のうちに 429 になる」で確かめている | 実測（wrangler 4.169.1 の設定スキーマ、SEC-17 のテスト）。本番での利用条件（プラン・課金）は未確認 |
| 28 | 2026-11-30 | workerd の `fetch` は `redirect: "error"` を受け付けない（例外になる）。外向きの通信は `redirect: "manual"` にし、3xx を失敗として扱っている | 実測（`apps/api/src/lib/fetch-limited.ts`、`apps/api/test/turnstile.test.ts`） |
| 29 | 2026-11-30 | Hono の `c.json()` は本文の型を「JSON にした後の形」に変換するので、ライブラリの型（WebAuthn のオプション）をそのまま返すと、クライアント（`hc`）から見た型が元の型と一致しなくなる。成功の応答は `jsonOf<T, S>()`（`apps/api/src/lib/http-error.ts`）で、共有スキーマの型のまま返している | 実測（`apps/web/src/api/contract.typecheck.ts`） |

## M3（書誌）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 30 | 2026-11-30 | openBD `GET /v1/get?isbn=` の応答は `[{ onix, hanmoto, summary }]` または `[null]`。`summary` は `isbn`・`title`・`publisher`・`pubdate`（`20140408` の形）・`cover`・`author`（`山田玲子／著 水野菜生／英訳` の形）を持つ | 実測（2件） |
| 32 | 2026-11-30 | `fast-xml-parser` 5.12.1（MIT）は `processEntities: false` で実体参照を展開しない。加えて、DOCTYPE・ENTITY を含む文書はパースの前に拒否している。定義済みの5つの実体と数値文字参照だけを、パース後に自前で戻す | 実測（`apps/api/src/services/books-parse.test.ts`） |

## M5（公開）・M7（アカウント管理）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 31 | 2026-11-30 | HTMLRewriter の `setAttribute` がエスケープするのは **`"`（→ `&quot;`）だけ**で、`<` `>` `&` はそのまま出力される。`setInnerContent(text)`（既定）は `<` `>` `&` をエスケープする。二重引用符で囲まれた属性の中なので属性からは抜け出さないが、`&` `<` `>` だけを先にエスケープしてから渡すことにした（`"` を先にエスケープすると `&amp;quot;` にはならず、`&` を自前でエスケープした結果と合わせて正しく1回だけエスケープされる）。HTMLRewriter は要素を新しく作れないので、書き換える meta は `index.html` に置く | 実測（`apps/api/test/public.test.ts` の SEC-12。workerd のローカル実行） |
| 33 | 2026-11-30 | Drizzle の `db.batch()` に**結合した SELECT** を入れると、2つの表に同じ名前の列（`id`、`created_at` など）がある場合に値がずれる（batch の結果が列名をキーにした行で返るため）。batch の外では正しく読める。結合した読み取りは batch に入れない | 実測（エクスポートの実装中に発生。`apps/api/src/repo/account.ts`） |
| 34 | 2026-11-30 | 公開系の一覧（`users` → `readings` → `books` の結合、`status` を1つに絞る）は、1,500件の公開記録があっても、21件を取るクエリの `meta.rows_read` が 100 未満。プロフィールの取得は 5 未満 | 実測（`apps/api/test/public.test.ts`） |
| 35 | 2026-11-30 | ソースコードに制御文字・書式文字（Bidi 制御、ゼロ幅文字）が生の文字で入ると、正規表現リテラルの中の行区切りで構文エラーになることがある。`npm run check` で、生の制御文字・書式文字を禁止している（エスケープで書く） | 実測（`scripts/check-forbidden.ts` の `no-raw-control-characters`） |

## M8（CD・規約）

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 36 | 2026-11-30 | `wrangler d1 migrations apply` は、**ローカルでは**1ファイルを原子的に適用する: 2つ目以降の文が失敗すると、同じファイルの先行する文（CREATE TABLE、INSERT）も巻き戻り、`d1_migrations` に記録されない。本番（`--remote`）で同じかは未確認 | 実測（わざと失敗するマイグレーションをローカルの D1 に適用） |
| 37 | 2026-11-30 | ビルド済みのバンドルは `wrangler deploy dist/index.js --no-bundle --env=""` でそのまま送れる（`--dry-run --outdir` の出力が、ビルド時の `dist/index.js` と1バイトも違わない）。`deploy/` に入れた wrangler だけで実行でき、プロジェクトの依存は要らない。`d1 migrations apply <名前> --local` は、`database_id` がプレースホルダのままでも動く | 実測（`.github/workflows/ci.yml` の `deploy-check` ジョブと同じ手順を手元で実行） |
| 38 | 2026-11-30 | Static Assets は、`terms.html` を `/terms` で配信する（`html_handling` の既定）。Worker の pageHandler を通るので、アプリ用のセキュリティヘッダが付く | 実測（`e2e/tests/legal.spec.ts`） |
| 39 | 2026-11-30 | 国立国会図書館サーチ（`https://ndlsearch.ndl.go.jp/api/opensearch`）は、引数 `title` / `any` / `isbn`、`mediatype=books`、`cnt`、`idx` を受け付け、RSS 2.0（`rss > channel > item`）を返す。`openSearch:totalResults` が総件数、`item` に `dc:title`、`dc:creator`（複数。`夏目, 漱石` や `夏目, 漱石, 1867-1916` の形）、`dc:publisher`、`dcterms:issued`（`2003.6` の形）、`dc:identifier xsi:type="dcndl:ISBN"`（`9784101010014`、`4101010013`、`4-10-101001-3` の表記が混在）がある。実装（`services/ndl-parse.ts`、`external/ndl.ts`）の想定どおり。短い間隔で続けて呼ぶと 429（同時アクセス数の上限）が返る | 実測（3回のリクエスト。応答を `apps/api/src/services/fixtures/` に保存し、単体テストで固定） |

## 実装レビュー（docs/review/）への対応で確かめたこと

| # | 確認日 | 事実 | 出典 |
|---|---|---|---|
| 40 | 2026-12-01 | esbuild は、使われない定数とコメントをバンドル時に消す。スタブの目印を `export const` とコメントにだけ書いていたときは、スタブ入りのバンドルにも目印が残らなかった。目印を実行時に使う値（スタブの戻り値への代入）にし、`verify:build` が `--env local` のビルドに目印が**残る**ことを毎回確かめるようにした | 実測（`scripts/verify-build.ts` の「陽性対照」） |
| 41 | 2026-12-01 | JavaScript の正規表現（`u` フラグ）で `\p{Default_Ignorable_Code_Point}`、`\p{Extended_Pictographic}`、`\p{Noncharacter_Code_Point}`、`\p{Script=Han}` が、Node と workerd の両方で使える | 実測（`packages/shared/test/text.test.ts`、`apps/api/test/review-fixes.test.ts`） |
| 42 | 2026-12-01 | Hono では、ルートの先頭のミドルウェアで `next()` の前に設定した `Set-Cookie`（フロー Cookie の削除）が、後続のミドルウェアが返した応答（422、401、429）にも含まれる | 実測（`apps/api/test/review-fixes.test.ts` の I-06） |
| 43 | 2026-12-01 | ロックファイル検査は、`resolved` を「パッケージ名と版から決まる URL」と完全一致で照合する。レビューが使った差し替え（`node_modules/react` → `evil-react-typo` の tarball）で失敗することを確かめた。現在の2つのロックファイルに、別名（`npm:` 指定）のパッケージは無い | 実測 |
| 44 | 2026-12-01 | wrangler 4.169.1 の `wrangler deploy` には `--secrets-file`（JSON か .env 形式）があり、デプロイと一緒にシークレットを送る。`--no-bundle --dry-run` と併用でき、バンドルは変わらず、渡した名前は `env.TURNSTILE_SITE_KEY ("(hidden)")` と値を伏せて表示される。ヘルプには「前のデプロイのシークレットに追加する形で適用され、省いたシークレットは消えない」「シークレットはデプロイでは消えない」とある。**本番への実際のアップロードは未確認**（初回デプロイで確かめる。runbook 2.2） | 実測（`wrangler deploy --help`、`deploy-check` と同じ手順を手元で実行） |
| 45 | 2026-12-01 | wrangler 4.169.1 の設定 `secrets.required`（名前の配列）は、環境に継承されない。`wrangler deploy` は、ここに挙げたシークレットが `--secrets-file` で渡されず、Worker にも無いとき、デプロイを失敗させる（Worker がまだ無い場合は API を呼ぶ前に失敗）。`--secrets-file` で渡した名前は、この検査の対象から外れる。`--dry-run` と `--env local` のビルド・`wrangler types`・統合テストには影響しなかった。本番での挙動は未確認 | wrangler の同梱ソース（`deploy-helpers/src/deploy/helpers/secrets-validation.ts` 相当の箇所）を読んだ + 実測（ビルドとテスト） |
| 46 | 2026-12-01 | wrangler 4.169.1 の `wrangler d1 ... <名前>` は、設定の `d1_databases` に同じ名前の項目があり `database_id` が空でなければ、その値をそのまま ID として使う（プレースホルダでも）。名前が設定に無いときだけ、API に名前で問い合わせる。そのため、手元から本番の D1 を操作するときは、ID を差し込んだ設定の写しを `-c` で渡す（runbook 1.7）。写しを使った `d1 migrations list` と `d1 execute` は、`--local` で動くことを確かめた（`--remote` は未確認） | wrangler の同梱ソース（`src/d1/utils.ts` 相当の箇所）を読んだ + 実測（`--local`） |
